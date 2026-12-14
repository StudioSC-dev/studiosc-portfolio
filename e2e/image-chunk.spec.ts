import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { expect, type Request, type TestInfo } from "@playwright/test";
import { test } from "./support/test";
import {
  existsAt,
  git,
  gitOk,
  prRange,
  ROOT,
  type PrRange,
} from "./support/git";
import { stubVercelInsights } from "./support/page";
import { BUDGET_ROUTES, firstLoadJs } from "./support/perf";
import { compareBuilds, visibleMarkup } from "../scripts/compare-builds";

/**
 * PRV-45: the post page (/blog/[slug]) and the case-study page (/work/[slug])
 * share one client chunk for next/link and next/image. Turbopack emits a page's
 * small client set as one chunk, and two pages share it only when their sets
 * are equal; PRV-16 gave the post page a second copy by adding the Gallery to
 * it alone. The checks read the production build the suite serves.
 */

const SPEC_FILE = "e2e/image-chunk.spec.ts";
const TICKET = "docs/tickets/PRV-45.md";
const BASELINE = "e2e/fixtures/perf-baseline.json";
const NEXT = path.join(ROOT, ".next");
const IMAGE = "[project]/node_modules/next/dist/client/image-component.js";
const ROOT_LAYOUT = "[project]/app/layout";
/** The post and case-study pages, which share the chunk. */
const SLUG_PAGES = ["/blog/[slug]", "/work/[slug]"] as const;
/**
 * The home and work-list pages. Before PRV-11 their own chunk held next/image
 * (one copy shared by both); since PRV-11 they draw their previews as plain
 * images, so neither loads next/image's client component.
 */
const LIST_PAGES = ["/", "/work"] as const;
/** The routes whose first load prefetches both [slug] pages. */
const BLOG_ROUTES = ["/blog", "/blog/tallyandtrace-performance"] as const;

function chromiumOnly(testInfo: TestInfo) {
  test.skip(
    testInfo.project.name !== "chromium",
    "the build is checked once, in Chromium"
  );
}

/** This ticket's own PR: its base does not hold this spec. */
function ownPr(): { range: PrRange } | { skip: string } {
  const range = prRange();
  if (!range) return { skip: "a build without a PR range has no PR to judge" };
  if (existsAt(range.base, SPEC_FILE))
    return { skip: `${range.base} already holds ${SPEC_FILE}` };
  return { range };
}

interface ClientManifest {
  clientModules: Record<string, { id: number | string; chunks: string[] }>;
  entryJSFiles: Record<string, string[]>;
}

/** A page's client reference manifest, as the build wrote it. */
function manifestOf(page: string): ClientManifest {
  const dir = page === "/" ? "" : page;
  const file = path.join(
    NEXT,
    "server/app",
    dir,
    "page_client-reference-manifest.js"
  );
  const sandbox: { __RSC_MANIFEST?: Record<string, ClientManifest> } = {};
  runInNewContext(readFileSync(file, "utf8"), sandbox);
  const manifest = sandbox.__RSC_MANIFEST?.[`${dir}/page`];
  if (!manifest) throw new Error(`${file} holds no manifest for ${dir}/page`);
  return manifest;
}

/** `/_next/static/chunks/x.js` or `static/chunks/x.js` as `static/chunks/x.js`. */
const chunkPath = (url: string) => url.replace(/^.*?(static\/chunks\/)/, "$1");

/** The page's entry key in its manifest's `entryJSFiles`. */
const pageEntry = (page: string) =>
  `[project]/app${page === "/" ? "" : page}/page`;

/**
 * The page segment's own chunks: those its entry lists beyond every layout's
 * (the root layout's and any nested one, such as the post route's).
 */
function pageChunks(page: string): string[] {
  const { entryJSFiles } = manifestOf(page);
  const entry = entryJSFiles[pageEntry(page)];
  if (!entry || !entryJSFiles[ROOT_LAYOUT])
    throw new Error(`${page}: no page or root entry`);
  const inLayouts = Object.entries(entryJSFiles)
    .filter(([key]) => key.endsWith("/layout"))
    .flatMap(([, chunks]) => chunks.map(chunkPath));
  return entry.map(chunkPath).filter((c) => !inLayouts.includes(c));
}

/** The chunks of the page's layouts below the root layout. */
function nestedLayoutChunks(page: string): string[] {
  const { entryJSFiles } = manifestOf(page);
  const root = entryJSFiles[ROOT_LAYOUT].map(chunkPath);
  return Object.entries(entryJSFiles)
    .filter(([key]) => key.endsWith("/layout") && key !== ROOT_LAYOUT)
    .flatMap(([, chunks]) => chunks.map(chunkPath))
    .filter((c) => !root.includes(c));
}

