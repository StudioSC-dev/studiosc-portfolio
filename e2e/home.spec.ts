import { readFileSync } from "node:fs";
import path from "node:path";
import {
  expect,
  type Browser,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { flags } from "../lib/flags";
import { getProjects } from "../lib/mdx";
import { checkSite } from "../scripts/boards/check";
import { describe as describeFailure } from "../scripts/boards/compare";
import { type Sections } from "../scripts/boards/model";
import { rowStates } from "../scripts/boards/plan";
import { detectCards } from "./support/cards";
import {
  BASE_BODY,
  BASE_FRONT,
  caseFile,
} from "./fixtures/case-template/fixtures";
import { walkDifferences, type Walk } from "./fixtures/case-template/helpers";
import perfBaseline from "./fixtures/perf-baseline.json";
import { git, gitOk, prRange, ROOT, type PrRange } from "./support/git";
import {
  HOME_ROUTE,
  copyRepo,
  exportCommit,
  startSite,
  writeFiles,
  type Site,
} from "./support/home";
import { stubVercelInsights } from "./support/page";
import { test } from "./support/test";
import { BUDGET_ROUTES, firstLoadJs } from "./support/perf";

/**
 * PRV-11: every project, /work and the home order. The home is served at `/`
 * (the flag is on); the list is the four real projects in the Work board's
 * order. Fixture sites add the projects the real four cannot be: one with a
 * lead and a thumbnail, one with a thumbnail only, one with neither (Tested by
 * us).
 */

const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const SIZES = {
  1440: { width: 1440, height: 900 },
  390: { width: 390, height: 844 },
} as const;
const SECTIONS = "docs/boards/sections.json";
const MERGED = "docs/boards/merged.json";
const URLS_FILE = "e2e/fixtures/urls.json";
const PRV11_ROWS = [
  "home/writing",
  "home/work",
  "home/contact",
  "work/list",
  "work/contact",
];

const REAL = [
  {
    slug: "tallyandtrace",
    name: "Tally & Trace",
    status: "In QA",
  },
  {
    slug: "central-command",
    name: "Central Command",
    status: "In QA",
  },
  {
    slug: "portfolio-site",
    name: "StudioSC Portfolio",
    status: "Live",
  },
  {
    slug: "fitness-rival",
    name: "Fitness Rival",
    status: "In development",
  },
] as const;

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64"
);

// ---------------------------------------------------------------------------
// The fixture site: the real four projects and three more.

const CLOUD = "https://res.cloudinary.com/dg0t8ipwi/image/upload/v1";
const OWN_LEAD = {
  src: "/work/tallyandtrace/lead-1440.webp",
  width: 1440,
  height: 810,
  alt: "The fixture project's lead screen, a dashboard on made-up data",
};
const fixtureFront = (title: string, status: string, extra = {}) => ({
  ...BASE_FRONT,
  title,
  status,
  summary: `${title}, a fixture`,
  ...extra,
});

const homeTest = test.extend<object, { site: Site }>({
  site: [
    async ({}, use) => {
      const dir = copyRepo("work");
      writeFiles(dir, {
        "content/projects/zz-both.mdx": caseFile(
          fixtureFront("Both Preview", "live", {
            lead: OWN_LEAD,
            thumbnail: `${CLOUD}/zz-both-thumb.png`,
          }),
          BASE_BODY
        ),
        "content/projects/zz-thumb.mdx": caseFile(
          fixtureFront("Thumb Preview", "in-qa", {
            thumbnail: `${CLOUD}/zz-thumb-only.png`,
          }),
          BASE_BODY
        ),
        "content/projects/zz-none.mdx": caseFile(
          fixtureFront("None Preview", "tested-by-us"),
          BASE_BODY
        ),
      });
      const site = await startSite(dir, "work fixture");
      await use(site);
      site.stop();
    },
    { scope: "worker", timeout: 900_000 },
  ],
});

function chromiumOnly(testInfo: TestInfo) {
  homeTest.skip(
    testInfo.project.name !== "chromium",
    "checked once, in Chromium"
  );
  homeTest.setTimeout(300_000);
}

async function open(page: Page, route: string, width: keyof typeof SIZES) {
  await page.setViewportSize(SIZES[width]);
  await stubVercelInsights(page);
  const response = await page.goto(route, { waitUntil: "networkidle" });
  return response;
}

/** Every beacon body the page POSTs to the counter. */
function beacons(page: Page): string[] {
  const sent: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && new URL(r.url()).pathname === "/api/count")
      sent.push(r.postData() ?? "");
  });
  return sent;
}

const norm = (s: string) => s.replace(/\s+/g, " ").trim();

// ---------------------------------------------------------------------------
// AC1

