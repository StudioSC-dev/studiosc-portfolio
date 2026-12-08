import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import {
  expect,
  type Browser,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { test } from "./support/test";
import { RANGE_CATEGORIES } from "../content/range";
import { PEOPLE } from "../content/people";
import { git, prRange, ROOT, type PrRange } from "./support/git";
import { BUDGET_ROUTES, firstLoadJs } from "./support/perf";
import { stubVercelInsights } from "./support/page";
import perfBaseline from "./fixtures/perf-baseline.json";

/**
 * PRV-23: outcome counters. The route and the contact route are called
 * directly with a test double for Upstash and for Resend, so no test holds a
 * credential or touches a real store. The browser checks run against a build
 * of a copy of the repo with the new home served at `/` and both CVs ready,
 * because those two switches are compile-time.
 */

// One worker runs the whole file, in order, so the copy is built once.
test.describe.configure({ mode: "default" });

const PORT_DOUBLE = 5101;
const PORT_FIXTURE = 5120;
const NO_PR = "a CI build without PR_HEAD_SHA (a push) has no PR to judge";

const MONTH = "2026-03";
const AT = Date.UTC(2026, 2, 15, 12, 0, 0);

// ---------------------------------------------------------------------------
// Doubles: Upstash over HTTP, and Resend behind fetch.

interface Double {
  url: string;
  /** Every command the store received, lower-cased: ["incr", key]. */
  calls: string[][];
  /** "fail" answers every command with a quota error. */
  mode: "ok" | "fail";
  close(): Promise<void>;
}

async function upstashDouble(port: number): Promise<Double> {
  const totals = new Map<string, number>();
  const double: Double = {
    url: `http://127.0.0.1:${port}`,
    calls: [],
    mode: "ok",
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const parsed = JSON.parse(body) as string[] | string[][];
      // One command, or a pipeline of them (the limiter's client sends those).
      const pipeline = Array.isArray(parsed[0]);
      const commands = (pipeline ? parsed : [parsed]) as string[][];
      for (const [name, ...args] of commands) {
        double.calls.push([name.toLowerCase(), ...args]);
      }
      res.setHeader("content-type", "application/json");
      if (double.mode === "fail") {
        res.statusCode = 500;
        res.end(JSON.stringify({ error: "ERR max daily request limit" }));
        return;
      }
      const results = commands.map((command) => {
        const next = (totals.get(command[1]) ?? 0) + 1;
        totals.set(command[1], next);
        return { result: next };
      });
      res.end(JSON.stringify(pipeline ? results : results[0]));
    });
  });
  await new Promise<void>((resolve) =>
    server.listen(port, "127.0.0.1", resolve)
  );
  return double;
}

/** The environment a scenario sets, restored after it. */
const ENV_KEYS = [
  "UPSTASH_REDIS_REST_URL",
  "UPSTASH_REDIS_REST_TOKEN",
  "OUTCOMES_STORE",
  "VERCEL_ENV",
  "RESEND_API_KEY",
] as const;
const original = Object.fromEntries(
  ENV_KEYS.map((key) => [key, process.env[key]])
);
const realNow = Date.now;
const realFetch = globalThis.fetch;

function setEnv(env: Partial<Record<(typeof ENV_KEYS)[number], string>>) {
  for (const key of ENV_KEYS) delete process.env[key];
  Object.assign(process.env, env);
}

const clock = { now: AT };
function useClock(now = AT) {
  clock.now = now;
  Date.now = () => clock.now;
}

/** A scenario starts with the double answering and empty. */
function reset(double: Double) {
  double.mode = "ok";
  double.calls.length = 0;
}

const outcome = test.extend<
  object,
  { fixture: { url: string; dir: string }; double: Double }
>({
  double: [
    async ({}, use, workerInfo) => {
      const double = await upstashDouble(
        PORT_DOUBLE + workerInfo.parallelIndex
      );
      await use(double);
      await double.close();
    },
    { scope: "worker" },
  ],
  fixture: [
    async ({}, use, workerInfo) => {
      const port = PORT_FIXTURE + workerInfo.parallelIndex;
      const built = await startFixture(port);
      await use({ url: `http://localhost:${port}`, dir: built.dir });
      built.stop();
    },
    { scope: "worker", timeout: 900_000 },
  ],
});

outcome.afterEach(() => {
  setEnv(original as Partial<Record<(typeof ENV_KEYS)[number], string>>);
  for (const key of ENV_KEYS) {
    if (original[key] === undefined) delete process.env[key];
  }
  Date.now = realNow;
  globalThis.fetch = realFetch;
});

function chromiumOnly(testInfo: TestInfo) {
  outcome.skip(
    testInfo.project.name !== "chromium",
    "checked once, in Chromium"
  );
  outcome.setTimeout(240_000);
}

// ---------------------------------------------------------------------------
// The modules under test, loaded fresh so each scenario is a new instance.

const RELOADED =
  /[\\/](lib[\\/](outcomes|rate-limit)|app[\\/]api[\\/](count|contact)[\\/]route)\.tsx?$/;

function fresh<T>(file: string): T {
  for (const key of Object.keys(require.cache)) {
    if (RELOADED.test(key)) delete require.cache[key];
  }
  // Playwright reads .tsx as component-test JSX, which React cannot render,
  // so the email template is a plain element here. The route still renders it.
  const template = path.join(ROOT, "lib/email.tsx");
  require.cache[template] = {
    id: template,
    filename: template,
    loaded: true,
    exports: {
      __esModule: true,
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      default: () => require("react").createElement("p", null, "enquiry"),
    },
  } as unknown as NodeJS.Module;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require(path.join(ROOT, file)) as T;
}

interface CountRoute {
  POST: (request: Request) => Promise<Response>;
  GET?: unknown;
}
interface Outcomes {
  publicNames: () => string[];
  memoryCounts: () => Record<string, number>;
}

const countRoute = () => fresh<CountRoute>("app/api/count/route.ts");
/** The outcomes module the last fresh() load left in place. */
const outcomes = () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require(path.join(ROOT, "lib/outcomes.ts")) as Outcomes;

let ipSerial = 0;
/** A POST to the route as a new visitor, or as the IP given. */
function post(route: CountRoute, body: string, ip?: string) {
  const headers: Record<string, string> = {
    "content-type": "text/plain;charset=UTF-8",
    "x-forwarded-for": ip ?? `198.51.100.${(ipSerial++ % 250) + 1}`,
    "user-agent": "outcomes-spec-agent/1.0",
  };
  return route.POST(
    new Request("http://localhost/api/count", {
      method: "POST",
      headers,
      body,
    })
  );
}

