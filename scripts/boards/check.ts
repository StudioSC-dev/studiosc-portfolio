/**
 * The fidelity check of the site against the committed references. It needs
 * no runtime and no network: it reads docs/boards/ (spec.json, ref/,
 * sections.json, deviations.md, merged.json) and renders only the site.
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import type { Browser, BrowserContext, Page, Request } from "@playwright/test";
import {
  BOARD_ORIGIN,
  blankPng,
  boardContext,
  captureState,
  fontsReport,
  load,
  padPair,
  rowQueries,
  runSteps,
  shoot,
  siteContext,
  stepsFor,
  webpToPng,
  type FontFaceReport,
  type RowQuery,
} from "./capture";
import {
  applyToReference,
  boardTitles,
  boundMotion,
  compareControl,
  compareFrames,
  compareLayout,
  compareMotion,
  compareReducedMotion,
  compareRow,
  controlRefusal,
  drawnKeys,
  foldCapture,
  listRefusals,
  frameOverlaps,
  themeDiffers,
  type Refusal,
  frameRowsFor,
  listFrameProblem,
  listFrameRows,
  listedStill,
  framedMotion,
  framedRows,
  keyRowsFor,
  listRowsFor,
  outsideFrames,
  resolveFrames,
  resolveRows,
  rowMotion,
  suppress,
  type Failure,
  type Frame,
  type Listed,
  type Where,
} from "./compare";
import {
  THEMES,
  WIDTHS,
  activeDeviations,
  loadBoards,
  stateName,
  type BoardRef,
  type BoardsDir,
  type Capture,
  type Deviation,
  type Row,
  type RowMeasure,
  type FramedRecord,
  type RenderedRecord,
  type RowsOmittedRecord,
  type Sections,
  type Theme,
  type Width,
} from "./model";
import {
  ROWS_OMITTED_FORM,
  boardMarks,
  boardThemes,
  hiddenFor,
  loopSelectorProblem,
  pendingFor,
  plannedCaptures,
  rowStates,
  rowsOmittedIn,
  rowsOmittedPlan,
  renderedPlan,
  rowsOmittedProblem,
} from "./plan";

type RowsOmittedUse = Omit<RowsOmittedRecord, "rows" | "lists">;

/**
 * A list of rows-omitted rows as one comparable value: each row's id, its
 * section and that section's board element, its selector and marker, and
 * the hash of its signed register line.
 */
export const usesKey = (uses: RowsOmittedUse[]) =>
  JSON.stringify(
    uses
      .map(({ id, section, root, selector, marker, register }) => [
        id,
        section,
        root,
        selector,
        marker,
        register,
      ])
      .sort()
  );

/** A list of rows-omitted rows as a failure reads it. */
export const usesSay = (uses: RowsOmittedUse[]) =>
  uses.length
    ? uses
        .map(
          (u) =>
            `${u.id} in ${u.section} at ${u.root}, register line ${u.register}`
        )
        .join("; ")
    : "no rows-omitted row";

/**
 * The rows-omitted rows (PRV-43) regen renders each capture of a board in
 * one theme with under today's register, by capture key; or why regen
 * cannot plan them. Null when neither the register nor the board's
 * references hold a rows-omitted row, so nothing needs planning.
 */
function rowsOmittedPlans(
  sections: Sections,
  boards: BoardsDir,
  ref: BoardRef | undefined,
  board: string,
  width: Width,
  theme: Theme
): Map<string, RowsOmittedUse[]> | string | null {
  if (
    !boards.deviations.some((d) => d.property === "rows-omitted") &&
    !Object.values(ref?.captures ?? {}).some((c) => c.omitted?.length)
  )
    return null;
  const bt = boardThemes(sections, board, width).find((b) => b.theme === theme);
  if (!bt) return new Map();
  try {
    return new Map(
      plannedCaptures(sections, bt, boards).map((p) => [
        p.key,
        rowsOmittedPlan(p.hide),
      ])
    );
  } catch (e) {
    return (e as Error).message;
  }
}

/** A list of copy rows a reference was drawn with, as one comparable value. */
export const renderedKey = (r: RenderedRecord[]) =>
  JSON.stringify(r.map((x) => [x.id, x.section, x.text, x.to]).sort());

/** A list of copy rows as a failure reads it. */
export const renderedSay = (r: RenderedRecord[]) =>
  r.length
    ? r.map((x) => `${x.id} in ${x.section} (${x.text} as ${x.to})`).join("; ")
    : "no copy row";

/**
 * The copy rows (PRV-46) regen draws each capture of a board in one theme
 * with under today's register, by capture key; or why regen cannot plan
 * them. Null when neither a section's `render` entries nor the board's
 * references hold one, so nothing needs planning.
 */
function renderedPlans(
  sections: Sections,
  boards: BoardsDir,
  ref: BoardRef | undefined,
  board: string,
  width: Width,
  theme: Theme
): Map<string, RenderedRecord[]> | string | null {
  if (
    !sections.rows.some((r) => r.render?.length) &&
    !Object.values(ref?.captures ?? {}).some((c) => c.rendered?.length)
  )
    return null;
  const bt = boardThemes(sections, board, width).find((b) => b.theme === theme);
  if (!bt) return new Map();
  try {
    return new Map(
      plannedCaptures(sections, bt, boards).map((p) => [
        p.key,
        renderedPlan(p.hide),
      ])
    );
  } catch (e) {
    return (e as Error).message;
  }
}

export interface Only {
  rows?: string[];
  widths?: Width[];
  themes?: Theme[];
  states?: string[];
  /** false: motion on only; true: reduced motion only. */
  rm?: boolean;
}

export interface CheckOptions {
  dir: string;
  baseURL: string;
  browser: Browser;
  /** UI_VERIFY: write each board/site pair here. */
  pairsDir?: string;
  only?: Only;
  /** Overrides for the harness: the register and merged list to apply. */
  boards?: Partial<Pick<BoardsDir, "deviations" | "merged" | "sections">>;
  /** The font pin's trace, and a wrapper for its DevTools commands (tests). */
  fontPin?: FontPin;
}

export interface CheckResult {
  failures: Failure[];
  /** `<row> <state> <width> <theme>` for every comparison made. */
  checked: string[];
  /** Built rows at a width no board draws: skipped, listed for QA. */
  undrawn: string[];
  pairs: string[];
}

export const pairName = (
  row: string,
  state: string,
  width: string,
  theme: string
) => `${row.replace(/\//g, ".")}-${state}-${width}-${theme}`;

/** A row and the rows it is in, by `parent`, nearest first. */
export function holdersOf(rows: Row[], id: string): string[] {
  const out: string[] = [];
  let at: string | undefined = id;
  while (at && !out.includes(at)) {
    out.push(at);
    at = rows.find((r) => r.id === at)?.parent;
  }
  return out;
}

interface Group {
  width: Width;
  theme: Theme;
  board: string;
  route: string;
  rows: Row[];
}

function groups(
  boards: BoardsDir,
  built: Row[],
  only: Only,
  undrawn: string[]
): Group[] {
  const out = new Map<string, Group>();
  for (const width of WIDTHS) {
    if (only.widths && !only.widths.includes(width)) continue;
    for (const row of built) {
      const src = row.sources[width];
      if (!src) {
        if (!undrawn.includes(`${row.id} at ${width}`))
          undrawn.push(`${row.id} at ${width}`);
        continue;
      }
      for (const theme of THEMES) {
        if (only.themes && !only.themes.includes(theme)) continue;
        const board = src[theme].board;
        const key = `${width}|${theme}|${board}|${row.route}`;
        const g = out.get(key) ?? {
          width,
          theme,
          board,
          route: row.route,
          rows: [],
        };
        g.rows.push(row);
        out.set(key, g);
      }
    }
  }
  return [...out.values()];
}

/** Rows in board order, each list of siblings on its own (top level, then each parent's). */
function siblingLists(ref: Capture, all: Row[]): string[][] {
  const drawn = all.filter((r) => ref.rows[r.id]);
  const parents = [...new Set(drawn.map((r) => r.parent ?? ""))];
  return parents.map((p) =>
    drawn
      .filter((r) => (r.parent ?? "") === p)
      .sort((a, b) => ref.rows[a.id]!.order - ref.rows[b.id]!.order)
      .map((r) => r.id)
  );
}

