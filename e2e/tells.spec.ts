import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Browser, Locator, Page } from "@playwright/test";
import { expect } from "@playwright/test";
import ts from "typescript";
import { test } from "./support/test";
import { detectCards } from "./support/cards";
import { baseSha, changedByPr, git, gitOk, prRange, ROOT } from "./support/git";
import { stubVercelInsights } from "./support/page";
import { BUDGET_ROUTES, firstLoadJs } from "./support/perf";
import { checkSite } from "../scripts/boards/check";
import { describe as describeFailure } from "../scripts/boards/compare";
import { readJson, type Sections } from "../scripts/boards/model";
import { STATUSES, STATUS_KEYS } from "../lib/statuses";
import {
  SCRIPT_A,
  SCRIPT_B,
} from "../components/range/fragments/form-helper/scripts";

/**
 * PRV-18's site-wide checks: what the finished site must not contain, however
 * a page is built. The rules come from the ticket (docs/tickets/PRV-18.md), not
 * from any one page, so a page rebuilt later is held to them too. Only the
 * checks that need no measurement are here; the perf, after-shot and final
 * fidelity checks arrive with their records.
 */

const UNKNOWN_URL = "/no-such-page-prv-18";
const VIEWPORTS = [
  { name: "1440", width: 1440, height: 900 },
  { name: "390", width: 390, height: 844 },
] as const;

interface UrlsFixture {
  urls: string[];
  responses: Record<string, { status?: number; location?: string } | string>;
}

/** A file as the PR base holds it. */
function atBase(file: string): string {
  return git(["show", `${baseSha()}:${file}`]);
}

/** Every URL in the PR base's urls.json, then the fixed unknown URL. */
function routeSet(): string[] {
  const fixture = JSON.parse(atBase("e2e/fixtures/urls.json")) as UrlsFixture;
  return [...fixture.urls, UNKNOWN_URL];
}

/**
 * Desktop Chromium only, the idiom the other measuring specs use: the Mobile
 * Chrome project also runs Chromium, but with a phone's emulation, so its
 * first-load bytes and renders are not the ones recorded.
 */
function chromiumOnly(name: string): void {
  test.skip(
    name !== "chromium" || test.info().project.name !== "chromium",
    "PRV-18's scans run in the desktop Chromium project only"
  );
}

/**
 * PRV-18's own PR: a pull request whose base does not hold this file yet. A
 * later PR's base holds it, and a push build has no PR, so the checks that
 * judge PRV-18's own results do not run there.
 */
function ownRange(): { base: string; head: string } | null {
  const range = prRange();
  if (!range) return null;
  return gitOk(["cat-file", "-e", `${range.base}:e2e/tells.spec.ts`])
    ? null
    : range;
}

/** The Open-to line the board prints, which carries its own middle dots. */
const OPEN_TO = ["Full-time · Contract · Remote or relocation"];
const ROW_SELECTOR = 'li, tr, [role="row"], [role="listitem"]';

/**
 * The row scan, run in the page: every visible row (list item, table row, ARIA
 * row) outside prose whose text still holds a spaced middle dot once the
 * board's own credit and Open-to lines are taken out. Returns the row's index
 * among the scanned rows and its text.
 */
function scanRows(arg: {
  openTo: string[];
  selector: string;
}): { index: number; text: string }[] {
  const { openTo, selector } = arg;
  const out: { index: number; text: string }[] = [];
  const escape = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const BOARD_COPY = [
    /\bBuilt by Seth · Tested by Christine\b/g,
    /\bBeing built by Seth · Christine tests it next\b/g,
    ...openTo.map((t) => new RegExp(`Open to ${escape(t)}`, "g")),
  ];
  const rows = [...document.querySelectorAll(selector)];
  rows.forEach((row, index) => {
    const box = row.getBoundingClientRect();
    const seen =
      row.checkVisibility({ checkVisibilityCSS: true }) &&
      box.width >= 2 &&
      box.height >= 2 &&
      !row.closest("[hidden], script, style, noscript");
    if (row.closest(".prose") || !seen) return;
    let rowText = (row as HTMLElement).innerText;
    for (const copy of BOARD_COPY) rowText = rowText.replace(copy, "");
    if (/\s·\s/.test(rowText)) {
      out.push({
        index,
        text: rowText.replace(/\s+/g, " ").trim().slice(0, 70),
      });
    }
  });
  return out;
}

/** What the gallery reader returns for one gallery. */
interface GalleryRead {
  at: number;
  of: number;
  pressed: (string | null)[];
}

/** What the form helper's draft area shows at one animation frame. */
interface DraftSnap {
  draft: string | null;
  shown: boolean;
}

interface DraftFrames {
  first: DraftSnap;
  second: DraftSnap;
  /** Whether the click reached the Draft button itself. */
  reached: boolean;
}

/**
 * How the next form-helper click behaves: as it is ("normal"), cut off before
 * the draft update ("suppress"), or let through with the page's reaction
 * hidden until the second post-action frame ("late").
 */
type DraftMode = "normal" | "suppress" | "late";

/**
 * Arms the page to capture the draft area on the first animation frame after
 * the next click on the form helper's button, and on the one after it. The
 * click itself is the caller's real one. Read the result with draftFrames().
 */
async function armDraftCapture(page: Page, mode: DraftMode): Promise<void> {
  await page.evaluate((how) => {
    const w = window as unknown as { __draftFrames?: Promise<DraftFrames> };
    w.__draftFrames = undefined;
    const demo = '[data-lab-demo="form-helper"]';
    const snap = (): DraftSnap => {
      const el = document.querySelector(`${demo} [data-draft]`);
      return {
        draft: el ? (el.textContent ?? "") : null,
        shown: !!el && el.checkVisibility({ checkVisibilityCSS: true }),
      };
    };
    const onClick = (event: Event) => {
      const button = (event.target as Element | null)?.closest(
        `${demo} button`
      );
      if (!button) return;
      document.removeEventListener("click", onClick, true);
      let reached = false;
      // "suppress" stops the click on the button, so the page never reacts.
      const note = (e: Event) => {
        reached = true;
        if (how === "suppress") e.stopPropagation();
      };
      if (how !== "normal") button.addEventListener("click", note);
      // "late" lets the real click through and hides the page's reaction
      // (the draft) until the second frame.
      const hide = document.createElement("style");
      if (how === "late") {
        hide.textContent = `${demo} [data-draft] { visibility: hidden }`;
        document.head.append(hide);
      }
      w.__draftFrames = new Promise<DraftFrames>((resolve) => {
        requestAnimationFrame(() => {
          const first = snap();
          hide.remove();
          requestAnimationFrame(() => {
            resolve({ first, second: snap(), reached });
          });
        });
      });
    };
    document.addEventListener("click", onClick, true);
  }, mode);
}

/** The frames captured for the armed click, once the second has passed. */
async function draftFrames(page: Page): Promise<DraftFrames> {
  const frames = await page.evaluate(
    () =>
      (window as unknown as { __draftFrames?: Promise<DraftFrames> })
        .__draftFrames ?? null
  );
  if (!frames) throw new Error("the armed click never reached the form helper");
  return frames;
}

/** The reply the next draft click must show: the scripts alternate A, B, A. */
async function expectedDraft(page: Page): Promise<string> {
  const now = await page.evaluate(() => {
    const el = document.querySelector(
      '[data-lab-demo="form-helper"] [data-draft]'
    );
    return el ? (el.textContent ?? "") : null;
  });
  return now === SCRIPT_A ? SCRIPT_B : SCRIPT_A;
}

/**
 * The shared destination check: what is wrong with a captured frame, or
 * nothing when the full expected scripted reply is visible in it.
 */
function replyMissing(snap: DraftSnap, expected: string): string | undefined {
  if (snap.draft === null) return "no reply is drawn";
  if (!snap.shown) return "the reply is not visible";
  return snap.draft === expected
    ? undefined
    : `the reply reads "${snap.draft.slice(0, 40)}", not the expected script`;
}

/** The form helper's Draft button, on whichever page and plate carries it. */
async function openFormHelper(page: Page): Promise<Locator> {
  const button = page
    .getByRole("button", { name: /^Draft (a reply|again)$/ })
    .filter({ visible: true });
  for (const route of routeSet()) {
    await page.goto(route, { waitUntil: "load" });
    const tabs = page
      .getByRole("group", { name: "Choose a category" })
      .filter({ visible: true })
      .first();
    if ((await tabs.count()) === 0) continue;
    const chips = tabs.getByRole("button");
    for (let i = 0; i < (await chips.count()); i++) {
      await chips.nth(i).click({ timeout: 5000 });
      const shown = await button
        .first()
        .waitFor({ state: "visible", timeout: 1500 })
        .then(
          () => true,
          () => false
        );
      if (shown) return button.first();
    }
  }
  throw new Error("no form helper Draft button on any route");
}

/**
 * The destination check's two controls: each uses the same reduced-motion
 * page, the same real form-helper click, the same first-frame capture and
 * the same shared reply check as "reduced motion everywhere".
 */