const key = (name: string, month = MONTH) => `outcome:${name}:${month}`;
const incrs = (double: Double) => double.calls.filter((c) => c[0] === "incr");

/** Upstash configured against the double, as production has it. */
function withUpstash(double: Double, extra: Record<string, string> = {}) {
  setEnv({
    UPSTASH_REDIS_REST_URL: double.url,
    UPSTASH_REDIS_REST_TOKEN: "test-token",
    ...extra,
  });
}

// ---------------------------------------------------------------------------
// AC1

outcome("counter route", async ({ double, request, baseURL }, testInfo) => {
  chromiumOnly(testInfo);
  reset(double);
  useClock();
  withUpstash(double);
  let route = countRoute();
  const names = outcomes().publicNames();
  // Every configured tab category is a public name.
  for (const category of RANGE_CATEGORIES) {
    expect(names, category.id).toContain(`tab-${category.id}`);
  }
  expect(names).toContain("reach-two-of-us");
  expect(new Set(names).size).toBe(names.length);

  // Each public name increments only its own key, for the UTC month.
  for (const name of names) {
    double.calls.length = 0;
    const res = await post(route, name);
    expect(res.status, name).toBe(204);
    expect(incrs(double), name).toEqual([["incr", key(name)]]);
    expect(double.calls, name).toHaveLength(1);
  }

  // Bad bodies are refused with no store call.
  for (const body of [
    "",
    JSON.stringify("cv-seth-page"),
    JSON.stringify({ name: "cv-seth-page" }),
    "cv-seth-page ",
    "cv-seth-page\n",
    " cv-seth-page",
    "CV-SETH-PAGE",
    "contact-sent",
    "tab-nope",
    "depth-1",
    "depth-8",
    "unknown",
  ]) {
    double.calls.length = 0;
    const res = await post(route, body);
    expect(res.status, JSON.stringify(body)).toBe(400);
    expect(double.calls, JSON.stringify(body)).toEqual([]);
  }

  // Only POST: the module has no other handler, and the running site says 405.
  for (const method of ["GET", "PUT", "DELETE", "PATCH"]) {
    expect(
      (route as unknown as Record<string, unknown>)[method]
    ).toBeUndefined();
  }
  const get = await request.get(`${baseURL}/api/count`);
  expect(get.status()).toBe(405);
  expect(double.calls).toEqual([]);

  // Month rollover: the last instant of March and the first of April.
  useClock(Date.UTC(2026, 2, 31, 23, 59, 59, 999));
  await post(route, "home-view");
  useClock(Date.UTC(2026, 3, 1, 0, 0, 0, 0));
  await post(route, "home-view");
  expect(incrs(double).slice(-2)).toEqual([
    ["incr", key("home-view", "2026-03")],
    ["incr", key("home-view", "2026-04")],
  ]);

  // A store that throws: 204, one attempt, no retry.
  useClock();
  double.calls.length = 0;
  double.mode = "fail";
  const failed = await post(route, "home-view");
  expect(failed.status).toBe(204);
  expect(double.calls).toHaveLength(1);
  double.mode = "ok";

  // Without Upstash (preview and local): 204, and nothing is written.
  setEnv({});
  double.calls.length = 0;
  route = countRoute();
  const bare = await post(route, "home-view");
  expect(bare.status).toBe(204);
  expect(double.calls).toEqual([]);
  expect(outcomes().memoryCounts()).toEqual({});

  // The memory store counts outside production...
  setEnv({ OUTCOMES_STORE: "memory" });
  route = countRoute();
  const mod = outcomes();
  expect((await post(route, "tab-3d")).status).toBe(204);
  expect(mod.memoryCounts()).toEqual({ [key("tab-3d")]: 1 });

  // ...and is refused in production: no writes, with or without Upstash.
  setEnv({ OUTCOMES_STORE: "memory", VERCEL_ENV: "production" });
  route = countRoute();
  const refused = outcomes();
  expect((await post(route, "tab-3d")).status).toBe(204);
  expect(refused.memoryCounts()).toEqual({});
  withUpstash(double, { OUTCOMES_STORE: "memory", VERCEL_ENV: "production" });
  route = countRoute();
  double.calls.length = 0;
  expect((await post(route, "tab-3d")).status).toBe(204);
  expect(outcomes().memoryCounts()).toEqual({});
  expect(incrs(double)).toEqual([["incr", key("tab-3d")]]);

  // Production, no OUTCOMES_STORE, Upstash configured: the adapter increments.
  withUpstash(double, { VERCEL_ENV: "production" });
  route = countRoute();
  double.calls.length = 0;
  expect((await post(route, "cv-christine-home")).status).toBe(204);
  expect(incrs(double)).toEqual([["incr", key("cv-christine-home")]]);
});

// ---------------------------------------------------------------------------
// AC2

outcome("bounded before Redis", async ({ double }, testInfo) => {
  chromiumOnly(testInfo);
  reset(double);
  useClock();
  withUpstash(double);

  // 30 a minute per IP: the 31st is refused before the store, another IP is
  // not affected, and a fresh window restores capacity.
  let route = countRoute();
  double.calls.length = 0;
  for (let i = 1; i <= 30; i++) {
    expect((await post(route, "home-view", "203.0.113.1")).status, `${i}`).toBe(
      204
    );
  }
  expect(incrs(double)).toHaveLength(30);
  expect((await post(route, "home-view", "203.0.113.1")).status).toBe(429);
  expect((await post(route, "home-view", "203.0.113.1")).status).toBe(429);
  expect(incrs(double)).toHaveLength(30);
  expect((await post(route, "home-view", "203.0.113.2")).status).toBe(204);
  expect(incrs(double)).toHaveLength(31);
  useClock(AT + 59_999);
  expect((await post(route, "home-view", "203.0.113.1")).status).toBe(429);
  useClock(AT + 60_000);
  expect((await post(route, "home-view", "203.0.113.1")).status).toBe(204);
  expect(incrs(double)).toHaveLength(32);

  // From a fresh IP, invalid names use none of the 30.
  useClock();
  route = countRoute();
  double.calls.length = 0;
  for (const bad of ["", "nope", "contact-sent", '"home-view"']) {
    expect((await post(route, bad, "203.0.113.50")).status).toBe(400);
  }
  for (let i = 1; i <= 30; i++) {
    expect(
      (await post(route, "home-view", "203.0.113.50")).status,
      `${i}`
    ).toBe(204);
  }
  expect(incrs(double)).toHaveLength(30);

  // 600 writes an hour per instance. Requests the per-IP limit refused do not
  // use the cap, so 600 store calls still happen, and the next is a 429.
  route = countRoute();
  double.calls.length = 0;
  for (let i = 0; i < 31; i++) await post(route, "home-view", "192.0.2.1");
  expect(incrs(double)).toHaveLength(30);
  for (let ip = 2; ip <= 20; ip++) {
    for (let i = 0; i < 30; i++) {
      const res = await post(route, "depth-2", `192.0.2.${ip}`);
      expect(res.status, `192.0.2.${ip} #${i}`).toBe(204);
    }
  }
  expect(incrs(double)).toHaveLength(600);
  const over = await post(route, "depth-2", "192.0.2.99");
  expect(over.status).toBe(429);
  expect(incrs(double)).toHaveLength(600);
  // Still refused near the end of the hour, restored at its end.
  useClock(AT + 60 * 60 * 1000 - 1);
  expect((await post(route, "depth-2", "192.0.2.98")).status).toBe(429);
  expect(incrs(double)).toHaveLength(600);
  useClock(AT + 60 * 60 * 1000);
  expect((await post(route, "depth-2", "192.0.2.97")).status).toBe(204);
  expect(incrs(double)).toHaveLength(601);
});

