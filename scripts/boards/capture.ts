/**
 * Pinned rendering for boards and the site alike: Chromium, DPR 1, the
 * sections' viewports, the fixed clock and time zone, pinned fonts, local
 * requests only. A capture loads a page, reaches a state through its
 * accessible controls, records the motion that runs, settles every
 * animation, measures the rows and, for references, shoots each row.
 */
import { existsSync, readFileSync } from "node:fs";
import { availableParallelism, loadavg } from "node:os";
import path from "node:path";
import type { Browser, BrowserContext, Page } from "@playwright/test";
import {
  captureKey,
  sha256,
  type Capture,
  type Manifest,
  type Motion,
  type Row,
  type FramedRecord,
  type RowsOmittedRecord,
  type Sections,
  type StateDef,
  type Step,
  type Target,
  type Theme,
  type Width,
} from "./model";
import { loadSource, recordsLoad, type Hide } from "./plan";

export const INPAGE = path.join(__dirname, "inpage.js");
export const BOARD_ORIGIN = "http://boards.local";

/** What a row needs in the page: its selector and its child rows'. */
export interface RowQuery {
  id: string;
  selector: string;
  exclude: string[];
  named: [string, string][];
  /**
   * The frame rows to resolve in this row (PRV-34): each deviation's id and
   * its selector on this side. The check alone asks for them.
   */
  frames?: {
    id: string;
    selector: string;
    list?: boolean;
    nth?: number;
    of?: number;
  }[];
  /**
   * The `rows` deviations to measure in this row (PRV-35): each deviation's
   * id and its row selector on this side. The check alone asks for them.
   */
  lists?: { id: string; selector: string }[];
}

export function rowQueries(
  rows: Row[],
  all: Row[],
  side: "board" | "site"
): RowQuery[] {
  return rows.map((row) => ({
    id: row.id,
    selector: side === "board" ? row.board : row.site,
    exclude: all
      .filter((r) => r.parent === row.id)
      .map((r) => (side === "board" ? r.board : r.site)),
    named: Object.entries(row.keys ?? {}).map(([name, k]) => [
      name,
      side === "board" ? k.board : k.site,
    ]),
  }));
}

export interface ContextOptions {
  width: Width;
  reducedMotion: boolean;
}

async function newContext(
  browser: Browser,
  sections: Sections,
  opts: ContextOptions,
  extra: Parameters<Browser["newContext"]>[0] = {}
): Promise<BrowserContext> {
  const viewport = sections.viewports[opts.width];
  const ctx = await browser.newContext({
    viewport,
    deviceScaleFactor: 1,
    timezoneId: sections.timezone,
    locale: "en-GB",
    reducedMotion: opts.reducedMotion ? "reduce" : "no-preference",
    colorScheme: "light",
    serviceWorkers: "block",
    ...extra,
  });
  await ctx.addInitScript({ path: INPAGE });
  return ctx;
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};
export const contentType = (file: string) =>
  TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";

/** Each recorded list frame's element and ancestors, named `<id>.<n>`. */
function framedEls(
  asked: { id: string; section: string }[],
  measured: Capture
): { name: string; section: string; el: number; path: number[] }[] {
  return asked.flatMap((a) =>
    (measured.rows[a.section]?.frames?.[a.id]?.list ?? []).flatMap((f, i) =>
      f.el === undefined
        ? []
        : [
            {
              name: `${a.id}.${i + 1}`,
              section: a.section,
              el: f.el,
              path: f.path ?? [],
            },
          ]
    )
  );
}

/**
 * A board context: the board, its photos and the runtime come from the
 * boards directory and the runtime bytes; Google Fonts is answered with the
 * committed stylesheet and font files; every other request is refused.
 */
export async function boardContext(
  browser: Browser,
  sections: Sections,
  dir: string,
  manifest: Manifest,
  runtime: Buffer,
  opts: ContextOptions,
  refused: string[] = []
): Promise<BrowserContext> {
  const ctx = await newContext(browser, sections, opts);
  if (sha256(runtime) === realRuntimePin()) realBoards.add(ctx);
  const fonts = path.join(dir, "fonts");
  await ctx.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === BOARD_ORIGIN) {
      const rel = decodeURIComponent(url.pathname.slice(1));
      if (rel === "support.js")
        return route.fulfill({ body: runtime, contentType: TYPES[".js"] });
      const allowed =
        rel in manifest.boards ||
        (rel.startsWith("img/") && rel.slice(4) in manifest.images);
      if (allowed)
        return route.fulfill({
          body: readFileSync(path.join(dir, rel)),
          contentType: contentType(rel),
        });
      refused.push(url.href);
      return route.fulfill({ status: 404, body: "" });
    }
    if (url.host === "fonts.googleapis.com")
      return route.fulfill({
        body: readFileSync(path.join(fonts, manifest.fontCss)),
        contentType: TYPES[".css"],
      });
    if (url.host === "fonts.gstatic.com") {
      const name = path.basename(url.pathname);
      if (name in manifest.fonts)
        return route.fulfill({
          body: readFileSync(path.join(fonts, name)),
          contentType: TYPES[".woff2"],
          headers: { "access-control-allow-origin": "*" },
        });
    }
    if (url.protocol === "data:" || url.protocol === "blob:")
      return route.continue();
    refused.push(url.href);
    return route.abort();
  });
  return ctx;
}

