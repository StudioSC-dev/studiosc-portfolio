import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import {
  expect,
  type Browser,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { test } from "./support/test";
import { execFileSync } from "node:child_process";
import {
  FRAGMENT_IDS,
  RANGE_CATEGORIES,
  validateRange,
  type RangeCategory,
  type RealPlate,
} from "../content/range";
import { getProjects } from "../lib/mdx";
import {
  FEED,
  PHONE_FEED,
} from "../components/range/fragments/central-command/fixture";
import { checkSite } from "../scripts/boards/check";
import {
  isAccepted,
  parseDeviations,
  unpackSpec,
  type Capture,
  type RowMeasure,
  type Sections,
  type SpecFile,
  type Theme as BoardTheme,
  type Width as BoardWidth,
} from "../scripts/boards/model";
import { rowStates } from "../scripts/boards/plan";
import { perfRunProblems } from "./fixtures/design-tokens/checks";
import {
  changedByPr,
  git,
  gitBuffer,
  gitOk,
  prRange,
  ROOT,
  type Env,
  type PrRange,
} from "./support/git";
import { HOME_ROUTE } from "./support/home";
import { stubVercelInsights } from "./support/page";
import { layoutShift } from "./support/perf";

/**
 * PRV-5: the opener, the Range shell and the Central Command plate, at
 * /preview/home while `rangeHome` is off. Boards: range-light-desktop (1440),
 * range-phone (390).
 */

const SIZES = {
  1440: { width: 1440, height: 900 },
  390: { width: 390, height: 844 },
} as const;
type Width = keyof typeof SIZES;

const IDS = ["dashboards", "finance", "mobile", "ai", "3d", "sites", "testing"];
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
const NAMES = [
  "Central Command",
  "Tally & Trace",
  "Pocket habit tracker",
  "Form helper",
  "Turntable scene",
  "StudioSC Portfolio",
  "StudioSC Portfolio",
];
const LAB = [false, false, true, true, true, false, false];
const label = (i: number) =>
  `${i + 1} of 7: ${TABS[i]}, ${NAMES[i]}${LAB[i] ? " [Lab demo]" : ""}`;

const SECTIONS = "docs/boards/sections.json";
const MERGED = "docs/boards/merged.json";
const URLS = "e2e/fixtures/urls.json";
const PERF = "docs/perf/prv-5.json";
const SPEC_FILE = "e2e/range.spec.ts";
const TICKET = "docs/tickets/PRV-5.md";
/**
 * SHA-256 of the audited ticket as committed, without its id line, plus the
 * owner's amendment of 2026-12-02.
 */
const TICKET_SHA256 =
  "d7feec57bc923865ddbf02bb83e5a6d2d9db52cd39c8e031e9fded62e2ee5f46";
/** The ticket as audited ends here; only the owner's amendment follows. */
const AMENDMENT_HEAD = "\n## Amendment (owner, 2026-12-02)\n";
const PRV5_ROWS = [
  "home/opener",
  "home/range",
  "home/plate-dashboards",
  "home/plate-finance",
  "home/plate-mobile",
  "home/plate-ai",
  "home/plate-3d",
  "home/plate-sites",
  "home/plate-testing",
];

const SCOPE = [
  "components/range/",
  "components/home/RangeHome.tsx",
  "content/range.ts",
  "lib/flags.ts",
  "app/preview/home/",
  "e2e/range.spec.ts",
  "e2e/support/home.ts",
  "e2e/fixtures/urls.json",
  "docs/boards/sections.json",
  "docs/boards/merged.json",
  "docs/perf/prv-5.json",
  // The ticket itself, without its id line (orchestrator, wave 2), and
  // pinned below: the PR may make exactly that change and nothing else.
  TICKET,
  // Owner, 2026-12-02 (PRV-5 amendment): D4 and D6 extend to the phone chip
  // states, and range-phone's chip captures are regenerated. Each is checked
  // below to change only that.
  "docs/boards/deviations.md",
  "docs/boards/spec.json",
  "docs/boards/ref/range-phone/",
];

/** The phone chip states D4 and D6 gained (owner, 2026-12-02). */
const CHIP_STATES = [
  "chips-forward",
  "chips-forward-rm",
  "chips-back",
  "chips-back-rm",
];
const DEVIATIONS = "docs/boards/deviations.md";
const SPEC = "docs/boards/spec.json";
const PHONE_BOARD = "range-phone.dc.html";

const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const norm = (s: string) => s.replace(/\s+/g, " ").trim();

function chromiumOnly(testInfo: TestInfo) {
  test.skip(
    testInfo.project.name !== "chromium",
    "the Range is checked once, in Chromium, at the two board widths"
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
const counter = (page: Page) =>
  page.locator('[data-board-section="home/range"] p[aria-live="polite"]');
const peek = (page: Page, side: "left" | "right") =>
  page.locator(`[data-board-key="peek-${side}"]`);
const word = (page: Page) => page.locator("h1 [data-range-word]");
const opener = (page: Page) =>
  page.locator('[data-board-section="home/opener"]');
/** A lab plate's demo id, and its mounted demo inside the picked plate. */
const demoId = (i: number) => RANGE_CATEGORIES[i].plate.fragmentId;
const demoOf = (page: Page, i: number) =>
  slides(page).locator(`[data-lab-demo="${demoId(i)}"]:visible`);

/** All three lab demos are still mounted, each once and in its own plate. */
async function expectDemosAttached(page: Page) {
  for (const i of [2, 3, 4]) {
    const demo = `[data-lab-demo="${demoId(i)}"]`;
    await expect(page.locator(demo), `${demoId(i)} mounted`).toHaveCount(1);
    await expect(
      page.locator(
        `[aria-roledescription="slide"][aria-label="${label(i)}"] ${demo}`
      ),
      `${demoId(i)} inside its own plate`
    ).toHaveCount(1);
  }
}

const SLIDE_ROLES = [
  "link",
  "button",
  "checkbox",
  "textbox",
  "slider",
] as const;

/**
 * Role queries reach no control inside an unpicked plate, and do reach the
 * picked plate's: a picked lab plate exposes its demo's controls.
 */
async function expectOnlyPickedExposed(page: Page, i: number) {
  const where = (els: Element[]) =>
    els.map((el) => ({
      slide:
        el
          .closest('[aria-roledescription="slide"]')
          ?.getAttribute("aria-label") ?? null,
      demo:
        el.closest("[data-lab-demo]")?.getAttribute("data-lab-demo") ?? null,
    }));
  const found = (
    await Promise.all(
      SLIDE_ROLES.map((role) => page.getByRole(role).evaluateAll(where))
    )
  ).flat();
  const inSlides = found.filter((f) => f.slide !== null);
  expect(inSlides.length).toBeGreaterThan(0);
  for (const f of inSlides) expect(f.slide).toBe(label(i));
  if (LAB[i]) expect(inSlides.some((f) => f.demo === demoId(i))).toBe(true);
}

/**
 * Beside the Tab traversal: nothing focusable inside an unpicked plate takes
 * focus, and the picked plate's controls, a lab demo's included, do.
 */
async function expectOnlyPickedFocusable(page: Page, i: number) {
  const result = await page.evaluate(() => {
    const FOCUSABLE =
      "a[href], button, input, select, textarea, [tabindex]:not([tabindex='-1'])";
    const out = { hiddenTried: 0, hiddenTook: 0, picked: [] as string[] };
    for (const slide of document.querySelectorAll<HTMLElement>(
      '[aria-roledescription="slide"]'
    ))
      for (const el of slide.querySelectorAll<HTMLElement>(FOCUSABLE)) {
        if (!slide.hidden && !el.checkVisibility()) continue;
        el.focus();
        const took = document.activeElement === el;
        if (slide.hidden) {
          out.hiddenTried++;
          if (took) out.hiddenTook++;
        } else if (took)
          out.picked.push(
            el.closest("[data-lab-demo]")?.getAttribute("data-lab-demo") ?? ""
          );
        el.blur();
      }
    return out;
  });
  expect(result.hiddenTried).toBeGreaterThan(0);
  expect(result.hiddenTook).toBe(0);
  expect(result.picked.length).toBeGreaterThan(0);
  if (LAB[i]) expect(result.picked).toContain(demoId(i));
}

/** PRV-8 links the credit's names; before it merges they are plain text. */
const prv8Merged = () =>
  (JSON.parse(read(MERGED)) as string[]).includes("PRV-8");

/** The current theme's resting dot-field opacity (--dots-opacity). */
const dotsToken = (page: Page) =>
  page.evaluate(() =>
    String(
      Number(
        getComputedStyle(document.documentElement).getPropertyValue(
          "--dots-opacity"
        )
      )
    )
  );

/** What the overflow probe saw over one plate entrance. */
interface SwapProbe {
  /** The incoming plate's entrance animation, once it started. */
  entrance: string | null;
  /** Largest scrollWidth - clientWidth seen from arming to the entrance's end. */
  worst: number;
}

/**
 * Arms a probe, before the click, that samples the page's horizontal
 * overflow on every frame. It waits for a hidden plate to be shown, reads that
 * plate's entrance animation, and keeps sampling until the animation has
 * finished, however long the click takes to land. Collect it with
 * `swapProbe`.
 */
const armSwapProbe = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { __swap: Promise<SwapProbe> };
    const root = document.documentElement;
    const overflow = () => root.scrollWidth - root.clientWidth;
    w.__swap = new Promise<SwapProbe>((resolve) => {
      let worst = overflow();
      let done = false;
      const sample = () => {
        worst = Math.max(worst, overflow());
        if (!done) requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
      const observer = new MutationObserver((records) => {
        const shown = records
          .map((r) => r.target as HTMLElement)
          .find(
            (el) =>
              el.getAttribute("aria-roledescription") === "slide" && !el.hidden
          );
        if (!shown) return;
        observer.disconnect();
        requestAnimationFrame(async () => {
          const entrance = shown
            .getAnimations()
            .find((a) =>
              /^plate-from-/.test((a as CSSAnimation).animationName)
            ) as CSSAnimation | undefined;
          if (entrance) await entrance.finished;
          worst = Math.max(worst, overflow());
          done = true;
          resolve({ entrance: entrance?.animationName ?? null, worst });
        });
      });
      observer.observe(document.body, {
        attributes: true,
        attributeFilter: ["hidden"],
        subtree: true,
      });
    });
  });

const swapProbe = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { __swap: Promise<SwapProbe> }).__swap
  );

