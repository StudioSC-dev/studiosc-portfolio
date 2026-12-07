import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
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
import { HOLLY, HOLLY_404, HOLLY_PRINTS, THREE_OF_US } from "../content/holly";
import { checkSite } from "../scripts/boards/check";
import { describe as describeFailure } from "../scripts/boards/compare";
import type { Sections } from "../scripts/boards/model";
import { rowStates } from "../scripts/boards/plan";
import { git, prRange, ROOT, type PrRange } from "./support/git";
import { HOME_ROUTE } from "./support/home";
import { stubVercelInsights } from "./support/page";

/**
 * PRV-9: Holly, the photo of the three of us and the "Holly ate this page"
 * 404. Boards: range-light-desktop and range-phone (home), pages-404-desktop
 * and pages-404-phone (the 404).
 */

const SIZES = {
  1440: { width: 1440, height: 900 },
  390: { width: 390, height: 844 },
} as const;
type Width = keyof typeof SIZES;
const WIDTHS = [1440, 390] as const;

const SPEC_FILE = "e2e/holly.spec.ts";
const NO_PR = "a CI build without PR_HEAD_SHA (a push) has no PR to judge";

const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const norm = (s: string) => s.replace(/\s+/g, " ").trim();
const COUNT = HOLLY_PRINTS.length;

function chromiumOnly(testInfo: TestInfo) {
  test.skip(
    testInfo.project.name !== "chromium",
    "Holly is checked once, in Chromium, at the two board widths"
  );
}

async function open(page: Page, route: string, width: Width) {
  await page.setViewportSize(SIZES[width]);
  await stubVercelInsights(page);
  return page.goto(route);
}

const holly = (page: Page) => page.locator('[data-board-section="home/holly"]');
const three = (page: Page) => page.locator('[data-board-section="home/three"]');
const pile = (page: Page) =>
  holly(page).getByRole("group", { name: HOLLY.groupLabel });
const prints = (page: Page) => pile(page).locator("img");
const counter = (page: Page) =>
  holly(page).locator('p[aria-live="polite"]').first();
const treats = (page: Page) =>
  holly(page).locator('p[aria-live="polite"]', { hasText: "Treats today" });
const button = (page: Page, name: string) =>
  holly(page).getByRole("button", { name, exact: true });
const NEXT = "Next photo of Holly";
const PREV = "Previous photo of Holly";

/** The file stem of each print, in pile order: collar, chair, ... */
const STEMS = HOLLY_PRINTS.map((p) => p.src.replace("/img/", ""));

/** The image that is on top: the one exposed to assistive technology. */
const top = (page: Page) => pile(page).locator("img:not([aria-hidden])");

/** The pile's position (1 to 6) as the counter reads it. */
async function position(page: Page): Promise<number> {
  const match = /^(\d) \/ 6$/.exec(norm(await counter(page).innerText()));
  expect(match, "the counter reads n / 6").not.toBeNull();
  return Number(match![1]);
}

/** A transform's rotation in degrees, once its transition has settled. */
const turn = (el: Locator) =>
  el.evaluate((node) => {
    const matrix = new DOMMatrix(getComputedStyle(node).transform);
    return (
      Math.round(((Math.atan2(matrix.b, matrix.a) * 180) / Math.PI) * 100) / 100
    );
  });

const SECTIONS = "docs/boards/sections.json";
const MERGED = "docs/boards/merged.json";
const PRV9_ROWS = ["home/holly", "home/three", "404/main"];

test("PRV-9 fidelity rows", async ({ browser }, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(1_800_000);
  const sections = JSON.parse(read(SECTIONS)) as Sections;
  const mine = sections.rows.filter((r) => r.ticket === "PRV-9");
  expect(mine.map((r) => r.id)).toEqual(PRV9_ROWS);
  for (const row of mine) expect(row.built, row.id).toBe(true);
  expect(JSON.parse(read(MERGED))).toContain("PRV-9");
  // Every state each row's boards draw, at both widths, in both themes.
  const wanted: string[] = [];
  for (const row of mine)
    for (const width of ["1440", "390"] as const) {
      if (!row.sources[width]) continue;
      const states = rowStates(sections, row, width);
      expect(states.length, `${row.id} at ${width}`).toBeGreaterThan(0);
      for (const theme of ["light", "dark"])
        for (const state of states)
          wanted.push(`${row.id} ${state} ${width} ${theme}`);
    }
  const states = [...new Set(wanted.map((w) => w.split(" ")[1]))];
  const result = await checkSite({
    dir: path.join(ROOT, "docs/boards"),
    baseURL: String(testInfo.project.use.baseURL),
    browser,
    only: { rows: PRV9_ROWS, states },
  });
  for (const comparison of wanted) expect(result.checked).toContain(comparison);
  expect(result.failures.map(describeFailure)).toEqual([]);
});

// ===========================================================================

/** What the section reads in one width, with her age left as a pattern. */
function expectedCopy(width: Width): RegExp {
  const age = "\\d\\.\\d\\d years old";
  const lines = [
    "And",
    ...(width === 1440 ? [`1 / ${COUNT}`] : []),
    HOLLY.name,
    HOLLY.role,
    ...(width === 390 ? [`1 / ${COUNT}`] : []),
    HOLLY.copy,
    `Breed ${HOLLY.breed}`,
    `Age ${age}`,
    HOLLY.rates,
    HOLLY.treatLabel,
    "Treats today: 0",
  ];
  const escape = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `^${lines.map((l) => (l === `Age ${age}` ? `Age ${age}` : escape(l))).join(" ")}$`
  );
}

