import { createHash } from "node:crypto";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import {
  createServer as createHttpServer,
  type ServerResponse,
} from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import {
  expect,
  type Browser,
  type Request,
  type TestInfo,
} from "@playwright/test";
import { test } from "./support/test";
import {
  cleanEnv,
  existsAt,
  git,
  prRange,
  ROOT,
  type PrRange,
} from "./support/git";
import { HOME_ROUTE } from "./support/home";
import { stubVercelInsights } from "./support/page";

/**
 * PRV-37: the photo manifest and the local variant lookup stay on the server.
 * Local photos are resolved in server components (lib/image-loader.ts through
 * next/image's own getImgProps) and the site-wide next/image loader,
 * lib/cloudinary-loader.ts, holds neither, so visitors never download them.
 */

const SPEC_FILE = "e2e/photo-bundle.spec.ts";
const TICKET = "docs/tickets/PRV-37.md";
const MANIFEST = "scripts/photos/manifest.json";
const BASELINE = "e2e/fixtures/perf-baseline.json";
const NO_PR = "a CI build without PR_HEAD_SHA (a push) has no PR to judge";

const SIZES = {
  1440: { width: 1440, height: 900 },
  390: { width: 390, height: 844 },
} as const;
const WIDTHS = [1440, 390] as const;

const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");

function chromiumOnly(testInfo: TestInfo) {
  test.skip(
    testInfo.project.name !== "chromium",
    "the bundle is checked once, in Chromium"
  );
}

/** The PR this suite was written for: its base does not hold this spec. */
function ownPr(): { range: PrRange } | { skip: string } {
  const range = prRange();
  if (!range) return { skip: NO_PR };
  if (existsAt(range.base, SPEC_FILE))
    return { skip: `${range.base} already holds ${SPEC_FILE}` };
  return { range };
}

// ---------------------------------------------------------------------------
// The routes: / (the Range home), /about, /seth when it exists and
// every page URL in urls.json, which holds a URL for each next/image caller on
// main.

const URLS: string[] = (
  JSON.parse(read("e2e/fixtures/urls.json")) as { urls: string[] }
).urls;

/**
 * The URLs that stand for each next/image caller on main (PRV-37's base), and
 * the images each renders there. The post and project pages render their
 * Central Command screenshots from the post's own `<img>` elements; no post
 * uses the pages' Markdown image mapping to next/image, so those routes stand
 * for the pages, which still load next/image and the site-wide loader.
 */
const CALLERS: Record<string, { routes: string[]; images: string }> = {
  "app/blog/[slug]/page.tsx": {
    routes: ["/blog/central-command"],
    images: "main img",
  },
  "app/work/[slug]/page.tsx": {
    routes: ["/work/central-command"],
    images: "main img",
  },
  "components/people/TwoOfUs.tsx": {
    routes: [HOME_ROUTE, "/about"],
    images: 'section#people img[data-nimg="1"]',
  },
};

const ROUTES = [
  ...new Set([
    HOME_ROUTE,
    "/about",
    ...(existsSync(path.join(ROOT, "app/seth")) ? ["/seth"] : []),
    ...URLS,
  ]),
];

// ---------------------------------------------------------------------------
// What must not reach the client: the manifest's data and the local
// variant-selection code.

interface ManifestFile {
  images: Record<
    string,
    { source: string; variants: { src: string; width: number }[] }
  >;
}

/** Every manifest source key and variant path, e.g. /img/seth-400.webp. */
function manifestStrings(): string[] {
  const { images } = JSON.parse(read(MANIFEST)) as ManifestFile;
  return [
    ...Object.keys(images),
    ...Object.values(images).flatMap((e) => e.variants.map((v) => v.src)),
  ];
}

/**
 * lib/image-loader.ts's local code as the production minifier emits it: the
 * `/img/` branch (`src[0] === "/" && src[1] !== "/"`), the manifest lookup
 * (`manifest.images[src]`) and the variant lookup
 * (`variants.find((v) => v.width >= width) ?? variants.at(-1)`). The planted
 * controls below prove each matches a real build.
 */
const CODE: Record<string, RegExp> = {
  "the loader's /img/ branch": /"\/"===[\w$]+\[0\]&&"\/"!==[\w$]+\[1\]/,
  "the manifest lookup": /\.images\[[\w$]+\]/,
  "the variant lookup":
    /\.find\(\(?([\w$]+)\)?=>\1\.width>=[\w$.]+\)\?\?[\w$]+\.at\(-1\)/,
};

