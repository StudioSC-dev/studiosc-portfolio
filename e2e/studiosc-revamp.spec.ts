import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, type TestInfo } from "@playwright/test";
import matter from "gray-matter";
import { runPhotos } from "../scripts/photos/cli";
import {
  FEED,
  PHONE_FEED,
} from "../components/range/fragments/central-command/fixture";
import { BILLS } from "../components/range/fragments/tallyandtrace/fixture";
import {
  PHONE_ROUTES,
  ROUTES,
  STEP_MS,
} from "../components/range/fragments/route-checks/fixture";
import { DENYLIST } from "./support/denylist";
import { git, prRange, ROOT } from "./support/git";
import { stubVercelInsights } from "./support/page";
import { test } from "./support/test";

/**
 * PRV-21: the public post on the revamp. Modelled on blog-columnar-pad.spec.ts.
 * The post may touch only itself, its photos and this spec.
 */

const SLUG = "studiosc-revamp";
const FILE = path.join(ROOT, "content", "blog", `${SLUG}.mdx`);
const PHOTO_DIR = `public/blog/${SLUG}`;
const SPEC_FILE = "e2e/studiosc-revamp.spec.ts";
const POST_FILE = `content/blog/${SLUG}.mdx`;
/** Allowed for the dated amendment only (2026-12-08). */
const TICKET_FILE = "docs/tickets/PRV-21.md";
const source = readFileSync(FILE, "utf8");
const { data, content } = matter(source);

function chromiumOnly(testInfo: TestInfo) {
  test.skip(
    testInfo.project.name !== "chromium",
    "the post is checked once, in Chromium"
  );
}

/** The post's H2 sections, keyed by the normalised heading. */
function sectionsOf(body: string): Map<string, string> {
  return new Map(
    body
      .split(/^## /m)
      .slice(1)
      .map((s) => {
        const [head, ...rest] = s.split("\n");
        return [normalise(head), rest.join("\n")] as const;
      })
  );
}

/** Ignores capitalization and trailing list punctuation. */
function normalise(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[\s.,:;!?]+$/, "");
}

const words = (text: string) => text.split(/\s+/).filter(Boolean).length;

// ---------------------------------------------------------------------------
// AC1

