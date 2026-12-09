/**
 * The fidelity comparison: a site capture against a board reference, with
 * the tolerances of PRV-22 and the accepted deviations. Every failure names
 * the section, state, width, theme, property, expected and actual value.
 */
import type {
  FramedRecord,
  RenderedRecord,
  Capture,
  Deviation,
  FrameMeasure,
  KeyMeasure,
  ListRowMeasure,
  Motion,
  Row,
  RowMeasure,
} from "./model";

export const TOLERANCE = {
  sectionX: 2,
  sectionWidth: 2,
  sectionHeight: 4,
  key: 2,
  gap: 2,
  lineHeight: 0.5,
  tracking: 0.005,
  duration: 0.25,
} as const;

/** Float noise: a value exactly at a limit is within it. */
const EPS = 1e-6;
const within = (a: number, b: number, tol: number) =>
  Math.abs(a - b) <= tol + EPS;

export interface Failure {
  section: string;
  state: string;
  width: string;
  theme: string;
  property: string;
  expected: string | number;
  actual: string | number;
}

export const describe = (f: Failure) =>
  `${f.section} [${f.state}, ${f.width}, ${f.theme}] ${f.property}: expected ${f.expected}, got ${f.actual}`;

export interface Where {
  state: string;
  width: string;
  theme: string;
}

const matchesWhere = (d: Deviation, section: string, w: Where) =>
  d.section.includes(section) &&
  d.state.includes(w.state) &&
  d.width.includes(w.width) &&
  d.theme.includes(w.theme);

const norm = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * The board's row with the copy and key deviations applied: a copy entry
 * replaces its board text with the built text; a key entry whose built value
 * is `absent` drops that key, and the keys after it in its category move up.
 */
export function applyToReference(
  ref: RowMeasure,
  section: string,
  where: Where,
  deviations: Deviation[],
  drawn: string[] = []
): RowMeasure {
  let copy = ref.copy;
  let keys = ref.keys;
  for (const d of deviations) {
    if (!matchesWhere(d, section, where)) continue;
    // A copy row the reference was drawn with (PRV-46) is in it already.
    if (
      d.property === "copy" &&
      d.board &&
      !drawn.includes(d.id) &&
      copy.includes(d.board)
    )
      copy = norm(copy.split(d.board).join(d.built));
    const m = /^key (\S+)$/.exec(d.property);
    if (m && d.built === "absent") {
      const hit = keys.find((k) => k.key === m[1] && k.label === d.board);
      if (hit) keys = keys.filter((k) => k !== hit);
    }
  }
  if (keys !== ref.keys) {
    const count: Record<string, number> = {};
    keys = keys.map((k) => {
      const cat = k.key.split(":")[0];
      const i = (count[cat] = (count[cat] ?? -1) + 1);
      return { ...k, key: `${cat}:${i}` };
    });
  }
  return { ...ref, copy, keys };
}

/** Drops each failure an active deviation names exactly. */
export function suppress(
  failures: Failure[],
  deviations: Deviation[]
): Failure[] {
  return failures.filter(
    (f) =>
      !deviations.some(
        (d) =>
          matchesWhere(d, f.section, f) &&
          d.property === f.property &&
          d.board === String(f.expected) &&
          d.built === String(f.actual)
      )
  );
}

function compareKey(
  push: (
    property: string,
    expected: string | number,
    actual: string | number
  ) => void,
  b: KeyMeasure,
  s: KeyMeasure,
  exact = false
) {
  const k = `key ${b.key}`;
  const axes = ["x", "y", "width", "height"] as const;
  axes.forEach((axis, i) => {
    // A key a signed copy row drew (PRV-46): its left edge and width are
    // the built text's own, so they are compared exactly.
    const tol = exact && (axis === "x" || axis === "width") ? 0 : TOLERANCE.key;
    if (!within(b.box[i], s.box[i], tol))
      push(`${k} ${axis}`, b.box[i], s.box[i]);
  });
  if (b.color !== s.color) push(`${k} color`, b.color, s.color);
  if (b.background !== s.background)
    push(`${k} background`, b.background, s.background);
  if (b.border !== s.border) push(`${k} border`, b.border, s.border);
  if (b.ratio !== undefined) {
    // The frame's own shape, on its own: within a pixel's rounding of the
    // board's ratio, however the box moves inside its tolerance.
    const [, , w, h] = b.box;
    const allow = b.ratio / Math.max(1, Math.min(w, h));
    if (s.ratio === undefined || !within(b.ratio, s.ratio, allow))
      push(`${k} aspect ratio`, b.ratio, s.ratio ?? "none");
    if (b.radius !== s.radius) push(`${k} radius`, b.radius, s.radius);
  }
  if (b.type && s.type) {
    const t = b.type;
    const u = s.type;
    if (t.family !== u.family) push(`${k} font-family`, t.family, u.family);
    if (t.size !== u.size) push(`${k} font-size`, t.size, u.size);
    if (
      t.lineHeight === "normal" || u.lineHeight === "normal"
        ? t.lineHeight !== u.lineHeight
        : !within(t.lineHeight, u.lineHeight, TOLERANCE.lineHeight)
    )
      push(`${k} line-height`, t.lineHeight, u.lineHeight);
    if (!within(t.tracking, u.tracking, TOLERANCE.tracking))
      push(`${k} letter-spacing`, `${t.tracking}em`, `${u.tracking}em`);
    if (t.weight !== u.weight) push(`${k} font-weight`, t.weight, u.weight);
  }
}

/**
 * Every visual check of one row in one state. The keys in `exact` (those
 * signed copy rows drew, PRV-46) have their left edge and width compared
 * with no tolerance.
 */
export function compareRow(
  section: string,
  where: Where,
  ref: RowMeasure | null,
  site: RowMeasure | null,
  exact: ReadonlySet<string> = new Set()
): Failure[] {
  const out: Failure[] = [];
  const push = (
    property: string,
    expected: string | number,
    actual: string | number
  ) => out.push({ section, ...where, property, expected, actual });
  if (!ref) {
    if (site) push("drawn", "not drawn in this state", "visible");
    return out;
  }
  if (!site) {
    push("drawn", "visible", "missing");
    return out;
  }
  if (!within(ref.box[0], site.box[0], TOLERANCE.sectionX))
    push("box x", ref.box[0], site.box[0]);
  if (!within(ref.box[2], site.box[2], TOLERANCE.sectionWidth))
    push("box width", ref.box[2], site.box[2]);
  if (!within(ref.box[3], site.box[3], TOLERANCE.sectionHeight))
    push("box height", ref.box[3], site.box[3]);
  if (ref.copy !== site.copy)
    push("copy", JSON.stringify(ref.copy), JSON.stringify(site.copy));

  const siteKeys = new Map(site.keys.map((k) => [k.key, k]));
  // A frame row's anchor (`frame <id>`, withoutFrames) is compared on its
  // own (compareFrames) and only anchors the gap lines here.
  const anchor = (k: KeyMeasure) => k.key.startsWith("frame ");
  for (const b of ref.keys) {
    if (anchor(b)) continue;
    const s = siteKeys.get(b.key);
    if (!s) push(`key ${b.key}`, b.label || "present", "missing");
    else compareKey(push, b, s, exact.has(b.key));
  }
  const refKeys = new Set(ref.keys.map((k) => k.key));
  for (const s of site.keys)
    if (!anchor(s) && !refKeys.has(s.key))
      push(`key ${s.key}`, "none", s.label || "present");

  // Vertical gaps between each key element and the next, in board order.
  const ordered = [...ref.keys].sort(
    (a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0]
  );
  for (let i = 0; i + 1 < ordered.length; i++) {
    const a = ordered[i];
    const b = ordered[i + 1];
    const sa = siteKeys.get(a.key);
    const sb = siteKeys.get(b.key);
    if (!sa || !sb) continue;
    const g = b.box[1] - (a.box[1] + a.box[3]);
    const h = sb.box[1] - (sa.box[1] + sa.box[3]);
    if (!within(g, h, TOLERANCE.gap))
      push(`gap ${a.key} to ${b.key}`, round(g), round(h));
  }

  return out;
}

const round = (n: number) => Math.round(n * 100) / 100;

/**
 * Section order and the gaps between sections. `boardOrder` is every row
 * the board draws, in board order; only built rows are compared, and a gap
 * only between two built rows that are adjacent on the board.
 */
export function compareLayout(
  where: Where,
  boardOrder: string[],
  built: Set<string>,
  ref: Capture,
  site: Capture
): Failure[] {
  const out: Failure[] = [];
  const rows = boardOrder.filter(
    (id) => built.has(id) && site.rows[id] && ref.rows[id]
  );
  const siteOrder = [...rows].sort(
    (a, b) => site.rows[a]!.order - site.rows[b]!.order
  );
  if (rows.join() !== siteOrder.join()) {
    const at = rows.findIndex((id, i) => siteOrder[i] !== id);
    out.push({
      section: rows[at],
      ...where,
      property: "order",
      expected: rows.join(", "),
      actual: siteOrder.join(", "),
    });
  }
  for (let i = 0; i + 1 < boardOrder.length; i++) {
    const a = boardOrder[i];
    const b = boardOrder[i + 1];
    if (!built.has(a) || !built.has(b)) continue;
    const [ra, rb, sa, sb] = [
      ref.rows[a],
      ref.rows[b],
      site.rows[a],
      site.rows[b],
    ];
    if (!ra || !rb || !sa || !sb) continue;
    const g = rb.box[1] - (ra.box[1] + ra.box[3]);
    const h = sb.box[1] - (sa.box[1] + sa.box[3]);
    if (!within(g, h, TOLERANCE.gap))
      out.push({
        section: b,
        ...where,
        property: `gap after ${a}`,
        expected: round(g),
        actual: round(h),
      });
  }
  return out;
}

const motionKey = (m: Motion) => `${m.key}|${m.direction}`;

/** The board's motions for a row against the site's, as visible results. */
export function compareMotion(
  section: string,
  where: Where,
  ref: Motion[],
  site: Motion[]
): Failure[] {
  const out: Failure[] = [];
  const push = (
    property: string,
    expected: string | number,
    actual: string | number
  ) => out.push({ section, ...where, property, expected, actual });
  const left = [...site];
  const unmatched: Motion[] = [];
  for (const b of [...ref].sort((x, y) =>
    motionKey(x).localeCompare(motionKey(y))
  )) {
    const i = left.findIndex((s) => motionKey(s) === motionKey(b));
    if (i < 0) {
      unmatched.push(b);
      continue;
    }
    const [s] = left.splice(i, 1);
    if (
      b.duration > 0 &&
      !within(b.duration, s.duration, TOLERANCE.duration * b.duration)
    )
      push(
        `motion ${b.key} ${b.direction} duration`,
        `${b.duration}ms`,
        `${s.duration}ms`
      );
  }
  for (const b of unmatched) {
    const i = left.findIndex((s) => s.key === b.key);
    if (i >= 0) {
      const [s] = left.splice(i, 1);
      push(
        `motion ${b.key} direction`,
        `${b.name} ${b.direction}`,
        `${s.name} ${s.direction}`
      );
    } else {
      push(
        `motion ${b.key} ${b.name}`,
        `${b.direction} ${b.duration}ms`,
        "does not run"
      );
    }
  }
  for (const s of left)
    push(
      `motion ${s.key} ${s.name}`,
      "no motion",
      `${s.direction} ${s.duration}ms`
    );
  return out;
}

