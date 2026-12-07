/**
 * Which captures a board needs (for regen), and which reference a site
 * check reads (for the fidelity spec). Both sides use the same plan, so a
 * reference always exists for what the check asks for.
 */
import {
  THEMES,
  activeDeviations,
  isAccepted,
  stateName,
  type BoardsDir,
  type Deviation,
  type Later,
  type Row,
  type RowsOmittedRecord,
  type Sections,
  type Theme,
  type Width,
} from "./model";

export interface BoardTheme {
  width: Width;
  theme: Theme;
  toggle: boolean;
  rows: Row[];
}

/** The rows a board is the source of, per theme. */
export function boardThemes(
  sections: Sections,
  board: string,
  width: Width
): BoardTheme[] {
  const out: BoardTheme[] = [];
  for (const theme of THEMES) {
    const rows = sections.rows.filter(
      (r) => r.sources[width]?.[theme].board === board
    );
    if (!rows.length) continue;
    const toggles = new Set(
      rows.map((r) => r.sources[width]![theme].theme === "toggle")
    );
    if (toggles.size > 1)
      throw new Error(`${board} ${theme}: rows disagree on drawn or toggled`);
    out.push({ width, theme, toggle: [...toggles][0], rows });
  }
  return out;
}

/** The board a board-theme's rows come from. */
const boardOf = (bt: BoardTheme) =>
  bt.rows[0].sources[bt.width]![bt.theme].board;

/**
 * What a capture changes on the board. "hide" and "remove" hide a later
 * ticket's elements (keeping their space, or not); "unwrap" replaces them
 * by their text. "omit" leaves out, within the row `selector` names, the
 * element whose whole text is `text`, and the container left holding
 * nothing else. "rows-omitted" leaves out, within the section `root`
 * names, each row `selector` matches whose entry in the board's data holds
 * `marker` true (rowsOmittedFor).
 */
export interface Hide {
  selector: string;
  mode: "hide" | "remove" | "unwrap" | "omit" | "rows-omitted";
  text?: string;
  /**
   * rows-omitted: the deviation's id, the section (row id) it is signed for
   * and that section's board element, the other sections the board draws
   * here (a row inside one of them is not this section's), and the marker
   * its rows' data holds.
   */
  id?: string;
  section?: string;
  root?: string;
  others?: { id: string; board: string }[];
  marker?: string;
  /**
   * rows-omitted, added by regen from the board's markup (markRows): each
   * path the board's data names, and whether its entry holds the marker
   * true.
   */
  marks?: Record<string, boolean>;
}

/** A board drawn as a still frame and the board whose load motion its rows record. */
export interface LoadFrom {
  board: string;
  rows: string[];
}

export interface PlannedCapture {
  state: string;
  rm: boolean;
  /** The later deviations whose elements are hidden (their ids). */
  pending: string[];
  key: string;
  /**
   * The board elements hidden for them, each scoped to its row, and the
   * elements the signed copy rows leave out.
   */
  hide: Hide[];
  /** The board whose load motion these rows record here, when not their own. */
  loadFrom?: LoadFrom;
}

/** The states of a row that its board draws at a width. */
export const rowStates = (sections: Sections, row: Row, width: Width) =>
  row.states.filter((s) => {
    const w = sections.states[s]?.widths;
    return !w || w.includes(width);
  });

/**
 * The board value of the deviation that stands for a later entry (property
 * `later`, built `absent`, or `text` when every hide unwraps).
 */
export const laterSelector = (hide: { selector: string }[]) =>
  hide.map((h) => h.selector).join(", ");

export interface Where {
  state: string;
  width: string;
  theme: string;
}

/**
 * What a later entry leaves on the board: its text, when every element is
 * unwrapped, or nothing.
 */
export const laterBuilt = (l: Later) =>
  l.hide.length && l.hide.every((h) => h.mode === "unwrap") ? "text" : "absent";

/** A later deviation that names exactly this row's later entry, here. */
const standsFor = (d: Deviation, row: Row, l: Later, where: Where) =>
  d.property === "later" &&
  d.section.includes(row.id) &&
  d.state.includes(where.state) &&
  d.width.includes(where.width) &&
  d.theme.includes(where.theme) &&
  d.board === laterSelector(l.hide) &&
  d.built === laterBuilt(l) &&
  d.expires === l.ticket;

/**
 * The later deviations that apply to these rows here: each names one row's
 * later entry exactly, and its ticket is not merged. Their ids, sorted.
 */
