import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  expect,
  type Browser,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { test } from "./support/test";
import matter from "gray-matter";
import { splitBody } from "../components/case/body";
import { BOARD_COPY } from "../components/case/board-copy";
import { neighbours, PROJECT_ORDER } from "../components/case/order";
import { writingAbout } from "../components/case/posts";
import { getProject, getProjects } from "../lib/mdx";
import { STATUSES } from "../lib/statuses";
import { checkSite } from "../scripts/boards/check";
import {
  cappedContent,
  describe as describeFailure,
} from "../scripts/boards/compare";
import { parseDeviations, type Sections } from "../scripts/boards/model";
import { rowStates } from "../scripts/boards/plan";
import type { BlogPost, ProjectImage, ProjectShot } from "../types";
import {
  servesSource,
  walkDifferences,
  type Walk,
} from "./fixtures/case-template/helpers";
import {
  BAD_CATEGORIES,
  BAD_FIXTURES,
  caseFile,
  image,
  shot,
} from "./fixtures/case-template/fixtures";
import { changedByPr, git, prRange, ROOT, type PrRange } from "./support/git";
import { stubVercelInsights } from "./support/page";
import {
  BUDGET_ROUTES,
  baselineProblems,
  firstLoadJs,
  recordCeiling,
} from "./support/perf";

/**
 * PRV-12: the case-study template. Boards: pages-case-desktop and
 * pages-case-phone, drawn with Tally & Trace.
 */

const SIZES = {
  1440: { width: 1440, height: 900 },
  390: { width: 390, height: 844 },
} as const;
type Width = keyof typeof SIZES;
const WIDTHS = [1440, 390] as const;

const SPEC_FILE = "e2e/case-template.spec.ts";
const BASELINE = "e2e/fixtures/perf-baseline.json";
const SECTIONS = "docs/boards/sections.json";
const MERGED = "docs/boards/merged.json";
const DEVIATIONS = "docs/boards/deviations.md";
const NO_PR =
  "PR_BASE_SHA and PR_HEAD_SHA are not both set, so there is no explicit PR range to judge";

/**
 * The PR range only when it is named: both PR_BASE_SHA and PR_HEAD_SHA set.
 * A local run without them would guess a base from origin/main, which is not
 * the PR's base on a stacked branch, so the checks that judge a PR's own
 * changes do not run on a guess.
 */
function explicitRange(): PrRange | null {
  const named = (name: string) => Boolean(process.env[name]?.trim());
  if (!named("PR_BASE_SHA") || !named("PR_HEAD_SHA")) return null;
  return prRange();
}
const SLUGS = [...PROJECT_ORDER];
const PRV12_ROWS = [
  "case/title",
  "case/why",
  "case/who",
  "case/does",
  "case/stack",
  "case/posts",
  "case/more",
  "case/contact",
];

const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const norm = (s: string) => s.replace(/\s+/g, " ").trim();

function chromiumOnly(testInfo: TestInfo) {
  test.skip(
    testInfo.project.name !== "chromium",
    "the case template is checked once, in Chromium, at the two board widths"
  );
}

async function open(page: Page, route: string, width: Width, origin = "") {
  await page.setViewportSize(SIZES[width]);
  await stubVercelInsights(page);
  const response = await page.goto(`${origin}${route}`);
  expect(response?.status(), route).toBe(200);
  await expect(page.locator("h1")).toHaveCount(1);
}

// ---------------------------------------------------------------------------
// What the shipped files and the boards say.

interface Case {
  slug: string;
  front: Record<string, unknown>;
  body: string;
}

const cases = (): Case[] =>
  SLUGS.map((slug) => {
    const { data, content } = matter(read(`content/projects/${slug}.mdx`));
    return { slug, front: data, body: content };
  });

