import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  expect,
  type Browser,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { test } from "./support/test";
import { PEOPLE } from "../content/people";
import { STATUSES } from "../lib/statuses";
import { checkSite } from "../scripts/boards/check";
import { describe as describeFailure } from "../scripts/boards/compare";
import { stateName, type Sections } from "../scripts/boards/model";
import { rowStates } from "../scripts/boards/plan";
import { git, prRange, ROOT, type PrRange } from "./support/git";
import { stubVercelInsights } from "./support/page";

/**
 * PRV-10: /seth and /christine, each person's own page, and the shared
 * Gallery on them. Boards: range-profile-seth-desktop and
 * range-profile-christine-desktop (1440), pages-seth-phone and
 * pages-christine-phone (390). The committed boards are the expectation: each
 * page is compared with its board's own markup, so a copy or destination that
 * changes on a board changes here.
 */

const SIZES = {
  1440: { width: 1440, height: 900 },
  390: { width: 390, height: 844 },
} as const;
type Width = keyof typeof SIZES;
const WIDTHS = [1440, 390] as const;
const PERSONS = ["seth", "christine"] as const;
type Person = (typeof PERSONS)[number];

const BOARD_FILE: Record<Person, Record<Width, string>> = {
  seth: {
    1440: "range-profile-seth-desktop.dc.html",
    390: "pages-seth-phone.dc.html",
  },
  christine: {
    1440: "range-profile-christine-desktop.dc.html",
    390: "pages-christine-phone.dc.html",
  },
};

const SPEC_FILE = "e2e/profiles.spec.ts";
const MANIFEST = "scripts/photos/manifest.json";
const NO_PR = "a CI build without PR_HEAD_SHA (a push) has no PR to judge";

const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");

function chromiumOnly(testInfo: TestInfo) {
  test.skip(
    testInfo.project.name !== "chromium",
    "the profiles are checked once, in Chromium, at the two board widths"
  );
  // Each scenario loads several pages at two widths; a loaded host is slower.
  test.setTimeout(180_000);
}

async function open(page: Page, route: string, width: Width) {
  await page.setViewportSize(SIZES[width]);
  await stubVercelInsights(page);
  const response = await page.goto(route, { waitUntil: "load" });
  // Ready means the page's main landmark is showing and the fonts are in. Not
  // network silence: Next's link prefetches can stay pending on any page.
  await page.locator("main").first().waitFor({ state: "visible" });
  await page.evaluate(() => document.fonts.ready);
  return response;
}

// ---------------------------------------------------------------------------
// What a page says, read the same way from a board and from the built site.

interface Rows {
  title: string;
  titleHref: string | null;
  paragraphs: string[];
  links: [string, string | null][];
  details: [string, string][];
}

interface Snapshot {
  h1Count: number;
  h1: string;
  intro: string[];
  headerLinks: [string, string | null][];
  photoAlt: string | null;
  headings: string[];
  work: Rows[] | null;
  clients: Rows[] | null;
  highlights: Rows[] | null;
  highlightsTail: { text: string; links: [string, string | null][] }[];
  skills: [string, string][];
  other: {
    label: string | null;
    imgAlt: string | null;
    caption: string;
    closing: string;
    closingLinks: [string, string | null][];
  } | null;
}

/** Runs in the page: the board's markup and the site's markup read alike. */
const snapshot = (): Snapshot => {
  const txt = (e: Element | null | undefined) =>
    (e?.textContent ?? "").replace(/\s+/g, " ").trim();
  const links = (root: Element): [string, string | null][] =>
    [...root.querySelectorAll("a[href]")].map((a) => [
      txt(a),
      a.getAttribute("href"),
    ]);
  const rowsOf = (selector: string): Rows[] | null => {
    const section = document.querySelector(selector);
    if (!section) return null;
    return [...section.querySelectorAll("ol > li")].map((li) => ({
      title: txt(li.querySelector("h3")),
      titleHref: li.querySelector("h3 a")?.getAttribute("href") ?? null,
      paragraphs: [...li.querySelectorAll("p")].map(txt),
      links: links(li),
      details: [...li.querySelectorAll("dl dt")].map(
        (dt) => [txt(dt), txt(dt.nextElementSibling)] as [string, string]
      ),
    }));
  };
  const title = document.querySelector(
    'section[aria-labelledby="person-name"]'
  )!;
  const hl = document.querySelector('section[aria-labelledby="hl-title"]')!;
  const other = document.querySelector("section[aria-label]");
  const closing = other?.querySelector("p") ?? null;
  return {
    h1Count: document.querySelectorAll("h1").length,
    h1: txt(document.querySelector("h1")),
    intro: [...title.querySelectorAll("p")].map(txt),
    headerLinks: links(title),
    photoAlt: title.querySelector("img")?.getAttribute("alt") ?? null,
    headings: [...document.querySelectorAll("main h2")].map(txt),
    work: rowsOf('section[aria-labelledby="work-title"]'),
    clients: rowsOf('section[aria-labelledby="clients-title"]'),
    highlights: rowsOf('section[aria-labelledby="hl-title"]'),
    highlightsTail: [...hl.querySelectorAll(":scope > p")].map((p) => ({
      text: txt(p),
      links: links(p),
    })),
    skills: [
      ...document.querySelectorAll(
        'section[aria-labelledby="skills-title"] dl > div'
      ),
    ].map(
      (d) =>
        [txt(d.querySelector("dt")), txt(d.querySelector("dd"))] as [
          string,
          string,
        ]
    ),
    other: other
      ? {
          label: other.getAttribute("aria-label"),
          imgAlt: other.querySelector("img")?.getAttribute("alt") ?? null,
          caption: txt(other.querySelector("figcaption")),
          closing: txt(closing),
          closingLinks: closing ? links(closing) : [],
        }
      : null,
  };
};

/** A board's markup, with its scripts and fonts left out, rendered statically. */
function boardHtml(person: Person, width: Width): string {
  const html = readFileSync(
    path.join(ROOT, "docs/boards", BOARD_FILE[person][width]),
    "utf8"
  );
  return html
    .replace(/<script[\s\S]*?<\/script>/g, "")
    .replace(/<helmet>[\s\S]*?<\/helmet>/g, "");
}

async function boardSnapshot(
  browser: Browser,
  person: Person,
  width: Width
): Promise<Snapshot> {
  const context = await browser.newContext({ viewport: SIZES[width] });
  try {
    const page = await context.newPage();
    await page.setContent(boardHtml(person, width));
    return await page.evaluate(snapshot);
  } finally {
    await context.close();
  }
}