/** The pinned font files by family: the sha256s a site face may load. */
function pinnedFaces(boards: BoardsDir): Map<string, Set<string>> {
  const css = readFileSync(
    path.join(boards.dir, "fonts", boards.manifest.fontCss),
    "utf8"
  );
  const out = new Map<string, Set<string>>();
  for (const block of css.match(/@font-face\s*{[^}]*}/g) ?? []) {
    const fam = /font-family:\s*['"]?([^;'"]+)['"]?\s*;/.exec(block)?.[1];
    const url = /url\(([^)]+)\)/.exec(block)?.[1];
    const pin = url && boards.manifest.fonts[path.basename(url)];
    if (!fam || !pin) continue;
    const key = fam.trim().toLowerCase();
    out.set(key, (out.get(key) ?? new Set()).add(pin.sha256));
  }
  return out;
}

/** A site face's family as the boards name it, and whether it is next/font's fallback. */
function faceFamily(raw: string) {
  const m = /^__(.+?)(_Fallback)?_[0-9a-f]{6,}$/.exec(raw);
  return {
    family: (m ? m[1].replace(/_/g, " ") : raw).toLowerCase(),
    fallback: !!m?.[2],
  };
}

/**
 * A `font` deviation: the family the site's face renders under (`built`, as
 * the harness reads a family) stands for the board's family, and its faces
 * may load the one file whose sha256 the row names. The built cell reads
 * `<family> sha256:<hex>`.
 */
export interface FontAlias {
  board: string;
  built: string;
  sha256: string;
}

export function fontAlias(d: Deviation): FontAlias | null {
  if (d.property !== "font") return null;
  const m = /^(\S.*?) sha256:([0-9a-f]{64})$/.exec(d.built.trim());
  const board = d.board.trim().toLowerCase();
  if (!m || !board) return null;
  return { board, built: faceFamily(m[1]).family, sha256: m[2] };
}

/**
 * The font deviations in force for a row here: each names the row, state,
 * width and theme exactly, and the selected reference draws the row's text
 * in the deviation's board family. A row whose built family is one the
 * boards pin (`pinned`) is never in force: that family keeps its own pins.
 */
function rowAliases(
  active: Deviation[],
  section: string,
  where: Where,
  ref: RowMeasure | null | undefined,
  pinned: Map<string, Set<string>>
): FontAlias[] {
  if (!ref) return [];
  const drawn = new Set(ref.keys.map((k) => k.type?.family));
  return active.flatMap((d) => {
    const a =
      d.section.includes(section) &&
      d.state.includes(where.state) &&
      d.width.includes(where.width) &&
      d.theme.includes(where.theme)
        ? fontAlias(d)
        : null;
    return a && drawn.has(a.board) && !pinned.has(a.built) ? [a] : [];
  });
}

/**
 * The site's row with the built family read as the board family, on each key
 * whose board counterpart is set in that family: only that comparison of
 * `font-family` changes.
 */
function asBoardFamily(
  ref: RowMeasure | null,
  site: RowMeasure | null,
  aliases: FontAlias[]
): RowMeasure | null {
  if (!ref || !site || !aliases.length) return site;
  const board = new Map(ref.keys.map((k) => [k.key, k.type?.family]));
  return {
    ...site,
    keys: site.keys.map((k) => {
      const a =
        k.type &&
        aliases.find(
          (x) => x.built === k.type!.family && x.board === board.get(k.key)
        );
      return a ? { ...k, type: { ...k.type!, family: a.board } } : k;
    }),
  };
}

const covers = (range: string, weight: number) => {
  const named: Record<string, number> = { normal: 400, bold: 700 };
  const [a, b] = range
    .split(/\s+/)
    .map((w) => named[w] ?? Number(w))
    .concat([]);
  return weight >= a && weight <= (b ?? a);
};

/**
 * The site's fonts are the pinned ones: every face of a pinned family loads
 * a pinned file and nothing else (no local() font, no inline or unseen
 * bytes), none fails to load, and every family and weight the rows' text
 * uses has a face loaded from a pinned file, so a fallback or a system font
 * under the family's name fails.
 */
function fontFailures(
  report: { faces: FontFaceReport[]; used: string[] },
  pinned: Map<string, Set<string>>,
  served: Map<string, string>,
  section: string,
  where: Where
): Failure[] {
  const out: Failure[] = [];
  const push = (property: string, expected: string, actual: string) =>
    out.push({ section, ...where, property, expected, actual });
  const faces = report.faces
    .map((f) => ({ ...f, ...faceFamily(f.family) }))
    .filter((f) => pinned.has(f.family) && !f.fallback);
  const fromPin = (f: (typeof faces)[number]) =>
    !f.local && f.urls.some((u) => pinned.get(f.family)!.has(served.get(u)!));
  for (const f of faces) {
    const property = `font ${f.family} ${f.weight}`;
    if (f.local)
      push(
        property,
        "loaded from a pinned file",
        "a local() source: whatever font the machine has"
      );
    else if (f.status === "loaded" && !f.urls.some((u) => served.has(u)))
      push(
        property,
        "loaded from a pinned file",
        "loaded from no file the site served"
      );
    if (f.status === "error")
      push(
        property,
        "loaded from a pinned file",
        `failed to load ${f.urls.map((u) => path.basename(new URL(u).pathname)).join(", ")}`
      );
    for (const url of f.urls) {
      const sha = served.get(url);
      if (sha && !pinned.get(f.family)!.has(sha))
        push(
          property,
          `a pinned ${f.family} file`,
          `${path.basename(new URL(url).pathname)} with sha256 ${sha}`
        );
    }
  }
  for (const used of report.used) {
    const [raw, weight, style] = used.split("|");
    const { family, fallback } = faceFamily(raw);
    if (!pinned.has(family) || fallback) continue;
    const ok = faces.some(
      (f) =>
        f.family === family &&
        f.status === "loaded" &&
        fromPin(f) &&
        f.style === style &&
        covers(f.weight, Number(weight))
    );
    if (!ok)
      push(
        `font ${family} ${weight}`,
        "loaded from a pinned file",
        "no loaded face: the text falls back"
      );
  }
  return out;
}

/** A text run of a row a font row covers, as inpage.js fontRuns reports it. */
interface FontRun {
  id: string;
  row: string;
  /** The innermost key element that holds the run, as measure names keys. */
  key: string | null;
  /** The computed font-family list, first family first. */
  families: string[];
  weight: string;
  style: string;
  text: string;
}

/** A font Chromium painted a run's glyphs with. */
interface PaintedFont {
  familyName: string;
  isCustomFont: boolean;
}

/** A DOM node as Chromium's DevTools protocol reports it. */
interface CdpNode {
  nodeId: number;
  nodeType: number;
  attributes?: string[];
  children?: CdpNode[];
  shadowRoots?: CdpNode[];
  shadowRootType?: string;
}

/** A row a font row covers here, with the deviations in force and its reference. */
interface CoveredRow {
  id: string;
  aliases: FontAlias[];
  ref: RowMeasure;
}

const RUN_ATTR = "data-fidelity-run";

/**
 * How long the font pin waits for each thing it needs before it samples
 * (STU-873): a face the page is still loading when the pin starts, and the
 * signed file's probe line painted in that file. At the deadline it reports
 * what is missing.
 */
export const FONT_WAIT_MS = 15_000;
export const PROBE_WAIT_MS = 15_000;
/** How long a capture that gave up on a font waits for its other requests. */
const CLOSE_WAIT_MS = 5_000;

/** A DevTools command as the font pin sends it. */
export type FontPinSend = (
  method: string,
  params: Record<string, unknown>
) => Promise<unknown>;

/** What the font pin saw, in order: its waits, its samples and its outcomes. */
export type FontPinEvent =
  | { kind: "font-wait"; route: string; deadline: number }
  | { kind: "font-ready"; route: string; ms: number }
  | { kind: "font-deadline"; route: string; ms: number; problem: string }
  | { kind: "probe-ready"; sha256: string; family: string; ms: number }
  | { kind: "probe-deadline"; sha256: string; ms: number; problem: string }
  | { kind: "query"; run: string; nodeId: number }
  | {
      kind: "sample";
      runs: { id: string; row: string; text: string; sample: RunSample }[];
    }
  | {
      kind: "outcome";
      where: Where;
      run: string;
      text: string;
      outcome: FontOutcome;
    };