/** The counter's visible text, without the words only a screen reader reads. */
const counterText = (page: Page) =>
  counter(page).evaluate((p) =>
    [...p.childNodes]
      .filter((n) => n.nodeType === Node.TEXT_NODE)
      .map((n) => n.textContent)
      .join("")
  );

/** The peek's shown category: the text of its one displayed item. */
const peekText = (page: Page, side: "left" | "right") =>
  peek(page, side)
    .locator("p:visible")
    .allInnerTexts()
    .then((t) => t.join(" "));

/** The interior rows PRV-6 and PRV-7 build, by category id. */
function interiorBuilt(id: string): boolean {
  const sections = JSON.parse(read(SECTIONS)) as Sections;
  return Boolean(
    sections.rows.find((r) => r.id === `home/plate-${id}-interior`)?.built
  );
}

async function settle(page: Page) {
  await page.evaluate(() =>
    Promise.all(document.getAnimations().map((a) => a.finished))
  );
}

/**
 * A finished animation's transform. The boards' keyframes end at
 * `transform: none` with fill `both`, which Chromium computes as the identity
 * matrix: no offset, the same as none.
 */
const SETTLED = ["none", "matrix(1, 0, 0, 1, 0, 0)"];
const transformOf = (target: Locator) =>
  target.evaluate((el) => getComputedStyle(el).transform);

/** One element's running or finished CSS animations: name, duration, delay. */
const animationsOf = (page: Page, selector: string) =>
  page.locator(selector).evaluate((el) =>
    el.getAnimations().map((a) => ({
      name: (a as CSSAnimation).animationName,
      duration: Number(a.effect?.getTiming().duration),
      delay: Number(a.effect?.getTiming().delay),
    }))
  );

/**
 * The Central Command plate's server HTML for a given plate entry, rendered
 * outside the build: Playwright compiles TSX for component tests, so the
 * plate is rendered by tsx in a child process instead.
 */
const RENDER = [
  'import { createElement } from "react";',
  'import { renderToStaticMarkup } from "react-dom/server";',
  'import { Plate } from "./components/range/Plate";',
  'import { centralCommand } from "./components/range/fragments/central-command";',
  'import { RANGE_CATEGORIES } from "./content/range";',
  "const plate = JSON.parse(process.env.RANGE_PLATE);",
  "const category = { ...RANGE_CATEGORIES[0], plate };",
  'console.log(renderToStaticMarkup(createElement(Plate, { category, name: "Central Command", fragment: centralCommand })));',
].join(" ");

function renderPlate(plate: RangeCategory["plate"]): string {
  return execFileSync(
    path.join(ROOT, "node_modules/.bin/tsx"),
    ["-e", RENDER],
    {
      cwd: ROOT,
      encoding: "utf8",
      env: { ...process.env, RANGE_PLATE: JSON.stringify(plate) },
    }
  );
}

/**
 * Each built fragment's captions and peek drawing, as server markup, by
 * category id: what a completed interior and its desktop peek must show.
 */
const INTERIORS = [
  'import { createElement } from "react";',
  'import { renderToStaticMarkup } from "react-dom/server";',
  'import { FRAGMENTS } from "./components/range/fragments";',
  'import { RANGE_CATEGORIES } from "./content/range";',
  "const out = {};",
  "for (const c of RANGE_CATEGORIES) { const f = FRAGMENTS[c.plate.fragmentId]; if (f) out[c.id] = { caption: f.caption, phoneCaption: f.phoneCaption, peek: renderToStaticMarkup(createElement(f.Peek)) }; }",
  "console.log(JSON.stringify(out));",
].join(" ");

interface Interior {
  caption: string;
  phoneCaption: string;
  peek: string;
}

function interiors(): Record<string, Interior> {
  return JSON.parse(
    execFileSync(path.join(ROOT, "node_modules/.bin/tsx"), ["-e", INTERIORS], {
      cwd: ROOT,
      encoding: "utf8",
    })
  ) as Record<string, Interior>;
}

/** Whether a peek's one displayed drawing is exactly the given markup. */
const peekDraws = (page: Page, side: "left" | "right", markup: string) =>
  peek(page, side)
    .locator("svg:visible")
    .evaluateAll((svgs, html) => {
      const want = document.createElement("template");
      want.innerHTML = html;
      const drawn = want.content.firstElementChild;
      return svgs.length === 1 && !!drawn && svgs[0].isEqualNode(drawn);
    }, markup);

// ---------------------------------------------------------------------------
// The PR this suite was written for, as PRV-1's convention binds it.

const NO_PR = "a CI build without PR_HEAD_SHA (a push) has no PR to judge";

function introducesSuite(sha: string): boolean {
  return !gitOk(["cat-file", "-e", `${sha}:${SPEC_FILE}`]);
}

function ownPr(env: Env = process.env): { range: PrRange } | { skip: string } {
  const range = prRange(env);
  if (!range) return { skip: NO_PR };
  if (!introducesSuite(range.base))
    return { skip: `${range.base} already holds ${SPEC_FILE}` };
  return { range };
}

const changedFiles = (base: string, head: string) =>
  git(["diff", "--name-only", "--no-renames", base, head])
    .split("\n")
    .filter(Boolean);

const outsideScope = (files: string[]) =>
  files.filter(
    (f) => !SCOPE.some((s) => (s.endsWith("/") ? f.startsWith(s) : f === s))
  );

const showJson = <T>(sha: string, file: string): T =>
  JSON.parse(git(["show", `${sha}:${file}`])) as T;

// ===========================================================================

test("the whole shell", async ({ page, browser }, testInfo) => {
  chromiumOnly(testInfo);
  // The shipped list, through PRV-3's validator against the project files.
  const projects = await getProjects();
  const statuses = Object.fromEntries(projects.map((p) => [p.slug, p.status]));
  expect(() => validateRange(RANGE_CATEGORIES, statuses)).not.toThrow();
  expect(RANGE_CATEGORIES.map((c) => c.id)).toEqual(IDS);
  expect(RANGE_CATEGORIES.map((c) => c.tab)).toEqual(TABS);
  expect(RANGE_CATEGORIES.map((c) => c.plate.fragmentId)).toEqual([
    ...FRAGMENT_IDS,
  ]);

  // The interiors PRV-6 and PRV-7 complete, once their rows are built.
  const drawn = interiors();
  const built = [1, 2, 3, 4, 5, 6].filter((i) => interiorBuilt(IDS[i]));
  for (const i of built) expect(drawn[IDS[i]], IDS[i]).toBeDefined();
  const prv6 = expect.arrayContaining(["finance", "sites", "testing"]);
  expect(built.map((i) => IDS[i])).toEqual(prv6);

  for (const width of [1440, 390] as const) {
    await open(page, width);
    await expect(tabs(page)).toHaveText(TABS);
    await expect(slides(page)).toHaveCount(1);
    await expect(slides(page)).toHaveAttribute("aria-label", label(0));
    expect(await counterText(page)).toBe("1 of 7");
    for (let i = 1; i < 7; i++) {
      await tabs(page).nth(i).click();
      await expect(slides(page)).toHaveAttribute("aria-label", label(i));
      const slide = slides(page);
      // A built lab interior is lab.spec's to check (PRV-7).
      if (LAB[i] && built.includes(i)) continue;
      if (built.includes(i)) {
        // A completed interior: its title, description, drawn fragment,
        // the board's caption for this width and the credit.
        const plate = RANGE_CATEGORIES[i].plate as RealPlate;
        const { caption, phoneCaption } = drawn[IDS[i]];
        const fragment = `[data-fragment="${plate.fragmentId}"]:visible`;
        const interior = `[data-board-section="home/plate-${IDS[i]}-interior"]:visible`;
        const wide = width === 1440;
        const about = wide ? plate.desktopDescription : plate.phoneDescription;
        const shown = wide ? caption : phoneCaption;
        const credit = "Built by Seth · Tested by Christine";
        await expect(slide.locator("h2:visible")).toHaveText(NAMES[i]);
        await expect(slide.locator(fragment)).toHaveCount(1);
        await expect(slide.locator(interior).first()).toBeVisible();
        await expect(slide.locator("figcaption:visible")).toHaveText(shown);
        await expect(slide).toContainText(about);
        await expect(slide).toContainText(credit);
        continue;
      }
      // A plate whose interior is not built yet is its frame and title only.
      const text = norm(await slide.innerText());
      expect(text).toBe(LAB[i] ? `${NAMES[i]} Lab demo` : NAMES[i]);
    }
  }

  // 1440: the peeks show the previous and next categories, wrapping.
  await open(page, 1440);
  expect(await peekText(page, "left")).toContain("Testing");
  expect(await peekText(page, "right")).toContain("Finance");
  await tabs(page).nth(6).click();
  expect(await peekText(page, "left")).toContain("Sites");
  expect(await peekText(page, "right")).toContain("Dashboards");
  // Each completed interior's drawing shows in both its desktop peeks: the
  // right one from the plate before it, the left one from the plate after.
  for (const i of built) {
    const { peek: markup } = drawn[IDS[i]];
    const [before, after] = [(i + 6) % 7, (i + 1) % 7];
    await tabs(page).nth(before).click();
    const right = await peekDraws(page, "right", markup);
    expect(await peekText(page, "right")).toContain(TABS[i]);
    expect(right, `${IDS[i]} in the right peek`).toBe(true);
    await tabs(page).nth(after).click();
    const left = await peekDraws(page, "left", markup);
    expect(await peekText(page, "left")).toContain(TABS[i]);
    expect(left, `${IDS[i]} in the left peek`).toBe(true);
  }
  // 390: no side peeks.
  await open(page, 390);
  await expect(peek(page, "left")).toBeHidden();
  await expect(peek(page, "right")).toBeHidden();

  // JavaScript off: every plate is in the server HTML, six of them hidden.
  const context = await browser.newContext({
    javaScriptEnabled: false,
    baseURL: String(testInfo.project.use.baseURL),
  });
  const noJs = await context.newPage();
  await noJs.goto(HOME_ROUTE);
  const all = noJs.locator('[aria-roledescription="slide"]');
  await expect(all).toHaveCount(7);
  await expect(
    noJs.locator('[aria-roledescription="slide"][hidden]')
  ).toHaveCount(6);
  for (let i = 0; i < 7; i++)
    await expect(all.nth(i)).toHaveAttribute("aria-label", label(i));
  await expect(all.nth(0)).not.toHaveAttribute("hidden");
  await context.close();
});

