import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  expect,
  test,
  type Browser,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { checkSite } from "../scripts/boards/check";
import { describe as describeFailure } from "../scripts/boards/compare";
import { stateName, type Sections } from "../scripts/boards/model";
import { rowStates } from "../scripts/boards/plan";
import { TSX } from "./support/config";
import { git, prRange, ROOT, type PrRange } from "./support/git";
import { stubVercelInsights } from "./support/page";

/**
 * PRV-15: the contact page and form, for clients. Boards:
 * pages-contact-desktop (1440) and pages-contact-phone (390).
 */

const SPEC_FILE = "e2e/contact-form.spec.ts";
const SECTIONS = "docs/boards/sections.json";
const MERGED = "docs/boards/merged.json";
const URLS_FILE = "e2e/fixtures/urls.json";
const BASELINE = "e2e/fixtures/perf-baseline.json";
const TICKET = "docs/tickets/PRV-15.md";
const NO_PR = "a CI build without PR_HEAD_SHA (a push) has no PR to judge";
const PRV15_ROWS = ["contact/form"];

const SIZES = {
  1440: { width: 1440, height: 900 },
  390: { width: 390, height: 844 },
} as const;
type Width = keyof typeof SIZES;
const WIDTHS = [1440, 390] as const;

const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const showJson = <T>(sha: string, file: string): T =>
  JSON.parse(git(["show", `${sha}:${file}`])) as T;

function chromiumOnly(testInfo: TestInfo) {
  test.skip(
    testInfo.project.name !== "chromium",
    "checked once, in Chromium, at the two board widths"
  );
  test.setTimeout(180_000);
}

async function open(page: Page, width: number = 1440) {
  await page.setViewportSize({ width, height: 900 });
  await stubVercelInsights(page);
  await page.goto("/contact", { waitUntil: "load" });
  await page.locator("main").first().waitFor({ state: "visible" });
  // Hydration: the form's submit handler must be attached before a click.
  await page.waitForFunction(() => {
    const form = document.querySelector("form");
    return (
      !!form && Object.keys(form).some((k) => k.startsWith("__reactProps$"))
    );
  });
}

const VALID = {
  name: "Ana Reyes",
  email: "ana@example.com",
  projectGoals: "A booking page for a small clinic.",
};

async function fillValid(page: Page) {
  await page.getByLabel("Your name", { exact: true }).fill(VALID.name);
  await page.getByLabel("Email", { exact: true }).fill(VALID.email);
  await page.getByLabel("The project or idea").fill(VALID.projectGoals);
}

/** Answers every POST to the contact API with `status`, and records each body. */
async function stubApi(page: Page, status: () => number) {
  const bodies: Record<string, unknown>[] = [];
  await page.route("**/api/contact", async (route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.continue();
    bodies.push(request.postDataJSON() as Record<string, unknown>);
    const code = status();
    await route.fulfill({
      status: code,
      contentType: "application/json",
      body: code < 400 ? '{"success":true}' : '{"error":"no"}',
    });
  });
  return bodies;
}

test("labelled fields", async ({ page }) => {
  await open(page);
  const controls = [
    ["f-name", "Your name"],
    ["f-email", "Email"],
    ["f-msg", "The project or idea"],
    ["need-build", "Build something new"],
    ["need-test", "Test something you already have"],
    ["need-both", "Both"],
  ] as const;
  for (const [id, text] of controls) {
    const label = page.locator(`label[for="${id}"]`);
    await expect(label, id).toBeVisible();
    await expect(label, id).toContainText(text);
    await expect(page.locator(`#${id}`), id).toBeVisible();
    await expect(page.getByLabel(text, { exact: true }), id).toHaveAttribute(
      "id",
      id
    );
  }
  await expect(
    page.getByRole("button", { name: "Send message" })
  ).toBeVisible();

  // The honeypot is hidden and sits outside the tab order.
  await expect(page.locator("#website")).toBeHidden();
  await expect(page.locator("#website")).toHaveAttribute("tabindex", "-1");
  await page.locator("#f-name").focus();
  const visited: string[] = [];
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press("Tab");
    visited.push(await page.evaluate(() => document.activeElement?.id ?? ""));
  }
  expect(visited).not.toContain("website");
  expect(visited).toContain("f-msg");
});

