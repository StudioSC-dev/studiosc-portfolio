import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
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
import { PEOPLE } from "../content/people";
import { regen } from "../scripts/boards-regen";
import { checkSite } from "../scripts/boards/check";
import { describe as describeFailure } from "../scripts/boards/compare";
import { sha256, unpackSpec, type Manifest } from "../scripts/boards/model";
import { git, gitBuffer, prRange, ROOT, type PrRange } from "./support/git";

/**
 * PRV-38: /seth follows the owner's CV of 2026-12-05. The text on the page
 * and on its two boards (range-profile-seth-desktop at 1440 and
 * pages-seth-phone at 390) changes; the layout does not.
 */

const SPEC_FILE = "e2e/seth-cv.spec.ts";
const FIXTURE = "e2e/fixtures/seth-cv-metrics.json";
const TICKET = "docs/tickets/PRV-38.md";
const PEOPLE_FILE = "content/people.ts";
const BOARDS = "docs/boards";
const MERGED = `${BOARDS}/merged.json`;
const MANIFEST = `${BOARDS}/manifest.json`;
const SPEC_JSON = `${BOARDS}/spec.json`;
const DEVIATIONS = `${BOARDS}/deviations.md`;
const SETH_BOARDS = [
  "range-profile-seth-desktop.dc.html",
  "pages-seth-phone.dc.html",
] as const;
const NO_PR = "a CI build without PR_HEAD_SHA (a push) has no PR to judge";

const HEADLINE = "Lead Software Engineer: full stack, cloud and AI";
const ROLE = "Solutions architect, DevOps and lead engineer";
const OLD_HEADLINE =
  "AI Automation Lead (LLM Integration, Workflow Automation, TechOps)";
const OLD_ROLE = "Lead engineer and solutions architect";

interface Job {
  title: string;
  dates: string;
  text: string;
  was: string;
}
const JOBS: Job[] = [
  {
    title: "Tech Lead, First Mate Technologies",
    dates: "Oct 2025 – present",
    text: "Leads AI customer-service tools used daily by 1K+ agents across 500K+ conversations a month, cutting median first response from 5 minutes to 3 seconds, and rebuilt a pet social app that now serves 10K+ pet owners in the US.",
    was: "Leads AI customer-service tools now serving 1K+ daily users, and rebuilt a pet social app that now serves 10K+ pet owners in the US.",
  },
  {
    title: "Software Engineer 3, Asurion",
    dates: "Dec 2022 – Oct 2025",
    text: "Designed and led generative-AI features across 10M+ accounts at a 99.9% SLA, and consolidated 20+ serverless functions into one AWS CDK stack, saving about $300K a year.",
    was: "Designed and led generative-AI features across 10M+ accounts at a 99.9% SLA, and built the routing layer for an LLM call-triage pipeline.",
  },
  {
    title: "Senior Software Engineer, SiteMinder",
    dates: "Sep 2021 – Aug 2022",
    text: "Built 24/7 OTA scrapers tracking 300K+ properties for 200+ hotel clients, and moved them from Puppeteer to Playwright.",
    was: "Built the large-scale rate scrapers behind hotel clients' competitor dashboards.",
  },
];
const CLIENTS = ["Space Reserve", "PSJ", "Entame Choice", "BIS"];

/** Every text replacement of the ticket, with how often the old text occurs per file. */
const REPLACEMENTS: [from: string, to: string, count: number][] = [
  [OLD_HEADLINE, HEADLINE, 1],
  ...JOBS.map((j): [string, string, number] => [j.was, j.text, 1]),
  [OLD_ROLE, ROLE, 4],
];

const SIZES = {
  1440: { width: 1440, height: 900 },
  390: { width: 390, height: 844 },
} as const;
const WIDTHS = [1440, 390] as const;
const THEMES = ["light", "dark"] as const;

const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const showAt = (sha: string, file: string) => git(["show", `${sha}:${file}`]);

function chromiumOnly(testInfo: TestInfo) {
  test.skip(
    testInfo.project.name !== "chromium",
    "the page is checked once, in Chromium, at the two board widths"
  );
  test.setTimeout(180_000);
}

/** The PR this suite was written for: its base does not hold this file yet. */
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
// AC1: the copy.

/** The ink of each palette, from the stylesheet's :root and :root[data-theme="dark"]. */
const INK = {
  light: { token: "#1d1f23", rgb: "rgb(29, 31, 35)" },
  dark: { token: "#eceef1", rgb: "rgb(236, 238, 241)" },
} as const;

