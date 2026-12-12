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
import { expect, type Page, type TestInfo } from "@playwright/test";
import matter from "gray-matter";
import remarkGfm from "remark-gfm";
import remarkMdx from "remark-mdx";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { postFrontmatterSchema } from "../lib/posts-schema";
import { runPhotos } from "../scripts/photos/cli";
import {
  FEED,
  PHONE_FEED,
} from "../components/range/fragments/central-command/fixture";
import { BILLS } from "../components/range/fragments/tallyandtrace/fixture";
import {
  PHONE_ROUTES,
  ROUTES,
} from "../components/range/fragments/route-checks/fixture";
import { DENYLIST } from "./support/denylist";
import { git, prRange, ROOT } from "./support/git";
import { stubVercelInsights } from "./support/page";
import { test } from "./support/test";

/**
 * PRV-21: the public post on the revamp. Modelled on blog-columnar-pad.spec.ts.
 * The post may touch only itself, its photos, this spec and (for the dated
 * amendment) its ticket file.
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

/** Ignores capitalization and trailing list punctuation. */
function normalise(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[\s.,:;!?]+$/, "");
}

const words = (text: string) => text.split(/\s+/).filter(Boolean).length;

/** The post as MDX syntax nodes, so every image form and link is seen. */
interface Node {
  type: string;
  name?: string | null;
  url?: string;
  attributes?: { type: string; name?: string; value?: unknown }[];
  children?: Node[];
}
function walk(node: Node, visit: (n: Node) => void): void {
  visit(node);
  for (const child of node.children ?? []) walk(child, visit);
}
function postNodes(): Node[] {
  const tree = unified()
    .use(remarkParse)
    .use(remarkMdx)
    .use(remarkGfm)
    .parse(content) as Node;
  const all: Node[] = [];
  walk(tree, (n) => all.push(n));
  return all;
}
const attr = (node: Node, name: string): string | undefined => {
  const found = node.attributes?.find((a) => a.name === name);
  return typeof found?.value === "string" ? found.value : undefined;
};

/** The rendered article's H2 sections: heading, visible text and links. */
interface Rendered {
  h2: string[];
  sections: Map<string, { text: string; hrefs: string[] }>;
  imgSrcs: string[];
}
async function renderPost(page: Page): Promise<Rendered> {
  await page.goto(`/blog/${SLUG}`);
  const article = page.locator('article[aria-labelledby="post-title"]');
  await expect(article).toBeVisible();
  const raw = await article.evaluate((el) => {
    const h2 = [...el.querySelectorAll("h2")].map((h) =>
      (h.textContent ?? "").trim()
    );
    const sections: { heading: string; text: string; hrefs: string[] }[] = [];
    let current: (typeof sections)[number] | null = null;
    for (const child of Array.from(el.children) as HTMLElement[]) {
      if (child.tagName === "H2") {
        current = {
          heading: (child.textContent ?? "").trim(),
          text: "",
          hrefs: [],
        };
        sections.push(current);
      } else if (current) {
        current.text += `\n${child.innerText}`;
        for (const a of Array.from(child.querySelectorAll("a[href]")))
          current.hrefs.push(a.getAttribute("href") ?? "");
      }
    }
    const imgSrcs = [...el.querySelectorAll("img")].map(
      (i) => i.getAttribute("src") ?? ""
    );
    return { h2, sections, imgSrcs };
  });
  return {
    h2: raw.h2,
    imgSrcs: raw.imgSrcs,
    sections: new Map(
      raw.sections.map((s) => [
        normalise(s.heading),
        { text: s.text, hrefs: s.hrefs },
      ])
    ),
  };
}

const readJson = (file: string) =>
  JSON.parse(readFileSync(path.join(ROOT, file), "utf8")) as unknown;
const fmt = (n: number) => n.toLocaleString("en-US");