homeTest("section order and the flip", async ({ page, request }, testInfo) => {
  chromiumOnly(testInfo);
  expect(flags.rangeHome).toBe(true);
  expect(HOME_ROUTE).toBe("/");

  // A fresh visit sends exactly one home-view, seen on the wire.
  const sent = beacons(page);
  const response = await open(page, "/", 1440);
  expect(response?.status()).toBe(200);
  await page.waitForTimeout(1000);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain("home-view");

  // The sections, in the board's order.
  const ORDER = [
    "chrome/header",
    "home/opener",
    "home/range",
    "home/people",
    "home/holly",
    "home/three",
    "home/writing",
    "home/work",
    "home/contact",
    "chrome/footer",
  ];
  const ids = await page
    .locator("[data-board-section]")
    .evaluateAll((els) =>
      els.map((el) => el.getAttribute("data-board-section") ?? "")
    );
  expect(ids.filter((id) => ORDER.includes(id))).toEqual(ORDER);
  const tops = await page.evaluate((order) => {
    return order.map(
      (id) =>
        document
          .querySelector(`[data-board-section="${id}"]`)!
          .getBoundingClientRect().top + scrollY
    );
  }, ORDER);
  expect([...tops].sort((a, b) => a - b)).toEqual(tops);

  // Writing: the board's copy, and its two links reach their views.
  const writing = page.locator('[data-board-section="home/writing"]');
  await expect(writing.getByRole("heading", { level: 2 })).toHaveText(
    "Writing"
  );
  const DOORS = [
    {
      title: "How we build",
      line: "Notes from the projects on this page",
      href: "/blog/work",
    },
    {
      title: "Off the clock",
      line: "Trips, food, Holly, and whatever we got up to lately",
      href: "/blog/life",
    },
  ];
  const links = writing.getByRole("link");
  await expect(links).toHaveCount(2);
  for (const [i, door] of DOORS.entries()) {
    const link = links.nth(i);
    expect(norm(await link.innerText())).toBe(`${door.title} ${door.line}`);
    await expect(link).toHaveAttribute("href", door.href);
    const reached = await request.get(door.href);
    expect(reached.status(), door.href).toBe(200);
  }
  await links.nth(0).click();
  await page.waitForURL(/\/blog\/work$/);
  await page.goBack();
  await links.nth(1).click();
  await page.waitForURL(/\/blog\/life$/);

  // /preview/home is gone.
  expect((await request.get("/preview/home")).status()).toBe(404);

  // No noindex, in the metadata or in the header, on the production build.
  const home = await request.get("/");
  expect(home.headers()["x-robots-tag"] ?? "").not.toMatch(/noindex/i);
  const metas = await page
    .goto("/")
    .then(() => page.locator('meta[name="robots"], meta[name="googlebot"]'))
    .then((l) =>
      l.evaluateAll((els) => els.map((e) => e.getAttribute("content")))
    );
  for (const content of metas) expect(content ?? "").not.toMatch(/noindex/i);
});

// ---------------------------------------------------------------------------
// AC2

homeTest("every project", async ({ page }, testInfo) => {
  chromiumOnly(testInfo);
  const real = await getProjects();
  const summary = (slug: string) => real.find((p) => p.slug === slug)!.summary;

  // The home's compact list.
  for (const width of [1440, 390] as const) {
    await open(page, "/", width);
    const list = page.locator("#work");
    await expect(list.getByRole("heading", { level: 2 })).toHaveText(
      "Every project"
    );
    const rows = list.locator("li");
    await expect(rows).toHaveCount(4);
    for (const [i, p] of REAL.entries()) {
      const row = rows.nth(i);
      const name = row.getByRole("link", { name: p.name, exact: true });
      await expect(name).toHaveAttribute("href", `/work/${p.slug}`);
      await expect(row.locator("[data-status]")).toHaveText(p.status);
      await expect(row).toContainText(summary(p.slug));
    }
    expect(await list.innerText()).not.toMatch(/sample/i);
    const all = list.getByRole("link", { name: "All case studies" });
    if (width === 1440) await expect(all).toHaveAttribute("href", "/work");
  }

  // /work with All selected.
  for (const width of [1440, 390] as const) {
    await open(page, "/work", width);
    await expect(
      page.getByRole("button", { name: "All", exact: true })
    ).toHaveAttribute("aria-pressed", "true");
    const rows = page.locator("main li[data-status]");
    await expect(rows).toHaveCount(4);
    for (const [i, p] of REAL.entries()) {
      const row = rows.nth(i);
      // The title is a heading on desktop and a line of text on a phone, so
      // it is the one visible link with the project's name, and its status
      // the one visible status element, at each width.
      const title = row.getByRole("link", { name: p.name, exact: true });
      await expect(title).toHaveCount(1);
      await expect(title).toBeVisible();
      await expect(title).toHaveAttribute("href", `/work/${p.slug}`);
      if (width === 1440)
        await expect(
          row.getByRole("heading", { level: 2 }).getByRole("link")
        ).toHaveText(p.name);
      else await expect(row.getByRole("heading")).toHaveCount(0);
      const status = row.locator(":is(p, span)[data-status]:visible");
      await expect(status).toHaveCount(1);
      await expect(status).toHaveText(p.status);
      await expect(row).toContainText(summary(p.slug));
      // The credit names link to the two profiles.
      const seth = row.getByRole("link", { name: "Seth", exact: true });
      const christine = row.getByRole("link", {
        name: "Christine",
        exact: true,
      });
      await expect(seth).toHaveAttribute("href", "/seth");
      await expect(seth).toBeVisible();
      await expect(christine).toHaveAttribute("href", "/christine");
      await expect(christine).toBeVisible();
      // The Case study link is drawn on desktop only.
      const study = row.locator(`a[aria-label="Case study: ${p.name}"]`);
      await expect(study).toHaveAttribute("href", `/work/${p.slug}`);
      if (width === 1440) await expect(study).toBeVisible();
      else await expect(study).toBeHidden();
    }
    expect(await page.locator("main").innerText()).not.toMatch(/sample/i);
  }
});

// ---------------------------------------------------------------------------
// AC3