/**
 * The module ids a chunk's source registers. A chunk only pushes its module
 * factories onto `TURBOPACK` (none of them runs here): after the leading
 * script, a run of one or more ids, then the factory they all name.
 */
function definedIds(source: string): Set<string> {
  const pushed: unknown[][] = [];
  const sandbox = {
    TURBOPACK: { push: (entry: unknown[]) => pushed.push(entry) },
  };
  runInNewContext(source, sandbox);
  const ids = new Set<string>();
  for (const entry of pushed) {
    let run: string[] = [];
    for (const item of entry.slice(1)) {
      if (typeof item === "number" || typeof item === "string")
        run.push(String(item));
      else {
        if (typeof item === "function") for (const id of run) ids.add(id);
        run = [];
      }
    }
  }
  return ids;
}

const chunkModules = new Map<string, Set<string>>();

/** The module ids a chunk of the build defines. */
function modulesOf(chunk: string): Set<string> {
  const cached = chunkModules.get(chunk);
  if (cached) return cached;
  const ids = definedIds(readFileSync(path.join(NEXT, chunk), "utf8"));
  chunkModules.set(chunk, ids);
  return ids;
}

/** The id of next/image's client component, the same in every manifest. */
function imageId(): string {
  // The slug pages only: the home and work list no longer load next/image.
  const pages = [...SLUG_PAGES];
  const ids = pages.map((page) => manifestOf(page).clientModules[IMAGE]?.id);
  for (const [i, id] of ids.entries())
    expect(id, `${pages[i]} loads next/image's client component`).toBeDefined();
  expect(new Set(ids).size, "one module id for next/image").toBe(1);
  return String(ids[0]);
}

/** The files among `chunks` that define module `id`, sorted. */
const definers = (chunks: readonly string[], id: string) =>
  [...new Set(chunks.filter((chunk) => modulesOf(chunk).has(id)))].sort();

/** The files among `pages`' own chunks that define module `id`, sorted. */
const holders = (pages: readonly string[], id: string) =>
  definers(pages.flatMap(pageChunks), id);

test("the chunk parser reads every id a factory registers", async ({}, testInfo) => {
  chromiumOnly(testInfo);
  const push = (items: string) =>
    `(globalThis.TURBOPACK||(globalThis.TURBOPACK=[])).push([null,${items}]);`;
  // A factory registered under several consecutive ids, as Turbopack packs them.
  expect([...definedIds(push("5500,92536,function(){}"))].sort()).toEqual([
    "5500",
    "92536",
  ]);
  expect(
    [...definedIds(push('1,()=>{},"a",2,3,function(){},{x:1}'))].sort()
  ).toEqual(["1", "2", "3", "a"]);
  // Ids with no factory after them register nothing.
  expect([...definedIds(push("7,{x:1},8"))]).toEqual([]);
});

test("the post and case-study pages share one chunk", async ({}, testInfo) => {
  chromiumOnly(testInfo);
  const image = imageId();
  const [blog, work] = SLUG_PAGES.map(pageChunks);

  // next/image's client component is in one file across both page segments'
  // own chunks, and each page lists that file.
  const files = definers([...blog, ...work], image);
  expect(
    files,
    "files in the two pages' own chunks defining next/image"
  ).toHaveLength(1);
  const [shared] = files;
  expect(blog, "/blog/[slug] lists the shared file").toContain(shared);
  expect(work, "/work/[slug] lists the shared file").toContain(shared);

  // Every module both page segments load is defined exactly once across
  // their own chunks, in that same file.
  const modules = (chunks: string[]) =>
    new Set(chunks.flatMap((c) => [...modulesOf(c)]));
  const workModules = modules(work);
  const common = [...modules(blog)].filter((id) => workModules.has(id));
  expect(common, "the pages share client modules").toContain(image);
  const elsewhere = common.filter((id) => {
    const at = definers([...blog, ...work], id);
    return at.length !== 1 || at[0] !== shared;
  });
  expect(elsewhere, `shared modules outside ${shared}`).toEqual([]);

  // No layout between the root and either page defines next/image.
  for (const page of SLUG_PAGES)
    expect(
      definers(nestedLayoutChunks(page), image),
      `${page}: layout chunks defining next/image`
    ).toEqual([]);
});