// ---------------------------------------------------------------------------
// AC3

type Contact = { POST: (request: Request) => Promise<Response> };

interface Resend {
  sent: number;
  /** "reject" makes the provider answer with an error. */
  mode: "accept" | "reject";
}

/** Resend behind fetch; every other URL goes to the real fetch (the Upstash double). */
function stubResend(): Resend {
  const resend: Resend = { sent: 0, mode: "accept" };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith("https://api.resend.com/")) {
      return realFetch(input, init);
    }
    resend.sent += 1;
    return resend.mode === "accept"
      ? Response.json({ id: "fake-id" })
      : Response.json(
          { name: "validation_error", message: "no", statusCode: 422 },
          { status: 422 }
        );
  }) as typeof fetch;
  return resend;
}

let contactSerial = 0;
function send(
  route: Contact,
  extra: Record<string, unknown> = {},
  ip?: string
) {
  return route.POST(
    new Request("http://localhost/api/contact", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": ip ?? `198.51.100.${(contactSerial++ % 250) + 1}`,
      },
      body: JSON.stringify({
        name: "Test Person",
        email: "person@example.com",
        projectGoals: "A project worth at least ten characters.",
        ...extra,
      }),
    })
  );
}

outcome("contact never breaks", async ({ double }, testInfo) => {
  chromiumOnly(testInfo);
  reset(double);
  useClock();
  const resend = stubResend();
  const month = new Date(AT).toISOString().slice(0, 7);
  const counted = key("contact-sent", month);

  // A real send counts once.
  setEnv({ RESEND_API_KEY: "re_test_fake", OUTCOMES_STORE: "memory" });
  let route = fresh<Contact>("app/api/contact/route.ts");
  let mod = outcomes();
  let res = await send(route);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({
    message: "Email sent successfully",
    id: "fake-id",
  });
  expect(resend.sent).toBe(1);
  expect(mod.memoryCounts()).toEqual({ [counted]: 1 });

  // The honeypot path sends nothing and counts nothing.
  res = await send(route, { website: "http://spam.example" });
  expect(res.status).toBe(200);
  expect(resend.sent).toBe(1);
  expect(mod.memoryCounts()).toEqual({ [counted]: 1 });

  // A failed send (the provider rejects) counts nothing.
  resend.mode = "reject";
  res = await send(route);
  expect(res.status).toBe(500);
  expect(resend.sent).toBe(2);
  expect(mod.memoryCounts()).toEqual({ [counted]: 1 });
  resend.mode = "accept";

  // A failing increment after the send leaves the response as it was.
  setEnv({ RESEND_API_KEY: "re_test_fake" });
  route = fresh<Contact>("app/api/contact/route.ts");
  withUpstash(double, { RESEND_API_KEY: "re_test_fake" });
  double.mode = "fail";
  double.calls.length = 0;
  resend.sent = 0;
  res = await send(route);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({
    message: "Email sent successfully",
    id: "fake-id",
  });
  expect(resend.sent).toBe(1);
  expect(incrs(double)).toEqual([["incr", counted]]);

  // The limiter's store throws (a quota error included): the in-memory limiter
  // takes over, so a request within its limit still sends, and one over it is
  // a 429 that neither sends nor counts.
  withUpstash(double, {
    RESEND_API_KEY: "re_test_fake",
    OUTCOMES_STORE: "memory",
  });
  route = fresh<Contact>("app/api/contact/route.ts");
  mod = outcomes();
  double.mode = "fail";
  double.calls.length = 0;
  resend.sent = 0;
  for (let i = 1; i <= 5; i++) {
    res = await send(route, {}, "203.0.113.77");
    expect(res.status, `request ${i}`).toBe(200);
  }
  expect(resend.sent).toBe(5);
  expect(mod.memoryCounts()).toEqual({ [counted]: 5 });
  expect(double.calls.length).toBeGreaterThan(0);
  res = await send(route, {}, "203.0.113.77");
  expect(res.status).toBe(429);
  expect(resend.sent).toBe(5);
  expect(mod.memoryCounts()).toEqual({ [counted]: 5 });
});

// ---------------------------------------------------------------------------
// The fixture build: the new home at `/`, both CVs ready.

function copyRepo(): string {
  const dest = mkdtempSync(path.join(tmpdir(), "prv23-"));
  cpSync(ROOT, dest, {
    recursive: true,
    filter: (src) => {
      const rel = path.relative(ROOT, src);
      return !/^(node_modules|\.next|\.git|playwright-report|test-results)(\/|$)/.test(
        rel
      );
    },
  });
  const linked = spawnSync(
    "cp",
    ["-al", path.join(ROOT, "node_modules"), dest + "/node_modules"],
    {
      encoding: "utf8",
    }
  );
  if (linked.status !== 0) {
    const copied = spawnSync("cp", [
      "-a",
      path.join(ROOT, "node_modules"),
      dest + "/node_modules",
    ]);
    if (copied.status !== 0) throw new Error("cannot copy node_modules");
  }
  return dest;
}