const FONT_FILE = /\.(woff2?|ttf|otf)$/i;

/**
 * A site context: same-origin requests only, so images stay local. Each
 * font file the site loads is noted with its sha256 in `fonts`, so its faces
 * can be bound to the pinned files.
 */
export async function siteContext(
  browser: Browser,
  sections: Sections,
  baseURL: string,
  opts: ContextOptions,
  fonts: Map<string, string> = new Map()
): Promise<BrowserContext> {
  const ctx = await newContext(browser, sections, opts, { baseURL });
  const origin = new URL(baseURL).origin;
  await ctx.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin && FONT_FILE.test(url.pathname)) {
      // A kept-alive socket the server closed while the runner was busy is
      // reset when reused ("socket hang up"): the fetch is made again, once,
      // on a new socket. Playwright retries a reset (ECONNRESET) only, so any
      // other failure, and the file served, are checked as before (PRV-39).
      const response = await route.fetch({ maxRetries: 1 });
      const body = await response.body();
      if (response.ok()) fonts.set(url.href, sha256(body));
      return route.fulfill({ response, body });
    }
    if (
      url.origin === origin ||
      url.protocol === "data:" ||
      url.protocol === "blob:"
    )
      return route.continue();
    return route.abort();
  });
  return ctx;
}

/** The pinned photos a board page shows (`img/<file>`), by file name. */
export async function boardPhotos(page: Page): Promise<string[]> {
  const urls = (await page.evaluate(() =>
    (
      window as unknown as { __fidelity: { photos(): string[] } }
    ).__fidelity.photos()
  )) as string[];
  const prefix = `${BOARD_ORIGIN}/img/`;
  return urls
    .filter((u) => u.startsWith(prefix))
    .map((u) => decodeURIComponent(u.slice(prefix.length)));
}

export interface FontFaceReport {
  family: string;
  weight: string;
  style: string;
  urls: string[];
  local: boolean;
  status: string;
}

/** The page's @font-face rules and load status, and the faces its rows use. */
export const fontsReport = (page: Page, rows: RowQuery[], sections: Sections) =>
  page.evaluate(
    (spec) =>
      (
        window as unknown as {
          __fidelity: { fonts(s: unknown): unknown };
        }
      ).__fidelity.fonts(spec),
    {
      rows,
      text:
        sections.keys.text +
        ", " +
        sections.keys.heading +
        ", " +
        sections.keys.control,
    }
  ) as Promise<{ faces: FontFaceReport[]; used: string[] }>;

const locate = (page: Page, t: Target) =>
  page
    .getByRole(t.role as Parameters<Page["getByRole"]>[0], {
      name: t.name,
      exact: true,
    })
    .first();

async function frames(page: Page, n = 2) {
  for (let i = 0; i < n; i++)
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => r(null)))
    );
}

/**
 * How long a step's target may take to be ready, and the click on it to land
 * (PRV-39). Both are paced by the page's frames and the renderer's replies,
 * which a starved host slows: the target stable over two frames, then the
 * click's own checks, the input's dispatch, and the renderer acknowledging it
 * once the page's handler has run. Each has taken over 5 s on a starved host.
 * 15 s is the capture's bound for its other waits on the page.
 */
const STEP_TIMEOUT = 15_000;

export async function runSteps(page: Page, steps: Step[]) {
  for (const step of steps) {
    if (step.mock) {
      const { url, status, body } = step.mock;
      await page.route(url, (route) =>
        route.fulfill({
          status,
          body: body ?? "{}",
          contentType: "application/json",
        })
      );
    }
    if (step.fill) await locate(page, step.fill.target).fill(step.fill.value);
    if (step.click) {
      const target = locate(page, step.click);
      // Ready: on the page, visible, stable and in view, and the page drawing
      // frames since, before the click is timed.
      await target.scrollIntoViewIfNeeded({ timeout: STEP_TIMEOUT });
      await frames(page, 2);
      await target.click({ timeout: STEP_TIMEOUT });
    }
    if (step.press) await page.keyboard.press(step.press);
  }
}

export const stepsFor = (def: StateDef | undefined, side: "board" | "site") =>
  (side === "board" ? def?.board : def?.site) ?? def?.steps ?? [];

