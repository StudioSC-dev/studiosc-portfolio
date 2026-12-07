import { readFileSync } from "node:fs";
import path from "node:path";
import {
  expect,
  type Locator,
  type Page,
  type Request,
  type TestInfo,
} from "@playwright/test";
import { test } from "./support/test";
import { checkSite } from "../scripts/boards/check";
import { parseDeviations, type Sections } from "../scripts/boards/model";
import { rowStates } from "../scripts/boards/plan";
import {
  git,
  gitOk,
  prRange,
  ROOT,
  type Env,
  type PrRange,
} from "./support/git";
import { HOME_ROUTE } from "./support/home";
import { stubVercelInsights } from "./support/page";
import { firstLoadJs } from "./support/perf";

/**
 * PRV-7: the lab demos on the Mobile, AI features and 3D & motion plates, at
 * /preview/home while `rangeHome` is off. Boards: range-light-desktop (1440),
 * range-phone (390).
 */

const SIZES = {
  1440: { width: 1440, height: 900 },
  390: { width: 390, height: 844 },
} as const;
type Width = keyof typeof SIZES;

const TABS = [
  "Dashboards",
  "Finance",
  "Mobile",
  "AI features",
  "3D & motion",
  "Sites",
  "Testing",
];
const WORDS = [
  "dashboards",
  "finance apps",
  "mobile apps",
  "AI features",
  "3D scenes",
  "websites",
  "test suites",
];

/** The three lab plates: their tab, name, Built with value and demo marker. */
const LABS = [
  {
    index: 2,
    id: "mobile",
    tab: "Mobile",
    name: "Pocket habit tracker",
    builtWith: "React",
    // A string only the demo's own chunk holds.
    marker: "tick-in 200ms ease-out both",
  },
  {
    index: 3,
    id: "ai",
    tab: "AI features",
    name: "Form helper",
    builtWith: "React",
    marker: "stream-in 140ms ease-out both",
  },
  {
    index: 4,
    id: "3d",
    tab: "3D & motion",
    name: "Turntable scene",
    builtWith: "React and CSS 3D transforms",
    marker: "turn 14s linear infinite",
  },
] as const;

const LAB_LINE =
  "Nobody's hired us for one of these yet. We built this so you don't have to take our word for it.";
const PHONE_LAB_LINE =
  "A lab demo. Nobody's hired us for one of these yet, so we built one anyway.";
const CAPTIONS = [
  "A lab demo in a phone frame. Tick a habit; the count and the list answer straight away.",
  "A lab demo with a scripted draft that streams in word by word. The real one would call a language model.",
  "Pause the cube to hold its position, then play to resume the turn.",
];
const TURNTABLE_DESCRIPTION =
  "A six-sided CSS cube that turns while this plate is open.";
const SCRIPT_A =
  "Thanks for raising this, and sorry for the wait. Invoices now go out the same day they are approved, because approval has moved out of email and into the billing screen. If either client wants a copy resent, reply here and I will send it today.";
const SCRIPT_B =
  "Thanks for flagging the late invoices. I'll check what held them up and follow up with an update today.";

const SECTIONS = "docs/boards/sections.json";
const MERGED = "docs/boards/merged.json";
const DEVIATIONS = "docs/boards/deviations.md";
const SPEC_FILE = "e2e/lab.spec.ts";
const PRV7_ROWS = [
  "home/plate-mobile-interior",
  "home/plate-ai-interior",
  "home/plate-3d-interior",
];
const SCOPE = [
  "content/range.ts",
  "components/range/",
  SPEC_FILE,
  SECTIONS,
  MERGED,
  DEVIATIONS,
  "docs/tickets/PRV-7.md",
];

/**
 * P7-4's parent rows (owner, 2026-12-03): the 3D plate's frame and the Range
 * follow the interior's accepted height. Each is id, section, width, property,
 * board value and built value; each covers both 3D states and both themes.
 */
const PARENT_ROWS = [
  "P7-4w|home/plate-3d|1440|box height|482|462",
  "P7-4x|home/plate-3d|1440|key frame:0 height|482|462",
  "P7-4y|home/plate-3d|1440|key frame:0 aspect ratio|2.1909|2.2857",
  "P7-4z|home/plate-3d|1440|gap frame:0 to heading:0|-429|-409",
  "P7-4aa|home/plate-3d|390|key frame:0 height|511|515",
  "P7-4ab|home/plate-3d|390|key frame:0 aspect ratio|0.7006|0.6951",
  "P7-4ac|home/plate-3d|390|gap frame:0 to heading:0|-494|-498",
  "P7-4ad|home/range|1440|box height|630|610",
  "P7-4ae|home/range|1440|key peek-left height|482|462",
  "P7-4af|home/range|1440|key peek-left aspect ratio|0.3485|0.3636",
  "P7-4ag|home/range|1440|key peek-right height|482|462",
  "P7-4ah|home/range|1440|key peek-right aspect ratio|0.3485|0.3636",
  "P7-4ai|home/range|1440|key control:7 y|586|566",
  "P7-4aj|home/range|1440|key control:8 y|586|566",
  "P7-4ak|home/range|1440|key text:6 y|596|576",
  "P7-4al|home/range|1440|gap peek-left to peek-right|-482|-462",
  "P7-4am|home/range|1440|gap peek-right to text:0|-397.62|-379.42",
  "P7-4an|home/range|1440|gap text:5 to control:7|321.62|303.42",
  "P7-4ao|home/range|390|key control:9 y|643|647",
  "P7-4ap|home/range|390|key control:10 y|643|647",
  "P7-4aq|home/range|390|key text:0 y|653|657",
  "P7-4ar|home/range|390|gap control:7 to control:9|547|551",
];
const PARENT_REASON =
  "the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the parent rows follow the interior's accepted height (PRV-7 scope)";