test("section and copy", async ({ page }, testInfo) => {
  chromiumOnly(testInfo);
  const requests: string[] = [];
  page.on("request", (r) => {
    if (new URL(r.url()).pathname.startsWith("/_next/image"))
      requests.push(r.url());
  });
  for (const width of WIDTHS) {
    await open(page, HOME_ROUTE, width);
    const at = `${HOME_ROUTE} at ${width}`;
    // The section follows "The two of us", and the photo follows it.
    const order = await holly(page).evaluate((el) => ({
      before: el.previousElementSibling?.id,
      after: el.nextElementSibling?.getAttribute("data-board-section"),
    }));
    expect(order, at).toEqual({ before: "people", after: "home/three" });
    // Board v14's order and copy, as read at this width.
    await expect(holly(page).getByRole("heading", { level: 2 }), at).toHaveText(
      HOLLY.name
    );
    expect(norm(await holly(page).innerText()), at).toMatch(
      expectedCopy(width)
    );
    // The bridge and the drawing are decoration.
    const bridge = holly(page).locator("p", { hasText: /^And$/ });
    await expect(bridge, at).toHaveAttribute("aria-hidden", "true");
    const drawing = holly(page)
      .locator("svg")
      .filter({ has: page.locator("g[data-motion]") });
    await expect(drawing, at).toHaveCount(1);
    await expect(drawing, at).toHaveAttribute("aria-hidden", "true");
    await expect(button(page, HOLLY.treatLabel), at).toBeVisible();
    await expect(pile(page), at).toHaveAttribute("tabindex", "0");

    // The photo of the three of us: directly after, with its caption and alt.
    const figure = three(page).locator("figure");
    await expect(figure.locator("figcaption"), at).toHaveText(
      THREE_OF_US.caption
    );
    const photo = figure.locator("img");
    await expect(photo, at).toHaveAttribute("alt", THREE_OF_US.alt);
    await photo.scrollIntoViewIfNeeded();
    await expect
      .poll(() => photo.evaluate((el: HTMLImageElement) => el.complete), at)
      .toBe(true);
    const decoded = await photo.evaluate((el: HTMLImageElement) =>
      el
        .decode()
        .then(() => el.naturalWidth > 0)
        .catch(() => false)
    );
    expect(decoded, `${at}: the group photo decodes`).toBe(true);
    const served = await photo.evaluate(
      (el: HTMLImageElement) => new URL(el.currentSrc).pathname
    );
    expect(served, at).toMatch(/^\/img\/us-three-(400|800|1200)\.webp$/);
  }
  expect(requests, "no request to the image optimiser").toEqual([]);

  // The photo's `sizes` is the width it is drawn at, at every window width
  // (the slot the browser picks a candidate for, not a larger one).
  for (const size of [390, 767, 768, 800, 1024, 1279, 1280, 1440]) {
    await page.setViewportSize({ width: size, height: 900 });
    const photo = three(page).locator("figure img");
    const { drawn, slot } = await photo.evaluate((el: HTMLImageElement) => {
      const entry = el.sizes
        .split(/,(?![^(]*\))/)
        .map((e) => e.trim())
        .map((e) => /^(\(.+?\))?\s*(.+)$/.exec(e)!)
        .find(([, query]) => !query || matchMedia(query).matches)!;
      const probe = document.createElement("div");
      probe.style.cssText = `position:absolute;visibility:hidden;width:${entry[2]}`;
      document.body.append(probe);
      const slot = probe.offsetWidth;
      probe.remove();
      return { drawn: el.offsetWidth, slot };
    });
    expect(
      Math.abs(slot - drawn),
      `${size}px window: sizes ${slot}px`
    ).toBeLessThanOrEqual(1);
  }
});

// ===========================================================================

const BORN = "Born 31 July 2023";

test("age from the calendar date", async ({ browser, baseURL }, testInfo) => {
  chromiumOnly(testInfo);
  // The server's HTML holds an empty slot with the title and no age.
  const html = await (await fetch(`${baseURL}${HOME_ROUTE}`)).text();
  expect(html).toMatch(
    /<dd title="Born 31 July 2023"[^>]*><span data-age=""[^>]*><\/span><\/dd>/
  );
  expect(html).not.toMatch(/\d\.\d\d years old/);

  // The slot is fixed-width: the same box empty (no scripts) and filled.
  const widthOf = async (javaScriptEnabled: boolean) => {
    const context = await browser.newContext({
      javaScriptEnabled,
      baseURL,
      viewport: SIZES[1440],
    });
    const page = await context.newPage();
    await stubVercelInsights(page);
    await page.goto(HOME_ROUTE);
    const slot = holly(page).locator("[data-age]");
    if (javaScriptEnabled)
      await expect(slot).toHaveText(/^\d\.\d\d years old$/);
    else await expect(slot).toHaveText("");
    const box = await slot.boundingBox();
    await context.close();
    return box!.width;
  };
  const empty = await widthOf(false);
  expect(empty).toBeGreaterThan(80);
  expect(await widthOf(true)).toBe(empty);

  // At 23:59 on 1 August 2026 where the visitor is, she is 3.00 years old
  // (1097 days); a day later with no reload, even after a render, she still is, and a reload says
  // 3.01. Both ends of the date line.
  const nights = [
    ["Pacific/Kiritimati", "2026-08-01T23:59:00+14:00"],
    ["Pacific/Pago_Pago", "2026-08-01T23:59:00-11:00"],
  ] as const;
  for (const [timezoneId, local] of nights) {
    const context = await browser.newContext({
      baseURL,
      timezoneId,
      viewport: SIZES[1440],
    });
    const page = await context.newPage();
    await stubVercelInsights(page);
    await page.clock.install({ time: new Date(local) });
    await page.goto(HOME_ROUTE);
    const slot = holly(page).locator("dd[title]");
    await expect(slot, timezoneId).toHaveAttribute("title", BORN);
    await expect(slot, timezoneId).toHaveText("3.00 years old");
    await page.clock.fastForward("24:00:00");
    // No timer: nothing moves while the page stays open.
    await page.waitForTimeout(500);
    await expect(slot, `${timezoneId} a day later`).toHaveText(
      "3.00 years old"
    );
    // A render after the date has changed (a turn of the pile, a treat) keeps
    // the age it had at mount.
    await button(page, NEXT).click();
    await button(page, HOLLY.treatLabel).click();
    await expect(counter(page), timezoneId).toHaveText("3 / 6");
    await expect(slot, `${timezoneId} after a render`).toHaveText(
      "3.00 years old"
    );
    await page.reload();
    await expect(slot, `${timezoneId} after a reload`).toHaveText(
      "3.01 years old"
    );
    await context.close();
  }
});