export interface FontPin {
  trace?: (e: FontPinEvent) => void;
  /** Wraps each DevTools command the font pin sends. */
  cdp?: (
    method: string,
    params: Record<string, unknown>,
    send: FontPinSend
  ) => Promise<unknown>;
}

/** Records an event to the caller and to the file FONTPIN_TRACE names. */
function pinTrace(pin: FontPin | undefined, e: FontPinEvent) {
  pin?.trace?.(e);
  const file = process.env.FONTPIN_TRACE;
  if (file)
    appendFileSync(
      file,
      JSON.stringify({ t: Date.now(), pid: process.pid, ...e }) + "\n"
    );
}

/** One CSS.getPlatformFontsForNode answer: the fonts, or what it threw. */
type FontQuery =
  | { nodeId: number; fonts: PaintedFont[] }
  | { nodeId: number; error: string };

/** A run's text nodes and each one's answer, as Chromium gave it. */
export interface RunSample {
  nodes: number[];
  queries: FontQuery[];
}

/** Why a run's painted fonts are not the signed file's, one per run. */
export type FontOutcome =
  | "probe-failed"
  | "node-missing"
  | "query-threw"
  | "empty-sample"
  | "fallback";

/** What `within` gives for work that was not done by its deadline. */
const LATE = Symbol("late");

/**
 * `work`'s result, or LATE once `performance.now()` reaches `deadline`: a
 * result that comes later is dropped, so nothing the font pin waits for can
 * hold it longer (STU-873).
 */
async function within<T>(
  work: Promise<T>,
  deadline: number
): Promise<T | typeof LATE> {
  let timer: NodeJS.Timeout | undefined;
  // Node fires a timer up to 2 ms early by this clock, so one is added.
  const left = Math.ceil(Math.max(0, deadline - performance.now())) + 1;
  const late = new Promise<typeof LATE>((r) => {
    timer = setTimeout(r, left, LATE);
  });
  // Left behind at the deadline, it may still fail once the page closes.
  work.catch(() => {});
  try {
    const got = await Promise.race([work, late]);
    return performance.now() < deadline ? got : LATE;
  } finally {
    clearTimeout(timer);
  }
}

const msSince = (start: number) => Math.ceil(performance.now() - start);

/** Resolves once the page has drawn two frames. */
const twoFrames = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((r) =>
        requestAnimationFrame(() => requestAnimationFrame(() => r()))
      )
  );

/** The signed file's probe: the family it paints, or why it named none. */
type ProbeResult = { family: string } | { problem: string };

/**
 * The fonts of `nodes` as Chromium reports them, each query kept apart.
 * `sending` hears of each query just before it is sent.
 */
async function queryFonts(
  send: FontPinSend,
  nodes: number[],
  sending?: (nodeId: number) => void
): Promise<FontQuery[]> {
  const out: FontQuery[] = [];
  for (const nodeId of nodes) {
    sending?.(nodeId);
    out.push(
      await send("CSS.getPlatformFontsForNode", { nodeId }).then(
        (got) => ({
          nodeId,
          fonts: (got as { fonts: PaintedFont[] }).fonts.map((f) => ({
            familyName: f.familyName,
            isCustomFont: f.isCustomFont,
          })),
        }),
        (e: unknown) => ({
          nodeId,
          error: e instanceof Error ? e.message : String(e),
        })
      )
    );
  }
  return out;
}

/**
 * The text runs of `rows` and the fonts Chromium painted each with: those
 * of the run's own text nodes, or of the text in a control's user-agent
 * shadow tree (its value or placeholder), never a child element's. Each of
 * `probes` (id to URL) is painted in a face loaded from that URL alone,
 * under `probe:<id>`, and names the family it paints (`probed`) before any
 * run is sampled: a line Chromium has not laid out yet reports no font.
 * Each run keeps its text nodes and every answer, a query that threw apart
 * from one that found no font.
 */
async function paintedRuns(
  page: Page,
  rows: RowQuery[],
  sections: BoardsDir["sections"],
  probes: Record<string, string>,
  pin?: FontPin
): Promise<{
  runs: FontRun[];
  samples: Map<string, RunSample>;
  probed: Map<string, ProbeResult>;
}> {
  const { runs, probes: loads } = (await page.evaluate(
    (spec) =>
      (
        window as unknown as {
          __fidelity: { fontRuns(s: unknown): Promise<unknown> };
        }
      ).__fidelity.fontRuns(spec),
    {
      rows,
      keys: sections.keys,
      probes,
      attr: RUN_ATTR,
      deadline: PROBE_WAIT_MS,
    }
  )) as { runs: FontRun[]; probes: Record<string, string> };
  const samples = new Map<string, RunSample>();
  const probed = new Map<string, ProbeResult>();
  const cdp = await page.context().newCDPSession(page);
  const raw: FontPinSend = (method, params) =>
    cdp.send(method as "DOM.enable", params as never);
  const send: FontPinSend = (method, params) =>
    pin?.cdp ? pin.cdp(method, params, raw) : raw(method, params);
  try {
    await send("DOM.enable", {});
    await send("CSS.enable", {});
    const { root } = (await send("DOM.getDocument", {
      depth: -1,
      pierce: true,
    })) as { root: CdpNode };
    // A run's fonts are those of its own text nodes (a control's, in its
    // user-agent shadow tree): a child element's text is its own run.
    const TEXT = 3;
    const texts = (n: CdpNode): number[] =>
      n.nodeType === TEXT
        ? [n.nodeId]
        : [...(n.children ?? []), ...(n.shadowRoots ?? [])].flatMap(texts);
    const tagged: [string, number[]][] = [];
    const visit = (n: CdpNode) => {
      const attrs = n.attributes ?? [];
      const shadow = (n.shadowRoots ?? []).filter(
        (r) => r.shadowRootType === "user-agent"
      );
      for (let i = 0; i < attrs.length; i += 2)
        if (attrs[i] === RUN_ATTR)
          tagged.push([
            attrs[i + 1],
            shadow.length
              ? shadow.flatMap(texts)
              : (n.children ?? [])
                  .filter((c) => c.nodeType === TEXT)
                  .map((c) => c.nodeId),
          ]);
      for (const c of [...(n.children ?? []), ...(n.shadowRoots ?? [])])
        visit(c);
    };
    visit(root);
    const nodesOf = new Map(tagged);
    // Each probe line paints in its face before any run is sampled, frame by
    // frame until PROBE_WAIT_MS.
    for (const sha of Object.keys(probes)) {
      const start = performance.now();
      const deadline = start + PROBE_WAIT_MS;
      const nodes = nodesOf.get(`probe:${sha}`) ?? [];
      let result: ProbeResult | null =
        loads[sha] !== "loaded"
          ? { problem: `its face did not load (${loads[sha] ?? "no probe"})` }
          : nodes.length
            ? null
            : { problem: "no probe text node to query" };
      let last: FontQuery[] | null = null;
      let drawn = false;
      while (!result) {
        const got = await within(queryFonts(send, nodes), deadline);
        if (got !== LATE) {
          last = got;
          const family = got
            .flatMap((q) => ("fonts" in q ? q.fonts : []))
            .find((f) => f.isCustomFont)?.familyName;
          if (family) {
            result = { family };
            break;
          }
          if ((await within(twoFrames(page), deadline)) !== LATE) {
            drawn = true;
            continue;
          }
        }
        // The deadline: the probe's last answer, or what never came.
        const threw = last?.find((q) => "error" in q);
        result = {
          problem: !last
            ? `its query got no answer within ${PROBE_WAIT_MS} ms`
            : threw && "error" in threw
              ? `its query threw: ${threw.error}`
              : !drawn
                ? `the page drew no frame within ${PROBE_WAIT_MS} ms`
                : `no custom font painted it within ${PROBE_WAIT_MS} ms`,
        };
      }
      probed.set(sha, result);
      pinTrace(
        pin,
        "family" in result
          ? {
              kind: "probe-ready",
              sha256: sha,
              family: result.family,
              ms: msSince(start),
            }
          : {
              kind: "probe-deadline",
              sha256: sha,
              ms: msSince(start),
              problem: result.problem,
            }
      );
    }
    for (const run of runs) {
      const nodes = nodesOf.get(run.id) ?? [];
      const queries = await queryFonts(send, nodes, (nodeId) =>
        pinTrace(pin, { kind: "query", run: run.id, nodeId })
      );
      samples.set(run.id, { nodes, queries });
    }
    pinTrace(pin, {
      kind: "sample",
      runs: runs.map((r) => ({
        id: r.id,
        row: r.row,
        text: r.text,
        sample: samples.get(r.id)!,
      })),
    });
  } finally {
    await cdp.detach();
    await page.evaluate(
      (attr) =>
        (
          window as unknown as {
            __fidelity: { clearFontRuns(a: string): void };
          }
        ).__fidelity.clearFontRuns(attr),
      RUN_ATTR
    );
  }
  return { runs, samples, probed };
}