test("validation guides", async ({ page }) => {
  await open(page);
  const bodies = await stubApi(page, () => 200);
  const send = page.getByRole("button", { name: "Send message" });

  await send.click();
  await expect(page.locator('form [role="alert"]')).toContainText(
    "Three things need fixing before we can send this."
  );
  await expect(page.locator("#f-name-err")).toHaveText("Enter your name");
  await expect(page.locator("#f-email-err")).toHaveText(
    "Enter an email address, like name@example.com"
  );
  await expect(page.locator("#f-msg-err")).toHaveText(
    "Tell us a little about what you need"
  );
  await expect(page.locator("#f-name")).toBeFocused();
  await expect(page.locator("#f-name")).toHaveAttribute("aria-invalid", "true");

  // Fixing the name moves focus on to the next invalid field.
  await page.getByLabel("Your name", { exact: true }).fill(VALID.name);
  await send.click();
  await expect(page.locator('form [role="alert"]')).toContainText(
    "Two things need fixing before we can send this."
  );
  await expect(page.locator("#f-email")).toBeFocused();

  // A malformed email shows the board's correction.
  await page.getByLabel("Email", { exact: true }).fill("not-an-email");
  await page.getByLabel("The project or idea").fill(VALID.projectGoals);
  await send.click();
  await expect(page.locator('form [role="alert"]')).toContainText(
    "One thing needs fixing before we can send this."
  );
  await expect(page.locator("#f-email-err")).toHaveText(
    "Enter an email address, like name@example.com"
  );
  await expect(page.locator("#f-email")).toBeFocused();

  expect(bodies, "invalid submits make no request").toHaveLength(0);

  // Every optional field blank: the form is valid and sends.
  await page.getByLabel("Email", { exact: true }).fill(VALID.email);
  await send.click();
  await expect(page.getByRole("status")).toBeVisible();
  expect(bodies).toHaveLength(1);
});

test("mocked send", async ({ page }) => {
  const cases = [
    { choice: "Build something new", service: "full-stack" },
    { choice: "Test something you already have", service: "qa" },
    { choice: "Both", service: "full-cycle" },
    { choice: null, service: null },
  ];
  for (const { choice, service } of cases) {
    await open(page);
    const bodies = await stubApi(page, () => 200);
    await fillValid(page);
    if (choice) await page.getByLabel(choice, { exact: true }).check();
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(
      page.getByRole("heading", { name: "Thanks. Your message is with us." }),
      String(choice)
    ).toBeVisible();
    expect(bodies, String(choice)).toHaveLength(1);
    if (service) {
      expect(bodies[0], String(choice)).toEqual({ ...VALID, service });
    } else {
      expect(bodies[0], "no selection").toEqual(VALID);
      expect(bodies[0], "no selection").not.toHaveProperty("service");
    }
  }
});

test("clients only", async ({ page }) => {
  await open(page);
  await expect(page.getByRole("radio")).toHaveCount(3);
  await expect(page.locator("select")).toHaveCount(0);
  const labels = await page.locator("fieldset label").allInnerTexts();
  expect(labels.map((l) => l.trim())).toEqual([
    "Build something new",
    "Test something you already have",
    "Both",
  ]);
  await expect(page.locator("body")).not.toContainText(/employment/i);
  // One note shows at each width; the other copy is not displayed.
  await expect(
    page.getByRole("heading", { name: "Hiring for a role?" })
  ).toHaveCount(1);
  await expect(page.getByRole("link", { name: "Seth's page" })).toHaveAttribute(
    "href",
    "/seth"
  );
  await expect(
    page.getByRole("link", { name: "Christine's page" })
  ).toHaveAttribute("href", "/christine");
  await expect(
    page.getByText("We reply by email within 2 working days.")
  ).toBeVisible();
});