// STU-909: this runs in every project, with a real Tab traversal in each.
// WebKit (and Mobile Safari) skip links on a plain Tab, so there Alt+Tab
// walks every control, as Safari's option-Tab does.
test("every control picks a plate", async ({ page, browserName }) => {
  test.setTimeout(180_000);
  const tab = browserName === "webkit" ? "Alt+Tab" : "Tab";
  const expectPicked = async (i: number, desktop: boolean) => {
    await expect(slides(page)).toHaveCount(1);
    await expect(slides(page)).toHaveAttribute("aria-label", label(i));
    // STU-909: the six unpicked plates stay in layout, but out of role queries.
    await expect(
      page.getByRole("group", { name: label(i), exact: true })
    ).toBeVisible();
    for (let j = 0; j < 7; j++)
      if (j !== i)
        await expect(
          page.getByRole("group", { name: label(j), exact: true })
        ).toHaveCount(0);
    await expect(
      tabs(page).and(page.locator('[aria-pressed="true"]'))
    ).toHaveCount(1);
    await expect(tabs(page).nth(i)).toHaveAttribute("aria-pressed", "true");
    expect(await counterText(page)).toBe(`${i + 1} of 7`);
    if (desktop) {
      expect(await peekText(page, "left")).toContain(TABS[(i + 6) % 7]);
      expect(await peekText(page, "right")).toContain(TABS[(i + 1) % 7]);
    }
  };
  for (const width of [1440, 390] as const) {
    const desktop = width === 1440;
    await open(page, width);
    await expectPicked(0, desktop);
    // Nothing moves on its own.
    await page.waitForTimeout(3000);
    await expectPicked(0, desktop);
    for (const i of [3, 1, 6, 5, 0]) {
      await tabs(page).nth(i).click();
      await expectPicked(i, desktop);
    }
    // Back from the first wraps to the last; next from the last wraps back.
    await page.getByRole("button", { name: "Previous plate" }).click();
    await expectPicked(6, desktop);
    await page.getByRole("button", { name: "Next plate" }).click();
    await expectPicked(0, desktop);
    await page.getByRole("button", { name: "Next plate" }).click();
    await expectPicked(1, desktop);
    await page.getByRole("button", { name: "Previous plate" }).click();
    await expectPicked(0, desktop);

    // STU-909: with all three lab demos mounted, Tab from the last control
    // before the stage to Previous plate stops only inside the picked plate,
    // and reaches a picked lab plate's demo.
    for (const i of [2, 3, 4]) {
      await tabs(page).nth(i).click();
      await expect(demoOf(page, i)).toHaveCount(1);
    }
    const before = desktop
      ? tabs(page).nth(6)
      : page.getByRole("button", { name: "Scroll the categories forward" });
    for (let i = 0; i < 7; i++) {
      await tabs(page).nth(i).click();
      await expectPicked(i, desktop);
      await expectDemosAttached(page);
      await expectOnlyPickedExposed(page, i);
      await expectOnlyPickedFocusable(page, i);
      await before.focus();
      const stops: { slide: string | null; demo: string | null }[] = [];
      let reached = false;
      for (let n = 0; n < 80 && !reached; n++) {
        await page.keyboard.press(tab);
        const at = await page.evaluate(() => {
          const el = document.activeElement;
          return {
            slide:
              el
                ?.closest('[aria-roledescription="slide"]')
                ?.getAttribute("aria-label") ?? null,
            demo:
              el?.closest("[data-lab-demo]")?.getAttribute("data-lab-demo") ??
              null,
            previous: el?.getAttribute("aria-label") === "Previous plate",
          };
        });
        reached = at.previous;
        if (!reached) stops.push({ slide: at.slide, demo: at.demo });
      }
      expect(reached, `${width}: Tab reaches Previous plate`).toBe(true);
      expect(stops.length).toBeGreaterThan(0);
      for (const stop of stops) expect(stop.slide).toBe(label(i));
      if (LAB[i])
        expect(
          stops.some((stop) => stop.demo === demoId(i)),
          `${width}: Tab reaches the ${demoId(i)} demo`
        ).toBe(true);
    }
  }
});

test("the word follows the tab", async ({ page }, testInfo) => {
  chromiumOnly(testInfo);
  for (const width of [1440, 390] as const) {
    await open(page, width);
    await expect(page.locator("h1")).toHaveCount(1);
    const accent = await page.evaluate(() => {
      const probe = document.createElement("span");
      probe.style.color = "var(--accent)";
      document.body.append(probe);
      const colour = getComputedStyle(probe).color;
      probe.remove();
      return colour;
    });
    expect(norm(await page.locator("h1").innerText())).toBe(
      "We build dashboards. We break them first."
    );
    for (let i = 0; i < 7; i++) {
      await tabs(page).nth(i).click();
      await expect(word(page)).toHaveText(WORDS[i]);
      await expect(word(page)).toHaveCSS("color", accent);
      expect(norm(await page.locator("h1").innerText())).toBe(
        `We build ${WORDS[i]}. We break them first.`
      );
    }
  }
});

test("swap motion, fallback and announcement", async ({ page }, testInfo) => {
  chromiumOnly(testInfo);
  await open(page, 1440);
  await settle(page);
  const slide = '[aria-roledescription="slide"]:not([hidden])';
  const plateAnimation = async () => (await animationsOf(page, slide))[0];

  // Next enters from the right: word 280 ms, plate 240 ms, peeks 240 ms.
  await page.getByRole("button", { name: "Next plate" }).click();
  expect(await animationsOf(page, "h1 [data-range-word]")).toEqual([
    { name: "word-in", duration: 280, delay: 0 },
  ]);
  expect(await plateAnimation()).toEqual({
    name: "plate-from-right",
    duration: 240,
    delay: 0,
  });
  for (const side of ["left", "right"]) {
    const item = `[data-board-key="peek-${side}"] div:not([hidden])[data-motion]`;
    expect(await animationsOf(page, item)).toEqual([
      { name: "plate-fade", duration: 240, delay: 0 },
    ]);
  }
  await settle(page);
  expect(SETTLED).toContain(await transformOf(page.locator(slide)));
  await expect(page.locator(slide)).toHaveCSS("opacity", "1");
  await expect(counter(page)).toHaveText("Finance, 2 of 7: finance apps");

  // Previous enters from the left, and so does the wrap from the first.
  await page.getByRole("button", { name: "Previous plate" }).click();
  expect((await plateAnimation()).name).toBe("plate-from-left");
  await page.getByRole("button", { name: "Previous plate" }).click();
  expect((await plateAnimation()).name).toBe("plate-from-left");
  await expect(counter(page)).toHaveText("Testing, 7 of 7: test suites");
  // Next from the last wraps forward, from the right.
  await page.getByRole("button", { name: "Next plate" }).click();
  expect((await plateAnimation()).name).toBe("plate-from-right");
  // A direct pick: a higher index from the right, a lower one from the left.
  await tabs(page).nth(4).click();
  expect((await plateAnimation()).name).toBe("plate-from-right");
  await tabs(page).nth(2).click();
  expect((await plateAnimation()).name).toBe("plate-from-left");
  await expect(counter(page)).toHaveText("Mobile, 3 of 7: mobile apps");
  await settle(page);
  expect(SETTLED).toContain(await transformOf(page.locator(slide)));
  await expect(page.locator(slide)).toHaveCSS("opacity", "1");

  // Reduced motion: no change computes an animation; the end state is at once.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page, 1440);
  await page.getByRole("button", { name: "Next plate" }).click();
  expect(await animationsOf(page, slide)).toEqual([]);
  expect(await animationsOf(page, "h1 [data-range-word]")).toEqual([]);
  expect(
    await animationsOf(
      page,
      '[data-board-key="peek-left"] div:not([hidden])[data-motion]'
    )
  ).toEqual([]);
  await expect(page.locator(slide)).toHaveCSS("opacity", "1");
  await expect(page.locator(slide)).toHaveCSS("transform", "none");
  await expect(counter(page)).toHaveText("Finance, 2 of 7: finance apps");
});

test("load moment plays once", async ({ page }, testInfo) => {
  chromiumOnly(testInfo);
  const openerRow = '[data-board-section="home/opener"]';
  const range = '[data-board-section="home/range"]';
  const line = (n: number) => page.locator(`h1 > span:nth-child(${n})`);
  const tabRow = () => page.locator(`${range} > div[data-motion]`).nth(0);
  const stage = () => page.locator(`${range} > div[data-motion]`).nth(1);
  const dots = (scope: string) => page.locator(`${scope} > svg:visible`);
  // The element in a dot field that plays fade-in: the field or its drawing.
  const MOVER = "xpath=descendant-or-self::*[@data-motion]";
  const css = (target: Locator) =>
    target.evaluate((el) => {
      const cs = getComputedStyle(el);
      return `${cs.animationName} ${cs.animationDuration} ${cs.animationDelay}`;
    });

  for (const width of [1440, 390] as const) {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await open(page, width);
    expect(await css(line(1))).toBe("rise 0.56s 0s");
    expect(await css(line(2))).toBe("rise 0.56s 0.09s");
    await expect(dots(openerRow)).toHaveCount(width === 1440 ? 1 : 2);
    for (const svg of await dots(openerRow).all())
      expect(
        (await css(svg.locator(MOVER).first())).split(" ").slice(0, 2).join(" ")
      ).toBe("fade-in 0.9s");
    if (width === 1440) {
      expect(await css(tabRow())).toBe("fade-in 0.42s 0.36s");
      expect(await css(stage())).toBe("stage-in 0.64s 0.22s");
      expect(
        (await css(dots(range).locator(MOVER).first()))
          .split(" ")
          .slice(0, 2)
          .join(" ")
      ).toBe("fade-in 0.9s");
    } else {
      expect(await css(tabRow())).toBe("fade-in 0.42s 0.3s");
      expect((await css(stage())).split(" ")[0]).toBe("none");
    }

    // Settled: full opacity and no transform; the dots keep their drawn
    // orientation (the phone's left field is the right one mirrored).
    await settle(page);
    for (const target of [line(1), line(2), tabRow(), stage()]) {
      await expect(target).toHaveCSS("opacity", "1");
      expect(SETTLED).toContain(await transformOf(target));
    }
    // The dot fields rest at the theme's dot opacity, not fade-in's 1.
    const allDots = async () => [
      ...(await dots(openerRow).all()),
      ...(width === 1440 ? [dots(range)] : []),
    ];
    for (const svg of await allDots())
      await expect(svg).toHaveCSS("opacity", await dotsToken(page));
    if (width === 390)
      await expect(dots(openerRow).nth(1)).toHaveCSS("scale", "-1 1");

    // No later tab, back, next or theme action starts any of them again.
    await page.evaluate(() => {
      const w = window as unknown as { __starts: string[] };
      w.__starts = [];
      document.addEventListener("animationstart", (e) =>
        w.__starts.push(e.animationName)
      );
    });
    await tabs(page).nth(3).click();
    await page.getByRole("button", { name: "Next plate" }).click();
    await page.getByRole("button", { name: "Previous plate" }).click();
    await page.waitForTimeout(400);
    // After a selection, still the theme's resting opacity.
    for (const svg of await allDots())
      await expect(svg).toHaveCSS("opacity", await dotsToken(page));
    await page
      .getByRole("button", { name: /^switch to (the )?dark/i })
      .filter({ visible: true })
      .first()
      .click();
    await page.waitForTimeout(1000);
    // After the theme change, the dark theme's resting opacity (0.7).
    expect(await dotsToken(page)).toBe("0.7");
    for (const svg of await allDots())
      await expect(svg).toHaveCSS("opacity", "0.7");
    const starts = await page.evaluate(
      () => (window as unknown as { __starts: string[] }).__starts
    );
    expect(
      starts.filter((n) => ["rise", "fade-in", "stage-in"].includes(n))
    ).toEqual([]);
    await page.evaluate(() => localStorage.clear());
  }

  // Reduced motion: none is computed; the first frame is already final.
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const width of [1440, 390] as const) {
    await open(page, width);
    for (const target of [
      line(1),
      line(2),
      tabRow(),
      stage(),
      ...(await dots(openerRow).locator(MOVER).all()),
    ])
      expect((await css(target)).split(" ")[0]).toBe("none");
    for (const target of [line(1), line(2), tabRow(), stage()])
      await expect(target).toHaveCSS("opacity", "1");
  }
});