export interface StateRequest {
  /** "default" or a key of sections.states. */
  state: string;
  theme: Theme;
  /** The page starts in the other theme and its toggle is pressed. */
  toggle: boolean;
}

/** A page ready to measure: loaded, fonts in, load motion recorded. */
export async function load(page: Page, url: string, clock: string) {
  await page.clock.setFixedTime(new Date(clock));
  await page.goto(url, { waitUntil: "load" });
  // A picture the browser holds back until it nears the viewport (lazy, far
  // down a long page) never loads on its own here: bring each one in range,
  // then return to the top. Pages with no such picture, and every board
  // (its pictures carry no loading attribute), skip this and are untouched.
  const held = await page.evaluate(
    () =>
      [...document.images].filter((i) => i.loading === "lazy" && !i.complete)
        .length
  );
  if (held > 0) {
    await page.evaluate(async () => {
      const frame = () =>
        new Promise<void>((done) => requestAnimationFrame(() => done()));
      for (const img of document.querySelectorAll<HTMLImageElement>(
        "img[loading=lazy]"
      )) {
        if (img.complete) continue;
        img.scrollIntoView({ block: "center", behavior: "instant" });
        await frame();
        await frame();
      }
    });
  }
  // Rendered: a main landmark, every font and every picture in.
  await page.waitForFunction(
    () =>
      !!document.querySelector("main") &&
      document.fonts.status === "loaded" &&
      [...document.images].every((i) => i.complete),
    undefined,
    { timeout: 15_000 }
  );
  await page.evaluate(() => document.fonts.ready);
  if (held > 0) {
    await page.evaluate(() =>
      window.scrollTo({ top: 0, left: 0, behavior: "instant" })
    );
    await page.waitForFunction(() => window.scrollY === 0, undefined, {
      timeout: 15_000,
    });
  }
  await frames(page, 3);
}

/**
 * Lets the motions a step started begin, then takes them. A view transition
 * the step started is waited for until it is ready, and every animation
 * until it has begun (motionBegun), however long that takes.
 */
async function takeMotion(page: Page, rows: RowQuery[], sections: Sections) {
  await frames(page, 3);
  await page.waitForTimeout(60);
  return page.evaluate(
    async (spec) => {
      const f = (
        window as unknown as {
          __fidelity: {
            transitionReady(): Promise<void>;
            motionBegun(): Promise<void>;
            motionTake(s: unknown): unknown;
          };
        }
      ).__fidelity;
      await f.transitionReady();
      await f.motionBegun();
      return f.motionTake(spec);
    },
    { rows, keys: sections.keys }
  ) as Promise<Motion[]>;
}

type Fid = {
  __fidelity: {
    drawOn(ms: number, frames: number): Promise<boolean>;
    motionStart(): void;
    holdArm(at: number): void;
    settle(): Promise<void>;
    motionSweep(): void;
    hold(at: number): Promise<[number, number, number, number] | null>;
    hide(e: { selector: string; mode?: string }[]): void;
    reduce(spec: unknown): unknown;
    render(spec: unknown): void;
    omitRows(spec: unknown): RowsOmittedRecord[];
    measure(spec: unknown): Capture;
  };
};

const fid = (page: Page) => ({
  settle: () =>
    page.evaluate(() => (window as unknown as Fid).__fidelity.settle()),
  hold: (at: number) =>
    page.evaluate((x) => (window as unknown as Fid).__fidelity.hold(x), at),
  motionStart: () =>
    page.evaluate(() => (window as unknown as Fid).__fidelity.motionStart()),
  holdArm: (at: number) =>
    page.evaluate((x) => (window as unknown as Fid).__fidelity.holdArm(x), at),
  hide: (e: { selector: string; mode?: string }[]) =>
    page.evaluate((x) => (window as unknown as Fid).__fidelity.hide(x), e),
  drawOn: (ms: number, frames: number) =>
    page.evaluate(
      ([m, f]) => (window as unknown as Fid).__fidelity.drawOn(m, f),
      [ms, frames] as const
    ),
});

/**
 * How long, and for how many frames at least, the page draws on between
 * the read of the viewport and the first full-page shot, when a finished
 * animation still fills. On a quiet host the page had moved to its settled
 * rendering in every shot taken 800 ms or more after the read; on a busy
 * host no wait made sure of it (see PRV-33's root-cause record).
 */
const DRAW_ON_MS = 1500;
const DRAW_ON_FRAMES = 30;

/** Contexts that draw the real boards (the pinned canvas runtime). */
const realBoards = new WeakSet<BrowserContext>();