homeTest("contact call", async ({ page }, testInfo) => {
  chromiumOnly(testInfo);
  const COPY =
    "Got something you want built? Or broken? Tell us about the idea, even if it's half of one. If you're hiring for a role, email Seth or Christine directly. Start a project";
  for (const [route, section, seth, christine] of [
    ["/", "home/contact", "#seth", "#christine"],
    ["/work", "work/contact", "/seth", "/christine"],
  ] as const) {
    await open(page, route, 1440);
    const call = page.locator(`[data-board-section="${section}"]`);
    await expect(call).toBeVisible();
    expect(norm(await call.innerText())).toBe(COPY);
    await expect(
      call.getByRole("link", { name: "Start a project" })
    ).toHaveAttribute("href", "/contact");
    await expect(call.getByRole("link", { name: "Seth" })).toHaveAttribute(
      "href",
      seth
    );
    await expect(call.getByRole("link", { name: "Christine" })).toHaveAttribute(
      "href",
      christine
    );
  }

  // The home recruiter links reach the two sections.
  await open(page, "/", 1440);
  for (const [name, id] of [
    ["Seth", "seth"],
    ["Christine", "christine"],
  ] as const) {
    await page
      .locator('[data-board-section="home/contact"]')
      .getByRole("link", { name })
      .click();
    await expect(page).toHaveURL(new RegExp(`#${id}$`));
    const panel = page.locator(`#${id}`);
    await expect(panel).toBeInViewport();
    // The smooth scroll lands with the panel at the top. Chromium 160 drops
    // the next link's scroll when the click comes before that.
    await expect
      .poll(() =>
        panel.evaluate((el) => Math.abs(el.getBoundingClientRect().top))
      )
      .toBeLessThan(1);
  }
  // The /work links reach the profiles.
  await open(page, "/work", 1440);
  await page
    .locator('[data-board-section="work/contact"]')
    .getByRole("link", { name: "Seth" })
    .click();
  await page.waitForURL(/\/seth$/);
});

// ---------------------------------------------------------------------------
// AC4

/** The pressed buttons' labels, and the announced count. */
const state = async (page: Page) => ({
  pressed: await page
    .locator('[role="group"] button[aria-pressed="true"]')
    .allInnerTexts(),
  count: norm(await page.locator("[data-work] p[aria-live]").innerText()),
  shown: await page.locator("[data-work] li[data-status]:visible").count(),
});

async function filterSteps(page: Page, total: number) {
  const buttons = page.locator('[role="group"][aria-label] button');
  await expect(buttons).toHaveText(["All", "Live", "In QA", "In development"]);
  expect(await state(page)).toEqual({
    pressed: ["All"],
    count: `${total} projects`,
    shown: total,
  });
  return buttons;
}

homeTest("work filter", async ({ page, browser, site }, testInfo) => {
  chromiumOnly(testInfo);
  const names = async () =>
    page.locator("[data-work] li[data-status]:visible h2").allInnerTexts();

  // The real four.
  await open(page, "/work", 1440);
  const buttons = await filterSteps(page, 4);
  const click = async (label: string) => {
    await page.getByRole("button", { name: label, exact: true }).click();
  };
  await click("In QA");
  expect(await state(page)).toEqual({
    pressed: ["In QA"],
    count: "2 of 4 projects",
    shown: 2,
  });
  expect(await names()).toEqual(["Tally & Trace", "Central Command"]);
  await click("Live");
  expect(await state(page)).toEqual({
    pressed: ["Live"],
    count: "1 of 4 projects",
    shown: 1,
  });
  expect(await names()).toEqual(["StudioSC Portfolio"]);
  await click("In development");
  expect(await state(page)).toEqual({
    pressed: ["In development"],
    count: "1 of 4 projects",
    shown: 1,
  });
  expect(await names()).toEqual(["Fitness Rival"]);
  await click("All");
  expect(await state(page)).toEqual({
    pressed: ["All"],
    count: "4 projects",
    shown: 4,
  });
  expect(await names()).toEqual(REAL.map((p) => p.name));
  await expect(buttons.filter({ hasText: "All" })).toHaveAttribute(
    "aria-pressed",
    "true"
  );

  // Reached by the header link from another route (a client-side
  // navigation, so no page script runs again), the filter still works.
  for (const from of ["/", "/blog"]) {
    await open(page, from, 1440);
    await page.evaluate(() => {
      (window as unknown as { __client: boolean }).__client = true;
    });
    await page
      .getByRole("banner")
      .getByRole("link", { name: "Work", exact: true })
      .click();
    await page.waitForURL((url) => url.pathname === "/work");
    await expect(page.locator('[data-work] img[src="data:,"]')).toHaveCount(1);
    expect(
      await page.evaluate(
        () => (window as unknown as { __client?: boolean }).__client
      ),
      `${from} to /work stays in the app`
    ).toBe(true);
    await filterSteps(page, 4);
    await click("In QA");
    expect(await state(page), `${from}: In QA`).toEqual({
      pressed: ["In QA"],
      count: "2 of 4 projects",
      shown: 2,
    });
    expect(await names()).toEqual(["Tally & Trace", "Central Command"]);
    await click("All");
    expect(await state(page), `${from}: All again`).toEqual({
      pressed: ["All"],
      count: "4 projects",
      shown: 4,
    });
  }

  // Without JavaScript the page lists all four, All pressed.
  const plain = await browser.newContext({
    baseURL: String(testInfo.project.use.baseURL),
    javaScriptEnabled: false,
    viewport: SIZES[1440],
  });
  try {
    const bare = await plain.newPage();
    await bare.goto("/work");
    await expect(bare.locator("main li[data-status]")).toHaveCount(4);
    await expect(
      bare.locator('[role="group"] button[aria-pressed="true"]')
    ).toHaveText(["All"]);
  } finally {
    await plain.close();
  }

  // A project that is Tested by us shows under All only.
  const context = await browser.newContext({
    baseURL: site.url,
    viewport: SIZES[1440],
  });
  try {
    const fixture = await context.newPage();
    await stubVercelInsights(fixture);
    await fixture.goto("/work", { waitUntil: "networkidle" });
    const shownNames = () =>
      fixture.locator("[data-work] li[data-status]:visible h2").allInnerTexts();
    await expect(fixture.locator("[data-work] p[aria-live]")).toHaveText(
      "7 projects"
    );
    expect(await shownNames()).toContain("None Preview");
    for (const [label, count] of [
      ["Live", "2 of 7 projects"],
      ["In QA", "3 of 7 projects"],
      ["In development", "1 of 7 projects"],
    ] as const) {
      await fixture.getByRole("button", { name: label, exact: true }).click();
      await expect(fixture.locator("[data-work] p[aria-live]")).toHaveText(
        count
      );
      expect(await shownNames(), label).not.toContain("None Preview");
    }
    await fixture.getByRole("button", { name: "All", exact: true }).click();
    expect(await shownNames()).toContain("None Preview");
  } finally {
    await context.close();
  }
});

