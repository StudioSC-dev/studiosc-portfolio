import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, type Browser, type TestInfo } from "@playwright/test";
import matter from "gray-matter";
import { parse as parseYaml } from "yaml";
import { POST_SLUG, RESERVED_POST_SLUGS } from "../lib/posts-schema";
import {
  cleanEnv,
  existsAt,
  git,
  gitBuffer,
  prRange,
  ROOT,
  type Env,
  type PrRange,
} from "./support/git";
import { stubVercelInsights } from "./support/page";
import { test } from "./support/test";

/**
 * PRV-20: the work-audit suite for the owner's life posts. Each post ships in
 * its own content PR, which never carries this file; the work audit runs it
 * against that PR with the candidate named in the environment:
 *
 *   PRV20_SLUG    the candidate post's slug (content/blog/<slug>.mdx)
 *   PRV20_DATE    the owner-supplied backdated date, YYYY-MM-DD
 *   PRV20_ITEM    the checklist item the PR ticks, exactly as written after
 *                 `- [ ] ` in docs/tickets/PRV-20.md
 *   PR_BASE_SHA   the PR base: the checklist, urls.json and the served
 *                 comparisons are read here; changed paths are counted from
 *                 where the branch left it
 *   PR_HEAD_SHA   the candidate head; the checkout under test must be it
 *   PREFLIGHT_PRIVATE_LIST  the owner's private list, a file outside the
 *                 repo; pre-flight fails without it
 *
 *   PRV20_SLUG=coron-trip PRV20_DATE=2025-04-12 PRV20_ITEM="Coron Trip" \
 *   PR_BASE_SHA=<base> PR_HEAD_SHA=<head> PREFLIGHT_PRIVATE_LIST=<list> \
 *   E2E_PORT=4950 \
 *   npx playwright test e2e/prv-20.spec.ts --project chromium
 *
 * Without the PRV20_* variables (every normal CI run) each scenario skips.
 * Setting some but not all of them fails, so a half-named run never passes.
 */

const TICKET = "docs/tickets/PRV-20.md";
const URLS_FILE = "e2e/fixtures/urls.json";
const CANDIDATE_VARS = ["PRV20_SLUG", "PRV20_DATE", "PRV20_ITEM"] as const;
const RANGE_VARS = ["PR_BASE_SHA", "PR_HEAD_SHA"] as const;
const NO_CANDIDATE =
  "no PRV-20 candidate: the work audit sets PRV20_SLUG, PRV20_DATE and PRV20_ITEM, with PR_BASE_SHA and PR_HEAD_SHA";
const DESKTOP = { width: 1440, height: 900 };
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

// ---------------------------------------------------------------------------
// The candidate.

interface Candidate {
  slug: string;
  date: string;
  item: string;
  range: PrRange;
  /** Where the branch left its base: the PR's changed paths are counted from here. */
  fork: string;
}

function isIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

/** The post named by the environment, or why there is none to judge. */
function candidate(env: Env = process.env): Candidate | { skip: string } {
  if (!CANDIDATE_VARS.some((name) => env[name]?.trim()))
    return { skip: NO_CANDIDATE };
  const missing = [...CANDIDATE_VARS, ...RANGE_VARS].filter(
    (name) => !env[name]?.trim()
  );
  if (missing.length)
    throw new Error(`a PRV-20 work audit must also set ${missing.join(", ")}`);
  const slug = env.PRV20_SLUG!.trim();
  const date = env.PRV20_DATE!.trim();
  const item = env.PRV20_ITEM!.trim();
  if (!POST_SLUG.test(slug) || RESERVED_POST_SLUGS.includes(slug))
    throw new Error(
      "PRV20_SLUG must be a post slug: lowercase words and dashes"
    );
  if (!isIsoDate(date))
    throw new Error("PRV20_DATE must be a real date written YYYY-MM-DD");
  const range = prRange(env);
  if (!range) throw new Error("a PRV-20 work audit needs a PR range");
  const fork = git(["merge-base", range.base, range.head]).trim();
  return { slug, date, item, range, fork };
}