/**
 * The four edits outside PRV-7's own files its amendment allows
 * (orchestrator, 2026-12-03): each file, the test the edit sits in, and the
 * exact lines it removes and adds. Merging PRV-7 expires D12 and D14 and builds
 * the lab interiors, which those inherited tests had not foreseen.
 */
const ALLOWED_EDITS = [
  {
    file: "e2e/range.spec.ts",
    test: "the whole shell",
    removed: [],
    added: [
      "      // A built lab interior is lab.spec's to check (PRV-7).",
      "      if (LAB[i] && built.includes(i)) continue;",
    ],
  },
  {
    file: "e2e/fidelity-harness.spec.ts",
    test: "credit links deferred on the interiors until PRV-8",
    removed: ["    // out until PRV-6, so its stages draw none)."],
    added: [
      "    // out until PRV-6, so its stages draw none), and one the check plans at",
      "    // the head's register: a stage whose rows have expired (D14 once PRV-7",
      "    // merges) is never read, so a plant there would go unseen.",
      "    const planned = new Set(",
      "      boardThemes(",
      "        head.sections,",
      "        RANGE_LIGHT,",
      "        head.manifest.boards[RANGE_LIGHT].width",
      "      ).flatMap((bt) =>",
      "        plannedCaptures(head.sections, bt, head.register).map((p) => p.key)",
      "      )",
      "    );",
      "          planned.has(k) &&",
    ],
  },
  {
    file: "e2e/real-plates.spec.ts",
    test: "static, phone-fit, small",
    removed: [
      "      Promise.all(document.getAnimations().map((a) => a.finished))",
    ],
    added: [
      "      // The turntable's cube turns for as long as its plate is open (PRV-7);",
      "      // an endless animation never finishes, so wait only on the rest.",
      "      Promise.all(",
      "        document",
      "          .getAnimations()",
      "          .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)",
      "          .map((a) => a.finished)",
      "      )",
    ],
  },
  {
    file: "e2e/people.spec.ts",
    test: "credit lines link the people",
    removed: [],
    added: [
      "      // A lab plate draws its demo but carries no credit line (D19, PRV-7).",
      '      if (RANGE_CATEGORIES[i].plate.kind === "lab") {',
      "        await expect(credit, at).toHaveCount(0);",
      "        continue;",
      "      }",
    ],
  },
] as const;

/**
 * What an allowed edit's diff (`git diff -U0`) does beyond its amendment: lines
 * removed or added other than its own, or a hunk outside its test's block in
 * the head's text.
 */
function editProblems(
  edit: (typeof ALLOWED_EDITS)[number],
  diff: string,
  headText: string
): string[] {
  const out: string[] = [];
  const lines = diff.split("\n");
  const removed = lines
    .filter((l) => l.startsWith("-") && !l.startsWith("---"))
    .map((l) => l.slice(1));
  const added = lines
    .filter((l) => l.startsWith("+") && !l.startsWith("+++"))
    .map((l) => l.slice(1));
  if (JSON.stringify(removed) !== JSON.stringify(edit.removed))
    out.push(`${edit.file}: removes other lines than the amendment's`);
  if (JSON.stringify(added) !== JSON.stringify(edit.added))
    out.push(`${edit.file}: adds other lines than the amendment's`);
  const head = headText.split("\n");
  const start = head.findIndex((l) => l.includes(`test("${edit.test}"`));
  const indent = start < 0 ? "" : /^ */.exec(head[start])![0];
  const end = head.findIndex((l, i) => i > start && l === `${indent}});`);
  for (const m of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const from = Number(m[1]);
    const to = from + Math.max(Number(m[2] ?? 1), 1) - 1;
    if (start < 0 || end < 0 || from <= start + 1 || to >= end + 1)
      out.push(
        `${edit.file}: a hunk at line ${from} is outside "${edit.test}"`
      );
  }
  return out;
}

const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const norm = (s: string) => s.replace(/\s+/g, " ").trim();

function chromiumOnly(testInfo: TestInfo) {
  test.skip(
    testInfo.project.name !== "chromium",
    "the lab plates are checked once, in Chromium, at the two board widths"
  );
}

async function open(page: Page, width: Width) {
  await page.setViewportSize(SIZES[width]);
  await stubVercelInsights(page);
  await page.goto(HOME_ROUTE);
}

const tabs = (page: Page) =>
  page.getByRole("group", { name: "Choose a category" }).getByRole("button");
const slides = (page: Page) =>
  page.locator('[aria-roledescription="slide"]:visible');
const demo = (page: Page, id: string) =>
  page.locator(`[data-lab-demo="${id}"]`);

async function pick(page: Page, index: number) {
  await tabs(page).nth(index).click();
  await expect(tabs(page).nth(index)).toHaveAttribute("aria-pressed", "true");
}

/** The page's HTML entities, decoded for the few the server writes. */
const decode = (html: string) =>
  html
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");

/** The demo ids, in LABS order. */
const DEMO_IDS = ["habit-tracker", "form-helper", "turntable"] as const;

/**
 * The production build's first-load chunks, by route, from its bundle stats
 * (`.next/diagnostics/route-bundle-stats.json`), as served paths. A chunk in
 * no route's first load is fetched on demand, as each demo's is.
 */
function firstLoadChunks(): Map<string, Set<string>> {
  const stats = JSON.parse(
    read(".next/diagnostics/route-bundle-stats.json")
  ) as { route: string; firstLoadChunkPaths: string[] }[];
  return new Map(
    stats.map((r) => [
      r.route,
      new Set(
        r.firstLoadChunkPaths.map((f) => f.replace(/^\.next\//, "/_next/"))
      ),
    ])
  );
}

/** The same-origin pathnames a page links to. */
const linkedPaths = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("a[href]")]
      .map((a) => new URL((a as HTMLAnchorElement).href))
      .filter((u) => u.origin === location.origin)
      .map((u) => u.pathname)
  );

