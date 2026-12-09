import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import type { Locator } from "@playwright/test";
import { expect } from "@playwright/test";
import { test } from "./support/test";
import { detectCards } from "./support/cards";
import { baseSha, git, headSha, ROOT } from "./support/git";
import { stubVercelInsights } from "./support/page";
import { STATUSES, STATUS_KEYS } from "../lib/statuses";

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

function chromiumOnly(name: string): void {
  test.skip(name !== "chromium", "PRV-18's scans run in Chromium only");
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
        await page.goto(route, { waitUntil: "load" });
        const found = await page.evaluate(
          ({ statusWords, statusKeys }) => {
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
            const keys = new Set<string>(statusKeys);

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

            // Rows: list items, table rows and ARIA rows. The credit lines, the
            // Open-to lines and the post header's date and project line are board
            // copy, so those spans are taken out before the row is read.
            const BOARD_COPY = [
              /(?:Being built|Built) by\s+\S+\s+·\s+(?:Tested by\s+)?\S+/g,
              /Open to[^\n]*/g,
              /[A-Z][a-z]+ \d{1,2}, \d{4}\s+·\s+[^\n]*/g,
            ];
            for (const row of document.querySelectorAll(
              'li, tr, [role="row"], [role="listitem"]'
            )) {
              if (inProse(row) || !seen(row)) continue;
              let rowText = (row as HTMLElement).innerText;
              for (const copy of BOARD_COPY)
                rowText = rowText.replace(copy, "");
              if (/\s·\s/.test(rowText)) {
                out.dots.push(rowText.replace(/\s+/g, " ").trim().slice(0, 70));
              }
            }

            // Every rendered status is one of the fixed words. A status is an
            // element that says so (data-status) or the case header's "Status"
            // fact.
            // A row or plate may carry data-status for the whole project: its key
            // must be in the set, and the word is read only from an element that
            // holds nothing but the word.
            const statusNodes: Array<[string, string]> = [];
            for (const el of document.querySelectorAll("[data-status]")) {
              if (inProse(el) || !seen(el)) continue;
              const key = el.getAttribute("data-status") ?? "";
              if (!keys.has(key)) out.statuses.push(`unknown key ${key}`);
              if (el.children.length === 0) {
                statusNodes.push([(el.textContent ?? "").trim(), key]);
              }
            }
            for (const dt of document.querySelectorAll("dt")) {
              if ((dt.textContent ?? "").trim() !== "Status") continue;
              const dd = dt.nextElementSibling;
              if (dd && !inProse(dd) && seen(dd)) {
                statusNodes.push([(dd.textContent ?? "").trim(), ""]);
              }
            }
            for (const [label, key] of statusNodes) {
              if (!words.has(label.toLowerCase())) {
                out.statuses.push(`"${label}" ${key}`.trim());
              }
            }
            return out;
          },
          { statusWords: allowed, statusKeys: [...STATUS_KEYS] }
        );

        // Cards inside an article's prose are not scanned: take it out of layout.
        await page.addStyleTag({
          content: ".prose { display: none !important }",
        });
        const cards = await detectCards(page);
        for (const [rule, list] of Object.entries(found)) {
          for (const item of list) problems.push(`${where}: ${rule}: ${item}`);
        }
        for (const grid of cards.grids) {
          // Holly's pile is prints stacked on one another, not tiles in a grid.
          if (grid.cards.every((card) => /^img\.absolute\b/.test(card)))
            continue;
          problems.push(
            `${where}: card grid: ${grid.count} cards in ${grid.parent}: ${grid.cards.join("; ")}`
          );
        }
      }
      await context.close();
    }
    expect(problems).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // AC3

  test("reduced motion everywhere", async ({ browser, browserName }) => {
    chromiumOnly(browserName);
    test.setTimeout(1_200_000);
    const routes = routeSet();
    const problems: string[] = [];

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
      });
      const page = await context.newPage();
      await stubVercelInsights(page);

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

      /** One moment: what started, and whether the end state was there at once. */
      const observe = async (
        where: string,
        settle: number,
        action: () => Promise<void>
      ): Promise<void> => {
        await drain();
        await action();
        const early = await frames();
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
          earlyLoad.length === lateLoad.length &&
          earlyLoad.some((s, i) => s !== lateLoad[i])
        ) {
          problems.push(
            `${where} (load): the final state was not there at once`
          );
        }

        // Theme switch, both directions.
        const toggle = page.getByRole("button", {
          name: /^Switch to the (light|dark) theme$/,
        });
        for (const direction of ["first", "back"]) {
          if ((await visible(toggle).count()) === 0) break;
          await observe(`${where} (theme ${direction})`, 800, () =>
            click(toggle)
          );
        }

        // The Range: its tabs, then Previous and Next plate, and whatever
        // demo each plate carries.
        const tabs = page.getByRole("group", { name: "Choose a category" });
        if ((await visible(tabs).count()) > 0) {
          const chips = visible(tabs).first().getByRole("button");
          const count = await chips.count();
          for (let i = 0; i < count; i++) {
            const chip = visible(tabs).first().getByRole("button").nth(i);
            const name = (await chip.textContent())?.trim() ?? `tab ${i}`;
            await observe(`${where} (tab ${name})`, 1000, () =>
              chip.click({ timeout: 5000 })
            );
            const demos: Array<[string, RegExp]> = [
              ["draft", /^Draft (a reply|again)$/],
              ["pause", /^Pause$/],
              ["play", /^Play$/],
            ];
            for (const [label, pattern] of demos) {
              const button = page.getByRole("button", { name: pattern });
              if ((await visible(button).count()) > 0) {
                await observe(`${where} (${name}: ${label})`, 1000, () =>
                  click(button)
                );
              }
            }
          }
          for (const label of ["Next plate", "Previous plate"]) {
            const step = page.getByRole("button", { name: label, exact: true });
            if ((await visible(step).count()) > 0) {
              await observe(`${where} (${label})`, 1000, () => click(step));
            }
          }
        }

        // Gallery controls: previous, next and a thumbnail.
        for (const label of ["Next photo", "Previous photo"]) {
          const control = page.getByRole("button", {
            name: label,
            exact: true,
          });
          if ((await visible(control).count()) > 0) {
            await observe(`${where} (${label})`, 800, () => click(control));
          }
        }
        const thumb = page.getByRole("button", { name: /^Photo 2 of \d+$/ });
        if ((await visible(thumb).count()) > 0) {
          await observe(`${where} (Gallery thumbnail)`, 800, () =>
            click(thumb)
          );
        }

        // Holly's pile: next, back and a treat.
        for (const name of [
          "Next photo of Holly",
          "Previous photo of Holly",
          "Give Holly a treat",
        ]) {
          const control = page.getByRole("button", { name, exact: true });
          if ((await visible(control).count()) > 0) {
            await observe(`${where} (${name})`, 1000, () => click(control));
          }
        }
      }
      await context.close();
    }
    expect(problems).toEqual([]);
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
    const base = baseSha();
    const head = headSha();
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

    const deletedSvgs: string[] = [];
    const removedProjectThumbs: string[] = [];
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
        else deletedSvgs.push(file);
      } else if (/^content\/projects\/[^/]+\.mdx$/.test(file)) {
        const { added, removed } = lines(file);
        // Dropped: its thumbnail line, and the arrow on a link's words.
        const thumbs = removed.filter((l) => /^thumbnail:/.test(l));
        const rest = removed.filter((l) => !/^thumbnail:/.test(l));
        const arrowsOnly =
          added.length === rest.length &&
          added.every(
            (l, i) => l === rest[i].replace(/\s*\u2192(?=\*\*|\s*$)/, "")
          );
        if (!arrowsOnly) bad("may only drop its thumbnail line or an arrow");
        else if (thumbs.length) removedProjectThumbs.push(file);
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
    if (existsAtHead("components/ui/LinkedInIcon.tsx")) {
      // Not removed (yet): nothing to prove.
    } else {
      expect(referencesAtHead("LinkedInIcon")).toEqual([]);
    }
    for (const svg of deletedSvgs) {
      const refs = referencesAtHead(path.basename(svg).replace(".", "\\."));
      if (refs.length) problems.push(`${svg} is still referenced by ${refs}`);
    }
    const tokens = new Set<string>();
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
    // Every thumbnail /work can select stays: a project's thumbnail may go
    // only when its lead image always wins over it.
    for (const file of removedProjectThumbs) {
      if (!/^lead:/m.test(headText(file))) {
        problems.push(`${file} lost its thumbnail but has no lead image`);
      }
    }

    // Every URL at the base keeps its status and its shared navigation.
    const fixture = JSON.parse(atBase("e2e/fixtures/urls.json")) as UrlsFixture;
    const nav = atBase("components/layout/nav.ts");
    const navLinks = [...nav.matchAll(/href:\s*"(\/[^"]*)"/g)].map((m) => m[1]);
    expect(navLinks.length).toBeGreaterThan(0);
    await stubVercelInsights(page);
    for (const url of fixture.urls) {
      const first = await request.get(url, { maxRedirects: 0 });
      const expected = fixture.responses[url];
      if (expected && typeof expected === "object" && expected.status) {
        if (first.status() !== expected.status) {
          problems.push(
            `${url}: first answer ${first.status()}, not ${expected.status}`
          );
        }
        if (
          expected.location &&
          first.headers()["location"] !== expected.location
        ) {
          problems.push(`${url}: Location ${first.headers()["location"]}`);
        }
      } else if (![200, 301, 302, 307, 308].includes(first.status())) {
        problems.push(`${url}: answers ${first.status()}`);
      }
      const response = await page.goto(url, { waitUntil: "domcontentloaded" });
      if (response?.status() !== 200) {
        problems.push(`${url}: ends at ${response?.status()}, not 200`);
        continue;
      }
      for (const href of navLinks) {
        if ((await page.locator(`a[href="${href}"]`).count()) === 0) {
          problems.push(`${url}: lost the shared link to ${href}`);
        }
      }
    }
    expect(problems).toEqual([]);
  });
});
