import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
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
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  expect,
  type Browser,
  type BrowserContext,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { test } from "./support/test";
import sharp from "sharp";
import ts from "typescript";
import loader, { nearestVariant } from "../lib/image-loader";
import { RANGE_CATEGORIES } from "../content/range";
import { checkSite } from "../scripts/boards/check";
import { describe as describeFailure } from "../scripts/boards/compare";
import type { Sections } from "../scripts/boards/model";
import {
  isAccepted,
  parseDeviations,
  type Deviation,
} from "../scripts/boards/model";
import { rowStates } from "../scripts/boards/plan";
import { checkImage } from "../scripts/image-metadata";
import { buildVariants, type ManifestEntry } from "../scripts/image-variants";
import { writeVariants } from "../scripts/photos/core";
import { detectCards } from "./support/cards";
import {
  changedByPr,
  git,
  gitOk,
  prRange,
  ROOT,
  type PrRange,
} from "./support/git";
import { HOME_ROUTE } from "./support/home";
import { stubVercelInsights } from "./support/page";
import {
  BUDGET_ROUTES,
  baselineProblems,
  firstLoadJs,
  recordCeiling,
} from "./support/perf";

/**
 * PRV-8: the photo pipeline, "The two of us" on the new home and /about, the
 * credit lines' person anchors and the image loader. Boards:
 * range-light-desktop and range-phone (home), pages-about-desktop and
 * pages-about-phone (/about).
 */

const SIZES = {
  1440: { width: 1440, height: 900 },
  390: { width: 390, height: 844 },
} as const;
type Width = keyof typeof SIZES;
const WIDTHS = [1440, 390] as const;

const MANIFEST = "scripts/photos/manifest.json";
const SPEC_FILE = "e2e/people.spec.ts";
const NO_PR = "a CI build without PR_HEAD_SHA (a push) has no PR to judge";

const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const norm = (s: string) => s.replace(/\s+/g, " ").trim();

function chromiumOnly(testInfo: TestInfo) {
  test.skip(
    testInfo.project.name !== "chromium",
    "the people are checked once, in Chromium, at the two board widths"
  );
}

async function open(page: Page, route: string, width: Width) {
  await page.setViewportSize(SIZES[width]);
  await stubVercelInsights(page);
  const response = await page.goto(route);
  return response;
}

const manifest = () =>
  JSON.parse(read(MANIFEST)) as { images: Record<string, ManifestEntry> };

/** The PR this suite was written for, as PRV-1's convention binds it. */
function ownPr(): { range: PrRange } | { skip: string } {
  const range = prRange();
  if (!range) return { skip: NO_PR };
  const has = spawnSync(
    "git",
    ["cat-file", "-e", `${range.base}:${SPEC_FILE}`],
    {
      cwd: ROOT,
    }
  );
  if (has.status === 0)
    return { skip: `${range.base} already holds ${SPEC_FILE}` };
  return { range };
}

// ---------------------------------------------------------------------------
// Builds of a copy of the repo, for the build-time checks.

function linkOrCopyTree(src: string, dest: string): void {
  const linked = spawnSync("cp", ["-al", src, dest], { encoding: "utf8" });
  if (linked.status === 0) return;
  rmSync(dest, { recursive: true, force: true });
  const copied = spawnSync("cp", ["-a", src, dest], { encoding: "utf8" });
  if (copied.status !== 0) throw new Error(`cannot copy ${src}`);
}

/** A copy of the working tree with node_modules linked in, for one build. */
function copyRepo(label: string): string {
  const dest = mkdtempSync(path.join(tmpdir(), `prv8-${label}-`));
  cpSync(ROOT, dest, {
    recursive: true,
    filter: (src) => {
      const rel = path.relative(ROOT, src);
      return !/^(node_modules|\.next|\.git|playwright-report|test-results)(\/|$)/.test(
        rel
      );
    },
  });
  linkOrCopyTree(
    path.join(ROOT, "node_modules"),
    path.join(dest, "node_modules")
  );
  return dest;
}

/** The normal production build command, `npm run build`, in `dir`. */
function build(dir: string) {
  const result = spawnSync("npm", ["run", "build"], {
    cwd: dir,
    encoding: "utf8",
    env: {
      ...process.env,
      NEXT_TELEMETRY_DISABLED: "1",
      RESEND_API_KEY: process.env.RESEND_API_KEY ?? "dummy-key-for-build",
    },
    timeout: 540_000,
  });
  return {
    status: result.status,
    output: `${result.stdout}\n${result.stderr}`,
  };
}

/** A built page's prerendered HTML. */
const builtHtml = (dir: string, route: string) =>
  readFileSync(path.join(dir, ".next/server/app", `${route}.html`), "utf8");

/** One panel's HTML, from its opening article tag to the next close. */
function panelHtml(html: string, id: string): string {
  const start = html.indexOf(`<article id="${id}"`);
  expect(start, `#${id} in the built HTML`).toBeGreaterThan(-1);
  return html.slice(start, html.indexOf("</article>", start));
}

// ---------------------------------------------------------------------------
// The board's panels: copy and destinations, from range-light-desktop.

const BOARD_PANELS = [
  {
    id: "seth",
    name: "Seth Palileo",
    role: "Lead Software Engineer",
    fact: "10+ years shipping production systems",
    pitch:
      "I build the apps on this page, from the database to the screen you tap. Then I hand them to Christine, which is where they get good.",
    work: [
      [
        "Tally & Trace",
        "/work/tallyandtrace",
        "Built it with React, FastAPI and PostgreSQL.",
      ],
      [
        "Central Command",
        "/work/central-command",
        "Built it with Cloudflare Workers, Hono and React.",
      ],
      [
        "This site",
        "/work/portfolio-site",
        "Built it with Next.js and Tailwind.",
      ],
    ],
    email: ["Email Seth", "mailto:seth@studiosc.dev"],
    linkedIn: "https://www.linkedin.com/in/sethcharlespalileo/",
    gitHub: "https://github.com/smpalileo",
  },
  {
    id: "christine",
    name: "Christine Nacar-Palileo",
    role: "Senior QA Engineer",
    fact: "11+ years building test automation",
    pitch:
      "I test what Seth builds, and I write the checks that keep it working. If something on your site can break, I would rather find it than your users.",
    work: [
      [
        "Tally & Trace",
        "/work/tallyandtrace",
        "Testing it now, including the check that amounts keep one right edge on desktop and phone.",
      ],
      [
        "Central Command",
        "/work/central-command",
        "Testing it now, before it goes live.",
      ],
      [
        "This site",
        "/work/portfolio-site",
        "Keeps its Playwright suite green.",
      ],
    ],
    email: ["Email Christine", "mailto:christine@studiosc.dev"],
    linkedIn:
      "https://www.linkedin.com/in/christine-dianne-nacar-palileo-86249a64/",
    gitHub: "https://github.com/cdtncr",
  },
] as const;

const OPEN_TO = "Open to Full-time · Contract · Remote or relocation";
const HIRE = "Or hire us both for your project or idea";
const ROUTES = [HOME_ROUTE, "/about"] as const;
/** The photos PRV-8 publishes; later tickets may add others to the manifest. */
const PRV8_PHOTOS = ["/img/seth", "/img/christine", "/img/us-three"];

const people = (page: Page) => page.locator("section#people");

// ===========================================================================

test("both panels", async ({ page }, testInfo) => {
  chromiumOnly(testInfo);
  for (const route of ROUTES)
    for (const width of WIDTHS) {
      await open(page, route, width);
      const at = `${route} at ${width}`;
      const section = people(page);
      await expect(section.getByRole("heading", { level: 2 })).toHaveText(
        "The two of us"
      );
      for (const panel of BOARD_PANELS) {
        const article = section.locator(`article#${panel.id}`);
        await expect(article, at).toBeVisible();
        await expect(article.getByRole("heading", { level: 3 })).toHaveText(
          panel.name
        );
        const lines = (await article.locator("p").allInnerTexts()).map(norm);
        expect(lines.slice(0, 4), at).toEqual([
          panel.role,
          panel.fact,
          panel.pitch,
          OPEN_TO,
        ]);
        await expect(article.getByRole("heading", { level: 4 })).toHaveText(
          "What I did here"
        );
        const items = article.locator("ul > li");
        await expect(items).toHaveCount(3);
        for (let i = 0; i < 3; i++) {
          const [label, href, note] = panel.work[i];
          await expect(items.nth(i)).toHaveText(`${label} ${note}`);
          await expect(items.nth(i).getByRole("link")).toHaveText(label);
          await expect(items.nth(i).getByRole("link")).toHaveAttribute(
            "href",
            href
          );
        }
        const email = article.getByRole("link", {
          name: panel.email[0],
          exact: true,
        });
        await expect(email).toHaveAttribute("href", panel.email[1]);
        const linkedIn = article.getByRole("link", {
          name: "LinkedIn",
          exact: true,
        });
        await expect(linkedIn).toHaveAttribute("href", panel.linkedIn);
        const gitHub = article.getByRole("link", {
          name: "GitHub",
          exact: true,
        });
        await expect(gitHub).toHaveAttribute("href", panel.gitHub);
      }
      const hire = section.getByRole("link", { name: HIRE, exact: true });
      await expect(hire).toHaveAttribute("href", "/contact");
      await expect(hire).toBeVisible();
    }

  // On the new home, the section directly follows the Range.
  for (const width of WIDTHS) {
    await open(page, HOME_ROUTE, width);
    const follows = await page.evaluate(() => {
      const cabinet = document.getElementById("cabinet")!;
      const section = document.getElementById("people")!;
      const after =
        cabinet.compareDocumentPosition(section) &
        Node.DOCUMENT_POSITION_FOLLOWING;
      const between = [...document.querySelectorAll("main section")].filter(
        (s) =>
          cabinet.compareDocumentPosition(s) &
            Node.DOCUMENT_POSITION_FOLLOWING &&
          s.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING
      ).length;
      const below =
        section.getBoundingClientRect().top >=
        cabinet.getBoundingClientRect().bottom - 1;
      return { after: after !== 0, between, below };
    });
    expect(follows).toEqual({ after: true, between: 0, below: true });
  }

  // The separate About contact call, where drawn (pages-about-desktop only).
  await open(page, "/about", 1440);
  const call = page.locator('[data-board-section="about/contact"]');
  const start = call.getByRole("link", {
    name: "Start a project",
    exact: true,
  });
  await expect(start).toBeVisible();
  await expect(start).toHaveAttribute("href", "/contact");
  await open(page, "/about", 390);
  await expect(call).toBeHidden();
});