/** The real boards' runtime pin, or null outside the repo. */
function realRuntimePin(): string | null {
  const file = path.join(__dirname, "../../docs/boards/manifest.json");
  if (!existsSync(file)) return null;
  return (JSON.parse(readFileSync(file, "utf8")) as Manifest).runtime.sha256;
}

/** The host counts as busy above this share of its cores (1-minute load). */
const BUSY_SHARE = 0.5;

/**
 * Why the host is too busy for a real board's settled shot of a finished
 * animation that still fills, or null when it is quiet enough. On a busy
 * host Chromium draws such an element either way whatever the wait, so a
 * reference shot of it taken there could hold the other rendering.
 */
export function hostBusy(): string | null {
  const [load] = loadavg();
  const cores = availableParallelism();
  if (load <= BUSY_SHARE * cores) return null;
  return (
    `the host is busy (1-minute load ${load.toFixed(2)} on ${cores} cores, ` +
    `over ${BUSY_SHARE * cores}): a finished animation that still fills is ` +
    "drawn either way on a busy host, so its shot would depend on the load; " +
    "capture the real boards on a quiet host"
  );
}

/**
 * The guard's refusal (`hostBusy`): a real board's capture of a finished
 * animation that still fills, stopped because the host is busy. Its name
 * leads the trace a regeneration prints when it stops on it.
 */
export class HostBusyError extends Error {}
Object.defineProperty(HostBusyError.prototype, "name", {
  value: "HostBusyError",
});

/**
 * The exit status of a regeneration the guard stopped (EX_TEMPFAIL), which
 * nothing else in a regeneration exits with: boards:regen exits 1 on any
 * error, and a process where the guard refused turns that 1 into this.
 * Nothing on the way up catches a HostBusyError, so such a regeneration
 * stops on the refusal.
 */
export const HOST_BUSY_EXIT = 75;

let refused = false;
function noteRefusal() {
  if (refused) return;
  refused = true;
  process.once("exit", (code) => {
    if (code === 1) process.exitCode = HOST_BUSY_EXIT;
  });
}

/**
 * A read of the viewport, then, if a finished animation still fills, the
 * page draws on for a while, then the page's first full-page shot. On a
 * quiet host the page has moved to its settled rendering by the time that
 * shot lands, so it fixes the same rendering. A real board's capture of
 * such an animation on a busy host fails instead (`hostBusy`).
 */
async function fixRendering(page: Page, side: "board" | "site") {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Page.captureScreenshot", { format: "png" });
    const fills = await fid(page).drawOn(DRAW_ON_MS, DRAW_ON_FRAMES);
    const busy =
      fills && side === "board" && realBoards.has(page.context())
        ? hostBusy()
        : null;
    if (busy) {
      noteRefusal();
      throw new HostBusyError(busy);
    }
    await cdp.send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: true,
      clip: { x: 0, y: 0, width: 1, height: 1, scale: 1 },
    });
  } finally {
    await cdp.detach();
  }
}

/**
 * Runs a state's steps, each one from rest: the motions a step starts are
 * noted, then settled, before the next step. A step that lands while the
 * last one's transition is still moving would start its own from wherever
 * that transition had got to, which depends on how fast the host is (the
 * holly deck's "Next photo" clicks recorded a different start direction
 * run to run).
 */
export async function runStepsAtRest(page: Page, steps: Step[]) {
  for (const [i, step] of steps.entries()) {
    await runSteps(page, [step]);
    if (i === steps.length - 1) break;
    await frames(page, 3);
    await page.waitForTimeout(60);
    await page.evaluate(async () => {
      const f = (
        window as unknown as {
          __fidelity: { transitionReady(): Promise<void>; motionSweep(): void };
        }
      ).__fidelity;
      await f.transitionReady();
      f.motionSweep();
    });
    await fid(page).settle();
  }
}

/**
 * The load motion a board's capture records. A board drawn as a still frame
 * (a source's `loadMotion` in sections.json) records, for the rows that name
 * it, the load motion of that board at the same width and motion setting:
 * the board is loaded on a page of its own in the same context and its load
 * motion taken as this page's was. The rows' motion keeps that board's
 * order, after this page's own for every other row.
 */
async function boardLoadMotion(
  page: Page,
  sections: Sections,
  rows: RowQuery[],
  theme: Theme,
  own: Motion[]
): Promise<Motion[]> {
  const url = new URL(page.url());
  if (url.origin !== BOARD_ORIGIN) return own;
  const board = decodeURIComponent(url.pathname.slice(1));
  const vw = page.viewportSize()?.width;
  const width = (Object.keys(sections.viewports) as Width[]).find(
    (w) => sections.viewports[w].width === vw
  );
  const source = width ? loadSource(sections, board, width, theme) : null;
  if (!source) return own;
  const mine = (m: Motion) => m.row !== null && source.rows.includes(m.row);
  const other = await page.context().newPage();
  const errors: string[] = [];
  other.on("pageerror", (e) => errors.push(e.message));
  try {
    await load(other, `${BOARD_ORIGIN}/${source.board}`, sections.clock);
    const motion = await takeMotion(other, rows, sections);
    if (errors.length) throw new Error(`${source.board}: ${errors.join("; ")}`);
    return [...own.filter((m) => !mine(m)), ...motion.filter(mine)];
  } finally {
    await other.close();
    await page.bringToFront();
  }
}