/** A font URL as a failure names it. */
const fontFile = (url: string) =>
  url.startsWith("data:")
    ? "an inline font"
    : path.basename(new URL(url).pathname);

/** The built family's own faces (not next/font's fallback for it). */
const builtFaces = (faces: FontFaceReport[], a: FontAlias) =>
  faces.filter((f) => {
    const { family, fallback } = faceFamily(f.family);
    return family === a.built && !fallback;
  });

/** Why a face of the built family is not the signed file alone, or null. */
function signedProblem(
  f: FontFaceReport,
  a: FontAlias,
  served: Map<string, string>
): string | null {
  if (f.status === "error")
    return `failed to load ${f.urls.map(fontFile).join(", ")}`;
  if (f.local) return "a local() source: whatever font the machine has";
  if (f.urls.length !== 1)
    return `${f.urls.length} sources: ${f.urls.map(fontFile).join(", ")}`;
  const sha = served.get(f.urls[0]);
  if (!sha) return `${fontFile(f.urls[0])}, which the site did not serve`;
  if (sha !== a.sha256) return `${fontFile(f.urls[0])} with sha256 ${sha}`;
  return null;
}

/**
 * The text a font row covers is painted by its one signed file. Every face
 * of the built family loads that file alone, from one URL the site served
 * whose bytes match the sha256. Every run of a covered row set in the built
 * family, unless the board sets the run's key in another family, has the
 * built family first (not next/font's fallback), a loaded signed face for
 * its weight and style, and every glyph painted by the signed file, as the
 * probe of that file names it: a glyph or weight the file lacks falls back,
 * and fails. The rows' other text keeps the regular pins (fontFailures).
 */
function aliasFailures(
  faces: FontFaceReport[],
  served: Map<string, string>,
  covered: CoveredRow[],
  runs: FontRun[],
  samples: Map<string, RunSample>,
  probed: Map<string, ProbeResult>,
  where: Where,
  pin?: FontPin
): Failure[] {
  const out: Failure[] = [];
  const seen = new Set<string>();
  for (const c of covered)
    for (const a of c.aliases) {
      const id = `${a.built}|${a.sha256}`;
      if (seen.has(id)) continue;
      seen.add(id);
      for (const f of builtFaces(faces, a)) {
        const problem = signedProblem(f, a, served);
        if (problem)
          out.push({
            section: c.id,
            ...where,
            property: `font ${a.board} ${f.weight}`,
            expected: `loaded from the signed file alone, sha256 ${a.sha256}`,
            actual: problem,
          });
      }
    }
  for (const run of runs) {
    const c = covered.find((x) => x.id === run.row);
    const first = run.families[0] ?? "";
    const { family, fallback } = faceFamily(first);
    const a = c?.aliases.find(
      (x) => x.built === family || `${x.built} fallback` === family
    );
    if (!c || !a) continue;
    const board = run.key
      ? c.ref.keys.find((k) => k.key === run.key)?.type?.family
      : undefined;
    if (board !== undefined && board !== a.board) continue;
    const push = (expected: string, actual: string) =>
      out.push({
        section: run.row,
        ...where,
        property: `font ${a.board} ${run.weight}`,
        expected,
        actual: `${actual}: "${run.text}"`,
      });
    if (fallback || family !== a.built)
      push(`the ${a.board} face first`, `the fallback face ${first} first`);
    const signed = builtFaces(faces, a).filter(
      (f) => f.status === "loaded" && !signedProblem(f, a, served)
    );
    if (
      !signed.some(
        (f) => f.style === run.style && covers(f.weight, Number(run.weight))
      )
    )
      push(
        `a loaded face of the signed file at ${run.weight} ${run.style}`,
        "no loaded face: the text falls back"
      );
    const probe = probed.get(a.sha256);
    const want = probe && "family" in probe ? probe.family : undefined;
    const sample = samples.get(run.id) ?? { nodes: [], queries: [] };
    const byName = new Map<string, PaintedFont>();
    for (const q of sample.queries)
      if ("fonts" in q)
        for (const f of q.fonts)
          byName.set(`${f.familyName}|${f.isCustomFont}`, f);
    const fonts = [...byName.values()];
    const threw = sample.queries.find((q) => "error" in q);
    // One outcome per run, the first that applies.
    let outcome: [FontOutcome, string] | null = null;
    if (!want)
      outcome = [
        "probe-failed",
        `the signed file's probe named no face: ${probe && "problem" in probe ? probe.problem : "no loaded face of the signed file to probe"}`,
      ];
    else if (!sample.nodes.length)
      outcome = ["node-missing", "no text node of the run to query"];
    else if (threw && "error" in threw)
      outcome = ["query-threw", `the font query threw: ${threw.error}`];
    else if (!fonts.length)
      outcome = ["empty-sample", "Chromium reported no font"];
    else if (fonts.some((f) => !f.isCustomFont || f.familyName !== want))
      outcome = [
        "fallback",
        `painted by ${fonts.map((f) => f.familyName).join(", ")}`,
      ];
    if (outcome) {
      push(`painted by the signed file${want ? ` (${want})` : ""}`, outcome[1]);
      pinTrace(pin, {
        kind: "outcome",
        where,
        run: run.id,
        text: run.text,
        outcome: outcome[0],
      });
    }
  }
  return out;
}

/**
 * Closes a site context whose font pin may have given up on a font
 * (STU-873). `giveUp` marks the font requests still unanswered at the pin's
 * deadline. The context's routes stay until `close`, where only those
 * requests may be cancelled without failing the run: any other request
 * still in flight then fails it, as it does without the font pin.
 */
function watchFonts(ctx: BrowserContext) {
  const open = new Set<Request>();
  const givenUp = new Set<Request>();
  ctx.on("request", (r) => open.add(r));
  ctx.on("requestfinished", (r) => open.delete(r));
  ctx.on("requestfailed", (r) => open.delete(r));
  const others = () => [...open].some((r) => !givenUp.has(r));
  return {
    giveUp: () => {
      for (const r of open) if (r.resourceType() === "font") givenUp.add(r);
    },
    close: async () => {
      if ([...givenUp].some((r) => open.has(r))) {
        const deadline = performance.now() + CLOSE_WAIT_MS;
        while (others() && performance.now() < deadline)
          await new Promise((r) => setTimeout(r, 50));
        if (!others()) {
          // The pages close first, so nothing is asked for without a route.
          for (const page of ctx.pages()) await page.close();
          await ctx.unrouteAll({ behavior: "ignoreErrors" });
        }
      }
      await ctx.close();
    },
  };
}

/**
 * Waits, at most FONT_WAIT_MS, for the faces the page is still loading when
 * the font pin starts (STU-873) and for a frame laid out in them. At the
 * deadline the pin samples the text as it is painted, and `giveUp` marks the
 * font requests it stopped waiting for.
 */