/**
 * Under reduced motion no animation may run at all, from load through every
 * step: each one is named on its own row, or on `owner` when it ran outside
 * every built row.
 */
export function compareReducedMotion(
  owner: string,
  where: Where,
  site: Motion[]
): Failure[] {
  return site.map((m) => ({
    section: m.row ?? owner,
    ...where,
    property: "reduced motion",
    expected: "no animation",
    actual: `${m.name} on ${m.row ? m.key : "the page"}`,
  }));
}

/** The board's motions that belong to a row. */
export const rowMotion = (motion: Motion[], row: Row) =>
  motion.filter((m) => m.row === row.id || (row.pageMotion && m.row === null));

const list = (v: (string | number)[]) =>
  v.length ? v.map(String).join(", ") : "nothing";
const quote = (s: string) =>
  JSON.stringify(s.length > 60 ? `${s.slice(0, 57)}...` : s);

/**
 * A control's visible result, against the state it starts from: whatever
 * its step changes on the board (the copy, the picture in view, the slide in
 * view, a strip's scroll and its direction, the pressed control) must change
 * on the site too, and a strip must scroll the same way.
 */
export function compareControl(
  section: string,
  where: Where,
  control: string,
  board: [RowMeasure | null | undefined, RowMeasure | null | undefined],
  site: [RowMeasure | null | undefined, RowMeasure | null | undefined]
): Failure[] {
  const out: Failure[] = [];
  const [b0, b1] = board;
  const [s0, s1] = site;
  if (!b0 || !b1) return out;
  const push = (property: string, expected: string, actual: string) =>
    out.push({ section, ...where, property, expected, actual });
  if (!s0 || !s1) {
    push("control", `${control} changes the section`, "the section is missing");
    return out;
  }
  if (b0.copy !== b1.copy && s0.copy === s1.copy)
    push(
      "control copy",
      `${control} changes the text`,
      `the text stays ${quote(s1.copy)}`
    );
  const aspects = [
    ["photos", "photo", "shows another photo"],
    ["slides", "plate", "shows another plate"],
    ["pressed", "pressed", "presses another control"],
  ] as const;
  for (const [key, name, does] of aspects) {
    const before = b0.shows[key];
    const after = b1.shows[key];
    if (before.join("|") === after.join("|")) continue;
    if (s0.shows[key].join("|") === s1.shows[key].join("|"))
      push(
        `control ${name}`,
        `${control} ${does} (board: ${list(before)} to ${list(after)})`,
        `it stays ${list(s1.shows[key])}`
      );
  }
  const moved = (a: number[], b: number[]) =>
    Math.sign(b.reduce((t, v) => t + v, 0) - a.reduce((t, v) => t + v, 0));
  const way = moved(b0.shows.scroll, b1.shows.scroll);
  if (way) {
    const siteWay = moved(s0.shows.scroll, s1.shows.scroll);
    const say = (n: number) =>
      n > 0 ? "scrolls forward" : n < 0 ? "scrolls back" : "does not scroll";
    if (siteWay !== way)
      push(
        "control scroll",
        `${control} ${say(way)} (board: ${list(b0.shows.scroll)} to ${list(b1.shows.scroll)})`,
        `it ${say(siteWay)} (${list(s0.shows.scroll)} to ${list(s1.shows.scroll)})`
      );
  }
  return out;
}

// --- frame rows (PRV-34) ----------------------------------------------------

type Box = [number, number, number, number];

/**
 * The frame rows in force for a section here: accepted, unexpired
 * deviations of property `frame` that name the section, state, width and
 * theme exactly. Their board value is a selector on the board, their built
 * value one on the site, each scoped to the section.
 */
export const frameRowsFor = (
  active: Deviation[],
  section: string,
  where: Where
) =>
  active.filter(
    (d) => d.property === "frame" && matchesWhere(d, section, where)
  );

/**
 * The deviations here that name a key by its number (a key, a gap between
 * keys, or a key's motion): frame rows renumber the keys, so a section and
 * state that has any of them takes no frame row (PRV-34 fix #7).
 */
export const keyRowsFor = (
  active: Deviation[],
  section: string,
  where: Where
) =>
  active.filter(
    (d) =>
      /^(key|motion) |^gap (?!after )/.test(d.property) &&
      matchesWhere(d, section, where)
  );

/**
 * Why a frame row is refused where it is signed (PRV-34 final round): the
 * row fails closed, and the section is compared as if it were not signed.
 */
export interface Refusal {
  expected: string;
  actual: string;
  /**
   * Lifted where every frame row of the section here folds nothing
   * (flatFrames, PRV-46): the refusal guards only what a fold could hide.
   */
  foldOnly?: boolean;
}

/**
 * The control refusal (PRV-34 final round, rule 1): a section and state a
 * control comparison starts from or ends in takes no frame row, unless no
 * frame there folds anything (PRV-46).
 */
export const controlRefusal = (actual: string): Refusal => ({
  expected: "a section and state no control is checked in",
  actual,
  foldOnly: true,
});

/**
 * Why a list frame row (PRV-46) cannot hold here, as refusals: in a state
 * held in flight its pairs would skip their comparison, and the board's
 * motion in its section cannot be bound to the frames, whose elements the
 * reference does not record for motion. Each refuses the row by name.
 */
export function listRefusals(
  label: string,
  inFlight: boolean,
  boardMotion: Motion[]
): Refusal[] {
  const out: Refusal[] = [];
  if (inFlight)
    out.push({
      expected: "a state not held in flight, where a list's frames are compared",
      actual: `${label} is held in flight`,
    });
  if (boardMotion.length)
    out.push({
      expected:
        "no board motion in a list frame row's section (its frames are not recorded for motion)",
      actual: boardMotion.map((m) => `${m.name} on ${m.key}`).join(", "),
    });
  return out;
}

/**
 * The keys signed copy rows drew in a section (PRV-46), by their names in
 * the board measure compared (`board`, after frame renames), whose left
 * edge and width compareRow compares exactly; and a failure naming each row
 * whose drawn text is not one such key, so it is never compared within a
 * tolerance.
 */
export function drawnKeys(
  section: string,
  where: Where,
  rendered: RenderedRecord[],
  board: RowMeasure | null,
  renames?: Map<string, string | null>
): { exact: Set<string>; failures: Failure[] } {
  const exact = new Set<string>();
  const failures: Failure[] = [];
  for (const r of rendered) {
    if (r.section !== section || !board) continue;
    const fail = (expected: string, actual: string) =>
      failures.push({
        section,
        ...where,
        property: `copy render ${r.id}`,
        expected,
        actual,
      });
    if (!r.key) {
      fail(
        `a key element holding just "${r.to}"`,
        "none: the element drawn is no key of its own (its edges cannot be compared exactly)"
      );
      continue;
    }
    const name = renames?.has(r.key) ? renames.get(r.key) : r.key;
    if (!name) {
      fail(`a key outside every frame holding "${r.to}"`, `${r.key} is inside a frame`);
      continue;
    }
    const k = board.keys.find((x) => x.key === name);
    const want = norm(r.to).slice(0, 40);
    if (!k || k.label !== want) {
      fail(
        `key ${name} reading ${JSON.stringify(want)}`,
        k ? `it reads ${JSON.stringify(k.label)}` : "no such key"
      );
      continue;
    }
    exact.add(name);
  }
  return { exact, failures };
}

/**
 * Whether every frame row of a section here folds nothing (PRV-46): each
 * matches one shown element on each side, the two boxes have exactly the
 * same height (the fold, site less board, is 0) and the same left edge, top
 * edge and width as compareFrames compares them, no control key is the
 * frame or inside it on either side, and the board's frame holds no key at
 * all and is no key but a frame key: nothing a control could change on the
 * board (a picture, a caption, a slide) is left out with it, which is what
 * the control refusal guards (PRV-34 rule 1). Every position is then compared as
 * measured, so the control refusal and the beside-key rule, which guard
 * what a fold could hide, do not apply; the rows still leave out what is
 * inside the frames. A fold of any size, a frame that does not resolve, a
 * control in a frame, or a board frame holding a key keeps both, exactly as
 * before.
 */
export function flatFrames(
  rows: Deviation[],
  ref: RowMeasure | null,
  still: RowMeasure | null,
  site: RowMeasure | null
): boolean {
  if (!rows.length || !ref || !still || !site) return false;
  const control = (k: string | null | undefined) =>
    !!k && k.startsWith("control:");
  return rows.every((d) => {
    const b = still.frames?.[d.id];
    const s = site.frames?.[d.id];
    if (!b || !s || b.count !== 1 || s.count !== 1 || s.of !== undefined)
      return false;
    if (b.hidden || s.hidden || !s.box) return false;
    // The board's box as resolveFrames takes it: its key's in the
    // reference, or a list's recorded frame.
    const board = b.key
      ? ref.keys.find((k) => k.key === b.key)?.box
      : b.listed !== undefined
        ? b.box
        : undefined;
    if (!board || board[3] !== s.box[3]) return false;
    if (![0, 1, 2].every((i) => within(board[i], s.box![i], TOLERANCE.key)))
      return false;
    // The board's frame is empty of keys: nothing in it can be what a
    // control changes.
    if ((b.inner ?? []).length || (b.key && !b.key.startsWith("frame:")))
      return false;
    return ![b.key, ...(b.inner ?? []), s.key, ...(s.inner ?? [])].some(
      control
    );
  });
}

/** A frame row resolved on both sides: one element each. */
export interface Frame {
  id: string;
  /** The board's element: its key in the reference, and that key's box. */
  boardKey: string | null;
  board: Box;
  /** The reference's keys inside it. */
  boardInner: string[];
  /** The site's element, its key (null when it is none) and the keys inside it. */
  siteKey: string | null;
  site: Box;
  siteInner: string[];
  /** The site element's page id, as finally measured. */
  siteEl?: number;
}

/**
 * Where the committed board's markup, measured without the canvas runtime,
 * differs from the reference's own measure of the row: the keys, in order,
 * with their labels, and the copy. Null when they agree, so the static
 * measure names the reference's elements.
 */
export function stillDiffers(
  ref: RowMeasure,
  still: RowMeasure
): string | null {
  const n = Math.max(ref.keys.length, still.keys.length);
  for (let i = 0; i < n; i++) {
    const a = ref.keys[i];
    const b = still.keys[i];
    if (a?.key !== b?.key || a?.label !== b?.label)
      return `key ${i}: ${a ? `${a.key} ${JSON.stringify(a.label)}` : "none"} in spec.json, ${b ? `${b.key} ${JSON.stringify(b.label)}` : "none"} in the markup`;
  }
  if (ref.copy !== still.copy) return "the copy differs from spec.json's";
  return null;
}

/**
 * Why a dark reference is not the light one recoloured (PRV-34 final round,
 * rule 4): its keys, labels, boxes and copy order must equal the light
 * reference's for the same state and width, or a frame row is refused in
 * the dark capture. Null when they are equal or the dark one is missing.
 */
export function themeDiffers(
  dark: RowMeasure | null,
  light: RowMeasure | null,
  lightKey: string
): string | null {
  if (!dark) return null;
  if (!light) return `no light reference ${lightKey}`;
  if (dark.keys.length !== light.keys.length)
    return `${dark.keys.length} keys dark, ${light.keys.length} light`;
  for (let i = 0; i < dark.keys.length; i++) {
    const d = dark.keys[i];
    const l = light.keys[i];
    if (
      d.key !== l.key ||
      d.label !== l.label ||
      d.box.some((n, j) => n !== l.box[j])
    )
      return `key ${i}: ${d.key} ${JSON.stringify(d.label)} at ${d.box.join(",")} dark, ${l.key} ${JSON.stringify(l.label)} at ${l.box.join(",")} light`;
  }
  if (dark.copy !== light.copy) return "the copy differs from the light one's";
  return null;
}