test.describe("StudioSC revamp post", () => {
  // AC1
  test("frontmatter", () => {
    // The shared schema the site's loader uses: a missing or empty title or
    // description fails here, not only at build time.
    expect(postFrontmatterSchema.safeParse(data).error?.issues ?? []).toEqual(
      []
    );
    expect(
      postFrontmatterSchema.safeParse({ ...data, title: undefined }).success
    ).toBe(false);
    expect(
      postFrontmatterSchema.safeParse({ ...data, description: "  " }).success
    ).toBe(false);
    expect(data.author).toBe("Seth");
    expect(data.category).toBe("work");
    expect(data.projectSlug).toBe("portfolio-site");
    expect(
      existsSync(path.join(ROOT, "content", "projects", "portfolio-site.mdx"))
    ).toBe(true);
  });

  // AC2
  test("builds and is listed", async ({ page, request }, testInfo) => {
    chromiumOnly(testInfo);
    const res = await request.get(`/blog/${SLUG}`);
    expect(res.status()).toBe(200);

    await page.goto(`/blog/${SLUG}`);
    await expect(
      page.getByRole("heading", { level: 1, name: String(data.title) })
    ).toBeVisible();

    // /blog/work, with "This site" selected: the filtered list holds the post.
    await page.goto("/blog/work");
    const group = page
      .locator('[role="group"]')
      .filter({
        has: page.getByRole("button", { name: "This site", exact: true }),
      })
      .first();
    const button = group.getByRole("button", {
      name: "This site",
      exact: true,
    });
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("[aria-live]").first()).toHaveText(
      /^\d+ of \d+ posts$/
    );
    await expect(page.locator(`a[href="/blog/${SLUG}"]`).first()).toBeVisible();

    // The Portfolio case lists it too.
    await page.goto("/work/portfolio-site");
    await expect(page.locator(`a[href="/blog/${SLUG}"]`).first()).toBeVisible();
  });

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

  // AC4
  test("covers the story", async ({ page }, testInfo) => {
    chromiumOnly(testInfo);
    // Placeholders never ship.
    expect(source, "a TODO placeholder is still in the post").not.toMatch(
      /TODO/
    );

    const rendered = await renderPost(page);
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
    // The visible H2s, in order, are the eight entries and nothing else.
    expect(rendered.h2.map(normalise)).toEqual(required.map(normalise));
    for (const heading of required) {
      const body = rendered.sections.get(normalise(heading));
      expect(body, `missing H2: ${heading}`).toBeDefined();
      expect(
        words(body?.text ?? ""),
        `${heading} too short`
      ).toBeGreaterThanOrEqual(40);
    }
    const text = (heading: string) =>
      (rendered.sections.get(normalise(heading))?.text ?? "").replace(
        /\s+/g,
        " "
      );
    const mentions = (heading: string, subjects: (string | RegExp)[]) => {
      const body = text(heading);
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
      /listed pages and one missing-page example/,
      /leaves the text of articles out/,
    ]);

    // The directions. Range is recorded on the boards
    // (docs/boards/stickies.json, note range-intro). The three drawn
    // directions are not in the repository: they are an owner-provided fact.
    // owner design log 2026-11-19: a designer drew A "Marked proof"
    // (recommended), B "Specimen cabinet" and C "Ship log"; none was taken as
    // drawn; the owner's reaction to Hairline UI became Range.
    const DRAWN_DIRECTIONS = ["Marked proof", "Specimen cabinet", "Ship log"];
    expect(DRAWN_DIRECTIONS).toHaveLength(3);
    mentions("The three directions and why the owner picked Range", [
      "Range",
      ...DRAWN_DIRECTIONS,
      "did not take any of them as drawn",
      "actually not bad, especially their light-dark transition",
      // The recorded reason: the owner's words in stickies.json, range-intro.
      "We need to convince people we can do ANYTHING",
      "proof of that",
    ]);
    const stickies = readJson("docs/boards/stickies.json") as {
      notes: Record<string, { text: string }>;
    };
    const intro = stickies.notes["range-intro"].text;
    expect(intro).toContain("We need to convince people we can do ANYTHING");
    expect(intro).toContain("The portfolio page will be our proof of that");
    expect(intro).toContain(
      "hairline ui is actually not bad, especially their light-dark transition"
    );

    const plates = "The plates and the honest lab demos";
    mentions(plates, [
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
      "each of the three lab demos only loads the first time someone picks its plate",
      "The plates for real work are part of the page itself",
      "An estimate on the board puts one common 3D library at about 150 kilobytes",
    ]);

    // Each demo figure in the plates section, from the committed synthetic
    // fixtures (each marked synthetic: made-up data).
    const numberWord: Record<number, string> = { 4: "four", 6: "six" };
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
      expect(text(plates), `${f.claim} (${f.source})`).toContain(f.phrase);
    }

    mentions("Motion with reduced-motion fallbacks", [
      /reduce motion/,
      /0\.9 seconds/,
      /0\.56 seconds/,
      /nothing starts by itself, with two small exceptions/,
      /Holly wiggles and twitches her ears once when it loads/,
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

    // The proof section names each check and its result. The earlier-stage
    // Lighthouse values are read from the committed measurement files.
    const proofHeading = "How each change was proved";
    const proof = text(proofHeading);
    mentions(proofHeading, [
      /If either one drifts from the other, the test fails/,
      /Both of these are earlier stages, not the final result/,
      /A difference fails the check unless it is in a register of accepted differences/,
      /the row stops counting and the normal comparison runs again/,
      /drafting a reply makes zero network requests/,
      /each must still answer, or redirect to a page that does/,
      /fails any file that carries some/,
    ]);
    const median = (file: string) =>
      (readJson(file) as { median: { perf: number; a11y: number } }).median;
    const early = median("docs/perf/prv-2.json");
    expect(proof).toContain(
      `the home page scored ${early.perf} for performance and ${early.a11y} for accessibility`
    );
    const opener = median("docs/perf/prv-5.json");
    expect(proof).toContain(`scored ${opener.perf} and ${opener.a11y}`);

    // The numbers. Each published value is bound to its labelled measurement.
    // First-load JavaScript is the one pair (no Lighthouse before-measurement
    // is committed); the Lighthouse medians are single real measurements.
    const BASELINE = "e2e/fixtures/perf-baseline.json";
    const AFTER = "docs/perf/after.json";
    expect(
      existsSync(path.join(ROOT, AFTER)),
      `${AFTER} does not exist yet: the numbers wait on the final measurements`
    ).toBe(true);
    const numbersHeading = "Before and after numbers";
    const numbers = text(numbersHeading);
    const baseline = readJson(BASELINE) as {
      original: Record<string, number>;
      current: Record<string, number>;
    };
    const before = baseline.original["/"];
    const after = baseline.current["/"];
    expect(numbers).toMatch(new RegExp(`Before: ${fmt(before)} bytes\\.`));
    expect(numbers).toMatch(new RegExp(`After: ${fmt(after)} bytes\\.`));
    // The percentage is computed from the two fields, not typed twice.
    const drop = (((before - after) / before) * 100).toFixed(1);
    expect(numbers).toContain(`The drop is ${drop} per cent.`);
    expect(numbers).toMatch(/real measurements/);
    const lighthouse = (
      readJson(AFTER) as {
        routes: Record<
          string,
          {
            runs: { perf: number; a11y: number }[];
            median: { perf: number; a11y: number };
          }
        >;
      }
    ).routes["/"];
    expect(numbers).toContain(
      `the home page scored ${lighthouse.median.perf} for performance and ${lighthouse.median.a11y} for accessibility`
    );
    // Its three runs: one low run and two equal runs, as the post says.
    const perfRuns = lighthouse.runs.map((r) => r.perf).sort((a, b) => a - b);
    expect(perfRuns).toHaveLength(3);
    expect(perfRuns[1]).toBe(perfRuns[2]);
    expect(numbers).toContain(
      `One of the three runs scored ${perfRuns[0]} for performance, and the other two scored ${perfRuns[1]}.`
    );
    expect(lighthouse.runs.map((r) => r.a11y)).toEqual([
      lighthouse.median.a11y,
      lighthouse.median.a11y,
      lighthouse.median.a11y,
    ]);
    // The source links the post invites readers to check.
    const hrefs = rendered.sections.get(normalise(numbersHeading))?.hrefs ?? [];
    const REPO = "https://github.com/StudioSC-dev/studiosc-portfolio/blob/main";
    expect(hrefs).toContain(`${REPO}/${BASELINE}`);
    expect(hrefs).toContain(`${REPO}/${AFTER}`);
  });

  // AC5
  test("images safe", async ({ page }, testInfo) => {
    chromiumOnly(testInfo);
    const files = existsSync(path.join(ROOT, PHOTO_DIR))
      ? readdirSync(path.join(ROOT, PHOTO_DIR), { recursive: true })
          .map(String)
          .sort()
      : [];
    // Every image form, from the MDX syntax tree: inline and reference-style
    // Markdown images and raw img tags are all refused. Only <Photo> may
    // carry an image, and it must be a generated PRV-18 after-shot variant.
    const nodes = postNodes();
    const rawImages = nodes.filter(
      (n) =>
        n.type === "image" ||
        n.type === "imageReference" ||
        ((n.type === "mdxJsxFlowElement" || n.type === "mdxJsxTextElement") &&
          (n.name ?? "").toLowerCase() === "img")
    );
    expect(rawImages, "Markdown or raw images").toHaveLength(0);
    const photos = nodes.filter(
      (n) =>
        (n.type === "mdxJsxFlowElement" || n.type === "mdxJsxTextElement") &&
        n.name === "Photo"
    );
    const rendered = await renderPost(page);

    if (photos.length === 0) {
      expect(files, `${PHOTO_DIR} must hold no files`).toEqual([]);
      expect(rendered.imgSrcs, "rendered images").toEqual([]);
      return;
    }

    // Every image has alt text and lives under the post's folder.
    const names = new Set<string>();
    for (const node of photos) {
      const alt = attr(node, "alt") ?? "";
      expect(alt.trim().length, "alt text").toBeGreaterThan(0);
      expect(alt).not.toMatch(/TODO/);
      const src = attr(node, "src") ?? "";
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

const AREAS = {
  header: '[data-board-section="chrome/header"]',
  footer: '[data-board-section="chrome/footer"]',
} as const;

/**
 * A route's statuses (first response, each redirect hop, last), the links of
 * each navigation area on its own (label and destination, in order, every
 * occurrence kept) and whether it links the new post.
 */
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
    const links: Record<keyof typeof AREAS, string[]> = {
      header: [],
      footer: [],
    };
    for (const [area, selector] of Object.entries(AREAS) as [
      keyof typeof AREAS,
      string,
    ][]) {
      links[area] = await page
        .locator(`${selector} a[href]`)
        .evaluateAll((els) =>
          els.map((el) => {
            const a = el as HTMLAnchorElement;
            const u = new URL(a.href);
            const to =
              u.origin === location.origin
                ? `${u.pathname}${u.search}${u.hash}`
                : u.href;
            return `${(a.textContent ?? "").trim()} -> ${to}`;
          })
        );
    }
    const listsPost =
      (await page.locator(`a[href="/blog/${SLUG}"]`).count()) > 0;
    return { statuses, links, listsPost };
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

  // Three dots: the diff from the merge base of the two, so what arrived on
  // the base after this branch left it (another ticket's files) is never
  // blamed on this PR, whether the head is the branch or a merge of the base.
  const files = git([
    "diff",
    "--name-only",
    "--no-renames",
    `${base}...${head}`,
  ])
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
      // Each area is compared on its own, so a link removed from one area
      // cannot hide behind the same destination in the other.
      expect(before.links.header.length, `${route} header`).toBeGreaterThan(0);
      expect(before.links.footer.length, `${route} footer`).toBeGreaterThan(0);
      expect(after.links.header, `${route} header`).toEqual(
        before.links.header
      );
      expect(after.links.footer, `${route} footer`).toEqual(
        before.links.footer
      );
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