test("CV hidden until ready", async ({ page, request }, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(1_200_000);
  // As shipped by PRV-8: no CV is ready, so nothing links to /cv/ and no
  // button shows. Checked on PRV-8's own PR only: PRV-19 makes them ready.
  const own = ownPr();
  if ("range" in own) {
    const shipped = read("content/people.ts");
    expect(shipped.match(/ready: false/g)).toHaveLength(2);
    expect(shipped).not.toContain("ready: true");
    for (const route of ROUTES) {
      const html = await (await request.get(route)).text();
      expect(html).not.toContain('href="/cv/');
      expect(html).not.toContain("Download CV");
      for (const width of WIDTHS) {
        await open(page, route, width);
        await expect(page.locator('a[href^="/cv/"]')).toHaveCount(0);
        await expect(page.getByText("Download CV")).toHaveCount(0);
      }
    }
  }

  // Fixtures set both people's readiness and CV files explicitly, so they
  // test both states whatever the shipped content says.
  const PDF = "%PDF-1.4\n%fixture\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n";
  const fixture = (
    label: string,
    ready: { seth: boolean; christine: boolean },
    files: { seth: "pdf" | "dir" | "none"; christine: "pdf" | "dir" | "none" }
  ) => {
    const dir = copyRepo(label);
    const people = path.join(dir, "content/people.ts");
    const set = (id: "seth" | "christine") =>
      `PEOPLE.find((p) => p.id === "${id}")!.cv.ready = ${ready[id]};\n`;
    writeFileSync(
      people,
      `${readFileSync(people, "utf8")}\n${set("seth")}${set("christine")}`
    );
    const cvDir = path.join(dir, "public/cv");
    rmSync(cvDir, { recursive: true, force: true });
    mkdirSync(cvDir, { recursive: true });
    for (const id of ["seth", "christine"] as const) {
      const file = path.join(cvDir, `${id}.pdf`);
      if (files[id] === "pdf") writeFileSync(file, PDF);
      if (files[id] === "dir") mkdirSync(file);
    }
    return dir;
  };
  const failing = [
    // Ready and its PDF absent: the build stops and names the missing CV.
    {
      label: "cv-missing",
      files: { seth: "none", christine: "pdf" },
      message:
        "Seth Palileo's CV is marked ready, but public/cv/seth.pdf is missing",
    },
    // Ready and a directory where its PDF should be: not a file to serve.
    {
      label: "cv-directory",
      files: { seth: "dir", christine: "pdf" },
      message:
        "Seth Palileo's CV is marked ready, but public/cv/seth.pdf is not a file",
    },
  ] as const;
  for (const { label, files, message } of failing) {
    const dir = fixture(label, { seth: true, christine: false }, files);
    try {
      const result = build(dir);
      expect(typeof result.status, label).toBe("number");
      expect(result.status, `${label}: ${result.output.slice(-2000)}`).not.toBe(
        0
      );
      expect(result.output, label).toContain(message);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // Seth ready with his fixture PDF, Christine not ready although hers is
  // there: the build succeeds, Seth's panel links to the configured path,
  // and Christine's shows no CV link.
  const present = fixture(
    "cv-present",
    { seth: true, christine: false },
    { seth: "pdf", christine: "pdf" }
  );
  try {
    const result = build(present);
    expect(result.status, result.output.slice(-3000)).toBe(0);
    for (const route of ["about", "index"]) {
      const html = builtHtml(present, route);
      const seth = panelHtml(html, "seth");
      const christine = panelHtml(html, "christine");
      expect(seth, route).toContain('href="/cv/seth.pdf"');
      expect(seth, route).toContain("Download CV (PDF)");
      expect(christine, route).not.toContain('href="/cv/');
      expect(christine, route).not.toContain("Download CV");
    }
  } finally {
    rmSync(present, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Images: committed variants and Cloudinary transforms, never /_next/image.

const URLS: string[] = (
  JSON.parse(read("e2e/fixtures/urls.json")) as { urls: string[] }
).urls;

/** Every Cloudinary image the content names, as written. */
function contentCloudinary(): Set<string> {
  const files = git(["ls-files", "content"]).split("\n").filter(Boolean);
  const found = new Set<string>();
  for (const file of files)
    for (const m of read(file).matchAll(
      /https:\/\/res\.cloudinary\.com\/[^\s"')<>]+/g
    ))
      found.add(m[0]);
  return found;
}

const TRANSFORM =
  /^(https:\/\/res\.cloudinary\.com\/dg0t8ipwi\/.*?\/upload\/)f_auto,q_auto,w_(\d+)\/(.+)$/;

/** The source asset a served image URL stands for. */
function assetOf(url: string): string {
  const m = TRANSFORM.exec(url);
  return m ? `${m[1]}${m[3]}` : url;
}

/** The variant a served path is, from the manifest, or undefined. */
function variantOf(pathname: string) {
  for (const entry of Object.values(manifest().images))
    for (const v of entry.variants) if (v.src === pathname) return v;
  return undefined;
}

/** The manifest entry (its logical src, e.g. `/img/seth`) a variant is of. */
function entryOf(pathname: string): string | undefined {
  for (const [key, entry] of Object.entries(manifest().images))
    if (entry.variants.some((v) => v.src === pathname)) return key;
  return undefined;
}

/**
 * A srcset's candidate URLs, split as the HTML parser splits them: a URL runs
 * to the next whitespace (Cloudinary URLs hold commas) less any trailing
 * commas, and its descriptors, if any, run to the next comma outside
 * parentheses.
 */
function candidatesOf(srcset: string): string[] {
  const space = /[\t\n\f\r ]/;
  const urls: string[] = [];
  let i = 0;
  while (i < srcset.length) {
    while (i < srcset.length && (space.test(srcset[i]) || srcset[i] === ","))
      i++;
    const start = i;
    while (i < srcset.length && !space.test(srcset[i])) i++;
    const token = srcset.slice(start, i);
    const url = token.replace(/,+$/, "");
    if (url === token) {
      for (let depth = 0; i < srcset.length; i++) {
        if (srcset[i] === "(") depth++;
        else if (srcset[i] === ")") depth = Math.max(0, depth - 1);
        else if (srcset[i] === "," && depth === 0) break;
      }
    }
    if (url) urls.push(url);
  }
  return urls;
}

/**
 * The post or case photo a local URL is, `/blog/<slug>/<name>` for PRV-16's
 * `/blog/<slug>/<name>-<width>.webp`, when a variant manifest (a JSON file in
 * `public/blog/<slug>/`) lists it by URL or file name; or `/work/<slug>/<name>`
 * for a case study's `/work/<slug>/<name>-<width>.webp`, when
 * `public/work/<slug>/photos.json` lists that exact URL in the `variants` of
 * one of its entries and the file exists; else undefined.
 */
function postPhotoOf(pathname: string, root = ROOT): string | undefined {
  const m = /^\/(blog|work)\/([a-z0-9-]+)\/([a-z0-9-]+)-\d+\.webp$/.exec(
    pathname
  );
  if (!m) return undefined;
  const dir = path.join(root, "public", m[1], m[2]);
  if (m[1] === "work") {
    const list = path.join(dir, "photos.json");
    if (!existsSync(list) || !existsSync(path.join(root, "public", pathname)))
      return undefined;
    const entries: unknown = JSON.parse(readFileSync(list, "utf8"));
    const listed =
      Array.isArray(entries) &&
      entries.some(
        (e: unknown) =>
          typeof e === "object" &&
          e !== null &&
          "variants" in e &&
          Array.isArray(e.variants) &&
          e.variants.some(
            (v: unknown) =>
              typeof v === "object" &&
              v !== null &&
              "url" in v &&
              v.url === pathname
          )
      );
    return listed ? `/work/${m[2]}/${m[3]}` : undefined;
  }
  const names = [pathname, path.posix.basename(pathname)];
  const lists = (value: unknown): boolean =>
    typeof value === "string"
      ? names.includes(value)
      : typeof value === "object" && value !== null
        ? Object.values(value).some(lists)
        : false;
  const manifests = existsSync(dir)
    ? readdirSync(dir).filter((f) => f.endsWith(".json"))
    : [];
  return manifests.some((f) =>
    lists(JSON.parse(readFileSync(path.join(dir, f), "utf8")))
  )
    ? `/blog/${m[2]}/${m[3]}`
    : undefined;
}

/**
 * The source one served image URL stands for: a local variant's manifest
 * entry (the site's, or a post's), a Cloudinary transform's asset, or
 * undefined for anything else.
 */
function sourceOf(url: string, root = ROOT): string | undefined {
  if (url.startsWith("/")) return entryOf(url) ?? postPhotoOf(url, root);
  return TRANSFORM.test(url) ? assetOf(url) : undefined;
}

interface Slot {
  src: string;
  srcset: string;
}

/**
 * What is wrong with one image slot: its fallback must stand for a
 * committed photo or a Cloudinary asset the content names, and every srcset
 * candidate must stand for that same source.
 */
function slotProblems(
  slot: Slot,
  assets: ReadonlySet<string>,
  root = ROOT
): string[] {
  const expected = sourceOf(slot.src, root);
  if (!expected)
    return [`${slot.src} is not a listed variant or a Cloudinary transform`];
  const problems: string[] = [];
  if (!expected.startsWith("/") && !assets.has(expected))
    problems.push(`${slot.src} names an asset no content names`);
  for (const candidate of candidatesOf(slot.srcset)) {
    const stands = sourceOf(candidate, root);
    if (stands !== expected)
      problems.push(
        `${candidate} stands for ${stands ?? "nothing served"}, not ${expected}`
      );
  }
  // A case's own `/work/` screenshot is one sized WebP served as it is, so it
  // has no srcset; every other local photo and Cloudinary image needs one.
  if (candidatesOf(slot.srcset).length === 0 && !slot.src.startsWith("/work/"))
    problems.push(`${slot.src} has no srcset`);
  return problems;
}

const SMALLEST = 400;

/** One picture on a page: what it names and how wide it is drawn. */
interface Drawn {
  /** Every path its src and srcset name. */
  named: string[];
  /** Its layout width in CSS px (0 when it is not drawn). */
  width: number;
  /** The capture's id for this element, to tie it to its requests. */
  picture?: number;
}

/** One load of a picture: the path it fetched and its width at that moment. */
interface Load {
  src: string;
  width: number;
  picture?: number;
}

/**
 * One browser request charged to one picture that could have made it: the
 * path, the picture's width when it asked, which picture it was, and which
 * request it was (one request is charged to every picture that could have
 * made it). `superseded` when that picture asked for other sources before it
 * loaded the path. `replaces` names the superseded request this one replaced:
 * the request from the picture's very next ask after that one.
 */
interface Start {
  src: string;
  width: number;
  picture: number;
  request: number;
  superseded: boolean;
  replaces?: number;
}

/** What the capture does with a request it has seen. */
interface CaptureHooks {
  /** Runs before the capture reads the page for a request. */
  beforeClaim?: (src: string) => Promise<void> | void;
  /** May delay a response, or abort it. */
  hold?: (src: string) => Promise<"abort" | void> | void;
}

/** One time a picture asked for sources: what it named, its width then. */
interface Ask {
  picture: number;
  names: string[];
  width: number;
}

/** One request charged to one ask that names its URL. */
interface Charge {
  ask: number;
  url: string;
  request: number;
  loaded: boolean;
}

interface PageWindow {
  __loads: Load[];
  __idOf: (el: Element) => number;
  __claim: (url: string) => number;
  __requests: number;
  __starts: () => Start[];
}

/**
 * Records every picture load, and every time a picture asks for a source,
 * with the paths it names and its width at that moment. The page does this
 * itself when a src, srcset or sizes is set or a picture is inserted, so what
 * a request is charged to does not depend on when the test reads the page.
 *
 * Chromium does not say which picture made a request: its initiator data
 * gives a parser position or a script stack, never an element, and a picture
 * can start a request another picture only named (a lazy image's deferred
 * one). So each request is charged to every ask that names its URL and has
 * not been charged with it yet. The picture that made it is always among
 * them, at its width when it asked. A request charged to more than one
 * picture is shared, and the size check holds it to each.
 *
 * A charge is superseded when its picture later asked for sources that no
 * longer name the URL, before it loaded it. `hooks` may delay a request's
 * claim, or hold or abort its response.
 */
async function captureImages(
  context: BrowserContext,
  hooks: CaptureHooks = {}
) {
  await context.addInitScript(() => {
    const w = window as unknown as PageWindow;
    const ids = new WeakMap<Element, number>();
    let next = 0;
    w.__idOf = (el) => {
      let id = ids.get(el);
      if (id === undefined) ids.set(el, (id = next++));
      return id;
    };
    const width = (el: HTMLImageElement) =>
      el.offsetWidth || el.getBoundingClientRect().width;
    const named = (el: HTMLImageElement) =>
      [
        el.getAttribute("src") ?? "",
        ...(el.getAttribute("srcset") ?? "")
          .split(",")
          .map((c) => c.trim().split(/\s+/)[0]),
      ]
        .filter(Boolean)
        .map((u) => new URL(u, location.href).href);
    const asks: Ask[] = [];
    const charges: Charge[] = [];
    const ask = (el: HTMLImageElement) => {
      const names = named(el);
      if (names.length)
        asks.push({ picture: w.__idOf(el), names, width: width(el) });
    };
    new MutationObserver((records) => {
      const changed = new Set<HTMLImageElement>();
      for (const r of records) {
        if (r.type === "attributes" && r.target instanceof HTMLImageElement)
          changed.add(r.target);
        for (const node of r.addedNodes)
          if (node instanceof HTMLImageElement) changed.add(node);
          else if (node instanceof Element)
            node.querySelectorAll("img").forEach((i) => changed.add(i));
      }
      changed.forEach(ask);
    }).observe(document, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["src", "srcset", "sizes"],
    });
    w.__loads = [];
    document.addEventListener(
      "load",
      (event) => {
        const el = event.target;
        if (!(el instanceof HTMLImageElement) || !el.currentSrc) return;
        const href = new URL(el.currentSrc, location.href).href;
        const picture = w.__idOf(el);
        w.__loads.push({
          src: new URL(href).pathname,
          width: width(el),
          picture,
        });
        for (const c of charges)
          if (c.url === href && asks[c.ask].picture === picture)
            c.loaded = true;
      },
      true
    );
    w.__requests = 0;
    w.__claim = (url) => {
      const request = w.__requests++;
      asks.forEach((a, i) => {
        if (
          a.names.includes(url) &&
          !charges.some((c) => c.ask === i && c.url === url)
        )
          charges.push({ ask: i, url, request, loaded: false });
      });
      return request;
    };
    // The picture's first later ask that no longer names the URL.
    const supersededBy = (c: Charge) =>
      asks.findIndex(
        (b, j) =>
          j > c.ask &&
          b.picture === asks[c.ask].picture &&
          !b.names.includes(c.url)
      );
    w.__starts = () => {
      const ordered = [...charges].sort(
        (x, y) => x.ask - y.ask || x.request - y.request
      );
      const by = new Map<Charge, number>();
      for (const c of ordered) {
        const j = c.loaded ? -1 : supersededBy(c);
        if (j >= 0) by.set(c, j);
      }
      return ordered.map((c) => {
        const replaced = [...by].find(([, j]) => j === c.ask)?.[0];
        return {
          src: new URL(c.url).pathname,
          width: asks[c.ask].width,
          picture: asks[c.ask].picture,
          request: c.request,
          superseded: by.has(c),
          ...(replaced ? { replaces: replaced.request } : {}),
        };
      });
    };
  });
  await context.route("**/img/**", async (route) => {
    const url = new URL(route.request().url());
    let verdict: "abort" | void = undefined;
    if (url.pathname.startsWith("/img/")) {
      await hooks.beforeClaim?.(url.pathname);
      try {
        await route
          .request()
          .frame()
          .page()
          .evaluate(
            (u) => (window as unknown as PageWindow).__claim(u),
            url.href
          );
      } catch {
        // A page mid-navigation has no capture yet: the request goes on.
      }
      verdict = await hooks.hold?.(url.pathname);
    }
    if (verdict === "abort") await route.abort().catch(() => {});
    else await route.continue().catch(() => {});
  });
}

/** The requests the page has asked for so far, as the capture charged them. */
const startsOf = (page: Page): Promise<Start[]> =>
  page.evaluate(() => (window as unknown as PageWindow).__starts());

/**
 * The requests that are wider than their picture needs. Each request is held
 * to every picture that could have made it: each one that names the path (a
 * picture can start a request, switch source and never fire `load` for it,
 * while another picture completes the same URL) and each load recorded for
 * it, at the width the picture had then. No more than twice that x DPR,
 * unless it is the smallest variant. A request no drawn picture can have made
 * is a problem too.
 *
 * `starts` (the capture's charges, made when each request began) adds two
 * things. A superseded request is held to the width each picture it is
 * charged to had when it asked, though that picture no longer names it. And
 * a replacement is held to its own start width instead of the width its
 * picture has when it loads: a request charged to that picture alone, from
 * the ask that superseded the request it `replaces`. Only when every request
 * for the path was charged, and each of the picture's requests for the path
 * is such a replacement. Every other request keeps the checks above.
 */
function oversized(
  loads: Load[],
  pictures: Drawn[],
  requested: string[],
  dpr: number,
  widthOf: (src: string) => number | undefined,
  starts: Start[] = []
): string[] {
  const problems = new Set<string>();
  const check = (src: string, wide: number, drawn: number) => {
    if (wide > 2 * drawn * dpr && wide !== SMALLEST)
      problems.add(`${src} for ${drawn}px at DPR ${dpr}`);
  };
  // The pictures each request was charged to.
  const chargedTo = new Map<number, Set<number>>();
  for (const s of starts)
    chargedTo.set(
      s.request,
      (chargedTo.get(s.request) ?? new Set()).add(s.picture)
    );
  const isReplacement = (s: Start) =>
    s.replaces !== undefined &&
    s.width > 0 &&
    chargedTo.get(s.request)?.size === 1 &&
    starts.some(
      (o) => o.request === s.replaces && o.picture === s.picture && o.superseded
    );
  for (const src of new Set(requested)) {
    const wide = widthOf(src);
    if (wide === undefined) {
      problems.add(`${src} is not a committed variant`);
      continue;
    }
    const all = starts.filter((s) => s.src === src);
    const mine = all.filter((s) => s.width > 0);
    const charged = new Set(all.map((s) => s.request)).size;
    const matched = requested.filter((r) => r === src).length <= charged;
    const settled = new Set(
      matched
        ? mine
            .filter(isReplacement)
            .map((s) => s.picture)
            .filter((p) =>
              all.every((s) => s.picture !== p || isReplacement(s))
            )
        : []
    );
    const makers = pictures.filter(
      (d) =>
        d.named.includes(src) &&
        d.width > 0 &&
        (d.picture === undefined || !settled.has(d.picture))
    );
    const made = loads.filter(
      (l) =>
        l.src === src && (l.picture === undefined || !settled.has(l.picture))
    );
    if (makers.length === 0 && made.length === 0 && mine.length === 0)
      problems.add(`${src} was asked for by no drawn picture`);
    for (const s of mine)
      if (s.superseded || settled.has(s.picture)) check(src, wide, s.width);
    for (const d of makers) check(src, wide, d.width);
    for (const l of made) check(src, wide, l.width);
  }
  return [...problems];
}

/** Every picture on the page: its capture id, what it names, how wide it is. */
function drawnPictures(page: Page): Promise<Drawn[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll("img")].map((el) => {
      const path = (u: string) => new URL(u, location.href).pathname;
      return {
        picture: (window as unknown as PageWindow).__idOf(el),
        named: [
          el.getAttribute("src") ?? "",
          ...(el.getAttribute("srcset") ?? "")
            .split(",")
            .map((c) => c.trim().split(/\s+/)[0]),
        ]
          .filter(Boolean)
          .map(path),
        width: el.offsetWidth,
      };
    })
  );
}

async function decoded(page: Page, selector: string) {
  const images = page.locator(selector);
  const count = await images.count();
  const out: { src: string; srcset: string; current: string; ok: boolean }[] =
    [];
  for (let i = 0; i < count; i++) {
    const img = images.nth(i);
    if (!(await img.isVisible())) continue;
    await img.scrollIntoViewIfNeeded();
    const complete = () => img.evaluate((el: HTMLImageElement) => el.complete);
    await expect.poll(complete, { timeout: 20_000 }).toBe(true);
    const ok = await img.evaluate((el: HTMLImageElement) =>
      el
        .decode()
        .then(() => el.naturalWidth > 0)
        .catch(() => false)
    );
    out.push({
      src: (await img.getAttribute("src")) ?? "",
      srcset: (await img.getAttribute("srcset")) ?? "",
      current: await img.evaluate((el: HTMLImageElement) => el.currentSrc),
      ok,
    });
  }
  return out;
}

test("sized variants, no optimiser", async ({ browser }, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(900_000);
  const optimiser: string[] = [];
  const watch = (page: Page) =>
    page.on("request", (r) => {
      if (new URL(r.url()).pathname.startsWith("/_next/image"))
        optimiser.push(`${page.url()} -> ${r.url()}`);
    });

  // The portraits: committed variants with the board's alt text, each
  // request no wider than twice what is drawn, or the smallest variant.
  for (const route of ROUTES)
    for (const width of WIDTHS)
      for (const dpr of [1, 2, 3]) {
        const context = await browser.newContext({
          viewport: SIZES[width],
          deviceScaleFactor: dpr,
        });
        // Every request when it starts and every load, each with its
        // picture's width at that moment.
        await captureImages(context);
        const page = await context.newPage();
        await stubVercelInsights(page);
        watch(page);
        const requested: string[] = [];
        page.on("request", (r) => {
          const p = new URL(r.url()).pathname;
          if (p.startsWith("/img/")) requested.push(p);
        });
        await page.goto(route);
        const at = `${route} at ${width}, DPR ${dpr}`;
        for (const panel of BOARD_PANELS) {
          const img = people(page).locator(`article#${panel.id} img`);
          await expect(img).toHaveCount(1);
          await img.scrollIntoViewIfNeeded();
          const loaded = () =>
            img.evaluate(
              (el: HTMLImageElement) => el.complete && el.naturalWidth > 0
            );
          await expect.poll(loaded).toBe(true);
          await expect(img).toHaveAttribute("alt", panel.name);
          await expect(img).toHaveAttribute("width", /^\d+$/);
          await expect(img).toHaveAttribute("height", /^\d+$/);
          const current = await img.evaluate(
            (el: HTMLImageElement) => new URL(el.currentSrc).pathname
          );
          expect(current, at).toMatch(
            new RegExp(`^/img/${panel.id}-(400|800|1200)\\.webp$`)
          );
        }
        expect(requested.length, at).toBeGreaterThan(0);
        // Every request against the picture that made it, once the page is
        // still: each picture's own drawn width, not the narrowest portrait's.
        await page.waitForLoadState("networkidle");
        const loads: Load[] = await page.evaluate(
          () => (window as unknown as PageWindow).__loads
        );
        const pictures = await drawnPictures(page);
        const starts = await startsOf(page);
        expect(
          oversized(
            loads,
            pictures,
            requested,
            dpr,
            (src) => variantOf(src)?.width,
            starts
          ),
          at
        ).toEqual([]);
        await context.close();
      }

  // Control: a portrait drawn at 112px that fetches the 1200 variant is
  // caught, even when it later switches to 400 and a wide picture still
  // shows the 1200 URL; a group photo drawn 1200px wide may fetch it; and a
  // request no drawn picture made, or one that is no variant, is caught.
  const width1200 = "/img/us-three-1200.webp";
  const widthOfControl = (src: string) =>
    ({ "/img/seth-400.webp": 400, "/img/seth-1200.webp": 1200 })[src] ??
    (src === width1200 ? 1200 : undefined);
  const portrait: Drawn = {
    named: ["/img/seth-400.webp", "/img/seth-1200.webp"],
    width: 112,
  };
  expect(
    oversized(
      [{ src: "/img/seth-1200.webp", width: 112 }],
      [portrait],
      ["/img/seth-1200.webp"],
      1,
      widthOfControl
    )
  ).toEqual(["/img/seth-1200.webp for 112px at DPR 1"]);
  const wide: Drawn = { named: ["/img/seth-1200.webp"], width: 1200 };
  expect(
    oversized(
      [
        { src: "/img/seth-1200.webp", width: 112 },
        { src: "/img/seth-400.webp", width: 112 },
        { src: "/img/seth-1200.webp", width: 1200 },
      ],
      [portrait, wide],
      ["/img/seth-1200.webp", "/img/seth-400.webp"],
      1,
      widthOfControl
    )
  ).toEqual(["/img/seth-1200.webp for 112px at DPR 1"]);
  expect(
    oversized(
      [
        { src: "/img/seth-400.webp", width: 112 },
        { src: width1200, width: 1200 },
      ],
      [],
      ["/img/seth-400.webp", width1200],
      1,
      widthOfControl
    )
  ).toEqual([]);
  // The portrait's 1200 request was superseded before it loaded, so the only
  // load of that URL is the wide picture's: the portrait still names it.
  expect(
    oversized(
      [
        { src: "/img/seth-400.webp", width: 112 },
        { src: "/img/seth-1200.webp", width: 1200 },
      ],
      [portrait, wide],
      ["/img/seth-1200.webp", "/img/seth-400.webp"],
      1,
      widthOfControl
    )
  ).toEqual(["/img/seth-1200.webp for 112px at DPR 1"]);
  // A request with no recorded load is held to the pictures that name it.
  expect(
    oversized([], [portrait], ["/img/seth-1200.webp"], 1, widthOfControl)
  ).toEqual(["/img/seth-1200.webp for 112px at DPR 1"]);
  expect(oversized([], [], ["/img/seth-400.webp"], 1, widthOfControl)).toEqual([
    "/img/seth-400.webp was asked for by no drawn picture",
  ]);
  expect(oversized([], [], ["/img/x.webp"], 1, widthOfControl)).toEqual([
    "/img/x.webp is not a committed variant",
  ]);

  // Every route in urls.json at both board widths: no optimiser request,
  // and each next/image slot in view serves one source throughout (its
  // fallback and every srcset candidate), and the candidate the browser
  // picked decodes.
  const assets = contentCloudinary();
  expect(assets.size).toBeGreaterThan(0);
  // Control: a candidate naming another of the content's own assets is
  // caught, as is one off the transform.
  const [one, other] = [...assets];
  const sized = (asset: string, w: number) =>
    asset.replace("/upload/", `/upload/f_auto,q_auto,w_${w}/`);
  const good = {
    src: sized(one, 640),
    srcset: `${sized(one, 640)} 640w, ${sized(one, 1080)} 1080w`,
  };
  expect(slotProblems(good, assets)).toEqual([]);
  const swapped = {
    ...good,
    srcset: `${sized(one, 640)} 640w, ${sized(other, 1080)} 1080w`,
  };
  expect(slotProblems(swapped, assets)).toEqual([
    `${sized(other, 1080)} stands for ${other}, not ${one}`,
  ]);
  const mixed = {
    src: "/img/seth-400.webp",
    srcset: "/img/seth-400.webp 1x, /img/christine-800.webp 2x",
  };
  expect(slotProblems(mixed, assets)).toEqual([
    "/img/christine-800.webp stands for /img/christine, not /img/seth",
  ]);
  // Every candidate counts, whatever whitespace sits around its delimiter or
  // whether it has a descriptor: a wrong asset before " ," is caught.
  expect(
    candidatesOf("a.webp 1x,b.webp 2x , c.webp\t3x\n,d.webp, e.webp 5x")
  ).toEqual(["a.webp", "b.webp", "c.webp", "d.webp", "e.webp"]);
  const spaced = {
    ...good,
    srcset: `${sized(other, 640)} 640w , ${sized(one, 1080)} 1080w`,
  };
  expect(candidatesOf(spaced.srcset)).toEqual([
    sized(other, 640),
    sized(one, 1080),
  ]);
  expect(slotProblems(spaced, assets)).toEqual([
    `${sized(other, 640)} stands for ${other}, not ${one}`,
  ]);
  // A post's photos (PRV-16) stand for the photo their post manifest lists
  // them under; an unlisted one, or a candidate of another photo, is caught.
  const site = mkdtempSync(path.join(tmpdir(), "prv8-post-"));
  try {
    mkdirSync(path.join(site, "public/blog/trip"), { recursive: true });
    writeFileSync(
      path.join(site, "public/blog/trip/photos.json"),
      JSON.stringify({
        photos: [
          { variants: [{ url: "/blog/trip/day-one-800.webp", width: 800 }] },
          { variants: [{ url: "/blog/trip/day-one-1600.webp", width: 1600 }] },
          { variants: [{ url: "day-two-800.webp", width: 800 }] },
        ],
      })
    );
    const post = {
      src: "/blog/trip/day-one-800.webp",
      srcset: "/blog/trip/day-one-800.webp 1x, /blog/trip/day-one-1600.webp 2x",
    };
    expect(slotProblems(post, assets, site)).toEqual([]);
    expect(
      slotProblems(
        { ...post, srcset: `${post.srcset}, /blog/trip/day-two-800.webp 3x` },
        assets,
        site
      )
    ).toEqual([
      "/blog/trip/day-two-800.webp stands for /blog/trip/day-two, not /blog/trip/day-one",
    ]);
    expect(
      slotProblems(
        {
          src: "/blog/trip/day-three-800.webp",
          srcset: "/blog/trip/day-three-800.webp 1x",
        },
        assets,
        site
      )
    ).toEqual([
      "/blog/trip/day-three-800.webp is not a listed variant or a Cloudinary transform",
    ]);
    // A case's own screenshot (PRV-13) is listed in `photos.json` by its exact
    // URL and, served as it is, needs no srcset; one that is unlisted, listed
    // only in other JSON, missing from disk or beside a missing candidate, or
    // a post photo without a srcset, is caught.
    const work = path.join(site, "public/work/trip");
    mkdirSync(work, { recursive: true });
    for (const f of ["lead-1440.webp", "unlisted-960.webp"])
      writeFileSync(path.join(work, f), "x");
    writeFileSync(
      path.join(work, "photos.json"),
      JSON.stringify([
        { variants: [{ url: "/work/trip/lead-1440.webp", width: 1440 }] },
        { variants: [{ url: "/work/trip/gone-960.webp", width: 960 }] },
      ])
    );
    writeFileSync(
      path.join(work, "notes.json"),
      JSON.stringify({ description: "unlisted-960.webp" })
    );
    const work1 = { src: "/work/trip/lead-1440.webp", srcset: "" };
    expect(slotProblems(work1, assets, site)).toEqual([]);
    const notListed = (u: string) =>
      `${u} is not a listed variant or a Cloudinary transform`;
    expect(
      slotProblems(
        { src: "/work/trip/other-960.webp", srcset: "" },
        assets,
        site
      )
    ).toEqual([notListed("/work/trip/other-960.webp")]);
    // On disk but named only in a metadata field of another JSON file.
    expect(
      slotProblems(
        { src: "/work/trip/unlisted-960.webp", srcset: "" },
        assets,
        site
      )
    ).toEqual([notListed("/work/trip/unlisted-960.webp")]);
    // Listed but not on disk, as the fallback and as a decoy candidate.
    expect(
      slotProblems(
        { src: "/work/trip/gone-960.webp", srcset: "" },
        assets,
        site
      )
    ).toEqual([notListed("/work/trip/gone-960.webp")]);
    expect(
      slotProblems(
        { ...work1, srcset: "/work/trip/gone-960.webp 2x" },
        assets,
        site
      )
    ).toEqual([
      "/work/trip/gone-960.webp stands for nothing served, not /work/trip/lead",
    ]);
    expect(
      slotProblems(
        { src: "/blog/trip/day-one-800.webp", srcset: "" },
        assets,
        site
      )
    ).toEqual(["/blog/trip/day-one-800.webp has no srcset"]);
  } finally {
    rmSync(site, { recursive: true, force: true });
  }
  let cloudinary = 0;
  for (const width of WIDTHS)
    for (const route of URLS) {
      const at = `${route} at ${width}`;
      const context = await browser.newContext({ viewport: SIZES[width] });
      const page = await context.newPage();
      await stubVercelInsights(page);
      watch(page);
      const response = await page.goto(route);
      expect(response?.status(), at).toBe(200);
      await page.waitForLoadState("networkidle");
      for (const image of await decoded(page, "img[data-nimg]")) {
        expect(slotProblems(image, assets), `${at}: ${image.src}`).toEqual([]);
        const offered = [image.src, ...candidatesOf(image.srcset)].map(
          (u) => new URL(u, page.url()).href
        );
        expect(offered, `${at}: the picked candidate`).toContain(image.current);
        // Every file a case image names is served and is a WebP, not just the
        // candidate the browser picked.
        for (const url of offered.filter((u) => u.includes("/work/"))) {
          const res = await page.request.get(url);
          expect(res.status(), `${at}: ${url} is served`).toBe(200);
          const head = (await res.body()).subarray(0, 12).toString("latin1");
          expect(
            head.startsWith("RIFF") && head.endsWith("WEBP"),
            `${at}: ${url} is a WebP`
          ).toBe(true);
        }
        expect(image.ok, `${at}: ${image.current} decodes`).toBe(true);
        if (!image.src.startsWith("/")) cloudinary++;
      }
      await context.close();
    }
  expect(cloudinary).toBeGreaterThan(0);
  expect(optimiser).toEqual([]);
});

/**
 * A capture-wrapped page on the home route with its Seth portrait loaded,
 * ready to have a request planted on it.
 */
async function plantedPortrait(browser: Browser, hooks: CaptureHooks) {
  const context = await browser.newContext({
    viewport: SIZES[1440],
    deviceScaleFactor: 1,
  });
  await captureImages(context, hooks);
  const page = await context.newPage();
  await stubVercelInsights(page);
  await page.goto(HOME_ROUTE);
  const portrait = people(page).locator("article#seth img");
  await expect(portrait).toHaveCount(1);
  await portrait.scrollIntoViewIfNeeded();
  await expect
    .poll(() =>
      portrait.evaluate(
        (el: HTMLImageElement) => el.complete && el.naturalWidth > 0
      )
    )
    .toBe(true);
  await page.waitForLoadState("networkidle");
  const pageLoads = () =>
    page.evaluate(() => (window as unknown as PageWindow).__loads);
  // Only what the plant does is judged from here.
  const requestsBefore = await page.evaluate(
    () => (window as unknown as PageWindow).__requests
  );
  const loadsBefore = (await pageLoads()).length;
  const requested: string[] = [];
  page.on("request", (r) => {
    const p = new URL(r.url()).pathname;
    if (p.startsWith("/img/")) requested.push(p);
  });
  return {
    context,
    page,
    portrait,
    requested,
    starts: async () =>
      (await startsOf(page)).filter((s) => s.request >= requestsBefore),
    loads: async () => (await pageLoads()).slice(loadsBefore),
    id: await portrait.evaluate((el) =>
      (window as unknown as PageWindow).__idOf(el)
    ),
    draw: (width: number) =>
      portrait.evaluate((el: HTMLImageElement, w) => {
        el.style.setProperty("width", `${w}px`, "important");
        el.style.setProperty("max-width", "none", "important");
        return el.offsetWidth;
      }, width),
    // A query keeps the browser from answering out of its memory cache; the
    // path, which the check reads, is the variant's.
    ask: (src: string, tag: string) =>
      portrait.evaluate((el: HTMLImageElement, url) => {
        el.removeAttribute("srcset");
        el.removeAttribute("sizes");
        el.src = url;
      }, `${src}?planted=${tag}`),
  };
}

const PLANT = {
  dpr: 1,
  first: "/img/seth-1200.webp",
  replacement: "/img/seth-800.webp",
  // The first is over budget at its own width. The replacement is in budget
  // at the width it is asked for at, over budget at the first's width and
  // again at the width the portrait has when it loads.
  widths: [112, 420, 150],
  widthOf: (src: string) => variantOf(src)?.width,
};

test("a planted superseded oversized portrait request fails the size check", async ({
  browser,
}, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(120_000);
  const { dpr, first, replacement, widthOf } = PLANT;
  const [w1, w2, w3] = PLANT.widths;
  expect(widthOf(first)).toBe(1200);
  expect(widthOf(replacement)).toBe(800);
  expect(widthOf(replacement)).toBeGreaterThan(SMALLEST);
  expect(widthOf(replacement)! > 2 * w1 * dpr).toBe(true);
  expect(widthOf(replacement)! <= 2 * w2 * dpr).toBe(true);
  expect(widthOf(replacement)! > 2 * w3 * dpr).toBe(true);

  const gates = new Map<string, (verdict?: "abort") => void>();
  const held = new Map<string, Promise<"abort" | void>>();
  const plant = await plantedPortrait(browser, {
    hold: (src) => {
      if (src !== first && src !== replacement) return;
      const promise = new Promise<"abort" | void>((resolve) =>
        gates.set(src, resolve)
      );
      held.set(src, promise);
      return promise;
    },
  });
  const { page, portrait, id, draw, ask, requested } = plant;

  // The oversized request, at the first width.
  expect(await draw(w1)).toBe(w1);
  await ask(first, "first");
  await expect.poll(async () => (await plant.starts()).length).toBe(1);
  // Resize, then replace the candidate before the first one loads.
  expect(await draw(w2)).toBe(w2);
  await ask(replacement, "replacement");
  await expect.poll(async () => (await plant.starts()).length).toBe(2);
  // Both requests are recorded against the same portrait, each with its own
  // candidate and the width at the moment it started. The second replaces
  // the first.
  const [original, replacing] = await plant.starts();
  expect(replacing.request).not.toBe(original.request);
  expect(await plant.starts()).toEqual([
    {
      src: first,
      width: w1,
      picture: id,
      request: original.request,
      superseded: true,
    },
    {
      src: replacement,
      width: w2,
      picture: id,
      request: replacing.request,
      superseded: false,
      replaces: original.request,
    },
  ]);
  // Third width, held while the replacement's response is held.
  expect(await draw(w3)).toBe(w3);
  expect(await plant.loads()).toEqual([]);
  gates.get(replacement)?.();
  await expect.poll(async () => (await plant.loads()).length).toBe(1);
  expect(
    await portrait.evaluate((el: HTMLImageElement) => el.naturalWidth > 0)
  ).toBe(true);
  const loads = await plant.loads();
  expect(loads).toEqual([{ src: replacement, width: w3, picture: id }]);
  // The original never fired load; the portrait is still at the third width.
  expect(loads.some((l) => l.src === first)).toBe(false);
  expect(await portrait.evaluate((el: HTMLElement) => el.offsetWidth)).toBe(w3);
  expect(requested).toEqual([first, replacement]);

  const pictures = await drawnPictures(page);
  const starts = await plant.starts();
  expect(oversized(loads, pictures, requested, dpr, widthOf, starts)).toEqual([
    `${first} for ${w1}px at DPR ${dpr}`,
  ]);
  // Control: without the start records the replacement is judged at the
  // portrait's final width and fails, which is why they are recorded.
  expect(oversized(loads, pictures, requested, dpr, widthOf)).toContain(
    `${replacement} for ${w3}px at DPR ${dpr}`
  );
  gates.get(first)?.("abort");
  await held.get(first);
  await plant.context.close();
});

test("a superseded request keeps its initiator when the page changes before the capture reads it", async ({
  browser,
}, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(120_000);
  const { dpr, first, replacement, widthOf } = PLANT;
  const [w1, w2] = PLANT.widths;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const plant = await plantedPortrait(browser, {
    // The capture may not look at the page for the first request until the
    // page has moved on.
    beforeClaim: (src) => (src === first ? gate : undefined),
  });
  const { page, id, draw, ask, requested } = plant;
  const asked = page.waitForRequest((r) => r.url().includes(`${first}?`));
  expect(await draw(w1)).toBe(w1);
  await ask(first, "first");
  await asked;
  // The page replaces the candidate, resizes the portrait, and a second,
  // wider picture comes to name the original URL, all before the capture
  // reads anything.
  expect(await draw(w2)).toBe(w2);
  await ask(replacement, "replacement");
  const wide = await page.evaluate((url) => {
    const img = document.createElement("img");
    img.alt = "";
    img.style.width = "700px";
    img.src = url;
    document.body.append(img);
    return img.offsetWidth;
  }, `${first}?planted=first`);
  expect(wide).toBe(700);
  release();
  await expect
    .poll(async () => (await plant.starts()).length)
    .toBeGreaterThanOrEqual(2);
  await expect
    .poll(async () => (await plant.loads()).map((l) => l.src).sort())
    .toEqual([first, replacement].sort());
  const loads = await plant.loads();
  const starts = await plant.starts();
  // The portrait's two requests keep their own widths. The wide picture
  // named the original URL before the capture read the page, so that
  // request is charged to it too, at its own width.
  const [original, replacing] = starts;
  expect(starts).toEqual([
    {
      src: first,
      width: w1,
      picture: id,
      request: original.request,
      superseded: true,
    },
    {
      src: replacement,
      width: w2,
      picture: id,
      request: replacing.request,
      superseded: false,
      replaces: original.request,
    },
    {
      src: first,
      width: 700,
      picture: expect.any(Number),
      request: original.request,
      superseded: false,
    },
  ]);
  expect(starts[2].picture).not.toBe(id);
  // The wide picture, not the portrait, completed the original URL.
  expect(loads.find((l) => l.src === first)?.width).toBe(700);
  const pictures = await drawnPictures(page);
  expect(oversized(loads, pictures, requested, dpr, widthOf, starts)).toEqual([
    `${first} for ${w1}px at DPR ${dpr}`,
  ]);
  await plant.context.close();
});

test("a request a lazy picture only named is still charged to the portrait that made it", async ({
  browser,
}, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(120_000);
  const { dpr, first, replacement, widthOf } = PLANT;
  const [w1, w2] = PLANT.widths;
  let settle!: (verdict: "abort") => void;
  const original = new Promise<"abort">((resolve) => (settle = resolve));
  const plant = await plantedPortrait(browser, {
    // The original never loads.
    hold: (src) => (src === first ? original : undefined),
  });
  const { page, id, draw, ask, requested } = plant;
  // A 700px lazy picture far below the fold names the original URL first,
  // and asks the network for nothing.
  const lazy = await page.evaluate((url) => {
    const img = document.createElement("img");
    img.alt = "";
    img.loading = "lazy";
    img.style.cssText = "position:absolute;top:30000px;left:0;width:700px";
    img.src = url;
    document.body.append(img);
    return new Promise<{ width: number; id: number }>((resolve) =>
      requestAnimationFrame(() =>
        requestAnimationFrame(() =>
          resolve({
            width: img.offsetWidth,
            id: (window as unknown as PageWindow).__idOf(img),
          })
        )
      )
    );
  }, `${first}?planted=first`);
  expect(lazy.width).toBe(700);
  expect(requested).toEqual([]);
  // The portrait asks for the same URL at the first width, then replaces it.
  expect(await draw(w1)).toBe(w1);
  await ask(first, "first");
  await expect
    .poll(async () => (await plant.starts()).some((s) => s.src === first))
    .toBe(true);
  expect(await draw(w2)).toBe(w2);
  await ask(replacement, "replacement");
  await expect.poll(async () => (await plant.loads()).length).toBe(1);
  const loads = await plant.loads();
  expect(loads).toEqual([{ src: replacement, width: w2, picture: id }]);
  expect(requested).toEqual([first, replacement]);

  const pictures = await drawnPictures(page);
  const starts = await plant.starts();
  expect(oversized(loads, pictures, requested, dpr, widthOf, starts)).toEqual([
    `${first} for ${w1}px at DPR ${dpr}`,
  ]);
  // The one request for the original is charged to both pictures that name
  // it, each at its own width, and only the portrait's is superseded.
  const [shared, own, replacing] = starts;
  expect(own.request).toBe(shared.request);
  expect(starts).toEqual([
    {
      src: first,
      width: 700,
      picture: lazy.id,
      request: shared.request,
      superseded: false,
    },
    {
      src: first,
      width: w1,
      picture: id,
      request: shared.request,
      superseded: true,
    },
    {
      src: replacement,
      width: w2,
      picture: id,
      request: replacing.request,
      superseded: false,
      replaces: shared.request,
    },
  ]);
  settle("abort");
  await plant.context.close();
});

test("one frame, a pair", async ({ page }, testInfo) => {
  chromiumOnly(testInfo);
  for (const route of ROUTES)
    for (const width of WIDTHS) {
      await open(page, route, width);
      const at = `${route} at ${width}`;
      const frame = page.locator("section#people > div:has(> article)");
      await expect(frame, at).toHaveCount(1);
      const shape = await frame.evaluate((el) => {
        const probe = document.createElement("span");
        probe.style.color = "var(--ink)";
        document.body.appendChild(probe);
        const ink = getComputedStyle(probe).color;
        probe.remove();
        const cs = getComputedStyle(el);
        const sides = ["Top", "Right", "Bottom", "Left"] as const;
        const kids = [...el.children] as HTMLElement[];
        const box = (e: Element) => {
          const r = e.getBoundingClientRect();
          return {
            top: r.top,
            bottom: r.bottom,
            left: r.left,
            right: r.right,
            width: r.width,
            height: r.height,
          };
        };
        return {
          border: sides.map((s) =>
            cs.getPropertyValue(`border-${s.toLowerCase()}-width`)
          ),
          colours: sides.map((s) =>
            cs.getPropertyValue(`border-${s.toLowerCase()}-color`)
          ),
          ink,
          radius: cs.borderTopLeftRadius,
          tags: kids.map((k) => k.tagName),
          ruleBackground: getComputedStyle(kids[1]).backgroundColor,
          first: box(kids[0]),
          rule: box(kids[1]),
          second: box(kids[2]),
        };
      });
      expect(shape.border, at).toEqual(["1px", "1px", "1px", "1px"]);
      expect(shape.colours, at).toEqual([
        shape.ink,
        shape.ink,
        shape.ink,
        shape.ink,
      ]);
      expect(shape.radius, at).toBe("14px");
      expect(shape.tags, at).toEqual(["ARTICLE", "DIV", "ARTICLE"]);
      expect(shape.ruleBackground, at).toBe(shape.ink);
      const { first, rule, second } = shape;
      if (width === 1440) {
        // Side by side, split by a 1px ink rule.
        expect(rule.width, at).toBe(1);
        expect(Math.abs(first.top - second.top), at).toBeLessThan(1);
        expect(first.right, at).toBeLessThanOrEqual(rule.left + 0.5);
        expect(rule.right, at).toBeLessThanOrEqual(second.left + 0.5);
      } else {
        // Stacked, with the rule between.
        expect(rule.height, at).toBe(1);
        expect(first.bottom, at).toBeLessThanOrEqual(rule.top + 0.5);
        expect(rule.bottom, at).toBeLessThanOrEqual(second.top + 0.5);
        expect(Math.abs(first.left - second.left), at).toBeLessThan(1);
      }
      // No group photo: the section's only pictures are the two portraits.
      const pictures = people(page).locator("img");
      await expect(pictures).toHaveCount(2);
      const srcs = await pictures.evaluateAll((els) =>
        els.map((e) => (e as HTMLImageElement).currentSrc)
      );
      const group = srcs.filter((s) => s.includes("us-three"));
      expect(group, at).toEqual([]);
      const cards = await detectCards(page, "section#people");
      expect(cards.grids, at).toEqual([]);
    }
});

test("about reuses the pair", async ({ page, request }, testInfo) => {
  chromiumOnly(testInfo);
  const response = await request.get("/about");
  expect(response.status()).toBe(200);
  const DRAWN = {
    1440: ["about/title", "about/people", "about/believe", "about/contact"],
    390: ["about/title", "about/people", "about/believe"],
  };
  for (const width of WIDTHS) {
    await open(page, "/about", width);
    await expect(page).toHaveTitle("About | StudioSC");
    const order = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("main [data-board-section]")]
        .filter(
          (el) =>
            el.getClientRects().length > 0 &&
            getComputedStyle(el).visibility !== "hidden"
        )
        .sort(
          (a, b) =>
            a.getBoundingClientRect().top - b.getBoundingClientRect().top
        )
        .map((el) => el.dataset.boardSection)
    );
    expect(order, `/about at ${width}`).toEqual(DRAWN[width]);
    const h1 = page.getByRole("heading", { level: 1 });
    await expect(h1).toHaveText("Seth builds. Christine tests.");
    const intro = page.locator('[data-board-section="about/title"] p');
    await expect(intro).toHaveText(
      "At StudioSC, we combine senior-level development with expert QA to deliver software that scales and survives the real world."
    );
    const believe = page.locator('[data-board-section="about/believe"]');
    await expect(believe.getByRole("heading", { level: 2 })).toHaveText(
      "What we believe"
    );
    const beliefs = believe.getByRole("heading", { level: 3 });
    await expect(beliefs).toHaveText([
      "High-Integrity Engineering",
      "Quality Assurance",
      "Continuous Learning",
    ]);
  }

  // The same shared section as the home's.
  for (const width of WIDTHS) {
    await open(page, "/about", width);
    const about = norm(await people(page).innerText());
    await open(page, HOME_ROUTE, width);
    const home = norm(await people(page).innerText());
    expect(about, `the pair at ${width}`).toBe(home);
  }
  const shared = read("components/people/TwoOfUs.tsx");
  expect(shared).toContain('"home/people" | "about/people"');
  expect(read("app/about/page.tsx")).toContain(
    '<TwoOfUs boardSection="about/people" />'
  );
  expect(read("components/home/RangeHome.tsx")).toContain(
    '<TwoOfUs boardSection="home/people" />'
  );

  // PersonSection and SharedInterests are gone, and nothing names them.
  for (const file of [
    "components/about/PersonSection.tsx",
    "components/about/SharedInterests.tsx",
  ])
    expect(existsSync(path.join(ROOT, file)), file).toBe(false);
  const sources = git(["ls-files", "app", "components", "lib", "content"])
    .split("\n")
    .filter(Boolean);
  const naming = sources.filter((f) =>
    /PersonSection|SharedInterests/.test(read(f))
  );
  expect(naming).toEqual([]);
});

test("variants upright and clean", async ({}, testInfo) => {
  chromiumOnly(testInfo);
  // Only variants are committed under public/img/, and PRV-1's checker
  // (AC11) passes on every one.
  const committed = git(["ls-files", "public/img"]).split("\n").filter(Boolean);
  expect(committed.length).toBeGreaterThan(0);
  const strays = committed.filter(
    (f) =>
      !/^public\/img\/(?:[a-z0-9-]+\/)*[a-z0-9]+(?:-[a-z0-9]+)*-\d+\.webp$/.test(
        f
      )
  );
  expect(strays).toEqual([]);
  for (const file of committed) {
    const problems = checkImage(file, readFileSync(path.join(ROOT, file)));
    expect(problems, file).toEqual([]);
  }
  const tsx = path.join(ROOT, "node_modules/.bin/tsx");
  const checked = spawnSync(tsx, ["scripts/image-metadata.ts", ...committed], {
    cwd: ROOT,
    encoding: "utf8",
  });
  expect(checked.stderr).toBe("");
  expect(checked.status).toBe(0);

  // The manifest names committed 400, 800 and 1200 WebP variants of both
  // portraits and the group photo; any entry a later ticket adds names
  // committed WebP variants too, at the widths it declares. Each file has
  // its declared size.
  const images = manifest().images;
  expect(Object.keys(images)).toEqual(expect.arrayContaining(PRV8_PHOTOS));
  for (const src of PRV8_PHOTOS) {
    const widths = images[src].variants.map((v) => v.width);
    expect(widths, src).toEqual([400, 800, 1200]);
  }
  for (const [src, entry] of Object.entries(images)) {
    expect(["original", "stand-in"]).toContain(entry.source);
    const widths = entry.variants.map((v) => v.width);
    expect(widths.length, src).toBeGreaterThan(0);
    expect(widths, `${src} narrowest first`).toEqual(
      [...widths].sort((a, b) => a - b)
    );
    for (const v of entry.variants) {
      const file = `public${v.src}`;
      expect(v.src, src).toBe(`${src}-${v.width}.webp`);
      expect(committed, src).toContain(file);
      const meta = await sharp(path.join(ROOT, file)).metadata();
      expect(meta.format, file).toBe("webp");
      expect([meta.width, meta.height], file).toEqual([v.width, v.height]);
    }
  }

  // A clean fixture, given a rotation tag at test time, comes out upright
  // with no metadata at all.
  const dir = mkdtempSync(path.join(tmpdir(), "prv8-orient-"));
  try {
    const clean = readFileSync(
      path.join(ROOT, "e2e/fixtures/images/clean.jpg")
    );
    const plain = await sharp(clean).metadata();
    expect([plain.width, plain.height]).toEqual([48, 32]);
    expect(plain.orientation).toBeUndefined();
    const tagged = await sharp(clean)
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    const taggedMeta = await sharp(tagged).metadata();
    expect(taggedMeta.orientation).toBe(6);
    const [variant] = await writeVariants(tagged, "fixture", dir, "/x", [96]);
    expect(variant).toEqual({
      src: "/x/fixture-96.webp",
      width: 96,
      height: 144,
    });
    const out = readFileSync(path.join(dir, "fixture-96.webp"));
    const meta = await sharp(out).metadata();
    expect([meta.width, meta.height]).toEqual([96, 144]);
    expect(meta.orientation).toBeUndefined();
    expect(meta.exif).toBeUndefined();
    expect(meta.icc).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
    expect(checkImage("fixture-96.webp", out)).toEqual([]);
    // Upright: the pixels match the fixture turned a quarter clockwise.
    const raw = (b: Buffer) =>
      sharp(b).resize(24, 36, { fit: "fill" }).removeAlpha().raw().toBuffer();
    const turned = await sharp(clean).rotate(90).toBuffer();
    const [got, want, wrong] = await Promise.all([
      raw(out),
      raw(turned),
      raw(await sharp(clean).rotate(-90).toBuffer()),
    ]);
    const diff = (a: Buffer, b: Buffer) =>
      a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / a.length;
    expect(diff(got, want)).toBeLessThan(12);
    expect(diff(got, wrong)).toBeGreaterThan(diff(got, want));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // The pipeline never downgrades: a mistyped originals directory stops the
  // run, and a photo generated from its original keeps it when a later run
  // has none for it (or stops, if its variants are gone). Entries for other
  // photos are kept.
  const root = mkdtempSync(path.join(tmpdir(), "prv8-pipeline-"));
  try {
    cpSync(
      path.join(ROOT, "docs/boards/img"),
      path.join(root, "docs/boards/img"),
      { recursive: true }
    );
    mkdirSync(path.join(root, "scripts/photos"), { recursive: true });
    const sources = () =>
      Object.fromEntries(
        Object.entries(
          (
            JSON.parse(readFileSync(path.join(root, MANIFEST), "utf8")) as {
              images: Record<string, ManifestEntry>;
            }
          ).images
        ).map(([k, v]) => [k, v.source])
      );
    const typo = path.join(root, "no-such-dir");
    await expect(buildVariants(root, typo)).rejects.toThrow(
      `--originals ${typo} is not a directory`
    );
    expect(existsSync(path.join(root, MANIFEST))).toBe(false);
    const originals = path.join(root, "originals");
    mkdirSync(originals);
    cpSync(
      path.join(ROOT, "e2e/fixtures/images/clean.jpg"),
      path.join(originals, "seth.jpg")
    );
    await buildVariants(root, originals);
    const withOriginal = {
      "/img/seth": "original",
      "/img/christine": "stand-in",
      "/img/us-three": "stand-in",
    };
    expect(sources()).toEqual(withOriginal);
    // A later photo's entry, as PRV-10 or PRV-16 would add it.
    const file = path.join(root, MANIFEST);
    const later = JSON.parse(readFileSync(file, "utf8")) as {
      images: Record<string, ManifestEntry>;
    };
    later.images["/img/gallery-one"] = { source: "original", variants: [] };
    writeFileSync(file, JSON.stringify(later));
    const sethBefore = readFileSync(
      path.join(root, "public/img/seth-400.webp")
    );
    await buildVariants(root);
    expect(sources()).toEqual({
      ...withOriginal,
      "/img/gallery-one": "original",
    });
    expect(
      readFileSync(path.join(root, "public/img/seth-400.webp")).equals(
        sethBefore
      )
    ).toBe(true);
    rmSync(path.join(root, "public/img/seth-800.webp"));
    await expect(buildVariants(root)).rejects.toThrow(
      "/img/seth was generated from its original, but /img/seth-800.webp are missing"
    );
    // A directory where a kept variant should be is not that variant.
    mkdirSync(path.join(root, "public/img/seth-800.webp"));
    await expect(buildVariants(root)).rejects.toThrow(
      "/img/seth was generated from its original, but /img/seth-800.webp are missing or not files"
    );
    rmSync(path.join(root, "public/img/seth-800.webp"), { recursive: true });
    await buildVariants(root, originals);
    // A delivery for Christine while us-three's kept original has lost a
    // variant: the run stops before writing Christine's, so her files and
    // entry still agree (both the stand-in).
    const third = path.join(root, "third");
    mkdirSync(third);
    cpSync(
      path.join(ROOT, "e2e/fixtures/images/clean.jpg"),
      path.join(third, "us-three.jpg")
    );
    await buildVariants(root, third);
    expect(sources()["/img/us-three"]).toBe("original");
    rmSync(path.join(root, "public/img/us-three-800.webp"));
    const delivery = path.join(root, "delivery");
    mkdirSync(delivery);
    cpSync(
      path.join(ROOT, "e2e/fixtures/images/clean.jpg"),
      path.join(delivery, "christine.jpg")
    );
    const christineFile = path.join(root, "public/img/christine-400.webp");
    const christineBefore = readFileSync(christineFile);
    const manifestBefore = readFileSync(file, "utf8");
    await expect(buildVariants(root, delivery)).rejects.toThrow(
      "/img/us-three was generated from its original, but /img/us-three-800.webp are missing"
    );
    expect(readFileSync(christineFile).equals(christineBefore)).toBe(true);
    expect(readFileSync(file, "utf8")).toBe(manifestBefore);
    // A delivery that fails part way records what it wrote: Christine's
    // original is written and recorded before the unreadable us-three stops
    // the run.
    writeFileSync(path.join(delivery, "us-three.jpg"), "not an image");
    await expect(buildVariants(root, delivery)).rejects.toThrow();
    expect(readFileSync(christineFile).equals(christineBefore)).toBe(false);
    expect(sources()["/img/christine"]).toBe("original");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const CREDIT = "Built by Seth · Tested by Christine";
const categoryTabs = (page: Page) =>
  page.getByRole("group", { name: "Choose a category" }).getByRole("button");

/** The home at `width` with category `i` picked; returns its drawn plate. */
async function pickPlate(page: Page, width: Width, i: number) {
  await open(page, HOME_ROUTE, width);
  const tab = categoryTabs(page).nth(i);
  await tab.click();
  await expect(tab).toHaveAttribute("aria-pressed", "true");
  const slide = page.locator('[aria-roledescription="slide"]:visible');
  await expect(slide).toHaveCount(1);
  return slide;
}

test("credit lines link the people", async ({ page }, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(600_000);
  for (const width of WIDTHS) {
    await open(page, HOME_ROUTE, width);
    await expect(categoryTabs(page)).toHaveCount(RANGE_CATEGORIES.length);
    // Every credit line the page holds, drawn or not, links both names.
    const every = page.locator("p", { hasText: CREDIT });
    expect(await every.count()).toBeGreaterThan(0);
    for (const line of await every.all()) {
      const hrefs = await line
        .locator("a")
        .evaluateAll((as) => as.map((a) => a.getAttribute("href")));
      expect(hrefs).toEqual(["#seth", "#christine"]);
    }
    // Each plate in turn: a built plate (its fragment drawn) shows one
    // credit line whose names lead to the visible panels; a plate not built
    // yet shows none.
    let built = 0;
    for (let i = 0; i < RANGE_CATEGORIES.length; i++) {
      const at = `plate ${i} at ${width}`;
      let slide = await pickPlate(page, width, i);
      const drawn = (await slide.locator("figure:visible").count()) > 0;
      const credit = slide.locator("p:visible", { hasText: CREDIT });
      if (!drawn) {
        await expect(credit, at).toHaveCount(0);
        continue;
      }
      // A lab plate draws its demo but carries no credit line (D19, PRV-7).
      if (RANGE_CATEGORIES[i].plate.kind === "lab") {
        await expect(credit, at).toHaveCount(0);
        continue;
      }
      built++;
      for (const [name, id, full] of [
        ["Seth", "seth", "Seth Palileo"],
        ["Christine", "christine", "Christine Nacar-Palileo"],
      ] as const) {
        slide = await pickPlate(page, width, i);
        const line = slide.locator("p:visible", { hasText: CREDIT });
        await expect(line, at).toHaveCount(1);
        await expect(line, at).toHaveText(CREDIT);
        const links = line.getByRole("link");
        await expect(links, at).toHaveText(["Seth", "Christine"]);
        await expect(links.nth(0), at).toHaveAttribute("href", "#seth");
        await expect(links.nth(1), at).toHaveAttribute("href", "#christine");
        await expect(page.locator("#seth")).toHaveCount(1);
        await expect(page.locator("#christine")).toHaveCount(1);
        // Following a name lands on that person's visible panel.
        await line.getByRole("link", { name, exact: true }).click();
        await expect(page).toHaveURL(new RegExp(`#${id}$`));
        const panel = page.locator(`#${id}`);
        await expect(panel, at).toBeVisible();
        await expect(panel, at).toBeInViewport();
        await expect(panel.getByRole("heading", { level: 3 })).toHaveText(full);
      }
    }
    expect(built, `built plates at ${width}`).toBeGreaterThan(0);
  }
});

test("loader selects variants and rejects unsupported sources", async ({}, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(1_200_000);
  // Local: the narrowest committed variant at least as wide as asked, or the
  // widest, straight from the generated manifest. PRV-8's photos at their
  // fixed widths; any other entry against the widths it declares.
  const images = manifest().images;
  for (const src of PRV8_PHOTOS) {
    const [v400, v800, v1200] = images[src].variants;
    const cases: [number, string][] = [
      [16, v400.src],
      [400, v400.src],
      [401, v800.src],
      [800, v800.src],
      [801, v1200.src],
      [1200, v1200.src],
      [3840, v1200.src],
    ];
    for (const [width, want] of cases) {
      expect(loader({ src, width }), `${src} at ${width}`).toBe(want);
      expect(nearestVariant(src, width).src).toBe(want);
    }
  }
  for (const [src, entry] of Object.entries(images)) {
    const declared = entry.variants;
    const widest = declared[declared.length - 1];
    const asks = [
      1,
      ...declared.flatMap((v) => [v.width - 1, v.width, v.width + 1]),
      10_000,
    ];
    for (const width of asks) {
      const want = (declared.find((v) => v.width >= width) ?? widest).src;
      expect(loader({ src, width }), `${src} at ${width}`).toBe(want);
    }
  }
  expect(() => loader({ src: "/img/nobody", width: 400 })).toThrow(
    /Unsupported image source \/img\/nobody/
  );

  // Cloudinary on the studio's account: the transform right after /upload/.
  const asset =
    "https://res.cloudinary.com/dg0t8ipwi/image/upload/v1771934861/Portfolio_-_Home_2x1_syyo3l.png";
  const sized = loader({ src: asset, width: 640 });
  expect(sized).toBe(
    "https://res.cloudinary.com/dg0t8ipwi/image/upload/f_auto,q_auto,w_640/v1771934861/Portfolio_-_Home_2x1_syyo3l.png"
  );
  expect(assetOf(sized)).toBe(asset);
  for (const bad of [
    "https://images.example.com/dg0t8ipwi/image/upload/v1/a.png",
    "https://res.cloudinary.com/someoneelse/image/upload/v1/a.png",
    "http://res.cloudinary.com/dg0t8ipwi/image/upload/v1/a.png",
    "https://res.cloudinary.com/dg0t8ipwi/image/fetch/v1/a.png",
    "data:image/png;base64,AAAA",
    // Paths that normalise, or a server may decode, outside the account.
    "https://res.cloudinary.com/dg0t8ipwi/../someoneelse/image/upload/v1/a.png",
    "https://res.cloudinary.com/dg0t8ipwi/%2e%2e/someoneelse/image/upload/v1/a.png",
    "https://res.cloudinary.com/dg0t8ipwi/..%2fsomeoneelse/image/upload/v1/a.png",
    "https://res.cloudinary.com/dg0t8ipwi\\..\\someoneelse/image/upload/v1/a.png",
    // Not exactly the host, or more than a path.
    "https://res.cloudinary.com:8443/dg0t8ipwi/image/upload/v1/a.png",
    "https://user@res.cloudinary.com/dg0t8ipwi/image/upload/v1/a.png",
    "https://RES.cloudinary.com/dg0t8ipwi/image/upload/v1/a.png",
    "https://res.cloudinary.com/dg0t8ipwi/image/upload/v1/a.png?x=1",
  ])
    expect(() => loader({ src: bad, width: 640 }), bad).toThrow(
      /Unsupported image source/
    );

  // The Next image configuration: the custom loader, and remote images
  // narrowed to the studio's Cloudinary account.
  const config = read("next.config.ts");
  expect(config).toContain('loader: "custom"');
  expect(config).toContain('loaderFile: "./lib/cloudinary-loader.ts"');
  const patterns =
    /remotePatterns: \[\s*\{\s*protocol: "https",\s*hostname: "res\.cloudinary\.com",\s*pathname: "\/dg0t8ipwi\/\*\*",\s*\},\s*\]/;
  expect(config).toMatch(patterns);

  // Build fixtures: a content image on another host, or on another
  // Cloudinary account, fails the normal production build.
  const fixtures = [
    ["another host", "https://images.example.com/dg0t8ipwi/"],
    ["another account", "https://res.cloudinary.com/someoneelse/"],
    [
      "a path out of the account",
      "https://res.cloudinary.com/dg0t8ipwi/../someoneelse/",
    ],
  ] as const;
  for (const [name, replacement] of fixtures) {
    const dir = copyRepo(name.replaceAll(" ", "-"));
    try {
      const file = path.join(dir, "content/projects/central-command.mdx");
      const before = readFileSync(file, "utf8");
      const after = before
        .split("https://res.cloudinary.com/dg0t8ipwi/")
        .join(replacement);
      expect(after, name).not.toBe(before);
      writeFileSync(file, after);
      const result = build(dir);
      expect(typeof result.status, name).toBe("number");
      expect(result.status, `${name}: ${result.output.slice(-2000)}`).not.toBe(
        0
      );
      expect(result.output, name).toContain(
        `Unsupported image source ${replacement}`
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

// ---------------------------------------------------------------------------
// The JS baseline, the fidelity rows and the scope.

const BASELINE = "e2e/fixtures/perf-baseline.json";
const SECTIONS = "docs/boards/sections.json";
const MERGED = "docs/boards/merged.json";
const TICKET = "docs/tickets/PRV-8.md";
/** SHA-256 of the audited ticket as committed, without its id line. */
const TICKET_SHA256 =
  "3c42149a9d1d6d889b29b8e5a263f786cc78e312ac691a4d6e6161bb894abc51";
const PRV8_ROWS = [
  "home/people",
  "about/title",
  "about/people",
  "about/believe",
  "about/contact",
];

interface Baseline {
  measured_sha: string;
  original: Record<string, number>;
  current: Record<string, number>;
}

const showJson = <T>(sha: string, file: string): T =>
  JSON.parse(git(["show", `${sha}:${file}`])) as T;

test("JS baseline records measured bytes", async ({
  browser,
  baseURL,
}, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(300_000);
  const baseline = JSON.parse(read(BASELINE)) as Baseline;
  expect(baselineProblems(baseline)).toEqual([]);

  // Each route's first-load JS, measured on this build.
  const measuredNow: Record<string, number> = {};
  for (const route of BUDGET_ROUTES) {
    const { status, bytes } = await firstLoadJs(browser, baseURL!, route);
    expect(status, route).toBe(200);
    measuredNow[route] = bytes;
  }
  testInfo.annotations.push({
    type: "first-load JS",
    description: JSON.stringify(measuredNow),
  });
  // On every run: the inherited budget, within 3% of `current`.
  const over = BUDGET_ROUTES.filter(
    (route) => measuredNow[route] > 1.03 * baseline.current[route]
  );
  expect(over, JSON.stringify(measuredNow)).toEqual([]);

  // The exact record binds the PR that writes it: PRV-8's own PR, or a
  // later PR that changes the baseline. A later PR that leaves it alone is
  // held to the budget above only.
  const own = ownPr();
  const range = prRange();
  const binds =
    "range" in own || (range !== null && changedByPr(range, BASELINE));
  testInfo.annotations.push({
    type: "exact record",
    description: binds
      ? "checked: this PR writes the baseline"
      : "not this PR's",
  });
  if (!binds) return;
  const { base, head } = range!;
  // Measured at an ancestor of the head, with no application change since.
  const measured = baseline.measured_sha;
  const ancestor = spawnSync(
    "git",
    ["merge-base", "--is-ancestor", measured, head],
    { cwd: ROOT }
  );
  expect(ancestor.status, `${measured} is an ancestor of ${head}`).toBe(0);
  const since = git([
    "diff",
    "--name-only",
    measured,
    head,
    "--",
    "app",
    "components",
    "content",
    "lib",
    "public",
    "next.config.ts",
    "package.json",
    "package-lock.json",
  ]).trim();
  expect(since).toBe("");
  // The measurement is the PR's, `original` is the base's and no budget
  // went up.
  const inBase = spawnSync(
    "git",
    ["merge-base", "--is-ancestor", measured, base],
    { cwd: ROOT }
  );
  expect(inBase.status, "measured_sha is a commit of this PR").not.toBe(0);
  const before = showJson<Baseline>(base, BASELINE);
  expect(baseline.original).toEqual(before.original);
  for (const route of BUDGET_ROUTES)
    expect(baseline.current[route], route).toBeLessThanOrEqual(
      recordCeiling(base, route, before.current[route])
    );
  // Each route's `current` is exactly the first-load JS this build measures.
  expect(measuredNow).toEqual(baseline.current);
});

test("PRV-8 fidelity rows", async ({ browser }, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(600_000);
  const sections = JSON.parse(read(SECTIONS)) as Sections;
  const mine = sections.rows.filter((r) => r.ticket === "PRV-8");
  expect(mine.map((r) => r.id)).toEqual(PRV8_ROWS);
  for (const row of mine) expect(row.built, row.id).toBe(true);
  expect(JSON.parse(read(MERGED))).toContain("PRV-8");
  // Each row in its first drawn state, at both widths and in both themes;
  // about/contact is drawn only at 1440.
  const wanted: string[] = [];
  for (const row of mine)
    for (const width of ["1440", "390"] as const) {
      if (!row.sources[width]) continue;
      const states = rowStates(sections, row, width);
      expect(states.length, `${row.id} at ${width}`).toBeGreaterThan(0);
      for (const theme of ["light", "dark"])
        wanted.push(`${row.id} ${states[0]} ${width} ${theme}`);
    }
  expect(wanted).toHaveLength(18);
  const states = [...new Set(wanted.map((w) => w.split(" ")[1]))];
  const result = await checkSite({
    dir: path.join(ROOT, "docs/boards"),
    baseURL: String(testInfo.project.use.baseURL),
    browser,
    only: { rows: PRV8_ROWS, states, rm: false },
  });
  for (const comparison of wanted) expect(result.checked).toContain(comparison);
  expect(result.failures.map(describeFailure)).toEqual([]);
});

const SCOPE = [
  "scripts/photos/",
  "scripts/image-variants.ts",
  "lib/image-loader.ts",
  "content/people.ts",
  "components/people/",
  "components/about/PersonSection.tsx",
  "components/about/SharedInterests.tsx",
  "components/range/Plate.tsx",
  "components/home/RangeHome.tsx",
  "app/about/",
  "next.config.ts",
  "scripts/check-cv.ts",
  "package.json",
  "package-lock.json",
  "public/img/",
  BASELINE,
  SECTIONS,
  MERGED,
  SPEC_FILE,
  "e2e/navigation.spec.ts",
  // Amendment (orchestrator, 2026-12-03): one assertion in each.
  "e2e/fidelity-harness.spec.ts",
  "e2e/real-plates.spec.ts",
  // The ticket itself, without its id line (orchestrator), pinned below.
  TICKET,
];

const outsideScope = (files: string[]) =>
  files.filter(
    (f) => !SCOPE.some((s) => (s.endsWith("/") ? f.startsWith(s) : f === s))
  );

/** next.config.ts without its `images` block. */
const withoutImages = (source: string) =>
  source.replace(/\n {2}images: \{[\s\S]*?\n {2}\},\n/, "\n");

/** Exports `sha` to a temp dir, builds it and serves it on a free port. */
async function serveCommit(
  sha: string
): Promise<{ url: string; stop: () => void }> {
  const dir = mkdtempSync(path.join(tmpdir(), "prv8-base-"));
  const archive = spawnSync(
    "sh",
    ["-c", 'git archive "$SHA" | tar -x -C "$DIR"'],
    {
      cwd: ROOT,
      env: { ...process.env, SHA: sha, DIR: dir },
    }
  );
  if (archive.status !== 0) throw new Error(`cannot export ${sha}`);
  linkOrCopyTree(
    path.join(ROOT, "node_modules"),
    path.join(dir, "node_modules")
  );
  const built = build(dir);
  if (built.status !== 0)
    throw new Error(`base build failed:\n${built.output.slice(-3000)}`);
  const port = await new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, () => {
      const { port: free } = probe.address() as { port: number };
      probe.close(() => resolve(free));
    });
  });
  const server = spawn(
    path.join(dir, "node_modules/.bin/next"),
    ["start", "-p", String(port)],
    {
      cwd: dir,
      env: {
        ...process.env,
        RESEND_API_KEY: process.env.RESEND_API_KEY ?? "dummy-key-for-build",
      },
      stdio: "ignore",
    }
  );
  const url = `http://localhost:${port}`;
  const until = Date.now() + 60_000;
  for (;;) {
    try {
      if ((await fetch(url)).status < 500) break;
    } catch {
      // not up yet
    }
    if (Date.now() > until) throw new Error("base server did not start");
    await new Promise((r) => setTimeout(r, 500));
  }
  return {
    url,
    stop: () => {
      server.kill();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** The site chrome, as the boards name it. */
const CHROME =
  '[data-board-section="chrome/header"], [data-board-section="chrome/footer"]';

interface View {
  status: number;
  text: string;
  links: string[];
  images: string[];
}

/**
 * What a visitor gets on `route`: the status, the visible text (settled, with
 * drawings left out), every link's destination and every image's asset.
 * `drop` removes the scoped parts first; `only` keeps just those parts.
 */
async function view(
  browser: Browser,
  origin: string,
  route: string,
  width: Width,
  opts: { drop?: string; only?: string; plate?: number; credit?: boolean } = {}
): Promise<View> {
  const context = await browser.newContext({
    viewport: SIZES[width],
    baseURL: origin,
  });
  const page = await context.newPage();
  await stubVercelInsights(page);
  const response = await page.goto(route);
  await page.waitForLoadState("networkidle");
  if (opts.plate !== undefined) {
    // The same plate state on both sides: that category picked.
    const tab = page
      .getByRole("group", { name: "Choose a category" })
      .getByRole("button")
      .nth(opts.plate);
    await tab.click();
    await expect(tab).toHaveAttribute("aria-pressed", "true");
  }
  const snap = () =>
    page.evaluate(
      ({ drop, only, credit }) => {
        const roots = only
          ? [...document.querySelectorAll<HTMLElement>(only)]
          : [document.body];
        const hidden: HTMLElement[] = drop
          ? [...document.querySelectorAll<HTMLElement>(drop)]
          : [];
        for (const el of hidden) el.dataset.prv8Display = el.style.display;
        for (const el of hidden) el.style.display = "none";
        const svgs = [...document.querySelectorAll<SVGElement>("svg")];
        for (const el of svgs) el.style.display = "none";
        const text = roots.map((r) => r.innerText).join("\n");
        for (const el of svgs) el.style.display = "";
        for (const el of hidden)
          el.style.display = el.dataset.prv8Display ?? "";
        const within = (el: Element) =>
          roots.some((r) => r.contains(el)) &&
          !hidden.some((h) => h.contains(el));
        // The credit lines' two person anchors, and no other link.
        const creditAnchor = (a: HTMLAnchorElement) =>
          credit &&
          /^#(seth|christine)$/.test(a.getAttribute("href") ?? "") &&
          a.parentElement?.tagName === "P" &&
          a.parentElement.textContent?.replace(/\s+/g, " ").trim() ===
            "Built by Seth · Tested by Christine";
        const links = [
          ...document.querySelectorAll<HTMLAnchorElement>("a[href]"),
        ]
          .filter(within)
          .filter((a) => !creditAnchor(a))
          .map((a) => a.href);
        const images = [...document.querySelectorAll<HTMLImageElement>("img")]
          .filter(within)
          .map((i) => ({
            src: i.getAttribute("src") ?? "",
            srcset: i.getAttribute("srcset") ?? "",
          }));
        return { text: text.replace(/\s+/g, " ").trim(), links, images };
      },
      { drop: opts.drop, only: opts.only, credit: opts.credit ?? false }
    );
  // Settled: the same text three reads in a row.
  let last = await snap();
  for (let same = 0, i = 0; same < 2 && i < 40; i++) {
    await page.waitForTimeout(250);
    const next = await snap();
    same = next.text === last.text ? same + 1 : 0;
    last = next;
  }
  await context.close();
  const local = (u: string) => {
    const url = new URL(u);
    return url.origin === new URL(origin).origin
      ? `${url.pathname}${url.search}${url.hash}`
      : u;
  };
  // An image is its asset: Next's optimiser URL, the Cloudinary transform
  // and a committed variant all stand for the source they name. Each slot is
  // its fallback's and every srcset candidate's source, in order.
  const asset = (src: string) => {
    const url = new URL(src, origin);
    if (url.pathname === "/_next/image")
      return url.searchParams.get("url") ?? src;
    return (src.startsWith("/") ? entryOf(src) : undefined) ?? assetOf(src);
  };
  return {
    status: response?.status() ?? 0,
    text: last.text,
    links: last.links.map(local),
    images: last.images.map((slot) =>
      [slot.src, ...candidatesOf(slot.srcset)].map(asset).join(" | ")
    ),
  };
}

test("changes stay within scope", async ({ browser }, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(1_200_000);
  const own = ownPr();
  test.skip(
    "skip" in own,
    `${"skip" in own ? own.skip : ""}: PRV-8's scope is checked on its own PR.`
  );
  const { base, head } = (own as { range: PrRange }).range;
  const files = git(["diff", "--name-only", "--no-renames", base, head])
    .split("\n")
    .filter(Boolean);
  expect(outsideScope(files)).toEqual([]);
  // Control: a file outside the boundary is caught, and so is another ticket.
  const control = outsideScope([
    "components/range/Range.tsx",
    "docs/tickets/PRV-9.md",
    "public/img/x-400.webp",
    TICKET,
  ]);
  expect(control).toEqual([
    "components/range/Range.tsx",
    "docs/tickets/PRV-9.md",
  ]);

  // The ticket: the only changes are dropping its "PRV-8" id line and
  // appending the orchestrator's amendment of 2026-12-03.
  const ticketBefore = git(["show", `${base}:${TICKET}`]);
  expect(ticketBefore.startsWith("PRV-8\n")).toBe(true);
  const ticketAfter = git(["show", `${head}:${TICKET}`]);
  const kept = ticketBefore.slice("PRV-8\n".length);
  expect(ticketAfter.startsWith(kept)).toBe(true);
  expect(ticketAfter.slice(kept.length)).toMatch(
    /^\n## Amendment \(orchestrator, 2026-12-03\)\n/
  );
  const ticketSha = createHash("sha256").update(ticketAfter).digest("hex");
  expect(ticketSha).toBe(TICKET_SHA256);
  // The amendment changes one assertion in each of two specs: one hunk,
  // removing only the line that assumed a plain-text credit.
  for (const [file, removed] of [
    [
      "e2e/fidelity-harness.spec.ts",
      '-      expect(dropped).toContain("light/default+pre-D15");',
    ],
    [
      "e2e/real-plates.spec.ts",
      '-      expect(html).toContain("Built by Seth");',
    ],
  ]) {
    const diff = git(["diff", "-U0", base, head, "--", file]);
    expect(diff.match(/^@@ /gm) ?? [], file).toHaveLength(1);
    expect(
      diff.split("\n").filter((l) => l.startsWith("-") && !l.startsWith("---")),
      file
    ).toEqual([removed]);
  }

  // sections.json changes only the PRV-8 rows' built flags, and merged.json
  // gains only PRV-8.
  const before = showJson<Sections>(base, SECTIONS);
  const after = showJson<Sections>(head, SECTIONS);
  const strip = (s: Sections) => ({
    ...s,
    rows: s.rows.map((r) =>
      PRV8_ROWS.includes(r.id) ? { ...r, built: false } : r
    ),
  });
  expect(strip(after)).toEqual(strip(before));
  for (const id of PRV8_ROWS)
    expect(before.rows.find((r) => r.id === id)?.built, id).toBe(false);
  const mergedBefore = showJson<string[]>(base, MERGED);
  expect(showJson<string[]>(head, MERGED)).toEqual([...mergedBefore, "PRV-8"]);

  // package.json: the CV check in the build and sharp as a devDependency.
  const pkgBefore = showJson<Record<string, Record<string, string>>>(
    base,
    "package.json"
  );
  const pkgAfter = showJson<Record<string, Record<string, string>>>(
    head,
    "package.json"
  );
  const { sharp: added, ...devRest } = pkgAfter.devDependencies;
  expect(added).toMatch(/^\^?\d+\.\d+\.\d+$/);
  expect(devRest).toEqual(pkgBefore.devDependencies);
  expect(pkgAfter.dependencies).toEqual(pkgBefore.dependencies);
  expect(pkgAfter.scripts).toEqual({
    ...pkgBefore.scripts,
    build: "tsx scripts/check-cv.ts && next build",
  });
  // next.config.ts: only the image configuration.
  const configBefore = withoutImages(git(["show", `${base}:next.config.ts`]));
  const configAfter = withoutImages(git(["show", `${head}:next.config.ts`]));
  expect(configAfter).toBe(configBefore);
  expect(configAfter).not.toContain("images:");

  // Every existing route, its redirects, navigation and content match the
  // PR base outside the scoped changes; / keeps its content until PRV-11.
  const served = await serveCommit(base);
  try {
    const headURL = String(testInfo.project.use.baseURL);
    const views: [string, Width, Parameters<typeof view>[4]][] = [];
    for (const route of URLS) {
      if (route === "/about") {
        // Rebuilt from the boards: only the chrome is the base's.
        views.push([route, 1440, { only: CHROME }]);
        views.push([route, 390, { only: CHROME }]);
      } else if (route === HOME_ROUTE) {
        // Gains "The two of us" and the credit lines' person links; every
        // plate state is compared, with only those two anchors set aside.
        for (const width of WIDTHS)
          for (let plate = 0; plate < RANGE_CATEGORIES.length; plate++)
            views.push([
              route,
              width,
              { drop: "section#people", credit: true, plate },
            ]);
      } else {
        views.push([route, 1440, {}]);
      }
    }
    views.push(["/", 390, {}]);
    for (const [route, width, opts] of views) {
      const plate = opts?.plate === undefined ? "" : `, plate ${opts.plate}`;
      const label = `${route} at ${width}${plate}`;
      const [was, now] = [
        await view(browser, served.url, route, width, opts),
        await view(browser, headURL, route, width, opts),
      ];
      expect(now.status, label).toBe(was.status);
      expect(now.text, label).toBe(was.text);
      expect(now.links, label).toEqual(was.links);
      expect(now.images, label).toEqual(was.images);
    }
    // Redirects: each route answers as the base does, without following.
    for (const route of URLS) {
      const [was, now] = await Promise.all([
        fetch(`${served.url}${route}`, { redirect: "manual" }),
        fetch(`${headURL}${route}`, { redirect: "manual" }),
      ]);
      expect(now.status, route).toBe(was.status);
      const location = (r: Response) =>
        (r.headers.get("location") ?? "").replace(
          /^https?:\/\/localhost:\d+/,
          ""
        );
      expect(location(now), route).toBe(location(was));
    }
  } finally {
    served.stop();
  }
});

// ===========================================================================
// STU-881: the follow-up that closes out PRV-9's open notes. It changes this
// spec and PRV-9's ticket file, and records two pieces of evidence in the
// ticket.

const PRV9_TICKET = "docs/tickets/PRV-9.md";
const HOLLY_SPEC = "e2e/holly.spec.ts";
const FOLLOW_UP_TITLE = "follow-up changes stay within scope";
const FOLLOW_UP_PATHS = [SPEC_FILE, PRV9_TICKET];
const FULL_SHA = /^[0-9a-f]{40}$/;

/**
 * Whether this spec's text declares the follow-up scope scenario: a call to
 * `test` whose first argument is its title, in either quote style. Comments
 * and strings that only mention it do not count.
 */
function declaresFollowUp(text: string): boolean {
  const source = ts.createSourceFile(
    SPEC_FILE,
    text,
    ts.ScriptTarget.Latest,
    true
  );
  let found = false;
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "test" &&
      node.arguments[0] !== undefined &&
      ts.isStringLiteralLike(node.arguments[0]) &&
      node.arguments[0].text === FOLLOW_UP_TITLE
    )
      found = true;
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

function textAt(sha: string, file: string): string {
  try {
    return git(["show", `${sha}:${file}`]);
  } catch {
    return "";
  }
}

/**
 * The PR that introduces the follow-up scope scenario: the head declares it
 * and the merge base does not. Later PRs, and builds with no PR, have none.
 */
function introducingPr(): { range: PrRange; mergeBase: string } | null {
  const range = prRange();
  if (!range) return null;
  const mergeBase = git(["merge-base", range.base, range.head]).trim();
  if (!declaresFollowUp(textAt(range.head, SPEC_FILE))) return null;
  if (declaresFollowUp(textAt(mergeBase, SPEC_FILE))) return null;
  return { range, mergeBase };
}

/** The text of one `###` entry in the ticket, up to the next heading. */
function ticketEntry(heading: string, ticket = read(PRV9_TICKET)): string {
  const start = ticket.indexOf(`\n### ${heading}\n`);
  if (start < 0) return "";
  const body = ticket.slice(start + 1);
  const next = body.slice(4).search(/\n#{1,3} /);
  return next < 0 ? body : body.slice(0, next + 4);
}

/** What a recorded commit (a 40-character id) says, or undefined. */
const recordedCommit = (entry: string, label: string) =>
  new RegExp(`\\*\\*${label}:\\*\\*\\s*\`([0-9a-f]{40})\``).exec(entry)?.[1];

const resolvesTo = (sha: string) =>
  gitOk(["rev-parse", "--verify", "-q", `${sha}^{commit}`])
    ? git(["rev-parse", `${sha}^{commit}`]).trim()
    : undefined;

const MOTION_STATES = ["holly-3", "holly-4", "holly-5", "holly-6"];

/**
 * The `holly-N` states a text names: each one named, and each one inside a
 * range such as "`holly-3` through `holly-6`".
 */
function statesNamed(text: string): Set<string> {
  const states = new Set<string>();
  const one = "`?holly-(\\d)`?";
  for (const m of text.matchAll(
    new RegExp(`${one}\\s+(?:through|to)\\s+${one}`, "g")
  ))
    for (let i = Number(m[1]); i <= Number(m[2]); i++) states.add(`holly-${i}`);
  for (const m of text.matchAll(/holly-(\d)/g)) states.add(`holly-${m[1]}`);
  return states;
}

/** What is wrong with the Holly motion recheck entry's own text. */
function motionEvidenceProblems(entry: string): string[] {
  const problems: string[] = [];
  if (!entry) return ["the entry is missing"];
  if (!recordedCommit(entry, "Tested commit"))
    problems.push("no tested commit (a 40-character id)");
  const result = /\*\*Result:\*\*\s*(pass|fail)\b([^\n]*)/i.exec(entry);
  if (!result) problems.push("no pass or fail result");
  else if (
    !/\bcompared\b/i.test(result[2]) ||
    /\b(not|never|stopped|stops|before|skipped|skip|without|did|except|excluding)\b/i.test(
      result[2]
    )
  )
    problems.push("the run did not complete its comparisons");
  else {
    // The result says, in so many words, that it compared all four states.
    const compared = statesNamed(
      result[2].slice(result[2].search(/\bcompared\b/i))
    );
    const left = MOTION_STATES.filter((state) => !compared.has(state));
    if (left.length > 0)
      problems.push(`the compared states leave out ${left.join(", ")}`);
  }
  // A report is identified by its kind and a real digest.
  const report = /\*\*Fidelity run report:\*\*([^\n]*)/.exec(entry)?.[1] ?? "";
  const digests = [...report.matchAll(/sha256 `([0-9a-f]{64})`/g)].map(
    (m) => m[1]
  );
  if (
    !/Playwright (HTML )?report/i.test(report) ||
    /\b(no|not|none|missing|unavailable|placeholder)\b/i.test(report) ||
    digests.length === 0 ||
    digests.some((d) => /^(.)\1+$/.test(d))
  )
    problems.push("no cited fidelity run report with its sha256");
  const outcomes = new Map<string, string>();
  for (const state of MOTION_STATES) {
    const line = new RegExp(`^\\s*-\\s*\`${state}\`:\\s*([^\\n]+)`, "m").exec(
      entry
    );
    if (!line || !/^(no mismatch|mismatch)\b/i.test(line[1]))
      problems.push(`no motion-direction outcome for ${state}`);
    else outcomes.set(state, line[1]);
  }
  const mismatched = [...outcomes].filter(([, o]) => /^mismatch/i.test(o));
  // A failing run may have failed elsewhere, with every motion outcome
  // clean; a passing run cannot carry a mismatch.
  if (result?.[1].toLowerCase() === "pass")
    for (const [state] of mismatched)
      problems.push(`${state} reports a mismatch in a passing run`);
  return problems;
}

/** What is wrong with the amendment allowlist closure entry's own text. */
function closureEvidenceProblems(entry: string): string[] {
  const problems: string[] = [];
  if (!entry) return ["the entry is missing"];
  const guard = /\*\*Guard:\*\*([^\n]*)/.exec(entry)?.[1] ?? "";
  for (const part of [HOLLY_SPEC, "ownPr()", "changes stay within PRV-9 scope"])
    if (!guard.includes(part)) problems.push(`the guard line lacks ${part}`);
  if (!recordedCommit(entry, "PR-G base commit used as evidence"))
    problems.push("no PR-G base commit (a 40-character id)");
  // The guard skips because PR-G's base holds the spec.
  const why = /\*\*Why it skips on PR-G:\*\*([^\n]*)/.exec(entry)?.[1] ?? "";
  if (
    !/PR-G's base holds `e2e\/holly\.spec\.ts`/.test(why) ||
    /PR-G's base (lacks|lacked|does not|doesn't|has no)/i.test(why) ||
    !/\breturns a skip\b/i.test(why)
  )
    problems.push("no reason the guard skips on PR-G");
  const advice = /\*\*Recommendation:\*\*([^\n]*)/.exec(entry)?.[1] ?? "";
  if (
    !/^\s*close part \(c\)/i.test(advice) ||
    /\b(do not|don't|should not|never|keep)\b/i.test(advice)
  )
    problems.push("no recommendation to close");
  return problems;
}

/** A made-up digest for a fixture. */
const digestOf = (text: string) =>
  createHash("sha256").update(text).digest("hex");

/**
 * A made-up Holly motion recheck entry in the ticket's format, for a
 * completed run with this result and these outcomes for holly-3 to holly-6.
 */
function motionFixture(
  result: "pass" | "fail",
  outcomes: string[],
  more = ""
): string {
  const verb = result === "pass" ? "passed" : "failed";
  return [
    "### Holly motion recheck",
    "",
    `- **Tested commit:** \`${"0123456789abcdef".repeat(3).slice(0, 40)}\`, a made-up commit.`,
    "- **Command:** `npx playwright test e2e/holly.spec.ts --project=chromium --grep 'fidelity rows$'`.",
    `- **Result:** ${result}. One test ran and ${verb} in 3.0 minutes. It reached its comparisons and compared every \`home/holly\` state at 1440 and 390, in light and dark, including \`holly-3\` through \`holly-6\`.${more}`,
    `- **Fidelity run report:** the Playwright HTML report of that run, \`index.html\`, sha256 \`${digestOf(`${result}${more} html`)}\`, and its JSON report, sha256 \`${digestOf(`${result}${more} json`)}\`.`,
    "- **Motion-direction outcome, per state:**",
    ...MOTION_STATES.map((state, i) => `  - \`${state}\`: ${outcomes[i]}.`),
    "",
  ].join("\n");
}

/** A fixture with one planted defect; the defect's target must be there. */
function planted(text: string, from: RegExp, to: string): string {
  expect(text, `the fixture has ${from}`).toMatch(from);
  return text.replace(from, to);
}

test("Holly motion recheck has evidence", async ({}, testInfo) => {
  chromiumOnly(testInfo);
  const entry = ticketEntry("Holly motion recheck");
  expect(motionEvidenceProblems(entry)).toEqual([]);

  // The recorded commit exists, and its fidelity scenario exercises the
  // states the entry reports.
  const tested = recordedCommit(entry, "Tested commit") ?? "";
  expect(tested).toMatch(FULL_SHA);
  expect(resolvesTo(tested)).toBe(tested);
  const sections = JSON.parse(
    textAt(tested, "docs/boards/sections.json")
  ) as Sections;
  const holly = sections.rows.find((r) => r.id === "home/holly");
  for (const width of WIDTHS)
    for (const state of MOTION_STATES)
      expect(
        rowStates(sections, holly!, String(width) as "1440" | "390"),
        `${state} at ${width}`
      ).toContain(state);
  const scenario = textAt(tested, HOLLY_SPEC);
  expect(scenario).toContain('test("PRV-9 fidelity rows"');
  expect(scenario).toContain("rowStates(sections, row, width)");

  // On the PR that introduces this scenario the run is of its merge base.
  const own = introducingPr();
  if (own) expect(tested).toBe(own.mergeBase);

  // Controls, on made-up entries of each completed kind, so they hold
  // whichever result the ticket records.
  const pass = motionFixture("pass", [
    "no mismatch",
    "no mismatch",
    "no mismatch",
    "no mismatch",
  ]);
  const failMotion = motionFixture("fail", [
    "no mismatch",
    "mismatch, expected x-y+, got x+y+ at 1440 light",
    "no mismatch",
    "no mismatch",
  ]);
  // A run can fail on another row with every motion outcome clean.
  const failElsewhere = motionFixture(
    "fail",
    ["no mismatch", "no mismatch", "no mismatch", "no mismatch"],
    " Its one failed line was a `home/three` geometry comparison."
  );
  for (const fixture of [pass, failMotion, failElsewhere]) {
    expect(motionEvidenceProblems(fixture)).toEqual([]);
    expect(
      motionEvidenceProblems(planted(fixture, /^\s*- `holly-5`:.*\n/m, ""))
    ).toEqual(["no motion-direction outcome for holly-5"]);
    expect(
      motionEvidenceProblems(
        planted(fixture, /\*\*Fidelity run report:\*\*/, "**X:**")
      )
    ).toEqual(["no cited fidelity run report with its sha256"]);
    expect(
      motionEvidenceProblems(
        planted(fixture, /\*\*Result:\*\* (pass|fail)/, "**Result:** maybe")
      )
    ).toContain("no pass or fail result");
    expect(
      motionEvidenceProblems(planted(fixture, /`[0-9a-f]{40}`/, "`45310ba`"))
    ).toEqual(["no tested commit (a 40-character id)"]);
    // A run that stopped before the comparisons is not a result.
    expect(
      motionEvidenceProblems(
        planted(
          fixture,
          /It reached its comparisons and compared every/,
          "It stopped before the Holly comparisons and compared none of"
        )
      )
    ).toEqual(["the run did not complete its comparisons"]);
    // Nor is one that compared only some of the four states.
    expect(
      motionEvidenceProblems(
        planted(
          fixture,
          /It reached its comparisons and compared every[^\n]*`holly-6`\./,
          "It compared only holly-1 and holly-2."
        )
      )
    ).toEqual([
      "the compared states leave out holly-3, holly-4, holly-5, holly-6",
    ]);
    expect(
      motionEvidenceProblems(
        planted(
          fixture,
          /`holly-3` through `holly-6`/,
          "`holly-3` through `holly-5`"
        )
      )
    ).toEqual(["the compared states leave out holly-6"]);
    // A placeholder is not a report.
    expect(
      motionEvidenceProblems(
        planted(
          fixture,
          /\*\*Fidelity run report:\*\*[^\n]*/,
          `**Fidelity run report:** no report exists, sha256 \`${"0".repeat(64)}\``
        )
      )
    ).toEqual(["no cited fidelity run report with its sha256"]);
    expect(
      motionEvidenceProblems(
        planted(
          fixture,
          /sha256 `[0-9a-f]{64}`/g,
          `sha256 \`${"0".repeat(64)}\``
        )
      )
    ).toEqual(["no cited fidelity run report with its sha256"]);
  }
  // A passing run cannot carry a mismatch.
  expect(
    motionEvidenceProblems(
      planted(pass, /`holly-4`: no mismatch/, "`holly-4`: mismatch x+y+")
    )
  ).toEqual(["holly-4 reports a mismatch in a passing run"]);
});

test("historical allowlist closure has evidence", async ({}, testInfo) => {
  chromiumOnly(testInfo);
  const entry = ticketEntry("Amendment allowlist closure");
  expect(closureEvidenceProblems(entry)).toEqual([]);

  // The guard is real: it is in the spec the entry names, and it skips when
  // the PR base already holds that spec.
  const spec = read(HOLLY_SPEC);
  expect(spec).toContain("function ownPr()");
  expect(spec).toContain('test("changes stay within PRV-9 scope"');
  expect(spec).toContain("already holds");

  // The recorded base resolves and holds the spec, so the guard skips.
  const base = recordedCommit(entry, "PR-G base commit used as evidence") ?? "";
  expect(base).toMatch(FULL_SHA);
  expect(resolvesTo(base)).toBe(base);
  expect(gitOk(["cat-file", "-e", `${base}:${HOLLY_SPEC}`])).toBe(true);
  // On the PR that introduces this scenario it is that PR's base.
  const own = introducingPr();
  if (own) expect(base).toBe(resolvesTo(own.range.base));

  // Control: an entry missing a part is caught.
  expect(
    closureEvidenceProblems(entry.replace(/\*\*Recommendation:\*\*.*/, ""))
  ).toEqual(["no recommendation to close"]);
  expect(
    closureEvidenceProblems(
      entry.replace(/\*\*Why it skips on PR-G:\*\*.*/, "")
    )
  ).toEqual(["no reason the guard skips on PR-G"]);
  expect(
    closureEvidenceProblems(entry.replace("ownPr()", "something"))
  ).toEqual([`the guard line lacks ownPr()`]);
  expect(
    closureEvidenceProblems(entry.replace(/`[0-9a-f]{40}`/g, "`45310ba`"))
  ).toEqual(["no PR-G base commit (a 40-character id)"]);
  // The reversed recommendation and the reversed skip reason are caught.
  expect(
    closureEvidenceProblems(
      entry.replace(
        /\*\*Recommendation:\*\* close part/,
        "**Recommendation:** do not close part"
      )
    )
  ).toEqual(["no recommendation to close"]);
  expect(
    closureEvidenceProblems(
      entry.replace(/PR-G's base holds/, "PR-G's base lacks")
    )
  ).toEqual(["no reason the guard skips on PR-G"]);
});

/** The paths a follow-up may change. */
const outsideFollowUp = (files: string[]) =>
  files.filter((f) => !FOLLOW_UP_PATHS.includes(f));

test("follow-up changes stay within scope", async ({}, testInfo) => {
  chromiumOnly(testInfo);
  const own = introducingPr();
  test.skip(
    !own,
    "the follow-up's scope is checked on the PR that introduces it"
  );
  const { range, mergeBase } = own!;
  // Rename detection off, so a moved file shows as a path out and a path in.
  const files = git([
    "diff",
    "--name-only",
    "--no-renames",
    mergeBase,
    range.head,
  ])
    .split("\n")
    .filter(Boolean);
  expect(files).toContain(SPEC_FILE);
  expect(outsideFollowUp(files)).toEqual([]);

  // Control: any other path, or a rename out of scope, is caught.
  expect(
    outsideFollowUp([SPEC_FILE, "components/home/RangeHome.tsx", PRV9_TICKET])
  ).toEqual(["components/home/RangeHome.tsx"]);
  expect(outsideFollowUp(["docs/tickets/PRV-10.md"])).toEqual([
    "docs/tickets/PRV-10.md",
  ]);
});

test("follow-up scope activation reads the declaration, not comments", async ({}, testInfo) => {
  chromiumOnly(testInfo);
  const t = FOLLOW_UP_TITLE;
  expect(declaresFollowUp(`test("${t}", async () => {});`)).toBe(true);
  expect(declaresFollowUp(`test('${t}', async () => {});`)).toBe(true);
  expect(declaresFollowUp(`test(\n  "${t}",\n  async () => {}\n);`)).toBe(true);
  expect(declaresFollowUp(`// test("${t}", async () => {});`)).toBe(false);
  expect(declaresFollowUp(`/* test('${t}', () => {}); */`)).toBe(false);
  expect(declaresFollowUp(`const s = 'test("${t}")';`)).toBe(false);
  expect(declaresFollowUp(`test("other", async () => {});`)).toBe(false);
});

test("oversized keeps its checks for ordinary and unmatched requests", async ({}, testInfo) => {
  chromiumOnly(testInfo);
  const widthOf = (src: string) =>
    ({
      "/img/a-400.webp": 400,
      "/img/a-800.webp": 800,
      "/img/a-1200.webp": 1200,
    })[src];
  const picture = (width: number): Drawn => ({
    named: ["/img/a-800.webp"],
    width,
    picture: 1,
  });
  const load: Load = { src: "/img/a-800.webp", width: 150, picture: 1 };
  const ordinary: Start = {
    src: "/img/a-800.webp",
    width: 420,
    picture: 1,
    request: 1,
    superseded: false,
  };
  const over = ["/img/a-800.webp for 150px at DPR 1"];
  // An ordinary 800w request that loads and stays at 150px is rejected, with
  // or without a 420px start record.
  const asked = ["/img/a-800.webp"];
  expect(oversized([load], [picture(150)], asked, 1, widthOf)).toEqual(over);
  expect(
    oversized([load], [picture(150)], asked, 1, widthOf, [ordinary])
  ).toEqual(over);
  // The request that replaced a superseded one, charged to its picture
  // alone, is held to its start width alone, and the superseded one to the
  // width it had.
  const gone: Start = {
    src: "/img/a-1200.webp",
    width: 112,
    picture: 1,
    request: 0,
    superseded: true,
  };
  const replacing: Start = { ...ordinary, replaces: gone.request };
  const both = ["/img/a-1200.webp", "/img/a-800.webp"];
  const goneOver = "/img/a-1200.webp for 112px at DPR 1";
  expect(
    oversized([load], [picture(150)], both, 1, widthOf, [gone, replacing])
  ).toEqual([goneOver]);
  // A later request on the same picture that replaced nothing keeps its
  // checks, and so does a replacement charged to another picture as well.
  expect(
    oversized([load], [picture(150)], both, 1, widthOf, [gone, ordinary])
  ).toEqual([goneOver, ...over]);
  expect(
    oversized([load], [picture(150)], both, 1, widthOf, [
      gone,
      replacing,
      { ...replacing, picture: 2, replaces: undefined },
    ])
  ).toEqual([goneOver, ...over]);
  // A second request for the same path, with no start of its own, is still
  // checked against the picture's load and width.
  expect(
    oversized(
      [load],
      [picture(150)],
      ["/img/a-1200.webp", "/img/a-800.webp", "/img/a-800.webp"],
      1,
      widthOf,
      [gone, replacing]
    )
  ).toEqual([goneOver, ...over]);
  // A 1200w at 650px is superseded by a 400w that completes; then an
  // ordinary 800w starts at 420px, loads and stays at 150px. The 800w did
  // not replace anything, so it keeps its load and final width checks.
  expect(
    oversized(
      [{ src: "/img/a-400.webp", width: 650, picture: 1 }, load],
      [picture(150)],
      ["/img/a-1200.webp", "/img/a-400.webp", "/img/a-800.webp"],
      1,
      widthOf,
      [
        { ...gone, width: 650 },
        {
          src: "/img/a-400.webp",
          width: 650,
          picture: 1,
          request: 1,
          superseded: false,
          replaces: gone.request,
        },
        { ...ordinary, request: 2 },
      ]
    )
  ).toEqual(over);
});

// STU-908 begin
// ---------------------------------------------------------------------------
// STU-908: the two panels' action rows and link rows share one top edge.

/** Every number below is one panel's, read in the page (CSS px). */
interface PanelRows {
  id: string;
  top: number;
  bottom: number;
  actionTop: number;
  actionBottom: number;
  linkTop: number;
  linkBottom: number;
  /** The buttons sit on more than one line. */
  wraps: boolean;
  /** Between the first two buttons: down when wrapped, across when not. */
  buttonGap: number;
}

interface PeopleRows {
  panels: [PanelRows, PanelRows];
  rule: { top: number; bottom: number; insetLeft: number; insetRight: number };
  frameHeight: number;
  sectionHeight: number;
  /** The next section's top, from the document's top. */
  nextTop: number;
}

/** Reads the people section. The rows are found by their links, so the same read serves any markup. */
async function readPeople(page: Page): Promise<PeopleRows> {
  await page.evaluate(() => document.fonts.ready);
  return page.evaluate(() => {
    const section = document.querySelector<HTMLElement>("section#people")!;
    const frame = section.querySelector<HTMLElement>(
      ":scope > div:has(> article)"
    )!;
    const rect = (el: Element) => {
      const r = el.getBoundingClientRect();
      return {
        top: r.top + scrollY,
        bottom: r.bottom + scrollY,
        left: r.left,
        right: r.right,
      };
    };
    const panel = (article: Element): PanelRows => {
      const mail = article.querySelector('a[href^="mailto:"]')!;
      const actions = mail.parentElement!;
      const buttons = [...actions.children].map(rect);
      const links = article.querySelector(
        'a[href*="linkedin.com"]'
      )!.parentElement!;
      const a = rect(article);
      const wraps = buttons.some((b) => b.top !== buttons[0].top);
      const gap =
        buttons.length < 2
          ? 0
          : wraps
            ? buttons[1].top - buttons[0].bottom
            : buttons[1].left - buttons[0].right;
      return {
        id: article.id,
        top: a.top,
        bottom: a.bottom,
        actionTop: rect(actions).top,
        actionBottom: rect(actions).bottom,
        linkTop: rect(links).top,
        linkBottom: rect(links).bottom,
        wraps,
        buttonGap: gap,
      };
    };
    const [one, two] = [...frame.querySelectorAll(":scope > article")];
    const rule = rect(frame.children[1]);
    const box = frame.getBoundingClientRect();
    const ruleBox = frame.children[1].getBoundingClientRect();
    return {
      panels: [panel(one), panel(two)] as [PanelRows, PanelRows],
      rule: {
        top: rule.top,
        bottom: rule.bottom,
        insetLeft: ruleBox.left - box.left,
        insetRight: box.right - ruleBox.right,
      },
      frameHeight: rect(frame).bottom - rect(frame).top,
      sectionHeight: rect(section).bottom - rect(section).top,
      nextTop: rect(section.nextElementSibling!).top,
    };
  });
}

type Theme = "light" | "dark";
const THEMES: Theme[] = ["light", "dark"];

/** The faces a panel's text asks for that the page has not loaded. */
function missingFaces(
  loaded: string[],
  panels: { id: string; used: string[] }[]
): string[] {
  return panels.flatMap((p) =>
    p.used.filter((f) => !loaded.includes(f)).map((f) => `${p.id}: ${f}`)
  );
}

/** A settled page in its own context, so the theme and motion setting are the same on every build. */
async function openPeople(
  browser: Browser,
  origin: string,
  route: string,
  width: number,
  theme: Theme
) {
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    baseURL: origin,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  await stubVercelInsights(page);
  await page.goto(route);
  await page.waitForLoadState("networkidle");
  // The theme asked for is the theme applied, and the faces that set the
  // panels' wrapping (the name, the pitch and the buttons) are loaded.
  const state = await page.evaluate(async () => {
    await document.fonts.ready;
    const loaded = [...document.fonts]
      .filter((f) => f.status === "loaded")
      .map((f) => f.family.replace(/["']/g, ""));
    const first = (el: Element) =>
      getComputedStyle(el).fontFamily.split(",")[0].trim().replace(/["']/g, "");
    const panels = [...document.querySelectorAll("section#people article")].map(
      (article) => ({
        id: article.id,
        used: [
          article.querySelector("h3")!,
          article.querySelector(":scope > p")!,
          ...article.querySelector('a[href^="mailto:"]')!.parentElement!
            .children,
        ].map(first),
      })
    );
    return { theme: document.documentElement.dataset.theme, loaded, panels };
  });
  const at = `${route} at ${width} in ${theme}`;
  expect(state.theme, `${at}: applied theme`).toBe(theme);
  expect(state.panels.length, `${at}: both panels`).toBe(2);
  expect(missingFaces(state.loaded, state.panels), `${at}: faces`).toEqual([]);
  return { page, close: () => context.close() };
}

/** What a panel's rows show that the move must not change. */
const shape = (p: PanelRows) => ({
  wraps: p.wraps,
  buttonGap: p.buttonGap,
  actionToLink: p.linkTop - p.actionBottom,
  linkToBottom: p.bottom - p.linkBottom,
});

const withinOne = (a: number, b: number) => Math.abs(a - b) <= 1;

/**
 * What 91bb4ac drew, before the rows were pinned to the panels' bottoms. Read
 * with readPeople on a build of that commit (git archive, npm run build,
 * next start) in Chromium, reduced motion, web fonts loaded, a 900 px tall
 * viewport. `/` and `/about`, light and dark, gave the same numbers, so one
 * table serves all four. Panels are [Seth, Christine].
 */
const AT_91BB4AC = {
  1440: {
    panels: [
      { wraps: false, buttonGap: 12, actionToLink: 16, linkToBottom: 90 },
      { wraps: false, buttonGap: 12, actionToLink: 16, linkToBottom: 40 },
    ],
    frameHeight: 648,
    sectionHeight: 840,
  },
  920: {
    panels: [
      { wraps: false, buttonGap: 12, actionToLink: 16, linkToBottom: 208 },
      { wraps: true, buttonGap: 12, actionToLink: 16, linkToBottom: 40 },
    ],
    frameHeight: 900,
    sectionHeight: 1092,
  },
  820: {
    panels: [
      { wraps: true, buttonGap: 12, actionToLink: 16, linkToBottom: 84 },
      { wraps: true, buttonGap: 12, actionToLink: 16, linkToBottom: 40 },
    ],
    frameHeight: 900,
    sectionHeight: 1092,
  },
} as const;
/**
 * STU-911: at 920 px only Christine's buttons wrap, so Seth's single button
 * row now sits in a row as tall as hers and his link row stays level with
 * hers: his gap is the old 16 plus the 56 px the row has over his buttons.
 * Measured on the STU-911 build, `/` and `/about`, light and dark.
 */
const ACTION_TO_LINK_AT_920_NOW = [72, 16] as const;
/** The distance of the lower link row to its panel's bottom, at every desktop width. */
const LOWER_LINK_TO_BOTTOM = 40;

/** The phone layout at 91bb4ac, from the same read. */
const PHONE_91BB4AC = {
  order: ["seth", "christine"],
  /** Action and link rows' tops from their panel's top. */
  actionFromTop: [666, 690],
  linkFromTop: [778, 802],
  panelHeight: [826, 850],
  /** Gaps from the first panel to the rule and from the rule to the second. */
  ruleAbove: 0,
  ruleBelow: 0,
  ruleHeight: 1,
  ruleInset: [17, 17],
  frameHeight: 1679,
  sectionHeight: 1823,
};

const TITLE_ALIGN = "action and link rows share one top edge";
const TITLE_STACKED = "stacked panel order and spacing stay unchanged";
const TITLE_SCOPE = "two-of-us alignment stays within scope";

test("action and link rows share one top edge", async ({
  browser,
}, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(900_000);
  const origin = String(testInfo.project.use.baseURL);
  for (const route of ROUTES)
    for (const theme of THEMES)
      for (const width of [1440, 920, 820] as const) {
        const at = `${route} at ${width} in ${theme}`;
        const was = AT_91BB4AC[width];
        const { page, close } = await openPeople(
          browser,
          origin,
          route,
          width,
          theme
        );
        const now = await readPeople(page);
        const byId = (id: string) => now.panels.find((p) => p.id === id)!;
        const seth = byId("seth");
        const christine = byId("christine");
        expect(
          now.panels.map((p) => p.id).sort(),
          `${at}: the two panels`
        ).toEqual(["christine", "seth"]);
        // Both rows, side by side, share a top edge. At 920 px only one
        // action row wraps, so only the link rows have to meet.
        expect(withinOne(seth.linkTop, christine.linkTop), `${at}: links`).toBe(
          true
        );
        if (width !== 920)
          expect(
            withinOne(seth.actionTop, christine.actionTop),
            `${at}: actions`
          ).toBe(true);
        // Wrapping, the gaps and the bottom edge as 91bb4ac drew them.
        BOARD_PANELS.forEach((person, i) => {
          const p = byId(person.id);
          const was_ = was.panels[i];
          const s = shape(p);
          const who = `${at}: ${person.id}`;
          expect(s.wraps, `${who} wraps`).toBe(was_.wraps);
          expect(s.buttonGap, `${who} gap between buttons`).toBeCloseTo(
            was_.buttonGap,
            0
          );
          expect(s.actionToLink, `${who} gap to links`).toBeCloseTo(
            width === 920 ? ACTION_TO_LINK_AT_920_NOW[i] : was_.actionToLink,
            0
          );
          expect(
            withinOne(s.linkToBottom, LOWER_LINK_TO_BOTTOM),
            `${who} links to panel bottom (${s.linkToBottom})`
          ).toBe(true);
        });
        // At 920 px the same panel wraps and the other does not.
        if (width === 920)
          expect([seth.wraps, christine.wraps], `${at}: who wraps`).toEqual([
            false,
            true,
          ]);
        if (width === 820)
          expect([seth.wraps, christine.wraps], `${at}: both wrap`).toEqual([
            true,
            true,
          ]);
        // The frame and the section keep their height.
        expect(now.frameHeight, `${at}: frame`).toBeCloseTo(was.frameHeight, 0);
        expect(now.sectionHeight, `${at}: section`).toBeCloseTo(
          was.sectionHeight,
          0
        );

        // Failure control (1440 px): take the panels off the shared rows, so
        // nothing pins either row to the taller side, and the same measures
        // must fail.
        if (width === 1440) {
          await page.addStyleTag({
            content:
              "@media (min-width: 768px) { section#people > div > article { display: flex; flex-direction: column; } section#people > div > article > ul { display: block; } }",
          });
          const lifted = await readPeople(page);
          const [a, b] = lifted.panels;
          expect(
            Math.abs(a.actionTop - b.actionTop),
            `${at}: control, action rows`
          ).toBeGreaterThan(1);
          expect(
            Math.abs(a.linkTop - b.linkTop),
            `${at}: control, link rows`
          ).toBeGreaterThan(1);
        }
        await close();
      }

  // On the PR that adds this scenario: the next section starts where it did
  // before the change, in builds of the merge base and of the committed head.
  const own = ownStu908Pr();
  if ("skip" in own) {
    testInfo.annotations.push({ type: "next section", description: own.skip });
    return;
  }
  const before = await serveCommit(own.fork);
  const after = await serveCommit(own.head);
  try {
    for (const route of ROUTES)
      for (const theme of THEMES) {
        const tops: number[] = [];
        for (const url of [before.url, after.url]) {
          const { page, close } = await openPeople(
            browser,
            url,
            route,
            1440,
            theme
          );
          tops.push((await readPeople(page)).nextTop);
          await close();
        }
        expect(tops[1], `${route} in ${theme}: next section top`).toBe(tops[0]);
      }
  } finally {
    before.stop();
    after.stop();
  }
});

test("stacked panel order and spacing stay unchanged", async ({
  browser,
}, testInfo) => {
  chromiumOnly(testInfo);
  const origin = String(testInfo.project.use.baseURL);
  const was = PHONE_91BB4AC;
  for (const route of ROUTES)
    for (const theme of THEMES) {
      const at = `${route} at 390 in ${theme}`;
      const { page, close } = await openPeople(
        browser,
        origin,
        route,
        390,
        theme
      );
      const now = await readPeople(page);
      const [first, second] = now.panels;
      expect(
        now.panels.map((p) => p.id),
        `${at}: order`
      ).toEqual(was.order);
      expect(first.bottom, `${at}: first above the second`).toBeLessThanOrEqual(
        second.top
      );
      expect(now.rule.top - first.bottom, `${at}: above the rule`).toBeCloseTo(
        was.ruleAbove,
        0
      );
      expect(second.top - now.rule.bottom, `${at}: below the rule`).toBeCloseTo(
        was.ruleBelow,
        0
      );
      expect(now.rule.bottom - now.rule.top, `${at}: rule`).toBeCloseTo(
        was.ruleHeight,
        0
      );
      expect(
        [now.rule.insetLeft, now.rule.insetRight],
        `${at}: rule insets`
      ).toEqual(was.ruleInset);
      now.panels.forEach((p, i) => {
        const who = `${at}: ${p.id}`;
        expect(p.actionTop - p.top, `${who} actions`).toBeCloseTo(
          was.actionFromTop[i],
          0
        );
        expect(p.linkTop - p.top, `${who} links`).toBeCloseTo(
          was.linkFromTop[i],
          0
        );
        expect(p.bottom - p.top, `${who} height`).toBeCloseTo(
          was.panelHeight[i],
          0
        );
      });
      expect(now.frameHeight, `${at}: frame`).toBeCloseTo(was.frameHeight, 0);
      expect(now.sectionHeight, `${at}: section`).toBeCloseTo(
        was.sectionHeight,
        0
      );
      await close();
    }
});

/**
 * The PR that adds TITLE_ALIGN: its head holds the scenario and the target
 * branch's tip does not. The tip is checked, not the merge base, so a branch
 * cut before this merges, run against a target that has it, skips. `fork` is
 * the merge base of the target and the head.
 */
const parseTs = (src: string) =>
  ts.createSourceFile("spec.ts", src, ts.ScriptTarget.Latest, true);

/** Top-level `const NAME = "text"` bindings. */
function stringConsts(sf: ts.SourceFile): Map<string, string> {
  const out = new Map<string, string>();
  for (const st of sf.statements)
    if (ts.isVariableStatement(st))
      for (const d of st.declarationList.declarations)
        if (
          ts.isIdentifier(d.name) &&
          d.initializer &&
          (ts.isStringLiteral(d.initializer) ||
            ts.isNoSubstitutionTemplateLiteral(d.initializer))
        )
          out.set(d.name.text, d.initializer.text);
  return out;
}

/** A call `test(...)` written as a statement, or undefined. */
function testRegistration(st: ts.Statement): ts.CallExpression | undefined {
  if (!ts.isExpressionStatement(st)) return undefined;
  const call = st.expression;
  return ts.isCallExpression(call) &&
    ts.isIdentifier(call.expression) &&
    call.expression.text === "test"
    ? call
    : undefined;
}

/** The title a registration names: a literal, or a const that holds one. */
function registeredTitle(
  call: ts.CallExpression,
  consts: Map<string, string>
): string | undefined {
  const [first] = call.arguments;
  if (!first) return undefined;
  if (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first))
    return first.text;
  if (ts.isIdentifier(first)) return consts.get(first.text);
  return undefined;
}

/** Whether a spec's top-level statements register a scenario with this title. */
function registersTitle(source: string, title: string): boolean {
  const sf = parseTs(source);
  const consts = stringConsts(sf);
  return sf.statements.some((st) => {
    const call = testRegistration(st);
    return call !== undefined && registeredTitle(call, consts) === title;
  });
}

const registersScope = (source: string) => registersTitle(source, TITLE_SCOPE);

function ownStu908Pr(): { fork: string; head: string } | { skip: string } {
  const range = prRange();
  if (!range) return { skip: NO_PR };
  const fromEnv = process.env.PR_BASE_SHA?.trim();
  const tip =
    fromEnv ||
    (spawnSync("git", ["rev-parse", "-q", "--verify", "origin/main"], {
      cwd: ROOT,
    }).status === 0
      ? "origin/main"
      : range.base);
  const holds = (sha: string) => {
    const listed = spawnSync("git", ["ls-tree", sha, "--", SPEC_FILE], {
      cwd: ROOT,
      encoding: "utf8",
    });
    if (listed.status !== 0)
      throw new Error(`git ls-tree ${sha} failed: ${listed.stderr}`);
    if (!listed.stdout.trim()) return false;
    const shown = spawnSync("git", ["show", `${sha}:${SPEC_FILE}`], {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    if (shown.status !== 0)
      throw new Error(`git show ${sha}:${SPEC_FILE} failed: ${shown.stderr}`);
    return registersScope(shown.stdout);
  };
  if (holds(tip)) return { skip: `${tip} already holds the scenario` };
  if (!holds(range.head))
    return { skip: `${range.head} does not hold the scenario` };
  const fork = git(["merge-base", tip, range.head]).trim();
  return { fork, head: range.head };
}

const STU908_FILES = [
  "components/people/TwoOfUs.tsx",
  "docs/boards/deviations.md",
  "e2e/people.spec.ts",
];
const DEVIATIONS = "docs/boards/deviations.md";

/**
 * Why `head` is not `base` plus the action-and-link wrapper and the layout
 * classes that pin it down, or null. Only those edits and the indentation they
 * add are undone; what is left has to equal `base` character for character,
 * so every class string and control attribute, the home-only data-count
 * values included, is the same.
 */
function wrapperProblem(base: string, head: string): string | null {
  const classes = [
    'className="flex min-w-0 flex-col px-4',
    'className="min-w-0 px-4',
  ];
  if (head.split(classes[0]).length !== 2) return "the panel's flex classes";
  const lines = head.replace(classes[0], classes[1]).split("\n");
  const open = lines.findIndex((l) => l.trim() === '<div className="mt-auto">');
  if (open < 0) return "no wrapper";
  if (lines.filter((l) => l.includes("mt-auto")).length !== 1)
    return "mt-auto more than once";
  const close = lines.findIndex(
    (l, i) => i > open && l.trim() === "</article>"
  );
  if (lines[close - 1]?.trim() !== "</div>") return "the wrapper's close";
  const inner = lines.slice(open + 1, close - 1).map((l) => {
    if (l === "") return l;
    return l.startsWith("  ") ? l.slice(2) : `?${l}`;
  });
  const undone = [...lines.slice(0, open), ...inner, ...lines.slice(close)];
  return undone.join("\n") === base
    ? null
    : "the file differs beyond the wrapper";
}

/** The added and removed lines of a zero-context diff. */
function changedLines(diff: string) {
  const lines = diff.split("\n");
  const pick = (mark: string) =>
    lines
      .filter((l) => l.startsWith(mark) && !l.startsWith(mark.repeat(3)))
      .map((l) => l.slice(1));
  return { added: pick("+"), removed: pick("-") };
}

/** The nine rows this ticket adds: property, board value, built value. */
const STU908_ROWS = [
  ["key control:3 y", "613", "663"],
  ["key control:4 y", "613", "663"],
  ["key control:5 y", "673", "723"],
  ["key control:6 y", "673", "723"],
  ["key text:4 y", "673", "723"],
  ["gap control:9 to control:3", "-17", "33"],
  ["gap control:4 to control:10", "6", "-44"],
  ["gap control:11 to control:5", "-34", "16"],
  ["gap control:6 to control:12", "26", "-24"],
] as const;
const OWNER_WORDS =
  "For the two of us, can we make it symmetric also? I hate the the buttons and the links are not aligned";

/** The register's cells in a raw table line, or null when it is not a row. */
function rawCells(line: string): string[] | null {
  const t = line.trim();
  if (!t.startsWith("|") || !t.endsWith("|")) return null;
  return t.slice(1, -1).split(/(?<!\\)\|/);
}

/** Why a raw added line is not a register row of eleven cells, or null. */
function rawRowProblem(line: string): string | null {
  const cells = rawCells(line);
  if (!cells) return "not a table row";
  return cells.length === 11 ? null : `${cells.length} cells, not 11`;
}

/** Why a row is not one of the nine, or null. Signed rows go by the register's own check. */
function rowProblem(d: Deviation): string | null {
  const fail = (what: string) => `${d.id}: ${what}`;
  if (!/^STU908-\d+$/.test(d.id)) return fail("id");
  if (d.section.join(", ") !== "home/people, about/people")
    return fail("section");
  if (d.state.join(", ") !== "default, default-rm") return fail("state");
  if (d.width.join(", ") !== "1440") return fail("width");
  if (d.theme.join(", ") !== "light, dark") return fail("theme");
  if (!d.from.includes(`(owner, 2026-12-15: "${OWNER_WORDS}")`))
    return fail("the owner's attribution");
  if (d.accepted !== "pending" && !isAccepted(d)) return fail("accepted");
  if (d.expires !== null) return fail("expires");
  return STU908_ROWS.some(
    ([p, b, v]) => p === d.property && b === d.board && v === d.built
  )
    ? null
    : fail("property, board and built");
}

const BEGIN_MARK = "// STU-908 " + "begin";
const END_MARK = "// STU-908 " + "end";
const NEW_TITLES = [TITLE_ALIGN, TITLE_STACKED, TITLE_SCOPE];
/** The only members of `test` the new scenarios may touch. */
const TEST_MEMBERS = ["skip", "setTimeout"];

/** Every node under `node`, itself included. */
function walk(node: ts.Node, visit: (n: ts.Node) => void) {
  visit(node);
  ts.forEachChild(node, (c) => walk(c, visit));
}

/** The names an import declaration binds. */
function boundNames(imp: ts.ImportDeclaration): string[] {
  const c = imp.importClause;
  if (!c) return [];
  const out: string[] = [];
  if (c.name) out.push(c.name.text);
  const nb = c.namedBindings;
  if (nb && ts.isNamespaceImport(nb)) out.push(nb.name.text);
  if (nb && ts.isNamedImports(nb))
    for (const e of nb.elements) out.push(e.name.text);
  return out;
}

/**
 * Why `head` is not `base` plus the marked block, or null. Outside the
 * markers the statements are the base's, text for text, bar added imports of
 * names the block uses. Inside, exactly three top-level registrations with
 * the three titles, no other use of `test`, and nothing else at the top level
 * that runs.
 */
function specProblem(base: string, head: string): string | null {
  if (head.split(BEGIN_MARK).length !== 2) return "not one begin marker";
  if (head.split(END_MARK).length !== 2) return "not one end marker";
  const from = head.indexOf(BEGIN_MARK);
  const to = head.indexOf(END_MARK) + END_MARK.length;
  if (to <= from) return "markers out of order";
  const sf = parseTs(head);
  const inside = (n: ts.Node) => n.getStart(sf) >= from && n.end <= to;
  const block = sf.statements.filter(inside);
  const outside = sf.statements.filter((n) => !inside(n));
  const baseTexts = parseTs(base).statements.map((n) => n.getText());
  const baseSet = new Set(baseTexts);
  const added = outside.filter(
    (n): n is ts.ImportDeclaration =>
      ts.isImportDeclaration(n) && !baseSet.has(n.getText(sf))
  );
  const kept = outside.filter(
    (n) => !added.includes(n as ts.ImportDeclaration)
  );
  if (kept.map((n) => n.getText(sf)).join("\n") !== baseTexts.join("\n"))
    return "statements outside the block differ from the base";

  const consts = stringConsts(sf);
  const titles: (string | undefined)[] = [];
  let calls = 0;
  const used = new Set<string>();
  let problem: string | null = null;
  for (const st of block) {
    const reg = testRegistration(st);
    if (reg) titles.push(registeredTitle(reg, consts));
    else if (ts.isExpressionStatement(st))
      problem = "a statement that runs in the block";
    walk(st, (n) => {
      if (!ts.isIdentifier(n)) return;
      used.add(n.text);
      if (n.text !== "test") return;
      const parent = n.parent;
      if (ts.isPropertyAccessExpression(parent) && parent.name === n) return;
      if (ts.isCallExpression(parent) && parent.expression === n) {
        calls += 1;
        return;
      }
      if (
        ts.isPropertyAccessExpression(parent) &&
        parent.expression === n &&
        TEST_MEMBERS.includes(parent.name.text)
      )
        return;
      problem = "`test` used beyond registering a scenario";
    });
  }
  if (problem) return problem;
  if (calls !== 3 || titles.length !== 3) return "not three registrations";
  if ([...titles].sort().join("|") !== [...NEW_TITLES].sort().join("|"))
    return "titles are not the three scenarios";
  for (const imp of added)
    for (const name of boundNames(imp))
      if (!used.has(name)) return `import ${name} is not used by the block`;
  return null;
}

test("two-of-us alignment stays within scope", async ({}, testInfo) => {
  chromiumOnly(testInfo);
  const own = ownStu908Pr();
  test.skip("skip" in own, "skip" in own ? own.skip : "");
  const { fork, head } = own as { fork: string; head: string };
  const diff = (args: string[], file?: string) =>
    git([
      "diff",
      "--no-renames",
      ...args,
      fork,
      head,
      ...(file ? ["--", file] : []),
    ]);
  const files = diff(["--name-only"]).split("\n").filter(Boolean).sort();
  expect(files).toEqual(STU908_FILES);

  // The deviations: only the nine rows added, nothing else touched.
  const dev = changedLines(diff(["-U0"], DEVIATIONS));
  expect(dev.removed).toEqual([]);
  expect(dev.added.map(rawRowProblem)).toEqual(dev.added.map(() => null));
  const rowsBefore = parseDeviations(git(["show", `${fork}:${DEVIATIONS}`]));
  const rowsAfter = parseDeviations(git(["show", `${head}:${DEVIATIONS}`]));
  expect(rowsAfter.slice(0, rowsBefore.length)).toEqual(rowsBefore);
  const added = rowsAfter.slice(rowsBefore.length);
  expect(added.map(rowProblem)).toEqual(added.map(() => null));
  expect(
    added.map((d) => [d.property, d.board, d.built]).sort(),
    "exactly the nine rows"
  ).toEqual(STU908_ROWS.map((r) => [...r]).sort());
  expect(dev.added.length, "added lines are the rows").toBe(added.length);
  expect(new Set(added.map((d) => d.id)).size).toBe(added.length);
  // Controls: a control that did not move, a From cell without the owner's
  // attribution and a twelfth cell are each refused.
  expect(
    rowProblem({ ...added[0], property: "key control:1 y" })
  ).not.toBeNull();
  expect(rowProblem({ ...added[0], from: "lines up" })).not.toBeNull();
  expect(rawRowProblem(dev.added[0] + " extra |")).not.toBeNull();

  // TwoOfUs.tsx: the wrapper and its layout classes only.
  const tsx = "components/people/TwoOfUs.tsx";
  const before = git(["show", `${fork}:${tsx}`]);
  const after = git(["show", `${head}:${tsx}`]);
  expect(wrapperProblem(before, after)).toBeNull();
  const homeCounts = (src: string) =>
    src.match(/data-count=\{home \? `[^`]+` : undefined\}/g) ?? [];
  expect(homeCounts(after)).toEqual(homeCounts(before));
  expect(homeCounts(after)).toHaveLength(2);
  // Control: a changed attribute is caught.
  expect(
    wrapperProblem(before, after.replace("-home`", "-here`"))
  ).not.toBeNull();
  expect(
    wrapperProblem(before, after.replace('"mt-5 flex', '"mt-5  flex'))
  ).not.toBeNull();

  // This spec: only the marked block is new.
  const specBefore = git(["show", `${fork}:${SPEC_FILE}`]);
  const specAfter = git(["show", `${head}:${SPEC_FILE}`]);
  expect(specBefore.includes(BEGIN_MARK)).toBe(false);
  expect(specProblem(specBefore, specAfter)).toBeNull();
  // Controls, on strings: each of these edits must be refused.
  const into = (text: string, where: "block" | "after") =>
    where === "block"
      ? specAfter.replace(END_MARK, `${text}\n${END_MARK}`)
      : `${specAfter}\n${text}\n`;
  expect(
    specProblem(specBefore, into("test . beforeEach(() => {});", "block"))
  ).not.toBeNull();
  expect(
    specProblem(
      specBefore,
      into('const T4 = "x";\ntest(T4, async () => {});', "block")
    )
  ).not.toBeNull();
  expect(
    specProblem(
      specBefore,
      into('import q from "q"\ntest.use({ x: 1 })', "after")
    )
  ).not.toBeNull();
  expect(
    specProblem(specBefore, into("test.use({ x: 1 });", "after"))
  ).not.toBeNull();
  // Scenario detection reads the syntax, not the text.
  const title = TITLE_SCOPE;
  expect(
    registersTitle(`const s = \`test("${title}", () => {})\`;`, title)
  ).toBe(false);
  expect(registersTitle(`// test("${title}", () => {})`, title)).toBe(false);
  expect(registersTitle(`test('${title}', async () => {});`, title)).toBe(true);
  expect(
    registersTitle(`const T = "${title}";\ntest(T, () => {});`, title)
  ).toBe(true);
  // A panel set in a fallback face is reported.
  expect(
    missingFaces(
      ["Red Hat Text"],
      [
        { id: "seth", used: ["Red Hat Text"] },
        { id: "christine", used: ["Red Hat Text", "Arial"] },
      ]
    )
  ).toEqual(["christine: Arial"]);
});
// STU-908 end

// ---------------------------------------------------------------------------
// STU-911: every matching row of the two panels, from "Open to" down, shares
// one top edge at 768 px and wider.

/** The tops of one panel's rows, read in the page (CSS px, from the document's top). */
interface RowTops {
  openTo: number;
  heading: number;
  /** Each work row's top divider and its first text line. */
  work: { divider: number; text: number }[];
  listBottom: number;
  actions: number;
  links: number;
}

async function readRowTops(page: Page): Promise<RowTops[]> {
  await page.evaluate(() => document.fonts.ready);
  return page.evaluate(() => {
    const top = (el: Element) => el.getBoundingClientRect().top + scrollY;
    return [...document.querySelectorAll("section#people > div > article")].map(
      (article) => {
        const list = article.querySelector("ul")!;
        return {
          openTo: top(article.querySelector("strong")!.parentElement!),
          heading: top(article.querySelector("h4")!),
          work: [...list.children].map((li) => ({
            divider: top(li),
            text: top(li.querySelector("a")!),
          })),
          listBottom: list.getBoundingClientRect().bottom + scrollY,
          actions: top(
            article.querySelector('a[href^="mailto:"]')!.parentElement!
          ),
          links: top(
            article.querySelector('a[href*="linkedin.com"]')!.parentElement!
          ),
        };
      }
    );
  });
}

/** The 1440 px frame height on the merge base f55a8d4, light and dark, `/` and `/about`. */
const FRAME_HEIGHT_1440_AT_MERGE_BASE = 648;

test("matching rows share one top edge", async ({ browser }, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(300_000);
  const origin = String(testInfo.project.use.baseURL);
  for (const route of ROUTES)
    for (const theme of THEMES)
      for (const width of [1440, 1024, 820, 768] as const) {
        const at = `${route} at ${width} in ${theme}`;
        const { page, close } = await openPeople(
          browser,
          origin,
          route,
          width,
          theme
        );
        const [a, b] = await readRowTops(page);
        const same = (what: string, x: number, y: number) =>
          expect(withinOne(x, y), `${at}: ${what} (${x} and ${y})`).toBe(true);
        same("Open to", a.openTo, b.openTo);
        same("What I did here", a.heading, b.heading);
        expect(a.work.length, `${at}: work rows`).toBe(3);
        expect(b.work.length, `${at}: work rows`).toBe(3);
        a.work.forEach((row, i) => {
          same(`work ${i + 1} divider`, row.divider, b.work[i].divider);
          same(`work ${i + 1} text`, row.text, b.work[i].text);
        });
        same("list bottom divider", a.listBottom, b.listBottom);
        same("buttons", a.actions, b.actions);
        same("links", a.links, b.links);

        if (width === 1440) {
          const frame = await page.evaluate(
            () =>
              document
                .querySelector("section#people > div:has(> article)")!
                .getBoundingClientRect().height
          );
          expect(frame, `${at}: frame height`).toBeCloseTo(
            FRAME_HEIGHT_1440_AT_MERGE_BASE,
            0
          );
          // Failure control: take the panels off the shared rows, and the
          // same rows must drift apart.
          await page.addStyleTag({
            content:
              "@media (min-width: 768px) { section#people > div > article { display: flex; flex-direction: column; } section#people > div > article > ul { display: block; } }",
          });
          const [c, d] = await readRowTops(page);
          expect(
            Math.abs(c.openTo - d.openTo),
            `${at}: control, Open to`
          ).toBeGreaterThan(1);
          expect(
            Math.abs(c.work[1].divider - d.work[1].divider),
            `${at}: control, second work row`
          ).toBeGreaterThan(1);
        }
        await close();
      }
});