/** What a script holds of the manifest or the variant lookup, by name. */
function findings(script: string): string[] {
  const text = script.replace(/\\\//g, "/").replace(/\\u002f/gi, "/");
  const found = manifestStrings()
    .filter((s) => text.includes(s))
    .map((s) => `manifest ${s}`);
  for (const [name, re] of Object.entries(CODE))
    if (re.test(text)) found.push(`code: ${name}`);
  return found;
}

/**
 * Every script response the browser receives on `route` at both board widths,
 * keyed `<route> @<width> #<n> <full URL>`, so no response is overwritten by
 * another of the same path. A body that cannot be read in full fails the scan:
 * one whose read throws (a redirect's, which has none, is skipped) or one whose
 * request fails, which Chromium still hands over cut short. Inline flight
 * data, which carries the rendered
 * `<img>` attributes like the HTML does, is not client code and is not counted.
 */
async function routeScripts(
  browser: Browser,
  origin: string,
  route: string
): Promise<Map<string, string>> {
  const scripts = new Map<string, string>();
  const unreadable: string[] = [];
  for (const width of WIDTHS) {
    const context = await browser.newContext({
      viewport: SIZES[width],
      baseURL: origin,
    });
    const page = await context.newPage();
    await stubVercelInsights(page);
    const pending: Promise<void>[] = [];
    const isScript = (request: Request) => {
      const url = new URL(request.url());
      return (
        (request.resourceType() === "script" || url.pathname.endsWith(".js")) &&
        !/\/_vercel\//.test(url.pathname)
      );
    };
    page.on("requestfailed", (request) => {
      if (isScript(request))
        unreadable.push(
          `${route} @${width} ${request.url()}: ${request.failure()?.errorText}`
        );
    });
    page.on("response", (response) => {
      const url = new URL(response.url());
      if (!isScript(response.request())) return;
      if (response.status() >= 300 && response.status() < 400) return;
      const key = `${route} @${width} #${pending.length} ${url.href}`;
      pending.push(
        response.body().then(
          (body) => void scripts.set(key, body.toString()),
          (error: Error) => void unreadable.push(`${key}: ${error.message}`)
        )
      );
    });
    const response = await page.goto(route);
    expect(response?.status(), `${route} at ${width}`).toBe(200);
    await page.waitForLoadState("networkidle");
    await Promise.all(pending);
    await context.close();
  }
  if (unreadable.length)
    throw new Error(`unreadable script bodies:\n${unreadable.join("\n")}`);
  return scripts;
}

/** The full URL a routeScripts() key names. */
const urlOf = (key: string) => key.slice(key.lastIndexOf(" ") + 1);

/** Every client JavaScript file a production build emits, lazy ones too. */
function emittedChunks(dir: string): Map<string, string> {
  const root = path.join(dir, ".next/static");
  const files = new Map<string, string>();
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".js"))
        files.set(
          `/_next/static/${path.relative(root, p).split(path.sep).join("/")}`,
          readFileSync(p, "utf8")
        );
    }
  };
  walk(root);
  return files;
}

/** Each script's findings, keyed `<where>: <script>`; empty when clean. */
function scanned(scripts: Map<string, string>, where = ""): string[] {
  const out: string[] = [];
  for (const [name, body] of scripts)
    for (const f of findings(body)) out.push(`${where}${name}: ${f}`);
  return out;
}

// ---------------------------------------------------------------------------
// Builds of other trees: the PR base, and a copy with planted controls.

function linkOrCopyTree(src: string, dest: string): void {
  const linked = spawnSync("cp", ["-al", src, dest], { encoding: "utf8" });
  if (linked.status === 0) return;
  rmSync(dest, { recursive: true, force: true });
  const copied = spawnSync("cp", ["-a", src, dest], { encoding: "utf8" });
  if (copied.status !== 0) throw new Error(`cannot copy ${src}`);
}

/** A copy of the working tree with node_modules linked in. */
function copyRepo(label: string): string {
  const dest = mkdtempSync(path.join(tmpdir(), `prv37-${label}-`));
  cpSync(ROOT, dest, {
    recursive: true,
    filter: (src) =>
      !/^(node_modules|\.next|\.git|playwright-report|test-results)(\/|$)/.test(
        path.relative(ROOT, src)
      ),
  });
  linkOrCopyTree(
    path.join(ROOT, "node_modules"),
    path.join(dest, "node_modules")
  );
  return dest;
}