test("a post or the writing list loads the shared chunk once", async ({
  browser,
  baseURL,
}, testInfo) => {
  chromiumOnly(testInfo);
  const image = imageId();
  const slugFiles = holders(SLUG_PAGES, image);
  const origin = new URL(baseURL!).origin;
  for (const route of BLOG_ROUTES) {
    await test.step(route, async () => {
      const context = await browser.newContext({ baseURL });
      try {
        const page = await context.newPage();
        await stubVercelInsights(page);
        // Every completed request, whatever its resource type.
        const finished: Request[] = [];
        page.on("requestfinished", (request) => finished.push(request));
        const response = await page.goto(route, { waitUntil: "networkidle" });
        // Soft, so each route reports its own result.
        expect.soft(response?.status(), `${route}: status`).toBe(200);
        // Every same-origin JS chunk that loaded successfully by the first
        // network idle.
        const loaded = new Set<string>();
        for (const request of [...finished]) {
          const url = new URL(request.url());
          if (
            url.origin === origin &&
            /^\/_next\/static\/chunks\/.+\.js$/.test(url.pathname) &&
            (await request.response())?.ok()
          )
            loaded.add(chunkPath(url.pathname));
        }
        expect.soft(loaded.size, `${route}: chunks loaded`).toBeGreaterThan(0);
        const defining = definers([...loaded], image);
        // Exactly the post and case-study pages' file; the list pages load
        // none of their own.
        expect
          .soft(defining, `${route}: loaded files defining next/image`)
          .toEqual([...new Set(slugFiles)].sort());
        expect
          .soft(
            defining,
            `${route}: one copy for the post and case-study pages`
          )
          .toHaveLength(1);
      } finally {
        await context.close();
      }
    });
  }
});

test("a post reached by a link hydrates its gallery", async ({
  page,
}, testInfo) => {
  const total = Object.keys(
    JSON.parse(
      readFileSync(
        path.join(ROOT, "public/blog/first-marathon/photos.json"),
        "utf8"
      )
    ).photos
  ).length;
  chromiumOnly(testInfo);
  await stubVercelInsights(page);
  await page.goto("/blog", { waitUntil: "networkidle" });
  await expect(page).toHaveURL(/\/blog\/work$/);
  // A marker on the window survives only a client-side navigation.
  await page.evaluate(() => {
    (window as unknown as { __prv45: boolean }).__prv45 = true;
  });
  await page.locator('a[href="/blog/life"]').first().click();
  await expect(page).toHaveURL(/\/blog\/life$/);
  await page.locator('a[href="/blog/first-marathon"]').first().click();
  await expect(page).toHaveURL(/\/blog\/first-marathon$/);
  expect(
    await page.evaluate(
      () => (window as unknown as { __prv45?: boolean }).__prv45
    ),
    "the post was reached without a full page load"
  ).toBe(true);
  const gallery = page.locator('figure[aria-label="Gallery"]');
  await expect(gallery).toHaveCount(1);
  const counter = gallery.locator("[data-gallery-counter]");
  await expect(counter).toHaveText(`1 / ${total}`);
  await gallery.getByRole("button", { name: "Next photo" }).click();
  await expect(counter).toHaveText(`2 / ${total}`);
  await gallery.getByRole("button", { name: `Photo 1 of ${total}` }).click();
  await expect(counter).toHaveText(`1 / ${total}`);
});

/**
 * First-load JS of each budget route on 99f25c6, PRV-45's PR base, measured
 * with firstLoadJs on its production build. The four routes this ticket does
 * not touch must measure exactly this on the head.
 */
const BASE_SHA = "99f25c6864eaaaeefb1ace6ac718e102160d5487";
const BASE_BYTES: Record<string, number> = {
  "/": 227797,
  "/work": 234133,
  "/work/tallyandtrace": 234133,
  "/blog": 241483,
  "/blog/tallyandtrace-performance": 241483,
  "/about": 227797,
};
/** The most the blog routes may measure on the head. */
const BLOG_CAP = 236000;

test("the blog routes drop and no other route moves", async ({
  browser,
  baseURL,
}, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(300_000);
  const own = ownPr();
  test.skip("skip" in own, `${"skip" in own ? own.skip : ""}`);
  const { base } = (own as { range: PrRange }).range;
  expect(
    git(["rev-parse", base]).trim(),
    "the base figures were measured on 99f25c6; remeasure them for a new base"
  ).toBe(BASE_SHA);
  const measured: Record<string, number> = {};
  for (const route of BUDGET_ROUTES) {
    const { status, bytes } = await firstLoadJs(browser, baseURL!, route);
    expect(status, route).toBe(200);
    measured[route] = bytes;
  }
  testInfo.annotations.push({
    type: "first-load JS",
    description: JSON.stringify(measured),
  });
  for (const route of BLOG_ROUTES)
    expect(measured[route], route).toBeLessThanOrEqual(BLOG_CAP);
  for (const route of BUDGET_ROUTES)
    if (!(BLOG_ROUTES as readonly string[]).includes(route))
      expect(measured[route], route).toBe(BASE_BYTES[route]);
});