test("peeks are drawings", async ({ page }, testInfo) => {
  chromiumOnly(testInfo);
  await open(page, 1440);
  for (const side of ["left", "right"] as const) {
    await expect(peek(page, side)).toHaveAttribute("aria-hidden", "true");
    await expect(peek(page, side)).toHaveAttribute("inert", "");
    await expect(
      peek(page, side).locator("a, button, input, select, textarea, [tabindex]")
    ).toHaveCount(0);
  }

  const order = async (count: number) => {
    await opener(page).getByRole("link", { name: "Every project" }).focus();
    const names: string[] = [];
    for (let i = 0; i < count; i++) {
      await page.keyboard.press("Tab");
      names.push(
        await page.evaluate(() => {
          const el = document.activeElement as HTMLElement | null;
          return el?.getAttribute("aria-label") || norm(el?.innerText ?? "");
          function norm(s: string) {
            return s.replace(/\s+/g, " ").trim();
          }
        })
      );
    }
    return names;
  };
  // PRV-8 links the credit's two names, which then join the plate's links.
  const credit = prv8Merged() ? ["Seth", "Christine"] : [];
  expect(await order(11 + credit.length)).toEqual([
    ...TABS,
    ...credit,
    "Read the case study",
    "Open the demo",
    "Previous plate",
    "Next plate",
  ]);
  await open(page, 390);
  expect(await order(13 + credit.length)).toEqual([
    "Scroll the categories back",
    ...TABS,
    "Scroll the categories forward",
    ...credit,
    "Read the case study",
    "Open the demo",
    "Previous plate",
    "Next plate",
  ]);
});

test("phone chip row", async ({ page }, testInfo) => {
  chromiumOnly(testInfo);
  await open(page, 390);
  const row = page.locator("#range-categories");
  const scroll = () => row.evaluate((el) => el.scrollLeft);
  const max = await row.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(max).toBeGreaterThan(0);
  expect(await scroll()).toBe(0);

  // Each scroll button moves the row its way and leaves the pick alone.
  await page
    .getByRole("button", { name: "Scroll the categories forward" })
    .click();
  await expect.poll(scroll).toBeGreaterThan(0);
  await expect(tabs(page).nth(0)).toHaveAttribute("aria-pressed", "true");
  await expect(slides(page)).toHaveAttribute("aria-label", label(0));
  const forward = await scroll();
  await page.waitForTimeout(600);
  await page
    .getByRole("button", { name: "Scroll the categories back" })
    .click();
  await expect.poll(scroll).toBeLessThan(forward);
  await expect(tabs(page).nth(0)).toHaveAttribute("aria-pressed", "true");

  // A picked chip comes to the middle, where the range allows.
  const offCentre = (i: number) =>
    page.evaluate((index) => {
      const r = document.getElementById("range-categories")!;
      const chip = r.querySelectorAll("button")[index];
      const a = r.getBoundingClientRect();
      const b = chip.getBoundingClientRect();
      return Math.abs(b.left + b.width / 2 - (a.left + a.width / 2));
    }, i);
  await tabs(page).nth(3).click();
  await expect.poll(() => offCentre(3)).toBeLessThanOrEqual(8);
  // At either end the row stops at its limit with the pick in view.
  await tabs(page).nth(6).click();
  await expect.poll(scroll).toBeGreaterThanOrEqual(max - 1);
  await expect(tabs(page).nth(6)).toBeInViewport({ ratio: 1 });
  await tabs(page).nth(0).click();
  await expect.poll(scroll).toBe(0);
  await expect(tabs(page).nth(0)).toBeInViewport({ ratio: 1 });

  // The page never scrolls sideways, not even while a plate slides in.
  for (const [name, from] of [
    ["Next plate", "plate-from-right"],
    ["Previous plate", "plate-from-left"],
    ["Next plate", "plate-from-right"],
  ]) {
    await armSwapProbe(page);
    await page.getByRole("button", { name }).click();
    const probe = await swapProbe(page);
    expect(probe.entrance).toBe(from);
    expect(probe.worst).toBeLessThanOrEqual(0);
  }
  const sideways = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth
  );
  expect(sideways).toBeLessThanOrEqual(0);
});