/** Why an element's text would not be seen: itself or an ancestor hides, fades or collapses it. */
async function unseen(locator: Locator): Promise<string[]> {
  return locator.evaluate((el) => {
    const problems: string[] = [];
    let opacity = 1;
    for (let n: Element | null = el; n; n = n.parentElement) {
      const s = getComputedStyle(n);
      opacity *= Number(s.opacity);
      if (s.display === "none") problems.push("display none");
      if (s.visibility !== "visible")
        problems.push(`visibility ${s.visibility}`);
    }
    if (opacity < 0.99) problems.push(`opacity ${opacity}`);
    const own = getComputedStyle(el);
    if (own.fontSize === "0px") problems.push("font-size 0");
    if (/^rgba\(.*,\s*0\)$/.test(own.color) || own.color === "transparent")
      problems.push("transparent text");
    const box = el.getBoundingClientRect();
    if (!box.width || !box.height) problems.push("no size");
    return problems;
  });
}

/** The ink the page's own stylesheet applies, as a custom property and as a text colour. */
const appliedInk = (page: Page) =>
  page.evaluate(() => ({
    token: getComputedStyle(document.documentElement)
      .getPropertyValue("--ink")
      .trim()
      .toLowerCase(),
    rgb: getComputedStyle(document.querySelector("h1, h2, h3") as Element)
      .color,
  }));

test("control: hidden, faded and unthemed copy is told apart", async ({
  page,
}) => {
  await page.setContent(
    `<html data-theme="dark"><body>
      <p id="ok">ok</p>
      <p id="faded" style="opacity:0">faded</p>
      <div style="opacity:0"><p id="parent">parent</p></div>
      <p id="hidden" style="visibility:hidden">hidden</p>
      <p id="clear" style="color:rgba(0,0,0,0)">clear</p>
      <p id="tiny" style="font-size:0">tiny</p>
      <h3 id="head">head</h3></body></html>`
  );
  expect(await unseen(page.locator("#ok"))).toEqual([]);
  for (const id of ["faded", "parent", "hidden", "clear", "tiny"])
    expect(await unseen(page.locator(`#${id}`)), id).not.toEqual([]);
  // A dark attribute with no dark rule behind it applies no dark ink.
  expect((await appliedInk(page)).token).not.toBe(INK.dark.token);
});

test.describe("copy follows the CV", () => {
  for (const width of WIDTHS)
    for (const theme of THEMES)
      test(`${width} ${theme}`, async ({ page }, testInfo) => {
        chromiumOnly(testInfo);
        await page.setViewportSize(SIZES[width]);
        await page.emulateMedia({ colorScheme: theme });
        await page.goto("/seth");
        // The theme really applied: the page's own attribute, and the
        // browser's scheme, both match the case.
        await expect(page.locator("html"), "the applied theme").toHaveAttribute(
          "data-theme",
          theme
        );
        expect(
          await page.evaluate(
            () => matchMedia("(prefers-color-scheme: dark)").matches
          ),
          "the emulated scheme"
        ).toBe(theme === "dark");

        // The case's own palette is the one applied.
        const ink = await appliedInk(page);
        expect(ink.token, `${theme} ink`).toBe(INK[theme].token);
        expect(ink.rgb, `${theme} heading colour`).toBe(INK[theme].rgb);

        // Each text is the whole text of its element and is really seen.
        const shown = async (locator: Locator, text: string, label: string) => {
          await expect(locator, label).toHaveText(text);
          await expect(locator, `${label} is visible`).toBeVisible();
          expect(await unseen(locator), `${label} is seen`).toEqual([]);
        };
        await shown(
          page.getByText(HEADLINE, { exact: true }),
          HEADLINE,
          "the headline"
        );
        await expect(
          page.getByText(HEADLINE, { exact: true }),
          "one headline"
        ).toHaveCount(1);
        await expect(
          page.getByText(OLD_HEADLINE),
          "the old headline"
        ).toHaveCount(0);

        const jobs = page.locator(
          '[data-board-section="seth/highlights"] ol > li'
        );
        await expect(jobs, "three jobs").toHaveCount(JOBS.length);
        for (const [i, job] of JOBS.entries()) {
          const row = jobs.nth(i);
          await shown(row.locator("h3"), job.title, `${job.title} title`);
          await shown(row.locator("div > p"), job.dates, `${job.title} dates`);
          await shown(row.locator(":scope > p"), job.text, `${job.title} text`);
        }

        const cards = page.locator(
          '[data-board-section="seth/clients"] ol > li'
        );
        await expect(cards, "four client cards").toHaveCount(CLIENTS.length);
        for (const [i, name] of CLIENTS.entries()) {
          const card = cards.nth(i);
          await shown(card.locator("h3"), name, `${name} card`);
          await expect(
            card.locator("dt", { hasText: /^Role$/ }),
            `${name} has one Role`
          ).toHaveCount(1);
          await shown(
            card.locator("dt:text-is('Role')"),
            "Role",
            `${name} label`
          );
          await shown(
            card.locator("dt:text-is('Role') + dd"),
            ROLE,
            `${name} role`
          );
        }
      });
});