test.describe("StudioSC revamp post", () => {
  test("frontmatter", () => {
    const { title, description, date, author, category, projectSlug } = data;
    expect(String(title).trim().length).toBeGreaterThan(0);
    expect(String(description).trim().length).toBeGreaterThan(0);
    expect(typeof date === "string" ? date : "").toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(author).toBe("Seth");
    expect(category).toBe("work");
    expect(projectSlug).toBe("portfolio-site");
    expect(
      existsSync(path.join(ROOT, "content", "projects", "portfolio-site.mdx"))
    ).toBe(true);
  });

  // -------------------------------------------------------------------------
  // AC2

  test("builds and is listed", async ({ page, request }, testInfo) => {
    chromiumOnly(testInfo);
    const res = await request.get(`/blog/${SLUG}`);
    expect(res.status()).toBe(200);

    await page.goto(`/blog/${SLUG}`);
    await expect(
      page.getByRole("heading", { level: 1, name: String(data.title) })
    ).toBeVisible();

    for (const listing of ["/blog/work", "/work/portfolio-site"]) {
      await page.goto(listing);
      await expect(
        page.locator(`a[href="/blog/${SLUG}"]`).first(),
        listing
      ).toBeVisible();
    }

    // Under "This site" on /blog/work: the link sits in the group of posts
    // for this project, which is headed by the project's summary.
    await page.goto("/blog/work");
    const group = page.locator("section, div, ul").filter({
      has: page.locator(`a[href="/blog/${SLUG}"]`),
      hasText: "This site",
    });
    expect(
      await group.count(),
      "no 'This site' group lists the post"
    ).toBeGreaterThan(0);
  });

  // -------------------------------------------------------------------------
  // AC3

  test("nothing private", () => {
    const denied: Record<string, RegExp> = {
      paths: /\/srv\/|\/home\/|\/Users\//,
      // Split so this file does not itself hold the token the scan looks for.
      labDomain: new RegExp(["LAB", "DOMAIN"].join("_")),
      hosts: /localhost|\.lan\b|\.local\b|\.internal\b|192\.168\./,
      ipv4: /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/,
      ten: /\b10\./,
      env: /\.env\b/,
      secrets: /sk-|ghp_|Bearer /,
      tools:
        /\b(Trailhead|Linear|harness|ui-verify|Jev|Sol|Codex|DeepSeek|Hermes|Vaultwarden|GSS)\b/i,
      tickets: /\b(T4-\d+|STU-\d+|PHB-\d+|PRV-\d+)\b/,
      fileRef: /\w\.(tsx?|jsx?|mdx?|py|css):\d+/,
      handles: /@/,
      attribution: /Co-Authored-By|Claude-Session|Generated with/i,
    };
    for (const [name, re] of Object.entries(denied)) {
      expect(source, `denylist hit: ${name}`).not.toMatch(re);
    }
    // The committed denylist, line by line.
    for (const rule of DENYLIST) {
      source.split(/\r?\n/).forEach((line, i) => {
        expect(rule.pattern.test(line), `${rule.name} at line ${i + 1}`).toBe(
          false
        );
      });
    }

    // Every paragraph with a currency figure must say it is made up.
    for (const block of content.split(/\n\s*\n/)) {
      if (/[₱$€£]\s?\d/.test(block)) {
        expect(block, `unlabelled figure: ${block.slice(0, 60)}`).toMatch(
          /made[- ]up|invented/i
        );
      }
    }
    expect(content).toMatch(/made up|made-up/i);

    // CI's own check. The build is the one the suite already made, so the
    // build step is a no-op here.
    const run = spawnSync(
      "npm",
      ["run", "preflight", "--", SLUG, "--no-private-list"],
      {
        cwd: ROOT,
        encoding: "utf8",
        env: { ...process.env, PREFLIGHT_BUILD_CMD: "true" },
      }
    );
    expect(`${run.stdout}\n${run.stderr}`, "preflight output").toContain(
      "every check passed"
    );
    expect(run.status).toBe(0);
  });

  // -------------------------------------------------------------------------
  // AC4

  test("covers the story", () => {
    // Placeholders never ship.
    expect(source, "a TODO placeholder is still in the post").not.toMatch(
      /TODO/
    );

    const bySection = sectionsOf(content);
    const required = [
      "What looked generated",
      "The three directions and why the owner picked Range",
      "The plates and the honest lab demos",
      "Motion with reduced-motion fallbacks",
      "The two of us and Holly",
      "How posts get written now: the photo script and the skill",
      "How each change was proved",
      "Before and after numbers",
    ];
    for (const heading of required) {
      const body = bySection.get(normalise(heading));
      expect(body, `missing H2: ${heading}`).toBeDefined();
      expect(words(body ?? ""), `${heading} too short`).toBeGreaterThanOrEqual(
        40
      );
    }
    const section = (heading: string) =>
      bySection.get(normalise(heading)) ?? "";
    const mentions = (heading: string, subjects: (string | RegExp)[]) => {
      const body = section(heading);
      for (const subject of subjects) {
        if (typeof subject === "string") {
          expect(body, `${heading}: ${subject}`).toContain(subject);
        } else {
          expect(body, `${heading}: ${subject}`).toMatch(subject);
        }
      }
    };

    mentions("What looked generated", [
      /capital letters/,
      /identical cards/,
      /generated/,
    ]);

    // The directions. Range is recorded on the boards
    // (docs/boards/stickies.json, note range-intro). The three drawn
    // directions are not in the repository: they are an owner-provided fact.
    // owner design log 2026-11-19: a designer drew A "Marked proof"
    // (recommended), B "Specimen cabinet" and C "Ship log"; none was taken as
    // drawn; the owner's reaction to Hairline UI became Range.
    const OTHER_DIRECTIONS = ["Marked proof", "Specimen cabinet", "Ship log"];
    expect(OTHER_DIRECTIONS).toHaveLength(3);
    mentions("The three directions and why the owner picked Range", [
      "Range",
      ...OTHER_DIRECTIONS,
      "did not take any of them as drawn",
      "actually not bad, especially their light-dark transition",
      // The recorded reason: the owner's words in stickies.json, range-intro.
      "We need to convince people we can do ANYTHING",
      "proof of that",
    ]);
    const stickies = JSON.parse(
      readFileSync(path.join(ROOT, "docs/boards/stickies.json"), "utf8")
    ) as { notes: Record<string, { text: string }> };
    const intro = stickies.notes["range-intro"].text;
    expect(intro).toContain("We need to convince people we can do ANYTHING");
    expect(intro).toContain("The portfolio page will be our proof of that");
    expect(intro).toContain(
      "hairline ui is actually not bad, especially their light-dark transition"
    );

    mentions("The plates and the honest lab demos", [
      "Dashboards",
      "Finance",
      "Mobile",
      "AI features",
      "3D and motion",
      "Sites",
      "Testing",
      "Lab demo",
      "habit tracker",
      "reply helper",
      "CSS",
      "made-up",
      "Nobody's hired us for one of these yet",
    ]);

    // Source for each demo figure in the plates section, from the committed
    // synthetic fixtures (each marked synthetic: made-up data).
    const numberWord: Record<number, string> = { 4: "four", 6: "six" };
    const plates = section("The plates and the honest lab demos");
    const facts: {
      claim: string;
      source: string;
      value: number;
      phrase: string;
    }[] = [
      {
        claim: "day feed entries",
        source: "components/range/fragments/central-command/fixture.ts FEED",
        value: FEED.length,
        phrase: "day feed with six made-up entries",
      },
      {
        claim: "day feed entries on a phone",
        source:
          "components/range/fragments/central-command/fixture.ts PHONE_FEED",
        value: PHONE_FEED.length,
        phrase: "four of them on a phone",
      },
      {
        claim: "ledger bills",
        source: "components/range/fragments/tallyandtrace/fixture.ts BILLS",
        value: BILLS.length,
        phrase: "six made-up bills",
      },
      {
        claim: "route checks",
        source: "components/range/fragments/route-checks/fixture.ts ROUTES",
        value: ROUTES.length,
        phrase: "table of six routes",
      },
      {
        claim: "route checks on a phone",
        source:
          "components/range/fragments/route-checks/fixture.ts PHONE_ROUTES",
        value: PHONE_ROUTES.length,
        phrase: "four routes on a phone",
      },
    ];
    for (const f of facts) {
      expect(numberWord[f.value], `${f.claim}: ${f.source}`).toBeDefined();
      expect(
        f.phrase.includes(numberWord[f.value]),
        `${f.claim} must read ${numberWord[f.value]} (${f.source})`
      ).toBe(true);
      expect(plates, `${f.claim} (${f.source})`).toContain(f.phrase);
    }
    expect(STEP_MS).toBe(70); // not quoted in the post; kept for the record

    mentions("Motion with reduced-motion fallbacks", [
      /reduce motion/,
      /0\.9 seconds/,
      /0\.56 seconds/,
      /nothing starts by itself/,
      /instant/,
    ]);

    mentions("The two of us and Holly", [
      "The two of us",
      "Holly",
      "Chief Morale Officer",
      "Sprint planning. Holly abstained.",
      "Holly ate this page",
      "Christine",
    ]);

    mentions("How posts get written now: the photo script and the skill", [
      /originals are never copied/,
      /pre-flight/i,
      /voice guide/,
      /never merges/,
    ]);

    // The proof section names each check and its result. The Lighthouse
    // values are read from the committed measurement files.
    const proof = section("How each change was proved");
    mentions("How each change was proved", [
      /design system/,
      /Lighthouse/,
      /register of accepted differences/,
      /zero network requests/,
      /metadata check/,
    ]);
    const lighthouse = (file: string) =>
      (
        JSON.parse(readFileSync(path.join(ROOT, file), "utf8")) as {
          median: { perf: number; a11y: number };
        }
      ).median;
    const home = lighthouse("docs/perf/prv-2.json");
    expect(proof).toContain(`performance score of ${home.perf}`);
    expect(proof).toContain(`accessibility score of ${home.a11y}`);
    const opener = lighthouse("docs/perf/prv-5.json");
    expect(proof).toContain(`scored ${opener.perf} and ${opener.a11y}`);

    // The numbers (amended AC4, 2026-12-08): before-and-after pairs for the
    // same measure, each value copied from a committed field. Measurements are
    // labelled real; demo-fixture values stay labelled made up. The gate holds
    // until PRV-18 commits docs/perf/after.json.
    interface At {
      file: string;
      field: string[];
    }
    interface Pair {
      /** The phrase the numbers section uses for this measure. */
      measure: string;
      madeUp: boolean;
      /** A pair that must appear; an optional pair is checked when both files exist. */
      required: boolean;
      before: At;
      after: At;
    }
    const BASELINE = "e2e/fixtures/perf-baseline.json";
    const AFTER = "docs/perf/after.json";
    // Pre-wired. To fill: write each pair's "Before" and "After" values into
    // the numbers section. The after.json field paths assume the shape
    // { routes: { "/": { median: { perf, a11y } } } }; adjust them to what
    // PRV-18 commits. No before-measurement of Lighthouse is committed today,
    // so those two pairs are optional and name the file PRV-18 would add.
    const PAIRS: Pair[] = [
      {
        measure: "first-load JavaScript",
        madeUp: false,
        required: true,
        before: { file: BASELINE, field: ["original", "/"] },
        after: { file: BASELINE, field: ["current", "/"] },
      },
      {
        measure: "Lighthouse performance",
        madeUp: false,
        required: false,
        before: {
          file: "docs/perf/before.json",
          field: ["routes", "/", "median", "perf"],
        },
        after: { file: AFTER, field: ["routes", "/", "median", "perf"] },
      },
      {
        measure: "Lighthouse accessibility",
        madeUp: false,
        required: false,
        before: {
          file: "docs/perf/before.json",
          field: ["routes", "/", "median", "a11y"],
        },
        after: { file: AFTER, field: ["routes", "/", "median", "a11y"] },
      },
    ];
    expect(
      existsSync(path.join(ROOT, AFTER)),
      `${AFTER} does not exist yet: the numbers wait on the final measurements`
    ).toBe(true);
    const numbers = section("Before and after numbers");
    const read = (at: At) => {
      let v: unknown = JSON.parse(
        readFileSync(path.join(ROOT, at.file), "utf8")
      );
      for (const key of at.field) v = (v as Record<string, unknown>)[key];
      expect(
        Number.isFinite(Number(v)),
        `${at.file} ${at.field.join(".")}`
      ).toBe(true);
      return Number(v).toLocaleString("en-US");
    };
    let checked = 0;
    for (const pair of PAIRS) {
      const present = [pair.before, pair.after].every((at) =>
        existsSync(path.join(ROOT, at.file))
      );
      if (!pair.required && !present) continue;
      checked += 1;
      expect(numbers, pair.measure).toContain(pair.measure);
      expect(numbers, pair.measure).toMatch(/Before/);
      expect(numbers, pair.measure).toMatch(/After/);
      expect(numbers, `before ${pair.before.file}`).toContain(
        read(pair.before)
      );
      expect(numbers, `after ${pair.after.file}`).toContain(read(pair.after));
      expect(numbers, pair.measure).toMatch(
        pair.madeUp ? /made[- ]up/i : /real measurement/i
      );
    }
    expect(checked, "no before-and-after pair checked").toBeGreaterThanOrEqual(
      1
    );
  });

  // -------------------------------------------------------------------------
  // AC5

  test("images safe", async () => {
    const files = existsSync(path.join(ROOT, PHOTO_DIR))
      ? readdirSync(path.join(ROOT, PHOTO_DIR), { recursive: true })
          .map(String)
          .sort()
      : [];
    const mdImages = source.match(/!\[[^\]]*\]\([^)]*\)/g) ?? [];
    const htmlImages = source.match(/<img\b[^>]*>/gi) ?? [];
    expect(mdImages.length + htmlImages.length, "raw images").toBe(0);
    const photos = source.match(/<Photo\b[^>]*>/g) ?? [];

    if (photos.length === 0) {
      expect(files, `${PHOTO_DIR} must hold no files`).toEqual([]);
      return;
    }

    // Every image has alt text and lives under the post's folder.
    const names = new Set<string>();
    for (const tag of photos) {
      const alt = /\balt="([^"]*)"/.exec(tag)?.[1] ?? "";
      expect(alt.trim().length, `alt text: ${tag}`).toBeGreaterThan(0);
      expect(alt).not.toMatch(/TODO/);
      const src = /\bsrc="([^"]*)"/.exec(tag)?.[1] ?? "";
      expect(src.startsWith(`/${PHOTO_DIR.replace(/^public\//, "")}/`)).toBe(
        true
      );
      const name = /^(.*)-\d+\.webp$/.exec(path.basename(src))?.[1];
      expect(name, `variant name: ${src}`).toBeTruthy();
      names.add(String(name));
    }

    // Each source is a final-pass after shot, and the shipped files are
    // exactly what `npm run photos` makes from those shots.
    const work = mkdtempSync(path.join(tmpdir(), "prv21-photos-"));
    try {
      const inputs: string[] = [];
      for (const name of names) {
        const shot = path.join("docs/perf/after", `${name}.png`);
        expect(existsSync(path.join(ROOT, shot)), `source shot ${shot}`).toBe(
          true
        );
        cpSync(path.join(ROOT, shot), path.join(work, `${name}.png`));
        inputs.push(`${name}.png`);
      }
      mkdirSync(path.join(work, "public", "blog"), { recursive: true });
      const err: string[] = [];
      const code = await runPhotos({
        cwd: work,
        args: [SLUG, ...inputs],
        out: () => undefined,
        err: (t) => err.push(t),
      });
      expect(code, err.join("\n")).toBe(0);
      const made = path.join(work, PHOTO_DIR);
      const expected = readdirSync(made, { recursive: true })
        .map(String)
        .sort();
      expect(files, "files under the post's folder").toEqual(expected);
      for (const f of expected) {
        expect(
          readFileSync(path.join(ROOT, PHOTO_DIR, f)).equals(
            readFileSync(path.join(made, f))
          ),
          `${f} differs from the generated variant`
        ).toBe(true);
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// AC6

const NO_PR =
  "no pull request range: PR_BASE_SHA and PR_HEAD_SHA are not set, so this is a push build with no PR to judge";

/** Exports `sha`, builds it and serves it on a free port, until `stop`. */
async function serveCommit(
  sha: string
): Promise<{ url: string; stop: () => void }> {
  const dir = mkdtempSync(path.join(tmpdir(), "prv21-base-"));
  const archive = spawnSync(
    "sh",
    ["-c", 'git archive "$SHA" | tar -x -C "$DIR"'],
    { cwd: ROOT, env: { ...process.env, SHA: sha, DIR: dir } }
  );
  if (archive.status !== 0) throw new Error(`cannot export ${sha}`);
  const linked = spawnSync("cp", [
    "-al",
    path.join(ROOT, "node_modules"),
    path.join(dir, "node_modules"),
  ]);
  if (linked.status !== 0) {
    rmSync(path.join(dir, "node_modules"), { recursive: true, force: true });
    cpSync(path.join(ROOT, "node_modules"), path.join(dir, "node_modules"), {
      recursive: true,
    });
  }
  const built = spawnSync("npm", ["run", "build"], {
    cwd: dir,
    encoding: "utf8",
    env: {
      ...process.env,
      NEXT_TELEMETRY_DISABLED: "1",
      RESEND_API_KEY: process.env.RESEND_API_KEY ?? "dummy-key-for-build",
    },
    timeout: 540_000,
  });
  if (built.status !== 0) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(
      `base build failed:\n${`${built.stdout}\n${built.stderr}`.slice(-3000)}`
    );
  }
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
  const stop = () => {
    server.kill();
    rmSync(dir, { recursive: true, force: true });
  };
  const url = `http://localhost:${port}`;
  const until = Date.now() + 60_000;
  for (;;) {
    try {
      if ((await fetch(url)).status < 500) break;
    } catch {
      // not up yet
    }
    if (Date.now() > until) {
      stop();
      throw new Error("base server did not start");
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return { url, stop };
}

const CHROME =
  '[data-board-section="chrome/header"], [data-board-section="chrome/footer"]';

/** A route's statuses (first response, each redirect hop, last), its shared navigation links and whether it links the new post. */
async function navOf(
  browser: import("@playwright/test").Browser,
  origin: string,
  route: string
) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    baseURL: origin,
  });
  try {
    const page = await context.newPage();
    await stubVercelInsights(page);
    const response = await page.goto(route);
    const statuses: number[] = [];
    for (
      let request = response?.request() ?? null;
      request;
      request = request.redirectedFrom()
    )
      statuses.unshift((await request.response())?.status() ?? 0);
    await page.waitForLoadState("networkidle");
    const links = await page
      .locator(`:is(${CHROME}) a[href]`)
      .evaluateAll((els) =>
        els.map((el) => {
          const u = new URL((el as HTMLAnchorElement).href);
          return u.origin === location.origin
            ? `${u.pathname}${u.search}${u.hash}`
            : u.href;
        })
      );
    const listsPost =
      (await page.locator(`a[href="/blog/${SLUG}"]`).count()) > 0;
    return { statuses, links: [...new Set(links)].sort(), listsPost };
  } finally {
    await context.close();
  }
}