test("day feed", async ({ page, browser }, testInfo) => {
  chromiumOnly(testInfo);
  // Server modules only.
  for (const file of ["Feed.tsx", "Peek.tsx", "fixture.ts", "index.ts"]) {
    const source = read(`components/range/fragments/central-command/${file}`);
    expect(source).not.toMatch(/["']use client["']/);
  }
  const times = (list: readonly { time: string }[]) => list.map((e) => e.time);
  expect(times(FEED)).toEqual([...times(FEED)].sort());

  for (const [width, entries] of [
    [1440, FEED.map((e) => ({ ...e, shown: e.text }))],
    [390, PHONE_FEED.map((e) => ({ ...e, shown: e.phone }))],
  ] as const) {
    await open(page, width);
    const items = slides(page).locator("li[data-source]:visible");
    await expect(items).toHaveCount(width === 1440 ? 6 : 4);
    const rendered = (await items.allInnerTexts()).map(norm);
    expect(rendered).toEqual(
      entries.map((e) => `${e.time} ${e.name} ${e.shown}`)
    );
    const sources = await items.evaluateAll((els) =>
      els.map((li) => ({
        source: li.getAttribute("data-source")!,
        name: li.querySelector("strong")!.textContent,
        colour: getComputedStyle(li.querySelector("[data-colour]")!)
          .backgroundColor,
        token: (() => {
          const probe = document.createElement("span");
          probe.style.color = `var(--frag-cc-${li.getAttribute("data-source")})`;
          document.body.append(probe);
          const c = getComputedStyle(probe).color;
          probe.remove();
          return c;
        })(),
      }))
    );
    for (const s of sources) expect(s.colour).toBe(s.token);
    expect(new Set(sources.map((s) => s.colour)).size).toBe(sources.length);
    expect(sources.map((s) => s.name)).toEqual(entries.map((e) => e.name));
    if (width === 390) {
      const box = await slides(page).boundingBox();
      expect(box!.x + box!.width).toBeLessThanOrEqual(390);
      const sideways = await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth
      );
      expect(sideways).toBeLessThanOrEqual(0);
    }
  }

  // With JavaScript disabled, the server HTML alone shows the feed rows, in
  // order, at both widths.
  const context = await browser.newContext({
    javaScriptEnabled: false,
    baseURL: String(testInfo.project.use.baseURL),
  });
  const noJs = await context.newPage();
  for (const [width, shown] of [
    [1440, FEED.map((e) => `${e.time} ${e.name} ${e.text}`)],
    [390, PHONE_FEED.map((e) => `${e.time} ${e.name} ${e.phone}`)],
  ] as const) {
    await noJs.setViewportSize(SIZES[width]);
    await noJs.goto(HOME_ROUTE);
    const rows = slides(noJs).locator("li[data-source]:visible");
    await expect(rows).toHaveCount(shown.length);
    expect((await rows.allInnerTexts()).map(norm)).toEqual([...shown]);
  }
  await context.close();
});

test("credit and Christine lines", async ({ page, request }, testInfo) => {
  chromiumOnly(testInfo);
  const html = await (await request.get(HOME_ROUTE)).text();
  expect(html).not.toContain("Illustrative wording");
  const linked = prv8Merged();
  for (const width of [1440, 390] as const) {
    await open(page, width);
    const credit = slides(page).locator("p:visible", {
      hasText: "Built by Seth · Tested by Christine",
    });
    await expect(credit).toHaveCount(1);
    await expect(credit).toHaveText("Built by Seth · Tested by Christine");
    // Plain text until PRV-8 merges (D15); then its two person anchors.
    if (linked) {
      await expect(credit.locator("a")).toHaveCount(2);
      await expect(credit.locator("a").nth(0)).toHaveText("Seth");
      await expect(credit.locator("a").nth(0)).toHaveAttribute("href", "#seth");
      await expect(credit.locator("a").nth(1)).toHaveText("Christine");
      await expect(credit.locator("a").nth(1)).toHaveAttribute(
        "href",
        "#christine"
      );
    } else {
      await expect(credit.locator("a")).toHaveCount(0);
    }
    // No pinned check ships for Central Command, so no Christine line.
    await expect(slides(page).locator("[data-christine-line]")).toHaveCount(0);
    await expect(slides(page)).not.toContainText("Checked by Christine");
  }

  // With a valid, audit-pinned check, the plate renders the supplied text in
  // the Christine line's own element, once per layout; without it, the whole
  // line is absent and the credit stays.
  const cc = RANGE_CATEGORIES[0];
  expect(cc.plate.kind).toBe("real");
  const real = cc.plate as Extract<RangeCategory["plate"], { kind: "real" }>;
  const supplied = (text: string): RangeCategory["plate"] => ({
    ...real,
    christineCheck: {
      repo: "StudioSC-dev/studiosc-centralcommand",
      path: "e2e/feed.spec.ts",
      test: "day feed order",
      sha: "0123456789abcdef0123456789abcdef01234567",
      text,
    },
  });
  const DISTINCT = "Fixture check q7x: zebra feed rows stay in order.";
  const OTHER = "Fixture check k2w: walrus entries keep one colour.";
  const BOARD =
    "The day feed stays in time order, and each entry keeps its source's colour.";
  const projects = await getProjects();
  const slugs = projects.map((p) => p.slug);
  expect(() =>
    validateRange([{ ...cc, plate: supplied(DISTINCT) }], slugs)
  ).not.toThrow();

  /** The Christine lines in rendered plate HTML: desktop, then phone. */
  const linesIn = async (html: string) => {
    await page.setContent(html);
    return {
      desktop: (
        await page.locator(".md\\:grid [data-christine-line]").allInnerTexts()
      ).map(norm),
      phone: (
        await page.locator(".md\\:hidden [data-christine-line]").allInnerTexts()
      ).map(norm),
    };
  };
  const expected = (text: string) => ({
    desktop: [`Checked by Christine. ${text}`],
    phone: [`Checked by Christine. ${text}`],
  });
  const withCheck = renderPlate(supplied(DISTINCT));
  expect(await linesIn(withCheck)).toEqual(expected(DISTINCT));
  expect(await linesIn(renderPlate(supplied(OTHER)))).toEqual(expected(OTHER));
  expect(withCheck).not.toContain("Illustrative wording");
  // Control: a plate that printed fixed copy instead of the supplied text
  // fails the same assertion.
  const hardCoded = withCheck.split(DISTINCT).join(BOARD);
  expect(await linesIn(hardCoded)).not.toEqual(expected(DISTINCT));

  const without = renderPlate(real);
  expect(without).not.toContain("data-christine-line");
  expect(without).not.toContain("Checked by Christine");
  // The credit as rendered text, so it holds whether or not PRV-8 has
  // wrapped the names in their person anchors.
  const creditTexts = async (html: string) => {
    await page.setContent(html);
    return (
      await page.locator("p", { hasText: /^Built by/ }).allInnerTexts()
    ).map(norm);
  };
  const CREDIT = "Built by Seth · Tested by Christine";
  expect(await creditTexts(without)).toEqual([CREDIT, CREDIT]);
  // Control: the same plate with PRV-8's anchors mocked in.
  const anchored = without
    .split(CREDIT)
    .join(
      'Built by <a href="#seth">Seth</a> · Tested by <a href="#christine">Christine</a>'
    );
  expect(anchored).not.toContain(CREDIT);
  expect(await creditTexts(anchored)).toEqual([CREDIT, CREDIT]);
  expect(without).not.toContain("Illustrative wording");
});

test("small client, LCP holds", async ({
  page,
  browser,
  request,
}, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(180_000);
  const baseURL = String(testInfo.project.use.baseURL);
  /** The script URLs a route loads, with every Range control used once. */
  const scriptsOf = async (route: string, useRange: boolean) => {
    const context = await browser.newContext({ baseURL });
    const p = await context.newPage();
    await stubVercelInsights(p);
    // The router prefetches the pages the layout links to. Since PRV-11 the
    // baseline page links to "/", which is the Range home, so its prefetch would
    // load the Range chunks into the baseline and hide them from the count.
    // Aborting prefetch requests keeps the baseline to what the page itself runs.
    await p.route("**/*", (route) =>
      route.request().headers()["next-router-prefetch"]
        ? route.abort()
        : route.fallback()
    );
    const urls = new Set<string>();
    p.on("requestfinished", (r) => {
      if (r.resourceType() === "script" && r.url().includes("/_next/"))
        urls.add(new URL(r.url()).pathname);
    });
    for (const width of useRange ? ([1440, 390] as const) : ([1440] as const)) {
      await p.setViewportSize(SIZES[width]);
      await p.goto(route, { waitUntil: "networkidle" });
      if (useRange) {
        for (let i = 1; i < 7; i++) await tabs(p).nth(i).click();
        await p.getByRole("button", { name: "Next plate" }).click();
        await p.getByRole("button", { name: "Previous plate" }).click();
        await p.waitForLoadState("networkidle");
      }
    }
    await context.close();
    return urls;
  };
  // The layout alone: a static page with no client code of its own.
  const baseline = await scriptsOf("/privacy/hermes-personal-assistant", false);
  const range = await scriptsOf(HOME_ROUTE, true);
  const introduced = [...range].filter((u) => !baseline.has(u));
  let gzip = 0;
  for (const url of introduced)
    gzip += gzipSync(await (await request.get(url)).body()).length;
  testInfo.annotations.push({
    type: "range client",
    description: `${introduced.length} chunks, ${gzip} bytes gzip: ${introduced.join(", ")}`,
  });
  expect(introduced.length).toBeGreaterThan(0);
  // Range client budget: 8,320 B gzip (owner ruling, 2026-12-07; was 8,192 B)
  expect(gzip).toBeLessThanOrEqual(8320);

  // No layout shift from navigation to five seconds after load.
  expect(await layoutShift(browser, baseURL, HOME_ROUTE)).toBe(0);
  await page.close();

  // The committed Lighthouse record, under the epic's perf JSON rule.
  const perf = JSON.parse(read(PERF)) as {
    measured_sha: string;
    route: string;
    lighthouse_version: string;
    runs: Array<Record<"perf" | "a11y" | "lcp_ms" | "cls", number>>;
    median: Record<"perf" | "a11y" | "lcp_ms" | "cls", number>;
  };
  expect(perf.measured_sha).toMatch(/^[0-9a-f]{40}$/);
  expect(perf.route).toBe("/preview/home");
  expect(perf.lighthouse_version).toMatch(/^\d+\.\d+\.\d+/);
  expect(perf.runs).toHaveLength(3);
  expect(perfRunProblems(perf.runs)).toEqual([]);
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[1];
  for (const key of ["perf", "a11y", "lcp_ms", "cls"] as const)
    expect(perf.median[key]).toBeCloseTo(
      median(perf.runs.map((r) => r[key])),
      6
    );
  expect(perf.median.lcp_ms).toBeLessThanOrEqual(3800);
  // The record binds the PR that changes it: measured at an ancestor of the
  // head, with no code change since.
  const range2 = prRange();
  if (!range2 || !changedByPr(range2, PERF)) {
    testInfo.annotations.push({
      type: "not bound",
      description: `${range2 ? `this PR does not change ${PERF}` : NO_PR}; only the thresholds are asserted.`,
    });
    return;
  }
  expect(
    gitOk(["merge-base", "--is-ancestor", perf.measured_sha, range2.head])
  ).toBe(true);
  const changed = git(["diff", "--name-only", perf.measured_sha, range2.head])
    .split("\n")
    .filter((f) => /^(app|components|content|lib|public)\//.test(f));
  expect(changed).toEqual([]);
});

test("home links", async ({ page }, testInfo) => {
  chromiumOnly(testInfo);
  expect(HOME_ROUTE).toBe("/");
  await stubVercelInsights(page);
  await page.goto(HOME_ROUTE);

  const OPENER_LINKS: Record<string, string> = {
    "Start a project": "/contact",
    "Every project": "#work",
  };
  const links: Record<string, string> = {
    ...OPENER_LINKS,
    "Read the case study": "/work/central-command",
    "Open the demo": "https://centralcommand.studiosc.dev",
  };
  for (const width of [1440, 390] as const) {
    await open(page, width);
    // Control: another link of the same name elsewhere on the page (PRV-4's
    // header CTA) neither breaks nor satisfies these checks.
    await page.evaluate(() => {
      const decoy = document.createElement("a");
      decoy.href = "/elsewhere";
      decoy.textContent = "Start a project";
      document.body.prepend(decoy);
    });
    for (const [name, href] of Object.entries(links)) {
      const scope = name in OPENER_LINKS ? opener(page) : slides(page);
      await expect(
        scope.getByRole("link", { name, exact: true })
      ).toHaveAttribute("href", href);
    }
  }
});

test("PRV-5 fidelity rows", async ({ browser }, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(300_000);
  const sections = JSON.parse(read(SECTIONS)) as Sections;
  const mine = sections.rows.filter((r) => r.ticket === "PRV-5");
  expect(mine.map((r) => r.id)).toEqual(PRV5_ROWS);
  for (const row of mine) {
    expect(row.built).toBe(true);
    expect(row.route).toBe("/");
    for (const width of ["1440", "390"] as const)
      for (const theme of ["light", "dark"] as const)
        expect(row.sources[width]?.[theme]?.board).toBeTruthy();
  }
  expect(JSON.parse(read(MERGED))).toContain("PRV-5");
  // On PRV-5's own PR the interiors PRV-6 and PRV-7 build stay unbuilt.
  const own = ownPr();
  if ("range" in own) {
    const later = sections.rows.filter((r) =>
      /^home\/plate-.*-interior$/.test(r.id)
    );
    expect(later).toHaveLength(6);
    for (const row of later) expect(row.built).toBe(false);
  }
  // fidelity.spec.ts judges every built row in every state. This pass shows
  // the harness compares each PRV-5 row in the first state the boards draw
  // for it, at both widths and in both themes; a row is only ever compared
  // in a state of its own.
  const wanted: string[] = [];
  for (const row of mine)
    for (const width of ["1440", "390"] as const) {
      const states = rowStates(sections, row, width);
      expect(states.length).toBeGreaterThan(0);
      for (const theme of ["light", "dark"])
        wanted.push(`${row.id} ${states[0]} ${width} ${theme}`);
    }
  const states = [...new Set(wanted.map((w) => w.split(" ")[1]))];
  const result = await checkSite({
    dir: path.join(ROOT, "docs/boards"),
    baseURL: String(testInfo.project.use.baseURL),
    browser,
    only: { rows: PRV5_ROWS, states, rm: false },
  });
  for (const comparison of wanted) expect(result.checked).toContain(comparison);
  for (const comparison of result.checked) {
    const [id, state] = comparison.split(" ");
    expect(mine.find((r) => r.id === id)?.states).toContain(state);
  }
});

test("changes stay within scope", async ({}, testInfo) => {
  chromiumOnly(testInfo);
  const own = ownPr();
  test.skip(
    "skip" in own,
    `${"skip" in own ? own.skip : ""}: PRV-5's scope is checked on its own PR.`
  );
  const { base, head } = (own as { range: PrRange }).range;
  const files = changedFiles(base, head);
  expect(outsideScope(files)).toEqual([]);
  expect(files).not.toContain("e2e/homepage.spec.ts");
  // Control: a file outside Scope is caught, and so is any other ticket.
  expect(
    outsideScope([
      "e2e/homepage.spec.ts",
      "components/range/x.tsx",
      "docs/tickets/PRV-4.md",
      TICKET,
      "docs/boards/ref/range-phone/home.range-chips-back-390-dark.webp",
      "docs/boards/ref/range-dark-desktop/home.range-default-1440-dark.webp",
    ])
  ).toEqual([
    "e2e/homepage.spec.ts",
    "docs/tickets/PRV-4.md",
    "docs/boards/ref/range-dark-desktop/home.range-default-1440-dark.webp",
  ]);

  // The ticket: the only docs/tickets change is dropping its "PRV-5" id
  // line and appending the owner's amendment of 2026-12-02; the rest is the
  // audited text.
  const ticketDocs = files.filter((f) => f.startsWith("docs/tickets/"));
  expect(ticketDocs).toEqual([TICKET]);
  const ticketAt = (sha: string) => gitBuffer(["show", `${sha}:${TICKET}`]);
  const ticketBefore = ticketAt(base).toString("utf8");
  expect(ticketBefore.startsWith("PRV-5\n")).toBe(true);
  const ticketAfter = ticketAt(head).toString("utf8");
  const audited = ticketBefore.slice("PRV-5\n".length);
  expect(ticketAfter.startsWith(audited)).toBe(true);
  expect(ticketAfter.slice(audited.length).startsWith(AMENDMENT_HEAD)).toBe(
    true
  );
  expect(createHash("sha256").update(ticketAt(head)).digest("hex")).toBe(
    TICKET_SHA256
  );

  // Owner, 2026-12-02: deviations.md changes only D4's and D6's state
  // cells, each gaining exactly the four phone chip states.
  const showText = (sha: string, file: string) =>
    gitBuffer(["show", `${sha}:${file}`]).toString("utf8");
  const extended = showText(base, DEVIATIONS)
    .split("\n")
    .map((line) => {
      if (!/^\| D[46] \|/.test(line)) return line;
      const cells = line.split(" | ");
      cells[2] = `${cells[2]}, ${CHIP_STATES.join(", ")}`;
      return cells.join(" | ");
    })
    .join("\n");
  expect(showText(head, DEVIATIONS)).toBe(extended);

  // Owner, 2026-12-02: spec.json changes only range-phone's eight chip
  // captures, which now measure the range and the Dashboards plate as the
  // default captures do (the Christine line and its marker left out). Every
  // other capture keeps its measurements and shot bytes: regen files each
  // distinct shot under the first capture (in state order) that draws it, so
  // a shot the chip captures now share may only move its file path.
  const specBefore = unpackSpec(showText(base, SPEC));
  const specAfter = unpackSpec(showText(head, SPEC));
  expect(specAfter.version).toBe(specBefore.version);
  const chipKeys = ["light", "dark"].flatMap((theme) =>
    CHIP_STATES.map((state) => `${theme}/${state}`)
  );
  const { [PHONE_BOARD]: phoneBefore, ...othersBefore } = specBefore.boards;
  const { [PHONE_BOARD]: phoneAfter, ...othersAfter } = specAfter.boards;
  expect(othersAfter).toEqual(othersBefore);
  expect(Object.keys(phoneAfter.captures).sort()).toEqual(
    Object.keys(phoneBefore.captures).sort()
  );
  const unchips = (ref: typeof phoneBefore) =>
    JSON.parse(
      JSON.stringify(
        {
          ...ref,
          captures: Object.fromEntries(
            Object.entries(ref.captures).filter(([k]) => !chipKeys.includes(k))
          ),
        },
        (k, v: unknown) => (k === "shot" ? undefined : v)
      )
    ) as unknown;
  expect(unchips(phoneAfter)).toEqual(unchips(phoneBefore));
  for (const key of chipKeys) {
    const rows = phoneAfter.captures[key].rows;
    expect(rows["home/range"]?.box[3], key).toBe(907);
    expect(rows["home/plate-dashboards"]?.box[3], key).toBe(731);
  }
  // No new pixels outside the chip captures, and every shot file at the
  // head holds the bytes its entry records.
  const shotsOf = (ref: typeof phoneBefore, keep: (k: string) => boolean) =>
    Object.entries(ref.captures)
      .filter(([k]) => keep(k))
      .flatMap(([, c]) => Object.values(c.rows))
      .flatMap((r) => (r ? [r] : []));
  const baseShas = new Set(
    shotsOf(phoneBefore, () => true).map((r) => r.shotSha)
  );
  const newShas = shotsOf(phoneAfter, (k) => !chipKeys.includes(k))
    .map((r) => r.shotSha)
    .filter((sha) => !baseShas.has(sha));
  expect(newShas).toEqual([]);
  // range-phone/ holds exactly the images its captures reference.
  const tracked = git([
    "ls-tree",
    "-r",
    "--name-only",
    head,
    "docs/boards/ref/range-phone/",
  ])
    .split("\n")
    .filter(Boolean)
    .sort();
  const referenced = [
    ...new Set(
      shotsOf(phoneAfter, () => true).map((r) => `docs/boards/${r.shot}`)
    ),
  ].sort();
  expect(tracked).toEqual(referenced);
  // Each file is hashed once, and every row's recorded digest is checked
  // against it, so a row sharing a path cannot vouch for another.
  const digests = new Map<string, string>();
  const digestOf = (shot: string | undefined) => {
    // A row without a shot has no file to vouch for it.
    if (!shot) return "no shot";
    let digest = digests.get(shot);
    if (!digest) {
      digest = createHash("sha256")
        .update(gitBuffer(["show", `${head}:docs/boards/${shot}`]))
        .digest("hex");
      digests.set(shot, digest);
    }
    return digest;
  };
  for (const [key, c] of Object.entries(phoneAfter.captures))
    for (const [id, r] of Object.entries(c.rows))
      if (r) expect(digestOf(r.shot), `${key} ${id}`).toBe(r.shotSha);

  // urls.json gains only /preview/home.
  const urlsBefore = showJson<{ sha: string; note: string; urls: string[] }>(
    base,
    URLS
  );
  const urlsAfter = JSON.parse(read(URLS)) as typeof urlsBefore;
  expect(urlsAfter).toEqual({
    ...urlsBefore,
    urls: [...urlsBefore.urls, "/preview/home"],
  });

  // merged.json gains only PRV-5.
  const mergedBefore = showJson<string[]>(base, MERGED);
  expect(JSON.parse(read(MERGED))).toEqual([...mergedBefore, "PRV-5"]);

  // sections.json changes only the PRV-5 rows' built flags.
  const before = showJson<Sections>(base, SECTIONS);
  const after = JSON.parse(read(SECTIONS)) as Sections;
  const strip = (s: Sections) => ({
    ...s,
    rows: s.rows.map((r) =>
      PRV5_ROWS.includes(r.id) ? { ...r, built: false } : r
    ),
  });
  expect(strip(after)).toEqual(strip(before));
  for (const id of PRV5_ROWS)
    expect(before.rows.find((r) => r.id === id)?.built).toBe(false);
});

// ===========================================================================
// STU-909: the stage is as tall as the tallest plate, so the controls row and
// "The two of us" below it never move when the picked plate changes.

type Theme = "light" | "dark";
const STAGE_SIZES = {
  1440: SIZES[1440],
  800: { width: 800, height: 900 },
  390: SIZES[390],
} as const;
type StageWidth = keyof typeof STAGE_SIZES;

/** What the hold probe saw since it was last read. */
interface Hold {
  /** The largest move of the controls row's top edge, in px. */
  controls: number;
  /** The largest move of the "The two of us" heading's top edge, in px. */
  people: number;
  /** Every stage height seen. */
  stages: number[];
  /** Each plate entrance that started: the plate's label and its animation. */
  entrances: { slide: string; name: string }[];
}

/** Waits for every finite animation; a lab demo's endless turn keeps going. */
const settleFinite = (page: Page) =>
  page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().endTime !== Infinity)
        .map((a) => a.finished.catch(() => null))
    ).then(() => null)
  );