test("failed send can be retried", async ({ page }) => {
  await open(page);
  let status = 500;
  const bodies = await stubApi(page, () => status);
  await fillValid(page);
  await page.getByLabel("Both", { exact: true }).check();
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.locator('form [role="alert"]')).toContainText(
    "That didn't send. Check your connection and press Send message again."
  );
  await expect(page.getByLabel("Your name", { exact: true })).toHaveValue(
    VALID.name
  );
  await expect(page.getByLabel("Email", { exact: true })).toHaveValue(
    VALID.email
  );
  await expect(page.getByLabel("The project or idea")).toHaveValue(
    VALID.projectGoals
  );
  await expect(page.getByLabel("Both", { exact: true })).toBeChecked();
  await expect(
    page.getByRole("button", { name: "Send message" })
  ).toBeEnabled();

  status = 200;
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(
    page.getByRole("heading", { name: "Thanks. Your message is with us." })
  ).toBeVisible();
  expect(bodies).toHaveLength(2);
});

test("still, no framer", async ({ page }) => {
  for (const file of [
    "app/contact/page.tsx",
    "components/contact/ContactForm.tsx",
  ])
    expect(read(file), file).not.toMatch(/framer-motion/);
  await page.setViewportSize(SIZES[1440]);
  await stubVercelInsights(page);
  await page.goto("/contact", { waitUntil: "domcontentloaded" });
  const form = page.locator("form");
  await expect(form).toBeVisible();
  const now = await page.evaluate(() => {
    const f = document.querySelector("form")!;
    const style = getComputedStyle(f.parentElement!);
    return {
      animations: document.getAnimations().length,
      opacity: style.opacity,
      transform: style.transform,
      inline: f.parentElement!.getAttribute("style"),
    };
  });
  expect(now.animations).toBe(0);
  expect(now.opacity).toBe("1");
  expect(now.transform).toBe("none");
  expect(now.inline).toBeNull();
});

// ---------------------------------------------------------------------------
// The real route handler, in this process, with delivery stubbed.

const SERVICE_LABELS = {
  "full-stack": "Build something new",
  qa: "Test something you already have",
  "full-cycle": "Both",
} as const;

/**
 * The real route handler (app/api/contact/route.ts) in a child process under
 * tsx, because Playwright's own JSX transform cannot render the email. Each
 * request gets a stubbed global `fetch` that counts and records every call
 * the Resend client makes, and restores it afterwards. Rate limiting is the
 * route's in-memory limiter, keyed by the x-forwarded-for header.
 */
const ROUTE_RUNNER = `
const { POST } = require(${JSON.stringify(path.join(ROOT, "app/api/contact/route.ts"))});
(async () => {
  process.env.RESEND_API_KEY = "stub-key";
  const out = [];
  for (const { body, ip } of JSON.parse(process.argv[1])) {
    const calls = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      calls.push({ url: String(input), body: String((init && init.body) || "") });
      return new Response(JSON.stringify({ id: "stub-id" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    try {
      const response = await POST(
        new Request("http://localhost/api/contact", {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": ip },
          body: JSON.stringify(body),
        })
      );
      out.push({ status: response.status, text: await response.text(), calls });
    } finally {
      globalThis.fetch = realFetch;
    }
  }
  process.stdout.write("RESULT" + JSON.stringify(out));
})();
`;

interface RouteAnswer {
  status: number;
  text: string;
  calls: { url: string; body: string }[];
}

let ipCounter = 0;
const nextIp = () => `198.51.100.${++ipCounter}`;