async function builtSnapshot(
  page: Page,
  person: Person,
  width: Width
): Promise<Snapshot> {
  const response = await open(page, `/${person}`, width);
  expect(response?.status(), `/${person}`).toBe(200);
  return page.evaluate(snapshot);
}

/** Links to a CV set aside: the CV links have their own scenario (AC8). */
const withoutCv = (links: [string, string | null][]) =>
  links.filter(([, href]) => !href?.startsWith("/cv/"));

const STATUS_WORDS = Object.values(STATUSES).map((s) => s.plateLabel);

const personOf = (id: Person) => PEOPLE.find((p) => p.id === id)!;

// ===========================================================================

test("header", async ({ browser, page }, testInfo) => {
  chromiumOnly(testInfo);
  for (const id of PERSONS)
    for (const width of WIDTHS) {
      const label = `/${id} at ${width}`;
      const board = await boardSnapshot(browser, id, width);
      const built = await builtSnapshot(page, id, width);
      expect(built.h1Count, label).toBe(1);
      expect(built.h1, label).toBe(personOf(id).name);
      expect(built.h1, label).toBe(board.h1);
      // The role, any headline, the fact line, the pitch and Open to.
      expect(built.intro, label).toEqual(board.intro);
      expect(built.intro, label).toEqual(
        expect.arrayContaining([
          personOf(id).role,
          personOf(id).fact,
          personOf(id).pitch,
        ])
      );
      expect(
        built.intro.some((p) => p.startsWith("Open to ")),
        label
      ).toBe(true);
      expect(built.photoAlt, label).toBe(board.photoAlt);
      // Email, LinkedIn and GitHub, each a visible link to the board's
      // destination (the mailto: address included).
      const wanted = withoutCv(board.headerLinks);
      expect(withoutCv(built.headerLinks), label).toEqual(wanted);
      expect(
        wanted.map(([text]) => text),
        label
      ).toEqual([`Email ${personOf(id).firstName}`, "LinkedIn", "GitHub"]);
      expect(wanted[0][1], label).toBe(`mailto:${personOf(id).email}`);
      const title = page.locator('section[aria-labelledby="person-name"]');
      for (const [text, href] of wanted) {
        const link = title.locator(`a[href="${href}"]`);
        await expect(link, `${label}: ${text}`).toBeVisible();
        await expect(link, `${label}: ${text}`).toHaveText(text);
      }
    }
});

test("selected work", async ({ browser, page }, testInfo) => {
  chromiumOnly(testInfo);
  for (const id of PERSONS)
    for (const width of WIDTHS) {
      const label = `/${id} at ${width}`;
      const board = await boardSnapshot(browser, id, width);
      const built = await builtSnapshot(page, id, width);
      expect(built.work, label).toEqual(board.work);
      expect(built.work, label).toHaveLength(3);
      for (const [i, row] of built.work!.entries()) {
        // A status word, the stack, the start date, and a case study link.
        expect(STATUS_WORDS, `${label} row ${i}`).toContain(row.paragraphs[0]);
        const details = Object.fromEntries(row.details);
        // Christine's board draws a stack on none of her rows but the
        // Portfolio's "Tested with"; the board wins, and equality above holds
        // her rows to it.
        if (id === "seth")
          expect(details["Stack"], `${label} row ${i} stack`).toBeTruthy();
        expect(details["Started"], `${label} row ${i} start`).toBeTruthy();
        expect(row.titleHref, `${label} row ${i}`).toMatch(/^\/work\/[^/]+$/);
        // The link leads to that project's own case study, which answers.
        const slug = row.titleHref!.slice("/work/".length);
        expect(
          existsSync(path.join(ROOT, "content/projects", `${slug}.mdx`)),
          `${label} row ${i}: ${row.titleHref} is a case study`
        ).toBe(true);
        const study = await page.request.get(row.titleHref!);
        expect(study.status(), `${label} row ${i}: ${row.titleHref}`).toBe(200);
      }
      const statusWords = [...built.work!].map(
        (row) => row.paragraphs[1] ?? ""
      );
      expect(statusWords.length).toBe(3);
      const latest = page.locator(
        'section[aria-labelledby="work-title"] a[href="/blog/tallyandtrace-statement-reconciliation"]'
      );
      if (id === "seth") {
        // Tally & Trace also links the 18 November reconciliation post.
        await expect(latest, label).toBeVisible();
        await expect(latest, label).toHaveText(
          "Latest: statement reconciliation, 18 November 2026"
        );
        expect(built.work![0].title, label).toBe("Tally & Trace");
      } else {
        await expect(latest, label).toHaveCount(0);
      }
    }
});

test("client work", async ({ browser, page }, testInfo) => {
  chromiumOnly(testInfo);
  for (const width of WIDTHS) {
    const label = `/seth at ${width}`;
    const board = await boardSnapshot(browser, "seth", width);
    const built = await builtSnapshot(page, "seth", width);
    expect(built.clients, label).toEqual(board.clients);
    // The board's order, with role and stack and no status tag.
    expect(
      built.clients!.map((c) => c.title),
      label
    ).toEqual(["Space Reserve", "PSJ", "Entame Choice", "BIS"]);
    for (const row of built.clients!) {
      expect(
        row.details.map(([k]) => k),
        `${label} ${row.title}`
      ).toEqual(["Role", "Stack"]);
      expect(STATUS_WORDS, `${label} ${row.title}`).not.toContain(
        row.paragraphs[0]
      );
    }
    expect(built.headings, label).toEqual(board.headings);
    // BIS links nowhere: no public URL has been supplied, so it is plain text.
    const bis = built.clients!.find((c) => c.title === "BIS")!;
    expect(bis.links, label).toEqual([]);
    expect(bis.titleHref, label).toBeNull();
    await expect(
      page.getByRole("heading", { level: 3, name: "BIS", exact: true })
    ).toBeVisible();
  }
  // Christine has no Client work.
  for (const width of WIDTHS) {
    const built = await builtSnapshot(page, "christine", width);
    expect(built.clients, `/christine at ${width}`).toBeNull();
    expect(built.headings, `/christine at ${width}`).not.toContain(
      "Client work"
    );
    await expect(page.getByText("Client work")).toHaveCount(0);
  }
  // Pouch, and pouchph.com, leave the source and the content.
  const files = git([
    "ls-files",
    "app",
    "components",
    "content",
    "lib",
    "public",
  ])
    .split("\n")
    .filter((f) => f && !/\.(webp|png|jpe?g|ico|pdf|woff2?)$/i.test(f));
  const mentions = files.filter(
    (f) => existsSync(path.join(ROOT, f)) && /pouch/i.test(read(f))
  );
  expect(mentions).toEqual([]);
  expect(files.length).toBeGreaterThan(20);
});