/** Waits for `n` animation frames. */
const frames = (page: Page, n = 3) =>
  page.evaluate(
    (n) =>
      new Promise<void>((done) => {
        const step = (k: number) =>
          k ? requestAnimationFrame(() => step(k - 1)) : done();
        step(n);
      }),
    n
  );

/** A fresh home at one width, theme and motion setting. */
async function freshHome(
  browser: Browser,
  testInfo: TestInfo,
  width: StageWidth,
  theme: Theme,
  reducedMotion: "reduce" | "no-preference"
) {
  const context = await browser.newContext({
    baseURL: String(testInfo.project.use.baseURL),
    viewport: STAGE_SIZES[width],
    colorScheme: theme,
    reducedMotion,
  });
  const page = await context.newPage();
  await stubVercelInsights(page);
  await page.goto(HOME_ROUTE);
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  await page.evaluate(() => document.fonts.ready.then(() => null));
  await settleFinite(page);
  return { page, close: () => context.close() };
}

/**
 * Arms a probe that reads the top edges of the controls row and of "The two
 * of us" heading against their positions now, and the stage's height, on
 * every frame and right after every DOM change. Positions are document
 * relative, or relative to the top of `home/range` when `fromRange`. It also
 * records each plate entrance that starts. Read it with `takeHold`.
 */
const armHold = (page: Page, fromRange: boolean) =>
  page.evaluate((fromRange) => {
    const q = (s: string) => document.querySelector<HTMLElement>(s)!;
    const range = q('[data-board-section="home/range"]');
    const controls = q('button[aria-label="Previous plate"]').parentElement!;
    const people = q("#people-title");
    const stage = q('[aria-roledescription="slide"]').parentElement!;
    const top = (el: Element) => el.getBoundingClientRect().top + scrollY;
    const read = () => {
      const origin = fromRange ? top(range) : 0;
      return {
        controls: top(controls) - origin,
        people: top(people) - origin,
        stage: stage.getBoundingClientRect().height,
      };
    };
    const start = read();
    const empty = () => ({
      controls: 0,
      people: 0,
      stages: [] as number[],
      entrances: [] as { slide: string; name: string }[],
    });
    let seen = empty();
    const sample = () => {
      const now = read();
      seen.controls = Math.max(
        seen.controls,
        Math.abs(now.controls - start.controls)
      );
      seen.people = Math.max(seen.people, Math.abs(now.people - start.people));
      if (!seen.stages.includes(now.stage)) seen.stages.push(now.stage);
    };
    const frame = () => {
      sample();
      requestAnimationFrame(frame);
    };
    sample();
    requestAnimationFrame(frame);
    new MutationObserver(sample).observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
    });
    stage.addEventListener("animationstart", (event) => {
      const el = event.target as HTMLElement;
      if (el.getAttribute("aria-roledescription") === "slide")
        seen.entrances.push({
          slide: el.getAttribute("aria-label")!,
          name: event.animationName,
        });
    });
    (window as unknown as { __hold: () => Hold }).__hold = () => {
      const out = seen;
      seen = empty();
      sample();
      return out;
    };
  }, fromRange);