export function laterFor(
  deviations: Deviation[],
  merged: string[],
  rows: Row[],
  where: Where
): string[] {
  const out = new Set<string>();
  for (const row of rows)
    for (const l of row.later ?? []) {
      if (merged.includes(l.ticket)) continue;
      for (const d of deviations)
        if (standsFor(d, row, l, where)) out.add(d.id);
    }
  return [...out].sort();
}

/**
 * The board elements hidden for a set of later deviations: only the entries
 * those deviations name, each scoped to its own row, so accepting one row's
 * entry never hides another row's.
 */
export function hiddenFor(
  deviations: Deviation[],
  merged: string[],
  rows: Row[],
  where: Where,
  ids: string[]
): Hide[] {
  const named = deviations.filter((d) => ids.includes(d.id));
  return rows.flatMap((row) =>
    (row.later ?? [])
      .filter(
        (l) =>
          !merged.includes(l.ticket) &&
          named.some((d) => standsFor(d, row, l, where))
      )
      .flatMap((l) =>
        l.hide.map((h) => ({
          selector: `:is(${row.board}) :is(${h.selector})`,
          mode: h.mode ?? "remove",
        }))
      )
  );
}

/**
 * The elements the signed copy rows in force here leave out: each row's
 * `omit` entry whose text an active `copy` row with an empty built value
 * names exactly, for that row, state, width and theme. Copy rows whose text
 * no `omit` entry names still only remove the text, at check time.
 */
export function omittedFor(
  active: Deviation[],
  rows: Row[],
  where: Where
): Hide[] {
  return rows.flatMap((row) =>
    (row.omit ?? [])
      .filter((o) =>
        active.some(
          (d) =>
            d.property === "copy" &&
            d.built === "" &&
            d.board === o.text &&
            d.section.includes(row.id) &&
            d.state.includes(where.state) &&
            d.width.includes(where.width) &&
            d.theme.includes(where.theme)
        )
      )
      .map((o) => ({
        selector: row.board,
        mode: "omit" as const,
        text: o.text,
      }))
  );
}

// --- rows-omitted rows (PRV-43) ---------------------------------------------

/**
 * The markers a `rows-omitted` row may name, each with the array in the
 * board's script whose entries hold it: a boolean field of each entry.
 */
export const ROW_MARKERS: Record<string, string> = { sample: "projects" };

/** What a `rows-omitted` row's cells must read. */
export const ROWS_OMITTED_FORM =
  "board `<list> > <row>` where `sample` is true, built absent";