/**
 * The framework traffic the home page may make at any moment: Next's prefetch
 * of a route the page links to (marked Next-Router-Prefetch), a static font or
 * stylesheet (the demos import none), and a first-load script chunk of the
 * page's own route or of a linked one. A linked path the build redirects
 * (`.next/routes-manifest.json`, such as /blog to /blog/work) counts its
 * destination as linked too. Anything else, a demo chunk among it, is not.
 */
function frameworkTraffic(links: readonly string[]) {
  const redirects = (
    JSON.parse(read(".next/routes-manifest.json")) as {
      redirects: { source: string; destination: string; internal?: boolean }[];
    }
  ).redirects.filter(({ internal }) => !internal);
  const linked = [
    ...links,
    ...redirects
      .filter((r) => links.includes(r.source))
      .map((r) => r.destination),
  ];
  const chunks = firstLoadChunks();
  const routes = [...chunks.keys()].filter(
    (route) =>
      route === HOME_ROUTE ||
      linked.some((p) =>
        new RegExp(`^${route.replace(/\[[^\]]+\]/g, "[^/]+")}$`).test(p)
      )
  );
  expect(routes).toContain(HOME_ROUTE);
  const allowed = new Set(routes.flatMap((r) => [...chunks.get(r)!]));
  const chunk = (pathname: string) =>
    pathname.startsWith("/_next/static/") &&
    (!pathname.endsWith(".js") || allowed.has(pathname));
  const request = (r: Request) => {
    // The framework only reads: anything that sends a body is never its.
    if (r.method() !== "GET" && r.method() !== "HEAD") return false;
    const { pathname } = new URL(r.url());
    return r.headers()["next-router-prefetch"]
      ? linked.includes(pathname)
      : chunk(pathname);
  };
  return { chunk, request };
}

// ===========================================================================

test("all seven categories", async ({ page }, testInfo) => {
  chromiumOnly(testInfo);
  await open(page, 1440);
  await expect(tabs(page)).toHaveText(TABS);
  // Dashboards is picked on load.
  await expect(tabs(page).nth(0)).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("h1 [data-range-word]")).toHaveText(WORDS[0]);
  for (let i = 0; i < 7; i++) {
    await pick(page, i);
    await expect(page.locator("h1 [data-range-word]")).toHaveText(WORDS[i]);
    for (let j = 0; j < 7; j++)
      await expect(tabs(page).nth(j)).toHaveAttribute(
        "aria-pressed",
        String(i === j)
      );
  }
});

test("habit tracker", async ({ page }, testInfo) => {
  chromiumOnly(testInfo);
  await open(page, 1440);
  await pick(page, 2);
  const root = demo(page, "habit-tracker");
  await expect(root).toBeVisible();
  const count = root.locator('[role="status"]');
  const habit = (name: string) => root.getByRole("button", { name });
  const names = [
    "Drink water",
    "Walk 20 minutes",
    "Read 10 pages",
    "Sleep by 23:00",
  ];
  // The board rests with the first two done.
  await expect(count).toHaveText("2 of 4 done");
  for (const [i, name] of names.entries())
    await expect(habit(name)).toHaveAttribute("aria-pressed", String(i < 2));

  // Every habit, off then on again, with the count following each step.
  let done = 2;
  for (const [i, name] of names.entries()) {
    const was = i < 2;
    await habit(name).click();
    done += was ? -1 : 1;
    await expect(habit(name)).toHaveAttribute("aria-pressed", String(!was));
    await expect(count).toHaveText(`${done} of 4 done`);
    await habit(name).click();
    done += was ? 1 : -1;
    await expect(habit(name)).toHaveAttribute("aria-pressed", String(was));
    await expect(count).toHaveText(`${done} of 4 done`);
  }
  // The two ends: none done, then all four.
  for (const name of names.slice(0, 2)) await habit(name).click();
  await expect(count).toHaveText("0 of 4 done");
  for (const name of names) await habit(name).click();
  await expect(count).toHaveText("4 of 4 done");
  for (const name of names)
    await expect(habit(name)).toHaveAttribute("aria-pressed", "true");
});

