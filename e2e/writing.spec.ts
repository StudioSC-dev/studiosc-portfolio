import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, type Page, type TestInfo } from "@playwright/test";
import { test } from "./support/test";
import matter from "gray-matter";
import sharp from "sharp";
import { describe as describeFailure } from "../scripts/boards/compare";
import {
  isAccepted,
  parseDeviations,
  type Sections,
} from "../scripts/boards/model";
import { rowStates } from "../scripts/boards/plan";
import urlsFixture from "./fixtures/urls.json";
import { detectCards } from "./support/cards";
import { TSX } from "./support/config";
import { checkSiteWithDrawnLife } from "./support/drawn-life";
import {
  changedByPr,
  cleanEnv,
  git,
  prRange,
  ROOT,
  type PrRange,
} from "./support/git";
import { stubVercelInsights } from "./support/page";
import {
  BUDGET_ROUTES,
  baselineProblems,
  firstLoadJs,
  recordCeiling,
} from "./support/perf";

/**
 * PRV-14: Writing in two views ("How we build" and "Off the clock"), the post
 * template, and the schema that fails the build on bad frontmatter. Boards:
 * pages-blog-work-*, pages-blog-life-* and pages-post-work-*.
 */

const SIZES = {
  1440: { width: 1440, height: 900 },
  390: { width: 390, height: 844 },
} as const;
type Width = keyof typeof SIZES;

const SPEC_FILE = "e2e/writing.spec.ts";
const BASELINE = "e2e/fixtures/perf-baseline.json";
const SECTIONS = "docs/boards/sections.json";
const MERGED = "docs/boards/merged.json";
const URLS_FILE = "e2e/fixtures/urls.json";
const NO_PR = "a CI build without PR_HEAD_SHA (a push) has no PR to judge";

const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const showJson = <T>(sha: string, file: string): T =>
  JSON.parse(git(["show", `${sha}:${file}`])) as T;

function chromiumOnly(testInfo: TestInfo) {
  test.skip(
    testInfo.project.name !== "chromium",
    "Writing is checked once, in Chromium, at the two board widths"
  );
}

async function open(page: Page, route: string, width: Width = 1440) {
  await page.setViewportSize(SIZES[width]);
  await stubVercelInsights(page);
  const response = await page.goto(route);
  await page.waitForLoadState("load");
  return response;
}

/** The PR this suite was written for: absent when the base already holds the spec. */
function ownPr(): { range: PrRange } | { skip: string } {
  const range = prRange();
  if (!range) return { skip: NO_PR };
  const has = spawnSync(
    "git",
    ["cat-file", "-e", `${range.base}:${SPEC_FILE}`],
    { cwd: ROOT }
  );
  if (has.status === 0)
    return { skip: `${range.base} already holds ${SPEC_FILE}` };
  return { range };
}

// ---------------------------------------------------------------------------
// The content, read straight from the files (not through the loader).

interface Post {
  slug: string;
  title: string;
  description: string;
  date: string;
  category: string;
  projectSlug?: string;
  cover?: { src: string; width: number; height: number; alt: string };
  body: string;
}

function posts(dir = path.join(ROOT, "content/blog")): Post[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".mdx"))
    .map((f) => {
      const { data, content } = matter(readFileSync(path.join(dir, f), "utf8"));
      return {
        ...(data as Omit<Post, "slug" | "body">),
        slug: f.replace(/\.mdx$/, ""),
        date: String(data.date),
        body: content,
      };
    })
    .sort(
      (a, b) => b.date.localeCompare(a.date) || b.slug.localeCompare(a.slug)
    );
}

const WORK = () => posts().filter((p) => p.category === "work");
const LIFE = () => posts().filter((p) => p.category === "life");

/** The H2s of a post body, outside fenced code. */
function h2Of(body: string): string[] {
  const out: string[] = [];
  let fenced = false;
  for (const line of body.split("\n")) {
    if (/^```/.test(line)) fenced = !fenced;
    else if (!fenced && /^## /.test(line)) out.push(line.slice(3).trim());
  }
  return out;
}

const SOLVENCY = "tallyandtrace-per-account-solvency";

// ---------------------------------------------------------------------------
// Copies of the repo, for the build-time checks.

function linkOrCopyTree(src: string, dest: string): void {
  const linked = spawnSync("cp", ["-al", src, dest], { encoding: "utf8" });
  if (linked.status === 0) return;
  rmSync(dest, { recursive: true, force: true });
  const copied = spawnSync("cp", ["-a", src, dest], { encoding: "utf8" });
  if (copied.status !== 0) throw new Error(`cannot copy ${src}`);
}

/** Exports `sha` to a fresh temp dir with the repo's node_modules linked in. */
function exportCommit(sha: string, label: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), `prv14-${label}-`));
  const archive = spawnSync(
    "sh",
    ["-c", 'git archive "$SHA" | tar -x -C "$DIR"'],
    { cwd: ROOT, env: { ...process.env, SHA: sha, DIR: dir } }
  );
  if (archive.status !== 0) throw new Error(`cannot export ${sha}`);
  linkOrCopyTree(
    path.join(ROOT, "node_modules"),
    path.join(dir, "node_modules")
  );
  return dir;
}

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

async function freePort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });
}

/** Exports `sha`, builds it and serves it on a free port. */
async function serveCommit(
  sha: string
): Promise<{ url: string; stop: () => void }> {
  const dir = exportCommit(sha, "base");
  const built = build(dir);
  if (built.status !== 0)
    throw new Error(`base build failed:\n${built.output.slice(-3000)}`);
  const port = await freePort();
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

// ---------------------------------------------------------------------------
// AC 1: the schema.

const GOOD = {
  title: "A fixture post",
  description: "A fixture description",
  date: "2026-01-02",
  author: "Seth",
  category: "work",
};

function frontmatter(fields: Record<string, unknown>, omit: string[] = []) {
  const lines: string[] = [];
  for (const [key, value] of Object.entries({ ...GOOD, ...fields })) {
    if (omit.includes(key) || value === undefined) continue;
    if (typeof value === "object" && value !== null) {
      lines.push(`${key}:`);
      for (const [k, v] of Object.entries(value))
        lines.push(`  ${k}: ${JSON.stringify(v)}`);
    } else lines.push(`${key}: ${JSON.stringify(value)}`);
  }
  return `---\n${lines.join("\n")}\n---\n\n# Heading\n\nBody.\n`;
}

const COVER = {
  src: "/blog/life-fixture/cover-1200.webp",
  width: 1200,
  height: 800,
  alt: "A fixture cover",
};

interface BadPost {
  name: string;
  file: string;
  text: string;
}

function badPosts(): BadPost[] {
  const bad = (
    name: string,
    fields: Record<string, unknown>,
    omit: string[] = []
  ) => ({
    name,
    file: `${name.replace(/\W+/g, "-")}.mdx`,
    text: frontmatter(fields, omit),
  });
  const unquoted = (name: string, date: string) => ({
    name,
    file: `${name.replace(/\W+/g, "-")}.mdx`,
    text: frontmatter({}).replace('date: "2026-01-02"', `date: ${date}`),
  });
  return [
    bad("missing category", {}, ["category"]),
    bad("retired technical", { category: "technical" }),
    bad("retired non-technical", { category: "non-technical" }),
    bad("date not ISO", { date: "19 July 2026" }),
    bad("date not a calendar day", { date: "2026-02-30" }),
    bad("date month 13", { date: "2026-13-01" }),
    bad("quoted timestamp", { date: "2026-01-02T23:30:00-08:00" }),
    // Unquoted, YAML itself would roll these onto another day: the loader
    // must judge the date as written.
    unquoted("unquoted impossible day", "2026-02-30"),
    unquoted("unquoted timestamp", "2026-01-02T23:30:00-08:00"),
    unquoted("unquoted space timestamp", "2026-01-02 23:30:00 +08:00"),
    // No space before `#`: YAML reads it as part of the value, not a comment.
    unquoted("unquoted date glued to hash", "2026-01-02#suffix"),
    bad("unknown project", { projectSlug: "no-such-project" }),
    bad("life without cover", { category: "life" }),
    bad("life cover missing alt", {
      category: "life",
      cover: { ...COVER, alt: undefined },
    }),
    bad("life cover src not a variant", {
      category: "life",
      cover: { ...COVER, src: "https://example.com/x.jpg" },
    }),
    bad("life cover width not a number", {
      category: "life",
      cover: { ...COVER, width: "wide" },
    }),
    bad("life cover under another slug", {
      category: "life",
      cover: { ...COVER, src: "/blog/other-post/cover-1200.webp" },
    }),
    bad("title omitted", {}, ["title"]),
    bad("description omitted", {}, ["description"]),
    bad("author omitted", {}, ["author"]),
    {
      name: "reserved slug work",
      file: "work.mdx",
      text: frontmatter({}),
    },
    {
      name: "reserved slug life",
      file: "life.mdx",
      text: frontmatter({
        category: "life",
        cover: { ...COVER, src: "/blog/life/cover-1200.webp" },
      }),
    },
  ];
}

// ---------------------------------------------------------------------------
// Scope guards, as functions so a planted defect can be shown to fail them.

/** Every style rule's selector in `css`, including those inside at-rules. */
function styleSelectors(css: string): string[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  const atDepths: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "{") {
      const prelude = text.slice(start, i).trim();
      if (prelude.startsWith("@")) atDepths.push(depth);
      else out.push(prelude.replace(/\s+/g, " "));
      depth++;
      start = i + 1;
    } else if (ch === "}") {
      depth--;
      if (atDepths[atDepths.length - 1] === depth) atDepths.pop();
      start = i + 1;
    } else if (ch === ";") start = i + 1;
  }
  return out;
}

/** The at-rule preludes in `css` (for example `@media (min-width: 48rem)`). */
const atRulesOf = (css: string): string[] =>
  [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/(@[^{;]+)\{/g)].map((m) =>
    m[1].trim().replace(/\s+/g, " ")
  );

/** A selector list's members, split at commas outside parentheses. */
function topLevelParts(selector: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < selector.length; i++) {
    if (selector[i] === "(") depth++;
    else if (selector[i] === ")") depth--;
    else if (selector[i] === "," && depth === 0) {
      parts.push(selector.slice(from, i).trim());
      from = i + 1;
    }
  }
  parts.push(selector.slice(from).trim());
  return parts;
}