test("record and skills", async ({ browser, page }, testInfo) => {
  chromiumOnly(testInfo);
  for (const id of PERSONS)
    for (const width of WIDTHS) {
      const label = `/${id} at ${width}`;
      const board = await boardSnapshot(browser, id, width);
      const built = await builtSnapshot(page, id, width);
      expect(built.highlights, label).toHaveLength(3);
      expect(built.highlights, label).toEqual(board.highlights);
      // The earlier-roles line (with the CV link) and education.
      expect(built.highlightsTail, label).toEqual(board.highlightsTail);
      expect(built.highlightsTail, label).toHaveLength(2);
      expect(built.highlightsTail[1].text, label).toMatch(/^Education /);
      expect(built.skills, label).toEqual(board.skills);
      expect(built.skills.length, label).toBeGreaterThanOrEqual(6);
    }
});

test("closing", async ({ browser, page }, testInfo) => {
  chromiumOnly(testInfo);
  for (const id of PERSONS)
    for (const width of WIDTHS) {
      const label = `/${id} at ${width}`;
      const board = await boardSnapshot(browser, id, width);
      const built = await builtSnapshot(page, id, width);
      expect(built.other, label).toEqual(board.other);
      const other = id === "seth" ? "christine" : "seth";
      expect(built.other!.closingLinks, label).toEqual([
        [`Meet ${personOf(other).firstName}`, `/${other}`],
      ]);
      // It closes the page: the last section of main, with the photo shown.
      const last = page.locator("main > section").last();
      await expect(last, label).toHaveAttribute(
        "aria-label",
        personOf(other).firstName
      );
      const photo = last.locator("img");
      await expect(photo, label).toBeVisible();
      await expect(photo, label).toHaveAttribute(
        "alt",
        personOf(id).profile.holly.alt
      );
      await photo.scrollIntoViewIfNeeded();
      await expect
        .poll(
          () =>
            photo.evaluate(
              (img: HTMLImageElement) => img.complete && img.naturalWidth > 0
            ),
          { message: label, timeout: 10_000 }
        )
        .toBe(true);
      await expect(last.locator("figcaption"), label).toHaveText(
        "With Holly, off the clock"
      );
    }
});

// ---------------------------------------------------------------------------
// The gallery.

/** The board's shots: [file, alt, caption] in order, from its own script. */
function boardShots(person: Person): [string, string, string][] {
  const html = readFileSync(
    path.join(ROOT, "docs/boards", BOARD_FILE[person][1440]),
    "utf8"
  );
  const m = /const shots = (\[\[[\s\S]*?\]\]);/.exec(html);
  expect(m, `${person}'s board lists its shots`).not.toBeNull();
  return JSON.parse(m![1]) as [string, string, string][];
}

const manifest = () =>
  JSON.parse(read(MANIFEST)) as {
    images: Record<
      string,
      { variants: { src: string; width: number; height: number }[] }
    >;
  };