function edit(dir: string, file: string, from: string, to: string) {
  const target = path.join(dir, file);
  const source = readFileSync(target, "utf8");
  if (!source.includes(from)) throw new Error(`${file} lacks ${from}`);
  writeFileSync(target, source.split(from).join(to));
}

async function startFixture(port: number) {
  const dir = copyRepo();
  edit(dir, "lib/flags.ts", "rangeHome: false", "rangeHome: true");
  writeFileSync(
    path.join(dir, "app/page.tsx"),
    'import RangeHome from "@/components/home/RangeHome";\n\nexport default RangeHome;\n'
  );
  // The fixture needs every CV link live. main may already ship them so, and
  // then there is nothing to flip; either way none may be left unready.
  const peoplePath = path.join(dir, "content/people.ts");
  const people = readFileSync(peoplePath, "utf8")
    .split("ready: false")
    .join("ready: true");
  if (people.includes("ready: false") || !people.includes("ready: true"))
    throw new Error("content/people.ts has no live CV link");
  writeFileSync(peoplePath, people);
  mkdirSync(path.join(dir, "public/cv"), { recursive: true });
  for (const person of PEOPLE) {
    writeFileSync(
      path.join(dir, "public/cv", `${person.id}.pdf`),
      "%PDF-1.4\n%%EOF\n"
    );
  }
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NEXT_TELEMETRY_DISABLED: "1",
    RESEND_API_KEY: "dummy-key-for-build",
  };
  for (const name of ENV_KEYS) {
    if (name !== "RESEND_API_KEY") delete env[name];
  }
  const built = spawnSync("npm", ["run", "build"], {
    cwd: dir,
    env,
    encoding: "utf8",
    timeout: 540_000,
  });
  if (built.status !== 0) {
    throw new Error(
      `fixture build failed:\n${built.stdout}\n${built.stderr}`.slice(-4000)
    );
  }
  const server: ChildProcess = spawn(
    path.join(dir, "node_modules/.bin/next"),
    ["start", "-p", String(port)],
    { cwd: dir, env, detached: true, stdio: "ignore" }
  );
  const stop = () => {
    try {
      if (server.pid) process.kill(-server.pid);
    } catch {
      // already gone
    }
    rmSync(dir, { recursive: true, force: true });
  };
  for (let i = 0; i < 120; i++) {
    try {
      if ((await realFetch(`http://localhost:${port}/`)).ok)
        return { dir, stop };
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  stop();
  throw new Error("the fixture server did not start");
}

// ---------------------------------------------------------------------------
// Browser helpers.

const BEACON = "/api/count";

/** The beacon bodies a page sends, in order. */
function beaconsOf(page: Page): string[] {
  const sent: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      new URL(request.url()).pathname === BEACON
    ) {
      sent.push(request.postData() ?? "");
    }
  });
  return sent;
}

const settle = (page: Page) => page.waitForTimeout(500);

async function visit(
  browser: Browser,
  baseURL: string,
  route: string,
  opts: { width?: number; js?: boolean } = {}
) {
  const context = await browser.newContext({
    baseURL,
    viewport: { width: opts.width ?? 1440, height: 900 },
    javaScriptEnabled: opts.js ?? true,
  });
  const page = await context.newPage();
  await stubVercelInsights(page);
  const sent = beaconsOf(page);
  // The CV is a file download in a browser; the test serves it as text.
  await page.route(/\/cv\/[a-z]+\.pdf$/, (r) =>
    r.fulfill({ status: 200, contentType: "text/plain", body: "cv" })
  );
  await page.goto(route, { waitUntil: "load" });
  return { context, page, sent };
}

/** Waits until `sent` holds `want` after the mark, then checks it holds no more. */
async function expectSent(
  page: Page,
  sent: string[],
  mark: number,
  want: string[]
) {
  await expect.poll(() => sent.slice(mark), { timeout: 5000 }).toEqual(want);
  await settle(page);
  expect(sent.slice(mark)).toEqual(want);
}

const ids = RANGE_CATEGORIES.map((category) => category.id);

// ---------------------------------------------------------------------------
// AC4

outcome("recruiter actions", async ({ browser, fixture }, testInfo) => {
  chromiumOnly(testInfo);
  const cases = PEOPLE.flatMap((person) => [
    {
      route: `/${person.id}`,
      scope: "main",
      person,
      where: "page",
    },
    { route: "/", scope: `#${person.id}`, person, where: "home" },
  ]);
  for (const { route, scope, person, where } of cases) {
    for (const [kind, link, href] of [
      ["cv", /Download CV/, person.cv.path],
      [
        "email",
        new RegExp(`^Email ${person.firstName}$`),
        `mailto:${person.email}`,
      ],
    ] as const) {
      const label = `${route} ${scope} ${kind}`;
      const { context, page, sent } = await visit(browser, fixture.url, route);
      try {
        if (where === "home") await expectSent(page, sent, 0, ["home-view"]);
        const anchor = page
          .locator(scope)
          .first()
          .getByRole("link", { name: link });
        await expect(anchor, label).toHaveCount(1);
        await expect(anchor, label).toHaveAttribute("href", href);
        // A bubbling listener on window runs after ours: it sees any preventDefault.
        await page.evaluate(() => {
          const w = window as unknown as { prevented: boolean | null };
          w.prevented = null;
          window.addEventListener(
            "click",
            (e) => (w.prevented = e.defaultPrevented)
          );
        });
        const mark = sent.length;
        await anchor.click();
        await expect
          .poll(() => sent.slice(mark), { timeout: 5000, message: label })
          .toEqual([`${kind}-${person.id}-${where}`]);
        if (kind === "cv") {
          await page.waitForURL(new RegExp(`${person.cv.path}$`));
        } else {
          expect(
            await page.evaluate(
              () => (window as unknown as { prevented: boolean }).prevented
            ),
            label
          ).toBe(false);
        }
        await page.waitForTimeout(300);
        expect(sent.slice(mark), label).toEqual([
          `${kind}-${person.id}-${where}`,
        ]);
      } finally {
        await context.close();
      }
    }
  }
});

// ---------------------------------------------------------------------------
// AC5