async function draftOnce(browser: Browser, mode: DraftMode) {
  const context = await browser.newContext({
    viewport: { width: VIEWPORTS[0].width, height: VIEWPORTS[0].height },
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  await stubVercelInsights(page);
  const button = await openFormHelper(page);
  const expected = await expectedDraft(page);
  await armDraftCapture(page, mode);
  await button.click({ timeout: 5000 });
  const frames = await draftFrames(page);
  await context.close();
  return { frames, expected };
}

/**
 * PR-F's own pull request number. The placeholder keeps the gated scenario
 * skipping everywhere until the number is filled in after the PR opens.
 */
const PR_F_NUMBER = 0;

/**
 * Whether this run is PR-F's pull request: a pull_request event whose payload
 * (GITHUB_EVENT_PATH, set by GitHub Actions) names pull request `expected`. A
 * push build, another pull request and an unset number are all false.
 */
function isPrFEvent(
  env: Record<string, string | undefined> = process.env,
  expected: number = PR_F_NUMBER
): boolean {
  if (!Number.isInteger(expected) || expected < 1) return false;
  if (!env.GITHUB_EVENT_NAME?.startsWith("pull_request")) return false;
  if (!env.GITHUB_EVENT_PATH) return false;
  try {
    const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")) as {
      pull_request?: { number?: number };
    };
    return event.pull_request?.number === expected;
  } catch {
    return false;
  }
}

/** The ticket's scenarios that PR-F may change, and the new ones it adds. */
const PRF_CHANGED = ["no generated-UI tells", "reduced motion everywhere"];
const PRF_NEW = [
  "a stray middle dot outside the post-list date element is flagged",
  "a no-op draft click fails the destination check",
  "a destination that appears one frame late fails the first-frame check",
  "follow-up changes only the tells spec",
];

/**
 * What a spec file holds outside the places PR-F may touch: its statements by
 * key, without imports, without the scenarios in PRF_CHANGED and PRF_NEW, and
 * without top-level declarations named in `skip`. Also lists the scenario
 * titles and the top-level declaration names.
 */
function specOutline(
  source: string,
  skip: Set<string> = new Set()
): { kept: string[]; tests: string[]; names: string[] } {
  const file = ts.createSourceFile(
    "tells.spec.ts",
    source,
    ts.ScriptTarget.Latest,
    true
  );
  const kept: string[] = [];
  const tests: string[] = [];
  const names: string[] = [];
  const allowed = new Set([...PRF_CHANGED, ...PRF_NEW]);
  const declared = (node: ts.Statement): string[] =>
    ts.isVariableStatement(node)
      ? node.declarationList.declarations.map((d) => d.name.getText())
      : (ts.isFunctionDeclaration(node) ||
            ts.isInterfaceDeclaration(node) ||
            ts.isTypeAliasDeclaration(node)) &&
          node.name
        ? [node.name.getText()]
        : [];
  const title = (node: ts.Statement): string | null => {
    if (!ts.isExpressionStatement(node)) return null;
    const call = node.expression;
    if (!ts.isCallExpression(call) || call.expression.getText() !== "test") {
      return null;
    }
    const first = call.arguments[0];
    return first && ts.isStringLiteralLike(first) ? first.text : null;
  };
  for (const node of file.statements) {
    if (ts.isImportDeclaration(node)) continue;
    const own = declared(node);
    names.push(...own);
    if (own.length && own.every((n) => skip.has(n))) continue;
    if (
      ts.isExpressionStatement(node) &&
      ts.isCallExpression(node.expression) &&
      node.expression.expression.getText() === "test.describe"
    ) {
      const body = node.expression.arguments[1];
      const block =
        body && (ts.isArrowFunction(body) || ts.isFunctionExpression(body))
          ? body.body
          : null;
      if (!block || !ts.isBlock(block)) throw new Error("no describe body");
      // The describe call's own title and other arguments must not change.
      kept.push(
        `describe args: ${node.expression.arguments
          .filter((arg) => arg !== body)
          .map((arg) => arg.getText())
          .join(", ")}`
      );
      for (const inner of block.statements) {
        const name = title(inner);
        if (name !== null) {
          tests.push(name);
          if (allowed.has(name)) continue;
        }
        kept.push(`describe: ${inner.getFullText().trim()}`);
      }
      continue;
    }
    kept.push(node.getFullText().trim());
  }
  return { kept, tests, names };
}

/**
 * Why a record bound to `sha` does not describe `head`: it must be an
 * ancestor, with no change under app, components, content, lib or public, and
 * none to package.json or package-lock.json, since. Empty when bound.
 */
function unboundReason(sha: string, head: string): string {
  if (!/^[0-9a-f]{40}$/.test(sha))
    return "measured_sha is not a full commit id";
  if (!gitOk(["merge-base", "--is-ancestor", sha, head])) {
    return "measured_sha is not an ancestor of the PR head";
  }
  const changed = git(["diff", "--name-only", sha, head])
    .split("\n")
    .filter(Boolean)
    .filter(
      (f) =>
        /^(?:app|components|content|lib|public)\//.test(f) ||
        f === "package.json" ||
        f === "package-lock.json"
    );
  return changed.length
    ? `changed since measured_sha: ${changed.join(", ")}`
    : "";
}

function read(file: string): string {
  return readFileSync(path.join(ROOT, file), "utf8");
}

// ---------------------------------------------------------------------------
// AC1

test.describe("tells", () => {
  test("no framer", () => {
    const pkg = JSON.parse(read("package.json")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    expect(pkg.dependencies ?? {}).not.toHaveProperty("framer-motion");
    expect(pkg.devDependencies ?? {}).not.toHaveProperty("framer-motion");

    const lock = JSON.parse(read("package-lock.json")) as {
      packages: Record<string, { dependencies?: Record<string, string> }>;
    };
    expect(Object.keys(lock.packages)).not.toContain(
      "node_modules/framer-motion"
    );
    expect(lock.packages[""].dependencies ?? {}).not.toHaveProperty(
      "framer-motion"
    );

    // No source file imports it (or its `motion/react` alias), however deep.
    const sources: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(path.join(ROOT, dir), {
        withFileTypes: true,
      })) {
        const rel = path.posix.join(dir, entry.name);
        if (entry.isDirectory()) walk(rel);
        else if (/\.(?:[cm]?[jt]sx?|mdx)$/.test(entry.name)) sources.push(rel);
      }
    };
    for (const dir of ["app", "components", "lib", "content"]) walk(dir);
    const importing = sources.filter((file) =>
      /(?:from|import)\s*\(?\s*["'](?:framer-motion|motion\/react)(?:\/[^"']*)?["']/.test(
        read(file)
      )
    );
    expect(importing).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // AC2

  test("no generated-UI tells", async ({ browser, browserName }) => {
    chromiumOnly(browserName);
    test.setTimeout(600_000);
    const routes = routeSet();
    const allowedStatuses = new Set<string>();
    for (const key of STATUS_KEYS) {
      allowedStatuses.add(STATUSES[key].label);
      allowedStatuses.add(STATUSES[key].plateLabel);
    }
    const allowed = [...allowedStatuses];
    const problems: string[] = [];

    for (const viewport of VIEWPORTS) {
      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
      });
      const page = await context.newPage();
      await stubVercelInsights(page);
      for (const route of routes) {
        const where = `${route} @${viewport.name}`;
        const response = await page.goto(route, { waitUntil: "load" });
        if (route === UNKNOWN_URL) {
          // The scan of an unknown URL is only worth anything on the shared 404.
          if (response?.status() !== 404) {
            problems.push(`${where}: answers ${response?.status()}, not 404`);
          }
          if ((await page.locator("#nf-title").count()) !== 1) {
            problems.push(`${where}: does not render the shared 404`);
          }
        }
        const found = await page.evaluate(
          ({ statusWords, statusPairs }) => {
            const out = {
              tracked: [] as string[],
              arrows: [] as string[],
              dots: [] as string[],
              markers: [] as string[],
              statuses: [] as string[],
            };
            const inProse = (el: Element) => !!el.closest(".prose");
            const seen = (el: Element) => {
              const box = el.getBoundingClientRect();
              return (
                el.checkVisibility({ checkVisibilityCSS: true }) &&
                box.width >= 2 &&
                box.height >= 2 &&
                !el.closest("[hidden], script, style, noscript")
              );
            };
            const words = new Set(statusWords.map((w) => w.toLowerCase()));
            const pairs = statusPairs as Record<string, string[]>;
            const keys = new Set<string>(Object.keys(pairs));

            const walker = document.createTreeWalker(
              document.body,
              NodeFilter.SHOW_TEXT
            );
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
              const text = (node.textContent ?? "").trim();
              const el = node.parentElement;
              if (!text || !el || inProse(el) || !seen(el)) continue;
              const style = getComputedStyle(el);
              const shown =
                style.textTransform === "uppercase" ? text.toUpperCase() : text;
              const letters = shown.replace(/[^\p{L}]/gu, "");
              const spacing = Number.parseFloat(style.letterSpacing) || 0;
              const size = Number.parseFloat(style.fontSize);
              if (
                letters.length >= 2 &&
                letters === letters.toUpperCase() &&
                letters !== letters.toLowerCase() &&
                spacing > 0.01 * size &&
                !words.has(text.toLowerCase())
              ) {
                out.tracked.push(
                  `"${shown.slice(0, 40)}" ${(spacing / size).toFixed(3)}em`
                );
              }
              if (text.endsWith("→")) out.arrows.push(text.slice(0, 60));
              if (
                /\bSample\b|\[PLACEHOLDER\]|Illustrative wording/.test(text)
              ) {
                out.markers.push(text.slice(0, 60));
              }
            }

            // An arrow drawn by a pseudo-element is still an arrow.
            for (const el of document.querySelectorAll("a, button")) {
              if (inProse(el) || !seen(el)) continue;
              for (const pseudo of ["::before", "::after"]) {
                const content = getComputedStyle(el, pseudo).content;
                if (content.includes("→")) {
                  out.arrows.push(`${pseudo} of ${el.tagName.toLowerCase()}`);
                }
              }
            }

            // Every rendered status is one of the fixed words, and the word for
            // its own key. A status is an element that says so (data-status) or
            // the case header's "Status" fact. The label is what the element
            // shows, nested markup included. A row that wraps other status
            // elements (/work's rows) is checked by its key; the words are read
            // where they are drawn.
            const shownLabel = (el: Element) =>
              ((el as HTMLElement).innerText ?? el.textContent ?? "")
                .replace(/\s+/g, " ")
                .trim();
            for (const el of document.querySelectorAll("[data-status]")) {
              if (inProse(el) || !seen(el)) continue;
              const key = el.getAttribute("data-status") ?? "";
              if (!keys.has(key)) {
                out.statuses.push(`unknown key ${key}`);
                continue;
              }
              if (el.querySelector("[data-status]")) continue;
              const label = shownLabel(el);
              if (!pairs[key].includes(label)) {
                out.statuses.push(`"${label}" for ${key}`);
              }
            }
            for (const dt of document.querySelectorAll("dt")) {
              if ((dt.textContent ?? "").trim() !== "Status") continue;
              const dd = dt.nextElementSibling;
              if (!dd || inProse(dd) || !seen(dd)) continue;
              const label = shownLabel(dd);
              if (!words.has(label.toLowerCase())) {
                out.statuses.push(`"${label}" in the Status fact`);
              }
            }
            return out;
          },
          {
            statusWords: allowed,
            statusPairs: Object.fromEntries(
              STATUS_KEYS.map((key) => [
                key,
                [STATUSES[key].label, STATUSES[key].plateLabel],
              ])
            ),
          }
        );
        const rowDots = await page.evaluate(scanRows, {
          openTo: OPEN_TO,
          selector: ROW_SELECTOR,
        });
        for (const dot of rowDots) found.dots.push(dot.text);

        // Cards inside an article's prose are not scanned: take it out of layout.
        await page.addStyleTag({
          content: ".prose { display: none !important }",
        });
        const cards = await detectCards(page);
        // The detector describes each card by tag, two classes and text. This
        // reads computed positioning for the same descriptions: a group made
        // only of absolutely positioned images (Holly's pile) is prints
        // stacked on one another, not tiles in a grid.
        const stacked = new Set(
          await page.evaluate(() => {
            const describe = (el: Element) => {
              const id = el.id ? `#${el.id}` : "";
              const cls =
                typeof el.className === "string" && el.className.trim()
                  ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".")
                  : "";
              const text = (el.textContent ?? "").trim().slice(0, 30);
              return `${el.tagName.toLowerCase()}${id}${cls}${text ? ` "${text}"` : ""}`;
            };
            // A description is stacked only when every image it names, under
            // every such parent, is absolutely positioned.
            const stacked = new Set<string>();
            const inflow = new Set<string>();
            for (const img of document.querySelectorAll("img")) {
              const parent = img.parentElement;
              if (!parent) continue;
              const key = `${describe(parent)} > ${describe(img)}`;
              (getComputedStyle(img).position === "absolute"
                ? stacked
                : inflow
              ).add(key);
            }
            return [...stacked].filter((key) => !inflow.has(key));
          })
        );
        for (const [rule, list] of Object.entries(found)) {
          for (const item of list) problems.push(`${where}: ${rule}: ${item}`);
        }
        for (const grid of cards.grids) {
          if (
            grid.cards.every(
              (card) =>
                /^img\b/.test(card) && stacked.has(`${grid.parent} > ${card}`)
            )
          ) {
            continue;
          }
          problems.push(
            `${where}: card grid: ${grid.count} cards in ${grid.parent}: ${grid.cards.join("; ")}`
          );
        }
      }
      await context.close();
    }
    expect(problems).toEqual([]);
  });

  test("a stray middle dot outside the post-list date element is flagged", async ({
    browser,
    browserName,
  }) => {
    chromiumOnly(browserName);
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await context.newPage();
    await stubVercelInsights(page);
    await page.goto("/blog/work", { waitUntil: "load" });
    const scan = () =>
      page.evaluate(scanRows, { openTo: OPEN_TO, selector: ROW_SELECTOR });
    // A real list row: the first visible post row on /blog/work.
    const index = await page.evaluate((selector) => {
      const rows = [...document.querySelectorAll(selector)];
      return rows.findIndex(
        (row) => row.matches("ol > li") && row.checkVisibility()
      );
    }, ROW_SELECTOR);
    expect(index, "a post row on /blog/work").toBeGreaterThanOrEqual(0);

    expect(await scan(), "the unmodified row is accepted").toEqual([]);

    const plants = [
      "Nov 19, 2026 · Example",
      "Nov 19, 2026 · Technical",
      "Nov 19, 2026 · 7 min · Technical",
    ];
    for (const plant of plants) {
      // One plant at a time, as a block of its own: its own visible line.
      const lines = await page.evaluate(
        ({ selector, at, text }) => {
          const row = [...document.querySelectorAll(selector)][at];
          const line = document.createElement("p");
          line.setAttribute("data-plant", "");
          line.textContent = text;
          row.append(line);
          return (row as HTMLElement).innerText.split("\n");
        },
        { selector: ROW_SELECTOR, at: index, text: plant }
      );
      expect(lines, `${plant} is a line of its own`).toContain(plant);
      const flagged = await scan();
      expect(
        flagged.map((hit) => hit.index),
        `a middle dot is reported for the row with "${plant}"`
      ).toContain(index);
      await page.evaluate(() =>
        document.querySelector("[data-plant]")?.remove()
      );
      expect(await scan(), `the row is accepted again`).toEqual([]);
    }
    await context.close();
  });

  // -------------------------------------------------------------------------
  // AC3

  test("reduced motion everywhere", async ({ browser, browserName }) => {
    chromiumOnly(browserName);
    test.setTimeout(1_200_000);
    const routes = routeSet();
    const problems: string[] = [];
    /** Real form-helper draft clicks whose first-frame reply was checked. */
    let drafts = 0;

    for (const viewport of VIEWPORTS) {
      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
        reducedMotion: "reduce",
      });
      // From the first script on every page: record every animation,
      // transition and View Transition as it starts.
      await context.addInitScript(() => {
        const log: string[] = [];
        const w = window as unknown as {
          __motion: string[];
          __snap: () => string[];
          __arm: (name: string, arg: Record<string, number>) => void;
          __first?: Promise<{ value: unknown }>;
        };
        w.__motion = log;
        for (const type of ["animationstart", "transitionrun"]) {
          window.addEventListener(
            type,
            (event) => {
              const e = event as AnimationEvent & TransitionEvent;
              const target = event.target as Element | null;
              const tag = target?.tagName?.toLowerCase() ?? "?";
              log.push(
                `${type} ${e.animationName || e.propertyName || ""} on ${tag}`
              );
            },
            true
          );
        }
        const start = document.startViewTransition?.bind(document);
        if (start) {
          document.startViewTransition = ((...args: never[]) => {
            log.push("view transition");
            return (start as (...a: never[]) => ViewTransition)(...args);
          }) as typeof document.startViewTransition;
        }
        const animate = Element.prototype.animate;
        Element.prototype.animate = function (
          this: Element,
          ...args: Parameters<Element["animate"]>
        ) {
          log.push(`animate() on ${this.tagName.toLowerCase()}`);
          return animate.apply(this, args);
        };
        // `new Animation(effect).play()` never goes through animate().
        const play = Animation.prototype.play;
        Animation.prototype.play = function (this: Animation) {
          const target = (this.effect as KeyframeEffect | null)?.target;
          log.push(
            `Animation.play() on ${target?.tagName?.toLowerCase() ?? "?"}`
          );
          return play.apply(this);
        };
        // The visible end state of everything that carries a motion marker.
        w.__snap = () =>
          [...document.querySelectorAll("[data-motion], [data-fade]")].map(
            (el) => {
              const s = getComputedStyle(el);
              return [s.opacity, s.transform, s.clipPath, s.visibility].join(
                "|"
              );
            }
          );
        // Destination readers, run in the page on the first animation frame
        // after the next click. Each returns plain data the test judges.
        const visibleEl = (el: Element) =>
          el.checkVisibility({ checkVisibilityCSS: true });
        const num = (text: string | null | undefined, re: RegExp) => {
          const m = re.exec(text ?? "");
          return m ? [Number(m[1]), Number(m[2])] : [0, 0];
        };
        const readers: Record<
          string,
          (arg: Record<string, number>) => unknown
        > = {
          theme: () => document.documentElement.getAttribute("data-theme"),
          tab: ({ i }) => {
            const group = [...document.querySelectorAll('[role="group"]')].find(
              (g) =>
                g.getAttribute("aria-label") === "Choose a category" &&
                visibleEl(g)
            );
            const chips = [...(group?.querySelectorAll("button") ?? [])];
            const counter = document.querySelector(
              '#cabinet p[aria-live="polite"]'
            );
            const [at, of] = num(counter?.textContent, /(\d+) of (\d+)/);
            const slide = document.querySelector(
              `#cabinet [aria-roledescription="slide"][aria-label^="${i + 1} of "]`
            ) as HTMLElement | null;
            return {
              pressed: chips[i]?.getAttribute("aria-pressed") ?? null,
              at,
              of,
              count: chips.length,
              shown: slide ? !slide.hidden : null,
            };
          },
          strip: () => {
            const group = [...document.querySelectorAll('[role="group"]')].find(
              (g) =>
                g.getAttribute("aria-label") === "Choose a category" &&
                visibleEl(g)
            ) as HTMLElement | undefined;
            return {
              scrollLeft: group?.scrollLeft ?? 0,
              selected: [
                ...(group?.querySelectorAll("button") ?? []),
              ].findIndex((b) => b.getAttribute("aria-pressed") === "true"),
            };
          },
          plate: () =>
            num(
              document.querySelector('#cabinet p[aria-live="polite"]')
                ?.textContent,
              /(\d+) of (\d+)/
            ),
          filter: ({ i }) => {
            const group = [...document.querySelectorAll('[role="group"]')].find(
              (g) =>
                g.getAttribute("aria-label") === "Filter by status" &&
                visibleEl(g)
            );
            const pressed =
              group
                ?.querySelectorAll("button")
                [i]?.getAttribute("aria-pressed") ?? null;
            const rows = [...document.querySelectorAll("[data-work] ol > li")]
              .filter((li) => !(li as HTMLElement).hidden)
              .map((li) => (li as HTMLElement).dataset.status ?? "");
            return { pressed, rows };
          },
          gallery: ({ g }) => {
            const figure = [...document.querySelectorAll("figure")].filter(
              (f) => f.querySelector("[data-gallery-counter]")
            )[g];
            const [at, of] = num(
              figure?.querySelector("[data-gallery-counter]")?.textContent,
              /(\d+)\s*\/\s*(\d+)/
            );
            const pressed = [...(figure?.querySelectorAll("button") ?? [])]
              .filter((b) =>
                /^Photo \d+ of \d+$/.test(b.getAttribute("aria-label") ?? "")
              )
              .map((b) => b.getAttribute("aria-pressed"));
            return { at, of, pressed };
          },
          pile: () => {
            const live = [
              ...document.querySelectorAll('p[aria-live="polite"]'),
            ];
            const counter = live.find((p) =>
              /^\d+ \/ \d+$/.test((p.textContent ?? "").trim())
            );
            const treats = live.find((p) =>
              /^Treats today: \d+$/.test((p.textContent ?? "").trim())
            );
            const [at, of] = num(counter?.textContent, /(\d+) \/ (\d+)/);
            return {
              at,
              of,
              fed: Number(/(\d+)$/.exec(treats?.textContent ?? "")?.[1] ?? 0),
            };
          },
        };
        w.__arm = (name, arg) => {
          w.__first = undefined;
          const onClick = () => {
            document.removeEventListener("click", onClick, true);
            w.__first = new Promise((resolve) =>
              requestAnimationFrame(() =>
                resolve({ value: readers[name](arg) })
              )
            );
          };
          document.addEventListener("click", onClick, true);
        };
      });
      const page = await context.newPage();
      await stubVercelInsights(page);

      /**
       * Arms the page to read one destination on the first animation frame
       * after the next click, and returns that capture once it has run.
       */
      const arm = (name: string, arg: Record<string, number> = {}) =>
        page.evaluate(
          ([n, a]) =>
            (
              window as unknown as {
                __arm: (n: string, a: Record<string, number>) => void;
              }
            ).__arm(n as string, a as Record<string, number>),
          [name, arg]
        );
      const captured = async <T>(): Promise<T> => {
        const got = await page.evaluate(
          () =>
            (window as unknown as { __first?: Promise<{ value: unknown }> })
              .__first ?? null
        );
        if (got === null) throw new Error("the armed click never happened");
        return got.value as T;
      };

      /** Two frames on, so a fallback that waits a frame or two still shows. */
      const frames = (): Promise<string[]> =>
        page.evaluate(
          () =>
            new Promise<string[]>((resolve) =>
              requestAnimationFrame(() =>
                requestAnimationFrame(() =>
                  resolve(
                    (window as unknown as { __snap: () => string[] }).__snap()
                  )
                )
              )
            )
        );
      const later = (): Promise<string[]> =>
        page.evaluate(() =>
          (window as unknown as { __snap: () => string[] }).__snap()
        );
      const drain = (): Promise<string[]> =>
        page.evaluate(() => {
          const log = (window as unknown as { __motion: string[] }).__motion;
          return log.splice(0, log.length);
        });

      /**
       * One moment: what started, whether the marked end states were there at
       * once, and, when `destination` is given, whether the state the action
       * leads to is already on screen at the first rendered frame. It returns
       * what is wrong, or nothing.
       */
      const observe = async (
        where: string,
        settle: number,
        action: () => Promise<void>,
        destination?: () => Promise<string | void>
      ): Promise<void> => {
        await drain();
        await action();
        // The destination is read as soon as the action returns, before any
        // frame is waited for.
        const wrong = destination ? await destination() : undefined;
        const early = await frames();
        if (wrong) problems.push(`${where}: ${wrong}`);
        await page.waitForTimeout(settle);
        const late = await later();
        for (const started of await drain()) {
          problems.push(`${where}: started ${started}`);
        }
        if (
          early.length !== late.length ||
          early.some((s, i) => s !== late[i])
        ) {
          problems.push(`${where}: the final state was not there at once`);
        }
      };

      const visible = (locator: Locator) => locator.filter({ visible: true });
      const click = async (locator: Locator) => {
        await visible(locator).first().click({ timeout: 5000 });
      };

      for (const route of routes) {
        const where = `${route} @${viewport.name}`;
        await page.goto(route, { waitUntil: "commit" });
        await page.waitForLoadState("domcontentloaded");
        const earlyLoad = await frames();
        await page.waitForLoadState("load");
        await page.waitForTimeout(1200);
        const lateLoad = await later();
        for (const started of await drain()) {
          problems.push(`${where} (load): started ${started}`);
        }
        if (
          earlyLoad.length !== lateLoad.length ||
          earlyLoad.some((s, i) => s !== lateLoad[i])
        ) {
          problems.push(
            `${where} (load): the final state was not there at once`
          );
        }

        // Theme switch, both directions. The theme must already be the other
        // one at the first rendered frame.
        const toggle = page.getByRole("button", {
          name: /^Switch to the (light|dark) theme$/,
        });
        const theme = () =>
          page.evaluate(() =>
            document.documentElement.getAttribute("data-theme")
          );
        for (const direction of ["first", "back"]) {
          if ((await visible(toggle).count()) === 0) break;
          const was = await theme();
          const now = was === "dark" ? "light" : "dark";
          await arm("theme");
          await observe(
            `${where} (theme ${direction})`,
            800,
            () => click(toggle),
            async () => {
              const got = await captured<string | null>();
              return got === now
                ? undefined
                : `theme is ${got} at the first frame, not ${now}`;
            }
          );
        }

        // The Range: its tabs, then the phone's category-strip buttons, then
        // Previous and Next plate, and whatever demo each plate carries. Each
        // scenario's destination is asserted at the first rendered frame.
        const tabs = page.getByRole("group", { name: "Choose a category" });
        if ((await visible(tabs).count()) > 0) {
          const counter = page.locator('#cabinet p[aria-live="polite"]');
          const position = async (): Promise<[number, number]> => {
            const m = /(\d+) of (\d+)/.exec(
              (await counter.first().textContent()) ?? ""
            );
            return m ? [Number(m[1]), Number(m[2])] : [0, 0];
          };
          const chips = visible(tabs).first().getByRole("button");
          const count = await chips.count();
          for (let i = 0; i < count; i++) {
            const chip = visible(tabs).first().getByRole("button").nth(i);
            const name = (await chip.textContent())?.trim() ?? `tab ${i}`;
            await arm("tab", { i });
            await observe(
              `${where} (tab ${name})`,
              1000,
              () => chip.click({ timeout: 5000 }),
              async () => {
                const { pressed, at, of, shown } = await captured<{
                  pressed: string | null;
                  at: number;
                  of: number;
                  shown: boolean | null;
                }>();
                return pressed === "true" &&
                  at === i + 1 &&
                  of === count &&
                  shown
                  ? undefined
                  : `tab ${name}: pressed ${pressed}, counter ${at} of ${of}, plate shown ${shown}`;
              }
            );
            const demos: Array<[string, RegExp]> = [
              ["draft", /^Draft (a reply|again)$/],
              ["pause", /^Pause$/],
              ["play", /^Play$/],
            ];
            for (const [label, pattern] of demos) {
              const button = page.getByRole("button", { name: pattern });
              if ((await visible(button).count()) > 0) {
                if (label !== "draft") {
                  await observe(`${where} (${name}: ${label})`, 1000, () =>
                    click(button)
                  );
                  continue;
                }
                // The reply must be drawn at the first frame after the click.
                const expected = await expectedDraft(page);
                await armDraftCapture(page, "normal");
                await observe(
                  `${where} (${name}: ${label})`,
                  1000,
                  () => click(button),
                  async () => {
                    drafts += 1;
                    return replyMissing(
                      (await draftFrames(page)).first,
                      expected
                    );
                  }
                );
              }
            }
          }
          // The phone's strip buttons move the chip row, never the selection.
          const row = visible(tabs).first();
          const scrolled = () => row.evaluate((el) => el.scrollLeft);
          const pressedChip = () =>
            row.evaluate((el) =>
              [...el.querySelectorAll("button")].findIndex(
                (b) => b.getAttribute("aria-pressed") === "true"
              )
            );
          const wide = await row.evaluate(
            (el) => el.scrollWidth > el.clientWidth + 1
          );
          // The tab clicks leave the row at its end, so back goes first.
          for (const way of ["back", "forward"] as const) {
            const strip = page.getByRole("button", {
              name: `Scroll the categories ${way}`,
              exact: true,
            });
            if ((await visible(strip).count()) === 0 || !wide) continue;
            const before = await scrolled();
            const selected = await pressedChip();
            await arm("strip");
            await observe(
              `${where} (scroll the categories ${way})`,
              800,
              () => click(strip),
              async () => {
                const got = await captured<{
                  scrollLeft: number;
                  selected: number;
                }>();
                const after = got.scrollLeft;
                const moved =
                  way === "forward" ? after > before : after < before;
                const same = got.selected === selected;
                return moved && same
                  ? undefined
                  : `strip ${way}: scrollLeft ${before} to ${after}, selection kept ${same}`;
              }
            );
          }
          for (const label of ["Next plate", "Previous plate"]) {
            const step = page.getByRole("button", { name: label, exact: true });
            if ((await visible(step).count()) > 0) {
              const [was, of] = await position();
              const want =
                label === "Next plate"
                  ? (was % of) + 1
                  : ((was + of - 2) % of) + 1;
              await arm("plate");
              await observe(
                `${where} (${label})`,
                1000,
                () => click(step),
                async () => {
                  const [at] = await captured<number[]>();
                  return at === want
                    ? undefined
                    : `${label}: counter is ${at}, not ${want}`;
                }
              );
            }
          }
        }

        // Work's status filter: each button narrows the list at once.
        const filter = page.getByRole("group", { name: "Filter by status" });
        if ((await visible(filter).count()) > 0) {
          const buttons = visible(filter).first().getByRole("button");
          const keys = ["all", "live", "in-qa", "in-development"];
          const total = await buttons.count();
          for (let i = 0; i < total; i++) {
            const button = visible(filter).first().getByRole("button").nth(i);
            const label = (await button.textContent())?.trim() ?? `filter ${i}`;
            await arm("filter", { i });
            await observe(
              `${where} (filter ${label})`,
              800,
              () => button.click({ timeout: 5000 }),
              async () => {
                const { pressed, rows } = await captured<{
                  pressed: string | null;
                  rows: string[];
                }>();
                const key = keys[i];
                const narrowed =
                  key === "all" || rows.every((status) => status === key);
                return pressed === "true" && narrowed && rows.length > 0
                  ? undefined
                  : `filter ${label}: pressed ${pressed}, rows ${rows.join(",")}`;
              }
            );
          }
        }

        // Every Gallery: previous and next wrap, and each thumbnail picks its
        // photo. The counter, the pressed thumbnail and the photo are the
        // destination.
        const galleries = page.locator("figure").filter({
          has: page.locator("[data-gallery-counter]"),
        });
        const galleryCount = await galleries.count();
        for (let g = 0; g < galleryCount; g++) {
          const gallery = galleries.nth(g);
          if (!(await gallery.isVisible())) continue;
          const read = async (): Promise<[number, number]> => {
            const m = /(\d+)\s*\/\s*(\d+)/.exec(
              (await gallery.locator("[data-gallery-counter]").textContent()) ??
                ""
            );
            return m ? [Number(m[1]), Number(m[2])] : [0, 0];
          };
          const thumbs = gallery.getByRole("button", {
            name: /^Photo \d+ of \d+$/,
          });
          const photos = await thumbs.count();
          const step = async (label: string, delta: 1 | -1) => {
            const [was, of] = await read();
            const want = ((was - 1 + delta + of) % of) + 1;
            await arm("gallery", { g });
            await observe(
              `${where} (gallery ${g + 1}: ${label})`,
              800,
              () =>
                gallery
                  .getByRole("button", { name: label, exact: true })
                  .click(),
              async () => {
                const got = await captured<GalleryRead>();
                const at = got.at;
                const pressed = got.pressed[want - 1];
                return at === want && pressed === "true"
                  ? undefined
                  : `${label}: counter ${at}, wanted ${want}, thumbnail pressed ${pressed}`;
              }
            );
          };
          // The board's sequences from photo 1: Previous wraps to the last
          // photo, then Next runs round every photo in turn.
          await step("Previous photo", -1);
          for (let i = 0; i < photos; i++) await step("Next photo", 1);
          for (let i = 0; i < photos; i++) {
            await arm("gallery", { g });
            await observe(
              `${where} (gallery ${g + 1}: photo ${i + 1})`,
              800,
              () => thumbs.nth(i).click(),
              async () => {
                const { at, of, pressed: all } = await captured<GalleryRead>();
                const pressed = all[i];
                return at === i + 1 && of === photos && pressed === "true"
                  ? undefined
                  : `photo ${i + 1}: counter ${at} of ${of}, pressed ${pressed}`;
              }
            );
          }
        }

        // Holly's pile: next, back and a treat. The print counter and the
        // treat count are the destination.
        const pileCounter = page
          .locator('p[aria-live="polite"]')
          .filter({ hasText: /^\d+ \/ \d+$/ });
        const treats = page
          .locator('p[aria-live="polite"]')
          .filter({ hasText: /^Treats today: \d+$/ });
        if ((await pileCounter.count()) > 0) {
          const pileAt = async (): Promise<[number, number, number]> => {
            const m = /(\d+) \/ (\d+)/.exec(
              (await pileCounter.first().textContent()) ?? ""
            );
            const t = /(\d+)$/.exec((await treats.first().textContent()) ?? "");
            return [
              m ? Number(m[1]) : 0,
              m ? Number(m[2]) : 0,
              t ? Number(t[1]) : 0,
            ];
          };
          for (const name of [
            "Previous photo of Holly",
            "Next photo of Holly",
            "Give Holly a treat",
          ]) {
            const control = page.getByRole("button", { name, exact: true });
            if ((await visible(control).count()) === 0) continue;
            const [was, of, fed] = await pileAt();
            await arm("pile");
            await observe(
              `${where} (${name})`,
              1000,
              () => click(control),
              async () => {
                const got = await captured<{ at: number; fed: number }>();
                const at = got.at;
                const fedNow = got.fed;
                const ok =
                  name === "Next photo of Holly"
                    ? at === (was % of) + 1
                    : name === "Previous photo of Holly"
                      ? at === ((was + of - 2) % of) + 1
                      : fedNow === fed + 1;
                return ok
                  ? undefined
                  : `${name}: print ${was} to ${at}, treats ${fed} to ${fedNow}`;
              }
            );
          }
        }
      }
      await context.close();
    }
    expect(
      drafts,
      "a real form-helper draft click was checked at its first frame"
    ).toBeGreaterThan(0);
    expect(problems).toEqual([]);
  });

  test("a no-op draft click fails the destination check", async ({
    browser,
    browserName,
  }) => {
    chromiumOnly(browserName);
    const { frames, expected } = await draftOnce(browser, "suppress");
    expect(frames.reached, "the click reached the Draft button").toBe(true);
    expect(frames.first.draft, "the draft update was suppressed").toBeNull();
    expect(
      replyMissing(frames.first, expected),
      "the shared check reports the expected reply missing"
    ).toBe("no reply is drawn");
  });

  test("a destination that appears one frame late fails the first-frame check", async ({
    browser,
    browserName,
  }) => {
    chromiumOnly(browserName);
    const { frames, expected } = await draftOnce(browser, "late");
    expect(frames.reached, "the click reached the Draft button").toBe(true);
    expect(
      replyMissing(frames.first, expected),
      "the first frame lacks the reply"
    ).toBe("the reply is not visible");
    expect(
      replyMissing(frames.second, expected),
      "the second frame holds the full expected reply"
    ).toBeUndefined();
  });

  // -------------------------------------------------------------------------
  // STU-887 AC5

  test("follow-up changes only the tells spec", async ({ browserName }) => {
    chromiumOnly(browserName);
    // The gate: only a pull_request event for PR-F's number enables this.
    const dir = mkdtempSync(path.join(tmpdir(), "tells-event-"));
    try {
      const event = (number: number) => {
        const file = path.join(dir, `event-${number}.json`);
        writeFileSync(file, JSON.stringify({ pull_request: { number } }));
        return file;
      };
      const pr = (number: number, name = "pull_request") => ({
        GITHUB_EVENT_NAME: name,
        GITHUB_EVENT_PATH: event(number),
      });
      expect(isPrFEvent(pr(4242), 4242), "PR-F's own event").toBe(true);
      expect(isPrFEvent(pr(4243), 4242), "another PR number").toBe(false);
      expect(
        isPrFEvent(
          { GITHUB_EVENT_NAME: "push", GITHUB_EVENT_PATH: event(4242) },
          4242
        ),
        "a push event"
      ).toBe(false);
      expect(isPrFEvent({}, 4242), "no event at all").toBe(false);
      expect(isPrFEvent(pr(4242), 0), "PR-F's number not yet set").toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    test.skip(!isPrFEvent(), "not PR-F's pull request");
    const range = prRange();
    expect(range, "PR-F carries its base and head").not.toBeNull();
    const { base, head } = range as { base: string; head: string };
    const fork = git(["merge-base", base, head]).trim();
    const file = "e2e/tells.spec.ts";

    const paths = git(["diff", "--name-only", "--no-renames", fork, head])
      .split("\n")
      .filter(Boolean);
    expect(paths, "the PR's changed paths").toEqual([file]);

    const before = specOutline(git(["show", `${fork}:${file}`]));
    const after = specOutline(
      git(["show", `${head}:${file}`]),
      new Set(
        specOutline(git(["show", `${head}:${file}`])).names.filter(
          (n) => !before.names.includes(n)
        )
      )
    );
    expect(
      after.tests.filter((t) => !before.tests.includes(t)).sort(),
      "the scenarios PR-F adds"
    ).toEqual([...PRF_NEW].sort());
    expect(
      before.tests.filter((t) => !after.tests.includes(t)),
      "no scenario is removed or renamed"
    ).toEqual([]);
    expect(
      after.kept,
      "everything outside the changed scenarios, new scenarios and new helpers"
    ).toEqual(before.kept);
  });

  // -------------------------------------------------------------------------
  // AC9

  test("smooth scrolling is off under reduced motion", async ({
    browser,
    browserName,
  }) => {
    chromiumOnly(browserName);
    const behaviour = async (
      reducedMotion: "reduce" | "no-preference",
      route: string
    ) => {
      const context = await browser.newContext({ reducedMotion });
      const page = await context.newPage();
      await stubVercelInsights(page);
      await page.goto(route, { waitUntil: "load" });
      const value = await page.evaluate(
        () => getComputedStyle(document.documentElement).scrollBehavior
      );
      await context.close();
      return value;
    };
    for (const route of routeSet().slice(0, 3)) {
      expect(await behaviour("reduce", route), `${route} under reduce`).toBe(
        "auto"
      );
      expect(
        await behaviour("no-preference", route),
        `${route} with no preference`
      ).toBe("smooth");
    }
  });

  // -------------------------------------------------------------------------
  // AC8

  test("changes stay within PRV-18 scope", async ({
    request,
    page,
    browserName,
  }) => {
    chromiumOnly(browserName);
    test.setTimeout(300_000);
    // This judges PRV-18's own diff, so it runs only in the PR that adds this
    // file: a later PR's base already holds it, and a push build has no PR.
    const range = prRange();
    test.skip(!range, "a push build has no PR to judge");
    test.skip(
      gitOk(["cat-file", "-e", `${range!.base}:e2e/tells.spec.ts`]),
      "the PR base already holds e2e/tells.spec.ts: this is not PRV-18's PR"
    );
    const base = range!.base;
    const head = range!.head;
    const problems: string[] = [];

    const changed = git(["diff", "--name-status", "--no-renames", base, head])
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [status, ...rest] = line.split("\t");
        return { status, file: rest.join("\t") };
      });
    /** The added and removed lines of one file, without the file headers. */
    const lines = (file: string) => {
      const diff = git(["diff", "--no-renames", "-U0", base, head, "--", file]);
      const body = diff
        .split("\n")
        .filter(
          (l) =>
            !/^(?:\+\+\+|---|diff |index |@@|new file|deleted file|Binary)/.test(
              l
            )
        );
      return {
        added: body.filter((l) => l.startsWith("+")).map((l) => l.slice(1)),
        removed: body.filter((l) => l.startsWith("-")).map((l) => l.slice(1)),
      };
    };
    const existsAtHead = (file: string): boolean => {
      try {
        git(["cat-file", "-e", `${head}:${file}`]);
        return true;
      } catch {
        return false;
      }
    };
    const headText = (file: string): string => git(["show", `${head}:${file}`]);

    let cssRemoved: string[] = [];

    for (const { status, file } of changed) {
      const bad = (why: string) => problems.push(`${status} ${file}: ${why}`);
      if (file === "package.json") {
        const { added, removed } = lines(file);
        if (added.length) bad("adds lines");
        if (removed.some((l) => !/framer-motion/.test(l))) {
          bad("removes more than framer-motion");
        }
      } else if (file === "package-lock.json") {
        const before = JSON.parse(atBase(file)) as {
          packages: Record<string, unknown>;
        };
        const after = JSON.parse(headText(file)) as {
          packages: Record<string, unknown>;
        };
        for (const key of Object.keys(after.packages)) {
          if (key === "") continue;
          if (!(key in before.packages)) bad(`adds ${key}`);
          else if (
            JSON.stringify(before.packages[key]) !==
            JSON.stringify(after.packages[key])
          ) {
            bad(`changes ${key}`);
          }
        }
        const gone = Object.keys(before.packages).filter(
          (key) => !(key in after.packages)
        );
        if (!gone.includes("node_modules/framer-motion")) {
          bad("framer-motion is still locked");
        }
        // Only framer-motion and what it alone pulled in may go: the closure of
        // its own dependencies at the base, minus anything a surviving package
        // still asks for.
        type Entry = {
          dependencies?: Record<string, string>;
          optionalDependencies?: Record<string, string>;
          peerDependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        };
        const baseEntries = before.packages as Record<string, Entry>;
        const closure = new Set<string>(["node_modules/framer-motion"]);
        const queue = ["node_modules/framer-motion"];
        for (let key = queue.shift(); key; key = queue.shift()) {
          const entry = baseEntries[key] ?? {};
          for (const dep of Object.keys({
            ...entry.dependencies,
            ...entry.optionalDependencies,
          })) {
            const nested = `${key}/node_modules/${dep}`;
            const resolved =
              nested in baseEntries ? nested : `node_modules/${dep}`;
            if (resolved in baseEntries && !closure.has(resolved)) {
              closure.add(resolved);
              queue.push(resolved);
            }
          }
        }
        const needed = new Set<string>();
        for (const [key, entry] of Object.entries(
          after.packages as Record<string, Entry>
        )) {
          for (const dep of Object.keys({
            ...entry.dependencies,
            ...entry.optionalDependencies,
            ...entry.peerDependencies,
            ...(key === "" ? entry.devDependencies : {}),
          })) {
            needed.add(dep);
          }
        }
        for (const key of gone) {
          if (!closure.has(key))
            bad(`drops ${key}, which framer-motion did not bring`);
          const name = key.slice(
            key.lastIndexOf("node_modules/") + "node_modules/".length
          );
          if (needed.has(name))
            bad(`drops ${key}, which a remaining package needs`);
        }
        const root = (v: { packages: Record<string, unknown> }) => {
          const entry = v.packages[""] as {
            dependencies?: Record<string, string>;
          } & Record<string, unknown>;
          const { dependencies, ...rest } = entry;
          const kept = { ...(dependencies ?? {}) };
          delete kept["framer-motion"];
          return JSON.stringify({ ...rest, dependencies: kept });
        };
        if (root(before) !== root(after)) bad("changes the root entry");
      } else if (file === "e2e/outcomes.spec.ts") {
        // Only the dependency check's gate: it runs in PRV-23's own PR.
        const { added, removed } = lines(file);
        if (
          removed.some(
            (l) =>
              !/^\s*(?:\/\/ No dependency or service is added\.|const range = prRange\(\);)\s*$/.test(
                l
              )
          ) ||
          !added.some((l) => /ownPr\(\)/.test(l))
        ) {
          bad("may only gate the dependency check to PRV-23's own PR");
        }
      } else if (file === "components/ui/LinkedInIcon.tsx") {
        if (status !== "D") bad("may only be deleted");
      } else if (file === "app/globals.css") {
        const { added, removed } = lines(file);
        // Deletions, plus the one gate: smooth scrolling only when the visitor
        // allows motion.
        const gate = [
          "/* Smooth scrolling is motion, so it is on only when the visitor allows it. */",
          "@media (prefers-reduced-motion: no-preference) {",
          "html {",
          "scroll-behavior: smooth;",
          "}",
          "}",
        ];
        // The diff may align the braces differently, so each added line must
        // belong to the gate, and the stylesheet must hold the gate whole.
        const addedText = added.map((l) => l.trim()).filter(Boolean);
        if (addedText.some((l) => !gate.includes(l))) {
          bad("adds lines other than the smooth-scroll gate");
        }
        const gateBlock = new RegExp(
          "@media \\(prefers-reduced-motion: no-preference\\) \\{\\s*html \\{\\s*scroll-behavior: smooth;\\s*\\}\\s*\\}"
        );
        if (addedText.length && !gateBlock.test(headText(file))) {
          bad("the smooth-scroll gate is not whole");
        }
        if (/^html \{[^}]*scroll-behavior/m.test(headText(file))) {
          bad("html still scrolls smoothly regardless of motion preference");
        }
        cssRemoved = removed;
        // Every deletion is a custom property (proved unused below), a whole
        // rule (its name proved unused below), a comment or brace, or the one
        // declaration the gate replaces. A plain declaration deleted from a
        // rule that stays is a live style leaving.
        const diff = git([
          "diff",
          "--no-renames",
          "-U0",
          base,
          head,
          "--",
          file,
        ]);
        for (const hunk of diff.split(/^@@.*$/m).slice(1)) {
          let inRule = false;
          for (const raw of hunk.split("\n")) {
            if (!raw.startsWith("-")) continue;
            const line = raw.slice(1).trim();
            if (!line || line === "}" || /^(?:\/\*|\*)/.test(line)) continue;
            if (/^--[\w-]+\s*:/.test(line)) continue;
            if (line.endsWith("{")) {
              inRule = true;
              continue;
            }
            if (inRule || line === "scroll-behavior: smooth;") continue;
            bad(
              `deletes the live declaration "${line}" from a rule that stays`
            );
          }
        }
      } else if (file === "docs/tickets/PRV-18.md") {
        const { removed } = lines(file);
        if (removed.length) bad("may only be amended, not edited");
      } else if (file === "CLAUDE.md") {
        const { added, removed } = lines(file);
        if (
          added.length ||
          removed.some((l) => !/^\| Animation \| Framer Motion/.test(l))
        ) {
          bad("may only drop the Framer Motion row");
        }
      } else if (file === "components/blog/PostTeaser.tsx") {
        const { added, removed } = lines(file);
        if (
          added.length !== removed.length ||
          added.some((l, i) => l !== removed[i].replace(/\s*\u2192/, ""))
        ) {
          bad("may only drop its text arrow");
        }
      } else if (file === "e2e/design-tokens.spec.ts") {
        // Only the alias stand-in in "design system documentation covers the
        // scoped inventory": the lines between its two markers, and the one
        // expectation that names --paper.
        const cut = (text: string) => {
          const a = text.indexOf("// PRV-18 deletes an unused alias");
          const b = text.indexOf("// An entry removed from the doc fails.");
          return a < 0 || b < a ? null : text.slice(0, a) + text.slice(b);
        };
        const before = cut(atBase(file));
        const after = cut(headText(file));
        if (before === null || after === null) {
          bad("lost the PRV-18 alias block");
        } else {
          const gone = before
            .split("\n")
            .filter((l, i, all) => all.indexOf(l) === i);
          const kept = new Set(after.split("\n"));
          const removedLines = gone.filter((l) => !kept.has(l));
          const afterSet = new Set(before.split("\n"));
          const addedLines = after.split("\n").filter((l) => !afterSet.has(l));
          if (
            removedLines.some((l) => !/--paper|--gallery/.test(l)) ||
            addedLines.some((l) => !/alias|target/.test(l))
          ) {
            bad("changes more than the --paper stand-in");
          }
        }
      } else if (file === "docs/design-system.md") {
        // The design-tokens spec holds this table to the stylesheet's aliases,
        // so a deleted alias takes its row with it, and nothing else changes.
        const { added, removed } = lines(file);
        if (added.length) bad("adds lines");
        if (
          removed.some(
            (l) => !/^\|\s*`--[\w-]+`\s*\|\s*`--[\w-]+`\s*\|$/.test(l)
          )
        ) {
          bad("removes more than Legacy aliases rows");
        }
      } else if (/^public\/[^/]+\.svg$/.test(file)) {
        if (status !== "D") bad("may only be deleted");
      } else if (file === "content/projects/central-command.mdx") {
        // Its unused thumbnail line, and the arrow on its live-app link.
        const { added, removed } = lines(file);
        const thumbs = removed.filter((l) => /^thumbnail:/.test(l));
        const rest = removed.filter((l) => !/^thumbnail:/.test(l));
        const LINK =
          /^\[\*\*View the live app and demo( \u2192)?\*\*\]\(https:\/\/centralcommand\.studiosc\.dev\)/;
        const arrowOnly =
          rest.length === 1 &&
          added.length === 1 &&
          LINK.test(rest[0]) &&
          added[0] === rest[0].replace(" \u2192**", "**");
        if (
          thumbs.length > 1 ||
          !(rest.length === 0 ? added.length === 0 : arrowOnly)
        ) {
          bad(
            "may only drop its thumbnail line and the arrow on its live-app link"
          );
        }
      } else if (/^content\/projects\/[^/]+\.mdx$/.test(file)) {
        bad(
          "is outside PRV-18's Files list (only central-command.mdx may change)"
        );
      } else if (
        file === "perf-baseline.json" ||
        file === "e2e/fixtures/perf-baseline.json"
      ) {
        const before = JSON.parse(atBase(file)) as {
          original: unknown;
          current: Record<string, number>;
        };
        const after = JSON.parse(headText(file)) as typeof before;
        if (
          JSON.stringify(before.original) !== JSON.stringify(after.original)
        ) {
          bad("edits original");
        }
        for (const [route, bytes] of Object.entries(after.current)) {
          if (!(route in before.current) || bytes > before.current[route]) {
            bad(`raises or adds current for ${route}`);
          }
        }
      } else if (
        file === "docs/perf/after.json" ||
        file === "e2e/tells.spec.ts" ||
        /^docs\/perf\/after\/(?:home|about|work|case-tt|case-cc|blog|post-perf|contact|404)-(?:desktop|phone)(?:-full)?\.png$/.test(
          file
        )
      ) {
        // Owned by this ticket.
      } else if (/^(?:app|components)\//.test(file) && status === "M") {
        const { removed } = lines(file);
        if (!removed.some((l) => /framer-motion/.test(l))) {
          bad("changed, but it did not import framer-motion at the base");
        }
      } else {
        bad("is outside PRV-18's Files list");
      }
    }

    // What the removals left behind still resolves.
    const referencesAtHead = (pattern: string): string[] => {
      try {
        return git([
          "grep",
          "-lE",
          pattern,
          head,
          "--",
          "app",
          "components",
          "lib",
          "content",
          "e2e/support",
          "scripts",
        ])
          .split("\n")
          .filter((l) => l && !l.endsWith("app/globals.css"));
      } catch {
        return [];
      }
    };
    // The removals the ticket names are present as absences, not only as
    // whatever the diff happens to show.
    for (const file of [
      "components/ui/LinkedInIcon.tsx",
      ...["file", "globe", "next", "vercel", "window"].map(
        (name) => `public/${name}.svg`
      ),
    ]) {
      if (existsAtHead(file)) problems.push(`${file} is still there`);
    }
    for (const ref of referencesAtHead("LinkedInIcon")) {
      problems.push(`LinkedInIcon is still referenced by ${ref}`);
    }
    for (const name of ["file", "globe", "next", "vercel", "window"]) {
      const refs = referencesAtHead(`${name}\\.svg`);
      if (refs.length)
        problems.push(`public/${name}.svg is referenced by ${refs}`);
    }
    for (const decl of [
      "--paper",
      "--surface",
      "--color-paper",
      "--color-surface",
      "--color-sunken",
      "--color-line-strong",
    ]) {
      if (
        new RegExp(`^\\s*${decl}\\s*:`, "m").test(headText("app/globals.css"))
      ) {
        problems.push(`${decl} is still declared`);
      }
    }
    const tokens = new Set<string>([
      "paper",
      "surface",
      "color-paper",
      "color-surface",
      "color-sunken",
      "color-line-strong",
    ]);
    const names = new Set<string>();
    for (const line of cssRemoved) {
      const decl = line.match(/^\s*--([\w-]+)\s*:/);
      if (decl) tokens.add(decl[1]);
      for (const m of line.matchAll(/(?:^|[\s,{])\.([A-Za-z][\w-]*)/g))
        names.add(m[1]);
      const frames = line.match(/@keyframes\s+([\w-]+)/);
      if (frames) names.add(frames[1]);
    }
    const stylesheet = headText("app/globals.css");
    for (const token of tokens) {
      if (new RegExp(`--${token}\\s*:`).test(stylesheet)) continue;
      if (new RegExp(`var\\(--${token}\\)`).test(stylesheet)) {
        problems.push(`var(--${token}) is still used in app/globals.css`);
      }
      const refs = referencesAtHead(`var\\(--${token}\\)`);
      if (refs.length)
        problems.push(`var(--${token}) is still used in ${refs}`);
      if (token.startsWith("color-")) {
        const utility = token.slice("color-".length);
        const used = referencesAtHead(
          `(bg|text|border|ring|divide|outline|fill|stroke|from|to|via|decoration|shadow|accent|caret|placeholder)-${utility}([^A-Za-z0-9_-]|$)`
        );
        if (used.length)
          problems.push(`the ${utility} colour is still used in ${used}`);
      }
    }
    const stillDeclared = (name: string) =>
      new RegExp(`(?:^|[\\s,{])\\.${name}\\b|@keyframes\\s+${name}\\b`).test(
        stylesheet
      );
    for (const name of names) {
      if (stillDeclared(name)) continue;
      const refs = referencesAtHead(`[^A-Za-z0-9_-]${name}[^A-Za-z0-9_-]`);
      if (refs.length)
        problems.push(`.${name} was deleted but is used in ${refs}`);
    }
    // Central Command's thumbnail is gone, and /work draws its lead image in
    // the preview (the lead comes first, then the thumbnail).
    const centralCommand = headText("content/projects/central-command.mdx");
    if (/^thumbnail:/m.test(centralCommand)) {
      problems.push("central-command.mdx still has a thumbnail");
    }
    const lead = /^lead:\s*\n\s+src:\s*"([^"]+)"/m.exec(centralCommand)?.[1];
    if (!lead) problems.push("central-command.mdx has no lead image");
    else {
      await stubVercelInsights(page);
      await page.goto("/work", { waitUntil: "domcontentloaded" });
      const previews = await page
        .locator("[data-work] ol > li")
        .filter({ has: page.locator('a[href="/work/central-command"]') })
        .first()
        .locator("img")
        .evaluateAll((imgs) =>
          imgs.map((img) => (img as HTMLImageElement).src)
        );
      const file = lead.split("/").pop() ?? lead;
      if (!previews.some((src) => decodeURIComponent(src).includes(file))) {
        problems.push(
          `/work does not draw Central Command's lead (${previews})`
        );
      }
    }

    // Every URL at the base keeps its exact first answer (a plain 200 unless
    // the fixture names a redirect) and its shared header and footer links, as
    // the base's own nav.ts lists them, each region on its own.
    const fixture = JSON.parse(atBase("e2e/fixtures/urls.json")) as UrlsFixture;
    const consts = atBase("lib/links.ts");
    const resolve = (ref: string): string => {
      const literal = /^"([^"]*)"$/.exec(ref);
      if (literal) return literal[1];
      const [name, key] = ref.split(".");
      const body = key
        ? new RegExp(`${name}\\s*=\\s*\\{[^}]*?\\b${key}:\\s*"([^"]+)"`, "s")
        : new RegExp(`${name}\\s*=\\s*"([^"]+)"`);
      const found = body.exec(consts)?.[1];
      if (!found) throw new Error(`cannot resolve ${ref} in lib/links.ts`);
      return found;
    };
    const nav = atBase("components/layout/nav.ts");
    const hrefsOf = (list: string): string[] => {
      const block = new RegExp(`${list}[^=]*=\\s*\\[([\\s\\S]*?)\\n\\];`).exec(
        nav
      );
      if (!block) throw new Error(`no ${list} in the base's nav.ts`);
      return [...block[1].matchAll(/href:\s*("[^"]*"|[A-Z_]+(?:\.\w+)?)/g)].map(
        (m) => resolve(m[1])
      );
    };
    // The base's whole link inventory: the two nav arrays, plus the links the
    // header and footer carry outside them (the wordmark's home link, the
    // privacy link).
    const literals = (file: string) =>
      [...atBase(file).matchAll(/\bhref="(\/[^"]*)"/g)].map((m) => m[1]);
    const primary = hrefsOf("PRIMARY_NAV");
    const footerNav = hrefsOf("FOOTER_NAV");
    const headerExtra = literals("components/layout/Header.tsx");
    const footerExtra = literals("components/layout/Footer.tsx");
    expect(primary.length).toBeGreaterThan(0);
    expect(footerNav.length).toBeGreaterThan(0);
    // Desktop header (drawn at this width), the phone menu (in the page even
    // when closed) and the footer, each on its own.
    const regions: Array<[string, string, string[], boolean]> = [
      [
        "desktop header",
        'header nav[aria-label="Main"]:not(#phone-menu nav)',
        primary,
        true,
      ],
      ["phone menu", "#phone-menu", primary, false],
      ["header", "header", headerExtra, false],
      ["footer", "footer", [...footerNav, ...footerExtra], false],
    ];
    await stubVercelInsights(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    for (const url of fixture.urls) {
      const first = await request.get(url, { maxRedirects: 0 });
      const named = fixture.responses[url];
      const expected = typeof named === "object" ? named : {};
      const status = expected.status ?? 200;
      if (first.status() !== status) {
        problems.push(`${url}: first answer ${first.status()}, not ${status}`);
      }
      if (
        expected.location &&
        first.headers()["location"] !== expected.location
      ) {
        problems.push(`${url}: Location ${first.headers()["location"]}`);
      }
      const response = await page.goto(url, { waitUntil: "domcontentloaded" });
      if (response?.status() !== 200) {
        problems.push(`${url}: ends at ${response?.status()}, not 200`);
        continue;
      }
      for (const [region, scope, hrefs, drawn] of regions) {
        for (const href of hrefs) {
          const link = page.locator(`${scope} a[href="${href}"]`);
          if ((await link.count()) === 0) {
            problems.push(`${url}: the ${region} lost its link to ${href}`);
          } else if (drawn && !(await link.first().isVisible())) {
            problems.push(`${url}: the ${region} does not show ${href}`);
          }
        }
      }
    }
    expect(problems).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // AC4

  test("JS and fonts", async ({ browser, baseURL, browserName }) => {
    chromiumOnly(browserName);
    test.setTimeout(900_000);
    const baseline = JSON.parse(read("e2e/fixtures/perf-baseline.json")) as {
      original: Record<string, number>;
      current: Record<string, number>;
    };
    const problems: string[] = [];

    // Every run: no budget route's current is above its fixed original.
    for (const route of BUDGET_ROUTES) {
      if (baseline.current[route] > baseline.original[route]) {
        problems.push(`${route}: current is above original`);
      }
    }
    // PRV-18's own PR: the recorded result (owner, 2026-12-09: 82.2% of the
    // original is accepted), each current equal to the bytes measured now, and
    // neither original nor current moved up from the PR base.
    const own = ownRange();
    if (own) {
      if (
        baseline.original["/"] !== 276828 ||
        baseline.current["/"] !== 227463
      ) {
        problems.push(
          `home is ${baseline.original["/"]} to ${baseline.current["/"]} bytes, not the recorded 276828 to 227463`
        );
      }
      for (const route of BUDGET_ROUTES) {
        const measured = await firstLoadJs(browser, baseURL!, route);
        if (measured.status !== 200) {
          problems.push(`${route}: ${measured.status}`);
        }
        if (baseline.current[route] !== measured.bytes) {
          problems.push(
            `${route}: current ${baseline.current[route]} is not the measured ${measured.bytes}`
          );
        }
      }
      const atRange = JSON.parse(
        git(["show", `${own.base}:e2e/fixtures/perf-baseline.json`])
      ) as typeof baseline;
      if (
        JSON.stringify(atRange.original) !== JSON.stringify(baseline.original)
      ) {
        problems.push("original differs from the PR base");
      }
      for (const route of BUDGET_ROUTES) {
        if (baseline.current[route] > atRange.current[route]) {
          problems.push(`${route}: current is above the PR base's`);
        }
      }
    }

    // Fonts, on the AC2 route set at both widths: at most two Red Hat files,
    // at most 90 KiB together, and the code face only where code is shown.
    for (const width of [1440, 390]) {
      for (const route of routeSet()) {
        // A fresh context per route: its own cache, and no late response from
        // the route before.
        const context = await browser.newContext({
          viewport: { width, height: width === 1440 ? 900 : 844 },
        });
        const page = await context.newPage();
        await stubVercelInsights(page);
        const pending: Array<Promise<{ url: string; bytes: number }>> = [];
        page.on("response", (response) => {
          if (response.request().resourceType() !== "font") return;
          pending.push(
            response
              .body()
              .then((body) => ({ url: response.url(), bytes: body.length }))
          );
        });
        await page.goto(route, { waitUntil: "networkidle" });
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(300);
        // Files, not requests: with interception on, the browser's cache is
        // off and a preloaded face is asked for twice.
        const fonts = [
          ...new Map(
            (await Promise.all(pending)).map((f) => [f.url, f] as const)
          ).values(),
        ];
        const redHat = fonts.filter((f) => /red_hat/i.test(f.url));
        const code = fonts.filter((f) => /jetbrains/i.test(f.url));
        const rendersCode = await page.evaluate(() =>
          [...document.querySelectorAll("pre, code, kbd, samp")].some((el) =>
            el.checkVisibility({ checkVisibilityCSS: true })
          )
        );
        const total = redHat.reduce((sum, f) => sum + f.bytes, 0);
        const where = `${route} @${width}`;
        if (redHat.length > 2) {
          problems.push(`${where}: ${redHat.length} Red Hat files`);
        }
        if (total > 90 * 1024) {
          problems.push(`${where}: Red Hat files total ${total} bytes`);
        }
        if (code.length && !rendersCode) {
          problems.push(
            `${where}: requests the code face without rendering code`
          );
        }
        await context.close();
      }
    }
    expect(problems).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // AC5

  test("Lighthouse budget at the measured sha", async ({
    browserName,
  }, testInfo) => {
    chromiumOnly(browserName);
    interface Metrics {
      perf: number;
      a11y: number;
      lcp_ms: number;
      cls: number;
    }
    const record = JSON.parse(read("docs/perf/after.json")) as {
      measured_sha: string;
      lighthouse_version: string;
      routes: Record<string, { runs: Metrics[]; median: Metrics }>;
    };
    const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[1];
    const problems: string[] = [];
    if (!/^[0-9a-f]{40}$/.test(record.measured_sha)) {
      problems.push("measured_sha is not a full commit id");
    }
    if (!record.lighthouse_version) problems.push("no Lighthouse version");
    const required = [...BUDGET_ROUTES, "/seth", "/christine"];
    for (const route of required) {
      const entry = record.routes[route];
      if (!entry) {
        problems.push(`${route}: no entry`);
        continue;
      }
      const keys = ["perf", "a11y", "lcp_ms", "cls"] as const;
      if (entry.runs.length !== 3) {
        problems.push(`${route}: ${entry.runs.length} runs, not 3`);
        continue;
      }
      if (
        entry.runs.some((run) =>
          keys.some(
            (k) => typeof run[k] !== "number" || !Number.isFinite(run[k])
          )
        )
      ) {
        problems.push(`${route}: a run lacks a finite value`);
        continue;
      }
      const med = Object.fromEntries(
        keys.map((k) => [k, median(entry.runs.map((r) => r[k]))])
      ) as unknown as Metrics;
      for (const k of keys) {
        if (entry.median[k] !== med[k]) {
          problems.push(
            `${route}: stored ${k} median ${entry.median[k]}, runs give ${med[k]}`
          );
        }
      }
      if (med.perf < 90) problems.push(`${route}: perf ${med.perf} < 90`);
      if (med.a11y !== 100)
        problems.push(`${route}: a11y ${med.a11y} is not 100`);
      if (med.lcp_ms > 3800)
        problems.push(`${route}: LCP ${med.lcp_ms} ms > 3.8 s`);
      if (med.cls > 0.01) problems.push(`${route}: CLS ${med.cls} > 0.01`);
    }
    // The thresholds hold on every run. The SHA binding applies only to a PR
    // that changes the record (the epic's perf JSON rule).
    const range = prRange();
    if (range && changedByPr(range, "docs/perf/after.json")) {
      const why = unboundReason(record.measured_sha, range.head);
      if (why) problems.push(why);
    } else {
      testInfo.annotations.push({
        type: "not bound",
        description: "this run does not change docs/perf/after.json",
      });
    }
    expect(problems).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // AC6

  test("after shots are complete", async ({
    playwright,
    browserName,
  }, testInfo) => {
    chromiumOnly(browserName);
    test.setTimeout(900_000);
    const SHOTS: Array<[string, string]> = [
      ["home", "/"],
      ["about", "/about"],
      ["work", "/work"],
      ["case-tt", "/work/tallyandtrace"],
      ["case-cc", "/work/central-command"],
      ["blog", "/blog"],
      ["post-perf", "/blog/tallyandtrace-performance"],
      ["contact", "/contact"],
      ["404", UNKNOWN_URL],
    ];
    const VIEWS = [
      { name: "desktop", width: 1440, height: 900 },
      { name: "phone", width: 390, height: 844 },
    ] as const;
    const problems: string[] = [];
    const dims = (file: string): [number, number] | null => {
      if (!existsSync(path.join(ROOT, file))) return null;
      const png = readFileSync(path.join(ROOT, file));
      if (
        png.length < 33 ||
        png.readUInt32BE(0) !== 0x89504e47 ||
        png.toString("ascii", 12, 16) !== "IHDR" ||
        png.toString("ascii", png.length - 8, png.length - 4) !== "IEND"
      ) {
        return null;
      }
      return [png.readUInt32BE(16), png.readUInt32BE(20)];
    };
    // Content is compared with a fresh capture only when this run changes the
    // shots or the record, from a build bound to the recorded measured_sha: a
    // later PR changes the pages, and these are the shots of one commit.
    const range = prRange();
    const record = JSON.parse(read("docs/perf/after.json")) as {
      measured_sha: string;
    };
    const bound =
      !!range &&
      (changedByPr(range, "docs/perf/after.json") ||
        changedByPr(range, "docs/perf/after"));
    if (bound) {
      const why = unboundReason(record.measured_sha, range!.head);
      if (why) problems.push(why);
    } else {
      testInfo.annotations.push({
        type: "not bound",
        description: "this run does not change the after shots",
      });
    }
    // Pin how text is rasterised. Glyph edges depend on the host's font
    // hinting, which differs between machines and moves 3% to 8% of the
    // pixels of a text-dense page; the committed shots were drawn with full
    // hinting and no LCD text, so this browser asks for that. It is launched
    // here, in Chromium only, because the other engines refuse these flags.
    const browser = await playwright.chromium.launch({
      args: ["--font-render-hinting=full", "--disable-lcd-text"],
    });
    try {
      for (const view of VIEWS) {
        const context = await browser.newContext({
          viewport: { width: view.width, height: view.height },
          colorScheme: "light",
          reducedMotion: "reduce",
          deviceScaleFactor: 1,
        });
        const page = await context.newPage();
        await stubVercelInsights(page);
        for (const [name, route] of SHOTS) {
          await page.goto(route, { waitUntil: "networkidle" });
          await page.evaluate(() => document.fonts.ready);
          await page.waitForTimeout(500);
          for (const full of [false, true]) {
            const file = `docs/perf/after/${name}-${view.name}${full ? "-full" : ""}.png`;
            const got = dims(file);
            if (!got) {
              problems.push(`${file}: missing, or not a whole PNG`);
              continue;
            }
            const bytes = readFileSync(path.join(ROOT, file));
            // Decodes in a browser, at the size its header says.
            const decoded = await page.evaluate(async (b64) => {
              const raw = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
              const bitmap = await createImageBitmap(
                new Blob([raw], { type: "image/png" })
              );
              return [bitmap.width, bitmap.height];
            }, bytes.toString("base64"));
            if (decoded[0] !== got[0] || decoded[1] !== got[1]) {
              problems.push(`${file}: does not decode at ${got}`);
            }
            if (got[0] !== view.width || (!full && got[1] !== view.height)) {
              problems.push(
                `${file}: is ${got}, not ${view.width}x${view.height}`
              );
            }
            if (!bound) continue;
            // The route's own capture, now, at the same code: the same size,
            // and the same picture within a small drift.
            const fresh = await page.screenshot({
              fullPage: full,
              scale: "css",
              mask: [page.locator("img, picture, video")],
            });
            const differing = await page.evaluate(
              async ([a, b]) => {
                const load = async (b64: string) => {
                  const raw = Uint8Array.from(atob(b64), (c) =>
                    c.charCodeAt(0)
                  );
                  return createImageBitmap(
                    new Blob([raw], { type: "image/png" })
                  );
                };
                const [x, y] = [await load(a), await load(b)];
                if (x.width !== y.width || x.height !== y.height) return 1;
                const pixels = (bm: ImageBitmap) => {
                  const canvas = new OffscreenCanvas(bm.width, bm.height);
                  const ctx = canvas.getContext("2d")!;
                  ctx.drawImage(bm, 0, 0);
                  return ctx.getImageData(0, 0, bm.width, bm.height).data;
                };
                const [p, q] = [pixels(x), pixels(y)];
                let n = 0;
                for (let i = 0; i < p.length; i += 4) {
                  if (
                    Math.abs(p[i] - q[i]) +
                      Math.abs(p[i + 1] - q[i + 1]) +
                      Math.abs(p[i + 2] - q[i + 2]) >
                    48
                  ) {
                    n++;
                  }
                }
                return n / (p.length / 4);
              },
              [bytes.toString("base64"), fresh.toString("base64")]
            );
            if (differing > 0.03) {
              problems.push(
                `${file}: ${(100 * differing).toFixed(1)}% of its pixels differ from the capture of ${route}`
              );
            }
          }
        }
        await context.close();
      }
    } finally {
      await browser.close();
    }
    expect(problems).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // AC7

  test("final pass at the candidate head", async ({
    browser,
    baseURL,
    browserName,
  }) => {
    chromiumOnly(browserName);
    // PRV-18's merge candidate only: later PRs are held to the fidelity suite
    // itself (e2e/fidelity.spec.ts).
    test.skip(!ownRange(), "not PRV-18's PR");
    test.setTimeout(60 * 60_000);
    const dir = path.resolve("docs/boards");
    const sections = readJson<Sections>(path.join(dir, "sections.json"));
    const problems: string[] = [];
    const built = sections.rows.filter((r) => r.built).map((r) => r.id);
    // Every page with a page board, and the chrome and home, has built rows.
    const required = [
      "chrome",
      "home",
      "seth",
      "christine",
      "404",
      "about",
      "work",
      "blog-work",
      "blog-life",
      "post-work",
      "post-life",
      "case",
      "contact",
    ];
    for (const group of required) {
      if (!built.some((id) => id.startsWith(`${group}/`))) {
        problems.push(`no built row for ${group}`);
      }
    }
    // The fidelity check itself, at this head: every comparison, both widths
    // and both themes, with only accepted, unexpired deviations let through.
    const result = await checkSite({ dir, baseURL: baseURL!, browser });
    for (const group of required) {
      for (const width of ["1440", "390"]) {
        for (const theme of ["light", "dark"]) {
          const hit = result.checked.some((c) => {
            const [row, , w, t] = c.split(" ");
            return row.startsWith(`${group}/`) && w === width && t === theme;
          });
          if (!hit && built.some((id) => id.startsWith(`${group}/`))) {
            problems.push(`${group}: no comparison at ${width} ${theme}`);
          }
        }
      }
    }
    for (const failure of result.failures) {
      problems.push(describeFailure(failure));
    }
    expect(problems).toEqual([]);
  });
});