const elements = (n: number) =>
  n === 0 ? "no element" : n === 1 ? "1 element" : `${n} elements`;

/**
 * How one frame row's element stands to another's on the same page: the
 * same element, inside it, holding it, or with boxes that overlap at all
 * (PRV-34 final round, rule 3), each box moved by its row's place (`at`,
 * x and y) when the two are in different rows. Null when they are apart,
 * so each height difference is folded once.
 */
export function frameOverlap(
  a: FrameMeasure,
  b: FrameMeasure,
  aAt: [number, number] = [0, 0],
  bAt: [number, number] = [0, 0]
): string | null {
  if (a.el !== undefined && b.el !== undefined) {
    if (a.el === b.el) return "the same element as";
    if (a.path?.includes(b.el)) return "inside the element of";
    if (b.path?.includes(a.el)) return "holding the element of";
  }
  if (!a.box || !b.box) return null;
  const ax = aAt[0] + a.box[0];
  const ay = aAt[1] + a.box[1];
  const bx = bAt[0] + b.box[0];
  const by = bAt[1] + b.box[1];
  const w = Math.min(ax + a.box[2], bx + b.box[2]) - Math.max(ax, bx);
  const h = Math.min(ay + a.box[3], by + b.box[3]) - Math.max(ay, by);
  return w > 0 && h > 0 ? "a box overlapping the box of" : null;
}

/**
 * The frame rows whose elements overlap another section's on either page
 * (frameOverlap, page coordinates from each row's box): each pair is named
 * on the first row, by side, and the sections those rows are in are
 * compared without their frames.
 */
export function frameOverlaps(
  where: Where,
  entries: {
    section: string;
    id: string;
    site: FrameMeasure;
    siteAt: Box;
    board?: FrameMeasure;
    boardAt?: Box;
  }[]
): { failures: Failure[]; sections: Set<string> } {
  const failures: Failure[] = [];
  const sections = new Set<string>();
  const at = (b: Box): [number, number] => [b[0], b[1]];
  for (let i = 0; i < entries.length; i++)
    for (let j = i + 1; j < entries.length; j++) {
      const a = entries[i];
      const b = entries[j];
      if (a.section === b.section) continue;
      const sides: [string, string | null][] = [
        [
          "board",
          a.board && b.board && a.boardAt && b.boardAt
            ? frameOverlap(a.board, b.board, at(a.boardAt), at(b.boardAt))
            : null,
        ],
        ["built", frameOverlap(a.site, b.site, at(a.siteAt), at(b.siteAt))],
      ];
      for (const [side, how] of sides) {
        if (!how) continue;
        sections.add(a.section).add(b.section);
        failures.push({
          section: a.section,
          ...where,
          property: `frame ${a.id} ${side}`,
          expected:
            "an element no other frame row's element holds, is in or overlaps",
          actual: `${how} frame ${b.id} (${b.section})`,
        });
      }
    }
  return { failures, sections };
}

/**
 * A frame row the reference recorded the frames of (PRV-46) as one frame row
 * for each: `<id>.<n>`, with the index and count its site query takes.
 */
export function listFrameRows(
  d: Deviation,
  rec: FramedRecord
): { rows: Deviation[]; at: Map<string, { nth: number; of: number }> } {
  const at = new Map<string, { nth: number; of: number }>();
  const rows = rec.frames.map((_, i) => {
    const id = `${d.id}.${i + 1}`;
    at.set(id, { nth: i, of: rec.frames.length });
    return { ...d, id };
  });
  return { rows, at };
}

/**
 * Why a frame row cannot use the frames the reference recorded for it, or
 * null: the reference recorded them for another board value, so it is stale
 * until regenerated.
 */
export const listFrameProblem = (
  d: Deviation,
  rec: FramedRecord
): string | null =>
  rec.selector === d.board
    ? null
    : `${d.board} where the reference recorded ${rec.selector} (run boards:regen)`;

/**
 * The reference's row with the frames it recorded for a list frame row as
 * the board's own measure of them, in place of the committed markup's.
 */
export function listedStill(
  ref: RowMeasure,
  id: string,
  rec: FramedRecord
): RowMeasure {
  return {
    ...ref,
    frameCopy: rec.copy,
    frames: Object.fromEntries(
      rec.frames.map((f, i) => [
        `${id}.${i + 1}`,
        f.hidden
          ? { count: 1, hidden: true }
          : {
              count: 1,
              box: f.box,
              key: f.key,
              inner: f.inner,
              outer: f.outer,
              listed: rec.frames.length,
            },
      ])
    ),
  };
}

/**
 * The frame rows of a section here, resolved: each selector must match
 * exactly one element on its side, the board's must be a key element of the
 * reference, and the board's markup must be the one the reference measured
 * (`still`, the committed board measured without the runtime), in a state
 * that markup shows (`unproven` says why not), with every key inside the
 * frame in the markup inside it in the reference too, and no deviation here
 * naming a key by its number (`keyed`, keyRowsFor), and no other reason
 * to refuse it here (`refusals`). Every failure names the frame row. A section any frame row of which fails is
 * compared as if no frame row applied. Where every frame row here folds
 * nothing (flatFrames, PRV-46), the refusals marked `foldOnly` and the
 * beside-key rule do not apply.
 */
export function resolveFrames(
  section: string,
  where: Where,
  rows: Deviation[],
  ref: RowMeasure | null,
  still: RowMeasure | null,
  site: RowMeasure | null,
  unproven: string | null = null,
  keyed: Deviation[] = [],
  refusals: Refusal[] = []
): { frames: Frame[]; failures: Failure[] } {
  const failures: Failure[] = [];
  const frames: Frame[] = [];
  const push = (d: Deviation, side: string, expected: string, actual: string) =>
    failures.push({
      section,
      ...where,
      property: `frame ${d.id} ${side}`,
      expected,
      actual,
    });
  // A side without the section has no element for any frame row.
  const differs = !ref
    ? null
    : still
      ? stillDiffers(ref, still)
      : "the board does not draw the section";
  // No frame here folds anything (PRV-46): positions are compared as
  // measured, with nothing for these guards to guard.
  const flat = flatFrames(rows, ref, still, site);
  for (const d of rows) {
    const b = ref ? still?.frames?.[d.id] : undefined;
    const s = site?.frames?.[d.id];
    const bCount = b?.count ?? 0;
    const sCount = s?.count ?? 0;
    let ok = true;
    // A scenario the frame row is not made for: refused, by name.
    for (const r of refusals) {
      if (flat && r.foldOnly) continue;
      failures.push({
        section,
        ...where,
        property: `frame ${d.id}`,
        expected: r.expected,
        actual: r.actual,
      });
      ok = false;
    }
    // A key deviation names a key by its number, which a frame changes.
    for (const k of keyed) {
      failures.push({
        section,
        ...where,
        property: `frame ${d.id}`,
        expected: "no deviation naming a key by its number here",
        actual: `${k.id} (${k.property})`,
      });
      ok = false;
    }
    // The static markup stands for the reference only where the board
    // draws the section as committed: no state step, nothing hidden.
    if (unproven) {
      push(d, "board", "a state the committed markup shows", unproven);
      ok = false;
    }
    if (differs) {
      push(d, "board", "the committed markup spec.json measured", differs);
      ok = false;
    }
    if (bCount !== 1) {
      push(d, "board", `one element matching ${d.board}`, elements(bCount));
      ok = false;
    }
    if (s?.of !== undefined) {
      push(
        d,
        "built",
        `${s.of} elements matching ${d.built}, the frames the reference recorded`,
        elements(sCount)
      );
      ok = false;
    } else if (sCount !== 1) {
      push(d, "built", `one element matching ${d.built}`, elements(sCount));
      ok = false;
    }
    if (!ok) continue;
    // A hidden element is no frame: presence is part of the comparison.
    if (b!.hidden) {
      push(
        d,
        "board",
        `one shown element matching ${d.board}`,
        "a hidden element"
      );
      ok = false;
    }
    if (s!.hidden) {
      push(
        d,
        "built",
        `one shown element matching ${d.built}`,
        "a hidden element"
      );
      ok = false;
    }
    if (!ok) continue;
    // Each element is one frame row's: two rows on one element, one inside
    // another, or with boxes that overlap would take a height difference
    // out twice.
    for (const other of rows) {
      if (other === d) break;
      const ob = still?.frames?.[other.id];
      const os = site!.frames?.[other.id];
      const onBoard = ob && frameOverlap(b!, ob);
      const onSite = os && frameOverlap(s!, os);
      if (onBoard) {
        push(
          d,
          "board",
          "an element no other frame row's element holds, is in or overlaps",
          `${onBoard} frame ${other.id}`
        );
        ok = false;
      }
      if (onSite) {
        push(
          d,
          "built",
          "an element no other frame row's element holds, is in or overlaps",
          `${onSite} frame ${other.id}`
        );
        ok = false;
      }
    }
    if (!ok) continue;
    // A frame of a list is the reference's own element (PRV-46), which need
    // not be a key: its box is the one the reference recorded.
    const boardKey = b!.key
      ? ref!.keys.find((k) => k.key === b!.key)
      : b!.listed !== undefined && b!.box
        ? { key: null, box: b!.box }
        : null;
    if (!boardKey) {
      push(
        d,
        "board",
        "a key element, which the reference measures",
        `${d.board} matches no key element`
      );
      continue;
    }
    // What the markup holds inside the frame, the reference measured
    // inside it too.
    const outside = (b!.inner ?? []).find((k) => {
      const key = ref!.keys.find((x) => x.key === k);
      return !key || !encloses(boardKey.box, key.box);
    });
    if (outside) {
      push(
        d,
        "board",
        `the keys inside ${d.board} inside it in spec.json`,
        `${outside} is outside it`
      );
      continue;
    }
    // Only the frame's ancestors may span its height: a key beside it, or
    // around it without holding it, would have its own height change taken
    // for the frame's (PRV-34 final round, rule 2).
    const besideOn = (
      side: string,
      keys: KeyMeasure[],
      frame: Box,
      m: FrameMeasure
    ) => {
      const end = frame[1] + frame[3];
      const k = keys.find(
        (k) =>
          k.key !== m.key &&
          !(m.inner ?? []).includes(k.key) &&
          !(m.outer ?? []).includes(k.key) &&
          k.box[1] < end - CONTAIN &&
          k.box[1] + k.box[3] > frame[1] + CONTAIN
      );
      if (!k) return false;
      push(
        d,
        side,
        "no key across the frame's height but its ancestors",
        `${k.key} spans ${round(k.box[1])} to ${round(k.box[1] + k.box[3])}, the frame ${round(frame[1])} to ${round(end)}`
      );
      return true;
    };
    if (!flat) {
      const besideBoard = besideOn("board", ref!.keys, boardKey.box, {
        ...b!,
        key: boardKey.key,
      });
      const besideSite = besideOn("built", site!.keys, s!.box!, s!);
      if (besideBoard || besideSite) continue;
    }
    frames.push({
      id: d.id,
      boardKey: boardKey.key,
      board: boardKey.box,
      boardInner: b!.inner ?? [],
      siteKey: s!.key ?? null,
      ...(s!.el !== undefined ? { siteEl: s!.el } : {}),
      site: s!.box!,
      siteInner: s!.inner ?? [],
    });
  }
  return failures.length ? { frames: [], failures } : { frames, failures };
}