const takeHold = (page: Page) =>
  page.evaluate(() => (window as unknown as { __hold: () => Hold }).__hold());

/**
 * Each plate's own height at the stage's width, with grid stretching off for
 * the measurement. Read once every lab demo has mounted.
 */
const naturalHeights = (page: Page) =>
  page.evaluate(() => {
    const all = [
      ...document.querySelectorAll<HTMLElement>(
        '[aria-roledescription="slide"]'
      ),
    ];
    for (const slide of all) slide.style.alignSelf = "start";
    const heights = all.map((slide) => slide.getBoundingClientRect().height);
    for (const slide of all) slide.style.alignSelf = "";
    return heights;
  });

/**
 * After a pick: plate `i` is shown, a lab plate's demo has mounted, and every
 * finite animation has finished. Returns what the probe saw since the pick.
 */
async function settleSwap(page: Page, i: number): Promise<Hold> {
  await expect(slides(page)).toHaveAttribute("aria-label", label(i));
  if (LAB[i]) await expect(demoOf(page, i)).toHaveCount(1);
  await settleFinite(page);
  await frames(page);
  return takeHold(page);
}

interface SwapRun {
  /** What the probe saw from arming to the first swap. */
  start: Hold;
  swaps: { to: number; hold: Hold }[];
  /** Each plate's natural height, every lab demo mounted. */
  natural: number[];
}

/**
 * AC1's measurement on a fresh page: picks every plate in turn by its tab
 * (1440, 800) or chip (390), each lab plate's first pick waiting for its demo
 * to mount, then measures each plate's natural height.
 */
async function swapEveryPlate(page: Page, width: StageWidth): Promise<SwapRun> {
  await armHold(page, width === 800);
  await frames(page);
  const start = await takeHold(page);
  const swaps: SwapRun["swaps"] = [];
  for (const i of [1, 2, 3, 4, 5, 6, 0]) {
    await tabs(page).nth(i).click();
    swaps.push({ to: i, hold: await settleSwap(page, i) });
  }
  await expectDemosAttached(page);
  return { start, swaps, natural: await naturalHeights(page) };
}

/** Both edges held at 0 px, and the stage always the tallest plate's height. */
function expectHeld(run: SwapRun, at: string) {
  const tallest = Math.max(...run.natural);
  expect(run.start.stages, `${at}: the stage before the first swap`).toEqual([
    tallest,
  ]);
  expect(run.start.controls + run.start.people, at).toBe(0);
  for (const { to, hold } of run.swaps) {
    const swap = `${at}: the swap to ${IDS[to]}`;
    expect(hold.controls, `${swap} moves the controls row`).toBe(0);
    expect(hold.people, `${swap} moves "The two of us"`).toBe(0);
    expect(hold.stages, `${swap}: the stage height`).toEqual([tallest]);
  }
}

test("the section below holds still across all seven plates", async ({
  browser,
}, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(300_000);
  for (const width of [1440, 800, 390] as const)
    for (const theme of ["light", "dark"] as const) {
      const home = await freshHome(
        browser,
        testInfo,
        width,
        theme,
        "no-preference"
      );
      expectHeld(await swapEveryPlate(home.page, width), `${width} ${theme}`);
      await home.close();
    }
});

test("the stage holds still with reduced motion", async ({
  browser,
}, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(300_000);
  for (const width of [1440, 800, 390] as const)
    for (const theme of ["light", "dark"] as const) {
      const home = await freshHome(browser, testInfo, width, theme, "reduce");
      const run = await swapEveryPlate(home.page, width);
      expectHeld(run, `${width} ${theme} reduced`);
      // No plate entrance runs.
      for (const { to, hold } of run.swaps)
        expect(hold.entrances, `${width} ${theme}: ${IDS[to]}`).toEqual([]);
      await expect(slides(home.page)).toHaveCSS("animation-name", "none");
      await home.close();
    }
});

test("swap by tab, next and back keeps the stage height", async ({
  browser,
}, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(300_000);
  for (const width of [1440, 390] as const)
    for (const theme of ["light", "dark"] as const) {
      const at = `${width} ${theme}`;
      const home = await freshHome(
        browser,
        testInfo,
        width,
        theme,
        "no-preference"
      );
      const page = home.page;
      await armHold(page, false);
      await frames(page);
      const start = await takeHold(page);
      const holds: { step: string; hold: Hold }[] = [];
      const pick = (i: number) => () => tabs(page).nth(i).click();
      const next = () =>
        page.getByRole("button", { name: "Next plate" }).click();
      const back = () =>
        page.getByRole("button", { name: "Previous plate" }).click();
      // Each click starts one new entrance, on the newly picked plate, and
      // the next click waits for it to finish.
      const step = async (
        name: string,
        to: number,
        click: () => Promise<void>,
        entrance: "plate-from-right" | "plate-from-left"
      ) => {
        await click();
        const hold = await settleSwap(page, to);
        holds.push({ step: `${at}: ${name}`, hold });
        expect(hold.entrances, `${at}: ${name}`).toEqual([
          { slide: label(to), name: entrance },
        ]);
      };
      await step("pick Form helper", 3, pick(3), "plate-from-right");
      await step("pick Tally & Trace", 1, pick(1), "plate-from-left");
      await step("next", 2, next, "plate-from-right");
      await step("next again", 3, next, "plate-from-right");
      await step("back", 2, back, "plate-from-left");
      await step("back again", 1, back, "plate-from-left");
      await step("back to the first", 0, back, "plate-from-left");
      await step("back wraps to the last", 6, back, "plate-from-left");
      await step("next wraps to the first", 0, next, "plate-from-right");
      await step("pick Turntable", 4, pick(4), "plate-from-right");
      await step("pick Sites", 5, pick(5), "plate-from-right");
      await expectDemosAttached(page);
      const tallest = Math.max(...(await naturalHeights(page)));
      expect(start.stages, `${at}: before the first swap`).toEqual([tallest]);
      for (const { step: name, hold } of holds) {
        expect(hold.controls, `${name} moves the controls row`).toBe(0);
        expect(hold.people, `${name} moves "The two of us"`).toBe(0);
        expect(hold.stages, `${name}: the stage height`).toEqual([tallest]);
      }
      await home.close();
    }
});

/**
 * The per-plate sizing this ticket replaces, for the failure control: an
 * unpicked plate takes no space. It sits in the same layer as the fix and
 * outranks it.
 */
const PER_PLATE =
  '@layer base { [aria-roledescription="slide"][hidden][hidden] { display: none !important; } }';

test("per-plate sizing fails the position check", async ({
  browser,
}, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(180_000);
  for (const width of [1440, 390] as const) {
    const home = await freshHome(
      browser,
      testInfo,
      width,
      "light",
      "no-preference"
    );
    await home.page.addStyleTag({ content: PER_PLATE });
    await expect(
      home.page.locator('[aria-roledescription="slide"][hidden]').first()
    ).toHaveCSS("display", "none");
    const run = await swapEveryPlate(home.page, width);
    const moved = run.swaps.filter(
      ({ hold }) => hold.controls > 0 || hold.people > 0
    );
    expect(
      moved.length,
      `${width}: swaps that move the section below`
    ).toBeGreaterThan(0);
    expect(() => expectHeld(run, `${width} per-plate`)).toThrow();
    await home.close();
  }
});

// ---------------------------------------------------------------------------
// STU-909's scope, checked on the PR that adds it.

const STU909_TITLE = "fixed stage stays within scope";
const STU909_FILES = [
  "components/range/Range.tsx",
  "components/range/RangeSwitch.tsx",
  "app/globals.css",
  "e2e/range.spec.ts",
  "e2e/support/cards.ts",
  "e2e/design-tokens.spec.ts",
  DEVIATIONS,
];
/** The owner's request every added register row cites, as its `from` opens. */
const STU909_FROM =
  'owner request, 2026-12-15: "On the front page, the carousel doesn\'t have a uniform size for the content, so clicking left and right on the carousel causes the layout to change. This part (the carousel div) should be fixed in place, it should not move the next div up and down(the two of us)" (STU-909)';
/**
 * The home rows the fixed stage changes: the range and every plate shorter
 * than the tallest (Finance is the tallest at both board widths).
 */
const STAGE_ROWS =
  /^home\/(range|plate-(dashboards|mobile|ai|3d|sites|testing))$/;
const NUMBER = /^-?\d+(\.\d+)?$/;

/** How a key edge follows the stage as it grows to the tallest plate. */
type Follows = "still" | "peek top" | "peek bottom" | "stage bottom";
type Edges = { top: Follows; bottom: Follows };

/** The boards' measurements and the rows' sources, at the PR head. */
interface Boards {
  spec: SpecFile;
  sections: Sections;
}

/**
 * What the fixed stage changes on one row in one board capture, from the
 * board's own numbers. The stage grows from the picked plate's height to the
 * tallest plate's on that board; where the picked plate is the tallest, it
 * changes nothing (null). Keys above the picked plate stay put, and keys
 * below it move with the stage's bottom. In the range, the keys inside the
 * plate's band are the peeks and their text, which Range.tsx places by a
 * share of the stage's height: their tops move and the peeks grow. Inside a
 * plate only its frame grows, its content being top-aligned. A string says
 * why there is no answer.
 */