/** POSTs each body to the real route, in order, from the given IP (a new one by default). */
function post(bodies: { body: unknown; ip?: string }[]): RouteAnswer[] {
  const requests = bodies.map(({ body, ip }) => ({
    body,
    ip: ip ?? nextIp(),
  }));
  const ran = spawnSync(TSX, ["-e", ROUTE_RUNNER, JSON.stringify(requests)], {
    cwd: ROOT,
    encoding: "utf8",
    env: {
      ...process.env,
      UPSTASH_REDIS_REST_URL: "",
      UPSTASH_REDIS_REST_TOKEN: "",
    },
  });
  const out = /RESULT([\s\S]*)$/.exec(ran.stdout);
  if (!out)
    throw new Error(`the route runner failed:\n${ran.stdout}${ran.stderr}`);
  return JSON.parse(out[1]) as RouteAnswer[];
}

test("client enquiry API and email", () => {
  const services = ["full-stack", "qa", "full-cycle", undefined] as const;
  const answers = post([
    ...services.map((service) => ({
      body: { ...VALID, ...(service ? { service } : {}) },
    })),
    { body: { ...VALID, service: "employment" } },
  ]);
  services.forEach((service, i) => {
    const sent = answers[i];
    expect(sent.status, String(service)).toBe(200);
    expect(sent.calls, String(service)).toHaveLength(1);
    const email = (JSON.parse(sent.calls[0].body) as { html: string }).html;
    expect(email, String(service)).toContain(VALID.name);
    expect(email, String(service)).toContain(VALID.email);
    expect(email, String(service)).toContain(VALID.projectGoals);
    if (service)
      expect(email, String(service)).toContain(SERVICE_LABELS[service]);
    else
      for (const label of Object.values(SERVICE_LABELS))
        expect(email, "no service chosen").not.toContain(label);
  });

  const employment = answers[4];
  expect(employment.status).toBe(400);
  expect(employment.text).toContain("service");
  expect(employment.calls).toHaveLength(0);
});

test("contact API safeguards stay in place", () => {
  const ip = nextIp();
  const answers = post([
    { body: { ...VALID, name: undefined } },
    { body: { ...VALID, email: undefined } },
    { body: { ...VALID, projectGoals: undefined } },
    { body: { ...VALID, email: "not-an-email" } },
    { body: { ...VALID, website: "https://spam.example" } },
    // Five requests an IP are served, the sixth is limited.
    ...[1, 2, 3, 4, 5, 6].map(() => ({ body: VALID, ip })),
  ]);
  const [noName, noEmail, noGoals, badEmail, trapped, ...burst] = answers;
  for (const [name, answer] of Object.entries({
    noName,
    noEmail,
    noGoals,
    badEmail,
  })) {
    expect(answer.status, name).toBe(400);
    expect(answer.calls, name).toHaveLength(0);
  }
  expect(trapped.status).toBe(200);
  expect(trapped.calls).toHaveLength(0);
  expect(burst.slice(0, 5).map((a) => a.status)).toEqual([
    200, 200, 200, 200, 200,
  ]);
  expect(burst[5].status).toBe(429);
  expect(burst[5].calls).toHaveLength(0);
});

// ---------------------------------------------------------------------------
// The scope, against the PR base.

/** The PR this suite was written for: the one that adds PRV-15 to merged.json. */
function ownPr(): { range: PrRange } | { skip: string } {
  const range = prRange();
  if (!range) return { skip: NO_PR };
  const at = (sha: string) => {
    try {
      return showJson<string[]>(sha, MERGED);
    } catch {
      return [];
    }
  };
  if (at(range.base).includes("PRV-15"))
    return { skip: `${range.base} already merged PRV-15` };
  return { range };
}

/** Everything a PRV-15 diff may touch. */
const WHOLE = [
  "components/contact/ContactForm.tsx",
  "app/contact/page.tsx",
  "app/api/contact/route.ts",
  "lib/email.tsx",
  "types/index.ts",
  SPEC_FILE,
  BASELINE,
  SECTIONS,
  MERGED,
  TICKET,
];