// ===========================================================================

test("pile moves", async ({ page }, testInfo) => {
  chromiumOnly(testInfo);
  for (const width of WIDTHS) {
    await open(page, HOME_ROUTE, width);
    const at = `at ${width}`;
    await pile(page).scrollIntoViewIfNeeded();

    // Only the top print is exposed; the two behind lie at 4 and -3 degrees.
    const check = async (n: number, label: string) => {
      const where = `${label} ${at}`;
      expect(await position(page), where).toBe(n);
      await expect(counter(page), where).toHaveText(`${n} / ${COUNT}`);
      const index = n - 1;
      await expect(top(page), where).toHaveCount(1);
      await expect(top(page), where).toHaveAttribute(
        "alt",
        HOLLY_PRINTS[index].alt
      );
      await expect(
        page.getByRole("img", { name: HOLLY_PRINTS[index].alt })
      ).toHaveCount(1);
      await expect(
        pile(page).locator('img[aria-hidden="true"]'),
        where
      ).toHaveCount(COUNT - 1);
      // The top print is the one for this position, and the order is
      // collar, chair, garden, nose, side-eye, upside-down.
      const all = prints(page);
      for (let i = 0; i < COUNT; i++) {
        const at = (index + i) % COUNT;
        const img = all.nth(at);
        await expect
          .poll(() => turn(img), `${where}: print ${at}`)
          .toBe([0, 4, -3, -3, -3, -3][i]);
      }
      const current = await top(page).evaluate(
        (el: HTMLImageElement) => el.currentSrc || el.src
      );
      expect(new URL(current).pathname, where).toMatch(
        new RegExp(`^/img/${STEMS[index]}-(400|800)\\.webp$`)
      );
    };
    await check(1, "start");

    // Tab from the preceding focusable element reaches the pile.
    const before = page.getByRole("link", {
      name: "Or hire us both for your project or idea",
    });
    await before.focus();
    await page.keyboard.press("Tab");
    await expect(pile(page), at).toBeFocused();
    // The counter is a polite live region.
    await expect(counter(page), at).toHaveAttribute("aria-live", "polite");

    // Right and left, wrapping from 6 to 1 and from 1 to 6.
    for (let n = 2; n <= COUNT; n++) {
      await page.keyboard.press("ArrowRight");
      await check(n, "right");
    }
    await page.keyboard.press("ArrowRight");
    await check(1, "right wraps");
    await page.keyboard.press("ArrowLeft");
    await check(COUNT, "left wraps");
    for (let n = COUNT - 1; n >= 1; n--) {
      await page.keyboard.press("ArrowLeft");
      await check(n, "left");
    }

    // Next and back, with the same wrap.
    await button(page, NEXT).click();
    await check(2, "next");
    await button(page, PREV).click();
    await check(1, "back");
    await button(page, PREV).click();
    await check(COUNT, "back wraps");
    await button(page, NEXT).click();
    await check(1, "next wraps");

    // The arrow keys move the pile only while focus is within it.
    await button(page, NEXT).focus();
    await page.keyboard.press("ArrowRight");
    await check(1, "right with focus on a button");
    await page.keyboard.press("ArrowLeft");
    await check(1, "left with focus on a button");
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await page.keyboard.press("ArrowRight");
    await check(1, "arrows with focus on the page");
  }
});

// ===========================================================================

test("treats count and move the pile", async ({ page }, testInfo) => {
  chromiumOnly(testInfo);
  for (const width of WIDTHS) {
    await open(page, HOME_ROUTE, width);
    const at = `at ${width}`;
    await expect(treats(page), at).toHaveAttribute("aria-live", "polite");
    await expect(treats(page), at).toHaveText("Treats today: 0");
    expect(await position(page), at).toBe(1);
    // Each treat adds one and moves the pile forward one print.
    for (let n = 1; n <= COUNT + 1; n++) {
      await button(page, HOLLY.treatLabel).click();
      await expect(treats(page), `${at} treat ${n}`).toHaveText(
        `Treats today: ${n}`
      );
      expect(await position(page), `${at} treat ${n}`).toBe((n % COUNT) + 1);
    }
    // Back, next and the arrows leave the count where it is.
    const count = COUNT + 1;
    await button(page, NEXT).click();
    await button(page, PREV).click();
    await button(page, PREV).click();
    await pile(page).focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await expect(treats(page), at).toHaveText(`Treats today: ${count}`);
    // A reload resets the count and the pile.
    await page.reload();
    await expect(treats(page), at).toHaveText("Treats today: 0");
    expect(await position(page), at).toBe(1);
  }
});

// ===========================================================================

interface Played {
  /** Which element: a print by its stem, her rear, her ears. */
  on: string;
  name: string;
  duration: number;
}