/**
 * Reaches one state on a loaded page and measures it. The page is left in
 * that state, so the caller can shoot it.
 */
export async function captureState(
  page: Page,
  sections: Sections,
  rows: RowQuery[],
  req: StateRequest,
  side: "board" | "site",
  opts: {
    /**
     * Board elements to hide ("hide", "remove"), replace by their text
     * ("unwrap") or leave out ("omit", "rows-omitted"); see Hide in plan.ts.
     */
    hide?: (Omit<Hide, "mode"> & { mode?: Hide["mode"] })[];
    /**
     * Frame rows to record on a list (PRV-46), board side: where one's
     * selector (`selector`, the board value with its sc-for steps removed)
     * matches two or more elements of the rendered row `section`, they are
     * recorded as the capture's `framed`.
     */
    listFrames?: {
      id: string;
      section: string;
      board: string;
      selector: string;
      /** Under a board loop: recorded at any length from one. */
      loop?: boolean;
    }[];
    /** The site reads the board's token names at its own scope. */
    tokenNames?: string[];
    /**
     * Reduced motion: the capture's motion is everything that ran from load
     * on (the load, the theme toggle and the state's steps), not only the
     * state's own.
     */
    allMotion?: boolean;
  } = {}
): Promise<Capture> {
  const ownLoad = await takeMotion(page, rows, sections);
  await fid(page).settle();
  const loadMotion =
    side === "board" && recordsLoad(req.state, !!opts.allMotion)
      ? await boardLoadMotion(page, sections, rows, req.theme, ownLoad)
      : ownLoad;
  const everything = [...loadMotion];
  const other: Theme = req.theme === "light" ? "dark" : "light";
  if (req.toggle) {
    await runSteps(page, sections.theme[other]);
    await page.waitForTimeout(40);
    everything.push(...(await takeMotion(page, rows, sections)));
    await fid(page).settle();
    await page.waitForTimeout(40);
    everything.push(...(await takeMotion(page, rows, sections)));
  }
  // Unwrapped and omitted elements, and omitted rows, are changed once the
  // state is reached, so its motion and steps are the board's own.
  const late = (h: { mode?: Hide["mode"] }) =>
    h.mode === "unwrap" ||
    h.mode === "omit" ||
    h.mode === "rows-omitted" ||
    h.mode === "render";
  const hides = (opts.hide ?? []).filter((h) => !late(h));
  const rowsOut = (opts.hide ?? []).filter((h) => h.mode === "rows-omitted");
  const reduce = (opts.hide ?? []).filter(
    (h) => late(h) && h.mode !== "rows-omitted" && h.mode !== "render"
  );
  const drawn = (opts.hide ?? []).filter((h) => h.mode === "render");
  // A state held in flight is measured mid transition: nothing is changed
  // in it, so a row that would change it stops the capture, by name.
  const def = sections.states[req.state];
  if ((reduce.length || rowsOut.length || drawn.length) && def?.inFlight)
    throw new Error(
      `${req.state} is held in flight: nothing can be unwrapped or left out` +
        ` (${[...rowsOut, ...drawn]
          .map((h) => h.id)
          .concat(reduce.length ? [`${reduce.length} unwrapped or omitted`] : [])
          .join(", ")})`
    );

  if (hides.length) {
    await fid(page).hide(hides);
    await frames(page);
  }
  let motion = loadMotion;
  if (req.state !== "default") {
    await fid(page).motionStart();
    // An in-flight state's transition is held the moment it is ready, so it
    // cannot finish before hold() below, however slow the host.
    if (def?.inFlight) await fid(page).holdArm(IN_FLIGHT_AT);
    const steps = def?.toggleTheme
      ? sections.theme[req.theme]
      : stepsFor(def, side);
    // An in-flight state holds the transition its steps start: they run as
    // they always have.
    await (def?.inFlight ? runSteps : runStepsAtRest)(page, steps);
    motion = await takeMotion(page, rows, sections);
    everything.push(...motion);
  }
  const viewport = def?.inFlight ? await fid(page).hold(IN_FLIGHT_AT) : null;
  if (!def?.inFlight) {
    await fid(page).settle();
    await page.waitForTimeout(40);
    await fid(page).settle();
  }
  // Rows first (PRV-43): each is bound to the board's data whole, before
  // anything within it changes.
  const omitted = rowsOut.length
    ? await page.evaluate(
        (spec) => (window as unknown as Fid).__fidelity.omitRows(spec),
        { entries: rowsOut }
      )
    : [];
  if (rowsOut.length) await fid(page).settle();
  if (reduce.length) {
    await page.evaluate(
      (spec) => (window as unknown as Fid).__fidelity.reduce(spec),
      { entries: reduce, keys: sections.keys }
    );
    await fid(page).settle();
  }
  // Signed copy rows (PRV-46) last: a count line the board computes is drawn
  // with the built text once everything else has been left out.
  if (drawn.length) {
    await page.evaluate(
      (spec) => (window as unknown as Fid).__fidelity.render(spec),
      { entries: drawn }
    );
    await fid(page).settle();
  }
  const tokens =
    side === "board"
      ? { scope: sections.tokens.board, names: sections.tokens.names }
      : { scope: sections.tokens.site, read: opts.tokenNames ?? [] };
  const asked = opts.listFrames ?? [];
  const measured = (await page.evaluate(
    (spec) => (window as unknown as Fid).__fidelity.measure(spec),
    {
      rows: asked.length
        ? rows.map((r) => ({
            ...r,
            frames: [
              ...(r.frames ?? []),
              ...asked
                .filter((a) => a.section === r.id)
                .map((a) => ({
                  id: a.id,
                  selector: a.selector,
                  list: true,
                  loop: a.loop,
                })),
            ],
          }))
        : rows,
      keys: sections.keys,
      tokens,
    }
  )) as Capture;
  // The key each signed copy row drew (PRV-46), by section and row.
  const drawnKeys: Record<string, string | null> = {};
  for (const [id, row] of Object.entries(measured.rows))
    for (const [d, key] of Object.entries(row?.drawn ?? {}))
      drawnKeys[`${id}|${d}`] = key;
  const framed: FramedRecord[] = [];
  for (const a of asked) {
    const row = measured.rows[a.section];
    const found = row?.frames?.[a.id];
    if (!row || !found?.list) continue;
    framed.push({
      id: a.id,
      section: a.section,
      selector: a.board,
      frames: found.list.map((f) =>
        f.hidden || !f.box
          ? { hidden: true, box: [0, 0, 0, 0], key: null, inner: [], outer: [] }
          : {
              box: f.box,
              key: f.key ?? null,
              inner: f.inner ?? [],
              outer: f.outer ?? [],
            }
      ),
      copy: row.frameCopy ?? row.copy,
    });
  }
  // A list's frames are apart (PRV-46): one whose element holds another's,
  // in this row or another, would have its height difference taken out
  // twice, and the boxes alone cannot show it.
  const listedEls = framedEls(asked, measured);
  for (let i = 0; i < listedEls.length; i++)
    for (let j = i + 1; j < listedEls.length; j++) {
      const a = listedEls[i];
      const b = listedEls[j];
      if (a.el === b.el || a.path.includes(b.el) || b.path.includes(a.el))
        throw new Error(
          `${a.name} (${a.section}) and ${b.name} (${b.section}): one frame's element holds the other's; a list's frames must be apart`
        );
    }
  if (asked.length)
    for (const row of Object.values(measured.rows)) {
      if (!row) continue;
      delete row.frames;
      delete row.frameCopy;
      delete row.keyEls;
    }
  for (const row of Object.values(measured.rows)) if (row) delete row.drawn;
  if (opts.allMotion)
    everything.push(...(await takeMotion(page, rows, sections)));
  // The first full-page shot of a settled page fixes how every later shot
  // draws an element whose finished animation still fills (the opener's
  // word on the "Sites" tab). Straight after a read of the viewport it is
  // drawn one way, the way reduced motion draws it, and once the page has
  // drawn on after that read it is drawn the other way. Which one a shot
  // got used to depend on how soon it landed, so the capture takes that
  // first full-page shot itself, once the page has drawn on.
  if (!def?.inFlight) await fixRendering(page, side);
  const capture: Capture = {
    tokens: measured.tokens,
    rows: measured.rows,
    motion: opts.allMotion ? sortMotion(everything) : motion,
    ...(omitted.length ? { omitted } : {}),
    ...(framed.length ? { framed } : {}),
    ...(drawn.length
      ? {
          rendered: drawn.map((h) => ({
            id: h.id ?? "",
            section: h.section ?? "",
            text: h.text ?? "",
            to: h.to ?? "",
            key: drawnKeys[`${h.section}|${h.id}`] ?? null,
          })),
        }
      : {}),
  };
  if (viewport) {
    // A view transition draws the viewport only: a row outside it is not in
    // the held frame, so it has no in-flight measurement or shot.
    capture.frame = { at: IN_FLIGHT_AT, viewport };
    for (const [id, row] of Object.entries(capture.rows))
      if (row && !inFrame(row.box, viewport)) capture.rows[id] = null;
  }
  return capture;
}

