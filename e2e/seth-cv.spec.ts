import {
  mkdtempSync,
  cpSync,
  rmSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, type Browser, type TestInfo } from "@playwright/test";
import { PEOPLE } from "../content/people";
import { checkSite } from "../scripts/boards/check";
import { describe as describeFailure } from "../scripts/boards/compare";
import {
  packSpec,
  readSpec,
  sha256,
  unpackSpec,
  type Manifest,
} from "../scripts/boards/model";
import { git, prRange, ROOT, type PrRange } from "./support/git";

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

test.describe("copy follows the CV", () => {
  for (const width of WIDTHS)
    for (const theme of THEMES)
      test(`${width} ${theme}`, async ({ page }, testInfo) => {
        chromiumOnly(testInfo);
        await page.setViewportSize(SIZES[width]);
        await page.emulateMedia({ colorScheme: theme });
        await page.goto("/seth");

        await expect(
          page.getByText(HEADLINE, { exact: true }),
          "the headline"
        ).toHaveCount(1);
        await expect(
          page.getByText(HEADLINE, { exact: true }),
          "the headline is visible"
        ).toBeVisible();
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
          await expect(row.locator("h3"), `${job.title} title`).toHaveText(
            job.title
          );
          await expect(row.locator("div > p"), `${job.title} dates`).toHaveText(
            job.dates
          );
          await expect(
            row.locator(":scope > p"),
            `${job.title} text`
          ).toHaveText(job.text);
        }

        const cards = page.locator(
          '[data-board-section="seth/clients"] ol > li'
        );
        await expect(cards, "four client cards").toHaveCount(CLIENTS.length);
        for (const [i, name] of CLIENTS.entries()) {
          const card = cards.nth(i);
          await expect(card.locator("h3"), `${name} card`).toHaveText(name);
          await expect(
            card.locator("dt", { hasText: /^Role$/ }),
            `${name} has one Role`
          ).toHaveCount(1);
          await expect(
            card.locator("dt:text-is('Role') + dd"),
            `${name} role`
          ).toHaveText(ROLE);
        }
      });
});

// ---------------------------------------------------------------------------
// AC2: the numbers.

/** A numeric expression: "1K+", "99.9%", "$300K", "24/7", "5 minutes". */
const NUMBER =
  /\$?\d+(?:\.\d+)?(?:[KM]\+|[KM]\b|\+|%|\/\d+)?(?: (?:minutes?|seconds?))?/g;