/** Presses a control inside the page and lists the animations it starts. */
async function press(
  page: Page,
  key: "next" | "prev" | "treat" | "right" | "left"
) {
  return page.evaluate(async (how): Promise<Played[]> => {
    const root = document.querySelector('[data-board-section="home/holly"]')!;
    const group = root.querySelector('[role="group"]') as HTMLElement;
    const label = {
      next: "Next photo of Holly",
      prev: "Previous photo of Holly",
      treat: "Give Holly a treat",
    } as const;
    if (how === "right" || how === "left") {
      group.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: how === "right" ? "ArrowRight" : "ArrowLeft",
          bubbles: true,
          cancelable: true,
        })
      );
    } else {
      const control = [...root.querySelectorAll("button")].find(
        (b) => (b.getAttribute("aria-label") ?? b.textContent) === label[how]
      ) as HTMLButtonElement;
      control.click();
    }
    // React applies the press in a microtask; one frame later it has rendered.
    await new Promise<void>((done) => requestAnimationFrame(() => done()));
    return root
      .getAnimations({ subtree: true })
      .map((animation) => {
        const target = (animation.effect as KeyframeEffect).target as Element;
        const timing = animation.effect!.getComputedTiming();
        const on =
          target.tagName === "IMG"
            ? (target.getAttribute("src") ?? "").replace(
                /^\/img\/(.+)-\d+\.webp$/,
                "$1"
              )
            : target.parentElement?.tagName.toLowerCase() === "svg"
              ? "rear"
              : "ears";
        return {
          on,
          name:
            "animationName" in animation
              ? String((animation as CSSAnimation).animationName)
              : `transition ${(animation as CSSTransition).transitionProperty}`,
          duration: Number(timing.duration),
        };
      })
      .filter((p) => !p.name.startsWith("transition"))
      .sort((a, b) => a.on.localeCompare(b.on));
  }, key);
}

/** Every animation or transition running anywhere in Holly's section. */
const running = (page: Page) =>
  page.evaluate(
    () =>
      document
        .querySelector('[data-board-section="home/holly"]')!
        .getAnimations({ subtree: true }).length
  );

/** The names and durations the page computes for each moving part. */
const computed = (page: Page) =>
  holly(page).evaluate((root) => {
    const out: Record<string, string> = {};
    const read = (label: string, el: Element) => {
      const cs = getComputedStyle(el);
      out[label] = `${cs.animationName} ${cs.animationDuration}`;
    };
    root
      .querySelectorAll('[role="group"] img')
      .forEach((img, i) => read(`print ${i}`, img));
    const svg = root.querySelector("svg[aria-hidden] g[data-motion]")!;
    read("rear", svg);
    read("ears", svg.querySelector("g g[data-motion]")!);
    return out;
  });

async function settled(page: Page) {
  await expect.poll(() => running(page)).toBe(0);
}

test("motion on action only", async ({ page, browser, baseURL }, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(300_000);
  await open(page, HOME_ROUTE, 1440);
  await pile(page).scrollIntoViewIfNeeded();
  // Before any interaction the pile and the drawing run nothing.
  expect(await running(page)).toBe(0);
  for (const [part, value] of Object.entries(await computed(page)))
    expect(value, part).toMatch(/^none /);

  // Next: the outgoing print (the first, collar) tucks for 300 ms; the
  // drawing stays still.
  let played = await press(page, "next");
  expect(played).toEqual([
    { on: "holly-collar", name: "tuck-a", duration: 300 },
  ]);
  await settled(page);
  // Back: the incoming print (collar again) untucks for 300 ms.
  played = await press(page, "prev");
  expect(played).toEqual([
    { on: "holly-collar", name: "untuck-b", duration: 300 },
  ]);
  await settled(page);
  // Both arrow keys: the same, and the drawing is still.
  played = await press(page, "right");
  expect(played.map((p) => p.name)).toEqual(["tuck-a"]);
  await settled(page);
  played = await press(page, "left");
  expect(played.map((p) => p.name)).toEqual(["untuck-b"]);
  expect(played.map((p) => p.on)).not.toContain("rear");
  await settled(page);
  for (const [part, value] of Object.entries(await computed(page))) {
    if (part === "rear" || part === "ears")
      expect(value, part).toMatch(/^none /);
  }

  // Two treats in a row: the outgoing print tucks, the rear wiggles for
  // 360 ms and the ears twitch for 300 ms, the names alternating.
  const byOn = (list: Played[]) =>
    Object.fromEntries(list.map((p) => [p.on, p]));
  const first = byOn(await press(page, "treat"));
  expect(first.rear).toEqual({ on: "rear", name: "wiggle-a", duration: 360 });
  expect(first.ears).toEqual({ on: "ears", name: "ears-a", duration: 300 });
  expect(first["holly-collar"]).toEqual({
    on: "holly-collar",
    name: "tuck-a",
    duration: 300,
  });
  expect(Object.keys(first).sort()).toEqual(["ears", "holly-collar", "rear"]);
  await settled(page);
  const second = byOn(await press(page, "treat"));
  expect(second.rear).toEqual({ on: "rear", name: "wiggle-b", duration: 360 });
  expect(second.ears).toEqual({ on: "ears", name: "ears-b", duration: 300 });
  expect(second["holly-chair"]).toEqual({
    on: "holly-chair",
    name: "tuck-b",
    duration: 300,
  });
  expect(Object.keys(second).sort()).toEqual(["ears", "holly-chair", "rear"]);
  // When they finish, the top print is flat and the counter is final.
  await settled(page);
  expect(await position(page)).toBe(3);
  expect(await turn(top(page))).toBe(0);
  await expect(top(page)).toHaveAttribute("alt", HOLLY_PRINTS[2].alt);

  // Reduced motion: every change is immediate, with nothing running.
  const context = await browser.newContext({
    baseURL,
    reducedMotion: "reduce",
    viewport: SIZES[1440],
  });
  const still = await context.newPage();
  await stubVercelInsights(still);
  await still.goto(HOME_ROUTE);
  await pile(still).scrollIntoViewIfNeeded();
  let expected = 1;
  for (const key of ["next", "prev", "right", "left", "treat"] as const) {
    expect(await press(still, key), key).toEqual([]);
    expect(await running(still), `${key} runs no animation or transition`).toBe(
      0
    );
    expected =
      key === "prev" || key === "left"
        ? ((expected + COUNT - 2) % COUNT) + 1
        : (expected % COUNT) + 1;
    // The print changed at once, and lies flat.
    expect(await position(still), key).toBe(expected);
    await expect(top(still), key).toHaveAttribute(
      "alt",
      HOLLY_PRINTS[expected - 1].alt
    );
    expect(await turn(top(still)), key).toBe(0);
    for (const [part, value] of Object.entries(await computed(still)))
      expect(value, `${key}: ${part}`).toMatch(/^none /);
    const transitions = await pile(still)
      .locator("img")
      .evaluateAll((imgs) =>
        imgs.map((img) => getComputedStyle(img).transitionDuration)
      );
    expect(new Set(transitions), key).toEqual(new Set(["0s"]));
  }
  await context.close();
});