// ---------------------------------------------------------------------------
// AC2: the numbers.

/**
 * A whole numeric expression: "1K+", "99.9%", "$300K", "24/7", "5 minutes",
 * with any sign, spaced or not, in front. It never starts or ends inside a longer word or
 * number, so "11K+", "-5 minutes" and "5 minutesx" are read as themselves.
 */
const NUMBER =
  /(?:[-+\u00b1\u2212\u2013\u2014]\s*|(?<![A-Za-z0-9]))\$?\d+(?:[.,]\d+)*(?:[KMB]?\+|[KMB]\b|%|\/\d+)?(?: (?:minutes?|seconds?))?(?![A-Za-z0-9])/g;

interface Metrics {
  strings: string[];
}
const metrics = JSON.parse(read(FIXTURE)) as Metrics;
const numbersIn = (text: string) => text.match(NUMBER) ?? [];
/** Digits left over once every expression is taken out: a number the pattern could not read. */
const strayDigits = (text: string) =>
  text.replace(NUMBER, "").match(/\d+/g) ?? [];

test.describe("numbers come from the CV", () => {
  test("the fixture holds exactly the CV strings", () => {
    expect(metrics.strings).toEqual([
      "1K+",
      "500K+",
      "5 minutes",
      "3 seconds",
      "10K+",
      "10M+",
      "99.9%",
      "20+",
      "$300K",
      "24/7",
      "300K+",
      "200+",
    ]);
  });

  test("the expression pattern reads a sentence as intended", () => {
    expect(
      numbersIn("up 5 minutes to 3 seconds, $300K, 99.9% and 24/7 with 1K+")
    ).toEqual(["5 minutes", "3 seconds", "$300K", "99.9%", "24/7", "1K+"]);
  });

  // Controls: a changed expression is read whole, so it is not an approved one.
  const CONTROLS: [string, string[]][] = [
    ["cut from -5 minutes", ["-5 minutes"]],
    ["cut from \u00b15 minutes", ["\u00b15 minutes"]],
    ["cut from - 5 minutes", ["- 5 minutes"]],
    ["cut from + 5 minutes", ["+ 5 minutes"]],
    ["cut from x-5 minutes", ["-5 minutes"]],
    ["cut from 15 minutes", ["15 minutes"]],
    ["serving 11K+ agents", ["11K+"]],
    ["serving 21K+ agents", ["21K+"]],
    ["saving $3000K", ["$3000K"]],
    ["after 5 minutesx", ["5"]],
  ];
  for (const [sentence, wanted] of CONTROLS)
    test(`control: "${sentence}" is read as ${wanted.join(" and ")}`, () => {
      expect(numbersIn(sentence)).toEqual(wanted);
      for (const w of wanted) expect(metrics.strings).not.toContain(w);
    });

  test("control: a number the pattern cannot read is reported", () => {
    expect(strayDigits("about x5 minutes")).toEqual(["5"]);
  });

  // The numbers in the sentences the page is built from.
  const seth = PEOPLE.find((p) => p.id === "seth")!;
  const all = seth.profile.highlights.flatMap((h) => numbersIn(h.text));
  for (const expression of all)
    test(`"${expression}" is a CV string`, () => {
      expect(metrics.strings).toContain(expression);
    });
  for (const h of seth.profile.highlights)
    test(`${h.title}: no number is left unread`, () => {
      expect(strayDigits(h.text)).toEqual([]);
    });

  test("every CV string is used, and the page carries the same sentences", async ({
    page,
  }, testInfo) => {
    chromiumOnly(testInfo);
    expect([...new Set(all)].sort()).toEqual([...metrics.strings].sort());
    await page.goto("/seth");
    const shown = await page
      .locator('[data-board-section="seth/highlights"] ol > li > p')
      .allTextContents();
    expect(shown.flatMap(numbersIn).sort()).toEqual([...all].sort());
  });
});

// ---------------------------------------------------------------------------
// AC3: the fidelity rows, and the two plants.

const ROWS = ["seth/title", "seth/clients", "seth/highlights"];
const PLANT_ROW = "seth/highlights";
const PLANT_KEY = "heading:1";
const PLANT_COLOR = "rgba(200, 0, 0, 1)";

/** A browser whose contexts carry one more stylesheet: a planted drift in the built page. */
function withBuiltDrift(browser: Browser, css: string): Browser {
  const script = `document.addEventListener("DOMContentLoaded", () => { const s = document.createElement("style"); s.textContent = ${JSON.stringify(css)}; document.head.append(s); });`;
  return new Proxy(browser, {
    get(target, key) {
      if (key === "newContext")
        return async (...args: Parameters<Browser["newContext"]>) => {
          const ctx = await target.newContext(...args);
          await ctx.addInitScript({ content: script });
          return ctx;
        };
      const value = Reflect.get(target, key) as unknown;
      return typeof value === "function"
        ? (value as (...a: unknown[]) => unknown).bind(target)
        : value;
    },
  });
}