test("the build comparison drops only script preloads", async ({}, testInfo) => {
  chromiumOnly(testInfo);
  const preload = (href: string, order = 0) =>
    order === 0
      ? `<link rel="preload" as="script" fetchPriority="low" href="${href}"/>`
      : `<link href='${href}' AS=script REL="preload">`;
  const prefetch = (href: string) =>
    `<link rel="prefetch" as="script" href="${href}"/>`;
  const page = (head: string) =>
    `<html><head>${head}<link rel="stylesheet" href="/a.css"/></head><body><img src="/x.webp"/><script src="/c.js"></script></body></html>`;

  // A script preload goes, in either attribute order; a prefetch stays.
  expect(visibleMarkup(page(preload("/1.js")))).toBe(
    page("").replace(/<script.*<\/script>/, "")
  );
  expect(visibleMarkup(page(preload("/2.js", 1)))).toBe(
    page("").replace(/<script.*<\/script>/, "")
  );
  expect(visibleMarkup(page(prefetch("/1.js")))).toContain(prefetch("/1.js"));
  for (const rel of ["preload prefetch", "modulepreload"])
    expect(
      visibleMarkup(`<link rel="${rel}" as="script" href="/1.js">`)
    ).not.toBe("");

  // End to end: two builds that differ only in a script preload match; a
  // difference in a script prefetch is reported.
  const dir = mkdtempSync(path.join(os.tmpdir(), "compare-builds-"));
  try {
    const build = (name: string, head: string) => {
      const next = path.join(dir, name, ".next");
      mkdirSync(path.join(next, "server/app"), { recursive: true });
      writeFileSync(path.join(next, "BUILD_ID"), name);
      writeFileSync(
        path.join(next, "prerender-manifest.json"),
        JSON.stringify({ routes: { "/": {} } })
      );
      writeFileSync(
        path.join(next, "app-path-routes-manifest.json"),
        JSON.stringify({ "/page": "/" })
      );
      writeFileSync(path.join(next, "server/app/index.html"), page(head));
      return path.join(dir, name);
    };
    const a = build("a", preload("/1.js") + prefetch("/p1.js"));
    const b = build("b", preload("/2.js", 1) + prefetch("/p1.js"));
    const c = build("c", preload("/1.js") + prefetch("/p2.js"));
    expect(compareBuilds(a, b)).toEqual([]);
    expect(compareBuilds(a, c)).toEqual(["index.html: markup differs"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** The home and work list's file on main before PRV-45, content-hashed. */
test("the home and work list load no next/image chunk", async ({}, testInfo) => {
  chromiumOnly(testInfo);
  const image = imageId();
  for (const page of LIST_PAGES) {
    expect(
      manifestOf(page).clientModules[IMAGE],
      `${page} does not load next/image's client component`
    ).toBeUndefined();
    // A page with no client component has no entry of its own (`/work`
    // since PRV-11), so it has no own chunk to define next/image.
    let own: string[] = [];
    try {
      own = pageChunks(page);
    } catch (error) {
      if (!/no page or root entry/.test(String(error))) throw error;
    }
    expect(
      definers(own, image),
      `${page}: own chunks defining next/image`
    ).toEqual([]);
  }
});

/** The PR's whole diff: each path with its status. */
const SCOPE = [
  "A\tapp/blog/[slug]/layout.tsx",
  `A\t${TICKET}`,
  `A\t${SPEC_FILE}`,
  "A\tscripts/compare-builds.ts",
];

test("the PR changes only the ticket's files", async ({}, testInfo) => {
  chromiumOnly(testInfo);
  const own = ownPr();
  test.skip("skip" in own, `${"skip" in own ? own.skip : ""}`);
  const { base, head } = (own as { range: PrRange }).range;
  const diff = git(["diff", "--name-status", "--no-renames", base, head])
    .split("\n")
    .filter(Boolean)
    .sort();
  expect(diff).toEqual([...SCOPE].sort());
  // The JS baseline is untouched: PRV-11 records the lowered figures.
  expect(
    gitOk(["diff", "--quiet", base, head, "--", BASELINE]),
    `${BASELINE} is unchanged`
  ).toBe(true);
});