/** `sha`'s tree with node_modules linked in. */
function exportCommit(sha: string, label: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), `prv37-${label}-`));
  const archive = spawnSync(
    "sh",
    ["-c", 'git archive "$SHA" | tar -x -C "$DIR"'],
    { cwd: ROOT, env: cleanEnv({ SHA: sha, DIR: dir }) }
  );
  if (archive.status !== 0) throw new Error(`cannot export ${sha}`);
  linkOrCopyTree(
    path.join(ROOT, "node_modules"),
    path.join(dir, "node_modules")
  );
  return dir;
}

const BUILD_ENV = {
  NEXT_TELEMETRY_DISABLED: "1",
  RESEND_API_KEY: process.env.RESEND_API_KEY ?? "dummy-key-for-build",
};

/** The normal production build command, `npm run build`, in `dir`. */
function build(dir: string) {
  const result = spawnSync("npm", ["run", "build"], {
    cwd: dir,
    encoding: "utf8",
    env: cleanEnv(BUILD_ENV),
    timeout: 540_000,
  });
  return {
    status: result.status,
    output: `${result.stdout}\n${result.stderr}`,
  };
}

/** `preferred` when it is free, otherwise any free port. */
async function freePort(preferred: number): Promise<number> {
  const listen = (port: number) =>
    new Promise<number>((resolve, reject) => {
      const probe = createServer();
      probe.once("error", reject);
      probe.listen(port, () => {
        const { port: got } = probe.address() as { port: number };
        probe.close(() => resolve(got));
      });
    });
  try {
    return await listen(preferred);
  } catch {
    return listen(0);
  }
}

/**
 * A throwaway HTTP server for the scanner's own controls: `pages` maps a path
 * to a handler. Every response is uncached. It binds a port the system picks,
 * so parallel workers never race for one.
 */
async function fixtureServer(
  pages: Record<string, (res: ServerResponse) => void>
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createHttpServer((req, res) => {
    const handler = pages[new URL(req.url ?? "/", "http://x").pathname];
    if (!handler) {
      res.writeHead(404).end();
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    handler(res);
  });
  const port = await new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, () =>
      resolve((server.address() as { port: number }).port)
    );
  });
  return {
    url: `http://localhost:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

const htmlWith = (script: string) => (res: ServerResponse) =>
  res
    .writeHead(200, { "Content-Type": "text/html" })
    .end(`<!doctype html><title>x</title><script src="${script}"></script>`);

interface Site {
  dir: string;
  url: string;
  stop: () => void;
}

/** Builds `dir` and serves it with `next start`. */
async function serve(dir: string, offset: number): Promise<Site> {
  const built = build(dir);
  if (built.status !== 0) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(`build failed:\n${built.output.slice(-3000)}`);
  }
  const port = await freePort(Number(process.env.E2E_PORT || 3000) + offset);
  const server: ChildProcess = spawn(
    path.join(dir, "node_modules/.bin/next"),
    ["start", "-p", String(port)],
    { cwd: dir, env: cleanEnv(BUILD_ENV), stdio: "ignore" }
  );
  const url = `http://localhost:${port}`;
  const stop = () => {
    server.kill();
    rmSync(dir, { recursive: true, force: true });
  };
  const until = Date.now() + 60_000;
  for (;;) {
    try {
      if ((await fetch(url)).status < 500) break;
    } catch {
      // not up yet
    }
    if (Date.now() > until) {
      stop();
      throw new Error(`${dir} did not start`);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return { dir, url, stop };
}

/** One build of the PR base for the comparisons, shared by the tests. */
let baseSite: Promise<Site> | undefined;
const servedBase = (base: string) =>
  (baseSite ??= serve(exportCommit(base, "base"), 1));

/**
 * The planted controls, in one copy of the working tree: a client component
 * that imports the manifest (/plant-manifest), one that imports the variant
 * lookup (/plant-lookup) and one that imports the manifest only on a click,
 * so it sits in a lazy chunk the page never requests (/plant-lazy).
 */
const PLANTS: Record<string, string> = {
  "app/plant-manifest/Plant.tsx": `"use client";
import manifest from "@/scripts/photos/manifest.json";
export default function Plant() {
  return <p>{Object.keys(manifest.images).length}</p>;
}
`,
  "app/plant-lookup/Plant.tsx": `"use client";
import imageLoader, { nearestVariant } from "@/lib/image-loader";
export default function Plant() {
  return (
    <p>
      {imageLoader({ src: "/img/seth", width: 400 })}
      {nearestVariant("/img/christine", 800).width}
    </p>
  );
}
`,
  "app/plant-lazy/Plant.tsx": `"use client";
import { useState } from "react";
export default function Plant() {
  const [count, setCount] = useState(0);
  return (
    <button
      type="button"
      onClick={async () => {
        const { default: manifest } = await import(
          "@/scripts/photos/manifest.json"
        );
        setCount(Object.keys(manifest.images).length);
      }}
    >
      {count}
    </button>
  );
}
`,
};
const PLANT_ROUTES = ["/plant-manifest", "/plant-lookup", "/plant-lazy"];

let plantSite: Promise<Site> | undefined;
const servedPlants = () =>
  (plantSite ??= (async () => {
    const dir = copyRepo("plants");
    for (const [file, source] of Object.entries(PLANTS)) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), source);
      writeFileSync(
        path.join(dir, path.dirname(file), "page.tsx"),
        'import Plant from "./Plant";\nexport default function Page() {\n  return <Plant />;\n}\n'
      );
    }
    return serve(dir, 2);
  })());