outcome(
  "views, depth and reach",
  async ({ browser, fixture, baseURL }, testInfo) => {
    chromiumOnly(testInfo);
    const { context, page, sent } = await visit(browser, fixture.url, "/");
    try {
      const tab = (i: number) =>
        page.locator("#range-categories button").nth(i);
      const pick = async (i: number, want: string[]) => {
        const mark = sent.length;
        await tab(i).click();
        await expectSent(page, sent, mark, want);
      };

      // The load: one home-view, and the plate on load is no pick.
      await expectSent(page, sent, 0, ["home-view"]);

      await pick(1, [`tab-${ids[1]}`, "depth-2"]);
      await pick(1, []); // the plate already shown: not a pick
      await pick(2, [`tab-${ids[2]}`, "depth-3"]);
      await pick(1, [`tab-${ids[1]}`]); // seen: no depth
      await pick(0, [`tab-${ids[0]}`]); // the plate on load counts as seen
      for (let i = 3; i < 7; i++) {
        await pick(i, [`tab-${ids[i]}`, `depth-${i + 1}`]);
      }
      for (let n = 2; n <= 7; n++) {
        expect(
          sent.filter((name) => name === `depth-${n}`),
          `depth-${n}`
        ).toHaveLength(1);
      }
      expect(sent.filter((name) => name === "home-view")).toHaveLength(1);

      // Reach: once, when the marker first enters the viewport.
      expect(sent).not.toContain("reach-two-of-us");
      let mark = sent.length;
      await page.locator("#people-title").scrollIntoViewIfNeeded();
      await expectSent(page, sent, mark, ["reach-two-of-us"]);
      mark = sent.length;
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.locator("#people-title").scrollIntoViewIfNeeded();
      await expectSent(page, sent, mark, []);

      // Next and back pick too, wrapping at the ends; every plate is seen by now.
      await page.getByRole("button", { name: "Next plate" }).click();
      await expectSent(page, sent, mark, [`tab-${ids[0]}`]);
      mark = sent.length;
      await page.getByRole("button", { name: "Previous plate" }).click();
      await expectSent(page, sent, mark, [`tab-${ids[6]}`]);

      // A pageshow that is not a restore is not a view.
      mark = sent.length;
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.evaluate(() =>
        window.dispatchEvent(
          new PageTransitionEvent("pageshow", { persisted: false })
        )
      );
      await expectSent(page, sent, mark, []);

      // A restore (persisted pageshow) is a fresh view: its own home-view, its
      // own seen plates (the plate showing counts) and its own reach.
      await page.evaluate(() =>
        window.dispatchEvent(
          new PageTransitionEvent("pageshow", { persisted: true })
        )
      );
      await expectSent(page, sent, mark, ["home-view"]);
      await pick(1, [`tab-${ids[1]}`, "depth-2"]);
      mark = sent.length;
      await page.locator("#people-title").scrollIntoViewIfNeeded();
      await expectSent(page, sent, mark, ["reach-two-of-us"]);

      // A client navigation into `/` is a view.
      await page.evaluate(
        () => ((window as unknown as { kept: number }).kept = 1)
      );
      mark = sent.length;
      await page.locator('header a[href="/work"]:visible').first().click();
      await page.waitForURL(/\/work$/);
      await expectSent(page, sent, mark, []);
      await page.locator('header a[href="/"]:visible').first().click();
      await page.waitForURL((url) => url.pathname === "/");
      await expectSent(page, sent, mark, ["home-view"]);
      expect(
        await page.evaluate(() => (window as unknown as { kept: number }).kept)
      ).toBe(1);
    } finally {
      await context.close();
    }

    // The new home is not active on the shared build, so its `/` is the legacy
    // home, and /preview/home is the unlisted copy: neither sends a home counter.
    for (const [url, route] of [
      [baseURL!, "/"],
      [baseURL!, "/preview/home"],
      [fixture.url, "/preview/home"],
    ] as const) {
      const run = await visit(browser, url, route);
      try {
        if (route === "/preview/home") {
          await run.page.waitForTimeout(500);
          await run.page.locator("#range-categories button").nth(1).click();
          await run.page.getByRole("button", { name: "Next plate" }).click();
          await run.page.locator("#people-title").scrollIntoViewIfNeeded();
          for (const link of await run.page
            .getByRole("link", { name: /^(Download CV|Email )/ })
            .all()) {
            await link.evaluate((a) =>
              a.addEventListener("click", (e) => e.preventDefault())
            );
            await link.click();
          }
        }
        await settle(run.page);
        expect(run.sent, `${url}${route}`).toEqual([]);
      } finally {
        await run.context.close();
      }
    }

    // With the new home active and the CVs on, /about counts nothing.
    const about = await visit(browser, fixture.url, "/about");
    try {
      await about.page.waitForTimeout(500);
      await about.page.locator("#people-title").scrollIntoViewIfNeeded();
      await expect(
        about.page.getByRole("link", { name: /^Download CV/ })
      ).toHaveCount(2);
      for (const link of await about.page
        .locator("#people")
        .getByRole("link", { name: /^(Download CV|Email )/ })
        .all()) {
        await link.evaluate((a) =>
          a.addEventListener("click", (e) => e.preventDefault())
        );
        await link.click();
      }
      await settle(about.page);
      expect(about.sent).toEqual([]);
    } finally {
      await about.context.close();
    }
  }
);

// ---------------------------------------------------------------------------
// AC6

