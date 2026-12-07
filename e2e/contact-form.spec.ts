import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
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
import { checkSite } from "../scripts/boards/check";
import { describe as describeFailure } from "../scripts/boards/compare";
import { stateName, type Sections } from "../scripts/boards/model";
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
  const controls = [
    ["f-name", "Your name"],
    ["f-email", "Email"],
    ["f-msg", "The project or idea"],
    ["need-build", "Build something new"],
    ["need-test", "Test something you already have"],
    ["need-both", "Both"],
  ] as const;
  for (const width of WIDTHS) {
    await open(page, width);
    // Every control a visitor can use is one of these, and each has a name.
    const shown = await page
      .locator("form input, form textarea, form select, form button")
      .evaluateAll((els) =>
        els
          .filter((el) => {
            const box = el.getBoundingClientRect();
            return (
              box.width > 0 &&
              box.height > 0 &&
              getComputedStyle(el).visibility !== "hidden"
            );
          })
          .map((el) => ({
            id: el.id,
            tag: el.tagName.toLowerCase(),
            name: (
              (el as HTMLInputElement).labels?.[0]?.textContent ??
              el.getAttribute("aria-label") ??
              el.textContent ??
              ""
            ).trim(),
            labels: (el as HTMLInputElement).labels?.length ?? 0,
          }))
      );
    for (const control of shown)
      expect(control.name, `${control.tag}#${control.id} has a name`).not.toBe(
        ""
      );
    const buttons = shown.filter((c) => c.tag === "button");
    expect(
      buttons.map((c) => c.name),
      `buttons at ${width}`
    ).toEqual(["Send message"]);
    const fields = shown.filter((c) => c.tag !== "button");
    expect(fields.map((c) => c.id).sort(), `controls at ${width}`).toEqual(
      controls.map(([id]) => id).sort()
    );
    for (const control of fields)
      expect(control.labels, `${control.id} at ${width}`).toBe(1);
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
  }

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
  await expect(page.locator('form [role="alert"]')).toBeVisible();
  const owed = [
    ["f-name", "Enter your name"],
    ["f-email", "Enter an email address, like name@example.com"],
    ["f-msg", "Tell us a little about what you need"],
  ] as const;
  for (const [id, text] of owed) {
    // Each message shows, says the board's words, and belongs to its field.
    await expect(page.locator(`#${id}-err`), id).toBeVisible();
    await expect(page.locator(`#${id}-err`), id).toHaveText(text);
    await expect(page.locator(`#${id}`), id).toHaveAttribute(
      "aria-describedby",
      new RegExp(`(^| )${id}-err( |$)`)
    );
    await expect(page.locator(`#${id}`), id).toHaveAttribute(
      "aria-invalid",
      "true"
    );
  }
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
  await expect(page.locator("#f-email-err")).toBeVisible();
  await expect(page.locator("#f-email-err")).toHaveText(
    "Enter an email address, like name@example.com"
  );
  await expect(page.locator("#f-email")).toHaveAttribute(
    "aria-describedby",
    /f-email-err/
  );
  await expect(page.locator("#f-email")).toBeFocused();

  // Spaces alone are not a name or a message.
  await page.getByLabel("Your name", { exact: true }).fill("   ");
  await page.getByLabel("Email", { exact: true }).fill(VALID.email);
  await page.getByLabel("The project or idea").fill("            ");
  await send.click();
  await expect(page.locator("#f-name-err")).toBeVisible();
  await expect(page.locator("#f-msg-err")).toBeVisible();
  await page.getByLabel("Your name", { exact: true }).fill(VALID.name);
  await page.getByLabel("The project or idea").fill(VALID.projectGoals);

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
  // One note shows at each width, with both profile links in view.
  for (const width of WIDTHS) {
    await open(page, width);
    await expect(
      page.getByRole("heading", { name: "Hiring for a role?" }),
      `note at ${width}`
    ).toHaveCount(1);
    await expect(
      page.getByRole("heading", { name: "Hiring for a role?" })
    ).toBeVisible();
    const seth = page.getByRole("link", { name: "Seth's page" });
    const christine = page.getByRole("link", { name: "Christine's page" });
    await expect(seth, `Seth at ${width}`).toHaveCount(1);
    await expect(seth, `Seth at ${width}`).toBeVisible();
    await expect(seth, `Seth at ${width}`).toHaveAttribute("href", "/seth");
    await expect(christine, `Christine at ${width}`).toHaveCount(1);
    await expect(christine, `Christine at ${width}`).toBeVisible();
    await expect(christine, `Christine at ${width}`).toHaveAttribute(
      "href",
      "/christine"
    );
    await expect(
      page.getByText("We reply by email within 2 working days.")
    ).toBeVisible();
  }
});