/** Desktop Chromium only, and only with a candidate named. */
function judged(testInfo: TestInfo, seconds: number): Candidate {
  test.skip(
    testInfo.project.name !== "chromium",
    "PRV-20's posts are judged once, in desktop Chromium"
  );
  const c = candidate();
  test.skip("skip" in c, "skip" in c ? c.skip : "");
  test.setTimeout(seconds * 1000);
  return c as Candidate;
}

/** The date as the site prints it in long form: "12 April 2025". */
function longDate(iso: string): string {
  const [year, month, day] = iso.split("-").map(Number);
  return `${day} ${MONTHS[month - 1]} ${year}`;
}

/**
 * The Playwright server builds this checkout, so it must be the candidate
 * head with no uncommitted change to what the site is built from.
 */
function expectServedIsHead(head: string) {
  expect(
    git(["rev-parse", "HEAD^{tree}"]).trim(),
    "the checkout under test is PR_HEAD_SHA"
  ).toBe(git(["rev-parse", `${head}^{tree}`]).trim());
  const dirty = git([
    "status",
    "--porcelain",
    "--untracked-files=all",
    "--",
    ".",
    ":(exclude)test-results",
    ":(exclude)playwright-report",
  ]).trim();
  expect(dirty, "the checkout under test has no uncommitted changes").toBe("");
}

// ---------------------------------------------------------------------------
// Posts as committed.

interface PostAt {
  slug: string;
  date: string;
  category: string;
}

/**
 * A post's frontmatter as the site and pre-flight read it: YAML's core
 * schema, so a bare `date: 2025-04-12` stays the string it was written as.
 */
function frontmatterOf(text: string): {
  data: Record<string, unknown>;
  content: string;
} {
  const file = matter(text, {});
  const data = (parseYaml(file.matter, { schema: "core" }) ?? {}) as Record<
    string,
    unknown
  >;
  return { data, content: file.content };
}

function postsAt(commit: string): PostAt[] {
  return git(["ls-tree", "--name-only", `${commit}:content/blog`])
    .split("\n")
    .filter((f) => f.endsWith(".mdx"))
    .map((f) => {
      const { data } = frontmatterOf(
        git(["show", `${commit}:content/blog/${f}`])
      );
      return {
        slug: f.replace(/\.mdx$/, ""),
        date: String(data.date),
        category: String(data.category),
      };
    })
    .sort(
      (a, b) => b.date.localeCompare(a.date) || b.slug.localeCompare(a.slug)
    );
}

// ---------------------------------------------------------------------------
// Scope: the PR's files and the checklist tick.

const changesOf = (base: string, head: string) =>
  git(["diff", "--name-status", "--no-renames", base, head])
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [status, file] = line.split("\t");
      return { status, file };
    });

/** Changed paths outside the post's MDX, its photo folder and the ticket. */
function outsideScope(
  slug: string,
  changes: { status: string; file: string }[]
): string[] {
  return changes
    .map((c) => c.file)
    .filter(
      (f) =>
        f !== `content/blog/${slug}.mdx` &&
        !f.startsWith(`public/blog/${slug}/`) &&
        f !== TICKET
    );
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The ticket at the head must be the ticket at the base with exactly the
 * supplied item flipped from `- [ ]` to `- [x]`, every other byte the same.
 */
function tickProblems(before: string, after: string, item: string): string[] {
  const line = new RegExp(`^([ \\t]*- )\\[ \\]( ${escapeRe(item)})$`, "gm");
  const hits = [...before.matchAll(line)];
  if (hits.length !== 1)
    return [
      `the base has ${hits.length} unchecked "- [ ] ${item}" lines, not exactly one`,
    ];
  const [whole, lead, rest] = hits[0];
  const at = hits[0].index;
  const expected =
    before.slice(0, at) + `${lead}[x]${rest}` + before.slice(at + whole.length);
  return Buffer.from(after, "utf8").equals(Buffer.from(expected, "utf8"))
    ? []
    : [
        `${TICKET} must differ from the base only by ticking "${item}" from [ ] to [x]`,
      ];
}

// ---------------------------------------------------------------------------
// Serving the base.

const BUILD_ENV = {
  NEXT_TELEMETRY_DISABLED: "1",
  RESEND_API_KEY: process.env.RESEND_API_KEY ?? "dummy-key-for-build",
};

const servers: ChildProcess[] = [];
const temps: string[] = [];
let base: Promise<{ url: string }> | null = null;

test.afterAll(() => {
  for (const server of servers)
    if (server.pid)
      try {
        process.kill(-server.pid);
      } catch {
        // already gone
      }
  servers.length = 0;
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
  temps.length = 0;
  base = null;
});

function temp(label: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), `prv20-${label}-`));
  temps.push(dir);
  return dir;
}