// ===========================================================================

/** The top print has loaded and decodes. */
async function topDecodes(page: Page, where: string) {
  const img = top(page);
  await expect
    .poll(() => img.evaluate((el: HTMLImageElement) => el.complete), where)
    .toBe(true);
  const ok = await img.evaluate((el: HTMLImageElement) =>
    el
      .decode()
      .then(() => el.naturalWidth > 0)
      .catch(() => false)
  );
  expect(ok, `${where}: the top print decodes`).toBe(true);
}

/** How far below the window Chromium fetches lazy pictures when it cannot
 * tell the connection (a headless run): 3000 px. On 4G it is 1250 px. */
const LAZY_NEAR = 3000;

test("lazy prints", async ({ browser, baseURL }, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(300_000);
  for (const width of WIDTHS) {
    // A short window, so the pile starts as far from it as it can (the phone
    // pile lies 3292 px down, 3000 px being the browser's reach).
    const viewport = { width: SIZES[width].width, height: 240 };
    const context = await browser.newContext({ baseURL, viewport });
    const page = await context.newPage();
    await stubVercelInsights(page);
    const asked: string[] = [];
    page.on("request", (r) => {
      const p = new URL(r.url()).pathname;
      if (p.startsWith("/img/holly-")) asked.push(p);
    });
    const at = `at ${width}`;
    const requested = (n: number) =>
      asked.some((p) => p.startsWith(`/img/${STEMS[n]}-`));
    await page.goto(HOME_ROUTE);
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(500);
    const gap = await pile(page).evaluate(
      (el) => el.getBoundingClientRect().top
    );
    for (const img of await prints(page).all())
      await expect(img, at).toHaveAttribute("loading", "lazy");
    if (gap > viewport.height + LAZY_NEAR) {
      // Holly is beyond the browser's lazy-load distance: nothing of hers
      // is requested.
      expect(asked, `${at}: before scrolling`).toEqual([]);
    } else {
      // The Home page is too short at this width for Holly to lie beyond
      // that distance (a known gap): only the pile's own rule is checked.
      expect(width, `${at}: pile ${gap}px down`).toBe(1440);
    }

    // Scrolled into view, the top print loads.
    await pile(page).scrollIntoViewIfNeeded();
    await topDecodes(page, `${at}: first print`);
    expect(requested(0), `${at}: the first print was requested`).toBe(true);

    // The three that show are fetched; the three under them are not, and
    // have no source at all, until each comes to show.
    for (const n of [3, 4, 5]) {
      expect(requested(n), `${at}: print ${n + 1} before it shows`).toBe(false);
      await expect(
        prints(page).nth(n),
        `${at}: print ${n + 1} has no source`
      ).not.toHaveAttribute("src", /.+/);
    }
    for (let n = 1; n <= 3; n++) {
      await button(page, NEXT).click();
      await topDecodes(page, `${at}: print ${n + 1} on top`);
      await expect
        .poll(() => requested(n + 2), `${at}: print ${n + 3} comes to show`)
        .toBe(true);
    }
    for (let n = 4; n <= COUNT; n++) {
      await button(page, NEXT).click();
      await topDecodes(page, `${at}: print ${n} on top`);
    }
    for (let n = 0; n < COUNT; n++)
      expect(requested(n), `${at}: print ${n + 1} was requested`).toBe(true);
    // Only committed variants were asked for, and no optimiser URL.
    for (const p of new Set(asked))
      expect(p, at).toMatch(/^\/img\/holly-[a-z-]+-(400|800)\.webp$/);
    await context.close();
  }
});

// ===========================================================================

test("holly 404", async ({ page }, testInfo) => {
  chromiumOnly(testInfo);
  for (const width of WIDTHS) {
    await page.setViewportSize(SIZES[width]);
    await stubVercelInsights(page);
    const at = `at ${width}`;
    const response = await page.goto("/no-such-page");
    expect(response?.status(), at).toBe(404);
    const main = page.getByRole("main");
    await expect(
      main.getByRole("heading", { level: 1, name: HOLLY_404.title }),
      at
    ).toBeVisible();
    await expect(main.getByText(HOLLY_404.eyebrow), at).toBeVisible();
    await expect(main.getByText(HOLLY_404.lead), at).toBeVisible();
    const home = main.getByRole("link", { name: HOLLY_404.home, exact: true });
    await expect(home, at).toHaveAttribute("href", "/");
    await expect(
      main.getByRole("link", { name: HOLLY_404.work, exact: true }),
      at
    ).toHaveAttribute("href", "/work");
    await expect(
      main.getByRole("link", { name: HOLLY_404.writing, exact: true }),
      at
    ).toHaveAttribute("href", "/blog");
    // The drawing and the dots are decoration.
    for (const svg of await main.locator("svg").all())
      await expect(svg, at).toHaveAttribute("aria-hidden", "true");
    // The link home navigates to /.
    await home.click();
    await expect(page, at).toHaveURL(/\/$/);
  }
});