/**
 * The renaming of a row's keys once its frames are taken out: each frame's
 * own key becomes `frame <id>`, the keys inside it go (null), and every
 * other numbered key is renumbered within its category, in order.
 */
export function frameRenames(
  keys: string[],
  frames: { id: string; key: string | null; inner: string[] }[]
): Map<string, string | null> {
  const out = new Map<string, string | null>();
  for (const f of frames) {
    if (f.key) out.set(f.key, `frame ${f.id}`);
    for (const k of f.inner) out.set(k, null);
  }
  const count: Record<string, number> = {};
  for (const k of keys) {
    if (out.has(k)) continue;
    const m = /^([^:\s]+):\d+$/.exec(k);
    if (!m) continue;
    const i = (count[m[1]] = (count[m[1]] ?? -1) + 1);
    out.set(k, `${m[1]}:${i}`);
  }
  return out;
}

/** A frame's site box and its height difference (site less board). */
export interface Fold {
  frame: Box;
  delta: number;
}

/** Within half a pixel: measured boxes are rounded. */
const CONTAIN = 0.5;

/** Whether `box` encloses `inner` (the frame's own box encloses itself). */
const encloses = (box: Box, inner: Box) =>
  box[0] <= inner[0] + CONTAIN &&
  box[1] <= inner[1] + CONTAIN &&
  box[0] + box[2] >= inner[0] + inner[2] - CONTAIN &&
  box[1] + box[3] >= inner[1] + inner[3] - CONTAIN;

/**
 * A site box with every frame's height difference removed, for each frame
 * on its own: a box that encloses the frame (the frame itself, the section
 * and the containers it is in) is that much shorter; a box that starts at or
 * below the frame's end moves up by it, its height kept; any other box (one
 * above the frame, or beside it and past its end) is left as it is, so its
 * own height is still compared.
 */
export function foldBox(box: Box, folds: Fold[]): Box {
  const [x, , w] = box;
  let [, y, , h] = box;
  for (const f of folds) {
    const end = f.frame[1] + f.frame[3];
    if (encloses(box, f.frame)) h -= f.delta;
    else if (box[1] >= end - CONTAIN) y -= f.delta;
  }
  return [x, round(y), w, round(h)];
}

/** The folds of a row's frames, in the row's own coordinates. */
export const rowFolds = (frames: Frame[]): Fold[] =>
  frames.map((f) => ({ frame: f.site, delta: f.site[3] - f.board[3] }));

/**
 * A row measure with its frames taken out: the keys inside them go, the
 * rest are renamed (frameRenames), and the copy is the one measured without
 * the frames. Each frame stays as an anchor key, `frame <id>`, at its box
 * (`anchors`), so the gap lines to its neighbours are still compared; it is
 * compared on its own (compareFrames), not as a key. On the site side
 * (`folds`), every key's edges, the anchors' and the row's height have the
 * frames' height differences removed, and a key's aspect ratio is read from
 * its folded box.
 */
export function withoutFrames(
  m: RowMeasure,
  renames: Map<string, string | null>,
  copy: string,
  folds: Fold[] = [],
  anchors: { id: string; box: Box }[] = []
): RowMeasure {
  const keys: KeyMeasure[] = [];
  const fold = (box: Box) => (folds.length ? foldBox(box, folds) : box);
  for (const k of m.keys) {
    const name = renames.has(k.key) ? renames.get(k.key) : k.key;
    if (!name || name.startsWith("frame ")) continue;
    const box = fold(k.box);
    const ratio =
      k.ratio !== undefined && box[3] !== k.box[3] && box[3] > 0
        ? Math.round((box[2] / box[3]) * 10000) / 10000
        : k.ratio;
    keys.push({
      ...k,
      key: name,
      box,
      ...(ratio !== undefined ? { ratio } : {}),
    });
  }
  for (const a of anchors)
    keys.push({
      key: `frame ${a.id}`,
      label: "",
      box: fold(a.box),
      color: "",
      background: "",
      border: "",
      radius: "",
    });
  const [x, y, w, h] = m.box;
  // The row encloses its frames: in its own coordinates it starts at 0, 0.
  const height = folds.length ? foldBox([0, 0, w, h], folds)[3] : h;
  const out: RowMeasure = { ...m, box: [x, y, w, height], copy, keys };
  delete out.frames;
  delete out.frameCopy;
  delete out.keyEls;
  return out;
}

/**
 * A row's two measures, board and site, with its resolved frames taken out
 * (withoutFrames), and the renaming of each side's keys.
 */
export function framedRows(
  frames: Frame[],
  ref: RowMeasure,
  still: RowMeasure,
  site: RowMeasure
) {
  const boardNames = frameRenames(
    ref.keys.map((k) => k.key),
    frames.map((f) => ({ id: f.id, key: f.boardKey, inner: f.boardInner }))
  );
  const siteNames = frameRenames(
    site.keys.map((k) => k.key),
    frames.map((f) => ({ id: f.id, key: f.siteKey, inner: f.siteInner }))
  );
  return {
    board: withoutFrames(
      ref,
      boardNames,
      still.frameCopy ?? ref.copy,
      [],
      frames.map((f) => ({ id: f.id, box: f.board }))
    ),
    site: withoutFrames(
      site,
      siteNames,
      site.frameCopy ?? site.copy,
      rowFolds(frames),
      frames.map((f) => ({ id: f.id, box: f.site }))
    ),
    boardNames,
    siteNames,
  };
}

/**
 * The site's motion without what plays inside a frame's element, as
 * finally measured (`held`, page ids; Motion.in).
 */
export const outsideFrames = (motion: Motion[], held: number[]): Motion[] =>
  motion.filter((m) => !m.in?.some((id) => held.includes(id)));

/**
 * The board's motion for a row with its frames taken out: each record is
 * renamed, and those on the keys inside a frame go.
 */
export const framedMotion = (
  motion: Motion[],
  renames: Map<string, string | null>
): Motion[] =>
  motion.flatMap((m) => {
    if (!renames.has(m.key)) return [m];
    const key = renames.get(m.key);
    return key ? [{ ...m, key }] : [];
  });

/**
 * The site's motion for a row with its frames taken out (PRV-34 final
 * round, rule 5). A record whose element is inside a frame's element as
 * finally measured (`held`, Motion.in) goes. Every other record on a key is
 * bound by element (Motion.at) to a key the row finally measured
 * (`keyEls`), then renamed; one that binds to no key, or to a key the frame
 * rows take out, is an unbound motion failure and never keeps a name that
 * a renumbered key may now have.
 */
export function boundMotion(
  section: string,
  where: Where,
  motion: Motion[],
  renames: Map<string, string | null>,
  held: number[],
  keyEls: Record<string, number>
): { motion: Motion[]; failures: Failure[] } {
  const out: Motion[] = [];
  const failures: Failure[] = [];
  for (const m of outsideFrames(motion, held)) {
    const rest = { ...m };
    delete rest.in;
    delete rest.at;
    if (m.key === "row" || m.key === "page") {
      out.push(rest);
      continue;
    }
    const bound =
      m.at === undefined
        ? undefined
        : Object.keys(keyEls).find((k) => keyEls[k] === m.at);
    const key =
      bound === undefined
        ? null
        : renames.has(bound)
          ? renames.get(bound)!
          : bound;
    if (key) {
      out.push({ ...rest, key });
      continue;
    }
    failures.push({
      section,
      ...where,
      property: `motion ${m.key} ${m.name} unbound`,
      expected: "a key the frame rows leave, by element",
      actual:
        bound === undefined
          ? `${m.direction} on an element no key is now`
          : `${m.direction} on ${bound}, taken out with a frame`,
    });
  }
  return { motion: out, failures };
}

/**
 * Each frame on its own: left edge, top edge and width, within a key's
 * tolerance. Its top edge has the height of any frame above it removed; its
 * height may differ.
 */
export function compareFrames(
  section: string,
  where: Where,
  frames: Frame[]
): Failure[] {
  const out: Failure[] = [];
  const folds = rowFolds(frames);
  for (const f of frames) {
    const site: Box = [
      f.site[0],
      foldBox(f.site, folds)[1],
      f.site[2],
      f.site[3],
    ];
    (["x", "y", "width"] as const).forEach((axis) => {
      const i = axis === "x" ? 0 : axis === "y" ? 1 : 2;
      if (!within(f.board[i], site[i], TOLERANCE.key))
        out.push({
          section,
          ...where,
          property: `frame ${f.id} ${axis}`,
          expected: f.board[i],
          actual: site[i],
        });
    });
  }
  return out;
}

/**
 * The site capture with the frames' height differences removed from every
 * row's box (page coordinates), for the gap lines between sections: a row
 * after a frame moves up, the frame's section and the rows that hold it
 * (`holders`, by default the section alone) are shorter, and a gap keeps an
 * endpoint above a frame's end as it is.
 */
export function foldCapture(
  capture: Capture,
  framed: {
    row: string;
    frames?: Frame[];
    folds?: Fold[];
    holders?: string[];
  }[]
): Capture {
  const folds = framed.flatMap(({ row, frames, folds, holders }) => {
    const at = capture.rows[row];
    if (!at) return [];
    return [...rowFolds(frames ?? []), ...(folds ?? [])].map((f) => ({
      end: at.box[1] + f.frame[1] + f.frame[3],
      delta: f.delta,
      holders: holders ?? [row],
    }));
  });
  if (!folds.length) return capture;
  // Only the frame's own section and the rows that hold it are shorter
  // (PRV-34 final round, rule 2); a row that starts at or below its end
  // moves up; any other row is left as it is.
  const fold = (id: string, box: Box): Box => {
    const [x, , w] = box;
    let [, y, , h] = box;
    for (const f of folds) {
      if (f.holders.includes(id)) h -= f.delta;
      else if (box[1] >= f.end - CONTAIN) y -= f.delta;
    }
    return [x, round(y), w, round(h)];
  };
  return {
    ...capture,
    rows: Object.fromEntries(
      Object.entries(capture.rows).map(([id, r]) => [
        id,
        r ? { ...r, box: fold(id, r.box) } : r,
      ])
    ),
  };
}

// --- rows deviations (PRV-35) -----------------------------------------------

/**
 * The `rows` deviations in force for a section here: accepted, unexpired
 * deviations of property `rows` or `rows-capped` (resolveCapped) that name
 * the section, state, width and theme exactly. Their board value is a row
 * selector on the board, their built value one on the site, each scoped to
 * the section.
 */
export const listRowsFor = (
  active: Deviation[],
  section: string,
  where: Where
) =>
  active.filter(
    (d) =>
      (d.property === "rows" || d.property === "rows-capped") &&
      matchesWhere(d, section, where)
  );

/**
 * Each post a board's own data links to, by title as a key's label reads
 * it (its first 40 characters): the board's script holds its list rows as
 * objects with a `title` and an `href` (the blog boards' `posts`). A label
 * two titles share maps to both hrefs.
 */
export function boardTitles(html: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const str = (o: string, field: string) => {
    const m = new RegExp(`"${field}"\\s*:\\s*("(?:[^"\\\\]|\\\\.)*")`).exec(o);
    return m ? (JSON.parse(m[1]) as string) : null;
  };
  for (const [o] of html.matchAll(/\{[^{}]*\}/g)) {
    const title = str(o, "title");
    const href = str(o, "href");
    if (title === null || href === null) continue;
    // As a key's label reads it: the first 40 characters (inpage.js).
    const label = norm(title).slice(0, 40);
    out.set(label, [...(out.get(label) ?? []), href]);
  }
  return out;
}