/** `commit`'s tree with node_modules linked in. */
function exportCommit(commit: string, label: string): string {
  const dir = temp(label);
  const archive = spawnSync(
    "sh",
    ["-c", 'git archive "$SHA" | tar -x -C "$DIR"'],
    { cwd: ROOT, env: cleanEnv({ SHA: commit, DIR: dir }) }
  );
  if (archive.status !== 0) throw new Error(`cannot export ${commit}`);
  const src = path.join(ROOT, "node_modules");
  const dest = path.join(dir, "node_modules");
  if (spawnSync("cp", ["-al", src, dest]).status !== 0) {
    rmSync(dest, { recursive: true, force: true });
    cpSync(src, dest, { recursive: true });
  }
  return dir;
}

async function freePort(): Promise<number> {
  const first = 4900 + Math.floor(Math.random() * 100);
  for (let i = 0; i < 100; i++) {
    const port = 4900 + ((first - 4900 + i) % 100);
    const free = await new Promise<boolean>((resolve) => {
      const probe = createServer();
      probe.once("error", () => resolve(false));
      probe.listen(port, () => probe.close(() => resolve(true)));
    });
    if (free) return port;
  }
  throw new Error("no free port in 4900-4999");
}

/** Exports `commit`, builds it and serves it on a free port. */
async function serveCommit(commit: string): Promise<{ url: string }> {
  const dir = exportCommit(commit, "base");
  const built = spawnSync("npm", ["run", "build"], {
    cwd: dir,
    encoding: "utf8",
    env: cleanEnv(BUILD_ENV),
    timeout: 540_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (built.status !== 0)
    throw new Error(
      `the base build failed:\n${`${built.stdout}\n${built.stderr}`.slice(-3000)}`
    );
  const port = await freePort();
  const server = spawn(
    path.join(dir, "node_modules/.bin/next"),
    ["start", "-p", String(port)],
    { cwd: dir, env: cleanEnv(BUILD_ENV), stdio: "ignore", detached: true }
  );
  servers.push(server);
  const url = `http://localhost:${port}`;
  const until = Date.now() + 60_000;
  for (;;) {
    try {
      if ((await fetch(url)).status < 500) break;
    } catch {
      // not up yet
    }
    if (Date.now() > until) throw new Error("the base server did not start");
    await new Promise((r) => setTimeout(r, 500));
  }
  return { url };
}

/** The PR base, built and served once per worker. */
function servedBase(commit: string): Promise<{ url: string }> {
  base ??= serveCommit(commit);
  return base;
}

// ---------------------------------------------------------------------------
// Reading pages.

interface Entry {
  href: string;
  text: string;
  cover: string | null;
  /** The listing page the entry is on. */
  page: string;
}

/** An entry without its page, for comparing lists across builds. */
const shown = ({ href, text, cover }: Entry) => ({ href, text, cover });

/** A writing list's entries in order, across every page if it is paginated. */
async function listEntries(
  browser: Browser,
  origin: string,
  route: string
): Promise<Entry[]> {
  const context = await browser.newContext({
    baseURL: origin,
    viewport: DESKTOP,
  });
  try {
    const page = await context.newPage();
    await stubVercelInsights(page);
    const entries: Entry[] = [];
    const seen = new Set<string>();
    let next: string | null = route;
    while (next) {
      if (seen.has(next) || seen.size >= 50)
        throw new Error(`${route}: its pages loop or run past 50`);
      seen.add(next);
      const response = await page.goto(next, { waitUntil: "load" });
      expect(response?.status(), `${origin}${next}`).toBe(200);
      const found = await page.evaluate(() => {
        const anchors = [
          ...document.querySelectorAll<HTMLAnchorElement>(
            "main ol a[href^='/blog/'], main ul article h2 a"
          ),
        ];
        const more = document.querySelector(
          "a[rel~='next'], link[rel~='next']"
        );
        return {
          entries: anchors.map((a) => {
            const item = (a.closest("li") ?? a) as HTMLElement;
            return {
              href: a.getAttribute("href") ?? "",
              text: (item.innerText ?? "").replace(/\s+/g, " ").trim(),
              cover: item.querySelector("img")?.getAttribute("src") ?? null,
            };
          }),
          next: more?.getAttribute("href") ?? null,
        };
      });
      const at = next;
      entries.push(...found.entries.map((e) => ({ ...e, page: at })));
      if (found.next) {
        const url: URL = new URL(found.next, `${origin}${next}`);
        next = `${url.pathname}${url.search}`;
      } else next = null;
    }
    return entries;
  } finally {
    await context.close();
  }
}

/** The header's and footer's links, in order. */
async function chromeLinks(browser: Browser, origin: string, route: string) {
  const context = await browser.newContext({
    viewport: DESKTOP,
    baseURL: origin,
  });
  try {
    const page = await context.newPage();
    await stubVercelInsights(page);
    await page.goto(route, { waitUntil: "load" });
    await page.locator("header a[href]").first().waitFor({ state: "visible" });
    await page.locator("footer a[href]").first().waitFor({ state: "attached" });
    return await page.evaluate(() => {
      const list = (root: string) =>
        [
          ...document.querySelectorAll<HTMLAnchorElement>(`${root} a[href]`),
        ].map((a) => [
          (a.textContent ?? "").replace(/\s+/g, " ").trim(),
          a.getAttribute("href") ?? "",
        ]);
      return {
        header: list('[data-board-section="chrome/header"]'),
        footer: list('[data-board-section="chrome/footer"]'),
      };
    });
  } finally {
    await context.close();
  }
}

const locationOf = (r: Response) =>
  (r.headers.get("location") ?? "").replace(/^https?:\/\/localhost:\d+/, "");

// ---------------------------------------------------------------------------
// The three checks share the served base, so they run in order in one worker.

test.describe.configure({ mode: "default" });

// AC1: pre-flight passes for the candidate, at its head.
test("candidate post passes pre-flight", async ({}, testInfo) => {
  const c = judged(testInfo, 900);
  // The owner's private list is part of pre-flight; a work audit without it
  // fails rather than passing on the other checks alone.
  if (!process.env.PREFLIGHT_PRIVATE_LIST?.trim())
    throw new Error(
      "a PRV-20 work audit must set PREFLIGHT_PRIVATE_LIST to the owner's private list: pre-flight is not judged without it"
    );
  // A copy of the head, so the pre-flight build never touches the build the
  // Playwright server is serving. A repository of its own, for the private
  // list's outside-the-repo check.
  const dir = exportCommit(c.range.head, "preflight");
  const init = spawnSync("git", ["init", "-q"], { cwd: dir, env: cleanEnv() });
  expect(init.status, "git init in the copy").toBe(0);
  // --dry-run always: the work audit never hands off.
  const args = ["run", "preflight", "--", c.slug, "--dry-run"];
  const run = spawnSync("npm", args, {
    cwd: dir,
    encoding: "utf8",
    env: cleanEnv({ ...BUILD_ENV, PREFLIGHT_BUILD_CMD: undefined }),
    timeout: 840_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  const output = `${run.stdout}\n${run.stderr}`;
  await testInfo.attach("pre-flight output", {
    body: output,
    contentType: "text/plain",
  });
  expect(run.status, output.slice(-3000)).toBe(0);
  expect(output).toContain("preflight: every check passed, build included");
  expect(output).toContain("preflight: --dry-run: stopped before");
});

// AC2: listed once under life, never under work, and its page is the life
// template with the supplied date and its gallery.
test("candidate post appears in the life list and opens with its gallery", async ({
  browser,
  baseURL,
  page,
}, testInfo) => {
  const c = judged(testInfo, 1200);
  const { head } = c.range;
  expectServedIsHead(head);
  const href = `/blog/${c.slug}`;
  const label = longDate(c.date);

  // The post as committed: a life post on the supplied date, with a cover
  // from its own photos and at least one gallery.
  const source = `content/blog/${c.slug}.mdx`;
  expect(existsAt(head, source), `${source} at the head`).toBe(true);
  // Control: a bare date is read as the text it is, as the site reads it.
  expect(frontmatterOf("---\ndate: 2025-04-12\n---\n").data.date).toBe(
    "2025-04-12"
  );
  const { data, content } = frontmatterOf(git(["show", `${head}:${source}`]));
  expect(data.category, "category").toBe("life");
  expect(data.date, "the frontmatter date is the supplied one").toBe(c.date);
  const cover = data.cover as { src?: string } | undefined;
  expect(cover?.src ?? "", "the cover is one of its own photos").toMatch(
    new RegExp(`^/blog/${escapeRe(c.slug)}/[^/]+$`)
  );
  const galleries = content.match(/<Gallery[\s>]/g)?.length ?? 0;
  expect(galleries, "the post uses <Gallery>").toBeGreaterThan(0);

  // Head: exactly once under life, with its cover and date, newest first.
  const life = await listEntries(browser, String(baseURL), "/blog/life");
  const mine = life.filter((e) => e.href === href);
  expect(mine, "listed exactly once on /blog/life").toHaveLength(1);
  expect(mine[0].cover, "its own cover").toBe(cover!.src);
  expect(mine[0].text.startsWith(`${label} `), mine[0].text).toBe(true);
  expect(
    life.map((e) => e.href),
    "/blog/life is newest first"
  ).toEqual(
    postsAt(head)
      .filter((p) => p.category === "life")
      .map((p) => `/blog/${p.slug}`)
  );
  const work = await listEntries(browser, String(baseURL), "/blog/work");
  expect(
    work.filter((e) => e.href === href),
    "absent from /blog/work"
  ).toEqual([]);

  // Against the PR base: life gains only the candidate, work is unchanged.
  const was = await servedBase(c.range.base);
  expect(
    life.filter((e) => e.href !== href).map(shown),
    "/blog/life keeps the base's entries"
  ).toEqual((await listEntries(browser, was.url, "/blog/life")).map(shown));
  expect(work.map(shown), "/blog/work keeps the base's entries").toEqual(
    (await listEntries(browser, was.url, "/blog/work")).map(shown)
  );

  // Its link opens the life template, with the date and the gallery.
  await page.setViewportSize(DESKTOP);
  await stubVercelInsights(page);
  // The listing page that holds it, should the list ever be paginated.
  await page.goto(mine[0].page, { waitUntil: "load" });
  const coverImg = page.locator(`main ul article img[src="${cover!.src}"]`);
  await expect(coverImg).toHaveCount(1);
  await expect
    .poll(() => coverImg.evaluate((i) => (i as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
  await page.locator(`main ul article h2 a[href="${href}"]`).click();
  await page.waitForURL(`**${href}`);
  const header = page.locator('[data-board-section="post-life/header"]');
  await expect(header).toBeVisible();
  await expect(header.getByRole("heading", { level: 1 })).toHaveText(
    String(data.title)
  );
  await expect(header.locator("p").first()).toContainText(label);
  await expect(page.locator('[data-board-section^="post-work/"]')).toHaveCount(
    0
  );
  const article = page.locator('[data-board-section="post-life/article"]');
  await expect(article.locator("[data-gallery]")).toHaveCount(galleries);
  for (let at = 0; at < galleries; at++) {
    const shown = article
      .locator("[data-gallery]")
      .nth(at)
      .locator('img[data-gallery-photo]:not([alt=""])');
    await expect(shown, `gallery ${at + 1}`).toHaveCount(1);
    await shown.scrollIntoViewIfNeeded();
    await expect(shown, `gallery ${at + 1}`).toBeVisible();
    await expect
      .poll(() =>
        shown.evaluate((i) => {
          const img = i as HTMLImageElement;
          return img.complete && img.naturalWidth > 0 ? img.currentSrc : "";
        })
      )
      .toContain(`/blog/${c.slug}/`);
  }
});

// AC3: the PR touches only the post, its photos and its tick, and the site
// answers as the base did.
test("changes stay within PRV-20 scope", async ({
  browser,
  baseURL,
}, testInfo) => {
  const c = judged(testInfo, 1500);
  const { base: tip, head } = c.range;
  const source = `content/blog/${c.slug}.mdx`;
  const photos = `public/blog/${c.slug}`;

  // Control: the boundary and the tick rule catch what they should.
  expect(
    outsideScope("lantern-walk", [
      { status: "A", file: "content/blog/lantern-walk.mdx" },
      { status: "A", file: "public/blog/lantern-walk/photos.json" },
      { status: "M", file: TICKET },
      { status: "A", file: "content/blog/lantern-walk-2.mdx" },
      { status: "A", file: "public/blog/lantern-walk-2/a-800.webp" },
      { status: "M", file: "docs/tickets/PRV-17.md" },
      { status: "M", file: URLS_FILE },
    ])
  ).toEqual([
    "content/blog/lantern-walk-2.mdx",
    "public/blog/lantern-walk-2/a-800.webp",
    "docs/tickets/PRV-17.md",
    URLS_FILE,
  ]);
  const sample = "intro\n  - [ ] One\n  - [ ] Two\n  - [x] Zero\nend\n";
  expect(
    tickProblems(sample, sample.replace("[ ] Two", "[x] Two"), "Two")
  ).toEqual([]);
  for (const wrong of [
    sample,
    sample.replace("[ ] One", "[x] One"),
    sample.replace("[ ] One", "[x] One").replace("[ ] Two", "[x] Two"),
    sample.replace("[ ] Two", "[X] Two"),
    sample.replace("[ ] Two", "[x] Two").replace("intro", "intro!"),
    sample.replace("[ ] Two", "[x] Two").replace("[x] Zero", "[ ] Zero"),
  ])
    expect(tickProblems(sample, wrong, "Two")).not.toEqual([]);
  expect(tickProblems(sample, sample, "Zero")).not.toEqual([]);
  expect(tickProblems(sample, sample, "Tw")).not.toEqual([]);

  // The slug is new: absent from the PR base and from where the branch left it.
  for (const commit of new Set([tip, c.fork])) {
    expect(existsAt(commit, source), `${source} at ${commit}`).toBe(false);
    expect(
      git(["ls-tree", "--name-only", commit, "--", `${photos}/`]).trim(),
      `${photos}/ at ${commit}`
    ).toBe("");
  }

  // Only the post, its photos and the ticket changed; the post is added.
  const changes = changesOf(c.fork, head);
  expect(outsideScope(c.slug, changes), "paths outside PRV-20's scope").toEqual(
    []
  );
  expect(
    changes.find((x) => x.file === source)?.status,
    `the PR adds ${source}`
  ).toBe("A");

  // The ticket changes by exactly the supplied item's tick, from the PR base,
  // and keeps its mode.
  const modeOf = (commit: string) =>
    git(["ls-tree", commit, "--", TICKET]).split(" ")[0];
  expect(modeOf(tip), `${TICKET} mode at the base`).toBe("100644");
  expect(modeOf(head), `${TICKET} mode at the head`).toBe(modeOf(tip));
  expect(
    tickProblems(
      git(["show", `${tip}:${TICKET}`]),
      gitBuffer(["show", `${head}:${TICKET}`]).toString("utf8"),
      c.item
    )
  ).toEqual([]);

  // Every URL at the base answers as it did, with the same shared navigation.
  expectServedIsHead(head);
  const urls = (
    JSON.parse(git(["show", `${tip}:${URLS_FILE}`])) as { urls: string[] }
  ).urls;
  expect(urls).toContain("/blog/life");
  const was = await servedBase(tip);
  for (const route of urls) {
    const [before, now] = await Promise.all([
      fetch(`${was.url}${route}`, { redirect: "manual" }),
      fetch(`${baseURL}${route}`, { redirect: "manual" }),
    ]);
    expect(now.status, route).toBe(before.status);
    expect(locationOf(now), route).toBe(locationOf(before));
    if (before.status === 308) {
      const [a, b] = await Promise.all([
        fetch(`${was.url}${locationOf(before)}`),
        fetch(`${baseURL}${locationOf(now)}`),
      ]);
      expect(a.status, `${route} leads to a page at the base`).toBe(200);
      expect(b.status, `${route} still leads to a page`).toBe(200);
    }
    const html = (before.headers.get("content-type") ?? "").includes(
      "text/html"
    );
    if (html || before.status === 308) {
      const a = await chromeLinks(browser, was.url, route);
      const b = await chromeLinks(browser, String(baseURL), route);
      expect(b, `${route}: shared navigation`).toEqual(a);
    }
  }
});