/**
 * Where an in-flight state is held: this fraction of every running
 * animation's active duration (a theme reveal half grown). Recorded on the
 * capture with the frame it held.
 */
export const IN_FLIGHT_AT = 0.5;

type Rect = [number, number, number, number];

/** The part of a box inside a frame, or null when none of it is. */
export function clipToFrame(box: Rect, frame: Rect): Rect | null {
  const x0 = Math.max(box[0], frame[0]);
  const y0 = Math.max(box[1], frame[1]);
  const x1 = Math.min(box[0] + box[2], frame[0] + frame[2]);
  const y1 = Math.min(box[1] + box[3], frame[1] + frame[3]);
  return x1 - x0 >= 1 && y1 - y0 >= 1 ? [x0, y0, x1 - x0, y1 - y0] : null;
}
const inFrame = (box: Rect, frame: Rect) => clipToFrame(box, frame) !== null;

const sortMotion = (m: Motion[]) =>
  [...m].sort((a, b) =>
    `${a.row}|${a.name}|${a.key}|${a.direction}|${a.duration}`.localeCompare(
      `${b.row}|${b.name}|${b.key}|${b.direction}|${b.duration}`
    )
  );

/**
 * Chromium flags for board renders: rasterise on one thread, in software,
 * whole tiles at a time. Without them a region's captures can wobble between
 * several renderings a level or two apart (a scroller or a plate's rounded
 * edge), so the same board would give different reference bytes run to run.
 */