async function fontPinWait(
  page: Page,
  route: string,
  giveUp: () => void,
  pin?: FontPin
) {
  const start = performance.now();
  const deadline = start + FONT_WAIT_MS;
  const isLoading = () =>
    within(
      page.evaluate(() => document.fonts.status === "loading"),
      deadline
    );
  let loading = await isLoading();
  if (loading === false) return;
  pinTrace(pin, { kind: "font-wait", route, deadline: FONT_WAIT_MS });
  while (loading === true) {
    await new Promise((r) => setTimeout(r, 100));
    loading = await isLoading();
  }
  let problem: string | null = null;
  if (loading === LATE) {
    problem = "the page was still loading a font";
    giveUp();
  } else if ((await within(twoFrames(page), deadline)) === LATE)
    problem = "the page drew no frame after its fonts loaded";
  const ms = msSince(start);
  pinTrace(
    pin,
    problem
      ? { kind: "font-deadline", route, ms, problem }
      : { kind: "font-ready", route, ms }
  );
}

/**
 * The font failures of the rows font rows cover here: their runs, painted,
 * against the signed files (aliasFailures). Each signed file is probed from a
 * face of the built family that loads it alone.
 */
async function coveredFontFailures(
  page: Page,
  sections: BoardsDir["sections"],
  faces: FontFaceReport[],
  served: Map<string, string>,
  covered: CoveredRow[],
  where: Where,
  pin?: FontPin
): Promise<Failure[]> {
  const probes: Record<string, string> = {};
  for (const a of covered.flatMap((c) => c.aliases)) {
    const f = builtFaces(faces, a).find(
      (x) => x.status === "loaded" && !signedProblem(x, a, served)
    );
    if (f) probes[a.sha256] = f.urls[0];
  }
  const { runs, samples, probed } = await paintedRuns(
    page,
    rowQueries(
      sections.rows.filter((r) => covered.some((c) => c.id === r.id)),
      sections.rows,
      "site"
    ),
    sections,
    probes,
    pin
  );
  return aliasFailures(
    faces,
    served,
    covered,
    runs,
    samples,
    probed,
    where,
    pin
  );
}

/** A frame row's selector on one side, as a row query carries it. */
export type FrameQuery = { id: string; selector: string };

/**
 * The committed board's own markup for one row, measured without the canvas
 * runtime (PRV-34): the reference records only key elements, so a frame
 * row's board selector is matched here, and the keys it holds named as the
 * reference names them. resolveFrames accepts the result only where its keys
 * and copy are the reference's.
 */
/**
 * The site's posts (PRV-35): `/blog/<slug>` for each post in the content
 * directory beside the boards (`<repo>/content/blog`), none where it isn't.
 */
export function sitePosts(dir: string): Set<string> {
  const content = path.resolve(dir, "..", "..", "content", "blog");
  if (!existsSync(content)) return new Set();
  return new Set(
    readdirSync(content)
      .filter((f) => /\.mdx?$/.test(f))
      .map((f) => `/blog/${f.replace(/\.mdx?$/, "")}`)
  );
}

export async function stillRow(
  browser: Browser,
  boards: BoardsDir,
  board: string,
  width: Width,
  row: Row,
  frames: FrameQuery[],
  lists: FrameQuery[] = []
): Promise<RowMeasure | null> {
  const ctx = await boardContext(
    browser,
    boards.sections,
    boards.dir,
    boards.manifest,
    Buffer.alloc(0),
    { width, reducedMotion: false }
  );
  try {
    const page = await ctx.newPage();
    await load(page, `${BOARD_ORIGIN}/${board}`, boards.sections.clock);
    const query = {
      ...rowQueries([row], boards.sections.rows, "board")[0],
      frames,
      lists,
    };
    const measured = (await page.evaluate(
      async (spec) => {
        const f = (
          window as unknown as {
            __fidelity: {
              settle(): Promise<void>;
              measure(s: unknown): Capture;
            };
          }
        ).__fidelity;
        await f.settle();
        return f.measure(spec);
      },
      { rows: [query], keys: boards.sections.keys }
    )) as Capture;
    return measured.rows[row.id] ?? null;
  } finally {
    await ctx.close();
  }
}

async function siteCapture(
  opts: CheckOptions,
  boards: BoardsDir,
  g: Group,
  queryRows: Row[],
  state: string,
  rm: boolean,
  tokenNames: string[],
  framing: Map<string, Deviation[]>,
  listing: Map<string, Deviation[]>,
  listFrame: Map<string, { nth: number; of: number }>,
  keep: (
    page: Page,
    capture: Capture,
    fonts: Map<string, string>,
    giveUpFonts: () => void
  ) => Promise<void>
): Promise<Capture> {
  const fonts = new Map<string, string>();
  const ctx = await siteContext(
    opts.browser,
    boards.sections,
    opts.baseURL,
    { width: g.width, reducedMotion: rm },
    fonts
  );
  const fontRequests = watchFonts(ctx);
  try {
    const page = await ctx.newPage();
    await load(page, g.route, boards.sections.clock);
    const capture = await captureState(
      page,
      boards.sections,
      rowQueries(queryRows, boards.sections.rows, "site").map((q) => ({
        ...q,
        ...(framing.has(q.id)
          ? {
              frames: framing.get(q.id)!.map((d) => ({
                id: d.id,
                selector: d.built,
                ...listFrame.get(`${q.id}|${d.id}`),
              })),
            }
          : {}),
        ...(listing.has(q.id)
          ? {
              lists: listing
                .get(q.id)!
                .map((d) => ({ id: d.id, selector: d.built })),
            }
          : {}),
      })),
      { state, theme: g.theme, toggle: g.theme === "dark" },
      "site",
      { tokenNames, allMotion: rm }
    );
    await keep(page, capture, fonts, fontRequests.giveUp);
    return capture;
  } finally {
    await fontRequests.close();
  }
}