homeTest(
  "work filter binder is inert without JS and quiet with it",
  async ({ browser, page }, testInfo) => {
    chromiumOnly(testInfo);
    const baseURL = String(testInfo.project.use.baseURL);
    // The binder is one hidden image that cannot load, in the served HTML.
    const html = await (await page.request.get(`${baseURL}/work`)).text();
    expect(html.match(/src="data:,"/g) ?? []).toHaveLength(1);

    // Without JavaScript it does nothing: all four, All pressed, "4 projects".
    const plain = await browser.newContext({
      baseURL,
      javaScriptEnabled: false,
      viewport: SIZES[1440],
    });
    try {
      const bare = await plain.newPage();
      await bare.goto("/work");
      await expect(bare.locator('[data-work] img[src="data:,"]')).toHaveCount(
        1
      );
      await expect(bare.locator('[data-work] img[src="data:,"]')).toBeHidden();
      expect(await state(bare)).toEqual({
        pressed: ["All"],
        count: "4 projects",
        shown: 4,
      });
    } finally {
      await plain.close();
    }

    // With JavaScript, on a direct visit and after a client-side navigation:
    // no console error, no page error and no failed request or error status.
    const problems: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error") problems.push(`console: ${m.text()}`);
    });
    page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
    page.on("requestfailed", (r) =>
      problems.push(`failed: ${r.url()} ${r.failure()?.errorText}`)
    );
    page.on("response", (r) => {
      if (r.status() >= 400) problems.push(`${r.status()}: ${r.url()}`);
    });
    await open(page, "/work", 1440);
    await expect(page.locator('[data-work] img[src="data:,"]')).toHaveCount(1);
    await open(page, "/", 1440);
    await page
      .getByRole("banner")
      .getByRole("link", { name: "Work", exact: true })
      .click();
    await page.waitForURL((url) => url.pathname === "/work");
    await page.waitForLoadState("networkidle");
    await expect(page.locator('[data-work] img[src="data:,"]')).toHaveCount(1);
    // The filter has mounted once pressing a button takes effect.
    await page.getByRole("button", { name: "In QA" }).click();
    await expect(page.locator("[data-work] p[aria-live]")).toHaveText(
      "2 of 4 projects"
    );
    expect(problems).toEqual([]);
  }
);

homeTest(
  "work filter reads the rows when a button is pressed, not when it binds",
  async ({ page }, testInfo) => {
    chromiumOnly(testInfo);
    const baseURL = String(testInfo.project.use.baseURL);
    // The shipped binder, taken from the served page, placed in a fixture
    // before any row exists (as when the image error fires mid-parse).
    const html = await (await page.request.get(`${baseURL}/work`)).text();
    const binder = html.match(/<img src="data:,"[^>]*onerror="[^"]*">/)?.[0];
    expect(binder, "binder in the served HTML").toBeTruthy();
    const buttons = ["All", "Live", "In QA", "In development"]
      .map((label) => `<button type="button">${label}</button>`)
      .join("");
    await page.route("**/binder-fixture", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><div data-work><div role="group">${buttons}</div><p aria-live="polite">0 projects</p><ol id="rows"></ol>${binder}</div>`,
      })
    );
    await page.goto("/binder-fixture");
    // Wait until the handler has bound; the list is still empty.
    await page.waitForFunction(
      () =>
        (
          document.querySelector(
            "[data-work] button"
          ) as HTMLButtonElement | null
        )?.onclick != null
    );
    expect(await page.locator("li").count()).toBe(0);
    // The rows arrive after binding.
    await page.evaluate(() => {
      document.getElementById("rows")!.innerHTML = ["live", "in-qa", "in-qa"]
        .map((s) => `<li data-status="${s}">${s}</li>`)
        .join("");
    });
    await page.getByRole("button", { name: "In QA" }).click();
    await expect(page.locator("[data-work] p")).toHaveText("2 of 3 projects");
    await expect(page.locator("li[data-status]:visible")).toHaveCount(2);
    await page.getByRole("button", { name: "All", exact: true }).click();
    await expect(page.locator("[data-work] p")).toHaveText("3 projects");
    await expect(page.locator("li[data-status]:visible")).toHaveCount(3);
  }
);

// ---------------------------------------------------------------------------
// AC5

homeTest(
  "structure and budget",
  async ({ page, browser, baseURL }, testInfo) => {
    chromiumOnly(testInfo);
    for (const route of ["/", "/work"]) {
      for (const width of [1440, 390] as const) {
        await open(page, route, width);
        const levels = await page
          .locator("h1, h2, h3, h4, h5, h6")
          .evaluateAll((els) => els.map((el) => Number(el.tagName.slice(1))));
        expect(levels[0], `${route} at ${width}`).toBe(1);
        for (let i = 1; i < levels.length; i++)
          expect(
            levels[i] - levels[i - 1],
            `${route} at ${width}: h${levels[i - 1]} then h${levels[i]}`
          ).toBeLessThanOrEqual(1);
        // The detector runs on the page as drawn, nothing hidden. Holly's
        // stack of four prints (PRV-9) reads as a card grid on the home (it
        // does at the PR base too, and the section is out of this ticket's
        // scope): exactly that one stack, of four equal prints inside
        // Holly's section, is set aside, and any other grid fails.
        const holly = (
          await detectCards(page, '[data-board-section="home/holly"]')
        ).grids;
        expect(holly.length, `${route} at ${width}: Holly's grids`).toBe(
          route === "/" ? 1 : 0
        );
        for (const g of holly) expect(g.count).toBe(4);
        // Only Holly's own stack is set aside: every grid on the page that
        // looks like it (same parent description and size) must be that one
        // stack, so a second grid cannot hide behind the same description.
        const key = (g: {
          parent: string;
          count: number;
          width: number;
          height: number;
        }) => `${g.parent}|${g.count}|${g.width}|${g.height}`;
        const exempt = new Set(holly.map(key));
        const all = (await detectCards(page)).grids;
        expect(
          all.filter((g) => exempt.has(key(g))).length,
          `${route} at ${width}: exactly the Holly stack is exempt`
        ).toBe(holly.length);
        const others = all.filter((g) => !exempt.has(key(g)));
        expect(others, `${route} at ${width}`).toEqual([]);
      }
    }
    // JS within the baseline (3% over the recorded current).
    const current = perfBaseline.current as Record<string, number>;
    for (const route of ["/", "/work"]) {
      const { bytes } = await firstLoadJs(browser, baseURL!, route);
      expect(bytes, route).toBeLessThanOrEqual(1.03 * current[route]);
      // The stricter bound binds PRV-11's own PR only; a later PR is held to
      // the inherited budget above.
      if ("range" in ownPr())
        expect(bytes, route).toBeLessThanOrEqual(current[route]);
    }
  }
);