/** Markdown reduced to the words a reader sees. */
const plain = (md: string) =>
  norm(
    md
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/(\*\*|__|`)/g, "")
      .replace(/(^|[\s(])_([^_]+)_(?=[\s):.,]|$)/g, "$1$2")
  );

/** The `## ` sections of a body as heading and text. */
function sectionsOf(body: string): { heading: string; text: string }[] {
  return body
    .split(/^## /m)
    .slice(1)
    .map((chunk) => {
      const [heading, ...rest] = chunk.split("\n");
      return { heading: heading.trim(), text: rest.join("\n").trim() };
    });
}

const bullets = (text: string) =>
  text
    .split("\n")
    .filter((l) => /^- /.test(l))
    .map((l) => l.slice(2));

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
const started = (date: string) =>
  `${MONTHS[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`;
const andList = (items: string[]) =>
  items.length < 2
    ? items.join("")
    : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

const decode = (s: string) =>
  s
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");

/** The board's `<main>`, from the committed export. */
function board(width: Width): string {
  const html = read(
    `docs/boards/pages-case-${width === 1440 ? "desktop" : "phone"}.dc.html`
  );
  return html.slice(html.indexOf("<main"), html.indexOf("</main>"));
}

/** The part of the board from a section's marker to the section's end. */
const boardSection = (html: string, marker: string) => {
  const from = html.indexOf(marker);
  expect(from, marker).toBeGreaterThan(-1);
  return html.slice(from, html.indexOf("</section>", from));
};

const boardTags = (html: string, tag: string) =>
  [...html.matchAll(new RegExp(`<${tag}[ >][\\s\\S]*?</${tag}>`, "g"))].map(
    (m) => norm(decode(m[0]))
  );

// ---------------------------------------------------------------------------
// Fixtures served by a site of their own. A case that no build knows is
// rendered on request, from the file written here. The site is a copy of the
// working tree, built once and served on a free port, so the fixture files
// never enter the checkout that other tests (the heading guard, the loader
// checks) list and read while they run.

const FIXTURE_PREFIX = "zz-case-";

interface Site {
  dir: string;
  url: string;
  stop: () => void;
}

let sitePromise: Promise<Site> | null = null;

/** The fixture site, started on first use and stopped after this file. */
function fixtureSite(): Promise<Site> {
  if (!sitePromise) {
    const dir = copyRepo("site");
    // Files under public/ are known when the server starts, so a case's own
    // screenshots are placed before the build.
    for (const file of ["lead", "one"])
      writePublic(dir, `work/${FIXTURE_PREFIX}own-files/${file}.webp`, WEBP);
    sitePromise = startSite(dir, "fixture site");
  }
  return sitePromise;
}

test.afterAll(async () => {
  const started = sitePromise;
  sitePromise = null;
  if (started) (await started).stop();
});

// This file's tests run in order in one worker, so they share the one site.
test.describe.configure({ mode: "default" });

function writeFixture(
  site: Site,
  dir: "projects" | "blog",
  name: string,
  content: string
) {
  writeFileSync(
    path.join(site.dir, "content", dir, `${FIXTURE_PREFIX}${name}.mdx`),
    content
  );
}

function writePublic(dir: string, rel: string, bytes: Buffer) {
  const file = path.join(dir, "public", rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, bytes);
}

const slugOf = (name: string) => `${FIXTURE_PREFIX}${name}`;

const blogFile = (front: Record<string, unknown>) =>
  matter.stringify("A fixture post.\n", {
    description: "A fixture post.",
    author: "StudioSC",
    ...front,
  });

/**
 * The post categories the active loader accepts: PRV-14's `lib/posts-schema.ts`
 * once it is in the tree, the `technical` and `non-technical` pair before.
 * Live fixtures take their categories from here, so they stay valid when the
 * schema changes; a life post carries the cover that schema requires.
 */
async function postCategories(): Promise<{
  work: string;
  life: string;
  lifeExtra: (slug: string) => Record<string, unknown>;
}> {
  const schema = path.join(ROOT, "lib/posts-schema.ts");
  if (!existsSync(schema))
    return { work: "technical", life: "non-technical", lifeExtra: () => ({}) };
  const { POST_CATEGORIES } = (await import(schema)) as {
    POST_CATEGORIES: readonly string[];
  };
  const work = POST_CATEGORIES.find((c) => c === "work") ?? POST_CATEGORIES[0];
  const life = POST_CATEGORIES.find((c) => c !== work) ?? work;
  return {
    work,
    life,
    lifeExtra: (slug) => ({
      cover: {
        src: `/blog/${slug}/cover-640.webp`,
        width: 640,
        height: 427,
        alt: "A fixture cover",
      },
    }),
  };
}

// ---------------------------------------------------------------------------
// AC1

const title = (page: Page) => page.locator('[data-board-section="case/title"]');
const section = (page: Page, id: string) =>
  page.locator(`[data-board-section="case/${id}"]`);

test("sections as drawn", async ({ page }, testInfo) => {
  chromiumOnly(testInfo);
  for (const width of WIDTHS) {
    await open(page, "/work/tallyandtrace", width);
    const html = board(width);

    // Section order: the board's, with the contact call at 1440 only.
    const order = await page
      .locator('[data-board-section^="case/"]')
      .evaluateAll((els) =>
        els.map((el) => el.getAttribute("data-board-section"))
      );
    const drawn = [
      "title",
      "lead",
      "why",
      "who",
      "does",
      "shots",
      "stack",
      "posts",
      "more",
      "contact",
    ].map((id) => `case/${id}`);
    expect(order, `${width} order`).toEqual(drawn);

    // Headings: the board's, in order.
    const headings = await page
      .locator("main h1, main h2")
      .evaluateAll((els) =>
        els
          .filter((el) => (el as HTMLElement).offsetParent !== null)
          .map((el) => (el.textContent ?? "").replace(/\s+/g, " ").trim())
      );
    const boardHeadings = boardTags(html, "h[12]");
    expect(headings, `${width} headings`).toEqual(boardHeadings);

    // Copy: Why, the two lists, What it does and Stack.
    const texts = (id: string, tag: string) =>
      section(page, id)
        .locator(tag)
        .evaluateAll((els) =>
          els.map((el) => (el.textContent ?? "").replace(/\s+/g, " ").trim())
        );
    expect(await texts("why", "p")).toEqual(
      boardTags(boardSection(html, 'aria-labelledby="why-title"'), "p")
    );
    const who = boardSection(html, 'aria-label="Who did what"');
    expect(await texts("who", "li")).toEqual(boardTags(who, "li"));
    expect(await texts("who", "h2")).toEqual(boardTags(who, "h2").map(norm));
    const does = boardSection(html, 'aria-labelledby="does-title"');
    expect(await texts("does", "dt")).toEqual(boardTags(does, "dt"));
    expect(await texts("does", "dd")).toEqual(boardTags(does, "dd"));
    const stack = boardSection(html, 'aria-labelledby="stack-title"');
    expect(await texts("stack", "dt")).toEqual(boardTags(stack, "dt"));
    expect(await texts("stack", "dd")).toEqual(boardTags(stack, "dd"));

    // The contact call: at 1440 with its action to /contact, absent at 390.
    const contact = section(page, "contact");
    if (width === 1440) {
      await expect(contact).toBeVisible();
      await expect(
        contact.getByRole("heading", {
          name: "Got something you want built? Or broken?",
        })
      ).toBeVisible();
      await expect(
        contact.getByRole("link", { name: "Start a project" })
      ).toHaveAttribute("href", "/contact");
    } else {
      await expect(contact).toBeHidden();
      await expect(
        page.getByRole("heading", { name: /Got something you want built/ })
      ).toBeHidden();
    }
  }

  // The other three cases use their own MDX for each mapped section.
  await page.setViewportSize(SIZES[1440]);
  for (const c of cases().filter((x) => x.slug !== "tallyandtrace")) {
    await open(page, `/work/${c.slug}`, 1440);
    const parts = sectionsOf(c.body);
    const find = (re: RegExp) => parts.find((p) => re.test(p.heading));
    const why = find(/^Project Overview$/)!;
    expect(
      norm(await section(page, "why").locator("p").first().innerText())
    ).toBe(plain(why.text.split("\n\n")[0]));
    const build = find(/^The Build/);
    const brk = find(/^The Break/);
    const items = await section(page, "who").locator("li").allInnerTexts();
    expect(items.map(norm)).toEqual(
      [
        ...(build ? bullets(build.text) : []),
        ...(brk ? bullets(brk.text) : []),
      ].map(plain)
    );
    await expect(
      section(page, "who").getByRole("heading", { name: "What Seth built" })
    ).toHaveCount(build ? 1 : 0);
    await expect(
      section(page, "who").getByRole("heading", {
        name: "What Christine broke",
      })
    ).toHaveCount(brk ? 1 : 0);
    // Features, or Planned Features on Fitness Rival.
    const features = find(/^(Planned )?Features$/)!;
    const pairs = bullets(features.text).map((b) => {
      const m = /^\*\*(.+?)\*\*:\s*(.*)$/.exec(b)!;
      return [plain(m[1]), plain(m[2])];
    });
    expect(await section(page, "does").locator("dt").allInnerTexts()).toEqual(
      pairs.map((p) => p[0])
    );
    expect(await section(page, "does").locator("dd").allInnerTexts()).toEqual(
      pairs.map((p) => p[1])
    );
    // Stack, where the file has a Tech Stack.
    const stack = find(/^Tech Stack$/);
    if (stack) {
      const rows = bullets(stack.text).map((b) => {
        const m = /^\*\*(.+?)\*\*:\s*(.*)$/.exec(b)!;
        return [plain(m[1]), plain(m[2])];
      });
      expect(
        await section(page, "stack").locator("dt").allInnerTexts()
      ).toEqual(rows.map((r) => r[0]));
      expect(
        (await section(page, "stack").locator("dd").allInnerTexts()).map(norm)
      ).toEqual(rows.map((r) => r[1]));
    } else {
      await expect(section(page, "stack")).toHaveCount(0);
    }
    // Every other section of the file follows, under its own heading.
    const mapped =
      /^(Project Overview|The Build.*|The Break.*|Features|Planned Features|Tech Stack|Screenshots)$/;
    for (const part of parts.filter((p) => !mapped.test(p.heading)))
      await expect(
        page.locator("main h2", { hasText: part.heading }),
        `${c.slug}: ${part.heading}`
      ).toHaveCount(1);
  }
});

// ---------------------------------------------------------------------------
// AC2

interface Facts {
  label: string;
  h1: string;
  description: string;
  credit: string;
  creditLinks: string[];
  back: string | null;
  open: string | null;
  code: string | null;
  dl: Record<string, string>;
}

async function facts(page: Page): Promise<Facts> {
  const head = title(page);
  const dl = await head.locator("dl").evaluate((el) => {
    const out: Record<string, string> = {};
    for (const dt of el.querySelectorAll("dt"))
      out[(dt.textContent ?? "").trim()] = (
        dt.nextElementSibling?.textContent ?? ""
      ).trim();
    return out;
  });
  const hrefOf = async (l: Locator) =>
    (await l.count()) ? await l.first().getAttribute("href") : null;
  const credit = head.locator("p", { has: page.locator('a[href="/seth"]') });
  return {
    label: norm(
      await head.getByText("Case study", { exact: true }).innerText()
    ),
    h1: norm(await head.locator("h1").innerText()),
    description: norm(await head.locator("p").first().innerText()),
    credit: norm(await credit.innerText()),
    creditLinks: await credit
      .locator("a")
      .evaluateAll((els) =>
        els.map((el) => `${el.textContent}>${el.getAttribute("href")}`)
      ),
    back: await hrefOf(head.getByRole("link", { name: "Every project" })),
    open: await hrefOf(head.getByRole("link", { name: /^Open / })),
    code: await hrefOf(head.getByRole("link", { name: "Code on GitHub" })),
    dl,
  };
}

test("header facts", async ({ page }, testInfo) => {
  chromiumOnly(testInfo);
  for (const width of WIDTHS) {
    for (const c of cases()) {
      await open(page, `/work/${c.slug}`, width);
      const got = await facts(page);
      const front = c.front as {
        title: string;
        description: string;
        status: keyof typeof STATUSES;
        date: string;
        builtWith: string[];
        runsOn?: string[];
        liveUrl?: string;
        githubUrl?: string;
      };
      const where = `${c.slug} at ${width}`;
      const copy = BOARD_COPY[c.slug];
      expect(got.label, where).toBe("Case study");
      expect(got.h1, where).toBe(copy?.title ?? front.title);
      expect(got.description, where).toBe(
        copy?.description ?? front.description
      );
      expect(got.credit, where).toBe("Built by Seth · Tested by Christine");
      expect(got.back, where).toBe("/work");
      expect(got.open, where).toBe(front.liveUrl ?? null);
      expect(got.code, where).toBe(front.githubUrl ?? null);
      expect(got.dl, where).toEqual({
        Status: STATUSES[front.status].plateLabel,
        Started: started(front.date),
        Stack: andList(front.builtWith),
        "Runs on": front.runsOn ? andList(front.runsOn) : "Not specified",
      });
      // The old back link and the old tag list are gone.
      const text = norm(await page.locator("main").innerText());
      expect(text.toLowerCase(), where).not.toContain("back to work");
      const tags = (c.front.tags as string[]).join(" · ");
      expect(text, where).not.toContain(tags);
    }
  }

  // The runs-on documentation per case, and Open and Code only with a URL.
  const runsOn = Object.fromEntries(
    cases().map((c) => [
      c.slug,
      (c.front.runsOn as string[] | undefined) ?? null,
    ])
  );
  expect(runsOn).toEqual({
    tallyandtrace: ["Render", "Supabase"],
    "central-command": ["Cloudflare Pages", "Cloudflare Workers"],
    "portfolio-site": ["Vercel"],
    "fitness-rival": null,
  });

  // Fixtures: a live URL alone, a repository alone, neither; one, two and
  // three places to run.
  const matrix: {
    name: string;
    front: Record<string, unknown>;
    runs: string;
  }[] = [
    {
      name: "live-only",
      front: { liveUrl: "https://example.com/live", runsOn: ["Alpha"] },
      runs: "Alpha",
    },
    {
      name: "code-only",
      front: {
        githubUrl: "https://github.com/StudioSC-dev/fixture",
        runsOn: ["Alpha", "Beta"],
      },
      runs: "Alpha and Beta",
    },
    {
      name: "neither",
      front: { runsOn: ["Alpha", "Beta", "Gamma"] },
      runs: "Alpha, Beta and Gamma",
    },
    { name: "undocumented", front: {}, runs: "Not specified" },
  ];
  test.setTimeout(900_000);
  const site = await fixtureSite();
  for (const m of matrix)
    writeFixture(site, "projects", m.name, caseFile(m.front));
  for (const m of matrix) {
    await open(page, `/work/${slugOf(m.name)}`, 1440, site.url);
    const got = await facts(page);
    expect(got.open, m.name).toBe((m.front.liveUrl as string) ?? null);
    expect(got.code, m.name).toBe((m.front.githubUrl as string) ?? null);
    expect(got.dl["Runs on"], m.name).toBe(m.runs);
  }
});

// ---------------------------------------------------------------------------
// AC3

const lead = (page: Page) => section(page, "lead").locator("img");
const gallery = (page: Page) => section(page, "shots");

/** A 2x2 PNG, served for every Cloudinary request so the images decode offline. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVR4nGOQ97WS97VigFAAEcoCmXv8p90AAAAASUVORK5CYII=",
  "base64"
);
/** A 2x2 WebP, for the sources a case ships under `public/work/`. */
const WEBP = Buffer.from(
  "UklGRi4AAABXRUJQVlA4ICIAAABQAQCdASoCAAIAAUAmJYgABAAAAP73WO//rV5Vesq6AAAA",
  "base64"
);

const stubCloudinary = (page: Page) =>
  page.route("https://res.cloudinary.com/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/png", body: PNG })
  );

/** What each image of `locator` says and loads, once it has decoded. */
async function shown(locator: Locator) {
  const out: { alt: string; src: string }[] = [];
  for (let i = 0; i < (await locator.count()); i++) {
    const img = locator.nth(i);
    await img.scrollIntoViewIfNeeded();
    await expect
      .poll(() =>
        img.evaluate(
          (el) =>
            (el as HTMLImageElement).complete &&
            (el as HTMLImageElement).naturalWidth > 0
        )
      )
      .toBe(true);
    out.push(
      await img.evaluate((el) => ({
        alt: (el as HTMLImageElement).alt,
        src: (el as HTMLImageElement).currentSrc,
      }))
    );
  }
  return out;
}

/** The slots a case's frontmatter fills, as the page shows them. */
async function expectSlots(
  page: Page,
  label: string,
  front: Record<string, unknown>
) {
  const leadFront = front.lead as ProjectImage | undefined;
  const shots = (front.screenshots ?? []) as ProjectShot[];
  await expect(section(page, "lead"), label).toHaveCount(leadFront ? 1 : 0);
  await expect(gallery(page), label).toHaveCount(shots.length ? 1 : 0);
  const leads = await shown(lead(page));
  expect(
    leads.map((i) => i.alt),
    `${label} lead`
  ).toEqual(leadFront ? [leadFront.alt] : []);
  if (leadFront)
    expect(
      servesSource(leadFront.src, leads[0].src),
      `${label} lead source`
    ).toBe(true);
  const grid = await shown(gallery(page).locator("img"));
  expect(
    grid.map((i) => i.alt),
    `${label} gallery`
  ).toEqual(shots.map((x) => x.alt));
  shots.forEach((x, i) =>
    expect(
      servesSource(x.src, grid[i].src),
      `${label} gallery source ${i}`
    ).toBe(true)
  );
  expect(
    shots.length
      ? await gallery(page).locator("figcaption").allInnerTexts()
      : [],
    `${label} captions`
  ).toEqual(shots.map((x) => x.caption));
  if (!leadFront && !shots.length)
    await expect(
      page.getByRole("heading", { name: "Screenshots" }),
      label
    ).toHaveCount(0);
}

test("slot sources match what the loader serves", async ({}, testInfo) => {
  chromiumOnly(testInfo);
  const at = (path: string) => `http://localhost:3000${path}`;
  // A local photo is served as one of the variants its name registers.
  for (const variant of ["seth-400", "seth-800", "seth-1200"])
    expect(servesSource("/img/seth", at(`/img/${variant}.webp`)), variant).toBe(
      true
    );
  // A variant the manifest does not register, another photo's variant, and
  // the bare name all fail.
  for (const wrong of [
    "/img/seth-999.webp",
    "/img/christine-400.webp",
    "/img/seth",
  ])
    expect(servesSource("/img/seth", at(wrong)), wrong).toBe(false);
  // A direct case file is served at exactly its path.
  expect(
    servesSource("/work/tallyandtrace/a.webp", at("/work/tallyandtrace/a.webp"))
  ).toBe(true);
  expect(
    servesSource("/work/tallyandtrace/a.webp", at("/work/tallyandtrace/b.webp"))
  ).toBe(false);
  expect(
    servesSource("/work/tallyandtrace/a.webp", at("/img/seth-400.webp"))
  ).toBe(false);
  // A Cloudinary upload goes through the loader's transform and keeps its asset.
  const remote =
    "https://res.cloudinary.com/dg0t8ipwi/image/upload/v1/zz-fixture-1.png";
  const served =
    "https://res.cloudinary.com/dg0t8ipwi/image/upload/f_auto,q_auto,w_640/v1/zz-fixture-1.png";
  expect(servesSource(remote, served)).toBe(true);
  expect(servesSource(remote, served.replace("zz-fixture-1", "zz-other"))).toBe(
    false
  );
});

test("screenshot slots", async ({ page }, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(900_000);
  await stubCloudinary(page);

  // The four shipped cases: each fills the slots its frontmatter names, with
  // the sources it names, decoded.
  for (const width of WIDTHS)
    for (const c of cases()) {
      await open(page, `/work/${c.slug}`, width);
      await expectSlots(page, `${c.slug} at ${width}`, c.front);
    }

  // PRV-12 moved the images the bodies showed into frontmatter, unchanged:
  // that holds on its own PR, and is not asserted once a later PR replaces
  // the sources.
  const own = ownPr();
  if (!("skip" in own))
    for (const c of cases().filter((x) =>
      ["tallyandtrace", "central-command"].includes(x.slug)
    )) {
      const front = c.front as {
        lead: { alt: string };
        screenshots: { alt: string }[];
      };
      expect(
        [...c.body.matchAll(/<img[^>]*?alt="([^"]*)"/g)].map((m) => m[1]),
        `${c.slug}: the images the body showed`
      ).toEqual([front.lead.alt, ...front.screenshots.map((x) => x.alt)]);
    }

  // Fixtures: one and two gallery entries show exactly those; a lead alone
  // shows no gallery; none shows neither image section; a case's own WebP
  // files under public/work load as they are.
  const site = await fixtureSite();
  const fixtures: [string, Record<string, unknown>][] = [
    ["one-shot", { lead: image(1), screenshots: [shot(2)] }],
    ["two-shots", { lead: image(1), screenshots: [shot(2), shot(3)] }],
    ["lead-only", { lead: image(1) }],
    ["no-shots", {}],
    [
      "photo-source",
      {
        lead: { src: "/img/seth", width: 800, height: 1000, alt: "Photo lead" },
      },
    ],
    [
      "own-files",
      {
        lead: {
          src: `/work/${slugOf("own-files")}/lead.webp`,
          width: 1200,
          height: 800,
          alt: "Own lead",
        },
        screenshots: [
          {
            src: `/work/${slugOf("own-files")}/one.webp`,
            width: 1200,
            height: 800,
            alt: "Own one",
            caption: "Own caption",
          },
        ],
      },
    ],
  ];
  for (const [name, front] of fixtures)
    writeFixture(site, "projects", name, caseFile(front));
  for (const width of WIDTHS)
    for (const [name, front] of fixtures) {
      await open(page, `/work/${slugOf(name)}`, width, site.url);
      await expectSlots(page, `${name} at ${width}`, front);
    }
});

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
  const dest = mkdtempSync(path.join(tmpdir(), `prv12-${label}-`));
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

test("invalid case frontmatter", async ({}, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(1_800_000);

  // Every bad fixture is rejected by the loader, which names the file.
  const dir = mkdtempSync(path.join(tmpdir(), "prv12-bad-"));
  try {
    const good = "zz-good.mdx";
    writeFileSync(
      path.join(dir, good),
      caseFile({
        lead: image(1),
        screenshots: [shot(2), shot(3), shot(4)],
        runsOn: ["A", "B", "C"],
      })
    );
    // A valid file with a lead, three entries and three places loads.
    expect((await getProject("zz-good", dir))?.screenshots).toHaveLength(3);
    for (const bad of BAD_FIXTURES) {
      const file = `${bad.name}.mdx`;
      writeFileSync(path.join(dir, file), caseFile(bad.front));
      await expect(getProject(bad.name, dir), bad.name).rejects.toThrow(
        `Invalid project frontmatter in ${file}`
      );
      await expect(getProjects(dir), bad.name).rejects.toThrow(file);
      unlinkSync(path.join(dir, file));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  expect(new Set(BAD_FIXTURES.map((b) => b.category))).toEqual(
    new Set(BAD_CATEGORIES)
  );

  // The production build: the shipped cases build with the screenshot-free
  // fixtures beside them (a lead alone, and none), and it fails and names the
  // file for one fixture of each kind and for both size cases, a lead width
  // and a gallery width. The loader check above covers every fixture; a
  // build costs a minute, so the other fixtures of a kind are not built (a
  // Known gap).
  const shipped = copyRepo("ok");
  try {
    for (const [name, front] of [
      ["no-shots", {}],
      ["lead-only", { lead: image(1) }],
    ] as const)
      writeFileSync(
        path.join(shipped, "content/projects", `${FIXTURE_PREFIX}${name}.mdx`),
        caseFile(front)
      );
    const ok = build(shipped);
    expect(ok.status, ok.output.slice(-3000)).toBe(0);
    for (const name of ["no-shots", "lead-only"])
      expect(
        existsSync(
          path.join(
            shipped,
            `.next/server/app/work/${FIXTURE_PREFIX}${name}.html`
          )
        ),
        `${name} is built`
      ).toBe(true);
  } finally {
    rmSync(shipped, { recursive: true, force: true });
  }
  const BUILT = [
    "lead-missing-src",
    "shot-missing-src",
    "lead-width-bad-0",
    "shot-width-zero",
    "four-screenshots",
    "runson-empty",
  ];
  // One of each category, and the two size kinds.
  expect(
    new Set(BUILT.map((n) => BAD_FIXTURES.find((b) => b.name === n)?.category))
  ).toEqual(new Set(BAD_CATEGORIES));
  for (const name of BUILT) {
    const bad = BAD_FIXTURES.find((b) => b.name === name)!;
    const copy = copyRepo(bad.name);
    try {
      const file = `${FIXTURE_PREFIX}${bad.name}.mdx`;
      writeFileSync(
        path.join(copy, "content/projects", file),
        caseFile(bad.front)
      );
      const result = build(copy);
      expect(result.status, `${bad.name}: build exit`).not.toBe(0);
      expect(result.status, `${bad.name}: not killed`).not.toBeNull();
      expect(result.output, bad.name).toContain(
        `Invalid project frontmatter in ${file}`
      );
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  }
});

// ---------------------------------------------------------------------------
// AC4

const posts = (page: Page) => section(page, "posts");

const rowsOf = (page: Page) =>
  posts(page)
    .locator("ol li")
    .evaluateAll((els) =>
      els.map((li) => ({
        date: (li.querySelector("p")?.textContent ?? "").trim(),
        title: (li.querySelector("a")?.textContent ?? "").trim(),
        href: li.querySelector("a")?.getAttribute("href") ?? "",
      }))
    );

const DATE = (iso: string) => {
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${Number(d)} ${MONTHS[Number(m) - 1].slice(0, 3)} ${y}`;
};

/** The shipped posts about a project, read straight from the files. */
function shippedPosts(slug: string) {
  const dir = path.join(ROOT, "content/blog");
  return readdirSync(dir)
    .filter((f) => f.endsWith(".mdx"))
    .map((f) => ({
      file: f.replace(/\.mdx$/, ""),
      data: matter(readFileSync(path.join(dir, f), "utf8")).data as {
        title: string;
        date: string;
        category: string;
        projectSlug?: string;
      },
    }))
    .filter(
      (p) =>
        p.data.projectSlug === slug &&
        ["technical", "work"].includes(p.data.category)
    )
    .map((p) => ({ file: p.file, title: p.data.title, date: p.data.date }))
    .sort((a, b) => b.date.localeCompare(a.date));
}

test("writing about the project", async ({ page }, testInfo) => {
  chromiumOnly(testInfo);

  // The selection, on fixtures: `technical` before PRV-14, `work` after.
  const post = (
    slug: string,
    category: string,
    date: string,
    projectSlug = "p"
  ): BlogPost =>
    ({
      slug,
      title: `T ${slug}`,
      description: "",
      date,
      author: "x",
      category,
      projectSlug,
    }) as unknown as BlogPost;
  const pool = [
    post("a", "technical", "2026-01-01"),
    post("b", "work", "2026-03-01"),
    post("c", "technical", "2026-02-01"),
    post("d", "work", "2026-04-01"),
    post("other-project", "technical", "2026-05-01", "q"),
    post("life", "non-technical", "2026-06-01"),
    post("lifeish", "life", "2026-07-01"),
  ];
  const picked = writingAbout(pool, "p");
  expect(picked.rows.map((r) => r.slug)).toEqual(["d", "b", "c"]);
  expect(picked.total).toBe(4);
  expect(writingAbout(pool.slice(0, 1), "p").rows.map((r) => r.slug)).toEqual([
    "a",
  ]);
  expect(writingAbout(pool, "none")).toEqual({ rows: [], total: 0 });

  // On the shipped site: the newest three, each with its date and link, and
  // the count of every match.
  for (const width of WIDTHS) {
    for (const slug of SLUGS) {
      await open(page, `/work/${slug}`, width);
      const expected = shippedPosts(slug);
      if (expected.length === 0) {
        await expect(posts(page), slug).toHaveCount(0);
        continue;
      }
      expect(await rowsOf(page), `${slug} at ${width}`).toEqual(
        expected.slice(0, 3).map((p) => ({
          date: DATE(p.date),
          title: p.title,
          href: `/blog/${p.file}`,
        }))
      );
      const all = posts(page).getByRole("link", {
        name: new RegExp(`^All ${expected.length} posts?$`),
      });
      await expect(all, slug).toHaveAttribute(
        "href",
        `/blog/work?project=${slug}`
      );
    }
  }
  expect(shippedPosts("tallyandtrace").length).toBeGreaterThan(3);

  // Served from files: a project with four matches, the posts that must not
  // match, and a project with none.
  const proj = slugOf("writing");
  test.setTimeout(900_000);
  const site = await fixtureSite();
  writeFixture(site, "projects", "writing", caseFile());
  writeFixture(site, "projects", "writing-none", caseFile());
  const mk = (name: string, front: Record<string, unknown>) =>
    writeFixture(
      site,
      "blog",
      name,
      blogFile({ title: `Post ${name}`, ...front })
    );
  // The fixtures live in the fixture site's copy, never in this checkout,
  // where the heading guard and the loader checks list the content files.
  for (const dir of ["projects", "blog"])
    expect(
      readdirSync(path.join(ROOT, "content", dir)).filter((f) =>
        f.startsWith(FIXTURE_PREFIX)
      ),
      `fixtures in this checkout's content/${dir}`
    ).toEqual([]);
  const cat = await postCategories();
  mk("w-a", { date: "2026-01-01", category: cat.work, projectSlug: proj });
  mk("w-b", { date: "2026-03-01", category: cat.work, projectSlug: proj });
  mk("w-c", { date: "2026-02-01", category: cat.work, projectSlug: proj });
  mk("w-d", { date: "2026-04-01", category: cat.work, projectSlug: proj });
  mk("w-life", {
    date: "2026-06-01",
    category: cat.life,
    projectSlug: proj,
    ...cat.lifeExtra(slugOf("w-life")),
  });
  mk("w-other", {
    date: "2026-07-01",
    category: cat.work,
    projectSlug: "tallyandtrace",
  });
  for (const width of WIDTHS) {
    await open(page, `/work/${proj}`, width, site.url);
    expect(await rowsOf(page)).toEqual(
      ["d", "b", "c"].map((k) => ({
        date: DATE(
          {
            a: "2026-01-01",
            b: "2026-03-01",
            c: "2026-02-01",
            d: "2026-04-01",
          }[k] as string
        ),
        title: `Post w-${k}`,
        href: `/blog/${slugOf(`w-${k}`)}`,
      }))
    );
    await expect(
      posts(page).getByRole("link", { name: "All 4 posts" })
    ).toHaveAttribute("href", `/blog/work?project=${proj}`);
    // No post of another project or a life post.
    await expect(posts(page).getByText("w-life")).toHaveCount(0);
    await expect(posts(page).getByText("w-other")).toHaveCount(0);
    await open(page, `/work/${slugOf("writing-none")}`, width, site.url);
    await expect(
      page.locator('[data-board-section="case/posts"] li')
    ).toHaveCount(0);
  }
});

// ---------------------------------------------------------------------------
// AC5

test("project nav", async ({ page, request }, testInfo) => {
  chromiumOnly(testInfo);
  const expected: Record<string, [string, string]> = {
    tallyandtrace: ["fitness-rival", "central-command"],
    "central-command": ["tallyandtrace", "portfolio-site"],
    "portfolio-site": ["central-command", "fitness-rival"],
    "fitness-rival": ["portfolio-site", "tallyandtrace"],
  };
  // The board's Every project order, and the pure walk over it, wrapping.
  expect(SLUGS).toEqual([
    "tallyandtrace",
    "central-command",
    "portfolio-site",
    "fitness-rival",
  ]);
  for (const [slug, [prev, next]] of Object.entries(expected)) {
    const around = neighbours(
      [...SLUGS].reverse().map((s) => ({ slug: s })),
      slug
    )!;
    expect([around.previous.slug, around.next.slug]).toEqual([prev, next]);
  }
  for (const width of WIDTHS) {
    for (const [slug, [prev, next]] of Object.entries(expected)) {
      await open(page, `/work/${slug}`, width);
      const nav = section(page, "more");
      const prevLink = nav.getByRole("link", { name: /Previous project/ });
      const nextLink = nav.getByRole("link", { name: /Next project/ });
      await expect(prevLink, `${slug} previous`).toHaveAttribute(
        "href",
        `/work/${prev}`
      );
      await expect(nextLink, `${slug} next`).toHaveAttribute(
        "href",
        `/work/${next}`
      );
      for (const dest of [prev, next])
        expect((await request.get(`/work/${dest}`)).status()).toBe(200);
    }
  }
});

// ---------------------------------------------------------------------------
// AC6

test("diagrams render", async ({ page }, testInfo) => {
  chromiumOnly(testInfo);
  const body = `# Diagram Case

## Project Overview

Why the diagram exists.

\`\`\`mermaid
flowchart TD
    A["Visitor"] --> B["Case study"]
\`\`\`

## How it fits

\`\`\`mermaid
flowchart LR
    X["Content"] --> Y["Page"]
\`\`\`
`;
  test.setTimeout(900_000);
  const site = await fixtureSite();
  writeFixture(site, "projects", "diagram", caseFile({}, body));
  await open(page, `/work/${slugOf("diagram")}`, 1440, site.url);
  const diagrams = page.locator("main svg[id^='mermaid']");
  await expect(diagrams).toHaveCount(2);
  for (const d of await diagrams.all()) await expect(d).toBeVisible();
  await expect(page.getByText("Mermaid render error")).toHaveCount(0);
  await expect(page.locator("main pre", { hasText: "flowchart" })).toHaveCount(
    0
  );
});

// ---------------------------------------------------------------------------
// AC7

test("credit links the people", async ({ page }, testInfo) => {
  chromiumOnly(testInfo);
  for (const width of WIDTHS) {
    for (const c of cases()) {
      await open(page, `/work/${c.slug}`, width);
      const got = await facts(page);
      expect(got.creditLinks, c.slug).toEqual([
        "Seth>/seth",
        "Christine>/christine",
      ]);
      const who = section(page, "who");
      const hasBuild = /^## The Build/m.test(c.body);
      const hasBreak = /^## The Break/m.test(c.body);
      await expect(
        who.getByRole("link", { name: "More about Seth" }),
        c.slug
      ).toHaveCount(hasBuild ? 1 : 0);
      await expect(
        who.getByRole("link", { name: "More about Christine" }),
        c.slug
      ).toHaveCount(hasBreak ? 1 : 0);
      if (hasBuild)
        await expect(
          who.getByRole("link", { name: "More about Seth" })
        ).toHaveAttribute("href", "/seth");
      if (hasBreak)
        await expect(
          who.getByRole("link", { name: "More about Christine" })
        ).toHaveAttribute("href", "/christine");
      // Each panel carries its person's photo, not the other's.
      const panelOf = async (name: string, alt: string) => {
        const panel = who.locator("div.min-w-0", {
          has: page.getByRole("heading", { name }),
        });
        await expect(panel.locator("img")).toHaveAttribute("alt", alt);
      };
      if (hasBuild) await panelOf("What Seth built", "Seth Palileo");
      if (hasBreak)
        await panelOf("What Christine broke", "Christine Nacar-Palileo");
    }
  }
});

// ---------------------------------------------------------------------------
// AC10

const showJson = <T>(sha: string, file: string): T =>
  JSON.parse(git(["show", `${sha}:${file}`])) as T;

/** The PR this suite was written for, as PRV-1's convention binds it. */
function ownPr(): { range: PrRange } | { skip: string } {
  const range = explicitRange();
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

type Baseline = {
  measured_sha: string;
  original: Record<string, number>;
  current: Record<string, number>;
};

test("recorded JS matches measurements", async ({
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

  // The exact record binds the PR that writes it.
  const range = explicitRange();
  const binds = range !== null && changedByPr(range, BASELINE);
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

// ---------------------------------------------------------------------------
// Section boundaries

test("section splitting keeps fenced headings", async ({}, testInfo) => {
  chromiumOnly(testInfo);
  const heads = (md: string) => splitBody(md).sections.map((x) => x.heading);
  // A `##` line inside a fence is code; a longer fence is not closed by a
  // shorter run, nor by a line that carries an info string, nor by another
  // fence character.
  const cases: [string, string, string[]][] = [
    ["backticks", "## A\n```\n## not\n```\n## B", ["A", "B"]],
    ["a longer fence", "## A\n````\n```\n## not\n```\n````\n## B", ["A", "B"]],
    [
      "an info string does not close",
      "## A\n```md\n```js\n## not\n```\n## B",
      ["A", "B"],
    ],
    ["tildes", "## A\n~~~\n## not\n~~~\n## B", ["A", "B"]],
    [
      "another character does not close",
      "## A\n```\n~~~\n## not\n```\n## B",
      ["A", "B"],
    ],
    [
      "spaces and tabs after the closing fence still close it",
      "## A\n```\n## not\n```\t \n## B",
      ["A", "B"],
    ],
    [
      "a no-break space after the fence does not close it",
      "## A\n```\n## not\n```\u00a0\n## still not\n```\n## B",
      ["A", "B"],
    ],
    [
      "a backtick run after text is no fence",
      "## A\n``` a `b`\n## B",
      ["A", "B"],
    ],
  ];
  for (const [name, md, expected] of cases)
    expect(heads(md), name).toEqual(expected);
});

// ---------------------------------------------------------------------------
// AC9

test("PRV-12 fidelity rows", async ({ browser }, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(600_000);
  const sections = JSON.parse(read(SECTIONS)) as Sections;
  const mine = sections.rows.filter(
    (r) => r.ticket === "PRV-12" && r.id.startsWith("case/")
  );
  expect(mine.map((r) => r.id)).toEqual(PRV12_ROWS);
  for (const row of mine) expect(row.built, row.id).toBe(true);
  // The screenshot rows are PRV-13's and stay unbuilt on PRV-12's own PR;
  // PRV-13 turns them on.
  if (!("skip" in ownPr()))
    for (const row of sections.rows.filter((r) => r.ticket === "PRV-13"))
      expect(row.built, row.id).toBe(false);
  expect(JSON.parse(read(MERGED))).toContain("PRV-12");
  // Each row in its first drawn state, at both widths and in both themes;
  // the contact call is drawn only at 1440.
  const wanted: string[] = [];
  for (const row of mine)
    for (const width of ["1440", "390"] as const) {
      if (!row.sources[width]) continue;
      const states = rowStates(sections, row, width);
      expect(states.length, `${row.id} at ${width}`).toBeGreaterThan(0);
      for (const theme of ["light", "dark"])
        wanted.push(`${row.id} ${states[0]} ${width} ${theme}`);
    }
  expect(wanted).toHaveLength(30);
  const states = [...new Set(wanted.map((w) => w.split(" ")[1]))];
  const result = await checkSite({
    dir: path.join(ROOT, "docs/boards"),
    baseURL: String(testInfo.project.use.baseURL),
    browser,
    only: { rows: PRV12_ROWS, states, rm: false },
  });
  for (const comparison of wanted) expect(result.checked).toContain(comparison);
  // The contact call at 390 is undrawn: skipped and listed, never failed.
  expect(result.undrawn.join("\n")).toContain("case/contact");
  expect(result.failures.map(describeFailure)).toEqual([]);

  // D18b: the posts panel shows the project's newest posts, newest first,
  // under the count of all of them, read from the built page's own links
  // against the content and the boards' rows and count.
  const drawn = ["pages-case-desktop.dc.html", "pages-case-phone.dc.html"].map(
    (board) => {
      const panel =
        /aria-labelledby="posts-title"[\s\S]*?<\/section>/.exec(
          read(`docs/boards/${board}`)
        )?.[0] ?? "";
      return {
        rows: (panel.match(/<li\b/g) ?? []).length,
        count: />([^<]*\d[^<]*)<\/a>/.exec(panel)?.[1] ?? "",
      };
    }
  );
  expect(drawn[0]).toEqual({ rows: 3, count: "All 9 posts" });
  expect(drawn[1]).toEqual(drawn[0]);
  const newest = shippedPosts("tallyandtrace").map((p) => `/blog/${p.file}`);
  expect(newest.length).toBeGreaterThan(drawn[0].rows);
  const page = await browser.newPage({
    baseURL: String(testInfo.project.use.baseURL),
  });
  try {
    for (const width of WIDTHS) {
      await open(page, "/work/tallyandtrace", width);
      const shown = (await rowsOf(page)).map((r) => r.href);
      const count = (
        await posts(page).locator('a[href^="/blog/work"]').innerText()
      ).trim();
      expect(
        cappedContent(shown, count, drawn[0], newest),
        `/work/tallyandtrace at ${width}`
      ).toEqual([]);
    }
  } finally {
    await page.close();
  }
});

// ---------------------------------------------------------------------------
// AC8

const SCOPE = [
  "app/work/[slug]/page.tsx",
  "components/case/",
  "types/index.ts",
  "lib/projects-schema.ts",
  "lib/mdx.ts",
  "e2e/fixtures/case-template/",
  // The PRV-3 status-words spec: its case-page loop takes the plate wording
  // the board's case plate shows.
  "e2e/content-model.spec.ts",
  // The ticket carries its merge notes and Known gaps.
  "docs/tickets/PRV-12.md",
  // The owner-signed D18b (2026-12-05, the ticket's amendment), for that
  // alone: the rows-capped kind, its tests, its legend entry and the row.
  "scripts/boards/compare.ts",
  // Its row-look and text-style measures (the audit's fixes to rows-capped).
  "scripts/boards/inpage.js",
  "scripts/boards/model.ts",
  // One argument: the theme colours the reference recorded, so a row's rule is
  // held in its recorded colour (the recheck's fix to rows-capped).
  "scripts/boards/check.ts",
  "e2e/fidelity-harness.spec.ts",
  DEVIATIONS,
  BASELINE,
  SPEC_FILE,
  SECTIONS,
  MERGED,
];

const FRONT_FIELDS = ["runsOn", "lead", "screenshots"];

/**
 * What changed in deviations.md beyond D18b (the amendment): every other
 * row as it was, and D18b the one row added.
 */
function deviationsProblems(before: string, after: string): string[] {
  const was = parseDeviations(before);
  const now = parseDeviations(after);
  const out: string[] = [];
  for (const d of was) {
    const n = now.find((x) => x.id === d.id);
    if (!n) out.push(`${d.id} removed`);
    else if (JSON.stringify(n) !== JSON.stringify(d))
      out.push(`${d.id} changed`);
  }
  for (const d of now)
    if (!was.some((x) => x.id === d.id) && d.id !== "D18b")
      out.push(`${d.id} added`);
  if (!now.some((d) => d.id === "D18b") || was.some((d) => d.id === "D18b"))
    out.push("D18b not added");
  return out;
}

const outsideScope = (files: string[]) =>
  files.filter(
    (f) =>
      !(
        SCOPE.some((s) => (s.endsWith("/") ? f.startsWith(s) : f === s)) ||
        /^content\/projects\/[^/]+\.mdx$/.test(f)
      )
  );

/** What changed in a project file outside the three new frontmatter fields. */
function protectedChanges(before: string, after: string): string[] {
  const a = matter(before);
  const b = matter(after);
  const problems: string[] = [];
  if (a.content !== b.content) problems.push("body");
  const rest = (d: Record<string, unknown>) =>
    Object.fromEntries(
      Object.entries(d).filter(([k]) => !FRONT_FIELDS.includes(k))
    );
  const keys = new Set([
    ...Object.keys(rest(a.data)),
    ...Object.keys(rest(b.data)),
  ]);
  for (const k of keys)
    if (JSON.stringify(a.data[k]) !== JSON.stringify(b.data[k]))
      problems.push(`frontmatter ${k}`);
  return problems;
}

/** The manifest changes PRV-12 may make: the PRV-12 rows turn `built`, and nothing else. */
function sectionsProblems(before: Sections, after: Sections): string[] {
  const strip = (s: Sections) => ({
    ...s,
    rows: s.rows.map((r) =>
      PRV12_ROWS.includes(r.id) ? { ...r, built: false } : r
    ),
  });
  const problems: string[] = [];
  if (JSON.stringify(strip(before)) !== JSON.stringify(strip(after)))
    problems.push("sections.json changed beyond the PRV-12 built flags");
  for (const id of PRV12_ROWS) {
    if (before.rows.find((r) => r.id === id)?.built !== false)
      problems.push(`${id} was not unbuilt at the base`);
    if (after.rows.find((r) => r.id === id)?.built !== true)
      problems.push(`${id} is not built`);
  }
  return problems;
}

/** Exports `sha` to a temp dir, builds it and serves it on a free port. */
async function serveCommit(
  sha: string
): Promise<{ url: string; stop: () => void }> {
  const dir = mkdtempSync(path.join(tmpdir(), "prv12-base-"));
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
  return startSite(dir, "base");
}

/** Builds the tree in `dir` and serves it on a free port, until `stop`. */
async function startSite(dir: string, label: string): Promise<Site> {
  const built = build(dir);
  if (built.status !== 0) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(`${label} build failed:\n${built.output.slice(-3000)}`);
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
      throw new Error(`${label} server did not start`);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return { dir, url, stop };
}

const URLS: string[] = (
  JSON.parse(read("e2e/fixtures/urls.json")) as { urls: string[] }
).urls;
const CHROME =
  '[data-board-section="chrome/header"], [data-board-section="chrome/footer"]';

/** A page's status and the destinations of its links (all, or the chrome's). */
async function linksOf(
  browser: Browser,
  origin: string,
  route: string,
  scope?: string
): Promise<Walk & { links: string[] }> {
  const context = await browser.newContext({
    viewport: SIZES[1440],
    baseURL: origin,
  });
  try {
    const page = await context.newPage();
    await stubVercelInsights(page);
    const response = await page.goto(route);
    // The first response, every redirect hop and the final one.
    const statuses: number[] = [];
    const destinations: string[] = [new URL(page.url()).pathname];
    for (
      let request = response?.request() ?? null;
      request;
      request = request.redirectedFrom()
    ) {
      const hop = await request.response();
      statuses.unshift(hop?.status() ?? 0);
      const location = hop?.headers()["location"];
      if (location !== undefined)
        destinations.unshift(new URL(location, request.url()).pathname);
    }
    await page.waitForLoadState("networkidle");
    const links = await page
      .locator(scope ? `:is(${scope}) a[href]` : "a[href]")
      .evaluateAll((els) =>
        els.map((el) => {
          const url = new URL((el as HTMLAnchorElement).href);
          return url.origin === location.origin
            ? `${url.pathname}${url.search}${url.hash}`
            : url.href;
        })
      );
    return { statuses, destinations, links };
  } finally {
    await context.close();
  }
}

test("changes stay within PRV-12 scope", async ({ browser }, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(1_800_000);

  // Routine runs: the allowlist and the protected-content checks, on inline
  // fixtures.
  expect(
    outsideScope([
      "components/case/Header.tsx",
      "content/projects/tallyandtrace.mdx",
      "e2e/fixtures/case-template/fixtures.ts",
      "e2e/content-model.spec.ts",
      "e2e/fixtures/perf-baseline.json",
      "docs/boards/sections.json",
      "scripts/boards/compare.ts",
      "scripts/boards/inpage.js",
      "scripts/boards/model.ts",
      "scripts/boards/check.ts",
      "e2e/fidelity-harness.spec.ts",
      "docs/boards/deviations.md",
    ])
  ).toEqual([]);
  expect(
    outsideScope([
      "components/range/Plate.tsx",
      "components/work/RelatedPosts.tsx",
      "docs/tickets/PRV-13.md",
      "scripts/boards/capture.ts",
      "e2e/fidelity.spec.ts",
      "docs/boards/ref/x.webp",
      "e2e/fixtures/urls.json",
      "content/blog/tallyandtrace.mdx",
      "package.json",
    ])
  ).toEqual([
    "components/range/Plate.tsx",
    "components/work/RelatedPosts.tsx",
    "docs/tickets/PRV-13.md",
    "scripts/boards/capture.ts",
    "e2e/fidelity.spec.ts",
    "docs/boards/ref/x.webp",
    "e2e/fixtures/urls.json",
    "content/blog/tallyandtrace.mdx",
    "package.json",
  ]);
  const file = (front: string, body = "Body.\n") =>
    `---\ntitle: "X"\nstatus: "live"\n${front}---\n\n${body}`;
  const plainFile = file("");
  expect(
    protectedChanges(
      plainFile,
      file('runsOn: ["A"]\nlead:\n  src: "s"\nscreenshots: []\n')
    )
  ).toEqual([]);
  expect(protectedChanges(plainFile, file("", "Changed.\n"))).toEqual(["body"]);
  expect(
    protectedChanges(plainFile, plainFile.replace('"live"', '"in-qa"'))
  ).toEqual(["frontmatter status"]);
  expect(
    protectedChanges(plainFile, file('thumbnail: "t"\nrunsOn: ["A"]\n'))
  ).toEqual(["frontmatter thumbnail"]);
  // deviations.md: D18b added, and no other row added, changed or removed.
  const register = (...ids: string[]) =>
    [
      "| id | section | state | width | theme | property | board | built | from | accepted | expires |",
      "|---|---|---|---|---|---|---|---|---|---|---|",
      ...ids.map(
        (id) =>
          `| ${id} | s | default | 1440 | light | \`rows\` | \`a\` | \`b\` | why | owner, 2026-12-05 | - |`
      ),
    ].join("\n");
  expect(deviationsProblems(register("D1"), register("D1", "D18b"))).toEqual(
    []
  );
  expect(
    deviationsProblems(register("D1"), register("D1", "D18b", "D20"))
  ).toEqual(["D20 added"]);
  expect(
    deviationsProblems(register("D1", "D2"), register("D1", "D18b"))
  ).toEqual(["D2 removed"]);
  expect(
    deviationsProblems(
      register("D1"),
      register("D1", "D18b").replace("| D1 | s |", "| D1 | t |")
    )
  ).toEqual(["D1 changed"]);
  expect(deviationsProblems(register("D1"), register("D1"))).toEqual([
    "D18b not added",
  ]);
  // The manifests: the PRV-12 flags and nothing else.
  const current = JSON.parse(read(SECTIONS)) as Sections;
  const unbuilt: Sections = {
    ...current,
    rows: current.rows.map((r) =>
      PRV12_ROWS.includes(r.id) ? { ...r, built: false } : r
    ),
  };
  expect(sectionsProblems(unbuilt, current)).toEqual([]);
  const tampered = (change: (rows: Sections["rows"]) => void): Sections => {
    const copy = structuredClone(current);
    change(copy.rows);
    return copy;
  };
  // A stray built flag on any row PRV-12 does not own, whichever way the
  // register holds it now (a later ticket builds its own rows): flipped, it
  // is a change beyond the PRV-12 flags.
  const strays = current.rows.filter((r) => !PRV12_ROWS.includes(r.id));
  expect(strays.length).toBeGreaterThan(1);
  for (const stray of [strays[0], strays[strays.length - 1]])
    expect(
      sectionsProblems(
        unbuilt,
        tampered((rows) => {
          const row = rows.find((r) => r.id === stray.id)!;
          row.built = !row.built;
        })
      )
    ).toEqual(["sections.json changed beyond the PRV-12 built flags"]);
  expect(
    sectionsProblems(
      unbuilt,
      tampered((rows) => {
        rows.find((r) => r.id === "case/why")!.ticket = "PRV-99";
      })
    )
  ).toEqual(["sections.json changed beyond the PRV-12 built flags"]);
  expect(
    sectionsProblems(
      unbuilt,
      tampered((rows) => {
        rows.find((r) => r.id === "case/who")!.built = false;
      })
    )
  ).toEqual(["case/who is not built"]);

  // The live checks need an explicit range: without PR_BASE_SHA and
  // PR_HEAD_SHA there is nothing to judge, whatever origin/main holds.
  const named = {
    base: process.env.PR_BASE_SHA,
    head: process.env.PR_HEAD_SHA,
  };
  try {
    delete process.env.PR_BASE_SHA;
    delete process.env.PR_HEAD_SHA;
    expect(explicitRange()).toBeNull();
    expect(ownPr()).toEqual({ skip: NO_PR });
    process.env.PR_BASE_SHA = "36a21fb5128668e5b1d5365fb71bf63746603adf";
    expect(explicitRange()).toBeNull();
  } finally {
    for (const [key, value] of [
      ["PR_BASE_SHA", named.base],
      ["PR_HEAD_SHA", named.head],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  // A route's statuses are the first response, each redirect hop and the
  // last: a direct 200 and a 308 that leads to a 200 are different.
  const hops = createHttpServer((req, res) => {
    if (req.url === "/b") {
      res.writeHead(308, { location: "/a" }).end();
      return;
    }
    if (req.url === "/d") {
      res.writeHead(308, { location: "/e" }).end();
      return;
    }
    res.writeHead(200, { "content-type": "text/html" }).end("<p>ok</p>");
  });
  await new Promise<void>((resolve) => hops.listen(0, resolve));
  try {
    const origin = `http://localhost:${(hops.address() as { port: number }).port}`;
    expect((await linksOf(browser, origin, "/a")).statuses).toEqual([200]);
    const b = await linksOf(browser, origin, "/b");
    expect(b.statuses).toEqual([308, 200]);
    expect(b.destinations).toEqual(["/a", "/a"]);
    // The same statuses to a different destination is a difference.
    const d = await linksOf(browser, origin, "/d");
    expect(d.statuses).toEqual(b.statuses);
    expect(walkDifferences(b, d)).toEqual(["destinations /a,/a became /e,/e"]);
    expect(walkDifferences(b, b)).toEqual([]);
  } finally {
    hops.close();
  }

  // The audit: the real range, the live routes and the manifests.
  const own = ownPr();
  test.skip(
    "skip" in own,
    `${"skip" in own ? own.skip : ""}: PRV-12's scope is checked on its own PR.`
  );
  const { base, head } = (own as { range: PrRange }).range;
  const files = git(["diff", "--name-only", "--no-renames", base, head])
    .split("\n")
    .filter(Boolean);
  expect(outsideScope(files)).toEqual([]);

  // Project files: no body and no frontmatter outside the three new fields.
  for (const f of files.filter((x) => x.startsWith("content/projects/")))
    expect(
      protectedChanges(
        git(["show", `${base}:${f}`]),
        git(["show", `${head}:${f}`])
      ),
      f
    ).toEqual([]);

  // deviations.md: only D18b added.
  expect(
    deviationsProblems(
      git(["show", `${base}:${DEVIATIONS}`]),
      git(["show", `${head}:${DEVIATIONS}`])
    )
  ).toEqual([]);

  // Manifests: only the PRV-12 flags, and only PRV-12 in merged.json.
  expect(
    sectionsProblems(
      showJson<Sections>(base, SECTIONS),
      showJson<Sections>(head, SECTIONS)
    )
  ).toEqual([]);
  expect(showJson<string[]>(head, MERGED)).toEqual([
    ...showJson<string[]>(base, MERGED),
    "PRV-12",
  ]);

  // Every route at the base keeps its status and its shared navigation; the
  // case pages drop only the old back link and tag list.
  const served = await serveCommit(base);
  try {
    const headURL = String(testInfo.project.use.baseURL);
    for (const route of URLS) {
      const isCase = route.startsWith("/work/");
      const before = await linksOf(
        browser,
        served.url,
        route,
        isCase ? CHROME : undefined
      );
      const after = await linksOf(
        browser,
        headURL,
        route,
        isCase ? CHROME : undefined
      );
      expect(walkDifferences(before, after), route).toEqual([]);
      expect([...new Set(after.links)].sort(), route).toEqual(
        [...new Set(before.links)].sort()
      );
    }
    // The old back link was on every case at the base and is gone.
    for (const slug of SLUGS) {
      const context = await browser.newContext({ baseURL: served.url });
      try {
        const page = await context.newPage();
        await page.goto(`/work/${slug}`);
        expect(
          norm(await page.locator("main").innerText()).toLowerCase(),
          `${slug} at the base`
        ).toContain("back to work");
      } finally {
        await context.close();
      }
    }
  } finally {
    served.stop();
  }
});