/** True when the selector's subject can fall outside `.prose.prose-post`. */
function escapesProseScope(part: string): boolean {
  const scope = /^\.prose\.prose-post(?![\w-])/.exec(part);
  if (!scope) return true;
  // The rest of the scope's own compound (pseudo-classes, attributes), then
  // the first combinator: a sibling combinator here reaches outside the scope.
  let depth = 0;
  let i = scope[0].length;
  for (; i < part.length; i++) {
    const ch = part[i];
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    else if (depth === 0 && /[\s>+~]/.test(ch)) break;
  }
  const next = part.slice(i).trimStart()[0];
  return next === "+" || next === "~";
}

/**
 * What a head stylesheet adds to the base beyond prose-scoped rules: it must
 * keep the base byte for byte as a prefix, and every selector it adds (in
 * any block) must have its subject inside `.prose.prose-post`: the scope leads
 * the selector and no sibling combinator is applied to it.
 */
function proseScopeViolations(base: string, head: string): string[] {
  const out: string[] = [];
  if (!head.startsWith(base)) out.push("the base stylesheet is not a prefix");
  const seen = new Map<string, number>();
  for (const sel of styleSelectors(base))
    seen.set(sel, (seen.get(sel) ?? 0) + 1);
  for (const sel of styleSelectors(head)) {
    const left = seen.get(sel) ?? 0;
    if (left > 0) seen.set(sel, left - 1);
    else if (topLevelParts(sel).some(escapesProseScope))
      out.push(`added selector outside .prose.prose-post: ${sel}`);
  }
  const knownAt = new Set(atRulesOf(base));
  for (const rule of atRulesOf(head))
    if (!knownAt.has(rule) && !rule.startsWith("@media"))
      out.push(`added at-rule: ${rule}`);
  return out;
}

/** The exact edits AC 7 allows in the legacy specs, applied to the base text. */
const LEGACY_EDITS: Record<string, [string, string][]> = {
  "e2e/blog-columnar-pad.spec.ts": [
    [
      'expect(data.category).toBe("technical");',
      'expect(data.category).toBe("work");',
    ],
    ['await page.goto("/blog");', 'await page.goto("/blog/work");'],
  ],
  "e2e/blog-rework.spec.ts": [],
};
const legacyExpected = (file: string, baseText: string) =>
  LEGACY_EDITS[file].reduce(
    (text, [from, to]) => text.split(from).join(to),
    baseText
  );