const outsideScope = (changes: [string, string][]) =>
  changes.filter(([, file]) => !WHOLE.includes(file)).map((c) => c.join(" "));

/** The `service` line of ContactFormData, and the text with it blanked. */
function serviceOf(source: string) {
  const body = /export interface ContactFormData \{[^}]*\}/.exec(source)![0];
  const line = /^ *service\??: [^;]*;$/m.exec(body)![0];
  return {
    members: [...line.matchAll(/"([^"]+)"/g)].map((m) => m[1]),
    rest: source.replace(line, "  service: <blank>;"),
  };
}

function linkOrCopyTree(src: string, dest: string): void {
  const linked = spawnSync("cp", ["-al", src, dest], { encoding: "utf8" });
  if (linked.status === 0) return;
  rmSync(dest, { recursive: true, force: true });
  const copied = spawnSync("cp", ["-a", src, dest], { encoding: "utf8" });
  if (copied.status !== 0) throw new Error(`cannot copy ${src}`);
}

/** A free port in 4400 to 4499. */
async function freePort(): Promise<number> {
  for (let port = 4480; port < 4500; port++) {
    const free = await new Promise<boolean>((resolve) => {
      const probe = createServer();
      probe.once("error", () => resolve(false));
      probe.listen(port, () => probe.close(() => resolve(true)));
    });
    if (free && String(port) !== process.env.E2E_PORT) return port;
  }
  throw new Error("no free port in 4480 to 4499");
}