test("PRV-38 fidelity rows", async ({ browser }, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(1_800_000);
  const baseURL = String(testInfo.project.use.baseURL);
  const only = { rows: ROWS, states: ["default"], rm: false };
  const wanted = ROWS.flatMap((row) =>
    WIDTHS.flatMap((width) =>
      THEMES.map((theme) => `${row} default ${width} ${theme}`)
    )
  );
  expect(JSON.parse(read(MERGED))).toContain("PRV-38");
  // Only PRV-38's own PR leaves deviations.md alone; later PRs may add rows.
  const own = ownPr();
  if ("range" in own)
    expect(
      spawnSync(
        "git",
        ["diff", "--quiet", own.range.base, own.range.head, "--", DEVIATIONS],
        {
          cwd: ROOT,
        }
      ).status,
      "deviations.md equals the PR base"
    ).toBe(0);

  // The run: every owed comparison is made, and none fails.
  const clean = await checkSite({
    dir: path.join(ROOT, BOARDS),
    baseURL,
    browser,
    only,
  });
  expect([...clean.checked].sort()).toEqual([...wanted].sort());
  expect(clean.failures.map(describeFailure)).toEqual([]);

  // Plant 1, in the built page: the first job's title in red.
  const built = await checkSite({
    dir: path.join(ROOT, BOARDS),
    baseURL,
    browser: withBuiltDrift(
      browser,
      `[data-board-section="${PLANT_ROW}"] ol > li:nth-child(1) h3 { color: ${PLANT_COLOR} !important; }`
    ),
    only: { ...only, rows: [PLANT_ROW] },
  });
  for (const width of WIDTHS)
    for (const theme of THEMES) {
      const hit = built.failures.filter(
        (f) =>
          f.section === PLANT_ROW &&
          f.property === `key ${PLANT_KEY} color` &&
          f.width === String(width) &&
          f.theme === theme
      );
      expect(hit, `the built plant at ${width} ${theme}`).toHaveLength(1);
      expect(hit[0].actual, `the built plant at ${width} ${theme}`).toBe(
        PLANT_COLOR
      );
      testInfo.annotations.push({
        type: "built plant",
        description: describeFailure(hit[0]),
      });
    }
});

test("control: the boards cache is found as a relative or an absolute path", () => {
  expect(cacheDir(undefined)).toBe(path.join(ROOT, ".cache/boards"));
  expect(cacheDir("somewhere/else")).toBe(path.join(ROOT, "somewhere/else"));
  expect(cacheDir("/an/absolute/cache")).toBe("/an/absolute/cache");
});

// Plant 2, in a board: the board's own HTML changes, its pin follows, and the
// board is regenerated (in a scratch copy of docs/boards) before the site is
// compared with it. It needs the pinned canvas runtime, which CI does not have.
/** The boards cache: relative to the repository, or absolute as given. */
const cacheDir = (value: string | undefined) =>
  path.resolve(ROOT, value || ".cache/boards");
const RUNTIME_CACHE = cacheDir(process.env.BOARDS_CACHE);
const PLANT_BOARD = "pages-seth-phone.dc.html";
const PLANT_TITLE = "Tech Lead, First Mate Technologies";