/** A post's path on the site: /blog/<slug>. */
const POST = /^\/blog\/[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** A list's count line: "N posts", or "n of N posts" while filtered. */
const COUNT = /^(\d+) posts$|^(\d+) of (\d+) posts$/;

/** The vertical extent of a set of boxes, with their left and right edges. */
const extent = (boxes: Box[]): Box | null => {
  if (!boxes.length) return null;
  const x = Math.min(...boxes.map((b) => b[0]));
  const y = Math.min(...boxes.map((b) => b[1]));
  const r = Math.max(...boxes.map((b) => b[0] + b[2]));
  const bottom = Math.max(...boxes.map((b) => b[1] + b[3]));
  return [round(x), round(y), round(r - x), round(bottom - y)];
};

/** A row's key elements by role: category and place in the row, `text 2`. */
const rolesOf = (keys: KeyMeasure[]): Map<string, KeyMeasure> => {
  const out = new Map<string, KeyMeasure>();
  const count: Record<string, number> = {};
  for (const k of keys) {
    const cat = k.key.split(":")[0];
    count[cat] = (count[cat] ?? 0) + 1;
    out.set(`${cat} ${count[cat]}`, k);
  }
  return out;
};

/**
 * Each role's top, less the bottom of the role above it in its column (the
 * nearest role that ends at or above its top and shares some of its width),
 * or less the row's top where none is: the spacing a wrapped line above it
 * keeps.
 */
const spacings = (roles: Map<string, KeyMeasure>, top: number) => {
  const out = new Map<string, { above: string | null; space: number }>();
  for (const [name, k] of roles) {
    let above: [string, KeyMeasure] | null = null;
    for (const [other, o] of roles) {
      if (other === name) continue;
      const end = o.box[1] + o.box[3];
      const shares =
        o.box[0] < k.box[0] + k.box[2] && k.box[0] < o.box[0] + o.box[2];
      if (!shares || end > k.box[1] + CONTAIN) continue;
      if (!above || end > above[1].box[1] + above[1].box[3]) above = [other, o];
    }
    out.set(name, {
      above: above ? above[0] : null,
      space: round(
        k.box[1] - (above ? above[1].box[1] + above[1].box[3] : top)
      ),
    });
  }
  return out;
};

/** A `rows` deviation applied to a section here (resolveRows). */
export interface Listed {
  /** The site's row with its extra rows taken out (withoutFrames). */
  site: RowMeasure;
  /** Each extra row's band plus one board row gap, in row coordinates. */
  folds: Fold[];
  siteNames: Map<string, string | null>;
  /** The extra rows' elements, by page id, whose motion is left out. */
  held: number[];
}

/**
 * The post a board's data links to (PRV-35): its path, without a trailing
 * slash, or null for a fragment, an address on another site or one that
 * does not resolve.
 */
const postPath = (href: string): string | null => {
  const raw = href.trim();
  if (!raw || raw.startsWith("#")) return null;
  try {
    const url = new URL(raw, "http://board.invalid/");
    if (url.origin !== "http://board.invalid") return null;
    return url.pathname.replace(/\/+$/, "") || "/";
  } catch {
    return null;
  }
};

/**
 * A `rows` deviation in a section here (PRV-35).
 *
 * The board's post rows are the reference's title links (a control inside
 * a heading with its label), each resolved through the board's own data
 * (`titles`, boardTitles) to the post it links to; that data, every post
 * under every filter, is the board's inventory. The board selector must
 * match the board's post-row template in the committed board (`still`,
 * measured with it): each match is an element the board repeats for each
 * post (an sc-for's child) holding one title link, and together they hold
 * every key between their first top and last bottom. The site's rows are the rows its built selector matches, each
 * with one title link naming a post on the site (never a fragment, this
 * page or another site). Each side's rows must resolve, once each; every
 * board row must have its built row, in the board's order.
 *
 * A built row whose post the board does not draw here is an extra row. It
 * must be a post of the site's content (`posts`, each `/blog/<slug>`: never
 * the page itself, an alias of the list or any other path) outside the
 * board's inventory, and look like a board row:
 * its own left edge and width as the drawn row's, exactly the roles of a
 * board row here, each role's type, colour and the edges the board's rows
 * hold for it (its left and right edges, and, where only the right one is
 * held, its rendered text's right edge), the spacing between roles, the
 * board's row gap to its neighbours. It is then taken out of the site's row, and every edge below
 * it moves up by its band plus one board row gap.
 *
 * The count line, where the reference has one, is the site's one count
 * line outside its rows (RowMeasure.listCounts): its visible text must
 * count the rows shown and, filtered, the `total` (the rows of the list's
 * default state measured in this run); its box keeps the board's right
 * edge, its text sits in it as the board template's does (at its right
 * edge, its left, or centred), and it then reads as the board's. Any failure but an extra
 * row's own look leaves the section compared as if nothing were signed.
 *
 * A `rows-capped` deviation is resolved by resolveCapped instead.
 */
export function resolveRows(
  section: string,
  where: Where,
  d: Deviation,
  ref: RowMeasure | null,
  titles: Map<string, string[]>,
  still: RowMeasure | null,
  site: RowMeasure | null,
  total: number | null,
  posts: Set<string> = new Set(),
  tokens: Record<string, string> = {}
): { listed: Listed | null; failures: Failure[] } {
  if (d.property === "rows-capped")
    return resolveCapped(section, where, d, ref, still, site, tokens);
  const failures: Failure[] = [];
  const fail = (
    what: string,
    expected: string | number,
    actual: string | number
  ) =>
    failures.push({
      section,
      ...where,
      property: `rows ${d.id}${what ? ` ${what}` : ""}`,
      expected,
      actual,
    });
  if (!ref) fail("board", "the section on the board", "not drawn here");
  if (!site) fail("built", "the section on the site", "missing");
  if (!ref || !site) return { listed: null, failures };

  // The board's inventory: every post its data links to.
  const inventory = new Set(
    [...titles.values()].flat().flatMap((h) => {
      const p = postPath(h);
      return p === null ? [] : [p];
    })
  );
  // The board selector, on the committed board: its post-row template,
  // the element the board repeats for each post, with one title link.
  const drawn = still?.lists?.[d.id] ?? [];
  if (!drawn.length)
    fail(
      "board",
      `post rows matching ${d.board} in the committed board`,
      "none"
    );
  drawn.forEach((r, i) => {
    if (!r.repeated)
      fail(
        "board",
        `post rows matching ${d.board}, each one the board repeats`,
        `match ${i + 1} is not repeated`
      );
    else if (r.titles !== 1)
      fail(
        "board",
        `post rows matching ${d.board}, one title link in each`,
        `match ${i + 1} holds ${r.titles}`
      );
  });
  const span = extent(drawn.map((r) => r.box));
  if (still && span) {
    const held = new Set(drawn.flatMap((r) => r.keys));
    const loose = still.keys.filter((k) => {
      if (held.has(k.key)) return false;
      const cx = k.box[0] + k.box[2] / 2;
      const cy = k.box[1] + k.box[3] / 2;
      return (
        cx >= span[0] &&
        cx <= span[0] + span[2] &&
        cy >= span[1] &&
        cy <= span[1] + span[3]
      );
    });
    if (loose.length)
      fail(
        "board",
        `post rows matching ${d.board} that hold every key between them`,
        `${loose.map((k) => k.key).join(", ")} outside them`
      );
  }

  // The board's rows: its title links, in order, each through its data.
  const headings = ref.keys.filter((k) => k.key.startsWith("heading:"));
  const anchors = ref.keys.filter(
    (k) =>
      k.key.startsWith("control:") &&
      headings.some(
        (h) =>
          h.label === k.label &&
          encloses(h.box, [
            k.box[0] + k.box[2] / 2,
            k.box[1] + k.box[3] / 2,
            0,
            0,
          ])
      )
  );
  if (!anchors.length)
    fail("board", "post rows (title links) in the reference", "none");
  const boardIds: string[] = [];
  for (const a of anchors) {
    const hrefs = titles.get(a.label) ?? [];
    const post = hrefs.length === 1 ? postPath(hrefs[0]) : null;
    if (hrefs.length !== 1)
      fail(
        "board",
        "a title the board's data links to one post",
        `${quote(a.label)} ${hrefs.length ? `links ${hrefs.length} posts` : "is not in the board's data"}`
      );
    else if (post === null)
      fail(
        "board",
        "a title the board's data links to one post",
        `${quote(a.label)} links ${quote(hrefs[0])}, no post`
      );
    else if (boardIds.includes(post))
      fail("board", "each post once", `${post} twice`);
    else boardIds.push(post);
  }
  const rows = site.lists?.[d.id] ?? [];
  if (!rows.length) fail("built", `a row matching ${d.built}`, "none");
  const siteIds: string[] = [];
  rows.forEach((r, i) => {
    if (r.href === null || r.titles !== 1)
      fail(
        "built",
        "one title link on every row",
        `row ${i + 1} ${r.href === null ? "links nothing" : `holds ${r.titles}`}`
      );
    else if (r.post === null)
      fail(
        "built",
        "a title link to a post on every row",
        `row ${i + 1} links ${quote(r.href)}, ${r.why ?? "no post"}`
      );
    else if (siteIds.includes(r.post))
      fail("built", "each post once", `${r.post} twice`);
    else siteIds.push(r.post);
  });
  if (failures.length) return { listed: null, failures };
  for (const id of boardIds)
    if (!siteIds.includes(id))
      fail("", `${id}, as on the board`, "no built row");
  const order = boardIds.filter((id) => siteIds.includes(id));
  const built = siteIds.filter((id) => boardIds.includes(id));
  if (order.join(" ") !== built.join(" "))
    fail("order", order.join(", "), built.join(", "));
  // An extra row is a post the board does not hold at all: one its data
  // holds is drawn under another state, and is compared as it is.
  const extras = rows.filter((r) => !boardIds.includes(r.post!));
  for (const r of extras)
    if (!POST.test(r.post!) || !posts.has(r.post!))
      fail(
        `extra ${r.post}`,
        "a post of the site's content, /blog/<slug>",
        "no post"
      );
    else if (inventory.has(r.post!))
      fail(
        `extra ${r.post}`,
        "a post the board's data does not hold",
        "a post the board draws in another state"
      );
  if (failures.length) return { listed: null, failures };

  const matched = rows.filter((r) => boardIds.includes(r.post!));
  const siteNames = frameRenames(
    site.keys.map((k) => k.key),
    extras.map((r) => ({ id: r.post!, key: null, inner: r.keys }))
  );
  const siteKey = new Map(site.keys.map((k) => [k.key, k]));
  const refKey = new Map(ref.keys.map((k) => [k.key, k]));
  const stillKey = new Map((still?.keys ?? []).map((k) => [k.key, k]));
  const siteKeys = (r: ListRowMeasure) =>
    r.keys.flatMap((k) => (siteKey.has(k) ? [siteKey.get(k)!] : []));
  // Each matched row's keys on the board: the reference's keys under the
  // names its site keys take once the extra rows are out.
  const boardKeys = (r: ListRowMeasure) =>
    r.keys.flatMap((k) => {
      const name = siteNames.get(k) ?? k;
      return refKey.has(name) ? [refKey.get(name)!] : [];
    });
  const bands = matched.map((r) => extent(boardKeys(r).map((k) => k.box)));
  if (matched.length < 2 || !bands[0] || !bands[1]) {
    fail(
      "gap",
      "two board rows or more, for the board's row gap",
      matched.length
    );
    return { listed: null, failures };
  }
  const gap = round(bands[1][1] - (bands[0][1] + bands[0][3]));

  // The count line: the one outside the rows, by its visible text.
  let count: {
    mark: number;
    key: string;
    label: string;
    box: Box;
  } | null = null;
  // On the board, a key of no post row: a title may read like a count.
  const inRows = new Set(matched.flatMap((m) => boardKeys(m)));
  const refCounts = ref.keys.filter(
    (k) => !inRows.has(k) && COUNT.test(k.label)
  );
  const counts = site.listCounts ?? [];
  if (refCounts.length > 1)
    fail("board", "one count line", `${refCounts.length} count lines`);
  const refCount = refCounts.length === 1 ? refCounts[0] : null;
  if (refCount) {
    const m = COUNT.exec(refCount.label)!;
    const expected =
      m[1] !== undefined
        ? `${rows.length} posts`
        : total === null
          ? null
          : `${rows.length} of ${total} posts`;
    const c = counts[0];
    if (counts.length !== 1)
      fail(
        "count",
        `one count line, like ${quote(refCount.label)}`,
        `${counts.length} count lines`
      );
    else if (expected === null)
      fail(
        "count",
        "the total, from the list's default state in this run",
        "not measured"
      );
    else if (c.text !== expected) fail("count", expected, c.text);
    else if (c.label !== null && norm(c.label) !== c.text)
      fail("count label", c.text, norm(c.label));
    else if (c.key === null)
      fail("count", "a count line that is a key", "none");
    else {
      const right = refCount.box[0] + refCount.box[2];
      const at = c.box[0] + c.box[2];
      // Its text sits in its box as the board's template's does: ending at
      // its right edge, starting at its left, or else centred.
      const tb = stillKey.get(refCount.key)?.box;
      const tt = still?.keyText?.[refCount.key];
      const anchor =
        !tb || !tt
          ? null
          : within(tt[0] + tt[2], tb[0] + tb[2], TOLERANCE.key)
            ? "right edge"
            : within(tt[0], tb[0], TOLERANCE.key)
              ? "x"
              : "centre";
      const edgeOf = (b: Box) =>
        anchor === "right edge"
          ? b[0] + b[2]
          : anchor === "x"
            ? b[0]
            : b[0] + b[2] / 2;
      const want = edgeOf(refCount.box);
      const got = c.textBox ? edgeOf(c.textBox) : null;
      if (!within(right, at, TOLERANCE.key))
        fail("count right edge", round(right), round(at));
      else if (anchor === null)
        fail(
          "count",
          "the count line's text in the committed board",
          "not measured"
        );
      else if (got === null || !within(want, got, TOLERANCE.key))
        fail(
          `count text ${anchor}`,
          round(want),
          got === null ? "no text" : round(got)
        );
      else {
        const k = siteKey.get(c.key)!;
        count = {
          mark: c.mark,
          key: c.key,
          label: refCount.label,
          box: [refCount.box[0], k.box[1], refCount.box[2], k.box[3]],
        };
      }
    }
  }

  // Each extra row against a board row of the same roles.
  const folds: Fold[] = [];
  const siteBands = rows.map((r) => extent(siteKeys(r).map((k) => k.box)));
  const sig = (m: Map<string, KeyMeasure>) => [...m.keys()].sort().join("|");
  const candidates = matched.map((m) => rolesOf(boardKeys(m)));
  // The board's drawn rows by post, each with its roles' keys in the still.
  const drawnRoles = drawn.map((r) => ({
    r,
    roles: rolesOf(
      r.keys.flatMap((k) => (stillKey.has(k) ? [stillKey.get(k)!] : []))
    ),
  }));
  // The right edge of a role's rendered text on the board: in the drawn row
  // of the reference's post, else the first drawn row that has the role.
  const boardTextRight = (post: string, role: string): number | null => {
    const order = [
      ...drawnRoles.filter((x) => x.r.post === post),
      ...drawnRoles.filter((x) => x.r.post !== post),
    ];
    for (const { roles } of order) {
      const k = roles.get(role);
      const t = k ? still?.keyText?.[k.key] : undefined;
      if (t) return round(t[0] + t[2]);
    }
    return null;
  };
  for (const r of extras) {
    const at = rows.indexOf(r);
    const band = siteBands[at];
    const name = (what: string) => `extra ${r.post}${what ? ` ${what}` : ""}`;
    if (!band) {
      fail(name(""), "key elements, as a board row has", "none");
      continue;
    }
    // Its band and the board's row gap above it (below it, for a first
    // row): what follows moves up by both.
    folds.push({
      frame: [
        band[0],
        at > 0 ? band[1] - gap : band[1],
        band[2],
        band[3] + gap,
      ],
      delta: band[3] + gap,
    });
    const roles = rolesOf(siteKeys(r));
    // A board row of exactly its roles; failing one, the closest, and
    // every role it has that no board row here has is reported.
    const exact = candidates.findIndex((c) => sig(c) === sig(roles));
    const shared = (c: Map<string, KeyMeasure>) =>
      [...roles.keys()].filter((x) => c.has(x)).length * 2 -
      [...c.keys()].length;
    const index =
      exact >= 0
        ? exact
        : candidates.reduce(
            (best, c, i) => (shared(c) > shared(candidates[best]) ? i : best),
            0
          );
    const reference = candidates[index];
    const refPost = matched[index].post!;
    if (exact < 0)
      for (const [role, k] of roles)
        if (!reference.has(role))
          fail(
            name(role),
            "only roles a board row here has",
            `a ${role} ${quote(k.label)}`
          );
    // Its own box against the drawn row's: the row's left edge and width.
    const drawnRow = drawn.find((x) => x.post === refPost) ?? drawn[0] ?? null;
    if (!drawnRow) fail(name(""), "a drawn row on the board", "none");
    else {
      if (!within(drawnRow.box[0], r.box[0], TOLERANCE.key))
        fail(name("x"), drawnRow.box[0], r.box[0]);
      if (!within(drawnRow.box[2], r.box[2], TOLERANCE.key))
        fail(name("width"), drawnRow.box[2], r.box[2]);
    }
    const refBand = extent([...reference.values()].map((k) => k.box))!;
    // The edges the board's rows hold for each role: its left edge, its
    // right edge, and where only the right one is held (a right-aligned
    // label of any length), its rendered text's right edge too; where
    // neither is held, its left edge as the reference row's.
    const held = (role: string) => {
      const keep = candidates.flatMap((c) =>
        c.has(role) ? [c.get(role)!] : []
      );
      const same = (at: (k: KeyMeasure) => number) =>
        keep.every((k) => within(at(k), at(keep[0]), TOLERANCE.key));
      const left = same((k) => k.box[0]);
      const right = same((k) => k.box[0] + k.box[2]);
      // Neither held: the left edge, as against the reference row.
      return { left: left || !right, right, text: right && !left };
    };
    const refSpace = spacings(reference, refBand[1]);
    const space = spacings(roles, band[1]);
    for (const [role, b] of reference) {
      const s = roles.get(role);
      if (!s) {
        fail(
          name(role),
          `a ${role}, as the board row's ${quote(b.label)}`,
          "none"
        );
        continue;
      }
      const e = held(role);
      if (e.left && !within(b.box[0], s.box[0], TOLERANCE.key))
        fail(name(`${role} x`), round(b.box[0]), round(s.box[0]));
      if (
        e.right &&
        !within(b.box[0] + b.box[2], s.box[0] + s.box[2], TOLERANCE.key)
      )
        fail(
          name(`${role} right edge`),
          round(b.box[0] + b.box[2]),
          round(s.box[0] + s.box[2])
        );
      if (e.text) {
        // Where its rendered text ends, on both sides.
        const want = boardTextRight(refPost, role);
        const t = site.keyText?.[s.key];
        const got = t ? round(t[0] + t[2]) : null;
        if (want === null || got === null || !within(want, got, TOLERANCE.key))
          fail(
            name(`${role} text right edge`),
            want ?? "no text on the board",
            got ?? "no text"
          );
      }
      if (b.color !== s.color) fail(name(`${role} color`), b.color, s.color);
      if (b.type && s.type) {
        if (b.type.family !== s.type.family)
          fail(name(`${role} font-family`), b.type.family, s.type.family);
        if (b.type.size !== s.type.size)
          fail(name(`${role} font-size`), b.type.size, s.type.size);
        if (b.type.weight !== s.type.weight)
          fail(name(`${role} font-weight`), b.type.weight, s.type.weight);
      }
      const want = refSpace.get(role)!;
      const got = space.get(role)!;
      if (
        want.above === got.above &&
        !within(want.space, got.space, TOLERANCE.key)
      )
        fail(
          name(`${role} spacing`),
          `${want.space} below ${want.above ?? "the row's top"}`,
          got.space
        );
      else if (
        want.above !== got.above &&
        (!want.above || roles.has(want.above))
      )
        fail(
          name(`${role} spacing`),
          `below ${want.above ?? "the row's top"}`,
          `below ${got.above ?? "the row's top"}`
        );
    }
    const prev = siteBands[at - 1];
    const next = siteBands[at + 1];
    if (prev && !within(gap, band[1] - (prev[1] + prev[3]), TOLERANCE.gap))
      fail(name("gap above"), gap, round(band[1] - (prev[1] + prev[3])));
    if (next && !within(gap, next[1] - (band[1] + band[3]), TOLERANCE.gap))
      fail(name("gap below"), gap, round(next[1] - (band[1] + band[3])));
  }

  // The site's row without its extra rows: the copy rebuilt from its
  // markers, the count line read as the board's, every edge folded.
  const keep = new Set(matched.map((r) => r.mark));
  let copy = (site.listCopy ?? site.copy)
    .replace(/\u0001(\d+)\u0001/g, (_, n: string) => {
      const r = rows.find((x) => x.mark === Number(n));
      return r && keep.has(r.mark) ? r.copy : "";
    })
    .replace(/\u0002(\d+)\u0002/g, (_, n: string) => {
      if (count && count.mark === Number(n)) return count.label;
      return counts.find((c) => c.mark === Number(n))?.text ?? "";
    });
  copy = copy.replace(/\s+/g, " ").trim();
  let keys = site.keys;
  if (count) {
    const c = count;
    keys = keys.map((k) =>
      k.key === c.key ? { ...k, label: c.label, box: c.box } : k
    );
  }
  const out = withoutFrames({ ...site, keys }, siteNames, copy, folds);
  delete out.lists;
  delete out.listCounts;
  delete out.keyText;
  delete out.keyStyle;
  delete out.keyGlyph;
  delete out.listCopy;
  return {
    listed: { site: out, folds, siteNames, held: extras.map((r) => r.el) },
    failures,
  };
}

// --- rows-capped deviations (PRV-12, D18b) -----------------------------------

/** The text either side of a count label's one number, or null. */
const countParts = (label: string): [string, string] | null => {
  const runs = label.match(/\d+/g);
  if (!runs || runs.length !== 1) return null;
  const at = label.search(/\d/);
  return [label.slice(0, at), label.slice(at + runs[0].length)];
};

/** Whether `label` reads as the board's count label `board` but for its number. */
const countReads = (board: string, label: string): boolean => {
  const parts = countParts(board);
  if (!parts) return false;
  const [before, after] = parts;
  if (label.length <= before.length + after.length) return false;
  if (!label.startsWith(before) || !label.endsWith(after)) return false;
  return /^\d+$/.test(label.slice(before.length, label.length - after.length));
};

/** The fields inpage.js styleOf writes: the key's own, then every element's. */
const STYLE_OWN = [
  "word-spacing",
  "letter-spacing",
  "text-transform",
  "text-align",
  "text-indent",
  "white-space",
  "font-variant-numeric",
  "font-feature-settings",
  "font-kerning",
  "direction",
];
const STYLE_ALL = [
  "display",
  "position",
  "top",
  "right",
  "bottom",
  "left",
  "transform",
  "opacity",
  "filter",
  "text-shadow",
  "text-decoration-line",
  "vertical-align",
  "padding-left",
  "padding-right",
  "padding-top",
  "padding-bottom",
  "margin-left",
  "margin-right",
];

/** The first field in which two key styles differ, as `[board, site]`. */
function styleDiff(board: string, site: string): [string, string] {
  const b = board.split("\u001e");
  const s = site.split("\u001e");
  if (b.length !== s.length)
    return [`${b.length} elements in it`, `${s.length}`];
  for (let i = 0; i < b.length; i++) {
    const names = i === 0 ? [...STYLE_OWN, ...STYLE_ALL] : STYLE_ALL;
    const bf = b[i].split("\u001f");
    const sf = s[i].split("\u001f");
    for (let k = 0; k < names.length; k++)
      if (bf[k] !== sf[k])
        return [
          `${i ? `inside ${i}: ` : ""}${names[k]} ${bf[k]}`,
          `${names[k]} ${sf[k]}`,
        ];
  }
  return [board, site];
}

/** The widths and sides of a border string as `border()` in inpage.js writes it. */
const borderSides = (border: string): string[] =>
  border.includes(" / ")
    ? border.split(" / ")
    : [border, border, border, border];

const sideWidth = (side: string): number =>
  side === "none" ? 0 : parseFloat(side) || 0;

/**
 * A board row's border as the board declares it: the committed board is
 * measured without the runtime, so a side drawn in a runtime colour
 * (`var(--rule)`) measures as none. Each such side in the row's inline style
 * is read with the colour the reference recorded for the theme. `unknown`
 * lists the sides whose colour was not recorded: only their width and style
 * are then known.
 */
function boardBorder(
  measured: string,
  decl: string,
  tokens: Record<string, string>
): { sides: string[]; unknown: boolean[] } {
  const names = ["top", "right", "bottom", "left"];
  const sides = borderSides(measured);
  const want = names.map(() => ({ w: "", s: "", c: "" }));
  const set = (at: number[], k: "w" | "s" | "c", v: string) =>
    at.forEach((i) => (want[i][k] = v));
  const px = (v: string) =>
    /rem$/.test(v) ? `${parseFloat(v) * 16}px` : /^\d/.test(v) ? v : "";
  for (const part of decl.split(";")) {
    const m =
      /^\s*(border(?:-(?:top|right|bottom|left))?(?:-(?:width|style|color))?)\s*:\s*(.+?)\s*$/i.exec(
        part
      );
    if (!m) continue;
    const [, prop, value] = m;
    const bits = prop.toLowerCase().split("-");
    const at = names.includes(bits[1])
      ? [names.indexOf(bits[1])]
      : [0, 1, 2, 3];
    const kind = bits[bits.length - 1];
    if (kind === "width") set(at, "w", px(value));
    else if (kind === "style") set(at, "s", value);
    else if (kind === "color") set(at, "c", value);
    else {
      const t = /^(\S+)\s+(\S+)\s*(.*)$/.exec(value);
      if (!t || /^(0|none)$/.test(value.trim())) {
        set(at, "w", "0px");
        set(at, "s", "none");
        set(at, "c", "");
      } else {
        set(at, "w", px(t[1]));
        set(at, "s", t[2]);
        set(at, "c", t[3]);
      }
    }
  }
  const unknown = names.map(() => false);
  const out = sides.map((side, i) => {
    const w = want[i];
    if (side !== "none" || !w.w || !w.s || /^(none|hidden)$/.test(w.s))
      return side;
    if (!parseFloat(w.w)) return side;
    const v = /^var\((--[\w-]+)\)$/.exec(w.c.trim());
    const colour = v ? tokens[v[1]] : w.c.trim();
    if (!colour) {
      unknown[i] = true;
      return `${round(parseFloat(w.w))}px ${w.s} *`;
    }
    return `${round(parseFloat(w.w))}px ${w.s} ${colour}`;
  });
  return { sides: out, unknown };
}

/**
 * A `rows-capped` deviation in a section here (PRV-12, D18b): a list that
 * shows as many posts as the board draws, the newest, under a count of all
 * of them.
 *
 * The board's rows are the elements the board selector matches in the
 * committed board (`still`), whose copy and keys (names and labels) must be
 * the reference's: at least one, each holding keys, all with the keys of
 * one template, together holding every key between them. The committed
 * markup gives only which keys each row holds and each key's rendered
 * text width: its boxes need not be the reference's (measured without the
 * canvas runtime, a border drawn in a runtime colour is missing), and every
 * box compared is the reference's. The
 * site's rows are the elements its built selector matches: exactly as many
 * as the board's, each holding the keys the board's row at its place
 * holds. Nothing ties a row to a post here: the posts shown, their order and
 * the count's number are checked against the content by its caller
 * (cappedContent).
 *
 * Each site row is the board's row at its place but for its own text, as
 * its keys show it. A key whose left and right edges the board's rows all
 * hold is compared as it is. Any
 * other key's width may differ by exactly its rendered text's, with its text
 * at the same place in its box; it then reads at the board's width, and,
 * where the board's rows hold its right edge, that edge is held and it reads
 * at the board's left edge too. Everything else about it (its top, height,
 * colours, type and the gaps around it) is compared as ever.
 *
 * Outside the rows, one key's label may differ from the board's, the count:
 * the board's label holds one number, and the site's reads the same but for
 * it. Its width may differ by exactly its text's, its text at the same place
 * in its box, and its left edge stays or moves by that width (its right edge
 * held); it then reads at the board's box and label. A key on its line whose
 * left edge moves by that width, and nothing else, reads at the board's left
 * edge. The section's copy is the site's with each row's copy the board
 * row's at its place, and the count's text, found once, the board's. Every
 * other difference is compared as if nothing were signed, and a failure of
 * the board's rows, the row count or a row's keys leaves the whole section
 * so compared.
 */
function resolveCapped(
  section: string,
  where: Where,
  d: Deviation,
  ref: RowMeasure | null,
  still: RowMeasure | null,
  site: RowMeasure | null,
  tokens: Record<string, string>
): { listed: Listed | null; failures: Failure[] } {
  const failures: Failure[] = [];
  const fail = (
    what: string,
    expected: string | number,
    actual: string | number
  ) =>
    failures.push({
      section,
      ...where,
      property: `rows ${d.id}${what ? ` ${what}` : ""}`,
      expected,
      actual,
    });
  if (!ref) fail("board", "the section on the board", "not drawn here");
  if (!site) fail("built", "the section on the site", "missing");
  if (ref && !still)
    fail("board", "the section in the committed board", "not measured");
  if (!ref || !site || !still) return { listed: null, failures };

  // The committed markup is the reference's: its copy, and each key by
  // name and label.
  const refKey = new Map(ref.keys.map((k) => [k.key, k]));
  const stillKey = new Map(still.keys.map((k) => [k.key, k]));
  const siteKey = new Map(site.keys.map((k) => [k.key, k]));
  const unlike = ref.keys.filter((k) => {
    const s = stillKey.get(k.key);
    return !s || s.label !== k.label;
  });
  if (
    norm(still.copy) !== norm(ref.copy) ||
    still.keys.length !== ref.keys.length ||
    unlike.length
  )
    fail(
      "board",
      "the committed board's copy and keys, as the reference's",
      unlike.length
        ? `${unlike.map((k) => k.key).join(", ")} differ`
        : "a different copy or keys"
    );
  const drawn = still.lists?.[d.id] ?? [];
  const rows = site.lists?.[d.id] ?? [];
  if (!drawn.length)
    fail("board", `rows matching ${d.board} in the committed board`, "none");
  const template = (r: ListRowMeasure) =>
    r.keys.map((k) => k.split(":")[0]).join(" ");
  drawn.forEach((r, i) => {
    if (!r.keys.length)
      fail(
        "board",
        `rows matching ${d.board}, each holding keys`,
        `match ${i + 1} holds none`
      );
    else if (template(r) !== template(drawn[0]))
      fail(
        "board",
        `rows matching ${d.board}, each with the first's keys (${template(drawn[0])})`,
        `match ${i + 1}: ${template(r)}`
      );
  });
  const span = extent(drawn.map((r) => r.box));
  if (span) {
    const held = new Set(drawn.flatMap((r) => r.keys));
    const loose = still.keys.filter((k) => {
      if (held.has(k.key)) return false;
      const cx = k.box[0] + k.box[2] / 2;
      const cy = k.box[1] + k.box[3] / 2;
      return (
        cx >= span[0] &&
        cx <= span[0] + span[2] &&
        cy >= span[1] &&
        cy <= span[1] + span[3]
      );
    });
    if (loose.length)
      fail(
        "board",
        `rows matching ${d.board} that hold every key between them`,
        `${loose.map((k) => k.key).join(", ")} outside them`
      );
  }
  if (failures.length) return { listed: null, failures };
  if (rows.length !== drawn.length) {
    fail("count", `${drawn.length} rows, as the board draws`, rows.length);
    return { listed: null, failures };
  }
  rows.forEach((r, i) => {
    if (r.keys.join(" ") !== drawn[i].keys.join(" "))
      fail(
        `row ${i + 1} keys`,
        drawn[i].keys.join(", "),
        r.keys.join(", ") || "none"
      );
  });
  if (failures.length) return { listed: null, failures };

  // Each site key read at the board's box on the axes its text moves.
  const boxes = new Map<string, Box>();
  // A key whose width follows its text: its text's width less the board's
  // text's (its box's width less the reference's agrees within the
  // tolerance, once), or null after a failure.
  const follows = (what: string, name: string): number | null => {
    const b = refKey.get(name)!;
    const sb = stillKey.get(name)!;
    const s = siteKey.get(name);
    if (!s) return null;
    const bt = still.keyGlyph?.[name];
    const st = site.keyGlyph?.[name];
    if (!bt || !st) {
      fail(
        `${what} text`,
        "rendered text on both sides",
        bt ? "none" : "none on the board"
      );
      return null;
    }
    const dw = round(s.box[2] - b.box[2]);
    const dt = round(st[2] - bt[2]);
    if (!within(dw, dt, TOLERANCE.key)) {
      fail(
        `${what} width`,
        `${round(b.box[2])}, plus its text's ${dt}`,
        round(s.box[2])
      );
      return null;
    }
    if (!within(st[0] - s.box[0], bt[0] - sb.box[0], TOLERANCE.key)) {
      fail(
        `${what} text x`,
        `${round(bt[0] - sb.box[0])} into its box`,
        round(st[0] - s.box[0])
      );
      return null;
    }
    if (!within(st[1] - s.box[1], bt[1] - sb.box[1], TOLERANCE.key)) {
      fail(
        `${what} text y`,
        `${round(bt[1] - sb.box[1])} into its box`,
        round(st[1] - s.box[1])
      );
      return null;
    }
    // Its text's delta alone: the box's width is held to it once, here, and
    // never stands in for it after.
    return dt;
  };
  // The edges the board's rows hold at each place in a row.
  const holds = drawn[0].keys.map((_, j) => {
    const ks = drawn.map((r) => refKey.get(r.keys[j])!);
    const same = (at: (k: KeyMeasure) => number) =>
      ks.every((k) => within(at(k), at(ks[0]), TOLERANCE.key));
    return {
      left: same((k) => k.box[0]),
      right: same((k) => k.box[0] + k.box[2]),
    };
  });
  // A key's text styling (word and letter spacing, case, alignment, indent,
  // padding...) is the board's: only its copy may change its width.
  const styled = (what: string, name: string): boolean => {
    const b = still.keyStyle?.[name];
    const s = site.keyStyle?.[name];
    if (b === undefined || s === undefined) {
      fail(
        `${what} text style`,
        "measured on both sides",
        b === undefined ? "not measured on the board" : "not measured"
      );
      return false;
    }
    if (b !== s) {
      const [want, got] = styleDiff(b, s);
      fail(`${what} text style`, want, got);
      return false;
    }
    return true;
  };
  // Each row's own box, borders and paint are the board's row at its place:
  // the committed board's box, grown by the borders it leaves unresolved,
  // each side's width, style and colour exactly (the colour the reference
  // recorded for the theme; where none is recorded, any visible colour the
  // same on every row), and its paint.
  const lookOf = drawn.map((b) =>
    b.look ? boardBorder(b.look.border, b.look.decl, tokens) : null
  );
  const siteBorders = new Set(rows.map((r) => r.look?.border));
  let shift = 0;
  rows.forEach((r, i) => {
    const at = (what: string) => `row ${i + 1} ${what}`;
    const b = drawn[i];
    const lk = lookOf[i];
    const grown = lk
      ? lk.sides.reduce(
          (n, side, k) =>
            k % 2 === 0
              ? n + sideWidth(side) - sideWidth(borderSides(b.look!.border)[k])
              : n,
          0
        )
      : 0;
    const want: [string, number][] = [
      ["x", b.box[0]],
      ["top", b.box[1] + shift],
      ["width", b.box[2]],
      ["height", b.box[3] + grown],
    ];
    shift += grown;
    want.forEach(([name, v], n) => {
      if (!within(r.box[n], v, TOLERANCE.key))
        fail(at(`box ${name}`), round(v), round(r.box[n]));
    });
    if (!b.look || !r.look || !lk)
      fail(at("look"), "measured on both sides", "not measured");
    else {
      if (r.look.paint !== b.look.paint)
        fail(at("paint"), b.look.paint, r.look.paint);
      const got = borderSides(r.look.border);
      lk.sides.forEach((side, k) => {
        const names = ["top", "right", "bottom", "left"];
        const ok = lk.unknown[k]
          ? got[k].startsWith(side.slice(0, -1)) &&
            !/rgba\(\d+, \d+, \d+, 0\)$/.test(got[k]) &&
            siteBorders.size === 1
          : got[k] === side;
        if (!ok) fail(at(`border ${names[k]}`), side, got[k]);
      });
    }
    r.keys.forEach((name, j) => {
      const e = holds[j];
      if (e.left && e.right) {
        // Held edges: the text still sits where the board's does in its box
        // (an aligned date does not slide in its cell), and is styled alike.
        const bt = still.keyGlyph?.[name];
        const st = site.keyGlyph?.[name];
        const bs = stillKey.get(name)!;
        const ss = siteKey.get(name);
        if (bt && st && ss) {
          if (!within(st[0] - ss.box[0], bt[0] - bs.box[0], TOLERANCE.key))
            fail(
              at(`${name} text x`),
              `${round(bt[0] - bs.box[0])} into its box`,
              round(st[0] - ss.box[0])
            );
          if (!within(st[1] - ss.box[1], bt[1] - bs.box[1], TOLERANCE.key))
            fail(
              at(`${name} text y`),
              `${round(bt[1] - bs.box[1])} into its box`,
              round(st[1] - ss.box[1])
            );
        }
        styled(at(name), name);
        return;
      }
      if (follows(at(name), name) === null) return;
      styled(at(name), name);
      const rk = refKey.get(name)!;
      const sk = siteKey.get(name)!;
      if (e.right) {
        const want = rk.box[0] + rk.box[2];
        const got = sk.box[0] + sk.box[2];
        if (!within(want, got, TOLERANCE.key))
          fail(at(`${name} right edge`), round(want), round(got));
        else boxes.set(name, [rk.box[0], sk.box[1], rk.box[2], sk.box[3]]);
      } else boxes.set(name, [sk.box[0], sk.box[1], rk.box[2], sk.box[3]]);
    });
  });

  // The count: the one key outside the rows whose label is not the board's,
  // or, where it reads as the board's, the key the board's count line is.
  const inRows = new Set(drawn.flatMap((r) => r.keys));
  const relabelled = ref.keys.filter(
    (k) =>
      !inRows.has(k.key) &&
      siteKey.has(k.key) &&
      siteKey.get(k.key)!.label !== k.label
  );
  // The key the board's count line is: the one its markup names, else the
  // one key outside the rows, unchanged, whose label reads as a count.
  const sameCount = ref.keys.filter(
    (k) =>
      !inRows.has(k.key) &&
      siteKey.has(k.key) &&
      siteKey.get(k.key)!.label === k.label &&
      countParts(k.label) !== null
  );
  const drawnCount =
    (still.listCounts ?? [])
      .map((c) => c.key)
      .find((k) => k && !inRows.has(k) && siteKey.has(k) && refKey.has(k)) ??
    (sameCount.length === 1 ? sameCount[0].key : undefined);
  let count: { key: string; from: string; to: string } | null = null;
  if (relabelled.length > 1)
    fail(
      "count",
      "one label outside the rows that differs from the board's",
      relabelled.map((k) => k.key).join(", ")
    );
  else if (relabelled.length === 1 || drawnCount) {
    const rk =
      relabelled.length === 1 ? relabelled[0] : refKey.get(drawnCount!)!;
    const sk = siteKey.get(rk.key)!;
    const parts = countParts(rk.label);
    const changed = sk.label !== rk.label;
    if (changed && !parts)
      fail(
        "count",
        `the board's ${quote(rk.label)}, with one number`,
        quote(sk.label)
      );
    else if (changed && !countReads(rk.label, sk.label))
      fail("count", quote(`${parts![0]}<n>${parts![1]}`), quote(sk.label));
    else {
      const dt = follows("count", rk.key);
      // Its look and padding, and those of what it holds, are the board's
      // whether or not its number changed.
      styled("count", rk.key);
      const bx = rk.box[0];
      const dx = round(sk.box[0] - bx);
      // Its left edge stays, or moves by its text's delta (its right edge
      // held): that delta, and nothing the box did beyond it, is what a key
      // after it may follow.
      const moved =
        dt === null
          ? null
          : within(dx, 0, TOLERANCE.key)
            ? 0
            : within(dx, -dt, TOLERANCE.key)
              ? -dt
              : null;
      if (dt === null) {
        // follows() named the failure.
      } else if (moved === null)
        fail(
          "count x",
          `${round(bx)}, or ${round(bx - dt)} with its right edge held`,
          round(sk.box[0])
        );
      else {
        boxes.set(rk.key, [rk.box[0], sk.box[1], rk.box[2], sk.box[3]]);
        if (changed) count = { key: rk.key, from: sk.label, to: rk.label };
        // A key on its line, drawn after the count, moved by its width alone.
        for (const o of ref.keys) {
          if (o.key === rk.key || inRows.has(o.key)) continue;
          const so = siteKey.get(o.key);
          if (!so) continue;
          const line =
            so.box[1] < sk.box[1] + sk.box[3] &&
            sk.box[1] < so.box[1] + so.box[3];
          const ox = so.box[0] - o.box[0];
          const after = o.box[0] >= rk.box[0] + rk.box[2] - TOLERANCE.key;
          if (
            line &&
            after &&
            moved + dt !== 0 &&
            within(ox, moved + dt, TOLERANCE.key)
          )
            boxes.set(o.key, [o.box[0], so.box[1], so.box[2], so.box[3]]);
        }
      }
    }
  }

  // The copy: each row's the site row's, but for the text of its own date
  // and title, which reads as the board row's at the same place (matched by
  // the element, never by the text); the count's text the board's.
  const ownText = (ownAt: number): string => {
    const r = rows[ownAt];
    const b = drawn[ownAt];
    const row = (what: string, expected: string, actual: string) =>
      fail(`row ${ownAt + 1} ${what}`, expected, actual);
    if (!r.own || !r.texts || !b.own || !b.texts) {
      row("text", "measured on both sides", "not measured");
      return r.copy;
    }
    if (
      r.texts.map((t) => t === null).join() !==
      b.texts.map((t) => t === null).join()
    ) {
      row("text", "the board's keys holding text of their own", "others");
      return r.copy;
    }
    return r.own.replace(
      /\u0003(\d+)\u0003/g,
      (_, n: string) => ` ${b.texts![Number(n)] ?? ""} `
    );
  };
  let copy = norm(
    (site.listCopy ?? site.copy)
      .replace(/\u0001(\d+)\u0001/g, (_, n: string) => {
        const at = rows.findIndex((r) => r.mark === Number(n));
        return at >= 0 ? ` ${ownText(at)} ` : "";
      })
      .replace(
        /\u0002(\d+)\u0002/g,
        (_, n: string) =>
          site.listCounts?.find((c) => c.mark === Number(n))?.text ?? ""
      )
  );
  if (count) {
    const parts = copy.split(count.from);
    if (parts.length !== 2)
      fail(
        "count copy",
        `${quote(count.from)} once in the section's copy`,
        `${parts.length - 1} times`
      );
    else copy = parts.join(count.to);
  }
  const keys = site.keys.map((k) => {
    const box = boxes.get(k.key);
    const label =
      inRows.has(k.key) || k.key === count?.key
        ? refKey.get(k.key)?.label
        : undefined;
    return {
      ...k,
      ...(box ? { box } : {}),
      ...(label !== undefined ? { label } : {}),
    };
  });
  const out: RowMeasure = { ...site, keys, copy };
  delete out.lists;
  delete out.listCounts;
  delete out.keyText;
  delete out.keyStyle;
  delete out.keyGlyph;
  delete out.listCopy;
  delete out.keyEls;
  return {
    listed: { site: out, folds: [], siteNames: new Map(), held: [] },
    failures,
  };
}

/**
 * A `rows-capped` list against the content it shows, which its caller reads
 * (the check has no content model): `shown` are the posts its rows link to,
 * in order, `count` its count label, `board` the board's row count and count
 * label, and `newest` the list's posts in the content, newest first. Its
 * rows must be the newest posts, newest first, as many as the board draws
 * (all of them, where there are fewer), and its count label the board's
 * with the list's total for its one number. Each problem, as a line.
 */
export function cappedContent(
  shown: string[],
  count: string,
  board: { rows: number; count: string },
  newest: string[]
): string[] {
  const out: string[] = [];
  const want = newest.slice(0, board.rows);
  if (shown.join(" ") !== want.join(" "))
    out.push(
      `rows: expected ${want.join(", ") || "none"}, got ${shown.join(", ") || "none"}`
    );
  const parts = countParts(board.count);
  if (!parts)
    out.push(
      `board count: expected one number in ${JSON.stringify(board.count)}`
    );
  else {
    const label = `${parts[0]}${newest.length}${parts[1]}`;
    if (count !== label)
      out.push(
        `count: expected ${JSON.stringify(label)}, got ${JSON.stringify(count)}`
      );
  }
  return out;
}