test("form helper", async ({ page, browser }, testInfo) => {
  chromiumOnly(testInfo);
  await open(page, 1440);
  const loads: Request[] = [];
  page.on("request", (request) => loads.push(request));
  await pick(page, 3);
  const root = demo(page, "form-helper");
  await expect(root).toBeVisible();
  const framework = frameworkTraffic(await linkedPaths(page));
  // The chunk this pick fetched for the demo: in no first load.
  const demoChunk = loads
    .map((r) => new URL(r.url()).pathname)
    .find((p) => p.startsWith("/_next/static/") && !framework.chunk(p));
  expect(demoChunk).toBeDefined();
  const draft = root.getByRole("button", { name: /^Draft/ });
  const stream = root.locator("[data-draft]");
  const announce = root.locator("[data-announce]");
  await expect(draft).toHaveText("Draft a reply");
  await expect(announce).toHaveAttribute("role", "status");
  await expect(
    root.getByText("The draft appears here as it is written.")
  ).toBeVisible();

  // What the polite region said, and the requests made while drafting.
  await announce.evaluate((el) => {
    const w = window as unknown as { __said: string[] };
    w.__said = [];
    new MutationObserver(() => {
      const text = el.textContent ?? "";
      if (text) w.__said.push(text);
    }).observe(el, { childList: true, characterData: true, subtree: true });
  });
  const requests: Request[] = [];
  page.on("request", (request) => requests.push(request));
  const said = () =>
    page.evaluate(() => (window as unknown as { __said: string[] }).__said);

  // Draft 1: Script A streams in word by word.
  await draft.click();
  const seen = new Set<number>();
  for (let i = 0; i < 12; i++) {
    seen.add(
      norm(await stream.innerText())
        .split(" ")
        .filter(Boolean).length
    );
    await page.waitForTimeout(100);
  }
  expect(seen.size).toBeGreaterThan(3);
  await expect(draft).toHaveText("Draft again");
  await expect(stream).toHaveText(SCRIPT_A);
  expect(await said()).toEqual([SCRIPT_A]);
  // The stream is visual only: inside an aria-hidden box.
  expect(
    await stream.evaluate((el) => !!el.closest('[aria-hidden="true"]'))
  ).toBe(true);
  await expect(announce).toHaveText(SCRIPT_A);

  // Draft 2: Script B. A press while it streams leaves the draft running.
  await draft.click();
  await draft.click();
  await draft.click();
  await expect(stream).toHaveText(SCRIPT_B);
  await expect(announce).toHaveText(SCRIPT_B);
  await page.waitForTimeout(300);
  await expect(stream).toHaveText(SCRIPT_B);
  expect(await said()).toEqual([SCRIPT_A, SCRIPT_B]);

  // Draft 3: back to Script A.
  await draft.click();
  await expect(stream).toHaveText(SCRIPT_A);
  await expect(announce).toHaveText(SCRIPT_A);
  await expect(draft).toHaveText("Draft again");
  expect(await said()).toEqual([SCRIPT_A, SCRIPT_B, SCRIPT_A]);

  // Nothing went over the network while drafting, besides the framework
  // traffic above, which can land at any moment and is the page's.
  const own = (all: Request[]) =>
    all
      .filter((r) => !framework.request(r))
      .map((r) => new URL(r.url()).pathname);
  expect(own(requests)).toEqual([]);
  // Controls, each caught: a request the demo could make; a prefetch-marked
  // request to a route the page does not link to; the demo's own chunk; and
  // a POST to an exempt-looking static path, and to a linked route with the
  // prefetch mark.
  expect(await linkedPaths(page)).not.toContain("/planted-route");
  expect(await linkedPaths(page)).toContain("/about");
  const sent = requests.length;
  await page.evaluate(
    (chunk) =>
      Promise.all([
        fetch("/planted-draft", { method: "POST", body: "hi" }),
        fetch("/planted-route", { headers: { "Next-Router-Prefetch": "1" } }),
        fetch(`${chunk}?planted`),
        fetch("/_next/static/draft.json", { method: "POST", body: "hi" }),
        fetch("/about", {
          method: "POST",
          body: "hi",
          headers: { "Next-Router-Prefetch": "1" },
        }),
      ]).catch(() => null),
    demoChunk!
  );
  await expect
    .poll(() => own(requests.slice(sent)).sort())
    .toEqual(
      [
        demoChunk!,
        "/planted-draft",
        "/planted-route",
        "/_next/static/draft.json",
        "/about",
      ].sort()
    );

  // Under reduced motion the whole reply shows at once.
  const context = await browser.newContext({
    baseURL: String(testInfo.project.use.baseURL),
    reducedMotion: "reduce",
    viewport: SIZES[1440],
  });
  const still = await context.newPage();
  await stubVercelInsights(still);
  await still.goto(HOME_ROUTE);
  await pick(still, 3);
  const stillDraft = demo(still, "form-helper").getByRole("button", {
    name: /^Draft/,
  });
  await expect(stillDraft).toHaveText("Draft a reply");
  const stillRequests: Request[] = [];
  still.on("request", (request) => stillRequests.push(request));
  await stillDraft.click();
  await expect(demo(still, "form-helper").locator("[data-draft]")).toHaveText(
    SCRIPT_A,
    { timeout: 100 }
  );
  await expect(stillDraft).toHaveText("Draft again");
  await still.waitForTimeout(300);
  // The same check under reduced motion, with the still page's own links.
  const stillFramework = frameworkTraffic(await linkedPaths(still));
  expect(
    stillRequests
      .filter((r) => !stillFramework.request(r))
      .map((r) => new URL(r.url()).pathname)
  ).toEqual([]);
  await context.close();
});