export const RASTER_ARGS = [
  "--disable-gpu-rasterization",
  "--num-raster-threads=1",
  "--disable-partial-raster",
];

/**
 * Picks a shot from repeated captures of one region, the same way whatever
 * order they come in. The first captures of a region can differ from the
 * rest (the compositor re-rasterises after the first full-page capture), so
 * those are dropped: the region is steady once `settle` captures in a row
 * agree, and `window` more are taken after that. Some boards' captures flip
 * between two rasterisations of the same frame (a dither behind a control).
 * The rendering seen most often among the steady captures (or, when they
 * never settle, the last `2 * settle`) is kept, so a rendering that turns up
 * once beside an established one never replaces it; only an even split falls
 * to the lowest sha256, which no starting phase changes. Three renderings
 * fail.
 */
export async function pickShot(
  take: () => Promise<Buffer>,
  settle = 3,
  window = 3,
  limit = 16
): Promise<Buffer> {
  const shots: Buffer[] = [];
  let steady = false;
  while (shots.length < limit && !steady) {
    shots.push(await take());
    const run = shots.slice(-settle);
    steady = run.length === settle && run.every((b) => b.equals(run[0]));
  }
  const kept = steady ? shots.slice(-settle) : shots.slice(-2 * settle);
  if (steady) for (let i = 0; i < window; i++) kept.push(await take());
  const seen = new Map<string, { shot: Buffer; count: number }>();
  for (const shot of kept) {
    const sha = sha256(shot);
    const entry = seen.get(sha) ?? { shot, count: 0 };
    entry.count++;
    seen.set(sha, entry);
  }
  if (seen.size > 2)
    throw new Error(`${seen.size} different renderings of one frame`);
  const [best] = [...seen.entries()].sort(
    ([a, x], [b, y]) => y.count - x.count || (a < b ? -1 : 1)
  );
  return best[1].shot;
}

/**
 * A shot of a page region, as PNG bytes. A held in-flight frame is shot
 * from the viewport as it stands: a full-page shot resizes the viewport,
 * which ends a running view transition, and draws nothing of it outside the
 * viewport. Its region is the part of the box inside the frame.
 */
export async function shoot(
  page: Page,
  box: Rect,
  frame?: Capture["frame"]
): Promise<Buffer> {
  const region = frame ? clipToFrame(box, frame.viewport) : box;
  if (!region)
    throw new Error(`the region at ${box.join(", ")} is out of frame`);
  const [x, y, w, h] = region;
  // Page coordinates, or the viewport's for a held frame.
  const [ox, oy] = frame ? frame.viewport : [0, 0];
  const fx = Math.max(0, Math.floor(x - ox));
  const fy = Math.max(0, Math.floor(y - oy));
  const take = () =>
    page.screenshot({
      fullPage: !frame,
      animations: "allow",
      caret: "hide",
      clip: {
        x: fx,
        y: fy,
        width: Math.max(1, Math.ceil(x - ox + w) - fx),
        height: Math.max(1, Math.ceil(y - oy + h) - fy),
      },
    });
  try {
    return await pickShot(take);
  } catch (e) {
    throw new Error(
      `the region at ${box.join(", ")}: ${e instanceof Error ? e.message : e}`
    );
  }
}