test("profile gallery", async ({ page }, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(300_000);
  // Both routes draw their gallery with the shared component.
  const galleryFile = read("components/gallery/Gallery.tsx");
  expect(galleryFile).toContain('data-gallery=""');
  expect(read("components/profile/Profile.tsx")).toMatch(
    /import Gallery[^;]*from "@\/components\/gallery\/Gallery"/
  );
  // Each route renders the profile, and only the shared component draws a
  // gallery, so the figure on each page below comes from Gallery.tsx.
  for (const id of PERSONS) {
    const route = read(`app/${id}/page.tsx`);
    expect(route, id).toMatch(
      /import Profile[^;]*from "@\/components\/profile\/Profile"/
    );
    expect(route, id).toContain("<Profile ");
  }
  const drawers = git([
    "grep",
    "-l",
    "data-gallery=",
    "--",
    "app",
    "components",
  ])
    .split("\n")
    .filter(Boolean);
  expect(drawers).toEqual(["components/gallery/Gallery.tsx"]);
  for (const id of PERSONS)
    for (const width of WIDTHS) {
      const label = `/${id} at ${width}`;
      await open(page, `/${id}`, width);
      const fig = page.locator("figure[data-gallery]");
      await expect(fig, `${label}: one gallery`).toHaveCount(1);
      await expect(fig, label).toHaveAttribute("aria-label", "Photos");
      const shots = boardShots(id);
      const people = personOf(id).profile.gallery;
      const n = shots.length;
      expect(people, label).toHaveLength(n);
      const photos = fig.locator("img[data-gallery-photo]");
      const thumbs = fig.getByRole("button", { name: /^Photo \d+ of \d+$/ });
      const prev = fig.getByRole("button", { name: "Previous photo" });
      const next = fig.getByRole("button", { name: "Next photo" });
      await expect(photos, label).toHaveCount(n);
      await expect(thumbs, label).toHaveCount(n);
      await fig.scrollIntoViewIfNeeded();
      await expect(fig.locator("img").first()).toBeVisible();

      // Each photo is a committed variant with width, height and alt text,
      // in the board's order; the active photo carries the board's alt.
      const variants = manifest().images;
      for (let i = 0; i < n; i++) {
        const stem = path.basename(shots[i][0], ".jpg");
        const key = `/img/${stem}`;
        expect(Object.keys(variants), `${label}: ${key}`).toContain(key);
        for (const img of [photos.nth(i), thumbs.nth(i).locator("img")]) {
          const attrs = await img.evaluate((el: HTMLImageElement) => ({
            src: el.getAttribute("src") ?? "",
            srcset: el.getAttribute("srcset") ?? "",
            width: el.getAttribute("width"),
            height: el.getAttribute("height"),
          }));
          expect(Number(attrs.width), `${label} ${key} width`).toBeGreaterThan(
            0
          );
          expect(
            Number(attrs.height),
            `${label} ${key} height`
          ).toBeGreaterThan(0);
          const served = [
            attrs.src,
            ...attrs.srcset
              .split(",")
              .map((c) => c.trim().split(/\s+/)[0])
              .filter(Boolean),
          ].map((u) => new URL(u, "http://site.invalid").pathname);
          for (const pathname of served) {
            const hit = variants[key].variants.find((v) => v.src === pathname);
            expect(
              hit,
              `${label}: ${pathname} is a ${key} variant`
            ).toBeDefined();
            expect(
              statSync(path.join(ROOT, "public", pathname)).isFile(),
              pathname
            ).toBe(true);
          }
        }
      }

      /** Settled: the photo shown, its alt, caption, counter and pressed thumb. */
      const expectAt = async (i: number, step: string) => {
        const at = `${label} ${step}`;
        await expect(fig.locator("[data-gallery-counter]"), at).toHaveText(
          `${i + 1} / ${n}`
        );
        await expect(fig.locator("figcaption"), at).toHaveText(
          people[i].caption
        );
        for (let j = 0; j < n; j++) {
          await expect(thumbs.nth(j), `${at}: thumb ${j}`).toHaveAttribute(
            "aria-pressed",
            String(j === i)
          );
          await expect(photos.nth(j), `${at}: photo ${j}`).toHaveAttribute(
            "alt",
            j === i ? shots[i][1] : ""
          );
          await expect
            .poll(
              () =>
                photos.nth(j).evaluate((el) => getComputedStyle(el).opacity),
              { message: `${at}: photo ${j} opacity`, timeout: 3000 }
            )
            .toBe(j === i ? "1" : "0");
        }
      };

      await expectAt(0, "at load");
      // Next and Previous move exactly one photo, from every position,
      // including the wrap points; a thumbnail picks its own photo.
      for (let from = 0; from < n; from++) {
        await thumbs.nth(from).click();
        await expectAt(from, `thumb ${from + 1}`);
        await next.click();
        await expectAt((from + 1) % n, `next from ${from + 1}`);
        await thumbs.nth(from).click();
        await expectAt(from, `thumb ${from + 1} again`);
        await prev.click();
        await expectAt((from + n - 1) % n, `previous from ${from + 1}`);
      }
      // Wrapping, plainly: last to first, first to last.
      await thumbs.nth(n - 1).click();
      await next.click();
      await expectAt(0, "last wraps to first");
      await prev.click();
      await expectAt(n - 1, "first wraps to last");
    }

  // The crossfade: 200 ms in normal motion, instant under reduced motion.
  const sample = (fig: import("@playwright/test").Locator) =>
    fig.evaluate(async (el) => {
      const imgs = [
        ...el.querySelectorAll<HTMLImageElement>("img[data-gallery-photo]"),
      ];
      const next = el.querySelector<HTMLButtonElement>(
        'button[aria-label="Next photo"]'
      )!;
      const from = imgs.findIndex((i) => getComputedStyle(i).opacity === "1");
      const to = (from + 1) % imgs.length;
      const samples: { t: number; o: number }[] = [];
      const t0 = performance.now();
      next.click();
      await new Promise<void>((done) => {
        const tick = () => {
          const t = performance.now() - t0;
          samples.push({
            t,
            o: parseFloat(getComputedStyle(imgs[to]).opacity),
          });
          if (t > 600) done();
          else requestAnimationFrame(tick);
        };
        tick();
      });
      return {
        samples,
        duration: getComputedStyle(imgs[to]).transitionDuration,
        property: getComputedStyle(imgs[to]).transitionProperty,
      };
    });
  for (const id of PERSONS) {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await open(page, `/${id}`, 1440);
    const fig = page.locator("figure[data-gallery]");
    await fig.scrollIntoViewIfNeeded();
    const normal = await sample(fig);
    expect(normal.duration, `/${id}`).toBe("0.2s");
    expect(normal.property, `/${id}`).toBe("opacity");
    expect(
      normal.samples.some((s) => s.o > 0.02 && s.o < 0.98),
      `/${id}: a fade, not a jump`
    ).toBe(true);
    const done = normal.samples.find((s) => s.o >= 0.999);
    expect(done, `/${id}: reaches full opacity`).toBeDefined();
    expect(done!.t, `/${id}: about 200 ms`).toBeGreaterThan(120);
    expect(done!.t, `/${id}: about 200 ms`).toBeLessThan(400);

    await page.emulateMedia({ reducedMotion: "reduce" });
    await open(page, `/${id}`, 1440);
    const instant = await sample(page.locator("figure[data-gallery]"));
    expect(instant.duration, `/${id} reduced`).toBe("0s");
    expect(
      instant.samples.every((s) => s.o === 0 || s.o === 1) &&
        instant.samples.at(-1)?.o === 1,
      `/${id}: instant under reduced motion`
    ).toBe(true);
  }
  await page.emulateMedia({ reducedMotion: "no-preference" });
});

// ---------------------------------------------------------------------------
// The nav.

test("nav", async ({ page }, testInfo) => {
  chromiumOnly(testInfo);
  for (const id of PERSONS)
    for (const width of WIDTHS) {
      const label = `/${id} at ${width}`;
      await open(page, `/${id}`, width);
      if (width === 390) {
        await page.getByRole("button", { name: "Menu" }).click();
      }
      const links = page.locator("header a[data-nav-link]:visible");
      const seth = links.filter({ hasText: /^Seth$/ });
      const christine = links.filter({ hasText: /^Christine$/ });
      await expect(seth, label).toHaveAttribute("href", "/seth");
      await expect(christine, label).toHaveAttribute("href", "/christine");
      await expect(links, label).toHaveText([
        "Work",
        "Seth",
        "Christine",
        "Writing",
        "Start a project",
      ]);
      // Only the matching link is current, after hydration.
      await expect(
        links.filter({ hasText: id === "seth" ? /^Seth$/ : /^Christine$/ }),
        label
      ).toHaveAttribute("aria-current", "page");
      await expect(
        page.locator('header a[aria-current="page"]:visible'),
        label
      ).toHaveCount(1);
      await expect(
        page.locator('header a[aria-current="page"]:visible'),
        label
      ).toHaveText(personOf(id).firstName);
      // Client navigation to the other profile moves the current mark.
      const other = id === "seth" ? christine : seth;
      await other.click();
      await expect(page, label).toHaveURL(
        new RegExp(`/${id === "seth" ? "christine" : "seth"}$`)
      );
      if (width === 390) {
        await page.getByRole("button", { name: "Menu" }).click();
      }
      await expect(
        page.locator('header a[aria-current="page"]:visible'),
        label
      ).toHaveText(id === "seth" ? "Christine" : "Seth");
      await expect(
        page.locator('header a[aria-current="page"]:visible'),
        label
      ).toHaveCount(1);
    }
});