test.describe("writing", () => {
  test("post schema", async ({}, testInfo) => {
    chromiumOnly(testInfo);
    test.setTimeout(900_000);
    const root = mkdtempSync(path.join(tmpdir(), "prv14-schema-"));
    try {
      // Every real post passes, in the real tree.
      const all = posts();
      expect(all).toHaveLength(
        readdirSync(path.join(ROOT, "content/blog")).filter((f) =>
          f.endsWith(".mdx")
        ).length
      );
      for (const post of all)
        expect(["work", "life"], post.slug).toContain(post.category);
      expect(WORK().length + LIFE().length).toBe(all.length);
      expect(
        readdirSync(path.join(ROOT, "content/blog")).filter((f) =>
          /category:\s*"?(non-)?technical/.test(
            read(path.join("content/blog", f))
          )
        )
      ).toEqual([]);

      // Each invalid fixture, alone with one good post, through the loader the
      // pages call: it throws, and the message names the offending file.
      const cases = badPosts();
      const good = frontmatter({});
      const dirs: Record<string, string> = {};
      for (const c of cases) {
        const dir = path.join(root, c.file.replace(/\.mdx$/, ""), "blog");
        mkdirSync(dir, { recursive: true });
        writeFileSync(path.join(dir, "good-post.mdx"), good);
        writeFileSync(path.join(dir, c.file), c.text);
        dirs[c.name] = dir;
      }
      const control = path.join(root, "control", "blog");
      mkdirSync(control, { recursive: true });
      writeFileSync(path.join(control, "good-post.mdx"), good);
      writeFileSync(
        path.join(control, "life-fixture.mdx"),
        frontmatter({ category: "life", cover: COVER })
      );
      writeFileSync(
        path.join(control, "with-project.mdx"),
        frontmatter({ projectSlug: "tallyandtrace", madeUpFigures: true })
      );
      // An unquoted valid date is fine, and is read as written.
      writeFileSync(
        path.join(control, "unquoted-date.mdx"),
        frontmatter({}).replace('date: "2026-01-02"', "date: 2026-01-03")
      );
      // Valid YAML spellings of a date: a quoted key, and a comment after a space.
      writeFileSync(
        path.join(control, "quoted-key.mdx"),
        frontmatter({}).replace('date: "2026-01-02"', '"date": 2026-01-04')
      );
      writeFileSync(
        path.join(control, "date-comment.mdx"),
        frontmatter({}).replace(
          'date: "2026-01-02"',
          "date: 2026-01-05 # written on the day"
        )
      );
      dirs["control"] = control;

      const runner = path.join(root, "run.ts");
      writeFileSync(
        runner,
        `import { getBlogPosts, getBlogPost } from ${JSON.stringify(path.join(ROOT, "lib/mdx"))};
const dirs = JSON.parse(process.argv[2]) as Record<string, string>;
const projects = ${JSON.stringify(path.join(ROOT, "content/projects"))};
async function main() {
  const out: Record<string, string> = {};
  for (const [name, dir] of Object.entries(dirs)) {
    try {
      const posts = await getBlogPosts(dir, projects);
      out[name] = "ok:" + posts.map((p) => p.slug + "@" + p.date).join(",");
    } catch (error) {
      out[name] = "error:" + (error instanceof Error ? error.message : String(error));
    }
  }
  out["absent"] = String(await getBlogPost("no-such-post-at-all"));
  out["absent-reserved"] = String(await getBlogPost("work"));
  out["absent-traversal"] = String(await getBlogPost("..%2f..%2fpackage"));
  process.stdout.write("RESULT" + JSON.stringify(out));
}
main();
`
      );
      const run = spawnSync(TSX, [runner, JSON.stringify(dirs)], {
        cwd: ROOT,
        encoding: "utf8",
        timeout: 120_000,
      });
      expect(run.status, run.stderr).toBe(0);
      const results = JSON.parse(
        run.stdout.slice(run.stdout.indexOf("RESULT") + 6)
      ) as Record<string, string>;
      for (const c of cases) {
        expect(results[c.name], c.name).toMatch(/^error:/);
        expect(results[c.name], c.name).toContain(c.file);
      }
      // The control tree is valid, so the failures above are the fixtures'.
      expect(results["control"]).toMatch(/^ok:/);
      expect(results["control"]).toContain("life-fixture");
      expect(results["control"]).toContain("unquoted-date@2026-01-03");
      expect(results["control"]).toContain("quoted-key@2026-01-04");
      expect(results["control"]).toContain("date-comment@2026-01-05");
      // An absent post is still null, not an error.
      expect(results["absent"]).toBe("null");
      expect(results["absent-reserved"]).toBe("null");
      expect(results["absent-traversal"]).toBe("null");

      // The production build: one bad post fails `npm run build` and names it.
      const range = prRange();
      const sha = range?.head ?? git(["rev-parse", "HEAD"]).trim();
      const copy = exportCommit(sha, "schema");
      try {
        writeFileSync(
          path.join(copy, "content/blog/missing-category.mdx"),
          frontmatter({}, ["category"])
        );
        const built = build(copy);
        expect(built.status, built.output.slice(-2000)).not.toBe(0);
        expect(built.output).toContain("missing-category.mdx");
        expect(built.output).toContain("category");
      } finally {
        rmSync(copy, { recursive: true, force: true });
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // -------------------------------------------------------------------------
  // AC 2: two lists and the redirect.

  test("two lists and the redirect", async ({ page, request }, testInfo) => {
    chromiumOnly(testInfo);
    const redirect = await request.get("/blog", { maxRedirects: 0 });
    expect(redirect.status()).toBe(308);
    expect(new URL(redirect.headers()["location"], "http://x").pathname).toBe(
      "/blog/work"
    );
    const followed = await request.get("/blog");
    expect(followed.status()).toBe(200);
    expect(followed.url()).toMatch(/\/blog\/work$/);

    const slugsOf = async (route: string) => {
      await open(page, route);
      return page
        .locator("main ol a[href^='/blog/'], main ul article h2 a")
        .evaluateAll((as) =>
          as.map((a) => a.getAttribute("href")!.replace(/^\/blog\//, ""))
        );
    };
    // Work: exactly the work posts, newest first, at the same URLs.
    expect(await slugsOf("/blog/work")).toEqual(WORK().map((p) => p.slug));
    // Life: exactly the life posts, newest first.
    expect(await slugsOf("/blog/life")).toEqual(LIFE().map((p) => p.slug));
    // The post that was written as `technical` (STU-792) is migrated to `work`:
    // it lists under work only, and its back link targets the work view.
    const WISHLIST = "tallyandtrace-wishlist-free-flow";
    expect(await slugsOf("/blog/work")).toContain(WISHLIST);
    expect(await slugsOf("/blog/life")).not.toContain(WISHLIST);
    expect(posts().find((p) => p.slug === WISHLIST)?.category, WISHLIST).toBe(
      "work"
    );
    // Its page leads back to the work view, not to a list that does not exist.
    await open(page, `/blog/${WISHLIST}`);
    await expect(
      page.locator("main a[href='/blog/work']").first()
    ).toBeVisible();
    await expect(page.locator("main a[href='/blog/life']")).toHaveCount(0);
    for (const p of posts()) {
      const res = await request.get(`/blog/${p.slug}`, { maxRedirects: 0 });
      expect(res.status(), p.slug).toBe(200);
    }

    // The welcome cover is the board's us-three photo.
    await open(page, "/blog/life");
    const covers = await page
      .locator("main article img")
      .evaluateAll((imgs) =>
        imgs.map((i) => (i as HTMLImageElement).getAttribute("src"))
      );
    expect(covers).toEqual(LIFE().map((p) => p.cover!.src));
    const thumb = (input: string) =>
      sharp(input).resize(24, 16, { fit: "fill" }).greyscale().raw().toBuffer();
    const distance = (a: Buffer, b: Buffer) => {
      let sum = 0;
      for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
      return sum / a.length;
    };
    const photos = {
      welcome: "us-three.jpg",
    } as const;
    // The migrated cover is the board's photo; a later life post is not
    // judged against it.
    const covers_ = await Promise.all(
      Object.keys(photos).map((slug) =>
        thumb(path.join(ROOT, `public/blog/${slug}/cover-1200.webp`))
      )
    );
    const board = await Promise.all(
      Object.values(photos).map((photo) =>
        thumb(path.join(ROOT, "docs/boards/img", photo))
      )
    );
    // The cover is its own board photo: close to it.
    const own = distance(covers_[0], board[0]);
    expect(own, "cover is its board photo").toBeLessThan(10);
  });

  // -------------------------------------------------------------------------
  // AC 3: the views as drawn.

  test("views as drawn", async ({ page, browser, baseURL }, testInfo) => {
    chromiumOnly(testInfo);
    const VIEWS = [
      {
        route: "/blog/work",
        title: "How we build",
        lead: "Notes from the projects on this page",
        other: "Off the clock",
        otherRoute: "/blog/life",
      },
      {
        route: "/blog/life",
        title: "Off the clock",
        lead: "Trips, food, Holly, and whatever we got up to lately",
        other: "How we build",
        otherRoute: "/blog/work",
      },
    ];
    const writing = (p: Page) =>
      p
        .locator('[data-board-section="chrome/header"]')
        .getByRole("navigation", { name: "Main" })
        .getByRole("link", { name: "Writing", exact: true });

    for (const view of VIEWS) {
      await open(page, view.route);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(
        view.title
      );
      await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
      await expect(page.locator("main > section p").first()).toHaveText(
        view.lead
      );
      // The two view links are the only view switch.
      const nav = page.getByRole("navigation", { name: "Writing" });
      await expect(nav.getByRole("link")).toHaveText([
        "How we build",
        "Off the clock",
      ]);
      await expect(nav.locator("a[aria-current]")).toHaveCount(1);
      await expect(nav.locator("a[aria-current='page']")).toHaveText(
        view.title
      );
      await expect(
        nav.getByRole("link", { name: view.other })
      ).not.toHaveAttribute("aria-current", /.+/);
      // Each link leads to its own view, and the two are different routes.
      await expect(
        nav.getByRole("link", { name: view.title, exact: true })
      ).toHaveAttribute("href", view.route);
      await expect(
        nav.getByRole("link", { name: view.other, exact: true })
      ).toHaveAttribute("href", view.otherRoute);
      await expect(
        page.getByRole("link", { name: /^All( posts)?$/ })
      ).toHaveCount(0);
      // No search box and no combined list.
      await expect(page.getByRole("searchbox")).toHaveCount(0);
      await expect(
        page.locator("main input, main [role='search']")
      ).toHaveCount(0);
      await expect(page.getByPlaceholder(/search/i)).toHaveCount(0);
      // The shared header's Writing link keeps /blog and is current.
      await expect(writing(page)).toHaveAttribute("href", "/blog");
      await expect(writing(page)).toHaveAttribute("aria-current", "page");

      // Each view renders without JS.
      const plain = await browser.newContext({
        baseURL,
        javaScriptEnabled: false,
      });
      const bare = await plain.newPage();
      await stubVercelInsights(bare);
      await bare.goto(view.route);
      await expect(bare.getByRole("heading", { level: 1 })).toHaveText(
        view.title
      );
      await expect(
        bare.locator("main article, main ol > li").first()
      ).toBeVisible();
      await expect(
        bare.getByRole("navigation", { name: "Writing" }).getByRole("link")
      ).toHaveCount(2);
      await expect(
        bare
          .getByRole("navigation", { name: "Writing" })
          .locator("a[aria-current='page']")
      ).toHaveText(view.title);
      await plain.close();

      // The view switch works: the other view's link lands on the other view.
      await page
        .getByRole("navigation", { name: "Writing" })
        .getByRole("link", { name: view.other, exact: true })
        .click();
      await expect(page).toHaveURL(new RegExp(`${view.otherRoute}$`));
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(
        view.other
      );
    }

    // Hydrated, Writing is current on both lists' posts (work and life) and
    // only on Writing pages.
    for (const route of [
      `/blog/${SOLVENCY}`,
      ...LIFE().map((p) => `/blog/${p.slug}`),
    ]) {
      await open(page, route);
      await expect(writing(page), route).toHaveAttribute("href", "/blog");
      await expect(writing(page), route).toHaveAttribute(
        "aria-current",
        "page"
      );
    }
    for (const route of ["/", "/about", "/work", "/contact"]) {
      await open(page, route);
      await expect(writing(page), route).toHaveAttribute("href", "/blog");
      await expect(writing(page), route).not.toHaveAttribute(
        "aria-current",
        /.+/
      );
    }
    // Client navigation from Writing to another page clears it.
    await open(page, "/blog/work");
    await page
      .locator('[data-board-section="chrome/header"]')
      .getByRole("navigation", { name: "Main" })
      .getByRole("link", { name: "Work", exact: true })
      .click();
    await expect(page).toHaveURL(/\/work$/);
    await expect(writing(page)).not.toHaveAttribute("aria-current", /.+/);

    // The production build prerendered both lists as static routes.
    const prerender = JSON.parse(read(".next/prerender-manifest.json")) as {
      routes: Record<string, unknown>;
    };
    for (const route of ["/blog/work", "/blog/life"]) {
      expect(Object.keys(prerender.routes), route).toContain(route);
      expect(
        existsSync(path.join(ROOT, ".next/server/app", `${route}.html`)),
        route
      ).toBe(true);
    }
  });

  // -------------------------------------------------------------------------
  // AC 4: the project filter.

  test("project filter", async ({ page, browser, baseURL }, testInfo) => {
    chromiumOnly(testInfo);
    const all = WORK();
    const FILTERS: [string, string | null][] = [
      ["Tally & Trace", "tallyandtrace"],
      ["Central Command", "central-command"],
      ["This site", "portfolio-site"],
      ["Our workflow", null],
    ];
    const group = (p: Page) =>
      p.getByRole("group", { name: "Filter by project" });
    const rows = (p: Page) =>
      p
        .locator("main ol > li")
        .evaluateAll((lis) =>
          lis.map((li) =>
            li
              .querySelector("h2 a")!
              .getAttribute("href")!
              .replace("/blog/", "")
          )
        );
    const count = (p: Page) => p.locator("main [aria-live='polite']");
    const expected = (slug: string | null) =>
      all.filter((p) =>
        slug === null ? !p.projectSlug : p.projectSlug === slug
      );

    await open(page, "/blog/work");
    await expect(group(page).getByRole("button")).toHaveText([
      "All",
      "Tally & Trace",
      "Central Command",
      "This site",
      "Our workflow",
    ]);
    await expect(
      group(page).getByRole("button", { name: "All", exact: true })
    ).toHaveAttribute("aria-pressed", "true");
    await expect(count(page)).toHaveText(`${all.length} posts`);
    // A polite live region announces the count.
    expect(await count(page).getAttribute("aria-live")).toBe("polite");
    expect(await rows(page)).toEqual(all.map((p) => p.slug));

    for (const [label, slug] of FILTERS) {
      await group(page)
        .getByRole("button", { name: label, exact: true })
        .click();
      const want = expected(slug);
      expect(want.length, label).toBeGreaterThan(0);
      expect(await rows(page), label).toEqual(want.map((p) => p.slug));
      await expect(count(page), label).toHaveText(
        `${want.length} of ${all.length} posts`
      );
      for (const button of await group(page).getByRole("button").all()) {
        const name = (await button.textContent())!.trim();
        await expect(button, `${label}: ${name}`).toHaveAttribute(
          "aria-pressed",
          name === label ? "true" : "false"
        );
      }
    }
    await group(page).getByRole("button", { name: "All", exact: true }).click();
    expect(await rows(page)).toEqual(all.map((p) => p.slug));
    await expect(count(page)).toHaveText(`${all.length} posts`);

    // ?project=<slug> opens with that filter pressed, and nothing else shown.
    for (const [label, slug] of FILTERS.filter(([, s]) => s)) {
      // First render: with hydration held back (no script chunk is allowed
      // to load), the deep link already shows the filtered state.
      const held = await browser.newContext({ baseURL });
      await held.route(/\/_next\/static\/.*\.js/, (route) => route.abort());
      const early = await held.newPage();
      await stubVercelInsights(early);
      await early.goto(`/blog/work?project=${slug}`);
      const wanted = expected(slug);
      await expect(
        group(early).getByRole("button", { name: label, exact: true }),
        `${slug} before hydration`
      ).toHaveAttribute("aria-pressed", "true");
      await expect(count(early), `${slug} before hydration`).toHaveText(
        `${wanted.length} of ${all.length} posts`
      );
      expect(
        await early
          .locator("main ol > li")
          .evaluateAll((lis) =>
            lis
              .filter((li) => getComputedStyle(li).display !== "none")
              .map((li) =>
                li
                  .querySelector("h2 a")!
                  .getAttribute("href")!
                  .replace("/blog/", "")
              )
          ),
        `${slug} before hydration`
      ).toEqual(wanted.map((p) => p.slug));
      for (const button of await group(early).getByRole("button").all()) {
        const name = (await button.textContent())!.trim();
        await expect(button, `${slug}: ${name}`).toHaveAttribute(
          "aria-pressed",
          name === label ? "true" : "false"
        );
      }
      await held.close();

      const fresh = await browser.newContext({ baseURL });
      const p = await fresh.newPage();
      const problems: string[] = [];
      p.on("console", (m) => {
        if (m.type() === "error") problems.push(m.text());
      });
      p.on("pageerror", (e) => problems.push(e.message));
      await stubVercelInsights(p);
      await p.goto(`/blog/work?project=${slug}`);
      await p.waitForLoadState("load");
      await expect(
        group(p).getByRole("button", { name: label, exact: true }),
        slug!
      ).toHaveAttribute("aria-pressed", "true");
      const want = expected(slug);
      await expect(count(p), slug!).toHaveText(
        `${want.length} of ${all.length} posts`
      );
      expect(await rows(p), slug!).toEqual(want.map((x) => x.slug));
      await expect(p.locator("main ol > li"), slug!).toHaveCount(want.length);
      for (const button of await group(p).getByRole("button").all()) {
        const name = (await button.textContent())!.trim();
        await expect(button, `${slug}: ${name}`).toHaveAttribute(
          "aria-pressed",
          name === label ? "true" : "false"
        );
      }
      // Hydration took the pre-narrowed page as it was: no mismatch error.
      expect(problems, `${slug}: hydration`).toEqual([]);
      await fresh.close();

      // With JavaScript off, the same URL shows every work row and the full count.
      const plain = await browser.newContext({
        baseURL,
        javaScriptEnabled: false,
      });
      const bare = await plain.newPage();
      await stubVercelInsights(bare);
      await bare.goto(`/blog/work?project=${slug}`);
      expect(await rows(bare), slug!).toEqual(all.map((x) => x.slug));
      await expect(count(bare), slug!).toHaveText(`${all.length} posts`);
      await expect(
        group(bare).getByRole("button", { name: "All", exact: true })
      ).toHaveAttribute("aria-pressed", "true");
      await plain.close();
    }
    // An unknown value is the unfiltered list.
    await open(page, "/blog/work?project=nope");
    await expect(count(page)).toHaveText(`${all.length} posts`);
  });

  // -------------------------------------------------------------------------
  // AC 5: rows and entries as drawn.

  test("rows and entries as drawn", async ({ page }, testInfo) => {
    chromiumOnly(testInfo);
    /**
     * Arrows in the row and entry chrome: svg or icon elements, arrow glyphs
     * in text, and pseudo-element content, anywhere in a row or entry,
     * title links included. Only the author's own title and summary text is
     * content; decoration inside the title link is still checked.
     */
    const chromeArrows = (authored: string[]) =>
      page.evaluate((summaries) => {
        const GLYPH =
          /[\u2190-\u21ff\u27f0-\u27ff\u2900-\u297f\u2b00-\u2bff\u279c\u2794\u00bb\u00ab\u203a\u2039]/;
        const found: string[] = [];
        const rows = document.querySelectorAll("main ol > li, main article");
        for (const row of rows) {
          for (const el of [row, ...row.querySelectorAll("*")]) {
            const own = [...el.childNodes]
              .filter((n) => n.nodeType === Node.TEXT_NODE)
              .map((n) => n.textContent ?? "")
              .join("")
              .trim();
            // Only the exact authored words are exempt from the glyph test; the
            // element's svg, pseudo-elements and descendants are still checked.
            const authored = own !== "" && summaries.includes(own);
            const tag = el.tagName.toLowerCase();
            if (
              tag === "svg" ||
              (tag === "img" && /\.svg/.test(el.getAttribute("src") ?? ""))
            )
              found.push(`${tag}`);
            if (!authored && GLYPH.test(own)) found.push(`text ${own}`);
            for (const pseudo of ["::before", "::after"]) {
              const content = getComputedStyle(el, pseudo).content;
              if (
                content &&
                content !== "none" &&
                content !== "normal" &&
                content !== '""'
              )
                found.push(`${tag}${pseudo} ${content}`);
            }
          }
        }
        return found;
      }, authored);
    const noExtras = async (route: string, authored: string[]) => {
      expect(await chromeArrows(authored), `${route}: arrows`).toEqual([]);
      const text = (await page.locator("main").innerText()).replace(
        /\s+/g,
        " "
      );
      expect(text, route).not.toMatch(/min read|Read more/);
      expect(await page.locator("main").innerHTML(), route).not.toMatch(
        /framer|data-projection/
      );
      const cards = await detectCards(page, "main");
      expect(cards.grids, `${route}: card grid`).toEqual([]);
    };

    // Control: arrows planted in the chrome are caught; the same glyph in a
    // summary is content and is not.
    await open(page, "/blog/work");
    const summaries = WORK().flatMap((p) => [p.title, p.description]);
    const planted = async (mutate: () => void) => {
      await page.evaluate(mutate);
      return chromeArrows(summaries);
    };
    expect(await chromeArrows(summaries)).toEqual([]);
    expect(
      await planted(() => {
        const date = document.querySelector("main ol > li p")!;
        date.append(" \u2192");
      })
    ).toEqual([expect.stringContaining("text")]);
    await open(page, "/blog/work");
    expect(
      await planted(() => {
        document
          .querySelector("main ol > li")!
          .insertAdjacentHTML("beforeend", "<svg width='8' height='8'></svg>");
      })
    ).toEqual(["svg"]);
    await open(page, "/blog/work");
    expect(
      await planted(() => {
        const style = document.createElement("style");
        style.textContent =
          "main ol > li p:first-child::after{content:'\\2192'}";
        document.head.append(style);
      })
    ).toHaveLength(WORK().length);
    await open(page, "/blog/work");
    expect(
      await planted(() => {
        document
          .querySelector("main ol > li h2 a")!
          .insertAdjacentHTML("beforeend", "<svg width='8' height='8'></svg>");
      })
    ).toEqual(["svg"]);
    await open(page, "/blog/work");
    expect(
      await planted(() => {
        const style = document.createElement("style");
        style.textContent = "main ol > li h2 a::after{content:'\\2192'}";
        document.head.append(style);
      })
    ).toHaveLength(WORK().length);
    // An arrow appended to an authored summary or title is not the author's
    // exact text: it is caught, whether trailing in the same element or as a
    // separate "Title →" decoration.
    await open(page, "/blog/work");
    expect(
      await planted(() => {
        const summary =
          document.querySelector("main ol > li h2")!.nextElementSibling!;
        summary.append(" \u2192");
      })
    ).toEqual([expect.stringContaining("text")]);
    await open(page, "/blog/work");
    expect(
      await planted(() => {
        const row = document.querySelector("main ol > li")!;
        const title = row.querySelector("h2 a")!.textContent!;
        row.insertAdjacentHTML("beforeend", `<span>${title} \u2192</span>`);
      })
    ).toEqual([expect.stringContaining("text")]);
    // An author's own arrow, exactly as written, is content.
    await open(page, "/blog/work");
    const authoredArrow = `${WORK()[0].description} \u2192`;
    await page.evaluate((text) => {
      document.querySelector(
        "main ol > li h2"
      )!.nextElementSibling!.textContent = text;
    }, authoredArrow);
    expect(await chromeArrows([...summaries, authoredArrow])).toEqual([]);

    for (const width of [1440, 390] as const) {
      await open(page, "/blog/work", width);
      const lis = page.locator("main ol > li");
      const work = WORK();
      await expect(lis).toHaveCount(work.length);
      for (let i = 0; i < work.length; i++) {
        const post = work[i];
        const li = lis.nth(i);
        const [y, m, d] = post.date.split("-").map(Number);
        const short = `${d} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1]} ${y}`;
        await expect(li.locator("p").first(), post.slug).toHaveText(short);
        await expect(li.locator("h2 a"), post.slug).toHaveText(post.title);
        await expect(li.locator("h2 a"), post.slug).toHaveAttribute(
          "href",
          `/blog/${post.slug}`
        );
        await expect(
          li.getByText(post.description, { exact: true })
        ).toHaveCount(1);
        const project = li.locator("a[href^='/work/']");
        if (post.projectSlug) {
          await expect(project, post.slug).toHaveCount(1);
          await expect(project, post.slug).toHaveAttribute(
            "href",
            `/work/${post.projectSlug}`
          );
        } else {
          await expect(project, post.slug).toHaveCount(0);
        }
        // date, title, summary, then the project link, top to bottom or across.
        await expect(li.locator("a"), post.slug).toHaveCount(
          post.projectSlug ? 2 : 1
        );
      }
      // Ruled rows: a rule above each row and below the list.
      const rules = await lis.evaluateAll((els) =>
        els.map((el) => getComputedStyle(el).borderTopWidth)
      );
      expect(new Set(rules)).toEqual(new Set(["1px"]));
      await noExtras(
        `/blog/work at ${width}`,
        work.flatMap((p) => [p.title, p.description])
      );
    }

    for (const width of [1440, 390] as const) {
      await open(page, "/blog/life", width);
      const entries = page.locator("main article");
      const life = LIFE();
      await expect(entries).toHaveCount(life.length);
      for (let i = 0; i < life.length; i++) {
        const post = life[i];
        const entry = entries.nth(i);
        const boxes = await entry.evaluate((el) => {
          const top = (e: Element | null) => e!.getBoundingClientRect().top;
          return {
            img: top(el.querySelector("img")),
            date: top(el.querySelector("p")),
            title: top(el.querySelector("h2")),
            summary: top(el.querySelectorAll("p")[1]),
          };
        });
        expect(boxes.img, post.slug).toBeLessThan(boxes.date);
        expect(boxes.date, post.slug).toBeLessThan(boxes.title);
        expect(boxes.title, post.slug).toBeLessThan(boxes.summary);
        await expect(entry.locator("h2 a")).toHaveText(post.title);
        await expect(entry.locator("p").nth(1)).toHaveText(post.description);
        await expect(entry.locator("img")).toHaveAttribute(
          "alt",
          post.cover!.alt
        );
      }
      // Two columns on desktop, one on a phone.
      const lefts = await entries.evaluateAll((els) =>
        els.map((el) => Math.round(el.getBoundingClientRect().left))
      );
      // A single entry has no neighbour to compare with.
      if (lefts.length > 1) {
        if (width === 1440) expect(lefts[0]).not.toBe(lefts[1]);
        else expect(lefts[0]).toBe(lefts[1]);
      }
      await noExtras(
        `/blog/life at ${width}`,
        LIFE().flatMap((p) => [p.title, p.description])
      );
      // Both covers load and decode.
      const decoded = await page
        .locator("main article img")
        .evaluateAll((imgs) =>
          Promise.all(
            imgs.map(async (img) => {
              const i = img as HTMLImageElement;
              await i.decode();
              return {
                complete: i.complete,
                w: i.naturalWidth,
                h: i.naturalHeight,
                current: i.currentSrc,
                srcset: i.getAttribute("srcset") ?? "",
              };
            })
          )
        );
      for (const [n, image] of decoded.entries()) {
        expect(image.complete).toBe(true);
        expect(image.w).toBeGreaterThan(0);
        expect(image.h).toBeGreaterThan(0);
        // The browser selects the declared cover, and any variant a srcset
        // advertises is a file that exists.
        expect(new URL(image.current).pathname, `cover ${n}`).toBe(
          LIFE()[n].cover!.src
        );
        const advertised = image.srcset
          .split(",")
          .map((c) => c.trim().split(/\s+/)[0])
          .filter(Boolean);
        for (const url of advertised)
          expect(
            existsSync(path.join(ROOT, "public", url)),
            `${url} exists`
          ).toBe(true);
      }
    }
  });

  // -------------------------------------------------------------------------
  // AC 6: the post as drawn.

  test("post as drawn", async ({ page, request }, testInfo) => {
    chromiumOnly(testInfo);
    const work = WORK();

    // The illustrated work post, at 1440.
    await open(page, `/blog/${SOLVENCY}`);
    const solvency = work.find((p) => p.slug === SOLVENCY)!;
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      solvency.title
    );
    const measure = await page.evaluate(() => {
      const article = document.querySelector("article")!;
      const p = article.querySelector("p")!;
      const css = getComputedStyle(p);
      return {
        width: Math.round(article.getBoundingClientRect().width),
        font: css.fontSize,
        line: css.lineHeight,
        top: css.marginTop,
      };
    });
    expect(measure).toEqual({
      width: 736,
      font: "18px",
      line: "30px",
      top: "20px",
    });
    // The view's back link, the date and project line, and the summary.
    await expect(
      page.getByRole("link", { name: "How we build", exact: true }).first()
    ).toHaveAttribute("href", "/blog/work");
    await expect(
      page.locator('[data-board-section="post-work/header"] p').first()
    ).toHaveText("19 July 2026 · Tally & Trace");
    await expect(
      page.locator('[data-board-section="post-work/header"] p').nth(1)
    ).toHaveText(solvency.description);
    // The rail lists the post's H2s, and each link reaches its anchor.
    const rail = page.getByRole("complementary", { name: "On this page" });
    const h2s = h2Of(solvency.body);
    expect(h2s.length).toBeGreaterThan(0);
    await expect(rail.locator("li a")).toHaveText(h2s);
    for (const [i, heading] of h2s.entries()) {
      const link = rail.locator("li a").nth(i);
      const href = await link.getAttribute("href");
      expect(href).toMatch(/^#[a-z0-9-]+$/);
      await link.click();
      await expect(page).toHaveURL(new RegExp(`${href}$`));
      const target = page.locator(`h2${href}`);
      await expect(target).toHaveText(heading);
      await expect(target).toBeInViewport();
    }
    // From the project: the case-study link and the credit line.
    await expect(rail.getByText("From the project")).toBeVisible();
    await expect(
      rail.getByRole("link", { name: "Tally & Trace case study" })
    ).toHaveAttribute("href", "/work/tallyandtrace");
    await expect(
      rail.getByText("Built by Seth · Tested by Christine")
    ).toBeVisible();
    // Older and newer, within the work view.
    const more = page.getByRole("navigation", { name: "More posts" });
    const at = work.findIndex((p) => p.slug === SOLVENCY);
    await expect(
      more.getByRole("link", { name: /^Older post/ })
    ).toHaveAttribute("href", `/blog/${work[at + 1].slug}`);
    await expect(
      more.getByRole("link", { name: /^Newer post/ })
    ).toHaveAttribute("href", `/blog/${work[at - 1].slug}`);
    await expect(
      more.getByRole("link", { name: "All of How we build" })
    ).toHaveAttribute("href", "/blog/work");

    // Code is in the code face, and the prose is on the tokens.
    await open(page, "/blog/portfolio-security-hardening");
    const code = await page.evaluate(() => {
      const el = document.querySelector("article pre code")!;
      return getComputedStyle(el).fontFamily;
    });
    expect(code).toMatch(/jetbrains/i);

    // A work post with no project omits the block (and still has its rail).
    const free = work.find((p) => !p.projectSlug)!;
    await open(page, `/blog/${free.slug}`);
    await expect(page.getByText("From the project")).toHaveCount(0);
    await expect(page.getByText("Tested by Christine")).toHaveCount(0);
    await expect(
      page.locator('[data-board-section="post-work/header"] p').first()
    ).not.toContainText("·");

    // Life posts: the same template, their own back link, one neighbour each.
    const LIFE_VIEW = "Off the clock";
    const life = LIFE();
    for (const [n, entry] of life.entries()) {
      const slug = entry.slug;
      const older = life[n + 1] ? `/blog/${life[n + 1].slug}` : null;
      const newer = life[n - 1] ? `/blog/${life[n - 1].slug}` : null;
      await open(page, `/blog/${slug}`);
      await expect(
        page.getByRole("link", { name: LIFE_VIEW, exact: true }).first()
      ).toHaveAttribute("href", "/blog/life");
      const nav = page.getByRole("navigation", { name: "More posts" });
      await expect(
        nav.getByRole("link", { name: `All of ${LIFE_VIEW}` })
      ).toHaveAttribute("href", "/blog/life");
      if (older)
        await expect(
          nav.getByRole("link", { name: /^Older post/ })
        ).toHaveAttribute("href", older);
      else
        await expect(
          nav.getByRole("link", { name: /^Older post/ })
        ).toHaveCount(0);
      if (newer)
        await expect(
          nav.getByRole("link", { name: /^Newer post/ })
        ).toHaveAttribute("href", newer);
      else
        await expect(
          nav.getByRole("link", { name: /^Newer post/ })
        ).toHaveCount(0);
    }

    // No such post: HTTP 404.
    const missing = await request.get("/blog/no-such-post-here");
    expect(missing.status()).toBe(404);
    // A phone has no rail, and a work post's back link is the same view.
    await open(page, `/blog/${SOLVENCY}`, 390);
    await expect(rail).toBeHidden();
    await expect(
      page.getByRole("link", { name: "All of How we build" })
    ).toBeVisible();
  });

  // -------------------------------------------------------------------------
  // AC 7: nothing animates, no Framer.

  test("still, and old specs pass", async ({ page }, testInfo) => {
    chromiumOnly(testInfo);
    // No Writing list or post template imports framer-motion, however deep.
    const seen = new Set<string>();
    const stack = [
      "app/blog/work/page.tsx",
      "app/blog/life/page.tsx",
      "app/blog/[slug]/page.tsx",
    ];
    const offenders: string[] = [];
    const resolveLocal = (from: string, spec: string): string | null => {
      let base: string;
      if (spec.startsWith("@/")) base = spec.slice(2);
      else if (spec.startsWith(".")) base = path.join(path.dirname(from), spec);
      else return null;
      for (const ext of ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]) {
        const candidate = path.normalize(base + ext);
        if (
          existsSync(path.join(ROOT, candidate)) &&
          /\.(ts|tsx)$/.test(candidate)
        )
          return candidate;
      }
      return null;
    };
    while (stack.length) {
      const file = stack.pop()!;
      if (seen.has(file)) continue;
      seen.add(file);
      const source = read(file);
      for (const m of source.matchAll(
        /(?:from|import)\s*\(?\s*["']([^"']+)["']/g
      )) {
        if (/framer-motion|motion\/react/.test(m[1]))
          offenders.push(`${file}: ${m[1]}`);
        const next = resolveLocal(file, m[1]);
        if (next) stack.push(next);
      }
    }
    expect(offenders).toEqual([]);
    expect(seen.size).toBeGreaterThan(8);
    for (const f of [
      "components/blog/BlogCard.tsx",
      "components/blog/BlogList.tsx",
      "app/blog/page.tsx",
    ])
      expect(existsSync(path.join(ROOT, f)), f).toBe(false);

    // Nothing animates on load. The recorder is installed before navigation,
    // so an effect that starts and ends inside the first half second (a
    // brief entrance) is still seen.
    await page.addInitScript(() => {
      const w = window as unknown as { __motion: string[] };
      w.__motion = [];
      const note = (what: string) => w.__motion.push(what);
      for (const type of ["animationstart", "transitionrun"])
        document.addEventListener(
          type,
          (e) =>
            note(
              `${type} ${(e as AnimationEvent).animationName ?? (e as TransitionEvent).propertyName}`
            ),
          true
        );
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (...args) {
        note("animate()");
        return animate.apply(this, args);
      };
      // `new Animation(effect).play()` starts without Element.animate().
      const play = Animation.prototype.play;
      Animation.prototype.play = function () {
        note("Animation.play()");
        return play.call(this);
      };
    });
    const motion = () =>
      page.evaluate(
        () => (window as unknown as { __motion: string[] }).__motion
      );
    // Control: a 80ms entrance effect, finished long before a 500ms sample,
    // is recorded; sampling getAnimations() afterwards misses it.
    await page.route("**/blog/work", async (route) => {
      const res = await route.fetch();
      const html = (await res.text()).replace(
        "</head>",
        "<style>main{animation:blip 80ms}@keyframes blip{from{opacity:.4}to{opacity:1}}</style></head>"
      );
      await route.fulfill({ response: res, body: html });
    });
    await open(page, "/blog/work");
    await page.waitForTimeout(500);
    expect(await motion()).toEqual(["animationstart blip"]);
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
    await page.unroute("**/blog/work");
    // Control: a 60ms effect started with `new Animation(...).play()` is
    // recorded too.
    await page.route("**/blog/work", async (route) => {
      const res = await route.fetch();
      const html = (await res.text()).replace(
        "</head>",
        "<script>new Animation(new KeyframeEffect(document.documentElement,[{opacity:.5},{opacity:1}],{duration:60})).play()</script></head>"
      );
      await route.fulfill({ response: res, body: html });
    });
    await open(page, "/blog/work");
    await page.waitForTimeout(500);
    expect(await motion()).toEqual(["Animation.play()"]);
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
    await page.unroute("**/blog/work");

    for (const route of [
      "/blog/work",
      "/blog/life",
      `/blog/${SOLVENCY}`,
      `/blog/${LIFE()[0].slug}`,
    ]) {
      await open(page, route);
      await page.waitForTimeout(500);
      expect(await motion(), route).toEqual([]);
      expect(
        await page.evaluate(() => document.getAnimations().length),
        route
      ).toBe(0);
      const animated = await page.evaluate(() =>
        [...document.querySelectorAll("main *")]
          // The gallery stacks its photos and shows one (board: gallery
          // states): only its inactive layers, which carry an empty alt, are
          // opacity 0 by design. The active photo, caption and controls stay.
          .filter((el) => !el.matches('img[data-gallery-photo][alt=""]'))
          .filter((el) => {
            const css = getComputedStyle(el);
            return css.animationName !== "none" || css.opacity === "0";
          })
          .map((el) => el.tagName)
      );
      expect(animated, route).toEqual([]);
      // Every gallery shows exactly one photo, and it is visible.
      const galleries = await page.locator("[data-gallery]").count();
      for (let at = 0; at < galleries; at++) {
        const active = page
          .locator("[data-gallery]")
          .nth(at)
          .locator('img[data-gallery-photo]:not([alt=""])');
        await expect(active, `${route} gallery ${at + 1}`).toHaveCount(1);
        await expect(active, `${route} gallery ${at + 1}`).toHaveCSS(
          "opacity",
          "1"
        );
      }
    }

    // The legacy specs follow the new model: only the retired values changed.
    const columnar = read("e2e/blog-columnar-pad.spec.ts");
    expect(columnar).toContain('expect(data.category).toBe("work")');
    expect(columnar).not.toMatch(/technical/);
    expect(columnar).not.toMatch(/page\.goto\("\/blog"\)/);
    expect(read("e2e/blog-rework.spec.ts")).not.toMatch(
      /category|search|All Posts/i
    );
  });

  // -------------------------------------------------------------------------
  // AC 8: scope.

  test("changes stay within PRV-14 scope", async ({ browser }, testInfo) => {
    chromiumOnly(testInfo);
    test.setTimeout(1_500_000);

    const FILES = [
      "lib/posts-schema.ts",
      "lib/mdx.ts",
      "package.json",
      "package-lock.json",
      "types/index.ts",
      "content/blog/",
      "app/blog/",
      "components/blog/",
      "app/globals.css",
      "public/blog/",
      "next.config.ts",
      URLS_FILE,
      "e2e/writing.spec.ts",
      "e2e/blog-rework.spec.ts",
      "e2e/blog-columnar-pad.spec.ts",
      BASELINE,
      SECTIONS,
      MERGED,
      "docs/tickets/PRV-14.md",
    ];
    const outside = (files: string[]) =>
      files.filter(
        (f) => !FILES.some((s) => (s.endsWith("/") ? f.startsWith(s) : f === s))
      );
    // The boundary itself: a file beside it is caught, a file in it is not.
    expect(
      outside([
        "components/range/Range.tsx",
        "lib/utils.ts",
        "content/blog/x.mdx",
        "e2e/guards.spec.ts",
        "public/img/seth-400.webp",
        "public/blog/x/cover-400.webp",
        "tsconfig.json",
      ])
    ).toEqual([
      "components/range/Range.tsx",
      "lib/utils.ts",
      "e2e/guards.spec.ts",
      "public/img/seth-400.webp",
      "tsconfig.json",
    ]);

    const own = ownPr();
    test.skip(
      "skip" in own,
      `${"skip" in own ? own.skip : ""}: PRV-14's scope is checked on its own PR.`
    );
    const { base, head } = (own as { range: PrRange }).range;
    const files = git(["diff", "--name-only", "--no-renames", base, head])
      .split("\n")
      .filter(Boolean);
    expect(outside(files)).toEqual([]);

    const before = (file: string) => git(["show", `${base}:${file}`]);
    const after = (file: string) => git(["show", `${head}:${file}`]);

    // Posts: only the frontmatter's category and cover change; bodies are untouched.
    const mdx = files.filter((f) => /^content\/blog\/.*\.mdx$/.test(f));
    // The migration's inventory: every post the base holds, no more.
    const baseMdx = git(["ls-tree", "--name-only", base, "content/blog/"])
      .split("\n")
      .filter((f) => f.endsWith(".mdx"));
    expect(mdx.sort()).toEqual(baseMdx.sort());
    // Bound to the migration audit: the illustrated post sits between these
    // two neighbours in the migrated order.
    const slugOf = (f: string) =>
      f.replace(/^content\/blog\//, "").replace(/\.mdx$/, "");
    const migrated = mdx
      .map((f) => ({ slug: slugOf(f), data: matter(before(f)).data }))
      .filter((p) => p.data.category === "technical")
      .sort(
        (a, b) =>
          String(b.data.date).localeCompare(String(a.data.date)) ||
          b.slug.localeCompare(a.slug)
      )
      .map((p) => p.slug);
    const here = migrated.indexOf(SOLVENCY);
    expect([migrated[here - 1], migrated[here + 1]]).toEqual([
      "tallyandtrace-sentry",
      "tallyandtrace-update",
    ]);
    for (const file of mdx) {
      const was = matter(before(file));
      const now = matter(after(file));
      expect(now.content, `${file}: body`).toBe(was.content);
      const { category: c0, ...rest0 } = was.data;
      const { category: c1, cover, ...rest1 } = now.data;
      expect(rest1, file).toEqual(rest0);
      expect(c1, file).toBe(c0 === "technical" ? "work" : "life");
      expect(cover === undefined, file).toBe(c1 === "work");
    }
    // The covers: only the two life posts' variants.
    const migratedLife = mdx
      .filter((f) => matter(before(f)).data.category !== "technical")
      .map((f) => f.replace(/^content\/blog\//, "").replace(/\.mdx$/, ""));
    expect(migratedLife.sort()).toEqual(["first-marathon", "welcome"]);
    expect(files.filter((f) => f.startsWith("public/")).sort()).toEqual(
      migratedLife
        .flatMap((s) =>
          [1200, 400, 800].map((w) => `public/blog/${s}/cover-${w}.webp`)
        )
        .sort()
    );

    // globals.css: the base is untouched, and everything added is scoped to
    // `.prose.prose-post`.
    const css0 = before("app/globals.css");
    const css1 = after("app/globals.css");
    expect(proseScopeViolations(css0, css1)).toEqual([]);
    // Controls: an unrelated global rule, a new at-rule and an edit of the
    // base are all caught; a prose-scoped rule is not.
    expect(
      proseScopeViolations(css0, `${css1}\n.card { color: red; }\n`)
    ).toEqual([expect.stringContaining(".card")]);
    expect(
      proseScopeViolations(
        css0,
        `${css1}\n.prose.prose-post :is(a, b), .card { color: red; }\n`
      )
    ).toEqual([expect.stringContaining(".card")]);
    for (const escaping of [
      ".prose.prose-post + aside",
      ".prose.prose-post ~ nav",
      ".prose.prose-post+aside",
      ".prose.prose-post:first-child ~ nav",
      ".prose.prose-postx p",
    ])
      expect(
        proseScopeViolations(css0, `${css1}\n${escaping} { color: red; }\n`),
        escaping
      ).toEqual([expect.stringContaining(escaping)]);
    for (const inside of [
      ".prose.prose-post > p",
      ".prose.prose-post p",
      ".prose.prose-post > p + aside",
      ".prose.prose-post :is(ul, ol)",
    ])
      expect(
        proseScopeViolations(css0, `${css1}\n${inside} { color: red; }\n`),
        inside
      ).toEqual([]);
    expect(
      proseScopeViolations(
        css0,
        `${css1}\n@media (min-width: 48rem) { body { margin: 0; } }\n`
      )
    ).toEqual([expect.stringContaining("body")]);
    expect(
      proseScopeViolations(css0, `${css1}\n@font-face { font-family: x; }\n`)
    ).toEqual([expect.stringContaining("@font-face")]);
    expect(
      proseScopeViolations(
        css0,
        css1.replace("--text-copy: 1rem", "--text-copy: 2rem")
      )
    ).toEqual(["the base stylesheet is not a prefix"]);
    expect(
      proseScopeViolations(
        css0,
        `${css0}\n.prose.prose-post em { color: red; }\n`
      )
    ).toEqual([]);

    // next.config.ts: only redirects() is new.
    const noRedirects = (s: string) =>
      s.replace(/\n {2}async redirects\(\) \{[\s\S]*?\n {2}\},/, "");
    expect(noRedirects(after("next.config.ts"))).toBe(
      noRedirects(before("next.config.ts"))
    );
    expect(after("next.config.ts")).toContain("redirects()");
    expect(before("next.config.ts")).not.toContain("redirects()");

    // The Header: unchanged.
    expect(files.includes("components/layout/Header.tsx")).toBe(false);

    // Legacy specs: exactly the substitutions AC 7 allows, nothing else.
    const legacyOk = (file: string, baseText: string, headText: string) =>
      headText === legacyExpected(file, baseText);
    for (const file of Object.keys(LEGACY_EDITS))
      expect(legacyOk(file, before(file), after(file)), file).toBe(true);
    // Controls: deleting a list-link assertion, or any other edit, is caught.
    const columnar = "e2e/blog-columnar-pad.spec.ts";
    const allowed = legacyExpected(columnar, before(columnar));
    const dropped = allowed
      .split("\n")
      .filter((l) => !l.includes('a[href="/blog/${SLUG}"]'))
      .join("\n");
    expect(allowed).toContain('a[href="/blog/${SLUG}"]');
    expect(dropped).not.toContain('a[href="/blog/${SLUG}"]');
    expect(legacyOk(columnar, before(columnar), dropped)).toBe(false);
    expect(
      legacyOk(columnar, before(columnar), allowed.replace('"work"', '"life"'))
    ).toBe(false);
    expect(legacyOk(columnar, before(columnar), allowed)).toBe(true);

    // urls.json: every old entry stays, and the two views are new.
    const urlsBefore = showJson<{ urls: string[] }>(base, URLS_FILE).urls;
    const urlsAfter = showJson<{ urls: string[] }>(head, URLS_FILE).urls;
    expect(urlsAfter.filter((u) => urlsBefore.includes(u))).toEqual(urlsBefore);
    expect(urlsAfter.filter((u) => !urlsBefore.includes(u)).sort()).toEqual([
      "/blog/life",
      "/blog/work",
    ]);
    expect(urlsAfter).toContain("/blog");
    // The fixture records the initial answers (redirects not followed).
    const recorded = showJson<{
      responses: Record<string, { status: number; location?: string }>;
    }>(head, URLS_FILE).responses;
    expect(recorded["/blog"]).toEqual({ status: 308, location: "/blog/work" });
    expect(recorded["/blog/work"]).toEqual({ status: 200 });
    expect(recorded["/blog/life"]).toEqual({ status: 200 });
    for (const [route, want] of Object.entries(recorded)) {
      if (route === "note") continue;
      const res = await fetch(
        `${String(testInfo.project.use.baseURL)}${route}`,
        {
          redirect: "manual",
        }
      );
      expect(res.status, `${route} initial status`).toBe(want.status);
      if (want.location)
        expect(
          new URL(res.headers.get("location")!, "http://x").pathname,
          `${route} location`
        ).toBe(want.location);
    }

    // sections.json changes only the built flags of the three views' rows,
    // and merged.json only gains PRV-14.
    const PRV14 = /^(blog-work|blog-life|post-work)\//;
    const s0 = showJson<Sections>(base, SECTIONS);
    const s1 = showJson<Sections>(head, SECTIONS);
    const strip = (s: Sections) => ({
      ...s,
      rows: s.rows.map((r) => (PRV14.test(r.id) ? { ...r, built: false } : r)),
    });
    expect(strip(s1)).toEqual(strip(s0));
    const mine = s1.rows.filter((r) => PRV14.test(r.id));
    expect(mine.map((r) => r.id)).toEqual([
      "blog-work/list",
      "blog-life/list",
      "post-work/header",
      "post-work/article",
      "post-work/toc",
      "post-work/more",
    ]);
    for (const row of mine) {
      expect(row.ticket, row.id).toBe("PRV-14");
      expect(s0.rows.find((r) => r.id === row.id)?.built, row.id).toBe(false);
      expect(row.built, row.id).toBe(true);
    }
    expect(
      s1.rows
        .filter((r) => r.id.startsWith("post-life/"))
        .every((r) => !r.built)
    ).toBe(true);
    expect(showJson<string[]>(head, MERGED)).toEqual([
      ...showJson<string[]>(base, MERGED),
      "PRV-14",
    ]);

    // Every URL at the base keeps its status and its shared navigation; only
    // /blog moves (308 to /blog/work), and each page that shows a post teaser
    // shows the base's teasers in the base's order.
    const served = await serveCommit(base);
    try {
      const headURL = String(testInfo.project.use.baseURL);
      const baseUrls = showJson<{ urls: string[] }>(base, URLS_FILE).urls;
      const snap = async (origin: string, route: string) => {
        const context = await browser.newContext({
          baseURL: origin,
          viewport: SIZES[1440],
        });
        const page = await context.newPage();
        await stubVercelInsights(page);
        const response = await page.goto(route);
        await page.waitForLoadState("load");
        const data = await page.evaluate(() => {
          const hrefs = (selector: string) =>
            [...document.querySelectorAll(selector)].map((a) =>
              a.getAttribute("href")
            );
          const teasers = [
            ...document.querySelectorAll<HTMLAnchorElement>(
              "main a[href^='/blog/']:has(h3)"
            ),
          ].map((a) => ({
            href: a.getAttribute("href"),
            text: (a.innerText ?? "").replace(/\s+/g, " ").trim(),
          }));
          return {
            header: hrefs('[data-board-section="chrome/header"] a'),
            footer: hrefs('[data-board-section="chrome/footer"] a'),
            teasers,
          };
        });
        const status = response?.status() ?? 0;
        await context.close();
        return { status, ...data };
      };
      const teaserPages: string[] = [];
      for (const route of baseUrls) {
        const [was, redirectWas, redirectNow] = await Promise.all([
          fetch(`${served.url}${route}`, { redirect: "manual" }),
          fetch(`${served.url}${route}`, { redirect: "manual" }),
          fetch(`${headURL}${route}`, { redirect: "manual" }),
        ]);
        void redirectWas;
        if (route === "/blog") {
          expect(was.status, route).toBe(200);
          expect(redirectNow.status, route).toBe(308);
          expect(
            new URL(redirectNow.headers.get("location")!, headURL).pathname
          ).toBe("/blog/work");
          const landed = await fetch(`${headURL}/blog/work`);
          expect(landed.status).toBe(200);
          continue;
        }
        expect(redirectNow.status, route).toBe(was.status);
        const location = (r: Response) =>
          (r.headers.get("location") ?? "").replace(
            /^https?:\/\/localhost:\d+/,
            ""
          );
        expect(location(redirectNow), route).toBe(location(was));
        const a = await snap(served.url, route);
        const b = await snap(headURL, route);
        expect(b.status, route).toBe(a.status);
        expect(b.header, `${route}: header links`).toEqual(a.header);
        expect(b.footer, `${route}: footer links`).toEqual(a.footer);
        expect(b.teasers, `${route}: teasers`).toEqual(a.teasers);
        if (a.teasers.length) teaserPages.push(route);
      }
      // The comparison saw teasers somewhere (home, project pages).
      expect(teaserPages.length).toBeGreaterThan(0);
    } finally {
      served.stop();
    }
    // The URL fixture lists every route the base's does, and /blog stays.
    expect((urlsFixture as { urls: string[] }).urls).toContain("/blog");
  });

  // -------------------------------------------------------------------------
  // AC 9: the fidelity rows.

  test("PRV-14 fidelity rows", async ({ browser }, testInfo) => {
    chromiumOnly(testInfo);
    test.setTimeout(1_800_000);
    const sections = JSON.parse(read(SECTIONS)) as Sections;
    const mine = sections.rows.filter((r) => r.ticket === "PRV-14");
    const ids = mine.map((r) => r.id);
    expect(ids).toEqual([
      "blog-work/list",
      "blog-life/list",
      "post-work/header",
      "post-work/article",
      "post-work/toc",
      "post-work/more",
    ]);
    for (const row of mine) expect(row.built, row.id).toBe(true);
    // post-life is PRV-16's.
    for (const row of sections.rows.filter((r) =>
      r.id.startsWith("post-life/")
    ))
      expect(row.ticket, row.id).toBe("PRV-16");
    expect(JSON.parse(read(MERGED))).toContain("PRV-14");

    const wanted: string[] = [];
    const undrawn: string[] = [];
    for (const row of mine)
      for (const width of ["1440", "390"] as const) {
        if (!row.sources[width]) {
          undrawn.push(`${row.id} at ${width}`);
          continue;
        }
        const states = rowStates(sections, row, width);
        expect(states.length, `${row.id} at ${width}`).toBeGreaterThan(0);
        for (const theme of ["light", "dark"])
          for (const state of states)
            wanted.push(`${row.id} ${state} ${width} ${theme}`);
      }
    // The rail is drawn on desktop only.
    expect(undrawn).toEqual(["post-work/toc at 390"]);
    // blog-life/list against a build with only the life posts the board
    // draws (e2e/support/drawn-life.ts); the rest against this site.
    const result = await checkSiteWithDrawnLife({
      dir: path.join(ROOT, "docs/boards"),
      baseURL: String(testInfo.project.use.baseURL),
      browser,
      only: { rows: ids, rm: false },
    });
    for (const comparison of wanted)
      expect(result.checked).toContain(comparison);
    expect(result.failures.map(describeFailure)).toEqual([]);
    for (const u of result.undrawn)
      testInfo.annotations.push({ type: "undrawn (QA)", description: u });
  });

  // -------------------------------------------------------------------------
  // AC 10: the measured JavaScript.

  test("measured JS matches current", async ({
    browser,
    baseURL,
  }, testInfo) => {
    chromiumOnly(testInfo);
    test.setTimeout(300_000);
    interface Baseline {
      measured_sha: string;
      original: Record<string, number>;
      current: Record<string, number>;
    }
    const baseline = JSON.parse(read(BASELINE)) as Baseline;
    expect(baselineProblems(baseline)).toEqual([]);
    // The six budget routes keep /blog, measured through the redirect.
    expect([...BUDGET_ROUTES]).toContain("/blog");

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
    const over = BUDGET_ROUTES.filter(
      (route) => measured[route] > 1.03 * baseline.current[route]
    );
    expect(over, JSON.stringify(measured)).toEqual([]);

    const own = ownPr();
    const range = prRange();
    const binds =
      "range" in own || (range !== null && changedByPr(range, BASELINE));
    if (!binds) return;
    const { base, head } = range!;
    const ancestor = spawnSync(
      "git",
      ["merge-base", "--is-ancestor", baseline.measured_sha, head],
      { cwd: ROOT }
    );
    expect(
      ancestor.status,
      `${baseline.measured_sha} is an ancestor of ${head}`
    ).toBe(0);
    const since = git([
      "diff",
      "--name-only",
      baseline.measured_sha,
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
    const inBase = spawnSync(
      "git",
      ["merge-base", "--is-ancestor", baseline.measured_sha, base],
      { cwd: ROOT }
    );
    expect(inBase.status, "measured_sha is a commit of this PR").not.toBe(0);
    const before = showJson<Baseline>(base, BASELINE);
    expect(baseline.original).toEqual(before.original);
    for (const route of BUDGET_ROUTES)
      expect(baseline.current[route], route).toBeLessThanOrEqual(
        recordCeiling(base, route, before.current[route])
      );
    // Each `current` is exactly the bytes measured on this build.
    expect(measured).toEqual(baseline.current);
  });

  // STU-907: the whole life entry opens its post.
  const ENTRY = "main ul > li > article";
  const COVER_SCOPE = "cover-link change stays within scope";

  test("clicking a cover opens the post", async ({ page }, testInfo) => {
    chromiumOnly(testInfo);
    test.setTimeout(240_000);
    const life = LIFE();
    expect(life.length).toBeGreaterThan(0);
    for (const width of [1440, 390] as const) {
      await open(page, "/blog/life", width);
      const entries = page.locator(ENTRY);
      await expect(entries).toHaveCount(life.length);
      for (let i = 0; i < life.length; i++) {
        const post = life[i];
        // Each part's point; the blank one sits right of the short date line.
        const parts: Record<string, () => Promise<{ x: number; y: number }>> =
          {};
        const centre = async (selector: string) => {
          const box = await entries
            .nth(i)
            .locator(selector)
            .first()
            .boundingBox();
          expect(box, `${post.slug} ${selector}`).not.toBeNull();
          return { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
        };
        parts.cover = () => centre("img");
        // A point on the rendered text, from a DOM Range over its text.
        const onText = async (selector: string) => {
          const pt = await entries.nth(i).evaluate((el, sel) => {
            const node = el.querySelector(sel);
            const range = document.createRange();
            range.selectNodeContents(node!);
            const r = range.getClientRects()[0];
            return r
              ? { x: r.x + Math.min(r.width / 2, 20), y: r.y + r.height / 2 }
              : null;
          }, selector);
          expect(pt, `${post.slug} text of ${selector}`).not.toBeNull();
          return pt!;
        };
        parts.date = () => onText("p:first-of-type");
        parts.title = () => centre("h2 a");
        parts.summary = () => onText("p:last-of-type");
        parts.blank = async () => {
          const entry = await entries.nth(i).boundingBox();
          const date = await entries.nth(i).locator("p").first().boundingBox();
          return {
            x: entry!.x + entry!.width - 6,
            y: date!.y + date!.height / 2,
          };
        };
        for (const [part, point] of Object.entries(parts)) {
          const label = `${width}px ${post.slug} ${part}`;
          await open(page, "/blog/life", width);
          await entries.nth(i).scrollIntoViewIfNeeded();
          const { x, y } = await point();
          // The point must be on the entry, not covered by the header.
          const inside = await page.evaluate(
            ([px, py, idx, sel]) =>
              document
                .elementFromPoint(px as number, py as number)
                ?.closest("article") ===
              document.querySelectorAll(sel as string)[idx as number],
            [x, y, i, ENTRY]
          );
          expect(inside, `${label} hits its entry`).toBe(true);
          await page.mouse.click(x, y);
          await page.waitForURL(`**/blog/${post.slug}`, { timeout: 15_000 });
          expect(new URL(page.url()).pathname, label).toBe(
            `/blog/${post.slug}`
          );
        }
      }

      // Control: the page heading and the gap between entries open nothing.
      await open(page, "/blog/life", width);
      const h1 = page.locator("main h1").first();
      const headingPoint = await h1.evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const r = range.getClientRects()[0];
        return { x: r.x + Math.min(r.width / 2, 20), y: r.y + r.height / 2 };
      });
      // Scroll the gap into view, then measure it.
      await entries.nth(1).scrollIntoViewIfNeeded();
      const gapPoint = async () => {
        const one = (await entries.nth(0).boundingBox())!;
        const two = (await entries.nth(1).boundingBox())!;
        return two.x > one.x + one.width
          ? { x: (one.x + one.width + two.x) / 2, y: two.y + two.height / 2 }
          : {
              x: two.x + two.width / 2,
              y: (one.y + one.height + two.y) / 2,
            };
      };
      let gap = await gapPoint();
      await page.evaluate(
        (y) =>
          window.scrollBy({ top: y - innerHeight / 2, behavior: "instant" }),
        gap.y
      );
      gap = await gapPoint();
      for (const [label, point] of [
        ["gap", gap],
        ["heading", headingPoint],
      ] as const) {
        if (label === "heading")
          await page.evaluate(() =>
            window.scrollTo({ top: 0, behavior: "instant" })
          );
        const hit = await page.evaluate(
          ([px, py]) => {
            const el = document.elementFromPoint(px, py);
            return el
              ? {
                  onEntry: !!el.closest("main article"),
                  isHeading: !!el.closest("main h1"),
                }
              : null;
          },
          [point.x, point.y]
        );
        expect(hit, `${width}px ${label} hits something`).not.toBeNull();
        expect(hit!.onEntry, `${width}px ${label} is off every entry`).toBe(
          false
        );
        if (label === "heading")
          expect(hit!.isHeading, `${width}px heading hit`).toBe(true);
        await page.mouse.click(point.x, point.y);
        await page.waitForTimeout(500);
        expect(new URL(page.url()).pathname, `${width}px ${label}`).toBe(
          "/blog/life"
        );
      }
    }
  });

  test("one tab stop per life entry", async ({ page }, testInfo) => {
    chromiumOnly(testInfo);
    const life = LIFE();
    await open(page, "/blog/life", 1440);
    const entries = page.locator(ENTRY);
    await expect(entries).toHaveCount(life.length);
    // Each entry holds exactly one focusable control: its title link.
    for (let i = 0; i < life.length; i++) {
      const focusable = entries
        .nth(i)
        .locator(
          'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])'
        );
      await expect(focusable).toHaveCount(1);
      await expect(focusable.first()).toHaveAttribute(
        "href",
        `/blog/${life[i].slug}`
      );
      await expect(entries.nth(i).locator("img")).not.toHaveAttribute(
        "tabindex",
        /.*/
      );
    }
    // Tabbing from the heading: every stop inside an entry is that entry's
    // title link, once each, in order; Enter on each opens its post.
    const tabStops = async () => {
      await page.locator("main h1").first().click();
      const seen: { entry: number; isTitle: boolean; href: string | null }[] =
        [];
      for (let n = 0; n < 40; n++) {
        await page.keyboard.press("Tab");
        const stop = await page.evaluate((sel) => {
          const el = document.activeElement;
          const entry = el?.closest("main article");
          if (!el || !entry) return null;
          return {
            entry: [...document.querySelectorAll(sel)].indexOf(entry),
            isTitle: el.matches("h2 > a"),
            href: el.getAttribute("href"),
          };
        }, ENTRY);
        if (stop) seen.push(stop);
        else if (seen.length >= life.length) break;
      }
      return seen;
    };
    const stops = await tabStops();
    expect(stops).toEqual(
      life.map((p, i) => ({ entry: i, isTitle: true, href: `/blog/${p.slug}` }))
    );
    for (let i = 0; i < life.length; i++) {
      await open(page, "/blog/life", 1440);
      await page.locator("main h1").first().click();
      for (let n = 0; n <= i; n++) {
        for (let k = 0; k < 40; k++) {
          await page.keyboard.press("Tab");
          if (
            await page.evaluate(
              () => !!document.activeElement?.closest("main article")
            )
          )
            break;
        }
      }
      await page.keyboard.press("Enter");
      await page.waitForURL(`**/blog/${life[i].slug}`, { timeout: 15_000 });
    }
  });

  test(COVER_SCOPE, async ({}, testInfo) => {
    chromiumOnly(testInfo);
    const range = prRange();
    test.skip(!range, `${NO_PR}: STU-907's scope is checked on its own PR.`);
    const { base: target, head } = range as PrRange;
    const base = git(["merge-base", target, head]).trim();
    const hasIt = spawnSync(
      "sh",
      [
        "-c",
        `git show "$1:${SPEC_FILE}" | grep -qF "$2"`,
        "sh",
        target,
        `test(COVER_SCOPE`,
      ],
      { cwd: ROOT, env: cleanEnv() }
    );
    test.skip(
      hasIt.status === 0,
      `${target} already holds "${COVER_SCOPE}": its scope is checked on its own PR.`
    );
    const files = git(["diff", "--name-only", "--no-renames", base, head])
      .split("\n")
      .filter(Boolean)
      .sort();
    expect(files).toEqual([
      "components/blog/LifeList.tsx",
      "docs/boards/deviations.md",
      "e2e/writing.spec.ts",
    ]);

    const DEV = "docs/boards/deviations.md";
    const stat = git(["diff", "--numstat", base, head, "--", DEV]).trim();
    expect(
      stat.split(/\s+/).slice(0, 2),
      "one line added, none changed"
    ).toEqual(["1", "0"]);
    const before = parseDeviations(git(["show", `${base}:${DEV}`]));
    const after = parseDeviations(git(["show", `${head}:${DEV}`]));
    expect(after.slice(0, before.length)).toEqual(before);
    const added = after.slice(before.length);
    expect(added).toHaveLength(1);
    const row = added[0];
    expect(row.section).toEqual(["blog-life/list"]);
    expect(row.state).toEqual(["default"]);
    expect([...row.width].sort()).toEqual(["1440", "390"]);
    expect([...row.theme].sort()).toEqual(["dark", "light"]);
    expect(row.property).toBe("pointer");
    expect(row.board).toBe("title only");
    expect(row.built).toBe("full entry");
    expect(row.from).toContain("clicking the image doesn't do anything");
    expect(row.accepted, "owner's signed date").toMatch(
      /^owner, \d{4}-\d{2}-\d{2}$/
    );
    expect(isAccepted(row), "a real calendar date").toBe(true);
  });
});