/** Files outside this ticket's scope. */
function outsideScope(files: string[]): string[] {
  return files.filter(
    (f) =>
      f !== POST_FILE &&
      f !== SPEC_FILE &&
      f !== TICKET_FILE &&
      !f.startsWith(`${PHOTO_DIR}/`)
  );
}

test("changes stay within PRV-21 scope", async ({ browser }, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(1_800_000);

  // The allowlist, on samples, so a wrong rule fails even with no PR.
  expect(
    outsideScope([POST_FILE, SPEC_FILE, TICKET_FILE, `${PHOTO_DIR}/a-800.webp`])
  ).toEqual([]);
  expect(
    outsideScope(["package.json", "content/blog/other.mdx", "public/x.webp"])
  ).toHaveLength(3);

  // Resolve the PR from CI event metadata. A pull_request run without both
  // SHAs throws inside prRange, so it can never skip quietly.
  const range = prRange();
  test.skip(range === null, NO_PR);
  const { base, head } = range!;
  // A base that already holds this spec means a later PR: not this one's.
  const has = spawnSync("git", ["cat-file", "-e", `${base}:${SPEC_FILE}`], {
    cwd: ROOT,
  });
  test.skip(has.status === 0, `${base} already holds ${SPEC_FILE}`);

  const files = git(["diff", "--name-only", "--no-renames", base, head])
    .split("\n")
    .filter(Boolean);
  expect(outsideScope(files), "paths outside the PRV-21 scope").toEqual([]);
  expect(files).toContain(POST_FILE);

  // Every URL at the base keeps its status and its shared navigation. The
  // base must be buildable: failing to build it fails the test.
  const urls = (
    JSON.parse(git(["show", `${base}:e2e/fixtures/urls.json`])) as {
      urls: string[];
    }
  ).urls;
  expect(urls.length).toBeGreaterThan(0);
  const served = await serveCommit(base);
  try {
    const headURL = String(testInfo.project.use.baseURL);
    for (const route of urls) {
      const before = await navOf(browser, served.url, route);
      const after = await navOf(browser, headURL, route);
      expect(after.statuses, route).toEqual(before.statuses);
      expect(after.links, route).toEqual(before.links);
      // /blog/work and the Portfolio case list the new post. Other pages
      // (the home page's latest posts, say) may list it too; the ticket
      // pins only their status and shared navigation.
      expect(before.listsPost, `${route} at the base`).toBe(false);
      if (["/blog/work", "/work/portfolio-site"].includes(route))
        expect(after.listsPost, `${route} at the head`).toBe(true);
    }
  } finally {
    served.stop();
  }
});