export async function checkSite(opts: CheckOptions): Promise<CheckResult> {
  const loaded = loadBoards(opts.dir);
  const boards: BoardsDir = { ...loaded, ...opts.boards };
  const { sections, spec } = boards;
  const only = opts.only ?? {};
  const active = activeDeviations(boards.deviations, boards.merged);
  const result: CheckResult = {
    failures: [],
    checked: [],
    undrawn: [],
    pairs: [],
  };
  const built = sections.rows.filter(
    (r) => r.built && (!only.rows || only.rows.includes(r.id))
  );
  const stateOk = (s: string) => {
    const t = sections.states[s]?.ticket;
    return (
      (!t || boards.merged.includes(t)) &&
      (!only.states || only.states.includes(s))
    );
  };
  const lightTokens = new Map<string, Record<string, string>>();
  const pinned = pinnedFaces(boards);
  /** Font failures already reported, once each per page and width. */
  const fontsSeen = new Set<string>();
  /** The committed boards' markup, measured once per row and frame rows. */
  const stills = new Map<string, Promise<RowMeasure | null>>();
  /** Each board's title-to-post data, and each list's default row count. */
  const titles = new Map<string, Map<string, string[]>>();
  /** The site's posts, /blog/<slug>, from its content beside the boards. */
  const posts = sitePosts(opts.dir);
  const totals = new Map<string, number | null>();
  /** Each board's row data per marker (rows-omitted), or why it is unread. */
  const marksBy = new Map<string, Record<string, boolean> | string>();

  for (const g of groups(boards, built, only, result.undrawn)) {
    const ref0 = spec.boards[g.board];
    const allOnBoard = sections.rows.filter(
      (r) => r.sources[g.width]?.[g.theme].board === g.board
    );
    // Every built row on the page is measured, so motion is still attributed
    // to its own row when a run is narrowed to some of them.
    const queryRows = allOnBoard.filter((r) => r.built && r.route === g.route);
    const states = [
      ...new Set([
        "default",
        ...g.rows.flatMap((r) => rowStates(sections, r, g.width)),
      ]),
    ].filter(stateOk);
    const siteBy: Record<string, Capture> = {};
    const refBy: Record<string, Capture> = {};
    const boardMarksOf = (board: string, marker: string) => {
      const key = `${board}|${marker}`;
      if (!marksBy.has(key))
        try {
          marksBy.set(
            key,
            boardMarks(readFileSync(path.join(opts.dir, board), "utf8"), marker)
          );
        } catch (e) {
          marksBy.set(key, (e as Error).message);
        }
      return marksBy.get(key)!;
    };
    const omitPlans = rowsOmittedPlans(
      sections,
      boards,
      ref0,
      g.board,
      g.width,
      g.theme
    );
    const drawPlans = renderedPlans(
      sections,
      boards,
      ref0,
      g.board,
      g.width,
      g.theme
    );
    const rms = only.rm === undefined ? [false, true] : [only.rm];
    // The states a control is checked from and into here, by row: a frame
    // row is refused in them (PRV-34 final round, rule 1), so what is left
    // out of a frame never feeds a control, unless no frame there folds
    // anything (controlRefusal, PRV-46).
    const controlled = new Map<string, Map<string, string>>();
    if (rms.includes(false))
      for (const into of states) {
        const d = sections.states[into];
        const from = d?.from ?? "default";
        if (into === "default" || d?.inFlight || !states.includes(from))
          continue;
        for (const r of g.rows) {
          if (!rowStates(sections, r, g.width).includes(into)) continue;
          const m = controlled.get(r.id) ?? new Map<string, string>();
          if (!m.has(into))
            m.set(into, `the control check into ${into} ends here`);
          if (!m.has(from))
            m.set(from, `the control check into ${into} starts here`);
          controlled.set(r.id, m);
        }
      }
    for (const state of states) {
      const def = sections.states[state];
      for (const rm of rms) {
        const label = stateName(state, { rm });
        const where = { state: label, width: g.width, theme: g.theme };
        const pending = pendingFor(boards, allOnBoard, where);
        const refKey = `${g.theme}/${stateName(state, { rm, pending })}`;
        const ref = ref0?.captures[refKey];
        const rowsHere = g.rows.filter((r) =>
          rowStates(sections, r, g.width).includes(state)
        );
        if (!ref) {
          for (const r of rowsHere.length ? rowsHere : g.rows.slice(0, 1))
            result.failures.push({
              section: r.id,
              ...where,
              property: "reference",
              expected: `${g.board} ${refKey}`,
              actual: "missing from spec.json (run boards:regen)",
            });
          continue;
        }
        const failures: Failure[] = [];
        // A rows-omitted row (PRV-43) that cannot be read leaves nothing out
        // of the reference (regen applies only a readable one): it is named
        // here, and the section is compared as if it were not signed.
        for (const r of rowsHere)
          for (const d of rowsOmittedIn(active, r.id, where)) {
            const why = rowsOmittedProblem(d);
            if (why)
              failures.push({
                section: r.id,
                ...where,
                property: `rows-omitted ${d.id}`,
                expected: ROWS_OMITTED_FORM,
                actual: why,
              });
          }
        // The reference was rendered with exactly the rows-omitted rows
        // regen plans for its capture today, in any section of the board,
        // and left out only rows the board's data marks: one left reduced
        // by a row since unsigned, narrowed, expired, removed or edited, or
        // whose section's board element has changed (or not yet reduced by
        // one since signed) fails until regenerated. A row left out moves
        // everything after it and shrinks every section around it, so the
        // whole capture is stale, and every row checked from it fails,
        // whichever rows this run checks.
        const staleAll = (
          expected: string,
          actual: string,
          property = "rows-omitted"
        ) => {
          for (const r of rowsHere)
            failures.push({
              section: r.id,
              ...where,
              property,
              expected,
              actual,
            });
        };
        if (typeof omitPlans === "string") {
          const named = new Set([
            ...(ref.omitted ?? []).map((u) => u.section),
            ...boards.deviations
              .filter((d) => d.property === "rows-omitted")
              .flatMap((d) => d.section),
          ]);
          if (allOnBoard.some((r) => named.has(r.id)))
            staleAll("a reference regen can plan", omitPlans);
        } else if (omitPlans) {
          const want = omitPlans.get(refKey) ?? [];
          const had = ref.omitted ?? [];
          if (usesKey(want) !== usesKey(had))
            staleAll(
              `a reference rendered with ${usesSay(want)}`,
              `rendered with ${usesSay(had)} (run boards:regen)`
            );
          else
            for (const u of had) {
              const marks = boardMarksOf(g.board, u.marker);
              const off =
                typeof marks === "string"
                  ? marks
                  : u.rows.find((p) => marks[p] !== true);
              if (off !== undefined) {
                staleAll(
                  `${u.id} leaving out only rows the board's data marks ${u.marker}`,
                  typeof marks === "string"
                    ? marks
                    : `it left out ${off} (run boards:regen)`
                );
                break;
              }
            }
        }
        // The reference was drawn with exactly the copy rows regen plans
        // for its capture today (PRV-46): one since unsigned, narrowed,
        // expired, removed, edited or newly signed leaves it stale.
        if (typeof drawPlans === "string") {
          if (rowsHere.length)
            staleAll("a reference regen can plan", drawPlans, "copy render");
        } else if (drawPlans) {
          const want = drawPlans.get(refKey) ?? [];
          const had = ref.rendered ?? [];
          if (renderedKey(want) !== renderedKey(had))
            staleAll(
              `a reference drawn with ${renderedSay(want)}`,
              `drawn with ${renderedSay(had)} (run boards:regen)`,
              "copy render"
            );
        }
        // The frame rows in force here (PRV-34), by row: each compares one
        // element on each side as a frame and leaves out what is inside it.
        // Every named state, in flight too: a row signed for one is
        // checked there (PRV-34 fix #8).
        const framing = new Map<string, Deviation[]>();
        // A frame row the reference recorded the frames of (PRV-46) is a
        // list's: each of its frames, by index, is a frame row of its own
        // (`<id>.<n>`), paired with the site's element of the same index.
        const listFrame = new Map<string, { nth: number; of: number }>();
        const listRec = new Map<string, FramedRecord>();
        for (const r of g.rows) {
          const f = frameRowsFor(active, r.id, where);
          if (!f.length) continue;
          // A selector list with an sc-for step (PRV-46) is refused, by row,
          // and the section is compared without frames.
          const unread = f.filter((d) => loopSelectorProblem(d.board));
          if (unread.length) {
            for (const d of unread)
              failures.push({
                section: r.id,
                ...where,
                property: `frame ${d.id} board`,
                expected:
                  "one selector, with no top-level comma, under an sc-for step",
                actual: loopSelectorProblem(d.board)!,
              });
            continue;
          }
          const recs = f.flatMap((d) => {
            const rec = (ref.framed ?? []).find(
              (x) => x.id === d.id && x.section === r.id
            );
            return rec ? [{ d, rec }] : [];
          });
          if (!recs.length) {
            framing.set(r.id, f);
            continue;
          }
          const problem = (d: Deviation, expected: string, actual: string) =>
            failures.push({
              section: r.id,
              ...where,
              property: `frame ${d.id} board`,
              expected,
              actual,
            });
          if (recs.length > 1 || f.length > 1) {
            for (const d of f)
              problem(
                d,
                "one frame row on a list, and no other frame row, in the section",
                `${f.map((x) => x.id).join(", ")}`
              );
            continue;
          }
          const { d, rec } = recs[0];
          const stale = listFrameProblem(d, rec);
          if (stale) {
            problem(d, "the selector the reference recorded", stale);
            continue;
          }
          listRec.set(r.id, rec);
          const expanded = listFrameRows(d, rec);
          // By section and frame: a row signed for two sections pairs each
          // list with its own count.
          for (const [id, at] of expanded.at)
            listFrame.set(`${r.id}|${id}`, at);
          framing.set(r.id, expanded.rows);
        }
        // A single frame row in another section of a page with a list frame
        // row (PRV-46) is refused, naming both: regen records the list's
        // board ancestry but not the single frame's, so a frame of one could
        // hold the other's with the boxes apart, and nothing would show it.
        const singles = [...framing].filter(([id]) => !listRec.has(id));
        if (listRec.size && singles.length) {
          const lists = [...listRec].map(([id, rec]) => ({ id, row: rec.id }));
          const named = [
            ...lists.map((l) => `${l.row} in ${l.id}`),
            ...singles.map(
              ([id, rows]) => `${rows.map((d) => d.id).join(", ")} in ${id}`
            ),
          ].join("; ");
          const refuse = (section: string, id: string) =>
            failures.push({
              section,
              ...where,
              property: `frame ${id} board`,
              expected:
                "no list frame row and single frame row in different sections of one page (the single frame's board ancestry is not recorded)",
              actual: named,
            });
          for (const l of lists) refuse(l.id, l.row);
          for (const [id, rows] of singles)
            for (const d of rows) refuse(id, d.id);
          for (const l of lists) {
            framing.delete(l.id);
            listRec.delete(l.id);
          }
          for (const [id] of singles) framing.delete(id);
        }
        // The rows rows in force here (PRV-35), by row: each lets the
        // site's list hold posts the board does not draw.
        const listing = new Map<string, Deviation[]>();
        for (const r of g.rows) {
          const l = listRowsFor(active, r.id, where);
          if (l.length) listing.set(r.id, l);
        }
        const capture = await siteCapture(
          opts,
          boards,
          g,
          queryRows,
          state,
          rm,
          Object.keys(ref.tokens),
          framing,
          listing,
          listFrame,
          async (page, cap, fonts, giveUpFonts) => {
            // In every state, motion on and reduced: a font a step or the
            // reduced-motion styles swap in is still the site's font. Each
            // failure is named once, in the first state it shows. The rows a
            // font deviation covers have their text checked against its
            // signed file too.
            const covered: CoveredRow[] = g.rows.flatMap((r) => {
              const b = ref.rows[r.id];
              const aliases = rowAliases(active, r.id, where, b, pinned);
              return b && aliases.length ? [{ id: r.id, aliases, ref: b }] : [];
            });
            if (g.rows.length) {
              // The font pin samples faces that have loaded, or that ran
              // out of time (STU-873).
              if (covered.length)
                await fontPinWait(page, g.route, giveUpFonts, opts.fontPin);
              const report = await fontsReport(
                page,
                rowQueries(g.rows, sections.rows, "site"),
                sections
              );
              const found = fontFailures(
                report,
                pinned,
                fonts,
                g.rows[0].id,
                where
              );
              if (covered.length)
                found.push(
                  ...(await coveredFontFailures(
                    page,
                    sections,
                    report.faces,
                    fonts,
                    covered,
                    where,
                    opts.fontPin
                  ))
                );
              for (const f of found) {
                const id = `${g.route}|${g.width}|${g.theme}|${f.property}|${f.actual}`;
                if (fontsSeen.has(id)) continue;
                fontsSeen.add(id);
                failures.push(f);
              }
            }
            if (!opts.pairsDir) return;
            for (const row of rowsHere) {
              const b = ref.rows[row.id];
              const s = cap.rows[row.id];
              if (!b) continue;
              const name = pairName(row.id, label, g.width, g.theme);
              if (!b.shot) {
                failures.push({
                  section: row.id,
                  ...where,
                  property: "pair",
                  expected: `a reference shot in ${g.board} ${refKey}`,
                  actual: "none in spec.json (run boards:regen)",
                });
                continue;
              }
              const boardPng = await webpToPng(
                page,
                readFileSync(path.join(opts.dir, b.shot))
              );
              const sitePng = s
                ? await shoot(page, s.box, cap.frame)
                : await blankPng(page, 1, 1);
              const [pb, ps] = await padPair(page, boardPng, sitePng);
              mkdirSync(opts.pairsDir, { recursive: true });
              writeFileSync(path.join(opts.pairsDir, `${name}-board.png`), pb);
              writeFileSync(path.join(opts.pairsDir, `${name}-site.png`), ps);
              result.pairs.push(name);
            }
          }
        );
        if (!rm) {
          siteBy[state] = capture;
          refBy[state] = ref;
        }
        // Each frame row resolved on both sides; a row whose frame rows all
        // resolve is compared without them (frames below).
        const framed = new Map<
          string,
          {
            frames: Frame[];
            board: RowMeasure;
            site: RowMeasure;
            boardNames: Map<string, string | null>;
            siteNames: Map<string, string | null>;
          }
        >();
        for (const [id, rows] of framing) {
          // A side without the section reports no element for each row.
          const b = ref.rows[id] ?? null;
          const s = capture.rows[id] ?? null;
          const row = g.rows.find((r) => r.id === id)!;
          const rec = listRec.get(id);
          const queries = rows.map((d) => ({ id: d.id, selector: d.board }));
          const at = `${g.board}|${g.width}|${id}|${JSON.stringify(queries)}`;
          if (!rec && !stills.has(at))
            stills.set(
              at,
              stillRow(opts.browser, boards, g.board, g.width, row, queries)
            );
          // A list's frames are the reference's own (PRV-46), not the
          // committed markup's.
          const still: RowMeasure | null = rec
            ? b && listedStill(b, rows[0].id.replace(/\.\d+$/, ""), rec)
            : await stills.get(at)!;
          // The committed markup is the board only where nothing is done to
          // it for this state (PRV-34 fix #5).
          const steps = def?.toggleTheme
            ? sections.theme[g.theme]
            : stepsFor(def, "board");
          const hides = hiddenFor(active, boards.merged, [row], where, pending);
          const unproven = rec
            ? null
            : steps.length
              ? `the board runs ${describeSteps(steps)} for ${label}`
              : hides.length
                ? `the board hides ${hides.map((h) => h.selector).join(", ")}`
                : null;
          const refusals: Refusal[] = [];
          // Lifted where no frame here folds anything (PRV-46).
          if (!rm && controlled.get(id)?.has(state))
            refusals.push(controlRefusal(controlled.get(id)!.get(state)!));
          // A list's frames (PRV-46) are refused where they cannot be
          // compared whole: held in flight, or beside board motion.
          if (rec)
            refusals.push(
              ...listRefusals(
                label,
                !!def?.inFlight,
                rowMotion(ref.motion, row)
              )
            );
          // A dark capture holds a frame row only where the toggle changed
          // colours alone (PRV-34 final round, rule 4).
          if (g.theme === "dark") {
            const lightKey = refKey.replace(/^dark\//, "light/");
            const lightBoard = row.sources[g.width]?.light.board;
            const light = lightBoard
              ? (spec.boards[lightBoard]?.captures[lightKey]?.rows[id] ?? null)
              : null;
            const differs = themeDiffers(
              b,
              light,
              `${lightBoard ?? "none"} ${lightKey}`
            );
            if (differs)
              refusals.push({
                expected:
                  "a dark reference that differs from the light one in colour only",
                actual: differs,
              });
          }
          const resolved = resolveFrames(
            id,
            where,
            rows,
            b,
            still,
            s,
            unproven,
            keyRowsFor(active, id, where),
            refusals
          );
          failures.push(...resolved.failures);
          const { frames } = resolved;
          if (!frames.length || !b || !s) continue;
          framed.set(id, { frames, ...framedRows(frames, b, still!, s) });
        }
        // One page, one fold per element: a section whose frame overlaps
        // another section's is compared without its frames.
        const overlaps = frameOverlaps(
          where,
          [...framed].flatMap(([section, f]) =>
            f.frames.map((x) => ({
              section,
              id: x.id,
              site: capture.rows[section]!.frames![x.id],
              siteAt: capture.rows[section]!.box,
              board: { count: 1, box: x.board },
              boardAt: ref.rows[section]?.box,
            }))
          )
        );
        failures.push(...overlaps.failures);
        for (const section of overlaps.sections) framed.delete(section);
        // Each rows row resolved (PRV-35): the list's default state gives
        // the count line's total, in this run, motion on or reduced.
        if (state === "default")
          for (const [id, rows] of listing)
            for (const d of rows)
              totals.set(
                `${g.board}|${g.width}|${g.theme}|${rm}|${id}|${d.id}`,
                capture.rows[id]?.lists?.[d.id]?.length ?? null
              );
        const listed = new Map<string, Listed>();
        for (const [id, rows] of listing) {
          const refuse = (expected: string, actual: string) =>
            failures.push({
              section: id,
              ...where,
              property: `rows ${rows.map((d) => d.id).join(", ")}`,
              expected,
              actual,
            });
          const keyRows = keyRowsFor(active, id, where);
          if (rows.length > 1) {
            refuse("one rows row for the section here", `${rows.length}`);
            continue;
          }
          if (framing.has(id)) {
            refuse(
              "a section no frame row is signed for here",
              framing
                .get(id)!
                .map((d) => d.id)
                .join(", ")
            );
            continue;
          }
          if (keyRows.length) {
            refuse(
              "a section no key, gap or motion row names here",
              keyRows.map((d) => d.id).join(", ")
            );
            continue;
          }
          const d = rows[0];
          const row = g.rows.find((r) => r.id === id)!;
          const queries = [{ id: d.id, selector: d.board }];
          const at = `${g.board}|${g.width}|${id}|lists|${JSON.stringify(queries)}`;
          if (!stills.has(at))
            stills.set(
              at,
              stillRow(opts.browser, boards, g.board, g.width, row, [], queries)
            );
          const still = await stills.get(at)!;
          if (!titles.has(g.board))
            titles.set(
              g.board,
              boardTitles(readFileSync(path.join(opts.dir, g.board), "utf8"))
            );
          const resolved = resolveRows(
            id,
            where,
            d,
            ref.rows[id] ?? null,
            titles.get(g.board)!,
            still,
            capture.rows[id] ?? null,
            totals.get(
              `${g.board}|${g.width}|${g.theme}|${rm}|${id}|${d.id}`
            ) ?? null,
            posts,
            ref.tokens
          );
          failures.push(...resolved.failures);
          if (resolved.listed) listed.set(id, resolved.listed);
        }
        for (const row of rowsHere) {
          result.checked.push(`${row.id} ${label} ${g.width} ${g.theme}`);
          if (!def?.inFlight) {
            const b = ref.rows[row.id];
            const f = framed.get(row.id);
            const l = listed.get(row.id);
            const rendered = ref.rendered ?? [];
            const board = b
              ? applyToReference(
                  f?.board ?? b,
                  row.id,
                  where,
                  active,
                  rendered.filter((x) => x.section === row.id).map((x) => x.id)
                )
              : null;
            // The keys signed copy rows drew are compared exactly (PRV-46).
            const exact = drawnKeys(
              row.id,
              where,
              rendered,
              board,
              f?.boardNames
            );
            failures.push(...exact.failures);
            failures.push(
              ...compareRow(
                row.id,
                where,
                board,
                asBoardFamily(
                  board,
                  f?.site ?? l?.site ?? capture.rows[row.id] ?? null,
                  rowAliases(active, row.id, where, b, pinned)
                ),
                exact.exact
              )
            );
            if (f) failures.push(...compareFrames(row.id, where, f.frames));
          }
        }
        if (rm) {
          // Nothing animates, from load through every step, on any row or
          // outside them all.
          // A frame row signed for this state leaves out what plays inside
          // its element, as in the motion comparison (PRV-34 fix #9).
          failures.push(
            ...compareReducedMotion(
              (rowsHere[0] ?? g.rows[0]).id,
              where,
              outsideFrames(capture.motion, [
                ...[...framed.values()].flatMap((f) =>
                  f.frames.flatMap((x) =>
                    x.siteEl !== undefined ? [x.siteEl] : []
                  )
                ),
                ...[...listed.values()].flatMap((l) => l.held),
              ])
            )
          );
        } else {
          // Every built row's motion in this state, whether or not the state
          // is one of its own (the opener's word follows the tabs).
          for (const row of g.rows) {
            const f = framed.get(row.id);
            const l = listed.get(row.id);
            const board = rowMotion(ref.motion, row);
            const site = rowMotion(capture.motion, row);
            const bound = f
              ? boundMotion(
                  row.id,
                  where,
                  site,
                  f.siteNames,
                  f.frames.flatMap((x) =>
                    x.siteEl !== undefined ? [x.siteEl] : []
                  ),
                  capture.rows[row.id]?.keyEls ?? {}
                )
              : l
                ? boundMotion(
                    row.id,
                    where,
                    site,
                    l.siteNames,
                    l.held,
                    capture.rows[row.id]?.keyEls ?? {}
                  )
                : null;
            failures.push(
              ...(bound?.failures ?? []),
              ...compareMotion(
                row.id,
                where,
                f ? framedMotion(board, f.boardNames) : board,
                bound?.motion ?? site
              )
            );
          }
        }
        if (!def?.inFlight && rowsHere.length) {
          if (state === "default") {
            const first = rowsHere[0].id;
            if (!Object.keys(ref.tokens).length)
              failures.push({
                section: first,
                ...where,
                property: "tokens",
                expected: `the palette at ${sections.tokens.board} on ${g.board}`,
                actual: "none recorded (run boards:regen)",
              });
            for (const [name, value] of Object.entries(ref.tokens))
              if (capture.tokens[name] !== value)
                failures.push({
                  section: first,
                  ...where,
                  property: `token ${name}`,
                  expected: value,
                  actual: capture.tokens[name] ?? "unset",
                });
          }
          const builtIds = new Set(rowsHere.map((r) => r.id));
          // The gap lines with every frame's height difference removed from
          // the edges that follow it.
          const folded = foldCapture(capture, [
            ...[...framed].map(([row, f]) => ({
              row,
              frames: f.frames,
              holders: holdersOf(sections.rows, row),
            })),
            ...[...listed].map(([row, l]) => ({
              row,
              folds: l.folds,
              holders: holdersOf(sections.rows, row),
            })),
          ]);
          for (const list of siblingLists(ref, allOnBoard))
            failures.push(...compareLayout(where, list, builtIds, ref, folded));
        }
        result.failures.push(...suppress(failures, active));
      }
    }

    // Each control does its visible job, against the state its last step
    // starts from: what changes on the board changes on the site.
    const failures: Failure[] = [];
    for (const state of states) {
      const def = sections.states[state];
      const from = def?.from ?? "default";
      if (state === "default" || def?.inFlight) continue;
      if (!siteBy[state] || !siteBy[from]) continue;
      const steps = stepsFor(def, "site");
      const control = describeSteps(steps.slice(-1));
      for (const row of g.rows.filter((r) =>
        rowStates(sections, r, g.width).includes(state)
      )) {
        failures.push(
          ...compareControl(
            row.id,
            { state, width: g.width, theme: g.theme },
            control,
            [refBy[from].rows[row.id], refBy[state].rows[row.id]],
            [siteBy[from].rows[row.id], siteBy[state].rows[row.id]]
          )
        );
      }
    }
    // The theme toggle switches the theme.
    const tokensKey = `${g.width}|${g.route}`;
    if (siteBy.default && g.theme === "light")
      lightTokens.set(tokensKey, siteBy.default.tokens);
    if (siteBy.default && g.theme === "dark" && lightTokens.has(tokensKey)) {
      const light = lightTokens.get(tokensKey)!;
      const same = Object.keys(siteBy.default.tokens).every(
        (k) => siteBy.default.tokens[k] === light[k]
      );
      if (same && Object.keys(light).length)
        failures.push({
          section: g.rows[0].id,
          state: "default",
          width: g.width,
          theme: g.theme,
          property: "control",
          expected: `${describeSteps(sections.theme.light)} switches the theme`,
          actual: "no visible change",
        });
    }
    // A view link opens its view.
    if (stateOk("default") && only.rm !== true)
      for (const row of g.rows)
        for (const link of row.links ?? []) {
          const ctx = await siteContext(opts.browser, sections, opts.baseURL, {
            width: g.width,
            reducedMotion: false,
          });
          try {
            const page = await ctx.newPage();
            await load(page, g.route, sections.clock);
            if (g.theme === "dark") await runSteps(page, sections.theme.light);
            const target = page
              .locator(`:is(${row.site}) :is(${link.selector})`)
              .first();
            let landed = "not found";
            if (await target.count()) {
              await target.click();
              await page
                .waitForURL((u) => u.pathname === link.to, { timeout: 5000 })
                .catch(() => undefined);
              landed = new URL(page.url()).pathname;
            }
            if (landed !== link.to)
              failures.push({
                section: row.id,
                state: "default",
                width: g.width,
                theme: g.theme,
                property: `link ${link.selector}`,
                expected: link.to,
                actual: landed,
              });
          } finally {
            await ctx.close();
          }
        }
    result.failures.push(...suppress(failures, active));
  }
  return result;
}

const describeSteps = (steps: { click?: { name: string }; fill?: unknown }[]) =>
  steps
    .filter((s) => s.click)
    .map((s) => `"${s.click!.name}"`)
    .join(", ") || "its steps";