outcome(
  "counts only, small",
  async ({ browser, fixture, double, request, baseURL }, testInfo) => {
    chromiumOnly(testInfo);
    outcome.setTimeout(480_000);

    // The body is the name and nothing else, and no response sets a cookie.
    const home = await visit(browser, fixture.url, "/");
    try {
      await expectSent(home.page, home.sent, 0, ["home-view"]);
      await home.page.locator("#range-categories button").nth(1).click();
      await expectSent(home.page, home.sent, 1, [`tab-${ids[1]}`, "depth-2"]);
      const headers: Record<string, string>[] = [];
      home.page.on("response", (r) => {
        headers.push(r.headers());
      });
      await home.page.goto("/seth");
      await home.page.goto("/about");
      expect(headers.filter((h) => "set-cookie" in h)).toEqual([]);
      expect(await home.context.cookies()).toEqual([]);
      expect(home.sent.every((name) => /^[a-z0-9-]+$/.test(name))).toBe(true);
    } finally {
      await home.context.close();
    }
    const answered = await request.post(`${fixture.url}${BEACON}`, {
      headers: {
        "content-type": "text/plain;charset=UTF-8",
        "x-forwarded-for": "203.0.113.9",
      },
      data: "home-view",
    });
    expect(answered.status()).toBe(204);
    expect(answered.headers()["set-cookie"]).toBeUndefined();
    const refused = await request.post(`${fixture.url}${BEACON}`, {
      headers: {
        "content-type": "text/plain;charset=UTF-8",
        "x-forwarded-for": "203.0.113.9",
      },
      data: "contact-sent",
    });
    expect(refused.status()).toBe(400);
    expect(refused.headers()["set-cookie"]).toBeUndefined();

    // The stored keys hold the name and the month, nothing about the visitor.
    reset(double);
    useClock();
    withUpstash(double);
    const route = countRoute();
    double.calls.length = 0;
    await post(route, "email-seth-page", "203.0.113.200");
    expect(double.calls).toEqual([["incr", key("email-seth-page")]]);
    const wire = JSON.stringify(double.calls);
    expect(wire).not.toContain("203.0.113.200");
    expect(wire).not.toContain("outcomes-spec-agent");
    Date.now = realNow;

    // The beacon module is at most 1 KiB gzip.
    const beacon = readFileSync(path.join(ROOT, "lib/beacon.ts"));
    expect(gzipSync(beacon).length).toBeLessThanOrEqual(1024);

    // First-load JS on every budget route stays within 1.03 x current.
    for (const route of BUDGET_ROUTES) {
      const { status, bytes } = await firstLoadJs(browser, baseURL!, route);
      expect(status, route).toBe(200);
      expect(bytes, route).toBeLessThanOrEqual(
        1.03 * perfBaseline.current[route]
      );
    }

    // No dependency or service is added.
    const range = prRange();
    if (range) {
      const at = (sha: string) =>
        JSON.parse(git(["show", `${sha}:package.json`])) as Record<
          string,
          unknown
        >;
      const before = at(range.base);
      const after = at(range.head);
      for (const field of ["dependencies", "devDependencies", "overrides"]) {
        expect(after[field], field).toEqual(before[field]);
      }
      expect(
        git([
          "diff",
          "--name-only",
          range.base,
          range.head,
          "--",
          "package-lock.json",
        ]).trim()
      ).toBe("");
    }

    // With JavaScript off, the anchors keep their destinations and count nothing.
    for (const person of PEOPLE) {
      for (const route of [`/${person.id}`, "/"]) {
        const off = await visit(browser, fixture.url, route, { js: false });
        try {
          const scope = route === "/" ? `#${person.id}` : "main";
          const cv = off.page
            .locator(scope)
            .first()
            .getByRole("link", { name: /^Download CV/ });
          const email = off.page
            .locator(scope)
            .first()
            .getByRole("link", { name: /^Email / });
          await expect(cv, route).toHaveAttribute("href", person.cv.path);
          await expect(email, route).toHaveAttribute(
            "href",
            `mailto:${person.email}`
          );
          await cv.click();
          await off.page.waitForURL(new RegExp(`${person.cv.path}$`));
          await settle(off.page);
          expect(off.sent, route).toEqual([]);
        } finally {
          await off.context.close();
        }
      }
    }
  }
);

// ---------------------------------------------------------------------------
// AC7

function report(
  dir: string,
  counts: Record<string, number>,
  args: string[]
): { status: number | null; rows: Map<string, [string, string]>; out: string } {
  const file = path.join(dir, "fixture.json");
  writeFileSync(file, JSON.stringify(counts));
  const run = spawnSync("npm", ["run", "--silent", "outcomes", "--", ...args], {
    cwd: ROOT,
    encoding: "utf8",
    env: {
      ...process.env,
      OUTCOMES_FIXTURE: file,
      UPSTASH_REDIS_REST_URL: "",
      UPSTASH_REDIS_REST_TOKEN: "",
    },
  });
  const rows = new Map<string, [string, string]>();
  for (const line of run.stdout.split("\n")) {
    const parts = line.split(" | ");
    if (parts.length === 3) rows.set(parts[0], [parts[1], parts[2]]);
  }
  return { status: run.status, rows, out: `${run.stdout}${run.stderr}` };
}