test.afterAll(async () => {
  for (const site of [baseSite, plantSite]) {
    if (!site) continue;
    try {
      (await site).stop();
    } catch {
      // the build or the server never came up; nothing to stop
    }
  }
  baseSite = plantSite = undefined;
});

// ===========================================================================
// AC1: no manifest and no local variant code in any client JavaScript.

test.describe("no photo manifest in client js", () => {
  test("the routes cover every next/image caller", async ({
    browser,
    baseURL,
  }, testInfo) => {
    chromiumOnly(testInfo);
    for (const [caller, { routes }] of Object.entries(CALLERS))
      for (const url of routes) expect(ROUTES, caller).toContain(url);
    expect(ROUTES).toContain(HOME_ROUTE);
    expect(ROUTES).toContain("/about");
    // Each representative renders its caller's images.
    for (const [caller, { routes, images }] of Object.entries(CALLERS))
      for (const route of routes) {
        const context = await browser.newContext({ baseURL });
        const page = await context.newPage();
        await stubVercelInsights(page);
        await page.goto(route);
        const count = await page.locator(images).count();
        await context.close();
        expect(count, `${caller} on ${route}: ${images}`).toBeGreaterThan(0);
      }
    // The callers are exactly next/image's importers on PRV-37's base.
    const own = ownPr();
    test.skip("skip" in own, `${"skip" in own ? own.skip : ""}`);
    const { base } = (own as { range: PrRange }).range;
    const importers = git([
      "grep",
      "-l",
      'from "next/image"',
      base,
      "--",
      "app",
      "components",
    ])
      .split("\n")
      .filter(Boolean)
      .map((l) => l.slice(base.length + 1))
      .sort();
    expect(importers).toEqual(Object.keys(CALLERS).sort());
  });

  test("the scripts each route loads", async ({
    browser,
    baseURL,
  }, testInfo) => {
    chromiumOnly(testInfo);
    test.setTimeout(900_000);
    const loaded = new Map<string, string>();
    for (const route of ROUTES)
      for (const [name, body] of await routeScripts(browser, baseURL!, route))
        loaded.set(name, body);
    expect(loaded.size).toBeGreaterThan(0);
    expect(scanned(loaded)).toEqual([]);
  });

  test("every chunk the build emits", async ({}, testInfo) => {
    chromiumOnly(testInfo);
    const chunks = emittedChunks(ROOT);
    expect(chunks.size).toBeGreaterThan(0);
    expect(scanned(chunks)).toEqual([]);
  });

  test("planted: a client component importing the manifest", async ({
    browser,
  }, testInfo) => {
    chromiumOnly(testInfo);
    test.setTimeout(900_000);
    const site = await servedPlants();
    const loaded = await routeScripts(browser, site.url, "/plant-manifest");
    const found = scanned(loaded);
    expect(found.some((f) => f.endsWith("manifest /img/seth-400.webp"))).toBe(
      true
    );
    expect(scanned(emittedChunks(site.dir)).length).toBeGreaterThan(0);
  });

  test("planted: a client component importing the variant lookup", async ({
    browser,
  }, testInfo) => {
    chromiumOnly(testInfo);
    test.setTimeout(900_000);
    const site = await servedPlants();
    const loaded = await routeScripts(browser, site.url, "/plant-lookup");
    const found = scanned(loaded);
    // The code itself is caught, not only the manifest it closes over.
    for (const name of Object.keys(CODE))
      expect(
        found.some((f) => f.endsWith(`code: ${name}`)),
        name
      ).toBe(true);
    const chunks = scanned(emittedChunks(site.dir));
    for (const name of Object.keys(CODE))
      expect(
        chunks.some((f) => f.endsWith(`code: ${name}`)),
        name
      ).toBe(true);
  });

  test("planted: the manifest only in a lazy chunk", async ({
    browser,
  }, testInfo) => {
    chromiumOnly(testInfo);
    test.setTimeout(900_000);
    const site = await servedPlants();
    // The route checks miss it: the page never requests that chunk.
    const lazy = await routeScripts(browser, site.url, "/plant-lazy");
    expect(lazy.size).toBeGreaterThan(0);
    expect(scanned(lazy)).toEqual([]);
    // The build scan catches it, in a chunk no page load requests.
    const requested = new Set<string>();
    for (const route of [...PLANT_ROUTES, HOME_ROUTE])
      for (const key of (await routeScripts(browser, site.url, route)).keys())
        requested.add(new URL(urlOf(key)).pathname);
    const unrequested = new Map(
      [...emittedChunks(site.dir)].filter(([name]) => !requested.has(name))
    );
    expect(
      scanned(unrequested).some((f) =>
        f.endsWith("manifest /img/seth-400.webp")
      )
    ).toBe(true);
  });

  test("planted: a dirty script behind a clean one of the same path", async ({
    browser,
  }, testInfo) => {
    chromiumOnly(testInfo);
    // The same path answers the 1440 load with a manifest path and the 390
    // load clean: the 1440 response is still scanned.
    let served = 0;
    const site = await fixtureServer({
      "/same-path": htmlWith("/app.js"),
      "/app.js": (res) =>
        res
          .writeHead(200, { "Content-Type": "text/javascript" })
          .end(
            served++ === 0
              ? 'console.log("/img/seth-400.webp");'
              : 'console.log("clean");'
          ),
    });
    try {
      const found = scanned(
        await routeScripts(browser, site.url, "/same-path")
      );
      expect(served).toBe(2);
      expect(found).toEqual([
        `/same-path @1440 #0 ${site.url}/app.js: manifest /img/seth`,
        `/same-path @1440 #0 ${site.url}/app.js: manifest /img/seth-400.webp`,
      ]);
    } finally {
      await site.close();
    }
  });

  test("planted: an unreadable script body fails the scan", async ({
    browser,
  }, testInfo) => {
    chromiumOnly(testInfo);
    // Headers, part of the body, then the connection drops.
    const site = await fixtureServer({
      "/unreadable": htmlWith("/broken.js"),
      "/broken.js": (res) => {
        res.writeHead(200, {
          "Content-Type": "text/javascript",
          "Content-Length": "4096",
        });
        res.write("console.log(");
        setTimeout(() => res.destroy(), 50);
      },
    });
    try {
      await expect(
        routeScripts(browser, site.url, "/unreadable")
      ).rejects.toThrow(
        /unreadable script bodies:\n\/unreadable @1440 .*broken\.js: net::ERR_CONTENT_LENGTH_MISMATCH/
      );
    } finally {
      await site.close();
    }
  });
});