// ===========================================================================
// The scope: nothing outside PRV-9's paths changes, and nothing else on the
// site moves.

const TICKET = "docs/tickets/PRV-9.md";
const NAVIGATION = "e2e/navigation.spec.ts";
const RANGE_HOME = "components/home/RangeHome.tsx";
const PRINT_VARIANT = /^public\/img\/holly-[a-z-]+-(400|800)\.webp$/;

const PHOTO_MANIFEST = "scripts/photos/manifest.json";
const PEOPLE_SPEC = "e2e/people.spec.ts";

/**
 * The paths this change may touch, fixed here: the base ticket's Files list
 * and the explicit path additions of Amendments 1 to 3. Nothing a later
 * paragraph says can widen it. `scopeMissing` holds the ticket to this list,
 * so a changed Files list or a changed amendment fails the scope test.
 */
const FILES_SCOPE = [
  "components/holly/",
  "content/holly.ts",
  "components/home/RangeHome.tsx",
  "app/not-found.tsx",
  "e2e/navigation.spec.ts",
  "e2e/holly.spec.ts",
  "docs/boards/sections.json",
  "docs/boards/merged.json",
];
const AMENDED_SCOPE: [heading: string, path: string][] = [
  ["**Amendment 2026-11-30 ", "scripts/photos/manifest.json"],
  ["**Amendment 2 ", "e2e/people.spec.ts"],
  ["**Amendment 3 ", TICKET],
];
const SCOPE = [...FILES_SCOPE, ...AMENDED_SCOPE.map(([, path]) => path)];

/** What the ticket no longer says that SCOPE relies on. */
function scopeMissing(ticket: string): string[] {
  const start = ticket.indexOf("**Files:**");
  const end = ticket.indexOf("\n  - ", start + 1);
  const files = start < 0 ? "" : ticket.slice(start, end);
  const missing = FILES_SCOPE.filter((f) => !files.includes(`\`${f}\``));
  for (const [heading, path] of AMENDED_SCOPE) {
    const line = ticket.split("\n").filter((l) => l.startsWith(heading));
    if (line.length !== 1 || !line[0].includes(`\`${path}\``))
      missing.push(`${heading.trim()} ${path}`);
  }
  return missing;
}

const outsideScope = (files: string[], scope: string[]) =>
  files.filter(
    (f) =>
      !PRINT_VARIANT.test(f) &&
      !scope.some((s) => (s.endsWith("/") ? f.startsWith(s) : f === s))
  );

const URLS: string[] = (
  JSON.parse(read("e2e/fixtures/urls.json")) as { urls: string[] }
).urls;

const showJson = <T>(sha: string, file: string): T =>
  JSON.parse(git(["show", `${sha}:${file}`])) as T;

/** The PR this suite was written for. */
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