// ---------------------------------------------------------------------------
// AC6

homeTest(
  "demos load on pick at /, Every project link",
  async ({ page }, testInfo) => {
    chromiumOnly(testInfo);
    expect(flags.rangeHome).toBe(true);
    await open(page, "/", 1440);
    // A fresh load mounts no demo; picking Mobile mounts the habit tracker.
    await expect(page.locator("[data-lab-demo]")).toHaveCount(0);
    const tab = page.locator("#range-categories button").nth(2);
    await tab.click();
    await expect(tab).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator('[data-lab-demo="habit-tracker"]')).toBeVisible();

    // The opener's Every project link reaches #work.
    for (const width of [1440, 390] as const) {
      await open(page, "/", width);
      const link = page
        .locator('[data-board-section="home/opener"]')
        .getByRole("link", { name: "Every project", exact: true });
      await expect(link).toHaveAttribute("href", "#work");
      await link.click();
      await expect(page).toHaveURL(/#work$/);
      await expect(page.locator("#work")).toBeInViewport();
    }
  }
);

// ---------------------------------------------------------------------------
// AC7

homeTest("work previews", async ({ page, site }, testInfo) => {
  chromiumOnly(testInfo);
  // The fixture site builds before the test body runs; a loaded machine needs the room.
  homeTest.setTimeout(600_000);
  const FRAME = {
    1440: { width: 176, height: 110 },
    390: { width: 88, height: 88 },
  } as const;
  for (const [origin, label] of [
    [String(testInfo.project.use.baseURL), "real"],
    [site.url, "fixture"],
  ] as const) {
    const context = await page.context().browser()!.newContext({
      baseURL: origin,
    });
    const p = await context.newPage();
    await p.route("https://res.cloudinary.com/**", (route) =>
      route.fulfill({ status: 200, contentType: "image/png", body: PNG })
    );
    await stubVercelInsights(p);
    const rows = (title: string) =>
      p.locator("main li[data-status]").filter({
        has: p.getByRole("heading", { level: 2, name: title, exact: true }),
      });
    for (const width of [1440, 390] as const) {
      await p.setViewportSize(SIZES[width]);
      await p.goto("/work", { waitUntil: "networkidle" });
      // The title is a heading on desktop and a line of text on a phone
      // (as the boards draw it), so a row is found by its title link.
      const titles = await p
        .locator("main li[data-status] a[href^='/work/']:not([aria-label])")
        .evaluateAll((links) =>
          links.map((a) => a.textContent ?? "").filter(Boolean)
        );
      for (const title of [...new Set(titles)]) {
        const frame = p
          .locator("main li[data-status]")
          .filter({ has: p.getByRole("link", { name: title, exact: true }) })
          .locator("> :first-child");
        const box = (await frame.boundingBox())!;
        expect(box.width, `${label} ${title} at ${width}`).toBeCloseTo(
          FRAME[width].width,
          0
        );
        expect(box.height, `${label} ${title} at ${width}`).toBeCloseTo(
          FRAME[width].height,
          0
        );
      }
    }
    if (label === "real") {
      await p.setViewportSize(SIZES[1440]);
      await p.goto("/work", { waitUntil: "networkidle" });
      const tt = rows("Tally & Trace").locator("img");
      await expect(tt).toHaveCount(1);
      await expect(tt).toHaveAttribute(
        "src",
        /\/work\/tallyandtrace\/lead-1440\.webp$/
      );
      await expect(tt).toHaveAttribute("alt", /^The Tally & Trace dashboard/);
      await expect(tt).toHaveAttribute("width", /^\d+$/);
      await expect(tt).toHaveAttribute("height", /^\d+$/);
    } else {
      await p.setViewportSize(SIZES[1440]);
      await p.goto("/work", { waitUntil: "networkidle" });
      const img = async (title: string) => {
        const el = rows(title).locator("img");
        await expect(el).toHaveCount(1);
        return el.evaluate((e) => {
          const i = e as HTMLImageElement;
          return {
            src: i.getAttribute("src") ?? "",
            srcset: i.getAttribute("srcset") ?? "",
            sizes: i.getAttribute("sizes") ?? "",
            width: i.getAttribute("width"),
            height: i.getAttribute("height"),
            alt: i.getAttribute("alt") ?? "",
          };
        });
      };
      // Lead and thumbnail: the lead.
      const both = await img("Both Preview");
      // A case's own file is resolved by the loader helper as it is: that
      // file, with no resized candidates.
      expect(both.src).toBe("/work/tallyandtrace/lead-1440.webp");
      expect(both.srcset).toBe("");
      expect(both.src).not.toContain("zz-both-thumb");
      // Thumbnail only: the thumbnail, resolved by the site's loader to
      // Cloudinary's transformation at each candidate width.
      const thumb = await img("Thumb Preview");
      // A candidate ends in its width descriptor; the transformation has commas.
      const candidates = thumb.srcset.split(/(?<=\d+w),\s*/);
      expect(candidates.length).toBeGreaterThan(1);
      for (const c of candidates)
        expect(c).toMatch(
          /^https:\/\/res\.cloudinary\.com\/dg0t8ipwi\/(?:[\w.,-]+\/)*?upload\/f_auto,q_auto,w_\d+\/(?:[\w.,-]+\/)*zz-thumb-only\.png \d+w$/
        );
      expect(thumb.src).toMatch(
        /\/upload\/f_auto,q_auto,w_\d+\/(?:[\w.,-]+\/)*zz-thumb-only\.png$/
      );
      expect(thumb.sizes).toBe("(min-width: 768px) 11rem, 5.5rem");
      // Neither: the neutral frame, no image.
      await expect(rows("None Preview").locator("img")).toHaveCount(0);
      await expect(rows("None Preview")).toContainText("Preview to come");
      for (const found of [both, thumb]) {
        expect(Number(found.width)).toBeGreaterThan(0);
        expect(Number(found.height)).toBeGreaterThan(0);
        expect(found.alt.length).toBeGreaterThan(8);
      }
    }
    await context.close();
  }
});