/** A `rows-omitted` row's board value: its row selector and its marker. */
const ROWS_OMITTED = /^`([^`]*)` where `([^`]*)` is true$/;

/**
 * One step of a row selector: an optional element name, then ids, classes
 * and attribute tests (with a plain quoted value, or none). Nothing else:
 * no pseudo-class, no list and no other combinator, so the selector names
 * only elements its section holds, and nothing can close the scope it is
 * put in.
 */
const STEP =
  /^(?:[a-z][a-z0-9-]*)?(?:#[A-Za-z_][\w-]*|\.[A-Za-z_][\w-]*|\[[a-z][a-z0-9-]*(?:="[^"\\<>[\]]*")?\])*$/;

/**
 * Why a row selector cannot be used, or null when it can: two or more steps
 * joined by `>`, a list and its rows, the last step being the row.
 */
export function rowSelectorProblem(selector: string): string | null {
  const steps = selector.split(">").map((s) => s.trim());
  if (steps.length < 2)
    return `selector ${selector} names no list: it must read <list> > <row>`;
  for (const step of steps)
    if (!step || !STEP.test(step))
      return `selector ${selector} has a step ${step || "``"} that is not an element name, id, class or attribute test`;
  return null;
}

/**
 * Why a `rows-omitted` row cannot be read, or null when it can: its board
 * value reads `` `<list> > <row>` where `<marker>` is true ``, with a row
 * selector (rowSelectorProblem) and a known marker, and its built value is
 * `absent`.
 */
export function rowsOmittedProblem(d: Deviation): string | null {
  if (d.built !== "absent") return `built ${d.built || "``"}, not absent`;
  const m = ROWS_OMITTED.exec(d.board.trim());
  if (!m) return `board ${d.board || "``"} is not of that form`;
  if (!m[1].trim()) return "no selector";
  const bad = rowSelectorProblem(m[1].trim());
  if (bad) return bad;
  if (!Object.hasOwn(ROW_MARKERS, m[2]))
    return `unknown marker ${m[2] || "``"}`;
  return null;
}

/** A `rows-omitted` row read: its row selector and its marker. */
export interface RowsOmitted {
  selector: string;
  marker: string;
}

/** A `rows-omitted` row read, or null when it cannot be (rowsOmittedProblem). */
export function rowsOmitted(d: Deviation): RowsOmitted | null {
  if (d.property !== "rows-omitted" || rowsOmittedProblem(d)) return null;
  const m = ROWS_OMITTED.exec(d.board.trim())!;
  const selector = m[1]
    .split(">")
    .map((s) => s.trim())
    .join(" > ");
  return { selector, marker: m[2] };
}

/**
 * The `rows-omitted` deviations among `active` that name this section,
 * state, width and theme exactly, read or not.
 */
export const rowsOmittedIn = (
  active: Deviation[],
  section: string,
  where: Where
) =>
  active.filter(
    (d) =>
      d.property === "rows-omitted" &&
      d.section.includes(section) &&
      d.state.includes(where.state) &&
      d.width.includes(where.width) &&
      d.theme.includes(where.theme)
  );

/**
 * The board rows the signed `rows-omitted` rows in force here leave out:
 * for each section (of `rows`, every section the board draws here) a
 * readable deviation names here, its row selector, scoped in the page to
 * that section's board element and kept out of the other sections. A row
 * that cannot be read leaves nothing out (the check names it).
 */
export function rowsOmittedFor(
  active: Deviation[],
  rows: Row[],
  where: Where
): Hide[] {
  return rows.flatMap((row) =>
    rowsOmittedIn(active, row.id, where).flatMap((d) => {
      const r = rowsOmitted(d);
      return r
        ? [
            {
              selector: r.selector,
              mode: "rows-omitted" as const,
              id: d.id,
              section: row.id,
              root: row.board,
              others: rows
                .filter((o) => o.id !== row.id)
                .map((o) => ({ id: o.id, board: o.board })),
              marker: r.marker,
            },
          ]
        : [];
    })
  );
}

/**
 * The rows-omitted entries among a capture's hides, as the capture records
 * what left rows out of it (RowsOmittedRecord), without the rows.
 */
export const rowsOmittedPlan = (
  hides: Hide[]
): Omit<RowsOmittedRecord, "rows">[] =>
  hides
    .filter((h) => h.mode === "rows-omitted")
    .map((h) => ({
      id: h.id ?? "",
      section: h.section ?? "",
      selector: h.selector,
      marker: h.marker ?? "",
    }));

/**
 * A row's path, as the board's data and its links name it: the path on its
 * own site, without a trailing slash, or null for nothing, a fragment, an
 * address on another site or one that does not resolve. inpage.js reads a
 * row's links the same way.
 */
export function rowPath(href: string): string | null {
  const raw = href.trim();
  if (!raw || raw.startsWith("#")) return null;
  try {
    const url = new URL(raw, "http://board.invalid/");
    if (url.origin !== "http://board.invalid") return null;
    return url.pathname.replace(/\/+$/, "") || "/";
  } catch {
    return null;
  }
}

/**
 * Where the array literal starting at `at` in `js` ends (just past its
 * closing bracket), reading double-quoted strings as JSON does, or -1.
 */
function arrayEnd(js: string, at: number): number {
  if (js[at] !== "[") return -1;
  let depth = 0;
  for (let i = at; i < js.length; i++) {
    const c = js[i];
    if (c === '"') {
      for (i++; i < js.length && js[i] !== '"'; i++) if (js[i] === "\\") i++;
      if (i >= js.length) return -1;
    } else if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") {
      depth--;
      if (depth === 0) return c === "]" ? i + 1 : -1;
    }
  }
  return -1;
}

/**
 * The board's row data for a marker, read from its markup as data, not
 * text: the one array its scripts declare under the marker's name (the
 * work boards' `projects`), parsed as JSON. Every entry is an object with an
 * `href` on the board's own site and the marker as `true` or `false`, and no
 * two entries name one path. Returns each path with its entry's marker;
 * anything else stops here.
 */
export function boardMarks(
  html: string,
  marker: string
): Record<string, boolean> {
  if (!Object.hasOwn(ROW_MARKERS, marker))
    throw new Error(`unknown marker ${marker}`);
  const name = ROW_MARKERS[marker];
  const scripts = [
    ...html
      .replace(/<!--[\s\S]*?-->/g, "")
      .matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi),
  ].map((m) => m[1]);
  const decl = new RegExp(`\\b(?:const|let|var)\\s+${name}\\s*=\\s*`, "g");
  const found = scripts.flatMap((js) =>
    [...js.matchAll(decl)].map((m) => ({ js, at: m.index + m[0].length }))
  );
  if (found.length !== 1)
    throw new Error(
      `the board's scripts declare ${name} ${found.length} times, not once`
    );
  const { js, at } = found[0];
  const end = arrayEnd(js, at);
  let data: unknown = null;
  try {
    data = end < 0 ? null : JSON.parse(js.slice(at, end));
  } catch {
    data = null;
  }
  if (!Array.isArray(data))
    throw new Error(`the board's ${name} is not a JSON array`);
  const out: Record<string, boolean> = {};
  const at0: Record<string, number> = {};
  data.forEach((e: unknown, i) => {
    if (typeof e !== "object" || e === null || Array.isArray(e))
      throw new Error(`${name}[${i}] is not an object`);
    const entry = e as Record<string, unknown>;
    const p = typeof entry.href === "string" ? rowPath(entry.href) : null;
    if (p === null)
      throw new Error(`${name}[${i}] has no href on the board's own site`);
    const v = entry[marker];
    if (typeof v !== "boolean")
      throw new Error(
        `${name}[${i}] (${p}) gives ${marker} ${JSON.stringify(v) ?? "nothing"}, not true or false`
      );
    if (Object.hasOwn(at0, p))
      throw new Error(`${name}[${at0[p]}] and ${name}[${i}] both name ${p}`);
    at0[p] = i;
    out[p] = v;
  });
  return out;
}

/**
 * A capture's hides with the board's row data added to each `rows-omitted`
 * entry, from the board's own markup: what regen hands captureState. Data
 * that cannot be read stops here, naming the deviation.
 */
export const markRows = (hides: Hide[], html: string): Hide[] =>
  hides.map((h) => {
    if (h.mode !== "rows-omitted") return h;
    try {
      return { ...h, marks: boardMarks(html, h.marker ?? "") };
    } catch (e) {
      throw new Error(`rows-omitted ${h.id}: ${(e as Error).message}`);
    }
  });

/**
 * The board a board-theme's rows take their load motion from, when it is
 * drawn as a still frame (a source's `loadMotion`), and those rows.
 */
export function loadSource(
  sections: Sections,
  board: string,
  width: Width,
  theme: Theme
): LoadFrom | null {
  const rows = sections.rows.filter((r) => {
    const s = r.sources[width]?.[theme];
    return s?.board === board && s.loadMotion !== undefined;
  });
  if (!rows.length) return null;
  const from = new Set(rows.map((r) => r.sources[width]![theme].loadMotion!));
  if (from.size > 1)
    throw new Error(
      `${board} ${theme}: rows take their load motion from different boards`
    );
  return { board: [...from][0], rows: rows.map((r) => r.id).sort() };
}

/**
 * Whether a capture records the board's load motion with motion on: the
 * default state's motion is its load motion. Under reduced motion the
 * boards play none, so a capture keeps its own.
 */
export const recordsLoad = (state: string, rm: boolean) =>
  state === "default" && !rm;

export interface Register {
  deviations: Deviation[];
  merged: string[];
}

/**
 * The tickets whose merging changes a reference: each unmerged ticket a
 * `later` row expires with, each a `copy` row that leaves text out (built
 * value ``) expires with, and each a signed, readable `rows-omitted` row
 * expires with (one that is not leaves nothing out at any stage). Sorted.
 */
export function expiringTickets(register: Register): string[] {
  const out = new Set<string>();
  for (const d of register.deviations)
    if (
      d.expires &&
      !register.merged.includes(d.expires) &&
      (d.property === "later" ||
        (d.property === "rows-omitted" &&
          isAccepted(d) &&
          !rowsOmittedProblem(d)) ||
        (d.property === "copy" && d.built === ""))
    )
      out.add(d.expires);
  return [...out].sort();
}

/**
 * The most expiring tickets regen stages: every subset of them is a stage,
 * so each one more doubles the plan.
 */
export const MAX_EXPIRING = 12;

/**
 * Every expiry stage: each set of the expiring tickets that may have merged
 * (the empty set, today's register, first), each as the merged list the
 * register would then read. More than MAX_EXPIRING tickets stop here rather
 * than go unstaged.
 */
export function expiryStages(register: Register): string[][] {
  const tickets = expiringTickets(register);
  if (tickets.length > MAX_EXPIRING)
    throw new Error(
      `${tickets.length} unmerged tickets expire rows that change a reference (${tickets.join(", ")}): regen stages at most ${MAX_EXPIRING}`
    );
  const out: string[][] = [];
  for (let mask = 0; mask < 1 << tickets.length; mask++)
    out.push([
      ...register.merged,
      ...tickets.filter((_, i) => mask & (1 << i)),
    ]);
  return out;
}

/**
 * Every capture regen makes for one board in one theme: each state with
 * motion on and reduced, and for each, the partial-build variants the
 * register calls for: one hiding every later entry the register lists, and
 * one hiding only the accepted ones (when they differ). Then, for every
 * expiry stage, the variant the check reads once those tickets have merged:
 * it hides the entries still pending then and leaves out what the copy and
 * rows-omitted rows in force then leave out. A key the check reads at some
 * stage is rendered as at that stage; two stages that need one key rendered
 * differently stop the plan.
 */
export function plannedCaptures(
  sections: Sections,
  bt: BoardTheme,
  register: Register
): PlannedCapture[] {
  const states = [
    ...new Set(bt.rows.flatMap((r) => rowStates(sections, r, bt.width))),
  ].sort();
  const active = activeDeviations(register.deviations, register.merged);
  const source = loadSource(sections, boardOf(bt), bt.width, bt.theme);
  const capture = (
    state: string,
    rm: boolean,
    pending: string[],
    hide: Hide[]
  ): PlannedCapture => ({
    state,
    rm,
    pending,
    key: `${bt.theme}/${stateName(state, { rm, pending })}`,
    hide,
    ...(source && recordsLoad(state, rm) ? { loadFrom: source } : {}),
  });
  const stages = expiryStages(register);
  // What the check reads at each expiry stage, and the stage that reads it.
  const requested = new Map<string, { plan: PlannedCapture; at: string[] }>();
  for (const state of states)
    for (const rm of [false, true]) {
      const where = {
        state: stateName(state, { rm }),
        width: bt.width,
        theme: bt.theme,
      };
      for (const merged of stages) {
        const then = activeDeviations(register.deviations, merged);
        const pending = laterFor(then, merged, bt.rows, where);
        const plan = capture(state, rm, pending, [
          ...hiddenFor(register.deviations, merged, bt.rows, where, pending),
          ...omittedFor(then, bt.rows, where),
          ...rowsOmittedFor(then, bt.rows, where),
        ]);
        const had = requested.get(plan.key);
        if (had && JSON.stringify(had.plan) !== JSON.stringify(plan))
          throw new Error(
            `${boardOf(bt)} ${plan.key}: the expiry stages [${had.at.join(", ")}] and [${merged.join(", ")}] need different references`
          );
        if (!had) requested.set(plan.key, { plan, at: merged });
      }
    }
  const out: PlannedCapture[] = [];
  const seen = new Set<string>();
  const add = (plan: PlannedCapture) => {
    if (seen.has(plan.key)) return;
    seen.add(plan.key);
    out.push(requested.get(plan.key)?.plan ?? plan);
  };
  for (const state of states)
    for (const rm of [false, true]) {
      const where = {
        state: stateName(state, { rm }),
        width: bt.width,
        theme: bt.theme,
      };
      const sets = [
        [],
        laterFor(register.deviations, register.merged, bt.rows, where),
        laterFor(active, register.merged, bt.rows, where),
      ];
      for (const pending of sets)
        add(
          capture(state, rm, pending, [
            ...hiddenFor(
              register.deviations,
              register.merged,
              bt.rows,
              where,
              pending
            ),
            ...omittedFor(active, bt.rows, where),
            ...rowsOmittedFor(active, bt.rows, where),
          ])
        );
    }
  // The expiry-stage variants after every variant made before them, so a
  // shot they share with one is filed where it was.
  for (const { plan } of requested.values()) add(plan);
  return out;
}

/**
 * The later deviations in effect for a check: those an accepted, unexpired
 * deviation names exactly, over every row the board draws here.
 */
export function pendingFor(
  boards: BoardsDir,
  rows: Row[],
  where: Where
): string[] {
  return laterFor(
    activeDeviations(boards.deviations, boards.merged),
    boards.merged,
    rows,
    where
  );
}