// ---------------------------------------------------------------------------
// Builds of a copy of the repo: the CV fixtures, and the base for the scope.

function linkOrCopyTree(src: string, dest: string): void {
  const linked = spawnSync("cp", ["-al", src, dest], { encoding: "utf8" });
  if (linked.status === 0) return;
  rmSync(dest, { recursive: true, force: true });
  const copied = spawnSync("cp", ["-a", src, dest], { encoding: "utf8" });
  if (copied.status !== 0) throw new Error(`cannot copy ${src}`);
}

/** A copy of the working tree with node_modules linked in, for one build. */
function copyRepo(label: string): string {
  const dest = mkdtempSync(path.join(tmpdir(), `prv10-${label}-`));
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

/** A built page's prerendered HTML. */
const builtHtml = (dir: string, route: string) =>
  readFileSync(path.join(dir, ".next/server/app", `${route}.html`), "utf8");

/** A copy of the repo with the named CVs marked ready, and their PDFs present. */
function cvFixture(ready: Record<Person, boolean>): string {
  const dir = copyRepo(
    `cv-${PERSONS.filter((p) => ready[p]).join("-") || "none"}`
  );
  const file = path.join(dir, "content/people.ts");
  let source = readFileSync(file, "utf8");
  for (const id of PERSONS) {
    // The shipped state is ready (PRV-19); an unready fixture turns it off.
    const was = `cv: { path: "/cv/${id}.pdf", ready: true }`;
    expect(source, id).toContain(was);
    if (!ready[id]) {
      source = source.replace(
        was,
        `cv: { path: "/cv/${id}.pdf", ready: false }`
      );
    } else {
      mkdirSync(path.join(dir, "public/cv"), { recursive: true });
      writeFileSync(
        path.join(dir, "public/cv", `${id}.pdf`),
        "%PDF-1.4\n%%EOF\n"
      );
    }
  }
  writeFileSync(file, source);
  return dir;
}

/** Every `/cv/` link in a page's HTML: [text, href]. */
function cvLinks(html: string): [string, string][] {
  return [
    ...html.matchAll(/<a\b[^>]*\bhref="(\/cv\/[^"]*)"[^>]*>([\s\S]*?)<\/a>/g),
  ].map((m) => [
    m[2]
      .replace(/<[^>]*>/g, "")
      .replace(/\s+/g, " ")
      .trim(),
    m[1],
  ]);
}

const HISTORY = "The full history is in the CV.";
const DOWNLOAD = "Download CV (PDF)";