// ---------------------------------------------------------------------------
// AC8

const SCOPE = [
  "components/home/",
  "components/work/",
  "components/ui/StatusText.tsx",
  "components/blog/PostTeaser.tsx",
  "app/page.tsx",
  "app/work/page.tsx",
  "app/preview/home/",
  "lib/flags.ts",
  URLS_FILE,
  "e2e/home.spec.ts",
  "e2e/homepage.spec.ts",
  "e2e/support/home.ts",
  "e2e/fixtures/perf-baseline.json",
  "e2e/range.spec.ts",
  "e2e/lab.spec.ts",
  "e2e/outcomes.spec.ts",
  "e2e/real-plates.spec.ts",
  "e2e/people.spec.ts",
  "e2e/photo-bundle.spec.ts",
  "e2e/guards.spec.ts",
  "e2e/case-template.spec.ts",
  "e2e/support/perf.ts",
  "e2e/chrome.spec.ts",
  "e2e/design-tokens.spec.ts",
  "e2e/image-chunk.spec.ts",
  "e2e/writing.spec.ts",
  "docs/tickets/PRV-11.md",
  SECTIONS,
  MERGED,
  // The signed rows D28-D35 and the references regen rewrote for them: the
  // work and home boards' references for the states those rows name, and
  // spec.json that records them. Exact paths, so any other reference fails.
  "e2e/fidelity-harness.spec.ts",
  "docs/boards/deviations.md",
  "docs/boards/spec.json",
  "docs/boards/ref/pages-work-desktop/work.contact-filter-dev-1440-dark.webp",
  "docs/boards/ref/pages-work-desktop/work.contact-filter-dev-1440-light.webp",
  "docs/boards/ref/pages-work-desktop/work.list-default-1440-dark.webp",
  "docs/boards/ref/pages-work-desktop/work.list-default-1440-light.webp",
  "docs/boards/ref/pages-work-desktop/work.list-filter-dev-1440-dark.webp",
  "docs/boards/ref/pages-work-desktop/work.list-filter-dev-1440-light.webp",
  "docs/boards/ref/pages-work-desktop/work.list-filter-live-1440-dark.webp",
  "docs/boards/ref/pages-work-desktop/work.list-filter-live-1440-light.webp",
  "docs/boards/ref/pages-work-desktop/work.list-filter-qa-1440-dark.webp",
  "docs/boards/ref/pages-work-desktop/work.list-filter-qa-1440-light.webp",
  "docs/boards/ref/pages-work-phone/work.list-default-390-dark.webp",
  "docs/boards/ref/pages-work-phone/work.list-default-390-light.webp",
  "docs/boards/ref/pages-work-phone/work.list-filter-dev-390-dark.webp",
  "docs/boards/ref/pages-work-phone/work.list-filter-dev-390-light.webp",
  "docs/boards/ref/pages-work-phone/work.list-filter-live-390-dark.webp",
  "docs/boards/ref/pages-work-phone/work.list-filter-live-390-light.webp",
  "docs/boards/ref/pages-work-phone/work.list-filter-qa-390-dark.webp",
  "docs/boards/ref/pages-work-phone/work.list-filter-qa-390-light.webp",
  "docs/boards/ref/range-dark-desktop/home.work-default-1440-dark.webp",
  "docs/boards/ref/range-light-desktop/home.work-default-1440-light.webp",
  "docs/boards/ref/range-phone/home.work-default-390-dark.webp",
  "docs/boards/ref/range-phone/home.work-default-390-light.webp",
  "docs/boards/ref/range-phone/home.work-plate-prev-390-dark.webp",
  "docs/boards/ref/range-phone/home.work-tab-ai-390-light.webp",
];
const outsideScope = (files: string[]) =>
  files.filter(
    (f) => !SCOPE.some((s) => (s.endsWith("/") ? f.startsWith(s) : f === s))
  );