test("PRV-38 fidelity rows, board plant regenerated", async ({
  browser,
}, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(3_600_000);
  const runtime = path.join(RUNTIME_CACHE, "support.js");
  // Only CI may do without the pinned runtime; a local run that cannot find it fails.
  if (process.env.GITHUB_ACTIONS === "true")
    test.skip(!existsSync(runtime), "CI has no pinned canvas runtime");
  expect(
    existsSync(runtime),
    `the pinned canvas runtime is at ${runtime} (set BOARDS_CACHE to its directory)`
  ).toBe(true);
  const baseURL = String(testInfo.project.use.baseURL);
  const copy = mkdtempSync(path.join(tmpdir(), "prv-38-boards-"));
  try {
    cpSync(path.join(ROOT, BOARDS), copy, { recursive: true });
    const file = path.join(copy, PLANT_BOARD);
    const html = readFileSync(file, "utf8");
    const heading = new RegExp(`(<h3 style="[^"]*)(">${PLANT_TITLE}</h3>)`);
    expect(heading.test(html), "the job title's heading is in the board").toBe(
      true
    );
    const planted = html.replace(heading, "$1 color: #c80000;$2");
    expect(planted, "the board changed").not.toBe(html);
    writeFileSync(file, planted);
    const manifestFile = path.join(copy, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestFile, "utf8")) as Manifest;
    manifest.boards[PLANT_BOARD].sha256 = sha256(Buffer.from(planted));
    writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + "\n");
    await regen({
      dir: copy,
      boards: [PLANT_BOARD],
      cache: RUNTIME_CACHE,
      log: () => {},
    });

    const boarded = await checkSite({
      dir: copy,
      baseURL,
      browser,
      only: {
        rows: [PLANT_ROW],
        states: ["default"],
        rm: false,
        widths: ["390"],
      },
    });
    for (const theme of THEMES) {
      const hit = boarded.failures.filter(
        (f) =>
          f.section === PLANT_ROW &&
          f.property === `key ${PLANT_KEY} color` &&
          f.width === "390" &&
          f.theme === theme
      );
      expect(hit, `the board plant at 390 ${theme}`).toHaveLength(1);
      expect(hit[0].expected, `the board plant at 390 ${theme}`).toBe(
        PLANT_COLOR
      );
      testInfo.annotations.push({
        type: "board plant",
        description: describeFailure(hit[0]),
      });
    }
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// AC4: the scope.

const REF_DIRS = SETH_BOARDS.map(
  (b) => `${BOARDS}/ref/${b.replace(/\.dc\.html$/, "")}/`
);
const WHOLE = [
  PEOPLE_FILE,
  ...SETH_BOARDS.map((b) => `${BOARDS}/${b}`),
  MANIFEST,
  SPEC_JSON,
  MERGED,
  SPEC_FILE,
  FIXTURE,
  TICKET,
];

/** Changes outside the files the ticket allows, as "<status> <file>". */
const outsideScope = (changes: [string, string][]) =>
  changes
    .filter(
      ([, f]) => !WHOLE.includes(f) && !REF_DIRS.some((d) => f.startsWith(d))
    )
    .map(([s, f]) => `${s} ${f}`);

/** `text` with every ticket replacement applied, each found as often as expected. */
function replaced(text: string) {
  const out = { text, problems: [] as string[] };
  for (const [from, to, count] of REPLACEMENTS) {
    const found = out.text.split(from).length - 1;
    if (found !== count)
      out.problems.push(`${from}: found ${found}, wanted ${count}`);
    out.text = out.text.split(from).join(to);
  }
  return out;
}

/**
 * A TypeScript source as comparable pieces: each comment and string literal
 * exactly as written, and the code between them with its whitespace (which
 * prettier lays out) squeezed out.
 */
function pieces(source: string): string[] {
  const literal =
    /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g;
  const out: string[] = [];
  let at = 0;
  for (const m of source.matchAll(literal)) {
    out.push(source.slice(at, m.index).replace(/\s+/g, ""));
    out.push(m[0]);
    at = m.index + m[0].length;
  }
  out.push(source.slice(at).replace(/\s+/g, ""));
  return out;
}

/** What differs in content/people.ts from the base beyond the ticket's replacements. */
function peopleProblems(base: string, head: string): string[] {
  const problems: string[] = [];
  const was = pieces(base);
  for (const [from, to, count] of REPLACEMENTS) {
    const whole = `"${from}"`;
    const found = was.filter((x) => x === whole).length;
    if (found !== count)
      problems.push(`${from}: a whole string ${found} times, wanted ${count}`);
    for (let i = 0; i < was.length; i++)
      if (was[i] === whole) was[i] = `"${to}"`;
  }
  const now = pieces(head);
  if (now.length !== was.length)
    problems.push(`${now.length} pieces, wanted ${was.length}`);
  for (let i = 0; i < Math.min(now.length, was.length); i++)
    if (now[i] !== was[i]) {
      problems.push(`piece ${i} differs: ${now[i].slice(0, 80)}`);
      break;
    }
  return problems;
}

/** The PR's own changes: the head against where it left the base. */
const forkOf = (base: string, head: string) =>
  git(["merge-base", base, head]).trim();

const sha256File = (sha: string, file: string) =>
  sha256(gitBuffer(["cat-file", "blob", `${sha}:${file}`]));

/** What differs in spec.json and ref/ beyond the two seth boards' regenerated entries. */
function specProblems(
  was: string,
  now: string,
  listing: string[],
  blobSha: (file: string) => string | null,
  pins: Record<string, string>
): string[] {
  const problems: string[] = [];
  const a = JSON.parse(was) as Record<string, unknown>;
  const b = JSON.parse(now) as Record<string, unknown>;
  const boardsA = (a.boards ?? {}) as Record<string, unknown>;
  const boardsB = (b.boards ?? {}) as Record<string, unknown>;
  const restA = { ...a };
  const restB = { ...b };
  delete restA.boards;
  delete restB.boards;
  if (JSON.stringify(restA) !== JSON.stringify(restB))
    problems.push("spec.json: a top-level field changed");
  if (
    JSON.stringify(Object.keys(boardsA)) !==
    JSON.stringify(Object.keys(boardsB))
  )
    problems.push("spec.json: the set of boards changed");
  for (const name of Object.keys(boardsB))
    if (
      !(SETH_BOARDS as readonly string[]).includes(name) &&
      JSON.stringify(boardsA[name]) !== JSON.stringify(boardsB[name])
    )
      problems.push(`spec.json: ${name} changed`);
  // Each regenerated board: its shots are exactly the files in its ref/
  // directory, and each file is the shot's recorded hash.
  const spec = unpackSpec(now);
  for (const name of SETH_BOARDS) {
    // The board's HTML changed, so its entry is new: made from the pinned
    // board, and not the base's.
    if (JSON.stringify(boardsA[name]) === JSON.stringify(boardsB[name]))
      problems.push(`${name}: its spec entry is the base's, not regenerated`);
    if (spec.boards[name].board !== pins[name])
      problems.push(
        `${name}: its spec entry was not made from the pinned board`
      );
    const dir = `${BOARDS}/ref/${name.replace(/\.dc\.html$/, "")}/`;
    const shots = new Map<string, string>();
    for (const capture of Object.values(spec.boards[name].captures))
      for (const row of Object.values(capture.rows))
        if (row?.shot) shots.set(`${BOARDS}/${row.shot}`, row.shotSha ?? "");
    const files = listing.filter((f) => f.startsWith(dir)).sort();
    if (JSON.stringify(files) !== JSON.stringify([...shots.keys()].sort()))
      problems.push(`${name}: its ref/ files are not exactly its shots`);
    for (const [file, want] of shots)
      if (blobSha(file) !== want)
        problems.push(`${name}: ${file} is not the recorded shot`);
  }
  return problems;
}

test("changes stay within PRV-38 scope", async ({}, testInfo) => {
  chromiumOnly(testInfo);
  const own = ownPr();
  test.skip(
    "skip" in own,
    `${"skip" in own ? own.skip : ""}: PRV-38's scope is checked on its own PR.`
  );
  const { base: tip, head } = (own as { range: PrRange }).range;
  // Only this PR's own changes count: a base that has moved on is not its doing.
  const base = forkOf(tip, head);
  const changes = git(["diff", "--name-status", "--no-renames", base, head])
    .split("\n")
    .filter(Boolean)
    .map((l) => l.split("\t") as [string, string]);
  expect(outsideScope(changes)).toEqual([]);

  // Control: the boundary catches what it should and lets through what it should.
  expect(
    outsideScope([
      ["M", "docs/boards/deviations.md"],
      ["M", "docs/boards/ref/pages-christine-phone/x.webp"],
      ["M", "docs/boards/ref/pages-seth-phone/x.webp"],
      ["D", "docs/boards/ref/range-profile-seth-desktop/y.webp"],
      ["M", "docs/boards/pages-christine-phone.dc.html"],
      ["M", "e2e/profiles.spec.ts"],
      ["M", "components/profile/Profile.tsx"],
      ["M", "docs/boards/stickies.json"],
    ])
  ).toEqual([
    "M docs/boards/deviations.md",
    "M docs/boards/ref/pages-christine-phone/x.webp",
    "M docs/boards/pages-christine-phone.dc.html",
    "M e2e/profiles.spec.ts",
    "M components/profile/Profile.tsx",
    "M docs/boards/stickies.json",
  ]);

  // The seth entry: the file is the base with the replacements, string for
  // string, and nothing else; prettier's layout between them aside.
  const wasPeople = showAt(base, PEOPLE_FILE);
  const nowPeople = showAt(head, PEOPLE_FILE);
  expect(peopleProblems(wasPeople, nowPeople)).toEqual([]);
  expect(nowPeople).not.toBe(wasPeople);
  // Controls: an edit inside a string, a new field and a whitespace edit in
  // a string are each caught.
  expect(
    peopleProblems(
      wasPeople,
      nowPeople.replace("production systems", "productionsystems")
    ),
    "a whitespace edit inside a string"
  ).not.toEqual([]);
  expect(
    peopleProblems(wasPeople, nowPeople.replace("Migo", "Mig0")),
    "a word changed"
  ).not.toEqual([]);
  expect(
    peopleProblems(wasPeople, nowPeople.replace('role: "Lead', 'role: " Lead')),
    "a leading space in the role"
  ).not.toEqual([]);
  expect(
    peopleProblems(
      wasPeople,
      nowPeople.replace("  fact:", "  extra: 1,\n  fact:")
    ),
    "a new field"
  ).not.toEqual([]);

  // The boards: the replacements only, so every element and attribute stays.
  for (const board of SETH_BOARDS) {
    const file = `${BOARDS}/${board}`;
    const made = replaced(showAt(base, file));
    expect(made.problems).toEqual([]);
    expect(
      showAt(head, file),
      `${board} is the base with the replacements`
    ).toBe(made.text);
  }

  // manifest.json: the two boards' hashes change, nothing else.
  const manifest = JSON.parse(showAt(head, MANIFEST)) as Manifest;
  const wasManifest = JSON.parse(showAt(base, MANIFEST)) as Manifest;
  for (const board of SETH_BOARDS) {
    expect(manifest.boards[board].sha256, `${board} pin`).toBe(
      sha256(Buffer.from(showAt(head, `${BOARDS}/${board}`)))
    );
    wasManifest.boards[board].sha256 = manifest.boards[board].sha256;
  }
  expect(manifest).toEqual(wasManifest);

  // spec.json and ref/: only the two seth boards' entries and exactly their shots.
  const listing = git([
    "ls-tree",
    "-r",
    "--name-only",
    head,
    "--",
    `${BOARDS}/ref/`,
  ])
    .split("\n")
    .filter(Boolean);
  const wasSpecText = showAt(base, SPEC_JSON);
  const nowSpecText = showAt(head, SPEC_JSON);
  const hashOf = (file: string) => {
    try {
      return sha256File(head, file);
    } catch {
      return null;
    }
  };
  const pins = Object.fromEntries(
    SETH_BOARDS.map((b) => [b, manifest.boards[b].sha256])
  );
  expect(specProblems(wasSpecText, nowSpecText, listing, hashOf, pins)).toEqual(
    []
  );
  // Controls: a top-level change, another board's entry, a stray file in an
  // allowed directory and a shot that is not the recorded one are each caught.
  const raw = JSON.parse(nowSpecText) as { version: number };
  expect
    .soft(
      specProblems(
        wasSpecText,
        JSON.stringify({ ...raw, version: raw.version + 1 }),
        listing,
        hashOf,
        pins
      ),
      "a top-level change"
    )
    .toContain("spec.json: a top-level field changed");
  expect
    .soft(
      specProblems(
        wasSpecText,
        nowSpecText,
        [...listing, REF_DIRS[1] + "stray.txt"],
        hashOf,
        pins
      ),
      "a stray file in an allowed directory"
    )
    .toContain(`${SETH_BOARDS[1]}: its ref/ files are not exactly its shots`);
  expect
    .soft(
      specProblems(
        wasSpecText,
        nowSpecText,
        listing,
        () => "0".repeat(64),
        pins
      ),
      "a shot that is not the recorded one"
    )
    .not.toEqual([]);
  const other = JSON.parse(nowSpecText) as {
    boards: Record<string, { width?: string }>;
  };
  other.boards["pages-christine-phone.dc.html"].width = "x";
  expect
    .soft(
      specProblems(wasSpecText, JSON.stringify(other), listing, hashOf, pins),
      "another board's entry"
    )
    .toContain("spec.json: pages-christine-phone.dc.html changed");
  // One board left on its base entry (its files then still match the entry,
  // as they would after a stale regeneration) is caught.
  for (const board of SETH_BOARDS) {
    const stale = JSON.parse(nowSpecText) as {
      boards: Record<string, unknown>;
    };
    stale.boards[board] = (JSON.parse(wasSpecText) as typeof stale).boards[
      board
    ];
    expect
      .soft(
        specProblems(wasSpecText, JSON.stringify(stale), listing, hashOf, pins),
        `${board} on its base entry`
      )
      .toContain(`${board}: its spec entry is the base's, not regenerated`);
  }

  // ref/: only the two seth boards' directories change.
  const refs = changes
    .map(([, f]) => f)
    .filter((f) => f.startsWith(`${BOARDS}/ref/`));
  expect(refs.length).toBeGreaterThan(0);
  expect(refs.filter((f) => !REF_DIRS.some((d) => f.startsWith(d)))).toEqual(
    []
  );

  // merged.json: PRV-38 appended last, nothing else.
  expect(JSON.parse(showAt(head, MERGED))).toEqual([
    ...(JSON.parse(showAt(base, MERGED)) as string[]),
    "PRV-38",
  ]);

  // deviations.md: untouched.
  expect(changes.map(([, f]) => f)).not.toContain(DEVIATIONS);
});

// ---------------------------------------------------------------------------
// AC5: the CV's phone number and personal email stay off the page and out of
// the PR. The values come from the environment, only in a local run.

/** The files, by name, in `files` that hold the phone number or the email. */
function leaks(
  files: { name: string; text: string }[],
  phone: string,
  email: string
): string[] {
  // The number in full and, past a country code, as the national number,
  // with any spaces, brackets or dashes between its digits.
  const digits = phone.replace(/\D/g, "");
  const loose = new RegExp(
    [digits, digits.slice(-10)]
      .map((d) => d.split("").join("[\\s().\\-]*"))
      .join("|")
  );
  return files
    .filter(
      ({ text }) =>
        text.includes(phone) ||
        loose.test(text) ||
        text.toLowerCase().includes(email.toLowerCase())
    )
    .map((f) => f.name);
}

/**
 * What a visitor can read or a crawler can see on the loaded page: the
 * markup as served and as rendered, the rendered text as it reads, and the
 * text with the tags dropped, so a number split across inline elements
 * still reads as one.
 */
async function pageTexts(page: Page, served = ""): Promise<string> {
  const rendered = await page.evaluate(() => ({
    html: document.documentElement.outerHTML,
    inner: document.body.innerText,
    text: document.documentElement.textContent ?? "",
  }));
  return [
    served,
    rendered.html,
    rendered.inner,
    rendered.text,
    rendered.html.replace(/<[^>]*>/g, ""),
  ].join("\n");
}

/**
 * The paths a diff's `--name-status -z` output says are changed and not
 * deleted. A path is left out only when its status is D; every other path,
 * whatever its type, is returned to be read.
 */
function notDeleted(nameStatusZ: string): string[] {
  const t = nameStatusZ.split("\0").filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i + 1 < t.length; i += 2)
    if (t[i] !== "D") out.push(t[i + 1]);
  return out;
}

