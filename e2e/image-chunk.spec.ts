import { readFileSync } from "node:fs";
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
 * The home and work-list pages. Their own chunk also holds next/image, as it
 * did before PRV-16; it is one copy shared by both and is not this ticket's.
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

/**
 * The chunks the page segment adds to the root layout's: its own chunks and
 * any layout's between the root and the page.
 */
function pageChunks(page: string): string[] {
  const manifest = manifestOf(page);
  const entry =
    manifest.entryJSFiles[`[project]/app${page === "/" ? "" : page}/page`];
  const root = manifest.entryJSFiles[ROOT_LAYOUT];
  if (!entry || !root) throw new Error(`${page}: no page or root entry`);
  const inRoot = root.map(chunkPath);
  return entry.map(chunkPath).filter((c) => !inRoot.includes(c));
}

const chunkModules = new Map<string, Set<string>>();

/**
 * The module ids a chunk defines. The chunk only pushes its module factories
 * onto `TURBOPACK`; none of them runs here.
 */
function modulesOf(chunk: string): Set<string> {
  const cached = chunkModules.get(chunk);
  if (cached) return cached;
  const pushed: unknown[][] = [];
  const sandbox = {
    TURBOPACK: { push: (entry: unknown[]) => pushed.push(entry) },
  };
  runInNewContext(readFileSync(path.join(NEXT, chunk), "utf8"), sandbox);
  const ids = new Set<string>();
  for (const entry of pushed)
    for (let i = 1; i < entry.length - 1; i++)
      if (
        (typeof entry[i] === "number" || typeof entry[i] === "string") &&
        typeof entry[i + 1] === "function"
      )
        ids.add(String(entry[i]));
  chunkModules.set(chunk, ids);
  return ids;
}

/** The id of next/image's client component, the same in every manifest. */
function imageId(): string {
  const pages = [...SLUG_PAGES, ...LIST_PAGES];
  const ids = pages.map((page) => manifestOf(page).clientModules[IMAGE]?.id);
  for (const [i, id] of ids.entries())
    expect(id, `${pages[i]} loads next/image's client component`).toBeDefined();
  expect(new Set(ids).size, "one module id for next/image").toBe(1);
  return String(ids[0]);
}

/** The files among `pages`' own chunks that define module `id`, sorted. */
const holders = (pages: readonly string[], id: string) =>
  [
    ...new Set(
      pages.flatMap((page) =>
        pageChunks(page).filter((chunk) => modulesOf(chunk).has(id))
      )
    ),
  ].sort();

test("the post and case-study pages share one chunk", async ({}, testInfo) => {
  chromiumOnly(testInfo);
  const image = imageId();
  const [blog, work] = SLUG_PAGES.map(pageChunks);

  // next/image's client component is in one file across both pages' own
  // chunks, and each page lists that file.
  const files = holders(SLUG_PAGES, image);
  expect(
    files,
    "files in the two pages' own chunks defining next/image"
  ).toHaveLength(1);
  expect(blog, "/blog/[slug] lists the shared file").toContain(files[0]);
  expect(work, "/work/[slug] lists the shared file").toContain(files[0]);

  // Every module both pages load comes from one chunk both pages list.
  const inBlog = (id: string) => blog.filter((c) => modulesOf(c).has(id));
  const inWork = (id: string) => work.filter((c) => modulesOf(c).has(id));
  const inBoth = [...new Set(blog.flatMap((c) => [...modulesOf(c)]))].filter(
    (id) => inWork(id).length > 0
  );
  expect(inBoth, "the pages share client modules").toContain(image);
  const split = inBoth.filter((id) => {
    const [b, w] = [inBlog(id), inWork(id)];
    return b.length !== 1 || w.length !== 1 || b[0] !== w[0];
  });
  expect(split, `modules in more than one chunk: ${blog} vs ${work}`).toEqual(
    []
  );
});

test("a post or the writing list loads the shared chunk once", async ({
  browser,
  baseURL,
}, testInfo) => {
  chromiumOnly(testInfo);
  const image = imageId();
  const slugFiles = holders(SLUG_PAGES, image);
  const listFiles = holders(LIST_PAGES, image);
  expect(listFiles, "the home and work list pages share one file").toHaveLength(
    1
  );
  for (const route of BLOG_ROUTES) {
    await test.step(route, async () => {
      const context = await browser.newContext({ baseURL });
      try {
        const page = await context.newPage();
        await stubVercelInsights(page);
        const finished: Request[] = [];
        page.on("requestfinished", (request) => {
          if (request.resourceType() === "script") finished.push(request);
        });
        const response = await page.goto(route, { waitUntil: "networkidle" });
        // Soft, so each route reports its own result.
        expect.soft(response?.status(), `${route}: status`).toBe(200);
        // Every local chunk that loaded successfully by the first network idle.
        const loaded = new Set<string>();
        for (const request of [...finished]) {
          const url = new URL(request.url());
          if (
            url.origin === new URL(baseURL!).origin &&
            url.pathname.startsWith("/_next/static/chunks/") &&
            (await request.response())?.ok()
          )
            loaded.add(chunkPath(url.pathname));
        }
        expect.soft(loaded.size, `${route}: scripts loaded`).toBeGreaterThan(0);
        // Every local chunk loaded by the first network idle that defines
        // next/image's client component.
        const defining = [...loaded]
          .filter((chunk) => modulesOf(chunk).has(image))
          .sort();
        const besideList = defining.filter((f) => !listFiles.includes(f));
        expect
          .soft(
            besideList,
            `${route}: loaded files defining next/image, beside the home and work list's`
          )
          .toEqual(slugFiles);
        expect
          .soft(
            besideList,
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
  await expect(counter).toHaveText("1 / 6");
  await gallery.getByRole("button", { name: "Next photo" }).click();
  await expect(counter).toHaveText("2 / 6");
  await gallery.getByRole("button", { name: "Photo 5 of 6" }).click();
  await expect(counter).toHaveText("5 / 6");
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

/** The PR's whole diff: each path with its status. */
const SCOPE = [
  "A\tapp/blog/[slug]/layout.tsx",
  `A\t${TICKET}`,
  `A\t${SPEC_FILE}`,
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