/** Reference shots are lossy: the verifier compares them by eye. */
export const WEBP_QUALITY = 0.85;

/**
 * PNG to an opaque lossy WebP made only of its VP8 chunk: Chromium's encoder
 * wraps the image in VP8X and ICCP chunks, and PRV-1's image guard allows no
 * ICC profile.
 */
export async function toWebp(page: Page, png: Buffer): Promise<Buffer> {
  const b64 = (await page.evaluate(
    async ([data, quality]) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const bitmap = await createImageBitmap(
        new Blob([bytes], { type: "image/png" })
      );
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = canvas.getContext("2d", { alpha: false })!;
      ctx.drawImage(bitmap, 0, 0);
      const blob = await canvas.convertToBlob({ type: "image/webp", quality });
      const buf = new Uint8Array(await blob.arrayBuffer());
      let s = "";
      for (let i = 0; i < buf.length; i += 0x8000)
        s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      return btoa(s);
    },
    [png.toString("base64"), WEBP_QUALITY] as const
  )) as string;
  return bareWebp(Buffer.from(b64, "base64"));
}

/** The WebP rewritten as RIFF/WEBP and its one image chunk. */
export function bareWebp(webp: Buffer): Buffer {
  if (
    webp.toString("ascii", 0, 4) !== "RIFF" ||
    webp.toString("ascii", 8, 12) !== "WEBP"
  )
    throw new Error("encoder did not return a WebP");
  let at = 12;
  while (at + 8 <= webp.length) {
    const tag = webp.toString("ascii", at, at + 4);
    const size = webp.readUInt32LE(at + 4);
    if (tag === "ALPH")
      throw new Error("encoder returned a WebP with an alpha channel");
    if (tag === "VP8 " || tag === "VP8L") {
      const chunk = webp.subarray(at, at + 8 + size + (size & 1));
      const head = Buffer.alloc(12);
      head.write("RIFF", 0, "ascii");
      head.writeUInt32LE(4 + chunk.length, 4);
      head.write("WEBP", 8, "ascii");
      return Buffer.concat([head, chunk]);
    }
    at += 8 + size + (size & 1);
  }
  throw new Error("encoder returned a WebP with no image chunk");
}

/** A white PNG of the given size: the site side of a pair whose row is missing. */
export async function blankPng(
  page: Page,
  width: number,
  height: number
): Promise<Buffer> {
  const b64 = (await page.evaluate(
    async ([w, h]) => {
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w, h);
      const buf = new Uint8Array(
        await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer()
      );
      let s = "";
      for (let i = 0; i < buf.length; i += 0x8000)
        s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      return btoa(s);
    },
    [width, height] as const
  )) as string;
  return Buffer.from(b64, "base64");
}

/** WebP to PNG, for the verifier's pairs. */
export async function webpToPng(page: Page, webp: Buffer): Promise<Buffer> {
  const b64 = (await page.evaluate(async (data) => {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    const bitmap = await createImageBitmap(
      new Blob([bytes], { type: "image/webp" })
    );
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
    const blob = await canvas.convertToBlob({ type: "image/png" });
    const buf = new Uint8Array(await blob.arrayBuffer());
    let s = "";
    for (let i = 0; i < buf.length; i += 0x8000)
      s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return btoa(s);
  }, webp.toString("base64"))) as string;
  return Buffer.from(b64, "base64");
}

/** Pads two PNGs onto canvases of the same size (white). */
export async function padPair(
  page: Page,
  a: Buffer,
  b: Buffer
): Promise<[Buffer, Buffer]> {
  const out = (await page.evaluate(
    async ([x, y]) => {
      const dec = async (data: string) =>
        createImageBitmap(
          new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], {
            type: "image/png",
          })
        );
      const [p, q] = [await dec(x), await dec(y)];
      const w = Math.max(p.width, q.width);
      const h = Math.max(p.height, q.height);
      const enc = async (bm: ImageBitmap) => {
        const canvas = new OffscreenCanvas(w, h);
        const ctx = canvas.getContext("2d")!;
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(bm, 0, 0);
        const buf = new Uint8Array(
          await (
            await canvas.convertToBlob({ type: "image/png" })
          ).arrayBuffer()
        );
        let s = "";
        for (let i = 0; i < buf.length; i += 0x8000)
          s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
        return btoa(s);
      };
      return [await enc(p), await enc(q)];
    },
    [a.toString("base64"), b.toString("base64")]
  )) as [string, string];
  return [Buffer.from(out[0], "base64"), Buffer.from(out[1], "base64")];
}

export { captureKey };