test("turntable", async ({ page, browser }, testInfo) => {
  chromiumOnly(testInfo);
  await open(page, 1440);
  await pick(page, 4);
  const root = demo(page, "turntable");
  await expect(root).toBeVisible();
  const cube = root.locator("[data-cube]");
  const button = root.getByRole("button", { name: /^(Pause|Play)$/ });
  const faces = cube.locator("> span");
  await expect(cube).toHaveAttribute("aria-hidden", "true");
  await expect(faces).toHaveCount(6);

  const turn = () =>
    cube.evaluate((el) => {
      const [a] = el.getAnimations() as CSSAnimation[];
      return a
        ? {
            name: a.animationName,
            state: a.playState,
            duration: Number(a.effect?.getTiming().duration),
            iterations: a.effect?.getTiming().iterations,
            time: Number(a.currentTime),
            pending: a.pending,
          }
        : null;
    });
  const matrix = () => cube.evaluate((el) => getComputedStyle(el).transform);

  // It turns once every 14 seconds while selected and playing.
  await page.waitForTimeout(1200);
  const first = await turn();
  expect(first).toMatchObject({
    name: "turn",
    state: "running",
    duration: 14000,
    iterations: Infinity,
  });
  const a = await matrix();
  await page.waitForTimeout(400);
  expect(await matrix()).not.toBe(a);

  // Pause holds the cube at its angle.
  await expect(button).toHaveText("Pause");
  await expect(button).toHaveAttribute("aria-pressed", "false");
  await button.click();
  await expect(button).toHaveText("Play");
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await page.waitForTimeout(100);
  // A pause takes hold at a frame after the click: read once it has.
  await expect.poll(async () => (await turn())?.pending).toBe(false);
  const held = await turn();
  expect(held?.state).toBe("paused");
  const heldMatrix = await matrix();
  await page.waitForTimeout(600);
  expect(await matrix()).toBe(heldMatrix);
  expect((await turn())?.time).toBe(held?.time);

  // Play resumes from that angle, not from the start.
  await button.click();
  await expect(button).toHaveText("Pause");
  await expect(button).toHaveAttribute("aria-pressed", "false");
  const resumed = await turn();
  expect(resumed?.state).toBe("running");
  expect(resumed?.time).toBeGreaterThanOrEqual(held?.time ?? Infinity);
  expect(resumed?.time).toBeLessThan((held?.time ?? 0) + 1000);
  await page.waitForTimeout(400);
  expect((await turn())?.time).toBeGreaterThan(resumed?.time ?? Infinity);

  // Deselected, it stops; a paused cube stays paused when its plate returns,
  // at the angle it was held.
  await page.waitForTimeout(700);
  await button.click();
  await expect(button).toHaveText("Play");
  await expect.poll(async () => (await turn())?.pending).toBe(false);
  const closedAt = await matrix();
  await pick(page, 0);
  await expect(root).toBeHidden();
  expect(await turn()).toBeNull();
  await pick(page, 4);
  await expect(button).toHaveText("Play");
  await expect(button).toHaveAttribute("aria-pressed", "true");
  expect((await turn())?.state).toBe("paused");
  expect(await matrix()).toBe(closedAt);
  await page.waitForTimeout(300);
  expect(await matrix()).toBe(closedAt);
  await button.click();
  await expect(button).toHaveText("Pause");
  expect((await turn())?.state).toBe("running");
  await pick(page, 5);
  expect(await turn()).toBeNull();

  // Under reduced motion the cube stays still.
  const context = await browser.newContext({
    baseURL: String(testInfo.project.use.baseURL),
    reducedMotion: "reduce",
    viewport: SIZES[1440],
  });
  const still = await context.newPage();
  await stubVercelInsights(still);
  await still.goto(HOME_ROUTE);
  await pick(still, 4);
  const stillCube = demo(still, "turntable").locator("[data-cube]");
  await expect(stillCube).toBeVisible();
  const at = () => stillCube.evaluate((el) => getComputedStyle(el).transform);
  const before = await at();
  await still.waitForTimeout(500);
  expect(await at()).toBe(before);
  expect(await stillCube.evaluate((el) => el.getAnimations().length)).toBe(0);
  await context.close();
});

test("turntable: a pause that has not taken hold", async ({
  page,
}, testInfo) => {
  chromiumOnly(testInfo);
  // PRV-39: a pause takes hold a frame after its click. Undone by Play, or
  // cut short by closing the plate, before then, it leaves no stale angle
  // and no error.
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await open(page, 1440);
  await pick(page, 4);
  const root = demo(page, "turntable");
  await expect(root).toBeVisible();
  const cube = root.locator("[data-cube]");
  const button = root.getByRole("button", { name: /^(Pause|Play)$/ });
  const turn = () =>
    cube.evaluate((el) => {
      const [a] = el.getAnimations();
      return a ? { state: a.playState, time: Number(a.currentTime) } : null;
    });
  const matrix = () => cube.evaluate((el) => getComputedStyle(el).transform);
  await page.waitForTimeout(600);

  /**
   * Clicks Pause, and then `next` before a frame is drawn: the pause is
   * still pending. Returns the cube's time and angle at the click.
   */
  const pauseThen = async (then: Locator) => {
    const next = await then.elementHandle();
    return button.evaluate(async (pause, next) => {
      const cube = pause.parentElement!.querySelector("[data-cube]")!;
      const [a] = cube.getAnimations();
      const time = Number(a.currentTime);
      const matrix = getComputedStyle(cube).transform;
      (pause as HTMLElement).click();
      // React commits the click in a microtask; no frame comes between.
      for (let i = 0; i < 5; i++) await Promise.resolve();
      const pending = a.playState === "paused" && a.pending;
      (next as HTMLElement).click();
      return { time, matrix, pending };
    }, next);
  };

  // Paused and played again at once: it keeps turning from where it was.
  const resumedAt = await pauseThen(button);
  expect(resumedAt.pending).toBe(true);
  await expect(button).toHaveText("Pause");
  const resumed = await turn();
  expect(resumed?.state).toBe("running");
  expect(resumed?.time).toBeGreaterThanOrEqual(resumedAt.time);
  expect(resumed?.time).toBeLessThan(resumedAt.time + 1000);
  await page.waitForTimeout(400);
  expect((await turn())?.time).toBeGreaterThan(resumed?.time ?? Infinity);

  // Paused, and its plate closed at once: it returns paused, at the angle
  // of the click.
  const closedAt = await pauseThen(tabs(page).nth(0));
  expect(closedAt.pending).toBe(true);
  await expect(root).toBeHidden();
  expect(await turn()).toBeNull();
  await pick(page, 4);
  await expect(button).toHaveText("Play");
  expect((await turn())?.state).toBe("paused");
  expect(await matrix()).toBe(closedAt.matrix);
  await page.waitForTimeout(300);
  expect(await matrix()).toBe(closedAt.matrix);
  expect(errors).toEqual([]);
});