/** Exports `sha` to a temp dir, builds it and serves it. */
async function serveCommit(
  sha: string
): Promise<{ url: string; stop: () => void }> {
  const dir = mkdtempSync(path.join(tmpdir(), "prv15-base-"));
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
  const env = {
    ...process.env,
    NEXT_TELEMETRY_DISABLED: "1",
    RESEND_API_KEY: process.env.RESEND_API_KEY ?? "dummy-key-for-build",
  };
  const built = spawnSync("npm", ["run", "build"], {
    cwd: dir,
    encoding: "utf8",
    env,
    timeout: 540_000,
  });
  if (built.status !== 0)
    throw new Error(
      `base build failed:\n${built.stdout}${built.stderr}`.slice(-3000)
    );
  const port = await freePort();
  const server = spawn(
    path.join(dir, "node_modules/.bin/next"),
    ["start", "-p", String(port)],
    { cwd: dir, env, stdio: "ignore" }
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
      throw new Error("base server did not start");
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return { url, stop };
}

/** The header's and footer's links, in order, at one width. */
async function chromeLinks(browser: Browser, origin: string, width: Width) {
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

/** Where a URL ends: its first answer, and the status after following redirects. */
async function answer(origin: string, route: string) {
  const first = await fetch(`${origin}${route}`, { redirect: "manual" });
  const final = await fetch(`${origin}${route}`, { redirect: "follow" });
  return {
    status: first.status,
    location: (first.headers.get("location") ?? "").replace(
      /^https?:\/\/localhost:\d+/,
      ""
    ),
    final: final.status,
  };
}

test("changes stay within PRV-15 scope", async ({
  browser,
  baseURL,
}, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(1_200_000);
  const own = ownPr();
  test.skip(
    "skip" in own,
    `${"skip" in own ? own.skip : ""}: PRV-15's scope is checked on its own PR.`
  );
  const { base, head } = (own as { range: PrRange }).range;
  const changes = git(["diff", "--name-status", "--no-renames", base, head])
    .split("\n")
    .filter(Boolean)
    .map((l) => l.split("\t") as [string, string]);
  expect(outsideScope(changes)).toEqual([]);

  // Control: the boundary catches what it should, and lets through what it should.
  expect(
    outsideScope([
      ["M", "components/contact/ContactForm.tsx"],
      ["M", "components/layout/Header.tsx"],
      ["M", "docs/tickets/PRV-14.md"],
      ["M", "e2e/guards.spec.ts"],
      ["A", "perf-baseline.json"],
      ["M", TICKET],
      ["M", BASELINE],
    ])
  ).toEqual([
    "M components/layout/Header.tsx",
    "M docs/tickets/PRV-14.md",
    "M e2e/guards.spec.ts",
    "A perf-baseline.json",
  ]);

  // types/index.ts: only the service line, and exactly the three client values.
  const before = serviceOf(git(["show", `${base}:types/index.ts`]));
  const after = serviceOf(git(["show", `${head}:types/index.ts`]));
  expect(after.rest).toBe(before.rest);
  expect(after.members).toEqual(["full-stack", "qa", "full-cycle"]);
  expect(
    serviceOf(
      git(["show", `${head}:types/index.ts`]).replace(
        '"full-cycle";',
        '"full-cycle" | "employment";'
      )
    ).members,
    "the check sees an extra member"
  ).not.toEqual(["full-stack", "qa", "full-cycle"]);

  // sections.json changes only the contact rows' built flags.
  const sBefore = showJson<Sections>(base, SECTIONS);
  const sAfter = showJson<Sections>(head, SECTIONS);
  const strip = (s: Sections) => ({
    ...s,
    rows: s.rows.map((r) =>
      PRV15_ROWS.includes(r.id) ? { ...r, built: false } : r
    ),
  });
  expect(strip(sAfter)).toEqual(strip(sBefore));
  expect(
    sAfter.rows.filter((r) => r.ticket === "PRV-15").map((r) => r.id)
  ).toEqual(PRV15_ROWS);
  for (const id of PRV15_ROWS) {
    expect(sBefore.rows.find((r) => r.id === id)?.built, id).toBe(false);
    expect(sAfter.rows.find((r) => r.id === id)?.built, id).toBe(true);
  }
  // merged.json gains PRV-15, once, and nothing else.
  const mBefore = showJson<string[]>(base, MERGED);
  const mAfter = showJson<string[]>(head, MERGED);
  expect(mAfter).toEqual([...mBefore, "PRV-15"]);
  expect(mAfter.filter((t) => t === "PRV-15")).toHaveLength(1);

  // Every base URL answers as it did, and the shared navigation is unchanged.
  const urls = showJson<{ urls: string[] }>(base, URLS_FILE).urls;
  expect(showJson<{ urls: string[] }>(head, URLS_FILE).urls).toEqual(urls);
  const served = await serveCommit(base);
  try {
    for (const route of urls) {
      const was = await answer(served.url, route);
      const now = await answer(String(baseURL), route);
      expect(now, route).toEqual(was);
    }
    for (const width of WIDTHS) {
      const was = await chromeLinks(browser, served.url, width);
      const now = await chromeLinks(browser, String(baseURL), width);
      expect(now.header, `header at ${width}`).toEqual(was.header);
      expect(now.footer, `footer at ${width}`).toEqual(was.footer);
    }
  } finally {
    served.stop();
  }
});

test("PRV-15 fidelity rows", async ({ browser }, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(900_000);
  const sections = JSON.parse(read(SECTIONS)) as Sections;
  const mine = sections.rows.filter((r) => r.ticket === "PRV-15");
  expect(mine.map((r) => r.id)).toEqual(PRV15_ROWS);
  for (const row of mine) expect(row.built, row.id).toBe(true);
  const merged = JSON.parse(read(MERGED)) as string[];
  expect(merged).toContain("PRV-15");
  // Every comparison the harness owes these rows: each state the row draws
  // at a width, in both themes, with motion and again with reduced motion.
  const owed = (state: string) => {
    const ticket = sections.states[state]?.ticket;
    return !ticket || merged.includes(ticket);
  };
  const wanted: string[] = [];
  for (const id of PRV15_ROWS) {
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
    only: { rows: PRV15_ROWS },
  });
  // The run checked exactly these, no more and no fewer.
  expect([...result.checked].sort()).toEqual([...wanted].sort());
  expect(result.failures.map(describeFailure)).toEqual([]);
});