interface Metrics {
  strings: string[];
}
const metrics = JSON.parse(read(FIXTURE)) as Metrics;
const numbersIn = (text: string) => text.match(NUMBER) ?? [];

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

  // The numbers in the sentences the page is built from.
  const seth = PEOPLE.find((p) => p.id === "seth")!;
  const all = seth.profile.highlights.flatMap((h) => numbersIn(h.text));
  for (const expression of all)
    test(`"${expression}" is a CV string`, () => {
      expect(metrics.strings).toContain(expression);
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
  const range = prRange();
  if (range)
    expect(
      spawnSync(
        "git",
        ["diff", "--quiet", range.base, range.head, "--", DEVIATIONS],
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

  // Plant 2, in a board: the same key's reference colour changed in a copy.
  const copy = mkdtempSync(path.join(tmpdir(), "prv-38-boards-"));
  try {
    cpSync(path.join(ROOT, BOARDS), copy, { recursive: true });
    const spec = readSpec(path.join(copy, "spec.json"));
    // Every undrawn-in-motion state of the row: "default", and "default"
    // before a deviation expires ("default+pre-D5"), in both themes.
    let planted = 0;
    for (const name of SETH_BOARDS)
      for (const [captureKey, capture] of Object.entries(
        spec.boards[name].captures
      )) {
        if (!/^(light|dark)\/default(\+[^/]*)?$/.test(captureKey)) continue;
        const key = capture.rows[PLANT_ROW]?.keys.find(
          (k) => k.key === PLANT_KEY
        );
        if (!key) continue;
        key.color = PLANT_COLOR;
        planted++;
      }
    expect(planted, "captures planted").toBeGreaterThanOrEqual(4);
    writeFileSync(path.join(copy, "spec.json"), packSpec(spec));
    const boarded = await checkSite({
      dir: copy,
      baseURL,
      browser,
      only: { ...only, rows: [PLANT_ROW] },
    });
    for (const width of WIDTHS)
      for (const theme of THEMES) {
        const hit = boarded.failures.filter(
          (f) =>
            f.section === PLANT_ROW &&
            f.property === `key ${PLANT_KEY} color` &&
            f.width === String(width) &&
            f.theme === theme
        );
        expect(hit, `the board plant at ${width} ${theme}`).toHaveLength(1);
        expect(hit[0].expected, `the board plant at ${width} ${theme}`).toBe(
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

const squash = (s: string) => s.replace(/\s+/g, "");

/** `text` with every ticket replacement applied, each found as often as expected. */
function replaced(text: string, squashed: boolean) {
  const out = {
    text: squashed ? squash(text) : text,
    problems: [] as string[],
  };
  for (const [from, to, count] of REPLACEMENTS) {
    const a = squashed ? squash(from) : from;
    const b = squashed ? squash(to) : to;
    const found = out.text.split(a).length - 1;
    if (found !== count)
      out.problems.push(`${from}: found ${found}, wanted ${count}`);
    out.text = out.text.split(a).join(b);
  }
  return out;
}

test("changes stay within PRV-38 scope", async ({}, testInfo) => {
  chromiumOnly(testInfo);
  const own = ownPr();
  test.skip(
    "skip" in own,
    `${"skip" in own ? own.skip : ""}: PRV-38's scope is checked on its own PR.`
  );
  const { base, head } = (own as { range: PrRange }).range;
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

  // The seth entry: the file differs from the base by the replacements, and
  // nothing else (whitespace, which prettier lays out, aside).
  const people = replaced(showAt(base, PEOPLE_FILE), true);
  expect(people.problems).toEqual([]);
  expect(squash(showAt(head, PEOPLE_FILE))).toBe(people.text);
  expect(showAt(head, PEOPLE_FILE)).not.toBe(showAt(base, PEOPLE_FILE));
  // Control: one more change in the head is caught.
  expect(squash(showAt(head, PEOPLE_FILE).replace("Migo", "Mig0"))).not.toBe(
    people.text
  );

  // The boards: the replacements only, so every element and attribute stays.
  for (const board of SETH_BOARDS) {
    const file = `${BOARDS}/${board}`;
    const made = replaced(showAt(base, file), false);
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

  // spec.json: every other board's entry is the base's, byte for byte once unpacked.
  const spec = unpackSpec(showAt(head, SPEC_JSON));
  const wasSpec = unpackSpec(showAt(base, SPEC_JSON));
  expect(Object.keys(spec.boards)).toEqual(Object.keys(wasSpec.boards));
  const changed = Object.keys(spec.boards).filter(
    (b) => JSON.stringify(spec.boards[b]) !== JSON.stringify(wasSpec.boards[b])
  );
  expect(changed.sort()).toEqual([...SETH_BOARDS].sort());
  // Control: a change to another board's entry would show.
  expect(
    JSON.stringify(spec.boards["pages-christine-phone.dc.html"]) ===
      JSON.stringify({
        ...wasSpec.boards["pages-christine-phone.dc.html"],
        width: "x",
      })
  ).toBe(false);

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

test("CV contact check finds a planted number and address", () => {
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
  const html = (await response!.text()).concat(
    "\n",
    await page.evaluate(() => document.documentElement.outerHTML)
  );
  expect(leaks([{ name: "/seth", text: html }], phone!, email!)).toEqual([]);

  const range = prRange();
  expect(range, "a range to judge").not.toBeNull();
  const names = git([
    "diff",
    "--name-only",
    "--diff-filter=AM",
    "--no-renames",
    range!.base,
    range!.head,
  ])
    .split("\n")
    .filter(Boolean);
  expect(names.length).toBeGreaterThan(0);
  const files = names.map((name) => ({
    name,
    text: spawnSync("git", ["show", `${range!.head}:${name}`], {
      cwd: ROOT,
      maxBuffer: 256 * 1024 * 1024,
    }).stdout.toString("latin1"),
  }));
  expect(leaks(files, phone!, email!)).toEqual([]);
});