function stageEdges(
  boards: Boards,
  section: string,
  state: string,
  width: string,
  theme: string
): Map<string, Edges> | null | string {
  const row = boards.sections.rows.find((r) => r.id === section);
  const source = row?.sources[width as BoardWidth]?.[theme as BoardTheme];
  const board = source ? boards.spec.boards[source.board] : undefined;
  const capture = board?.captures[`${theme}/${state}`];
  if (!board || !capture) return "no board capture";
  const plateOf = (c: Capture) =>
    Object.entries(c.rows).filter(
      (e): e is [string, RowMeasure] =>
        !!e[1] && /^home\/plate-[a-z0-9]+$/.test(e[0])
    );
  const picked = plateOf(capture);
  if (picked.length !== 1) return "no single picked plate";
  const [pickedId, plate] = picked[0];
  const tallest = Math.max(
    ...Object.entries(board.captures)
      .filter(([k]) => k.startsWith(`${theme}/`) && !k.includes("+"))
      .flatMap(([, c]) => plateOf(c).map(([, r]) => r.box[3]))
  );
  if (tallest - plate.box[3] <= 0) return null;
  const edges = new Map<string, Edges>();
  if (section === pickedId) {
    for (const k of plate.keys)
      edges.set(
        k.key,
        k.key === "frame:0"
          ? { top: "still", bottom: "stage bottom" }
          : { top: "still", bottom: "still" }
      );
    return edges;
  }
  const range = capture.rows[section];
  if (section !== "home/range" || !range) return "not drawn in this state";
  const top = plate.box[1] - range.box[1];
  const bottom = top + plate.box[3];
  for (const k of range.keys) {
    const [, y, , h] = k.box;
    if (y >= bottom)
      edges.set(k.key, { top: "stage bottom", bottom: "stage bottom" });
    else if (y >= top && y + h <= bottom)
      edges.set(
        k.key,
        k.key.startsWith("peek-")
          ? { top: "peek top", bottom: "peek bottom" }
          : { top: "peek top", bottom: "peek top" }
      );
    else edges.set(k.key, { top: "still", bottom: "still" });
  }
  return edges;
}

/**
 * Whether the fixed stage changes this property here: the row's height, a
 * key whose two edges follow differently (its height and aspect ratio), a
 * key whose top moves (its y), or a gap whose two ends move differently.
 */
function stageChanges(edges: Map<string, Edges>, property: string): boolean {
  if (property === "box height") return true;
  const key = /^key (\S+) (height|aspect ratio|y)$/.exec(property);
  if (key) {
    const e = edges.get(key[1]);
    if (!e) return false;
    return key[2] === "y" ? e.top !== "still" : e.top !== e.bottom;
  }
  const gap = /^gap (\S+) to (\S+)$/.exec(property);
  if (gap) {
    const [a, b] = [edges.get(gap[1]), edges.get(gap[2])];
    return !!a && !!b && a.bottom !== b.top;
  }
  return false;
}

/** The lines `after` adds to `before`, or null when it drops or edits one. */
function addedLines(before: string, after: string): string[] | null {
  const was = before.split("\n");
  const added: string[] = [];
  let i = 0;
  for (const line of after.split("\n")) {
    if (i < was.length && line === was[i]) i++;
    else added.push(line);
  }
  return i === was.length ? added : null;
}

/** What is wrong with the register's change, by STU-909's rules. */
function registerProblems(
  before: string,
  after: string,
  boards: Boards
): string[] {
  const added = addedLines(before, after);
  if (!added) return [`${DEVIATIONS}: drops or edits a line`];
  const had = new Set(parseDeviations(before).map((d) => d.id));
  const rows = parseDeviations(after).filter((d) => !had.has(d.id));
  const problems: string[] = [];
  if (rows.length !== added.length)
    problems.push(`${DEVIATIONS}: adds lines that are not new rows`);
  for (const d of rows) {
    if (!isAccepted(d)) problems.push(`${d.id}: not signed by the owner`);
    if (!d.from.startsWith(STU909_FROM))
      problems.push(`${d.id}: does not cite the owner's 2026-12-15 request`);
    for (const [name, list] of [
      ["section", d.section],
      ["state", d.state],
      ["width", d.width],
      ["theme", d.theme],
    ] as const)
      if (!list.length || list.some((v) => !v))
        problems.push(`${d.id}: no ${name}`);
    if (!NUMBER.test(d.board) || !NUMBER.test(d.built))
      problems.push(`${d.id}: board and built are not numbers`);
    else if (Number(d.board) === Number(d.built))
      problems.push(`${d.id}: board and built are the same`);
    for (const section of d.section) {
      if (!STAGE_ROWS.test(section)) {
        problems.push(`${d.id}: ${section} is not a stage row`);
        continue;
      }
      const wrong = d.state.flatMap((state) =>
        d.width.flatMap((width) =>
          d.theme.flatMap((theme) => {
            const edges = stageEdges(boards, section, state, width, theme);
            const at = `${section} ${state} ${width} ${theme}`;
            if (typeof edges === "string") return [`${at}: ${edges}`];
            if (!edges) return [`${at}: the picked plate is the tallest`];
            return stageChanges(edges, d.property)
              ? []
              : [`${at}: the stage does not change ${d.property}`];
          })
        )
      );
      if (wrong.length) problems.push(`${d.id}: ${wrong[0]}`);
    }
    if (d.expires) problems.push(`${d.id}: expires`);
  }
  return problems;
}

test(STU909_TITLE, async ({}, testInfo) => {
  chromiumOnly(testInfo);
  const range = prRange();
  test.skip(!range, NO_PR);
  const { base, head } = range!;
  const fork = git(["merge-base", base, head]).trim();
  const specAtFork = gitOk(["cat-file", "-e", `${fork}:${SPEC_FILE}`])
    ? git(["show", `${fork}:${SPEC_FILE}`])
    : "";
  test.skip(
    specAtFork.includes(STU909_TITLE),
    `${fork} already holds "${STU909_TITLE}": STU-909's scope is checked on its own PR`
  );
  const outside = (files: string[]) =>
    files.filter((f) => !STU909_FILES.includes(f));
  expect(outside(changedFiles(fork, head))).toEqual([]);
  const register = (sha: string) => git(["show", `${sha}:${DEVIATIONS}`]);
  const before = register(fork);
  const after = register(head);
  const boards: Boards = {
    spec: unpackSpec(git(["show", `${head}:${SPEC}`])),
    sections: JSON.parse(git(["show", `${head}:${SECTIONS}`])) as Sections,
  };
  // Soft, so the controls below still run while rows await the owner.
  expect.soft(registerProblems(before, after, boards)).toEqual([]);

  // Controls: each kind of change outside the ticket is caught.
  expect(
    outside(["components/range/Plate.tsx", "app/globals.css", SPEC])
  ).toEqual(["components/range/Plate.tsx", SPEC]);
  const cells = (c: Record<string, string>) =>
    `| ${c.id} | ${c.section} | ${c.state} | ${c.width} | light, dark | \`${c.property}\` | \`${c.board}\` | \`${c.built}\` | ${c.from} | ${c.accepted} | - |`;
  const good = {
    id: "STU909-control",
    section: "home/range",
    state: "tab-ai, tab-ai-rm",
    width: "1440",
    property: "box height",
    board: "606",
    built: "862",
    from: `${STU909_FROM}; control`,
    accepted: "owner, 2026-12-16",
  };
  const plus = (row: string) => `${before.replace(/\n$/, "")}\n${row}\n`;
  const problemsOf = (change: Partial<typeof good>) =>
    registerProblems(before, plus(cells({ ...good, ...change })), boards);
  const id = good.id;
  const unchanged = (at: string, property: string) => [
    `${id}: ${at}: the stage does not change ${property}`,
  ];
  expect(problemsOf({})).toEqual([]);
  expect(problemsOf({ property: "key control:7 y" })).toEqual([]);
  expect(
    problemsOf({
      state: "tab-sites",
      width: "390",
      property: "key control:9 y",
    })
  ).toEqual([]);
  expect(problemsOf({ property: "gap peek-left to peek-right" })).toEqual([]);
  expect(problemsOf({ accepted: "pending" })).toEqual([
    `${id}: not signed by the owner`,
  ]);
  expect(problemsOf({ from: "the stage" })).toEqual([
    `${id}: does not cite the owner's 2026-12-15 request`,
  ]);
  expect(problemsOf({ section: "home/people" })).toEqual([
    `${id}: home/people is not a stage row`,
  ]);
  expect(problemsOf({ section: "home/plate-finance" })).toEqual([
    `${id}: home/plate-finance is not a stage row`,
  ]);
  expect(problemsOf({ section: "" })).toEqual([`${id}: no section`]);
  expect(problemsOf({ board: "tall" })).toEqual([
    `${id}: board and built are not numbers`,
  ]);
  expect(problemsOf({ built: "606" })).toEqual([
    `${id}: board and built are the same`,
  ]);
  // Sol: where Finance, the tallest plate, is picked, the stage holds its
  // height, so neither its height nor anything below it changes.
  expect(problemsOf({ state: "tab-finance, tab-finance-rm" })).toEqual([
    `${id}: home/range tab-finance 1440 light: the picked plate is the tallest`,
  ]);
  expect(
    problemsOf({ state: "plate-next", property: "key control:7 y" })
  ).toEqual([
    `${id}: home/range plate-next 1440 light: the picked plate is the tallest`,
  ]);
  // Sol: Previous and Next (390) move together, so the gap between them holds.
  expect(
    problemsOf({
      state: "tab-sites",
      width: "390",
      property: "gap control:9 to control:10",
    })
  ).toEqual(
    unchanged("home/range tab-sites 390 light", "gap control:9 to control:10")
  );
  expect(problemsOf({ property: "box width" })).toEqual(
    unchanged("home/range tab-ai 1440 light", "box width")
  );
  // The Dashboards tab sits above the stage, and so does a 390 chip.
  expect(problemsOf({ property: "key control:0 y" })).toEqual(
    unchanged("home/range tab-ai 1440 light", "key control:0 y")
  );
  expect(
    problemsOf({
      state: "tab-sites",
      width: "390",
      property: "key control:8 y",
    })
  ).toEqual(unchanged("home/range tab-sites 390 light", "key control:8 y"));
  expect(problemsOf({ property: "gap control:0 to control:1" })).toEqual(
    unchanged("home/range tab-ai 1440 light", "gap control:0 to control:1")
  );
  // Two peek texts move together; a peek text keeps its height.
  expect(problemsOf({ property: "gap text:0 to text:1" })).toEqual(
    unchanged("home/range tab-ai 1440 light", "gap text:0 to text:1")
  );
  expect(problemsOf({ property: "key text:0 height" })).toEqual(
    unchanged("home/range tab-ai 1440 light", "key text:0 height")
  );
  expect(
    problemsOf({ section: "home/plate-ai", property: "key heading:0 y" })
  ).toEqual(unchanged("home/plate-ai tab-ai 1440 light", "key heading:0 y"));
  // A plate's rows exist only where that plate is picked.
  expect(problemsOf({ section: "home/plate-3d" })).toEqual([
    `${id}: home/plate-3d tab-ai 1440 light: not drawn in this state`,
  ]);
  const edited = before.replace("| D35 |", "| D35b |");
  expect(registerProblems(before, edited, boards)).toEqual([
    `${DEVIATIONS}: drops or edits a line`,
  ]);
});