test("lab plates are honest", async ({ page }, testInfo) => {
  chromiumOnly(testInfo);
  for (const width of [1440, 390] as const) {
    await open(page, width);
    for (const lab of LABS) {
      await pick(page, lab.index);
      const slide = slides(page);
      const text = norm(await slide.innerText());
      // The dashed tag, on the title.
      await expect(slide.getByRole("heading", { level: 2 })).toHaveText(
        `${lab.name} Lab demo`
      );
      await expect(
        slide.getByRole("heading", { level: 2 }).getByText("Lab demo")
      ).toHaveCSS("border-top-style", "dashed");
      // What no lab plate shows, at either width.
      for (const absent of [
        "Status",
        "Started",
        "Built by",
        "Tested by",
        "Checked by Christine",
        "PLACEHOLDER",
        "In QA",
        "Read the case study",
      ])
        expect(text).not.toContain(absent);
      if (width === 1440) {
        await expect(slide.locator("dt:visible")).toHaveText(["Built with"]);
        await expect(slide.locator("dd:visible")).toHaveText([lab.builtWith]);
        expect(text).toContain(LAB_LINE);
        expect(text).not.toContain(PHONE_LAB_LINE);
      } else {
        // The phone layout draws no Built with row.
        await expect(slide.locator("dt:visible, dd:visible")).toHaveCount(0);
        expect(text).not.toContain("Built with");
        expect(text).toContain(PHONE_LAB_LINE);
        expect(text).not.toContain(LAB_LINE);
      }
    }
  }
});