test("failed send can be retried", async ({ page }) => {
  await open(page);
  let status = 500;
  const bodies = await stubApi(page, () => status);
  await fillValid(page);
  await page.getByLabel("Both", { exact: true }).check();
  await page.getByRole("button", { name: "Send message" }).click();
  const retry = page.locator('form [role="alert"] p');
  await expect(retry).toBeVisible();
  await expect(retry).toHaveText(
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

test("still, no framer", async ({ page, browser, baseURL, request }) => {
  for (const file of [
    "app/contact/page.tsx",
    "components/contact/ContactForm.tsx",
  ])
    expect(read(file), file).not.toMatch(/framer-motion/);

  // The form is in the server's own HTML, so it shows before and without script.
  const served = await (await request.get("/contact")).text();
  expect(served, "the form is server-rendered").toContain("<form");
  expect(served, "the form is server-rendered").toContain("Tell us about it");
  const bare = await browser.newContext({
    javaScriptEnabled: false,
    baseURL: String(baseURL),
    viewport: SIZES[1440],
  });
  try {
    const plain = await bare.newPage();
    await plain.goto("/contact", { waitUntil: "load" });
    await expect(plain.locator("form")).toBeVisible();
    await expect(plain.locator("#f-name")).toBeVisible();
    const parent = await plain.evaluate(() => {
      const style = getComputedStyle(
        document.querySelector("form")!.parentElement!
      );
      return { opacity: style.opacity, transform: style.transform };
    });
    expect(parent.opacity).toBe("1");
    expect(parent.transform).toBe("none");
  } finally {
    await bare.close();
  }

  // From the first frame, through hydration (a signal the page itself
  // gives: the form carries React's props), and for a window after it, nothing
  // animates and the form never sits at partial opacity or off its place.
  await page.setViewportSize(SIZES[1440]);
  await stubVercelInsights(page);
  await page.addInitScript(() => {
    const seen = {
      animations: 0,
      events: 0,
      frames: 0,
      formFrames: 0,
      afterHydration: 0,
      stop: false,
      opacities: [] as string[],
      transforms: [] as string[],
      inline: [] as string[],
    };
    (window as unknown as { __motion: typeof seen }).__motion = seen;
    for (const type of ["animationstart", "transitionrun"])
      document.addEventListener(type, () => seen.events++, true);
    const sample = () => {
      seen.frames++;
      seen.animations = Math.max(
        seen.animations,
        document.getAnimations().length
      );
      const form = document.querySelector("form");
      if (form?.parentElement) {
        seen.formFrames++;
        if (Object.keys(form).some((k) => k.startsWith("__reactProps$")))
          seen.afterHydration++;
        const style = getComputedStyle(form.parentElement);
        if (!seen.opacities.includes(style.opacity))
          seen.opacities.push(style.opacity);
        if (!seen.transforms.includes(style.transform))
          seen.transforms.push(style.transform);
        const inline = form.parentElement.getAttribute("style") ?? "";
        if (!seen.inline.includes(inline)) seen.inline.push(inline);
      }
    };
    // Every frame, and on a timer too, so a slow or throttled browser is
    // still sampled through the whole window.
    const tick = () => {
      sample();
      if (!seen.stop) requestAnimationFrame(tick);
    };
    const timer = setInterval(() => {
      sample();
      if (seen.stop) clearInterval(timer);
    }, 20);
    requestAnimationFrame(tick);
  });
  await page.goto("/contact", { waitUntil: "domcontentloaded" });
  // Hydrated, and then observed for a good while longer.
  await page.waitForFunction(
    () =>
      (window as unknown as { __motion: { afterHydration: number } }).__motion
        .afterHydration > 25
  );
  const motion = await page.evaluate(() => {
    const seen = (window as unknown as { __motion: Record<string, unknown> })
      .__motion;
    seen.stop = true;
    return seen;
  });
  expect(motion.frames as number, "the sampler ran").toBeGreaterThan(20);
  expect(motion.formFrames as number, "the form was sampled").toBeGreaterThan(
    5
  );
  expect(
    motion.afterHydration as number,
    "and after hydration"
  ).toBeGreaterThan(25);
  expect(motion.animations).toBe(0);
  expect(motion.events).toBe(0);
  expect(motion.opacities).toEqual(["1"]);
  expect(motion.transforms).toEqual(["none"]);
  expect(motion.inline).toEqual([""]);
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
  const util = require("node:util");
  for (const { body, ip, form, fail } of JSON.parse(process.argv[1])) {
    const calls = [];
    const logs = [];
    const realConsole = {};
    for (const level of ["log", "info", "warn", "error", "debug"]) {
      realConsole[level] = console[level];
      console[level] = (...args) => logs.push(args.map((a) => util.inspect(a, { depth: 6 })).join(" "));
    }
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      calls.push({
        url: String(input),
        method: String((init && init.method) || "GET"),
        body: String((init && init.body) || ""),
      });
      if (fail)
        return new Response(
          JSON.stringify({
            name: "validation_error",
            message: "The reply-to address " + JSON.parse(String(init.body)).reply_to + " was refused",
            statusCode: 422,
          }),
          { status: 422, headers: { "content-type": "application/json" } }
        );
      return new Response(JSON.stringify({ id: "stub-id" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    try {
      const response = await POST(
        new Request("http://localhost/api/contact", {
          method: "POST",
          headers: {
            "content-type": form
              ? "application/x-www-form-urlencoded"
              : "application/json",
            "x-forwarded-for": ip,
          },
          body: form ? new URLSearchParams(body).toString() : JSON.stringify(body),
        })
      );
      out.push({
        status: response.status,
        type: response.headers.get("content-type") || "",
        location: response.headers.get("location") || "",
        text: await response.text(),
        calls,
        logs,
      });
    } finally {
      globalThis.fetch = realFetch;
      for (const level of Object.keys(realConsole)) console[level] = realConsole[level];
    }
  }
  process.stdout.write("RESULT" + JSON.stringify(out));
})();
`;

interface RouteAnswer {
  status: number;
  type: string;
  location: string;
  text: string;
  calls: { url: string; method: string; body: string }[];
  logs: string[];
}

let ipCounter = 0;
const nextIp = () => `198.51.100.${++ipCounter}`;

/** POSTs each body to the real route, in order, from the given IP (a new one by default). */
function post(
  bodies: { body: unknown; ip?: string; form?: boolean; fail?: boolean }[]
): RouteAnswer[] {
  const requests = bodies.map(({ body, ip, form, fail }) => ({
    body,
    ip: ip ?? nextIp(),
    form: form ?? false,
    fail: fail ?? false,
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
    expect(sent.calls[0].url, String(service)).toBe(
      "https://api.resend.com/emails"
    );
    expect(sent.calls[0].method, String(service)).toBe("POST");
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
  const refusal = JSON.parse(employment.text) as {
    error: string;
    details: { path: (string | number)[]; code: string }[];
  };
  expect(refusal.error).toBe("Invalid form data");
  expect(refusal.details.map((d) => d.path)).toEqual([["service"]]);
  expect(refusal.details[0].code).toBe("invalid_value");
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
    { body: { ...VALID, name: "   " } },
    { body: { ...VALID, projectGoals: "              " } },
    { body: { ...VALID, name: " a " } },
    { body: { ...VALID, projectGoals: "  too short  " } },
    {
      body: { name: "   ", email: VALID.email, message: "            " },
      form: true,
    },
    // Five requests an IP are served, the sixth is limited, whichever way
    // each was posted: the sixth here is a form post.
    ...[false, true, false, true, false, true].map((form) => ({
      body: form ? FORM : VALID,
      form,
      ip,
    })),
  ]);
  const [
    noName,
    noEmail,
    noGoals,
    badEmail,
    trapped,
    blankName,
    blankGoals,
    paddedName,
    paddedGoals,
    blankForm,
    ...burst
  ] = answers;
  for (const [name, answer] of Object.entries({
    noName,
    noEmail,
    noGoals,
    badEmail,
    blankName,
    blankGoals,
    paddedName,
    paddedGoals,
    blankForm,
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
  expect(burst[5].type).toContain("text/html");
  expect(burst[5].location).toBe("");
  expect(burst[5].calls).toHaveLength(0);
  // A form post's delivery was counted against the same limit as a JSON post's.
  expect(burst.slice(0, 5).map((a) => a.calls.length)).toEqual([1, 1, 1, 1, 1]);
});

const FORM = {
  name: VALID.name,
  email: VALID.email,
  need: "qa",
  message: VALID.projectGoals,
};

test("a failed form post answers in html, logs nothing typed, and keeps the words", () => {
  const odd = {
    name: 'Ana "Q" <b>Reyes</b> & co',
    email: "ana+x@example.com",
    need: "qa",
    message: "Hello </textarea><script>alert(1)</script> there, friends",
  };
  const ip = nextIp();
  const [failedForm, failedJson, invalid, limitedFirst] = post([
    { body: odd, form: true, fail: true },
    { body: VALID, fail: true },
    { body: { ...odd, email: "nope" }, form: true },
    { body: odd, form: true, ip },
  ]);
  // Delivery fails on a form post: HTML, a 500, no redirect.
  expect(failedForm.status).toBe(500);
  expect(failedForm.type).toContain("text/html");
  expect(failedForm.location).toBe("");
  expect(() => JSON.parse(failedForm.text)).toThrow();
  expect(failedForm.calls).toHaveLength(1);
  // On a JSON post it is still JSON.
  expect(failedJson.status).toBe(500);
  expect(failedJson.type).toContain("application/json");
  expect(JSON.parse(failedJson.text)).toEqual({
    error: "Failed to send email",
  });
  // Nothing the visitor typed reaches a log, and the log is not empty.
  for (const [name, answer] of Object.entries({ failedForm, failedJson })) {
    const logged = answer.logs.join("\n");
    expect(logged, `${name} is logged`).toContain("Resend error");
    for (const typed of [
      "ana+x@example.com",
      VALID.email,
      "Reyes",
      "friends",
      VALID.projectGoals,
    ])
      expect(logged, `${name} log holds ${typed}`).not.toContain(typed);
  }
  // The retry form carries what was typed, escaped, and posts to the same place.
  for (const [name, answer] of Object.entries({ failedForm, invalid })) {
    expect(answer.type, name).toContain("text/html");
    expect(answer.text, name).toContain(
      '<form method="post" action="/api/contact">'
    );
    expect(answer.text, name).toContain(
      'value="Ana &quot;Q&quot; &lt;b&gt;Reyes&lt;/b&gt; &amp; co"'
    );
    expect(answer.text, name).toContain(
      "&lt;/textarea&gt;&lt;script&gt;alert(1)&lt;/script&gt;"
    );
    expect(answer.text, name).not.toContain("<script>");
    expect(answer.text, name).toMatch(/value="qa" checked/);
    expect(answer.text, name).not.toMatch(/(href|action)="[^"]*\?/);
    expect(answer.location, name).toBe("");
  }
  expect(invalid.status).toBe(400);
  expect(invalid.calls).toHaveLength(0);
  expect(invalid.text).toContain('value="nope"');
  // The page that comes back after a success carries no form and no words.
  expect(limitedFirst.status).toBe(200);
  expect(limitedFirst.text).not.toContain("<form");
  expect(limitedFirst.text).not.toContain("Reyes");
});

test("a limited form post keeps the words too", () => {
  const ip = nextIp();
  const answers = post(
    [1, 2, 3, 4, 5, 6].map(() => ({ body: FORM, form: true, ip }))
  );
  expect(answers[5].status).toBe(429);
  expect(answers[5].text).toContain(`value="${VALID.name}"`);
  expect(answers[5].text).toMatch(/value="qa" checked/);
});

test("a failed native send keeps what was typed and stays out of the url", async ({
  browser,
  baseURL,
}) => {
  const [failed] = post([{ body: FORM, form: true, fail: true }]);
  expect(failed.status).toBe(500);
  const bare = await browser.newContext({
    javaScriptEnabled: false,
    baseURL: String(baseURL),
    viewport: SIZES[1440],
  });
  try {
    const plain = await bare.newPage();
    const bodies: string[] = [];
    await plain.route("**/api/contact", async (route) => {
      const request = route.request();
      bodies.push(request.postData() ?? "");
      if (bodies.length === 1)
        return route.fulfill({
          status: failed.status,
          contentType: "text/html; charset=utf-8",
          body: failed.text,
        });
      return route.fulfill({
        status: 200,
        contentType: "text/html",
        body: "<!doctype html><title>stub</title><p>Thanks. Your message is with us.</p>",
      });
    });
    await plain.goto("/contact", { waitUntil: "load" });
    await plain.getByLabel("Your name", { exact: true }).fill(VALID.name);
    await plain.getByLabel("Email", { exact: true }).fill(VALID.email);
    await plain.getByLabel("The project or idea").fill(VALID.projectGoals);
    await plain
      .getByLabel("Test something you already have", { exact: true })
      .check();
    await Promise.all([
      plain.waitForURL("**/api/contact"),
      plain.getByRole("button", { name: "Send message" }).click(),
    ]);
    // The failure page holds the form again, filled in.
    await expect(plain.getByText("That didn't send.")).toBeVisible();
    await expect(plain.getByLabel("Your name", { exact: true })).toHaveValue(
      VALID.name
    );
    await expect(plain.getByLabel("Email", { exact: true })).toHaveValue(
      VALID.email
    );
    await expect(plain.getByLabel("The project or idea")).toHaveValue(
      VALID.projectGoals
    );
    await expect(
      plain.getByLabel("Test something you already have", { exact: true })
    ).toBeChecked();
    expect(plain.url()).not.toContain("?");
    // Sending it again posts the same words, and still leaves the url clean.
    await plain.getByRole("button", { name: "Send message" }).click();
    await expect(
      plain.getByText("Thanks. Your message is with us.")
    ).toBeVisible();
    expect(bodies).toHaveLength(2);
    for (const body of bodies) {
      const sent = new URLSearchParams(body);
      expect(sent.get("name")).toBe(VALID.name);
      expect(sent.get("email")).toBe(VALID.email);
      expect(sent.get("message")).toBe(VALID.projectGoals);
      expect(sent.get("need")).toBe("qa");
    }
    expect(plain.url()).not.toContain("?");
  } finally {
    await bare.close();
  }
});

test("a form-encoded post is answered with a page, never a redirect", () => {
  const form = {
    name: VALID.name,
    email: VALID.email,
    need: "qa",
    message: VALID.projectGoals,
    website: "",
  };
  const [sent, invalid, wrongNeed, trapped] = post([
    { body: form, form: true },
    { body: { ...form, email: "nope" }, form: true },
    { body: { ...form, need: "employment" }, form: true },
    { body: { ...form, website: "https://spam.example" }, form: true },
  ]);
  expect(sent.status).toBe(200);
  expect(sent.type).toContain("text/html");
  expect(sent.location, "no redirect, so nothing is put in a URL").toBe("");
  expect(sent.text).toContain("Thanks. Your message is with us.");
  expect(sent.calls).toHaveLength(1);
  expect(sent.calls[0].url).toBe("https://api.resend.com/emails");
  const email = (JSON.parse(sent.calls[0].body) as { html: string }).html;
  expect(email).toContain(VALID.projectGoals);
  expect(email).toContain(SERVICE_LABELS.qa);
  for (const refused of [invalid, wrongNeed]) {
    expect(refused.status).toBe(400);
    expect(refused.type).toContain("text/html");
    expect(refused.location).toBe("");
    expect(refused.calls).toHaveLength(0);
  }
  expect(trapped.status).toBe(200);
  expect(trapped.calls).toHaveLength(0);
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
    line: line.trim(),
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

/** The header's and footer's links, in order, on each route, at one width. */
async function chromeLinks(
  browser: Browser,
  origin: string,
  width: Width,
  routes: string[]
) {
  const context = await browser.newContext({
    viewport: SIZES[width],
    baseURL: origin,
  });
  const found: Record<
    string,
    { header: [string, string][]; footer: [string, string][] }
  > = {};
  try {
    const page = await context.newPage();
    await stubVercelInsights(page);
    for (const route of routes) {
      await page.goto(route, { waitUntil: "load" });
      await page.locator("main").first().waitFor({ state: "attached" });
      found[route] = await page.evaluate(() => {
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
    }
    return found;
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
  // The whole declaration, so a widened union or a lost `?` shows too.
  const SERVICE_LINE = 'service?: "full-stack" | "qa" | "full-cycle";';
  expect(after.line).toBe(SERVICE_LINE);
  for (const [name, edit] of [
    ["an extra member", ['"full-cycle";', '"full-cycle" | "employment";']],
    ["a widened type", ['"full-cycle";', '"full-cycle" | number;']],
    ["a required field", ["service?:", "service:"]],
  ] as const)
    expect(
      serviceOf(
        git(["show", `${head}:types/index.ts`]).replace(edit[0], edit[1])
      ).line,
      `the check sees ${name}`
    ).not.toBe(SERVICE_LINE);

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
    const resolved: string[] = [];
    for (const route of urls) {
      const was = await answer(served.url, route);
      const now = await answer(String(baseURL), route);
      expect(now, route).toEqual(was);
      if (was.final === 200) resolved.push(route);
    }
    expect(resolved, "routes with a page to compare").toContain("/contact");
    for (const width of WIDTHS) {
      const was = await chromeLinks(browser, served.url, width, resolved);
      const now = await chromeLinks(browser, String(baseURL), width, resolved);
      for (const route of resolved) {
        expect(now[route].header, `header on ${route} at ${width}`).toEqual(
          was[route].header
        );
        expect(now[route].footer, `footer on ${route} at ${width}`).toEqual(
          was[route].footer
        );
      }
      expect(
        was["/contact"].header.length,
        "the header has links"
      ).toBeGreaterThan(0);
    }
  } finally {
    served.stop();
  }
});

test("PRV-15 refreshes the JS baseline", () => {
  const own = ownPr();
  test.skip(
    "skip" in own,
    `${"skip" in own ? own.skip : ""}: PRV-15's baseline is checked on its own PR.`
  );
  const { base, head } = (own as { range: PrRange }).range;
  type Baseline = {
    measured_sha: string;
    original: Record<string, number>;
    current: Record<string, number>;
  };
  const was = showJson<Baseline>(base, BASELINE);
  const now = showJson<Baseline>(head, BASELINE);
  // This PR drops Framer Motion from the contact page, so it must remeasure:
  // a new measured_sha, `original` as it was, and no route's ceiling higher
  // (`people.spec › JS baseline records measured bytes` then holds each one
  // to the bytes measured, and guards.spec › JS within baseline to the rules).
  expect(now.measured_sha, "the baseline was remeasured").not.toBe(
    was.measured_sha
  );
  expect(now.original).toEqual(was.original);
  expect(Object.keys(now.current).sort()).toEqual(
    Object.keys(was.current).sort()
  );
  const lower: string[] = [];
  for (const route of Object.keys(was.current)) {
    expect(now.current[route], route).toBeLessThanOrEqual(was.current[route]);
    if (now.current[route] < was.current[route]) lower.push(route);
  }
  expect(lower.length, "at least one route measures lower").toBeGreaterThan(0);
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
  // Every comparison the harness owes these rows, named here and not read
  // back from the manifest: each state the boards draw, at both widths, in
  // both themes, with motion and again with reduced motion.
  const STATES = ["default", "contact-error", "contact-sent"];
  for (const row of mine) expect(row.states, row.id).toEqual(STATES);
  for (const state of STATES.slice(1))
    expect(sections.states[state], state).toBeDefined();
  const wanted: string[] = [];
  for (const id of PRV15_ROWS) {
    const row = sections.rows.find((r) => r.id === id)!;
    for (const width of ["1440", "390"] as const) {
      expect(row.sources[width], `${id} is drawn at ${width}`).toBeDefined();
      for (const theme of ["light", "dark"])
        for (const state of STATES)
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