const showAt = (sha: string, file: string) => git(["show", `${sha}:${file}`]);
const existsAt = (sha: string, file: string) =>
  gitOk(["cat-file", "-e", `${sha}:${file}`]);

/** The PR this suite was written for: its base does not hold this file yet. */
function ownPr(): { range: PrRange } | { skip: string } {
  const range = prRange();
  if (!range) return { skip: "a push build has no PR to judge" };
  if (existsAt(range.base, "e2e/home.spec.ts"))
    return { skip: `${range.base} already holds e2e/home.spec.ts` };
  return { range };
}

async function walk(
  browser: Browser,
  origin: string,
  route: string
): Promise<
  Walk & {
    menus: Record<"header" | "phone" | "footer", string[]>;
  }
> {
  const context = await browser.newContext({
    viewport: SIZES[1440],
    baseURL: origin,
  });
  try {
    const page = await context.newPage();
    await stubVercelInsights(page);
    const response = await page.goto(route);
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
    // Each menu on its own: the header's, the phone menu's and the footer's,
    // as label and destination pairs in drawn order (a hidden menu is read
    // from the markup), so a link removed from one cannot hide behind
    // another that still holds it.
    const menus = await page.evaluate(() => {
      const links = (root: Element | null) => [
        ...(root?.querySelectorAll("a[href]") ?? []),
      ];
      const pairs = (anchors: Element[]) =>
        anchors.map((el) => {
          const a = el as HTMLAnchorElement;
          const url = new URL(a.href);
          const to =
            url.origin === location.origin
              ? `${url.pathname}${url.search}${url.hash}`
              : url.href;
          const label = (a.getAttribute("aria-label") ?? a.textContent ?? "")
            .replace(/\s+/g, " ")
            .trim();
          return `${label} -> ${to}`;
        });
      const header = document.querySelector(
        '[data-board-section="chrome/header"]'
      );
      const phone = header?.querySelector("[popover] nav") ?? null;
      const popover = header?.querySelector("[popover]") ?? null;
      // Every header anchor outside the popover: the wordmark and the
      // desktop nav, in drawn order.
      const outside = [...(header?.querySelectorAll("a[href]") ?? [])].filter(
        (a) => !popover || !popover.contains(a)
      );
      return {
        header: pairs(outside),
        phone: pairs(links(phone)),
        footer: pairs(
          links(document.querySelector('[data-board-section="chrome/footer"]'))
        ),
      };
    });
    return { statuses, destinations, menus };
  } finally {
    await context.close();
  }
}

homeTest("changes stay within PRV-11 scope", async ({ browser }, testInfo) => {
  chromiumOnly(testInfo);
  homeTest.setTimeout(1_200_000);

  // Controls: the allowlist catches a stray path and passes the listed ones.
  expect(
    outsideScope([
      "components/home/ProjectList.tsx",
      "components/range/Plate.tsx",
      "app/preview/home/page.tsx",
      "app/blog/page.tsx",
      "docs/boards/spec.json",
      "docs/boards/ref/range-phone/home.work-default-390-dark.webp",
      "docs/boards/ref/pages-about-desktop/about.believe-default-1440-light.webp",
      "e2e/real-plates.spec.ts",
      "e2e/cv.spec.ts",
    ])
  ).toEqual([
    "components/range/Plate.tsx",
    "app/blog/page.tsx",
    "docs/boards/ref/pages-about-desktop/about.believe-default-1440-light.webp",
    "e2e/cv.spec.ts",
  ]);

  const own = ownPr();
  if ("skip" in own) {
    testInfo.annotations.push({
      type: "not bound",
      description: `${own.skip}; PRV-11's scope is checked on its own PR.`,
    });
    return;
  }
  const { base, head } = own.range;
  const files = git(["diff", "--name-only", "--no-renames", base, head])
    .split("\n")
    .filter(Boolean);
  expect(outsideScope(files)).toEqual([]);

  // What is removed, and what stays.
  for (const gone of [
    "components/home/Hero.tsx",
    "components/home/ProjectCard.tsx",
    "components/home/LatestBlogPosts.tsx",
    "app/preview/home/page.tsx",
    "e2e/homepage.spec.ts",
  ])
    expect(existsAt(head, gone), gone).toBe(false);
  expect(existsAt(head, "e2e/home.spec.ts")).toBe(true);
  expect(read("e2e/support/home.ts")).toContain('HOME_ROUTE = "/"');

  // urls.json: only the /preview/home entry is removed.
  const urlsBefore = JSON.parse(showAt(base, URLS_FILE)) as { urls: string[] };
  const urlsAfter = JSON.parse(showAt(head, URLS_FILE)) as { urls: string[] };
  expect(urlsAfter).toEqual({
    ...urlsBefore,
    urls: urlsBefore.urls.filter((u) => u !== "/preview/home"),
  });
  expect(urlsBefore.urls).toContain("/preview/home");

  // lib/flags.ts: only rangeHome.
  expect(showAt(head, "lib/flags.ts")).toBe(
    showAt(base, "lib/flags.ts").replace("rangeHome: false", "rangeHome: true")
  );
  expect(showAt(base, "lib/flags.ts")).toContain("rangeHome: false");

  // PostTeaser: only its card styling.
  const teaser = "components/blog/PostTeaser.tsx";
  const squash = (text: string) => text.replace(/\s+/g, "");
  expect(squash(showAt(head, teaser))).toBe(
    squash(
      showAt(base, teaser).replace(
        "group flex h-full flex-col border border-line bg-surface p-6 transition-colors hover:border-line-strong",
        "group flex h-full flex-col"
      )
    )
  );
  expect(showAt(base, teaser)).toContain("border border-line bg-surface");

  // Every URL at the base keeps its status and its shared navigation, apart
  // from / (the new home) and /preview/home (now 404).
  const served = await startSite(exportCommit(base), "base");
  try {
    const headURL = String(testInfo.project.use.baseURL);
    for (const route of urlsBefore.urls) {
      if (route === "/preview/home") {
        const gone = await (await fetch(`${headURL}${route}`)).status;
        expect(gone).toBe(404);
        continue;
      }
      const before = await walk(browser, served.url, route);
      const after = await walk(browser, headURL, route);
      expect(walkDifferences(before, after), route).toEqual([]);
      // Each menu keeps its own labels and destinations.
      for (const menu of ["header", "phone", "footer"] as const) {
        expect(
          before.menus[menu].length,
          `${route} ${menu} at the base`
        ).toBeGreaterThan(0);
        expect(after.menus[menu], `${route} ${menu}`).toEqual(
          before.menus[menu]
        );
      }
    }
  } finally {
    served.stop();
  }
});