// ===========================================================================
// AC2: the same pictures as on the PR base.

interface Img {
  src: string | null;
  srcset: string | null;
  sizes: string | null;
  width: string | null;
  height: string | null;
  alt: string | null;
}

/** Every `img` on `route` at `width` and `dpr`, and any optimiser request. */
async function images(
  browser: Browser,
  origin: string,
  route: string,
  width: keyof typeof SIZES,
  dpr: number
): Promise<{ imgs: Img[]; optimiser: string[] }> {
  const context = await browser.newContext({
    viewport: SIZES[width],
    deviceScaleFactor: dpr,
    baseURL: origin,
  });
  const page = await context.newPage();
  await stubVercelInsights(page);
  const optimiser: string[] = [];
  page.on("request", (r) => {
    if (new URL(r.url()).pathname.startsWith("/_next/image"))
      optimiser.push(r.url());
  });
  const response = await page.goto(route);
  expect(response?.status(), `${route} at ${width}, DPR ${dpr}`).toBe(200);
  await page.waitForLoadState("networkidle");
  // Bring every lazy image into view, so each one that would load does.
  await page.evaluate(async () => {
    for (let y = 0; y < document.body.scrollHeight; y += innerHeight) {
      scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 50));
    }
    scrollTo(0, 0);
  });
  await page.waitForLoadState("networkidle");
  const imgs = await page.evaluate(() =>
    [...document.querySelectorAll("img")].map((i) => ({
      src: i.getAttribute("src"),
      srcset: i.getAttribute("srcset"),
      sizes: i.getAttribute("sizes"),
      width: i.getAttribute("width"),
      height: i.getAttribute("height"),
      alt: i.getAttribute("alt"),
    }))
  );
  await context.close();
  return { imgs, optimiser };
}