/** Exports `sha`, builds it with the normal build command and serves it. */
async function serveCommit(
  sha: string
): Promise<{ url: string; stop: () => void }> {
  const dir = mkdtempSync(path.join(tmpdir(), "prv9-base-"));
  const archive = spawnSync(
    "sh",
    ["-c", 'git archive "$SHA" | tar -x -C "$DIR"'],
    { cwd: ROOT, env: { ...process.env, SHA: sha, DIR: dir } }
  );
  if (archive.status !== 0) throw new Error(`cannot export ${sha}`);
  const linked = spawnSync(
    "cp",
    ["-al", path.join(ROOT, "node_modules"), path.join(dir, "node_modules")],
    { encoding: "utf8" }
  );
  if (linked.status !== 0) throw new Error("cannot link node_modules");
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
  if (built.status !== 0)
    throw new Error(`base build failed:\n${built.stderr.slice(-3000)}`);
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

interface View {
  status: number;
  text: string;
  links: string[];
  images: string[];
  chrome: string[];
}

/**
 * What a visitor gets on `route`: the status, the visible text, every link
 * and image, and the shared header and footer links. `drop` removes the
 * scoped additions first.
 */
async function view(
  browser: Browser,
  origin: string,
  route: string,
  width: Width,
  drop?: string
): Promise<View> {
  const context = await browser.newContext({
    viewport: SIZES[width],
    baseURL: origin,
  });
  const page = await context.newPage();
  await stubVercelInsights(page);
  const response = await page.goto(route);
  await page.waitForLoadState("networkidle");
  const snap = () =>
    page.evaluate((hide) => {
      const hidden = hide
        ? [...document.querySelectorAll<HTMLElement>(hide)]
        : [];
      for (const el of hidden) el.style.display = "none";
      const svgs = [...document.querySelectorAll<SVGElement>("svg")];
      for (const el of svgs) el.style.display = "none";
      const text = document.body.innerText;
      for (const el of svgs) el.style.display = "";
      const within = (el: Element) => !hidden.some((h) => h.contains(el));
      const links = [...document.querySelectorAll<HTMLAnchorElement>("a[href]")]
        .filter(within)
        .map((a) => a.href);
      const images = [...document.querySelectorAll<HTMLImageElement>("img")]
        .filter(within)
        .map((i) => `${i.getAttribute("src")} | ${i.getAttribute("srcset")}`);
      const chrome = [
        ...document.querySelectorAll<HTMLAnchorElement>(
          "header a[href], footer a[href]"
        ),
      ].map((a) => a.href);
      for (const el of hidden) el.style.display = "";
      return { text: text.replace(/\s+/g, " ").trim(), links, images, chrome };
    }, drop);
  let last = await snap();
  for (let same = 0, i = 0; same < 2 && i < 40; i++) {
    await page.waitForTimeout(250);
    const next = await snap();
    same = next.text === last.text ? same + 1 : 0;
    last = next;
  }
  await context.close();
  const local = (u: string) => {
    const url = new URL(u);
    return url.origin === new URL(origin).origin
      ? `${url.pathname}${url.search}${url.hash}`
      : u;
  };
  return {
    status: response?.status() ?? 0,
    text: last.text,
    links: last.links.map(local),
    images: last.images,
    chrome: last.chrome.map(local),
  };
}

test("changes stay within PRV-9 scope", async ({ browser }, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(1_800_000);
  const own = ownPr();
  test.skip(
    "skip" in own,
    `${"skip" in own ? own.skip : ""}: PRV-9's scope is checked on its own PR.`
  );
  const { base, head } = (own as { range: PrRange }).range;
  const files = git(["diff", "--name-only", "--no-renames", base, head])
    .split("\n")
    .filter(Boolean);
  // The ticket's own Files scope, and its amendments, say what may change.
  // The ticket file is checked like any other path: it is in scope only
  // because the ticket lists it. Its text only grows (its id line may go).
  const ticketBefore = git(["show", `${base}:${TICKET}`]);
  const ticketAfter = git(["show", `${head}:${TICKET}`]);
  expect(
    scopeMissing(ticketAfter),
    "the ticket still grants its scope"
  ).toEqual([]);
  const scope = SCOPE;
  expect(outsideScope(files, scope)).toEqual([]);
  if (files.includes(TICKET)) {
    expect(ticketBefore.startsWith("PRV-9\n")).toBe(true);
    const body = ticketBefore.slice("PRV-9\n".length);
    expect(
      ticketAfter.startsWith(body) || ticketAfter.startsWith(ticketBefore)
    ).toBe(true);
  }
  // The photo manifest only gains Holly's entries; every other entry is as
  // it was.
  if (files.includes(PHOTO_MANIFEST)) {
    type Images = Record<string, unknown>;
    const before = showJson<{ images: Images }>(base, PHOTO_MANIFEST);
    const after = showJson<{ images: Images }>(head, PHOTO_MANIFEST);
    for (const [key, entry] of Object.entries(before.images))
      expect(after.images[key], key).toEqual(entry);
    const added = Object.keys(after.images).filter(
      (k) => !(k in before.images)
    );
    // A print the base already lists (another ticket's entry) stays as it
    // was, above; every other print is added, and nothing else is.
    expect(added.sort()).toEqual(
      HOLLY_PRINTS.map((p) => p.src)
        .filter((src) => !(src in before.images))
        .sort()
    );
  }
  // people.spec.ts: only the sized-variants scenario and its helper change.
  if (files.includes(PEOPLE_SPEC)) {
    const parts = (sha: string) => {
      const text = git(["show", `${sha}:${PEOPLE_SPEC}`]);
      const helpers = text.indexOf("const SMALLEST = 400;");
      const decoded = text.indexOf("async function decoded");
      const scenario = text.indexOf('test("sized variants, no optimiser"');
      const after = text.indexOf("\ntest(", scenario + 1);
      expect(
        [helpers, decoded, scenario, after].every((i) => i > 0),
        sha
      ).toBe(true);
      return {
        before: text.slice(0, helpers),
        decoded: text.slice(decoded, scenario),
        after: text.slice(after),
      };
    };
    expect(parts(head)).toEqual(parts(base));
  }
  // Control: another ticket's path, a Holly variant of another width and a
  // file beside the scoped ones are all caught; the ticket file is allowed
  // only when the ticket lists it.
  expect(
    outsideScope(
      [
        "components/range/Range.tsx",
        "components/holly/Holly.tsx",
        "public/img/holly-collar-1200.webp",
        "public/img/holly-collar-800.webp",
        "scripts/photos/manifest.json",
        "scripts/image-variants.ts",
        "app/layout.tsx",
        "docs/tickets/PRV-10.md",
        "content/people.ts",
        "public/img/seth-400.webp",
      ],
      scope
    )
  ).toEqual([
    "components/range/Range.tsx",
    "public/img/holly-collar-1200.webp",
    "scripts/image-variants.ts",
    "app/layout.tsx",
    "docs/tickets/PRV-10.md",
    "content/people.ts",
    "public/img/seth-400.webp",
  ]);
  // The ticket must still say what SCOPE relies on: dropping Amendment 3, or
  // rewording an amendment so it no longer names its path, is caught.
  const without = (heading: string) =>
    ticketAfter
      .split("\n")
      .filter((l) => !l.startsWith(heading))
      .join("\n");
  expect(scopeMissing(without("**Amendment 3 "))).toEqual([
    `**Amendment 3 ${TICKET}`,
  ]);
  expect(
    scopeMissing(ticketAfter.replace("`e2e/people.spec.ts`", "people.spec"))
  ).toEqual(["**Amendment 2 e2e/people.spec.ts"]);
  expect(scopeMissing(ticketAfter.replace("`app/not-found.tsx`", ""))).toEqual([
    "app/not-found.tsx",
  ]);
  // An appended paragraph that mentions a path ("does not touch") grants
  // nothing: the scope is the fixed list.
  const planted = `${ticketAfter}\n**Amendment 4:** This change does not touch \`lib/flags.ts\`\n`;
  expect(scopeMissing(planted)).toEqual([]);
  expect(outsideScope(["lib/flags.ts"], SCOPE)).toEqual(["lib/flags.ts"]);
  expect(outsideScope([TICKET], SCOPE)).toEqual([]);

  // Holly's variants are new files, never a change to an existing photo.
  const status = git([
    "diff",
    "--name-status",
    "--no-renames",
    base,
    head,
    "--",
    "public",
  ])
    .split("\n")
    .filter(Boolean);
  for (const line of status) {
    const [code, file] = line.split("\t");
    expect(code, file).toBe("A");
    expect(file).toMatch(PRINT_VARIANT);
  }

  // navigation.spec.ts: only PRV-4's themed 404 heading changes.
  const navBefore = git(["show", `${base}:${NAVIGATION}`]);
  const navAfter = git(["show", `${head}:${NAVIGATION}`]);
  expect(navAfter).toBe(
    navBefore.replace(
      'name: "Page not found" }',
      'name: "Holly ate this page" }'
    )
  );
  expect(navAfter).toContain('test("themed generic 404"');
  for (const kept of [
    "expect(response?.status()).toBe(404)",
    "header(page)).toBeVisible()",
    "footer(page)).toBeVisible()",
    'toHaveAttribute("data-theme", theme)',
    'getByRole("link", { name: "StudioSC, home" }).click()',
    'toHaveURL("/")',
  ])
    expect(navAfter, kept).toContain(kept);

  // RangeHome.tsx: only the imports and the mount of Holly and the photo.
  const homeDiff = git(["diff", "-U0", base, head, "--", RANGE_HOME])
    .split("\n")
    .filter((l) => /^[+-]/.test(l) && !/^(\+\+\+|---)/.test(l));
  expect(homeDiff).toEqual([
    '+import { Holly } from "@/components/holly/Holly";',
    '+import { ThreeOfUs } from "@/components/holly/ThreeOfUs";',
    "+      <Holly />",
    "+      <ThreeOfUs />",
  ]);

  // sections.json changes only the built flags of PRV-9's rows, and
  // merged.json gains only PRV-9.
  const mine = ["home/holly", "home/three", "404/main"];
  const before = showJson<Sections>(base, SECTIONS);
  const after = showJson<Sections>(head, SECTIONS);
  const strip = (s: Sections) => ({
    ...s,
    rows: s.rows.map((r) => (mine.includes(r.id) ? { ...r, built: false } : r)),
  });
  expect(strip(after)).toEqual(strip(before));
  for (const id of mine) {
    expect(before.rows.find((r) => r.id === id)?.built, id).toBe(false);
    expect(after.rows.find((r) => r.id === id)?.built, id).toBe(true);
  }
  expect(
    after.rows
      .filter((r, i) => r.built !== before.rows[i].built)
      .map((r) => r.id)
  ).toEqual(mine);
  expect(showJson<string[]>(head, MERGED)).toEqual([
    ...showJson<string[]>(base, MERGED),
    "PRV-9",
  ]);
  // The ticket's own boards are untouched: nothing under docs/boards but
  // those two files changed (the check above), so every reference stands.
  expect(
    createHash("sha256")
      .update(git(["show", `${head}:docs/boards/spec.json`]))
      .digest("hex")
  ).toBe(
    createHash("sha256")
      .update(git(["show", `${base}:docs/boards/spec.json`]))
      .digest("hex")
  );

  // Every URL in urls.json, and an unknown one, against a build of the base.
  const served = await serveCommit(base);
  try {
    const headURL = String(testInfo.project.use.baseURL);
    // Redirects and statuses: each URL answers as the base does, and a 308
    // still leads to a 200.
    for (const route of [...URLS, "/no-such-page"]) {
      const [was, now] = await Promise.all([
        fetch(`${served.url}${route}`, { redirect: "manual" }),
        fetch(`${headURL}${route}`, { redirect: "manual" }),
      ]);
      expect(now.status, route).toBe(was.status);
      const location = (r: Response) =>
        (r.headers.get("location") ?? "").replace(
          /^https?:\/\/localhost:\d+/,
          ""
        );
      expect(location(now), route).toBe(location(was));
      if (now.status === 308) {
        const landed = await fetch(`${headURL}${location(now)}`);
        expect(landed.status, `${route} -> ${location(now)}`).toBe(200);
      }
    }
    // Content: the same text, links and images outside the scoped additions.
    const added =
      '[data-board-section="home/holly"], [data-board-section="home/three"]';
    for (const route of URLS) {
      for (const width of route === "/" || route === HOME_ROUTE
        ? WIDTHS
        : [1440 as Width]) {
        const drop = route === HOME_ROUTE ? added : undefined;
        const label = `${route} at ${width}`;
        const [was, now] = [
          await view(browser, served.url, route, width, drop),
          await view(browser, headURL, route, width, drop),
        ];
        expect(now.status, label).toBe(was.status);
        expect(now.text, label).toBe(was.text);
        expect(now.links, label).toEqual(was.links);
        expect(now.images, label).toEqual(was.images);
        expect(now.chrome, label).toEqual(was.chrome);
      }
    }
    // The unknown URL: the Holly 404 in place of the generic one, inside
    // the same header and footer.
    const [was, now] = [
      await view(browser, served.url, "/no-such-page", 1440),
      await view(browser, headURL, "/no-such-page", 1440),
    ];
    expect(was.text).toContain("Page not found");
    expect(was.text).not.toContain(HOLLY_404.title);
    expect(now.status).toBe(404);
    expect(now.text).toContain(HOLLY_404.title);
    expect(now.chrome).toEqual(was.chrome);
  } finally {
    served.stop();
  }
});