/** Every path the PR changes and does not delete. */
const changedPaths = (base: string, head: string): string[] =>
  notDeleted(git(["diff", "-z", "--name-status", "--no-renames", base, head]));

/** Reads each path at the head; a path that cannot be read is reported, never skipped. */
function readAll(
  head: string,
  names: string[],
  read: (sha: string, name: string) => Buffer = (sha, name) =>
    gitBuffer(["cat-file", "blob", `${sha}:${name}`])
): { files: { name: string; text: string }[]; unreadable: string[] } {
  const files: { name: string; text: string }[] = [];
  const unreadable: string[] = [];
  for (const name of names) {
    try {
      files.push({ name, text: read(head, name).toString("latin1") });
    } catch {
      unreadable.push(name);
    }
  }
  return { files, unreadable };
}

test("CV contact check finds a planted number and address", async ({
  page,
}) => {
  // Made-up values: the check's own control.
  const phone = ["+1", "555", "010", "4477"].join(" ");
  const email = "someone.private@example.invalid";
  const files = [
    { name: "plain", text: "<p>nothing to see</p>" },
    { name: "phone", text: "<a>call 1 (555) 010-4477</a>" },
    { name: "email", text: `mailto:${email.toUpperCase()}` },
    { name: "digits", text: "<a>call 15550104477</a>" },
  ];
  expect(leaks(files, phone, email)).toEqual(["phone", "email", "digits"]);

  // A number split across inline elements reads as one on the page.
  await page.setContent(
    "<p>call <span>+1 555</span><span> 010 4477</span> today</p>"
  );
  const texts = await pageTexts(page);
  expect(leaks([{ name: "split", text: texts }], phone, email)).toEqual([
    "split",
  ]);
  expect(
    leaks([{ name: "markup only", text: await page.content() }], phone, email),
    "the markup alone misses it"
  ).toEqual([]);

  // Only a D status drops a path: a type change or an addition is still read.
  expect(notDeleted("D\0gone\0M\0a\0T\0b\0A\0c\0")).toEqual(["a", "b", "c"]);

  // A path that cannot be read is reported by name, not scanned as empty.
  const failing = readAll("HEAD", ["a", "b"], (_sha, name) => {
    if (name === "b") throw new Error("no such blob");
    return Buffer.from("fine");
  });
  expect(failing.unreadable).toEqual(["b"]);
  expect(failing.files.map((f) => f.name)).toEqual(["a"]);
});

test("CV contact details stay off the page", async ({ page }, testInfo) => {
  chromiumOnly(testInfo);
  const phone = process.env.CV_PRIVATE_PHONE?.trim();
  const email = process.env.CV_PRIVATE_EMAIL?.trim();
  test.skip(
    !phone || !email,
    "CV_PRIVATE_PHONE and CV_PRIVATE_EMAIL are set in a local run only"
  );
  const response = await page.goto("/seth");
  const texts = await pageTexts(page, await response!.text());
  expect(leaks([{ name: "/seth", text: texts }], phone!, email!)).toEqual([]);

  const range = prRange();
  expect(range, "a range to judge").not.toBeNull();
  const base = forkOf(range!.base, range!.head);
  const names = changedPaths(base, range!.head);
  expect(names.length).toBeGreaterThan(0);
  // Every changed path, whatever its type, is read; one that cannot be is a failure.
  const { files, unreadable } = readAll(range!.head, names);
  expect(unreadable, "paths that could not be read").toEqual([]);
  expect(files.length, "files scanned").toBe(names.length);
  expect(leaks(files, phone!, email!)).toEqual([]);
});