test("no stale CVs", async ({ browser, request, baseURL }, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(1_200_000);
  // The two tracked PDFs are gone, and their URLs lead to the person pages.
  const tracked = git(["ls-files", "public"]).split("\n");
  expect(tracked.filter((f) => f.startsWith("public/resumes/"))).toEqual([]);
  expect(existsSync(path.join(ROOT, "public/resumes"))).toBe(false);
  for (const [from, to] of [
    ["/resumes/seth-cv.pdf", "/seth"],
    ["/resumes/christine-cv.pdf", "/christine"],
  ]) {
    const res = await request.get(`${baseURL}${from}`, { maxRedirects: 0 });
    expect(res.status(), from).toBe(308);
    expect(new URL(res.headers()["location"], baseURL!).pathname, from).toBe(
      to
    );
  }

  // Both CVs ready (the build under test, PRV-19): each profile shows
  // Download CV in its header and the Highlights line, both to its own PDF.
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    for (const id of PERSONS)
      for (const width of WIDTHS) {
        await open(page, `/${id}`, width);
        const links = await page.locator('a[href^="/cv/"]').evaluateAll((els) =>
          els.map((a) => ({
            text: (a.textContent ?? "").replace(/\s+/g, " ").trim(),
            href: a.getAttribute("href"),
            inHighlights: !!a.closest('section[aria-labelledby="hl-title"]'),
          }))
        );
        expect(links, `/${id} at ${width}`).toEqual([
          { text: DOWNLOAD, href: personOf(id).cv.path, inHighlights: false },
          { text: HISTORY, href: personOf(id).cv.path, inHighlights: true },
        ]);
      }
  } finally {
    await context.close();
  }

  // Fixtures: neither ready, Seth alone ready, Christine alone ready, both ready.
  const cases: Record<Person, boolean>[] = [
    { seth: false, christine: false },
    { seth: true, christine: false },
    { seth: false, christine: true },
    { seth: true, christine: true },
  ];
  for (const ready of cases) {
    const dir = cvFixture(ready);
    try {
      const result = build(dir);
      expect(result.status, result.output.slice(-3000)).toBe(0);
      for (const id of PERSONS) {
        const links = cvLinks(builtHtml(dir, id));
        const path_ = personOf(id).cv.path;
        const label = `${JSON.stringify(ready)}: /${id}`;
        if (ready[id]) {
          // Both links, to its own configured PDF.
          expect(links, label).toEqual([
            [DOWNLOAD, path_],
            [HISTORY, path_],
          ]);
        } else {
          expect(links, label).toEqual([[HISTORY, path_]]);
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

// ---------------------------------------------------------------------------
// The scope, the fidelity rows.

/** The one guards.spec.ts change the amendment allows, as added lines. */
const AMENDED_GUARDS = [
  "      // Leave the last page before resizing: a resize on a live page queues",
  "      // prefetches that WebKit refuses when the next navigation unloads it.",
  '      await page.goto("about:blank");',
];

const MARATHON = "marathon post embeds as links";
const URL_TEST = "every URL resolves";
const VIEWPORT_LINE = "      await page.setViewportSize(expected.viewport);";

interface TestBlock {
  title: string;
  text: string;
}

/**
 * A spec file cut at each `  test(` line: the text before the first, then one
 * block per test, in source order. A title must be one complete string literal
 * followed by a comma; anything else is reported in `problems`.
 */
function testBlocks(source: string): {
  blocks: TestBlock[];
  problems: string[];
} {
  const blocks: TestBlock[] = [];
  const problems: string[] = [];
  const seen = new Set<string>();
  source.split(/\n(?=  test\()/).forEach((text, i) => {
    if (i === 0 && !text.startsWith("  test(")) {
      blocks.push({ title: "(before the first test)", text });
      return;
    }
    const title = /^ {2}test\(\s*"([^"\\\n]*)",/.exec(text)?.[1];
    if (title === undefined) {
      problems.push(`unreadable test title: ${text.split("\n")[0]}`);
      blocks.push({ title: `(unreadable ${i})`, text });
    } else if (seen.has(title)) {
      problems.push(`duplicate test title: ${title}`);
      blocks.push({ title: `${title} (again ${i})`, text });
    } else {
      seen.add(title);
      blocks.push({ title, text });
    }
  });
  return { blocks, problems };
}

/**
 * What differs between two versions of guards.spec.ts, beyond what the ticket
 * allows: the amendment's three lines in the marathon test, and URL-inventory
 * edits inside the "every URL resolves" test. Every other block must match.
 */
function guardsProblems(before: string, after: string): string[] {
  const was = testBlocks(before);
  const now = testBlocks(after);
  const problems = [...was.problems, ...now.problems];
  const order = (b: TestBlock[]) => b.map((x) => x.title);
  if (JSON.stringify(order(was.blocks)) !== JSON.stringify(order(now.blocks))) {
    problems.push("the tests are not the same, in the same order");
    return problems;
  }
  now.blocks.forEach((block, i) => {
    const { title } = block;
    const a = was.blocks[i].text;
    const b = block.text;
    if (a === b) return;
    if (title === MARATHON) {
      if (a.split(VIEWPORT_LINE).length !== 2)
        problems.push(`${title}: base has no single viewport line`);
      else if (
        b !==
        a.replace(
          VIEWPORT_LINE,
          `${AMENDED_GUARDS.join("\n")}\n${VIEWPORT_LINE}`
        )
      )
        problems.push(`${title}: more than the amendment changed`);
    } else if (title === URL_TEST) {
      // In order: the lines before and after the edit must be unchanged, and
      // the edit itself may touch URL-inventory lines only.
      const left = a.split("\n");
      const right = b.split("\n");
      let head = 0;
      while (
        head < left.length &&
        head < right.length &&
        left[head] === right[head]
      )
        head++;
      let tail = 0;
      while (
        tail < left.length - head &&
        tail < right.length - head &&
        left[left.length - 1 - tail] === right[right.length - 1 - tail]
      )
        tail++;
      const changed = [
        ...left.slice(head, left.length - tail),
        ...right.slice(head, right.length - tail),
      ];
      for (const l of changed)
        if (!/\/(seth|christine)\b|urls?\b|inventory/i.test(l))
          problems.push(`${title}: ${l}`);
    } else {
      problems.push(`${title}: changed`);
    }
  });
  return problems;
}

const SECTIONS = "docs/boards/sections.json";
const MERGED = "docs/boards/merged.json";
const URLS_FILE = "e2e/fixtures/urls.json";
const TICKET = "docs/tickets/PRV-10.md";

const PRV10_ROWS = [
  "seth/title",
  "seth/work",
  "seth/clients",
  "seth/highlights",
  "seth/photos",
  "seth/skills",
  "seth/other",
  "christine/title",
  "christine/work",
  "christine/highlights",
  "christine/photos",
  "christine/skills",
  "christine/other",
];

/** The photos the two galleries add to PRV-8's manifest, and nothing else. */
const GALLERY_PHOTOS = [
  "seth-holly",
  "holly-collar",
  "holly-chair",
  "christine-holly",
  "christine-alt",
  "holly-garden",
];

const showJson = <T>(sha: string, file: string): T =>
  JSON.parse(git(["show", `${sha}:${file}`])) as T;

/** The PR this suite was written for, as PRV-1's convention binds it. */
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

/** Paths a PRV-10 diff may touch; a trailing slash is a directory. */
const WHOLE = [
  "app/seth/",
  "app/christine/",
  "content/people.ts",
  "components/gallery/",
  "components/profile/",
  "components/layout/nav.ts",
  "next.config.ts",
  URLS_FILE,
  MANIFEST,
  "e2e/chrome.spec.ts",
  "e2e/guards.spec.ts",
  SPEC_FILE,
  SECTIONS,
  MERGED,
  TICKET,
  "scripts/boards/capture.ts",
];

const inList = (file: string, list: string[]) =>
  list.some((s) => (s.endsWith("/") ? file.startsWith(s) : file === s));

/** Where a diff's changed lines (not the headers) are: [sign, text]. */
function changedLines(base: string, head: string, file: string) {
  return git(["diff", "-U0", "--no-renames", base, head, "--", file])
    .split("\n")
    .filter((l) => /^[+-]/.test(l) && !/^(\+\+\+|---) /.test(l))
    .map((l) => [l[0], l.slice(1)] as [string, string]);
}

const PHOTO_VARIANT = new RegExp(
  `^public/img/(${GALLERY_PHOTOS.join("|")})-(400|800|1200)\\.webp$`
);

/** What is outside the PRV-10 boundary, from `git diff --name-status`. */
function outsideScope(
  base: string,
  head: string,
  changes: [string, string][]
): string[] {
  const problems: string[] = [];
  for (const [status, file] of changes) {
    if (inList(file, WHOLE)) continue;
    if (file.startsWith("public/img/")) {
      if (status !== "A" || !PHOTO_VARIANT.test(file))
        problems.push(`${status} ${file}`);
      continue;
    }
    if (file.startsWith("public/resumes/")) {
      if (status !== "D") problems.push(`${status} ${file}`);
      continue;
    }
    // Anywhere else in app/, components/, content/, lib/ or public/, only
    // the lines that mention Pouch or pouchph.com may change.
    if (/^(app|components|content|lib|public)\//.test(file)) {
      const lines = changedLines(base, head, file);
      if (lines.length && lines.every(([, text]) => /pouch/i.test(text)))
        continue;
    }
    problems.push(`${status} ${file}`);
  }
  return problems;
}

/**
 * next.config.ts without the two resume redirects, with main's one-entry
 * list put back on the single line main writes it on.
 */
const withoutRedirects = (source: string) =>
  source
    .replace(
      /\n {6}\/\/ The two resume[^\n]*(\n {6}\{\n {8}source: "\/resumes\/[a-z-]+\.pdf",[^}]*\},)+/,
      ""
    )
    .replace(
      /(\n {4})return \[\n( {6}\/\/ [^\n]*)\n {6}(\{ source: "\/blog"[^\n]*\}),\n {4}\];/,
      (_m, nl: string, comment: string, entry: string) =>
        `${nl.slice(0, 1)}    ${comment.trim()}${nl}return [${entry}];`
    );

/** Exports `sha` to a temp dir, builds it and serves it on a free port. */
async function serveCommit(
  sha: string
): Promise<{ url: string; stop: () => void }> {
  const dir = mkdtempSync(path.join(tmpdir(), "prv10-base-"));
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
  const built = build(dir);
  if (built.status !== 0)
    throw new Error(`base build failed:\n${built.output.slice(-3000)}`);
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

/** The header's and footer's links, in order, at one width. */
async function chromeLinks(
  browser: Browser,
  origin: string,
  width: Width
): Promise<{ header: [string, string][]; footer: [string, string][] }> {
  const context = await browser.newContext({
    viewport: SIZES[width],
    baseURL: origin,
  });
  try {
    const page = await context.newPage();
    await stubVercelInsights(page);
    await page.goto("/work", { waitUntil: "load" });
    await page.locator("header a[href]").first().waitFor({ state: "visible" });
    await page.locator("footer a[href]").first().waitFor({ state: "attached" });
    await page.evaluate(() => document.fonts.ready);
    return await page.evaluate(() => {
      const list = (root: string) =>
        [
          ...document.querySelectorAll<HTMLAnchorElement>(`${root} a[href]`),
        ].map(
          (a) =>
            [
              (a.textContent ?? "").replace(/\s+/g, " ").trim(),
              a.getAttribute("href") ?? "",
            ] as [string, string]
        );
      return {
        header: list('[data-board-section="chrome/header"]'),
        footer: list('[data-board-section="chrome/footer"]'),
      };
    });
  } finally {
    await context.close();
  }
}

const location = (r: Response) =>
  (r.headers.get("location") ?? "").replace(/^https?:\/\/localhost:\d+/, "");

test("changes stay within PRV-10 scope", async ({
  browser,
  baseURL,
}, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(1_200_000);
  const own = ownPr();
  test.skip(
    "skip" in own,
    `${"skip" in own ? own.skip : ""}: PRV-10's scope is checked on its own PR.`
  );
  const { base, head } = (own as { range: PrRange }).range;
  const changes = git(["diff", "--name-status", "--no-renames", base, head])
    .split("\n")
    .filter(Boolean)
    .map((l) => l.split("\t") as [string, string]);
  expect(outsideScope(base, head, changes)).toEqual([]);

  // Control: the boundary catches what it should, and lets through what it
  // should.
  const control = outsideScope(base, head, [
    ["M", "components/range/Range.tsx"],
    ["M", "components/layout/Header.tsx"],
    ["M", "public/img/seth-400.webp"],
    ["A", "public/img/holly-garden-400.webp"],
    ["M", "public/img/holly-garden-400.webp"],
    ["A", "public/img/other-400.webp"],
    ["A", "public/resumes/seth-cv.pdf"],
    ["D", "public/resumes/seth-cv.pdf"],
    ["M", "docs/tickets/PRV-9.md"],
    ["M", "e2e/people.spec.ts"],
    ["M", "components/profile/Profile.tsx"],
  ]);
  expect(control).toEqual([
    "M components/range/Range.tsx",
    "M components/layout/Header.tsx",
    "M public/img/seth-400.webp",
    "M public/img/holly-garden-400.webp",
    "A public/img/other-400.webp",
    "A public/resumes/seth-cv.pdf",
    "M docs/tickets/PRV-9.md",
    "M e2e/people.spec.ts",
  ]);

  // The tracked PDFs are removed, and nothing else leaves public/.
  expect(
    changes
      .filter(([s, f]) => s === "D" && f.startsWith("public/"))
      .map(([, f]) => f)
  ).toEqual(["public/resumes/christine-cv.pdf", "public/resumes/seth-cv.pdf"]);

  // chrome.spec.ts: only the expected nav lists gain Seth and Christine.
  const chrome = changedLines(base, head, "e2e/chrome.spec.ts");
  expect(chrome.length).toBeGreaterThan(0);
  for (const [sign, text] of chrome)
    expect(
      sign === "+" &&
        /^\s*\["(Seth|Christine)", "\/(seth|christine)"\],$/.test(text),
      `${sign}${text}`
    ).toBe(true);
  // guards.spec.ts: the amendment (orchestrator, 2026-12-03) in the marathon
  // test, URL-inventory edits inside their own test, nothing else.
  const guardsBefore = git(["show", `${base}:e2e/guards.spec.ts`]);
  const guardsAfter = git(["show", `${head}:e2e/guards.spec.ts`]);
  expect(guardsProblems(guardsBefore, guardsAfter)).toEqual([]);
  expect(guardsAfter).not.toBe(guardsBefore);
  // The check itself: it refuses a marathon test with its page load deleted,
  // and an edit to any other test.
  expect(
    guardsProblems(
      guardsBefore,
      guardsAfter.replace("      await page.goto(marathonCard.url);\n", "")
    ),
    "a deleted marathon page load"
  ).toEqual([`${MARATHON}: more than the amendment changed`]);
  expect(
    guardsProblems(
      guardsBefore,
      guardsAfter.replace(
        'test("card detector controls"',
        'test("card detector controls", /* x */'
      )
    ),
    "an edit to another test"
  ).toEqual(["card detector controls: changed"]);
  expect(
    guardsProblems(
      guardsBefore,
      `${guardsAfter}\n  test("card detector controls" + " extra", async () => {});`
    ),
    "a test whose title is a concatenation"
  ).toEqual([
    'unreadable test title:   test("card detector controls" + " extra", async () => {});',
    "the tests are not the same, in the same order",
  ]);
  expect(
    guardsProblems(
      guardsBefore,
      guardsAfter
        .replace("    expect(failures).toEqual([]);\n", "")
        .replace(
          "    const failures: string[] = [];\n",
          "    expect(failures).toEqual([]);\n    const failures: string[] = [];\n"
        )
    ).some((p) => p.startsWith(`${URL_TEST}: `)),
    "the URL test's final check moved above its loop"
  ).toBe(true);

  // sections.json changes only the PRV-10 rows' built flags, and merged.json
  // gains only PRV-10.
  const before = showJson<Sections>(base, SECTIONS);
  const after = showJson<Sections>(head, SECTIONS);
  const strip = (s: Sections) => ({
    ...s,
    rows: s.rows.map((r) =>
      PRV10_ROWS.includes(r.id) ? { ...r, built: false } : r
    ),
  });
  expect(strip(after)).toEqual(strip(before));
  expect(
    after.rows.filter((r) => r.ticket === "PRV-10").map((r) => r.id)
  ).toEqual(PRV10_ROWS);
  for (const id of PRV10_ROWS) {
    expect(before.rows.find((r) => r.id === id)?.built, id).toBe(false);
    expect(after.rows.find((r) => r.id === id)?.built, id).toBe(true);
  }
  const mergedBefore = showJson<string[]>(base, MERGED);
  expect(showJson<string[]>(head, MERGED)).toEqual([...mergedBefore, "PRV-10"]);

  // urls.json keeps every base entry, in order, and adds only the profiles.
  const urlsBefore = showJson<{ urls: string[]; sha: string; note: string }>(
    base,
    URLS_FILE
  );
  const urlsAfter = showJson<{ urls: string[]; sha: string; note: string }>(
    head,
    URLS_FILE
  );
  expect({ ...urlsAfter, urls: [] }).toEqual({ ...urlsBefore, urls: [] });
  expect(urlsAfter.urls.filter((u) => urlsBefore.urls.includes(u))).toEqual(
    urlsBefore.urls
  );
  expect(urlsAfter.urls.filter((u) => !urlsBefore.urls.includes(u))).toEqual([
    "/seth",
    "/christine",
  ]);

  // The manifest keeps every entry and adds only the galleries' photos.
  const mBefore = showJson<{ images: Record<string, unknown> }>(base, MANIFEST);
  const mAfter = showJson<{ images: Record<string, unknown> }>(head, MANIFEST);
  for (const [key, entry] of Object.entries(mBefore.images))
    expect(mAfter.images[key], key).toEqual(entry);
  expect(
    Object.keys(mAfter.images)
      .filter((k) => !(k in mBefore.images))
      .sort()
  ).toEqual(GALLERY_PHOTOS.map((n) => `/img/${n}`).sort());

  // next.config.ts: only the redirects.
  const configBefore = git(["show", `${base}:next.config.ts`]);
  const configAfter = git(["show", `${head}:next.config.ts`]);
  expect(withoutRedirects(configAfter)).toBe(withoutRedirects(configBefore));
  expect(configBefore).not.toContain("/resumes/");
  expect(configAfter).toContain("/resumes/seth-cv.pdf");

  // Every base URL answers as it did, and the shared navigation keeps every
  // link in order and gains only Seth and Christine.
  const served = await serveCommit(base);
  try {
    const headURL = String(baseURL);
    for (const route of urlsBefore.urls) {
      const [was, now] = await Promise.all([
        fetch(`${served.url}${route}`, { redirect: "manual" }),
        fetch(`${headURL}${route}`, { redirect: "manual" }),
      ]);
      expect(now.status, route).toBe(was.status);
      expect(location(now), route).toBe(location(was));
    }
    // The legacy resume URLs: served files before, 308 to the profiles now.
    for (const [from, to] of [
      ["/resumes/seth-cv.pdf", "/seth"],
      ["/resumes/christine-cv.pdf", "/christine"],
    ]) {
      const [was, now] = await Promise.all([
        fetch(`${served.url}${from}`, { redirect: "manual" }),
        fetch(`${headURL}${from}`, { redirect: "manual" }),
      ]);
      expect(was.status, from).toBe(200);
      expect(now.status, from).toBe(308);
      expect(location(now), from).toBe(to);
    }
    for (const width of WIDTHS) {
      const [was, now] = [
        await chromeLinks(browser, served.url, width),
        await chromeLinks(browser, headURL, width),
      ];
      const added = new Set(["Seth", "Christine"]);
      expect(
        now.header.filter(([text]) => !added.has(text)),
        `header at ${width}`
      ).toEqual(was.header);
      expect(
        now.header.filter(([text]) => added.has(text)),
        `header at ${width}`
      ).toEqual([
        // The desktop navigation and the phone menu each gain both links.
        ["Seth", "/seth"],
        ["Christine", "/christine"],
        ["Seth", "/seth"],
        ["Christine", "/christine"],
      ]);
      // Seth and Christine sit between Work and Writing.
      expect(
        now.header.map(([text]) => text).slice(0, 4),
        `header at ${width}`
      ).toEqual(["StudioSC", "Work", "Seth", "Christine"]);
      expect(now.footer, `footer at ${width}`).toEqual(was.footer);
    }
  } finally {
    served.stop();
  }
});

test("PRV-10 fidelity rows", async ({ browser }, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(900_000);
  const sections = JSON.parse(read(SECTIONS)) as Sections;
  const mine = sections.rows.filter((r) => r.ticket === "PRV-10");
  expect(mine.map((r) => r.id)).toEqual(PRV10_ROWS);
  for (const row of mine) expect(row.built, row.id).toBe(true);
  const merged = JSON.parse(read(MERGED)) as string[];
  expect(merged).toContain("PRV-10");
  // The shared header, with PRV-4's navigation deviation expired.
  const header = sections.rows.find((r) => r.id === "chrome/header")!;
  expect(header.built).toBe(true);
  const rows = [...PRV10_ROWS, "chrome/header"];
  // Every comparison the harness owes these rows: each state the row draws
  // at a width (its selected-photo states, the header's theme reveal), in both
  // themes, with motion and again with reduced motion (`-rm`). A state whose
  // ticket is not merged is not owed yet.
  const owed = (state: string) => {
    const ticket = sections.states[state]?.ticket;
    return !ticket || merged.includes(ticket);
  };
  const wanted: string[] = [];
  for (const id of rows) {
    const row = sections.rows.find((r) => r.id === id)!;
    for (const width of ["1440", "390"] as const) {
      expect(row.sources[width], `${id} is drawn at ${width}`).toBeDefined();
      const states = rowStates(sections, row, width).filter(owed);
      expect(states.length, `${id} at ${width}`).toBeGreaterThan(0);
      for (const theme of ["light", "dark"])
        for (const state of states)
          for (const rm of [false, true])
            wanted.push(`${id} ${stateName(state, { rm })} ${width} ${theme}`);
    }
  }
  expect(new Set(wanted).size, "no comparison is owed twice").toBe(
    wanted.length
  );
  const result = await checkSite({
    dir: path.join(ROOT, "docs/boards"),
    baseURL: String(testInfo.project.use.baseURL),
    browser,
    only: { rows },
  });
  // The run checked exactly these, no more and no fewer.
  expect([...result.checked].sort()).toEqual([...wanted].sort());
  expect(result.failures.map(describeFailure)).toEqual([]);
});
