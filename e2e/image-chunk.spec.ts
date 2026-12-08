import { readFileSync } from "node:fs";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { expect, type TestInfo } from "@playwright/test";
import { test } from "./support/test";
import { ROOT } from "./support/git";
import { stubVercelInsights } from "./support/page";

/**
 * PRV-45: the post page (/blog/[slug]) and the case-study page (/work/[slug])
 * share one client chunk for next/link and next/image. Turbopack emits a page's
 * small client set as one chunk, and two pages share it only when their sets
 * are equal; PRV-16 gave the post page a second copy by adding the Gallery to
 * it alone. The checks read the production build the suite serves.
 */

const NEXT = path.join(ROOT, ".next");
const IMAGE = "[project]/node_modules/next/dist/client/image-component.js";
const ROOT_LAYOUT = "[project]/app/layout";
const PAGES = ["/blog/[slug]", "/work/[slug]"] as const;

function chromiumOnly(testInfo: TestInfo) {
  test.skip(
    testInfo.project.name !== "chromium",
    "the build is checked once, in Chromium"
  );
}

interface ClientManifest {
  clientModules: Record<string, { id: number | string; chunks: string[] }>;
  entryJSFiles: Record<string, string[]>;
}

/** A page's client reference manifest, as the build wrote it. */
function manifestOf(page: string): ClientManifest {
  const file = path.join(
    NEXT,
    "server/app",
    page,
    "page_client-reference-manifest.js"
  );
  const sandbox: { __RSC_MANIFEST?: Record<string, ClientManifest> } = {};
  runInNewContext(readFileSync(file, "utf8"), sandbox);
  const manifest = sandbox.__RSC_MANIFEST?.[`${page}/page`];
  if (!manifest) throw new Error(`${file} holds no manifest for ${page}/page`);
  return manifest;
}

/** `/_next/static/chunks/x.js` or `static/chunks/x.js` as `static/chunks/x.js`. */
const chunkPath = (url: string) => url.replace(/^.*?(static\/chunks\/)/, "$1");

/**
 * The chunks the page segment adds to the root layout's: its own chunks and
 * any layout's between the root and the page.
 */
function pageChunks(page: string, manifest: ClientManifest): string[] {
  const entry = manifest.entryJSFiles[`[project]/app${page}/page`];
  const root = manifest.entryJSFiles[ROOT_LAYOUT];
  if (!entry || !root) throw new Error(`${page}: no page or root entry`);
  return entry.map(chunkPath).filter((c) => !root.map(chunkPath).includes(c));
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
  if (ids.size === 0) throw new Error(`${chunk} defines no modules`);
  chunkModules.set(chunk, ids);
  return ids;
}

/** The id of next/image's client component, the same in both manifests. */
function imageId(): string {
  const ids = PAGES.map((page) => manifestOf(page).clientModules[IMAGE]?.id);
  for (const [i, id] of ids.entries())
    expect(id, `${PAGES[i]} loads next/image's client component`).toBeDefined();
  expect(ids[0], "one module id for next/image").toBe(ids[1]);
  return String(ids[0]);
}

test("the post and case-study pages share one chunk", async ({}, testInfo) => {
  chromiumOnly(testInfo);
  const [blog, work] = PAGES.map((page) => pageChunks(page, manifestOf(page)));
  const holders = (chunks: string[], id: string) =>
    chunks.filter((chunk) => modulesOf(chunk).has(id));

  // next/image's client component is in one chunk of each page, the same one.
  const image = imageId();
  expect(holders(blog, image), "/blog/[slug] chunks with next/image").toEqual(
    holders(work, image)
  );
  expect(holders(blog, image)).toHaveLength(1);

  // Every module both pages load comes from one chunk both pages list.
  const inBoth = [...new Set(blog.flatMap((c) => [...modulesOf(c)]))].filter(
    (id) => work.some((c) => modulesOf(c).has(id))
  );
  expect(inBoth, "the pages share client modules").toContain(image);
  const split = inBoth.filter((id) => {
    const [b, w] = [holders(blog, id), holders(work, id)];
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
  // The two pages' own chunks that hold next/image's client component.
  const candidates = new Set(
    PAGES.flatMap((page) => pageChunks(page, manifestOf(page))).filter(
      (chunk) => modulesOf(chunk).has(image)
    )
  );
  for (const route of ["/blog", "/blog/tallyandtrace-performance"]) {
    const context = await browser.newContext({ baseURL });
    try {
      const page = await context.newPage();
      await stubVercelInsights(page);
      const loaded = new Set<string>();
      page.on("requestfinished", (request) => {
        if (request.resourceType() === "script")
          loaded.add(chunkPath(new URL(request.url()).pathname));
      });
      const response = await page.goto(route, { waitUntil: "networkidle" });
      expect(response?.status(), route).toBe(200);
      const copies = [...loaded].filter((chunk) => candidates.has(chunk));
      expect(
        copies,
        `${route}: next/image chunks of the two pages`
      ).toHaveLength(1);
    } finally {
      await context.close();
    }
  }
});