/** Where `now` differs from `was`, one line per image attribute. */
function differences(was: Img[], now: Img[]): string[] {
  const out: string[] = [];
  if (was.length !== now.length)
    out.push(`${now.length} images, the base has ${was.length}`);
  for (let i = 0; i < Math.min(was.length, now.length); i++)
    for (const key of Object.keys(was[i]) as (keyof Img)[])
      if (was[i][key] !== now[i][key])
        out.push(
          `img ${i} ${key}: ${now[i][key]}, the base has ${was[i][key]}`
        );
  return out;
}

test("images render as before", async ({ browser, baseURL }, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(3_600_000);
  // Control: each attribute's change is caught, and so is a missing image.
  const one: Img = {
    src: "/img/seth-1200.webp",
    srcset: "/img/seth-400.webp 32w",
    sizes: "5.5rem",
    width: "600",
    height: "600",
    alt: "Seth Palileo",
  };
  expect(differences([one], [one])).toEqual([]);
  for (const key of Object.keys(one) as (keyof Img)[])
    expect(differences([one], [{ ...one, [key]: "x" }])).toEqual([
      `img 0 ${key}: x, the base has ${one[key]}`,
    ]);
  expect(differences([one, one], [one])).toEqual(["1 images, the base has 2"]);

  const own = ownPr();
  test.skip("skip" in own, `${"skip" in own ? own.skip : ""}`);
  const { base } = (own as { range: PrRange }).range;
  const was = await servedBase(base);
  const optimiser: string[] = [];
  let photos = 0;
  for (const route of ROUTES)
    for (const width of WIDTHS)
      for (const dpr of [1, 2]) {
        const at = `${route} at ${width}, DPR ${dpr}`;
        const before = await images(browser, was.url, route, width, dpr);
        const after = await images(browser, baseURL!, route, width, dpr);
        expect(differences(before.imgs, after.imgs), at).toEqual([]);
        optimiser.push(...after.optimiser.map((u) => `${at}: ${u}`));
        photos += after.imgs.filter((i) => i.src?.startsWith("/img/")).length;
      }
  // The local photos are among them: two portraits on each people route.
  expect(photos).toBeGreaterThanOrEqual(2 * 2 * 2 * 2);
  expect(optimiser).toEqual([]);
});

/**
 * The portraits' attributes, pinned as this build renders them: the variant
 * each width of Next's default image sizes resolves to. They hold on every
 * run, not only on PRV-37's own PR, so a Next upgrade that changes what
 * getImgProps() renders (lib/image-loader.ts imports it from Next's internals)
 * fails here.
 */
const SRCSET_WIDTHS: [number, number][] = [
  [32, 400],
  [48, 400],
  [64, 400],
  [96, 400],
  [128, 400],
  [256, 400],
  [384, 400],
  [640, 800],
  [750, 800],
  [828, 1200],
  [1080, 1200],
  [1200, 1200],
  [1920, 1200],
  [2048, 1200],
  [3840, 1200],
];
const portrait = (id: string, alt: string) => ({
  alt,
  src: `/img/${id}-1200.webp`,
  srcset: SRCSET_WIDTHS.map(([w, v]) => `/img/${id}-${v}.webp ${w}w`).join(
    ", "
  ),
  sizes: "(min-width: 768px) 7rem, 5.5rem",
  width: "600",
  height: "600",
});
const PORTRAITS = [
  portrait("seth", "Seth Palileo"),
  portrait("christine", "Christine Nacar-Palileo"),
];