/** Every script response of a page, by url, in the order it was requested. */
function trackScripts(page: Page) {
  const urls: string[] = [];
  const bodies = new Map<string, Promise<string>>();
  page.on("response", (response) => {
    const request = response.request();
    if (request.resourceType() !== "script") return;
    if (/\/_vercel\//.test(request.url())) return;
    urls.push(request.url());
    bodies.set(
      request.url(),
      response.text().catch(() => "")
    );
  });
  return { urls, bodies };
}

test("demos load on pick", async ({ page, request, browser }, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(180_000);
  // The server HTML carries each lab plate's shell, with no demo in it.
  const html = decode(await (await request.get(HOME_ROUTE)).text());
  const plain = decode(html.replace(/<[^>]+>/g, "|"));
  for (const [i, lab] of LABS.entries()) {
    expect(plain).toContain(lab.name);
    expect(plain).toContain(LAB_LINE);
    expect(plain).toContain(PHONE_LAB_LINE);
    expect(plain).toContain(CAPTIONS[i]);
    expect(plain).toContain(lab.builtWith);
  }
  expect(html.match(/Lab demo/g)?.length ?? 0).toBeGreaterThanOrEqual(6);
  expect(html).toContain("Built with");
  expect(html).not.toContain("data-lab-demo");

  // A fresh load mounts no demo, and requests no demo code.
  await page.setViewportSize(SIZES[1440]);
  await stubVercelInsights(page);
  const scripts = trackScripts(page);
  // Every request's start, against the picks made so far (0: none yet).
  let picks = 0;
  const starts: { path: string; picks: number }[] = [];
  page.on("request", (r) =>
    starts.push({ path: new URL(r.url()).pathname, picks })
  );
  await page.goto(HOME_ROUTE, { waitUntil: "networkidle" });
  await expect(page.locator("[data-lab-demo]")).toHaveCount(0);
  const stages: Record<string, number> = {};
  const stage = (n: number) => {
    for (const url of scripts.urls) stages[url] ??= n;
  };
  stage(0);
  const bodyOf = async (url: string) => (await scripts.bodies.get(url)) ?? "";
  for (const url of Object.keys(stages))
    for (const lab of LABS) expect(await bodyOf(url)).not.toContain(lab.marker);

  // Each pick requests the chunk that holds its demo, and then mounts it.
  for (const [n, lab] of LABS.entries()) {
    const before = scripts.urls.length;
    picks = n + 1;
    await pick(page, lab.index);
    const id = DEMO_IDS[n];
    await expect(demo(page, id)).toBeVisible();
    stage(n + 1);
    const fresh = scripts.urls.slice(before);
    expect(fresh.length).toBeGreaterThan(0);
    let holds = false;
    for (const url of fresh)
      if ((await bodyOf(url)).includes(lab.marker)) holds = true;
    expect(holds).toBe(true);
    // No other demo is mounted yet.
    await expect(page.locator("[data-lab-demo]")).toHaveCount(n + 1);
  }
  // No chunk outside the first loads (the build's bundle stats) starts before
  // the first pick, and each pick starts at least one: its demo's, and any
  // chunk it shares.
  const framework = frameworkTraffic(await linkedPaths(page));
  const onDemand = (picked: number) =>
    starts.filter(
      (s) =>
        s.picks === picked &&
        s.path.startsWith("/_next/static/") &&
        !framework.chunk(s.path)
    );
  expect(onDemand(0)).toEqual([]);
  for (const n of [1, 2, 3]) expect(onDemand(n).length).toBeGreaterThan(0);
  // The demos bring no stylesheet of their own.
  expect(starts.filter((s) => s.picks > 0 && s.path.endsWith(".css"))).toEqual(
    []
  );
  // A chunk holding demo code is first requested on a pick of a plate that uses it.
  for (const [url, at] of Object.entries(stages)) {
    const body = await bodyOf(url);
    const users = LABS.map((lab, n) =>
      body.includes(lab.marker) ? n + 1 : 0
    ).filter(Boolean);
    if (users.length > 0) expect(users).toContain(at);
  }

  // Switching away and back keeps each demo mounted, with no new request.
  await pick(page, 2);
  await demo(page, "habit-tracker")
    .getByRole("button", { name: "Read 10 pages" })
    .click();
  const settled = scripts.urls.length;
  await pick(page, 0);
  await pick(page, 2);
  await expect(
    demo(page, "habit-tracker").locator('[role="status"]')
  ).toHaveText("3 of 4 done");
  await pick(page, 3);
  await pick(page, 4);
  await pick(page, 5);
  await pick(page, 2);
  await page.waitForLoadState("networkidle");
  expect(scripts.urls.length).toBe(settled);
  await expect(page.locator("[data-lab-demo]")).toHaveCount(3);

  // The home's first-load JS stays within 3% of its budget.
  const baseline = JSON.parse(read("e2e/fixtures/perf-baseline.json")) as {
    current: Record<string, number>;
  };
  const load = await firstLoadJs(
    browser,
    String(testInfo.project.use.baseURL),
    "/"
  );
  expect(load.status).toBe(200);
  expect(load.bytes).toBeLessThanOrEqual(baseline.current["/"] * 1.03);
});

test("lab demos fit 390", async ({ page }, testInfo) => {
  chromiumOnly(testInfo);
  await open(page, 390);
  for (const [n, lab] of LABS.entries()) {
    await pick(page, lab.index);
    // Measured once the demo itself has mounted, not just its plate's shell.
    const root = demo(page, DEMO_IDS[n]);
    await expect(root).toBeVisible();
    await page.evaluate(() =>
      Promise.all(
        document
          .getAnimations()
          .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
          .map((a) => a.finished)
      )
    );
    const over = await root.evaluate((el) => {
      const html = document.documentElement;
      const slide = el.closest('[aria-roledescription="slide"]')!;
      return {
        page: html.scrollWidth - html.clientWidth,
        plate: slide.scrollWidth - slide.clientWidth,
        demo: el.scrollWidth - el.clientWidth,
        right: el.getBoundingClientRect().right - html.clientWidth,
        left: el.getBoundingClientRect().left,
      };
    });
    expect(over.page, lab.tab).toBe(0);
    expect(over.plate, `${lab.tab} plate`).toBeLessThanOrEqual(0);
    expect(over.demo, `${lab.tab} demo`).toBeLessThanOrEqual(0);
    expect(over.right, `${lab.tab} right edge`).toBeLessThanOrEqual(0);
    expect(over.left, `${lab.tab} left edge`).toBeGreaterThanOrEqual(0);
  }
});

test("turntable copy describes the cube", async ({ page }, testInfo) => {
  chromiumOnly(testInfo);
  for (const width of [1440, 390] as const) {
    await open(page, width);
    await pick(page, 4);
    const slide = slides(page);
    await expect(
      slide.locator("p:visible").filter({ hasText: TURNTABLE_DESCRIPTION })
    ).toHaveText(TURNTABLE_DESCRIPTION);
    await expect(slide.locator("figcaption:visible")).toHaveText(CAPTIONS[2]);
    const text = await slide.innerText();
    for (const banned of ["three.js", "would be"])
      expect(text.toLowerCase()).not.toContain(banned);
  }
});

test("lab fidelity rows", async ({ browser }, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(600_000);
  const sections = JSON.parse(read(SECTIONS)) as Sections;
  const mine = sections.rows.filter((r) => r.ticket === "PRV-7");
  expect(mine.map((r) => r.id)).toEqual(PRV7_ROWS);
  for (const row of mine) {
    expect(row.built).toBe(true);
    expect(row.route).toBe("/preview/home");
    for (const width of ["1440", "390"] as const)
      for (const theme of ["light", "dark"] as const)
        expect(row.sources[width]?.[theme]?.board).toBeTruthy();
  }
  expect(JSON.parse(read(MERGED))).toContain("PRV-7");

  // The inherited check, on these rows in every state they draw, at both
  // widths and in both themes.
  const wanted: string[] = [];
  for (const row of mine)
    for (const width of ["1440", "390"] as const)
      for (const state of rowStates(sections, row, width))
        for (const theme of ["light", "dark"])
          wanted.push(`${row.id} ${state} ${width} ${theme}`);
  expect(wanted).toHaveLength(12);
  const result = await checkSite({
    dir: path.join(ROOT, "docs/boards"),
    baseURL: String(testInfo.project.use.baseURL),
    browser,
    only: { rows: PRV7_ROWS, rm: false },
  });
  for (const comparison of wanted) expect(result.checked).toContain(comparison);
  expect(result.failures).toEqual([]);
});

// ---------------------------------------------------------------------------
// The PR this suite was written for, as PRV-1's convention binds it.

function ownPr(env: Env = process.env): { range: PrRange } | { skip: string } {
  const range = prRange(env);
  if (!range)
    return {
      skip: "a CI build without PR_HEAD_SHA (a push) has no PR to judge",
    };
  if (gitOk(["cat-file", "-e", `${range.base}:${SPEC_FILE}`]))
    return { skip: `${range.base} already holds ${SPEC_FILE}` };
  return { range };
}

const showJson = <T>(sha: string, file: string): T =>
  JSON.parse(git(["show", `${sha}:${file}`])) as T;
const outsideScope = (files: string[]) =>
  files.filter(
    (f) => !SCOPE.some((s) => (s.endsWith("/") ? f.startsWith(s) : f === s))
  );

test("changes stay within PRV-7 scope", async ({ page }, testInfo) => {
  chromiumOnly(testInfo);
  const own = ownPr();
  test.skip(
    "skip" in own,
    `${"skip" in own ? own.skip : ""}: PRV-7's scope is checked on its own PR.`
  );
  const { base, head } = (own as { range: PrRange }).range;
  const files = git(["diff", "--name-only", "--no-renames", base, head])
    .split("\n")
    .filter(Boolean);
  expect(
    outsideScope(files).filter((f) => !ALLOWED_EDITS.some((e) => e.file === f))
  ).toEqual([]);
  // The amendment's four edits, exactly, each inside its own test.
  for (const edit of ALLOWED_EDITS) {
    if (!files.includes(edit.file)) continue;
    const diff = git([
      "diff",
      "-U0",
      "--no-renames",
      base,
      head,
      "--",
      edit.file,
    ]);
    const headText = git(["show", `${head}:${edit.file}`]);
    expect(editProblems(edit, diff, headText)).toEqual([]);
    // Controls: a further added line, and the edit moved out of its test.
    expect(editProblems(edit, `${diff}\n+    extra();`, headText)).toContain(
      `${edit.file}: adds other lines than the amendment's`
    );
    const moved = diff.replace(/^@@ -(\d+)(,\d+)? \+\d+/gm, "@@ -$1$2 +1");
    expect(editProblems(edit, moved, headText)).toContain(
      `${edit.file}: a hunk at line 1 is outside "${edit.test}"`
    );
  }
  // Control: a file outside Scope is caught.
  expect(
    outsideScope(["app/page.tsx", "components/range/x.tsx", "lib/flags.ts"])
  ).toEqual(["app/page.tsx", "lib/flags.ts"]);

  // The ticket: its whole text stays, and only the 2026-12-03 amendment is
  // added after it.
  const before = git(["show", `${base}:docs/tickets/PRV-7.md`]);
  const ticket = read("docs/tickets/PRV-7.md");
  expect(ticket.startsWith(before)).toBe(true);
  const amended = ticket.slice(before.length);
  expect(
    amended.startsWith("\n## Amendment (orchestrator, 2026-12-03)\n")
  ).toBe(true);
  expect(amended.split("\n").filter((l) => l.startsWith("## "))).toHaveLength(
    1
  );

  // merged.json gains only PRV-7, kept in ticket-number order.
  const ticketNumber = (id: string) => Number(id.replace("PRV-", ""));
  expect(JSON.parse(read(MERGED))).toEqual(
    [...showJson<string[]>(base, MERGED), "PRV-7"].sort(
      (a, b) => ticketNumber(a) - ticketNumber(b)
    )
  );

  // sections.json changes only the three lab interior rows' built flags.
  const sectionsBefore = showJson<Sections>(base, SECTIONS);
  const sectionsAfter = JSON.parse(read(SECTIONS)) as Sections;
  const strip = (s: Sections) => ({
    ...s,
    rows: s.rows.map((r) =>
      PRV7_ROWS.includes(r.id) ? { ...r, built: false } : r
    ),
  });
  expect(strip(sectionsAfter)).toEqual(strip(sectionsBefore));
  for (const id of PRV7_ROWS)
    expect(sectionsBefore.rows.find((r) => r.id === id)?.built).toBe(false);

  // deviations.md: D2 drops the three lab plates (now built, not blank), the
  // PRV-7 rows are added, and every other row is untouched.
  const was = parseDeviations(git(["show", `${base}:${DEVIATIONS}`]));
  const now = parseDeviations(read(DEVIATIONS));
  const SIGNED = "owner, 2026-11-27";
  const copyRows = ["P7-1", "P7-2", "P7-3"];
  const geometry = "abcdefghijklmnopqrstuv".split("").map((c) => `P7-4${c}`);
  const parents = PARENT_ROWS.map((row) => row.split("|")[0]);
  const added = [...copyRows, ...geometry, ...parents];
  // The PRV-7 rows sit together and every base row keeps its order. They sit
  // before the base's last rows, since D19 stays the register's last (PRV-36).
  const ids = now.map((d) => d.id);
  expect(ids.filter((id) => !added.includes(id))).toEqual(was.map((d) => d.id));
  const at = ids.indexOf(added[0]);
  expect(ids.slice(at, at + added.length)).toEqual(added);
  // D1 differs from the base only by the owner's signature; D2 is narrowed;
  // every other row is untouched.
  for (const d of was.filter((x) => x.id !== "D2" && x.id !== "D1"))
    expect(now.find((x) => x.id === d.id)).toEqual(d);
  expect(now.find((d) => d.id === "D1")).toEqual({
    ...was.find((d) => d.id === "D1")!,
    accepted: SIGNED,
  });
  const d2 = was.find((d) => d.id === "D2")!;
  expect(now.find((d) => d.id === "D2")).toEqual({
    ...d2,
    section: ["seth/photos", "christine/photos"],
    state: d2.state.filter((s) => !/^tab-/.test(s)),
  });
  for (const id of copyRows) {
    const d = now.find((x) => x.id === id)!;
    expect(d.accepted).toBe(SIGNED);
    expect(d.property).toBe("copy");
  }
  // The geometry rows cover only the 3D plate's layout: boxes, positions,
  // sizes, aspect ratios and gaps. Colours, fonts and copy stay checked.
  for (const id of geometry) {
    const d = now.find((x) => x.id === id)!;
    expect(d.accepted).toBe(SIGNED);
    expect(d.section).toEqual(["home/plate-3d-interior"]);
    expect(d.state).toEqual(["tab-3d", "tab-3d-rm"]);
    expect(d.property).toMatch(
      /^(box height|gap \S+ to \S+|key (text:\d|frame:0|control:0) (x|y|width|height|aspect ratio))$/
    );
  }
  // The parent rows: exactly these, as the owner signed them.
  for (const row of PARENT_ROWS) {
    const [id, section, width, property, board, built] = row.split("|");
    expect(now.find((x) => x.id === id)).toEqual({
      id,
      section: [section],
      state: ["tab-3d", "tab-3d-rm"],
      width: [width],
      theme: ["light", "dark"],
      property,
      board,
      built,
      from: PARENT_REASON,
      accepted: "owner, 2026-12-03",
      expires: null,
    });
  }

  // The public home and the non-lab plates keep their content: none shows a
  // lab interior (PRV-6 draws their own).
  await open(page, 1440);
  const labInteriors = PRV7_ROWS.map(
    (id) => `[data-board-section="${id}"]:visible`
  ).join(", ");
  for (const i of [0, 1, 5, 6]) {
    await pick(page, i);
    await expect(page.locator(labInteriors)).toHaveCount(0);
    await expect(page.locator("[data-lab-demo]")).toHaveCount(0);
  }
  const home = await (await page.request.get("/")).text();
  expect(home).not.toContain("data-lab-demo");
  expect(home).not.toContain("Pocket habit tracker");
});