outcome("report and incomplete months", async ({}, testInfo) => {
  chromiumOnly(testInfo);
  const dir = mkdtempSync(path.join(tmpdir(), "prv23-report-"));
  try {
    const k = (name: string, month: string) => key(name, month);
    const counts: Record<string, number> = {
      [k("contact-sent", "2026-03")]: 4,
      [k("cv-seth-page", "2026-03")]: 7,
      [k("cv-christine-page", "2026-03")]: 3,
      [k("cv-seth-home", "2026-03")]: 5,
      [k("cv-christine-home", "2026-03")]: 2,
      [k("email-seth-page", "2026-03")]: 11,
      [k("email-christine-page", "2026-03")]: 6,
      [k("email-seth-home", "2026-03")]: 9,
      [k("email-christine-home", "2026-03")]: 1,
      [k("home-view", "2026-03")]: 40,
      [k(`tab-${ids[1]}`, "2026-03")]: 13,
      [k("depth-2", "2026-03")]: 10,
      [k("depth-3", "2026-03")]: 8,
      [k("reach-two-of-us", "2026-03")]: 20,
      // April has different, nonzero counts.
      [k("contact-sent", "2026-04")]: 1,
      [k("cv-seth-page", "2026-04")]: 2,
      [k("home-view", "2026-04")]: 8,
      [k(`tab-${ids[1]}`, "2026-04")]: 5,
      [k("depth-2", "2026-04")]: 6,
      [k("reach-two-of-us", "2026-04")]: 2,
    };
    const common = [
      "--baseline",
      "0",
      "--live",
      "2026-01-10",
      "--activated",
      "2026-02-05",
      "--cv-from",
      "2026-02-20",
    ];
    const run = (month: string, extra = common) =>
      report(dir, counts, ["--month", month, ...extra]);
    const complete = "complete";

    // March: every start date is in an earlier month, so every row counts.
    const march = run("2026-03");
    expect(march.status, march.out).toBe(0);
    const value = (r: ReturnType<typeof report>, row: string) =>
      r.rows.get(row)?.[0];
    const status = (r: ReturnType<typeof report>, row: string) =>
      r.rows.get(row)?.[1];
    expect(value(march, "enquiries")).toBe("4 (above baseline 0)");
    expect(value(march, "cv seth page")).toBe("7");
    expect(value(march, "cv christine page")).toBe("3");
    expect(value(march, "cv seth home")).toBe("5");
    expect(value(march, "cv christine home")).toBe("2");
    expect(value(march, "email seth page")).toBe("11");
    expect(value(march, "email christine page")).toBe("6");
    expect(value(march, "email seth home")).toBe("9");
    expect(value(march, "email christine home")).toBe("1");
    expect(value(march, "home views")).toBe("40");
    expect(value(march, `tab ${ids[1]}`)).toBe("13");
    expect(value(march, "depth 2")).toBe("10");
    expect(value(march, "depth 3")).toBe("8");
    expect(value(march, "second-plate share")).toBe("25.0%");
    expect(value(march, "reach share")).toBe("50.0%");
    for (const row of march.rows.keys())
      expect(status(march, row), row).toBe(complete);
    expect(march.out).toContain(
      `${march.rows.size} of ${march.rows.size} rows count toward targets`
    );

    // April uses only April's counts.
    const april = run("2026-04");
    expect(value(april, "enquiries")).toBe("1 (above baseline 0)");
    expect(value(april, "cv seth page")).toBe("2");
    expect(value(april, "cv christine page")).toBe("0");
    expect(value(april, "home views")).toBe("8");
    expect(value(april, `tab ${ids[1]}`)).toBe("5");
    expect(value(april, "second-plate share")).toBe("75.0%");
    expect(value(april, "reach share")).toBe("25.0%");
    expect(april.out).not.toContain("40");

    // Zero home views: the shares are unavailable.
    const quiet = run("2026-05");
    expect(value(quiet, "home views")).toBe("0");
    expect(value(quiet, "second-plate share")).toBe("unavailable");
    expect(value(quiet, "reach share")).toBe("unavailable");
    expect(value(quiet, "enquiries")).toBe("0 (at baseline 0)");

    // The month that contains a start date is excluded, row by row.
    const liveMonth = run("2026-03", [
      "--baseline",
      "0",
      "--live",
      "2026-03-31",
      "--activated",
      "2026-02-05",
      "--cv-from",
      "2026-02-20",
    ]);
    expect(status(liveMonth, "email seth page")).toContain("incomplete");
    expect(status(liveMonth, "cv seth page")).toContain("incomplete");
    expect(status(liveMonth, "email seth home")).toBe(complete);
    expect(status(liveMonth, "enquiries")).toBe(complete);
    const activatedMonth = run("2026-03", [
      "--baseline",
      "0",
      "--live",
      "2026-01-10",
      "--activated",
      "2026-03-01",
      "--cv-from",
      "2026-02-20",
    ]);
    expect(status(activatedMonth, "enquiries")).toContain("incomplete");
    expect(status(activatedMonth, "home views")).toContain("incomplete");
    expect(status(activatedMonth, "second-plate share")).toContain(
      "incomplete"
    );
    expect(status(activatedMonth, "email seth page")).toBe(complete);
    expect(status(activatedMonth, "cv seth home")).toContain("incomplete");
    expect(status(activatedMonth, "cv seth page")).toBe(complete);
    // The CV start month, and no --cv-from at all: CV rows only.
    const cvMonth = run("2026-03", [
      "--baseline",
      "0",
      "--live",
      "2026-01-10",
      "--activated",
      "2026-02-05",
      "--cv-from",
      "2026-03-15",
    ]);
    for (const row of [
      "cv seth page",
      "cv seth home",
      "cv christine page",
      "cv christine home",
    ]) {
      expect(status(cvMonth, row), row).toContain("incomplete");
    }
    expect(status(cvMonth, "email seth page")).toBe(complete);
    expect(status(cvMonth, "email seth home")).toBe(complete);
    const noCv = run("2026-03", [
      "--baseline",
      "0",
      "--live",
      "2026-01-10",
      "--activated",
      "2026-02-05",
    ]);
    expect(status(noCv, "cv seth page")).toContain("--cv-from");
    expect(status(noCv, "cv christine home")).toContain("--cv-from");
    expect(status(noCv, "email seth page")).toBe(complete);
    expect(noCv.out).toMatch(/\d+ of \d+ rows count toward targets/);
    expect(noCv.out).not.toContain(
      `${noCv.rows.size} of ${noCv.rows.size} rows`
    );

    // The current UTC month and a future one are incomplete, outside targets.
    const now = new Date();
    const shift = (months: number) =>
      new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + months, 1))
        .toISOString()
        .slice(0, 7);
    for (const month of [shift(0), shift(2)]) {
      const open = run(month, [
        "--baseline",
        "0",
        "--live",
        "2020-01-01",
        "--activated",
        "2020-01-01",
        "--cv-from",
        "2020-01-01",
      ]);
      expect(open.status, open.out).toBe(0);
      for (const row of open.rows.keys()) {
        expect(status(open, row), `${month} ${row}`).toContain("incomplete");
      }
      expect(open.out).toContain(
        `0 of ${open.rows.size} rows count toward targets`
      );
    }

    // Bad input fails loudly.
    expect(run("2026-13").status).not.toBe(0);
    expect(
      report(dir, counts, ["--month", "2026-03", "--baseline", "0"]).status
    ).not.toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// AC8

const SCOPE = [
  /^lib\/outcomes\.ts$/,
  /^lib\/beacon\.ts$/,
  /^lib\/rate-limit\.ts$/,
  /^app\/api\/count\//,
  /^app\/api\/contact\/route\.ts$/,
  /^components\/range\//,
  /^components\/home\/RangeHome\.tsx$/,
  /^components\/people\//,
  /^app\/seth\//,
  /^app\/christine\//,
  /^scripts\/outcomes\.ts$/,
  /^package\.json$/,
  /^e2e\/outcomes\.spec\.ts$/,
  /^docs\/tickets\/PRV-23\.md$/,
  /^e2e\/(range|real-plates|photo-bundle)\.spec\.ts$/,
];

const outsideScope = (files: string[]) =>
  files.filter((file) => !SCOPE.some((rule) => rule.test(file)));

/** The added and removed lines of one file's diff, trimmed, blanks dropped. */
function changedLines(range: PrRange, file: string) {
  const lines = git(["diff", "-U0", range.base, range.head, "--", file]).split(
    "\n"
  );
  const pick = (mark: string) =>
    lines
      .filter(
        (line) => line.startsWith(mark) && !line.startsWith(mark.repeat(3))
      )
      .map((line) => line.slice(1).trim())
      .filter(Boolean);
  return { added: pick("+"), removed: pick("-") };
}

/** The PR this suite was written for: its base does not hold this file yet. */
function ownPr(): { range: PrRange } | { skip: string } {
  const range = prRange();
  if (!range) return { skip: NO_PR };
  const has = spawnSync(
    "git",
    ["cat-file", "-e", `${range.base}:e2e/outcomes.spec.ts`],
    { cwd: ROOT }
  );
  if (has.status === 0)
    return { skip: `${range.base} already holds e2e/outcomes.spec.ts` };
  return { range };
}

outcome(
  "changes stay within PRV-23 scope",
  async ({ browser, baseURL, request }, testInfo) => {
    chromiumOnly(testInfo);
    const own = ownPr();
    outcome.skip(
      "skip" in own,
      `${"skip" in own ? own.skip : ""}: PRV-23's scope is checked on its own PR.`
    );
    const range = (own as { range: PrRange }).range;
    const { base, head } = range;

    const files = git(["diff", "--name-only", "--no-renames", base, head])
      .split("\n")
      .filter(Boolean);
    expect(outsideScope(files)).toEqual([]);
    // Control: the boundary catches what it should.
    expect(
      outsideScope([
        "lib/outcomes.ts",
        "components/layout/Header.tsx",
        "e2e/fixtures/urls.json",
        "docs/tickets/PRV-23.md",
        "docs/tickets/PRV-22.md",
        "e2e/guards.spec.ts",
      ])
    ).toEqual([
      "components/layout/Header.tsx",
      "e2e/fixtures/urls.json",
      "docs/tickets/PRV-22.md",
      "e2e/guards.spec.ts",
    ]);

    // package.json differs from the base only by the added outcomes script.
    const manifest = (sha: string) =>
      JSON.parse(git(["show", `${sha}:package.json`])) as {
        scripts: Record<string, string>;
      };
    const before = manifest(base);
    const after = manifest(head);
    expect(after.scripts.outcomes).toBe("tsx scripts/outcomes.ts");
    delete after.scripts.outcomes;
    expect(after).toEqual(before);

    // lib/rate-limit.ts changes only by the Upstash error fallback.
    const limiter = changedLines(range, "lib/rate-limit.ts");
    expect(limiter.removed).toEqual([
      "const { success } = await ratelimit.limit(key);",
      "return !success;",
    ]);
    expect(limiter.added.filter((line) => !line.startsWith("//"))).toEqual([
      "try {",
      "const { success } = await ratelimit.limit(key);",
      "return !success;",
      "} catch {",
      "return isRateLimitedInMemory(key);",
      "}",
    ]);

    // The contact route gains the import and the one increment, nothing else.
    const contact = changedLines(range, "app/api/contact/route.ts");
    expect(contact.removed).toEqual([]);
    expect(contact.added).toEqual([
      'import { countContactSent } from "@/lib/outcomes";',
      "await countContactSent();",
    ]);

    // The three specs that enforce the Range client budget change one line each:
    // the cap, from 8 * 1024 to 8320, with a comment naming the ruling.
    for (const [file, subject] of [
      ["e2e/range.spec.ts", "gzip"],
      ["e2e/real-plates.spec.ts", "gzip"],
      ["e2e/photo-bundle.spec.ts", "now.gzip"],
    ]) {
      // The head is the base with that one assertion replaced in place: the
      // ruling comment, then the new cap as live code on the next line.
      const old = `  expect(${subject}).toBeLessThanOrEqual(8 * 1024);\n`;
      const baseSource = git(["show", `${base}:${file}`]);
      expect(baseSource.split(old).length - 1, file).toBe(1);
      expect(git(["show", `${head}:${file}`]), file).toBe(
        baseSource.replace(
          old,
          "  // Range client budget: 8,320 B gzip (owner ruling, 2026-12-07; was 8,192 B)\n" +
            `  expect(${subject}).toBeLessThanOrEqual(8320);\n`
        )
      );
    }

    // Every URL in urls.json keeps its status: a 200, or a 308 that leads to one.
    const urls = (
      JSON.parse(git(["show", `${base}:e2e/fixtures/urls.json`])) as {
        urls: string[];
      }
    ).urls;
    const origin = new URL(baseURL!).origin;
    const failures: string[] = [];
    const nav: Record<string, string> = {};
    for (const url of urls) {
      let target = new URL(url, origin).href;
      const statuses: number[] = [];
      for (let hop = 0; hop < 5; hop++) {
        const res = await request.get(target, { maxRedirects: 0 });
        statuses.push(res.status());
        if (res.status() !== 308) break;
        target = new URL(res.headers()["location"], target).href;
      }
      const last = statuses[statuses.length - 1];
      if (last !== 200 || !statuses.slice(0, -1).every((s) => s === 308)) {
        failures.push(`${url}: ${statuses.join(" -> ")}`);
      }
    }
    expect(failures).toEqual([]);
    // The shared navigation is the same on every page.
    for (const url of ["/", "/about", "/work", "/blog", "/contact"]) {
      const html = await (await request.get(`${origin}${url}`)).text();
      nav[url] = [
        ...html.matchAll(/<(?:header|footer)[\s\S]*?<\/(?:header|footer)>/g),
      ]
        .flatMap((m) => [...m[0].matchAll(/href="([^"]*)"/g)].map((h) => h[1]))
        .join(" ");
    }
    expect(new Set(Object.values(nav)).size).toBe(1);

    // With collection off (the beacon blocked), the links and the Range behave as before.
    const context = await browser.newContext({
      baseURL,
      viewport: { width: 1440, height: 900 },
    });
    try {
      const page = await context.newPage();
      await stubVercelInsights(page);
      await page.route(`**${BEACON}`, (r) => r.abort());
      await page.goto("/preview/home", { waitUntil: "load" });
      const tab = (i: number) =>
        page.locator("#range-categories button").nth(i);
      await expect(tab(0)).toHaveAttribute("aria-pressed", "true");
      await expect
        .poll(async () => {
          await tab(2).click();
          return tab(2).getAttribute("aria-pressed");
        })
        .toBe("true");
      await page.getByRole("button", { name: "Next plate" }).click();
      await expect(tab(3)).toHaveAttribute("aria-pressed", "true");
      await page.getByRole("button", { name: "Previous plate" }).click();
      await expect(tab(2)).toHaveAttribute("aria-pressed", "true");
      for (const person of PEOPLE) {
        await expect(
          page.locator(`#${person.id}`).getByRole("link", { name: /^Email / })
        ).toHaveAttribute("href", `mailto:${person.email}`);
        await page.goto(`/${person.id}`, { waitUntil: "load" });
        await expect(
          page.locator("main").getByRole("link", { name: /^Email / })
        ).toHaveAttribute("href", `mailto:${person.email}`);
        await page.goto("/preview/home", { waitUntil: "load" });
      }
    } finally {
      await context.close();
    }
  }
);