test("portraits keep their attributes", async ({
  browser,
  baseURL,
}, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(300_000);
  for (const route of CALLERS["components/people/TwoOfUs.tsx"].routes)
    for (const width of WIDTHS)
      for (const dpr of [1, 2]) {
        const context = await browser.newContext({
          viewport: SIZES[width],
          deviceScaleFactor: dpr,
          baseURL,
        });
        const page = await context.newPage();
        await stubVercelInsights(page);
        await page.goto(route);
        const imgs = await page
          .locator("section#people img")
          .evaluateAll((els) =>
            els.map((i) => ({
              alt: i.getAttribute("alt"),
              src: i.getAttribute("src"),
              srcset: i.getAttribute("srcset"),
              sizes: i.getAttribute("sizes"),
              width: i.getAttribute("width"),
              height: i.getAttribute("height"),
            }))
          );
        await context.close();
        expect(imgs, `${route} at ${width}, DPR ${dpr}`).toEqual(PORTRAITS);
      }
});

// ===========================================================================
// AC3 (with people.spec.ts › loader selects variants and rejects unsupported
// sources): a local photo with no committed variants fails the build, in a
// server component and through the site-wide next/image loader alike.

test("unsupported local photos fail the build", async ({}, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(1_200_000);
  const fixtures = [
    // The people's photos, resolved on the server.
    ["content/people.ts", '"/img/seth"', '"/img/nobody"', "/img/nobody"],
    // A project thumbnail, drawn on the server since PRV-11's cutover: a local
    // path with no committed variants fails the build.
    [
      "content/projects/portfolio-site.mdx",
      /^thumbnail: .*$/m,
      'thumbnail: "/img/nobody"',
      "/img/nobody",
    ],
    // A photo in a case's own text, drawn through next/image: the site-wide
    // loader serves no local path at all, committed variants or not.
    [
      "content/projects/portfolio-site.mdx",
      /\s*$/,
      "\n\n![Seth](/img/seth)\n",
      "/img/seth",
    ],
  ] as const;
  for (const [file, from, to, source] of fixtures) {
    const dir = copyRepo("unsupported");
    try {
      const target = path.join(dir, file);
      const before = readFileSync(target, "utf8");
      const after = before.replace(from, to);
      expect(after, file).not.toBe(before);
      writeFileSync(target, after);
      const result = build(dir);
      expect(typeof result.status, file).toBe("number");
      expect(result.status, `${file}: ${result.output.slice(-2000)}`).not.toBe(
        0
      );
      expect(result.output, file).toContain(
        `Unsupported image source ${source}`
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

// ===========================================================================
// AC4: the Range's initial client JavaScript shrinks.

/** The gzip bytes of the scripts the Range adds to the layout, before any pick. */
async function initialRangeJs(
  browser: Browser,
  origin: string
): Promise<{ gzip: number; chunks: string[] }> {
  const scriptsOf = async (
    route: string,
    widths: readonly (keyof typeof SIZES)[]
  ) => {
    const context = await browser.newContext({ baseURL: origin });
    const page = await context.newPage();
    await stubVercelInsights(page);
    // The router prefetches the pages the layout links to. Since PRV-11 the
    // baseline page links to "/", which is the Range home, so its prefetch would
    // load the Range chunks into the baseline and hide them from the count.
    // Aborting prefetch requests keeps the baseline to what the page itself runs.
    await page.route("**/*", (route) =>
      route.request().headers()["next-router-prefetch"]
        ? route.abort()
        : route.fallback()
    );
    const urls = new Set<string>();
    page.on("requestfinished", (r) => {
      if (r.resourceType() === "script" && r.url().includes("/_next/"))
        urls.add(new URL(r.url()).pathname);
    });
    for (const width of widths) {
      await page.setViewportSize(SIZES[width]);
      await page.goto(route, { waitUntil: "networkidle" });
    }
    await context.close();
    return urls;
  };
  const layout = await scriptsOf("/privacy/hermes-personal-assistant", [1440]);
  const range = await scriptsOf(HOME_ROUTE, WIDTHS);
  const chunks = [...range].filter((u) => !layout.has(u));
  let gzip = 0;
  for (const url of chunks) {
    const body = Buffer.from(
      await (await fetch(`${origin}${url}`)).arrayBuffer()
    );
    gzip += gzipSync(body).length;
  }
  return { gzip, chunks };
}

test("initial range js shrinks", async ({ browser, baseURL }, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(1_200_000);
  const own = ownPr();
  test.skip("skip" in own, `${"skip" in own ? own.skip : ""}`);
  const { base } = (own as { range: PrRange }).range;
  const was = await initialRangeJs(browser, (await servedBase(base)).url);
  const now = await initialRangeJs(browser, baseURL!);
  testInfo.annotations.push({
    type: "initial range js",
    description: `base ${was.gzip} B gzip (${was.chunks.join(", ")}), head ${now.gzip} B gzip (${now.chunks.join(", ")})`,
  });
  expect(now.chunks.length).toBeGreaterThan(0);
  expect(was.gzip - now.gzip).toBeGreaterThanOrEqual(2500);
  // Range client budget: 8,320 B gzip (owner ruling, 2026-12-07; was 8,192 B)
  expect(now.gzip).toBeLessThanOrEqual(8320);
});

// ===========================================================================
// AC5: nothing else changed.

const SCOPE = [
  "lib/image-loader.ts",
  // The site-wide next/image loader, split from lib/image-loader.ts so it
  // holds no manifest (the loader wiring change next.config.ts makes).
  "lib/cloudinary-loader.ts",
  "components/people/TwoOfUs.tsx",
  "next.config.ts",
  "e2e/people.spec.ts",
  SPEC_FILE,
  BASELINE,
  TICKET,
];

const outsideScope = (files: string[]) =>
  files.filter((f) => !SCOPE.includes(f));

/** next.config.ts without its `images` block. */
const withoutImages = (source: string) =>
  source.replace(/\n {2}images: \{[\s\S]*?\n {2}\},\n/, "\n");

/** SHA-256 of the audited ticket up to its Notes, as the orchestrator wrote it. */
const TICKET_SHA256 =
  "1932dd0052ad90fe0400d74a8105c8dae63f9bfa6ded69da7c0dc436fdcd68c6";

interface Baseline {
  original: Record<string, number>;
  current: Record<string, number>;
}

test("changes stay within scope", async ({}, testInfo) => {
  chromiumOnly(testInfo);
  const own = ownPr();
  test.skip("skip" in own, `${"skip" in own ? own.skip : ""}`);
  const { base, head } = (own as { range: PrRange }).range;
  const files = git(["diff", "--name-only", "--no-renames", base, head])
    .split("\n")
    .filter(Boolean);
  expect(outsideScope(files)).toEqual([]);
  // Control: a file outside the boundary is caught: a board file, the
  // manifest, a photo, PRV-7's code and another caller.
  expect(
    outsideScope([
      "docs/boards/sections.json",
      MANIFEST,
      "public/img/seth-400.webp",
      "components/range/fragments/lab.tsx",
      "app/blog/[slug]/page.tsx",
      "lib/image-loader.ts",
    ])
  ).toEqual([
    "docs/boards/sections.json",
    MANIFEST,
    "public/img/seth-400.webp",
    "components/range/fragments/lab.tsx",
    "app/blog/[slug]/page.tsx",
  ]);

  // The ticket's contract is the audited text; only its Notes are filled in.
  const ticket = git(["show", `${head}:${TICKET}`]);
  const notes = ticket.indexOf("- **Notes:**");
  expect(notes).toBeGreaterThan(0);
  const contract = createHash("sha256")
    .update(ticket.slice(0, notes))
    .digest("hex");
  expect(contract).toBe(TICKET_SHA256);

  // people.spec.ts: one hunk, the wiring assertion naming the loader file.
  const diff = git(["diff", "-U0", base, head, "--", "e2e/people.spec.ts"]);
  expect(diff.match(/^@@ /gm) ?? []).toHaveLength(1);
  const changed = (sign: string) =>
    diff
      .split("\n")
      .filter((l) => l.startsWith(sign) && !l.startsWith(sign.repeat(3)));
  expect(changed("-")).toEqual([
    `-  expect(config).toContain('loaderFile: "./lib/image-loader.ts"');`,
  ]);
  expect(changed("+")).toEqual([
    `+  expect(config).toContain('loaderFile: "./lib/cloudinary-loader.ts"');`,
  ]);

  // next.config.ts: only the image configuration.
  const configBefore = withoutImages(git(["show", `${base}:next.config.ts`]));
  const configAfter = withoutImages(git(["show", `${head}:next.config.ts`]));
  expect(configAfter).toBe(configBefore);
  expect(configAfter).not.toContain("images:");

  // The JS baseline: `original` untouched and no `current` raised.
  const before = JSON.parse(git(["show", `${base}:${BASELINE}`])) as Baseline;
  const after = JSON.parse(git(["show", `${head}:${BASELINE}`])) as Baseline;
  expect(after.original).toEqual(before.original);
  for (const [route, bytes] of Object.entries(after.current))
    expect(bytes, route).toBeLessThanOrEqual(before.current[route]);
});