// ---------------------------------------------------------------------------
// AC9

homeTest("PRV-11 fidelity rows", async ({ browser }, testInfo) => {
  chromiumOnly(testInfo);
  homeTest.setTimeout(900_000);
  const sections = JSON.parse(read(SECTIONS)) as Sections;
  const mine = sections.rows.filter((r) => r.ticket === "PRV-11");
  expect(mine.map((r) => r.id)).toEqual(PRV11_ROWS);
  for (const row of mine) expect(row.built, row.id).toBe(true);
  // No row still points at the preview.
  expect(sections.rows.filter((r) => r.route === "/preview/home")).toEqual([]);
  expect(JSON.parse(read(MERGED))).toContain("PRV-11");

  const own = ownPr();
  if ("range" in own) {
    const { range } = own;
    const before = JSON.parse(showAt(range.base, SECTIONS)) as Sections;
    // Nothing added or removed; only the PRV-11 built flags and the preview
    // routes differ.
    expect(sections.rows.map((r) => r.id)).toEqual(
      before.rows.map((r) => r.id)
    );
    // `render` entries (the signed count lines, PRV-46) are compared apart:
    // work/list gains exactly the four below and no other row's changes.
    const renderOf = (r: object) => (r as { render?: unknown }).render;
    const withoutRender = <R extends object>(r: R): R => {
      const rest = { ...r } as R & { render?: unknown };
      delete rest.render;
      return rest;
    };
    for (const row of sections.rows) {
      const was = renderOf(before.rows.find((b) => b.id === row.id)!);
      if (row.id === "work/list")
        expect(renderOf(row), row.id).toEqual([
          ...((was as object[] | undefined) ?? []),
          { text: "10 projects" },
          { text: "4 of 10 projects" },
          { text: "3 of 10 projects" },
          { text: "2 of 10 projects" },
        ]);
      else expect(renderOf(row), `${row.id} render`).toEqual(was);
    }
    const strip = (s: Sections) => ({
      ...s,
      rows: s.rows
        .map((row) => withoutRender(row))
        .map((r) => ({
          ...r,
          built: r.ticket === "PRV-11" ? false : r.built,
          route: r.route === "/preview/home" ? "/" : r.route,
        })),
    });
    expect(strip(sections)).toEqual(strip(before));
    for (const row of before.rows.filter((r) => r.ticket === "PRV-11"))
      expect(row.built, `${row.id} at the base`).toBe(false);
    expect(JSON.parse(showAt(range.base, MERGED))).not.toContain("PRV-11");
    expect(JSON.parse(read(MERGED))).toEqual([
      ...JSON.parse(showAt(range.base, MERGED)),
      "PRV-11",
    ]);
  }

  // The inherited check on these rows, in every state they draw, at both
  // widths and in both themes.
  // A width that no board draws is skipped (the contact call is drawn at 1440
  // only), and is listed in the PR for QA.
  const wanted: string[] = [];
  for (const row of mine)
    for (const width of ["1440", "390"] as const)
      for (const theme of ["light", "dark"] as const) {
        if (!row.sources[width]?.[theme]?.board) continue;
        for (const state of rowStates(sections, row, width))
          wanted.push(`${row.id} ${state} ${width} ${theme}`);
      }
  const states = [...new Set(wanted.map((w) => w.split(" ")[1]))];
  const result = await checkSite({
    dir: path.join(ROOT, "docs/boards"),
    baseURL: String(testInfo.project.use.baseURL),
    browser,
    only: { rows: PRV11_ROWS, states, rm: false },
  });
  for (const comparison of wanted) expect(result.checked).toContain(comparison);
  expect(result.failures.map(describeFailure)).toEqual([]);
});

// ---------------------------------------------------------------------------
// AC10

homeTest(
  "recorded JS matches measurements",
  async ({ browser, baseURL }, testInfo) => {
    chromiumOnly(testInfo);
    const current = perfBaseline.current as Record<string, number>;
    for (const route of ["/", "/work"] as const) {
      expect(BUDGET_ROUTES).toContain(route);
      const { status, bytes } = await firstLoadJs(browser, baseURL!, route);
      expect(status, route).toBe(200);
      // The exact record binds PRV-11's own PR; a later PR is held to the
      // inherited budget (3% over `current`) by the guards.
      if ("range" in ownPr()) expect(bytes, route).toBe(current[route]);
      else expect(bytes, route).toBeLessThanOrEqual(1.03 * current[route]);
    }
  }
);
