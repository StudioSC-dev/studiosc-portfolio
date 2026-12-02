/**
 * The fidelity comparison: a site capture against a board reference, with
 * the tolerances of PRV-22 and the accepted deviations. Every failure names
 * the section, state, width, theme, property, expected and actual value.
 */
import type {
  Capture,
  Deviation,
  FrameMeasure,
  KeyMeasure,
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
  deviations: Deviation[]
): RowMeasure {
  let copy = ref.copy;
  let keys = ref.keys;
  for (const d of deviations) {
    if (!matchesWhere(d, section, where)) continue;
    if (d.property === "copy" && d.board && copy.includes(d.board))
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
  s: KeyMeasure
) {
  const k = `key ${b.key}`;
  const axes = ["x", "y", "width", "height"] as const;
  axes.forEach((axis, i) => {
    if (!within(b.box[i], s.box[i], TOLERANCE.key))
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

/** Every visual check of one row in one state. */
export function compareRow(
  section: string,
  where: Where,
  ref: RowMeasure | null,
  site: RowMeasure | null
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
    else compareKey(push, b, s);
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
}

/** A frame row resolved on both sides: one element each. */
export interface Frame {
  id: string;
  /** The board's element: its key in the reference, and that key's box. */
  boardKey: string;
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
 * The frame rows of a section here, resolved: each selector must match
 * exactly one element on its side, the board's must be a key element of the
 * reference, and the board's markup must be the one the reference measured
 * (`still`, the committed board measured without the runtime), in a state
 * that markup shows (`unproven` says why not), with every key inside the
 * frame in the markup inside it in the reference too, and no deviation here
 * naming a key by its number (`keyed`, keyRowsFor), and no other reason
 * to refuse it here (`refusals`). Every failure names the frame row. A section any frame row of which fails is
 * compared as if no frame row applied.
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
  for (const d of rows) {
    const b = ref ? still?.frames?.[d.id] : undefined;
    const s = site?.frames?.[d.id];
    const bCount = b?.count ?? 0;
    const sCount = s?.count ?? 0;
    let ok = true;
    // A scenario the frame row is not made for: refused, by name.
    for (const r of refusals) {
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
    if (sCount !== 1) {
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
    const boardKey = b!.key ? ref!.keys.find((k) => k.key === b!.key) : null;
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
    const besideBoard = besideOn("board", ref!.keys, boardKey.box, {
      ...b!,
      key: boardKey.key,
    });
    const besideSite = besideOn("built", site!.keys, s!.box!, s!);
    if (besideBoard || besideSite) continue;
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
  framed: { row: string; frames: Frame[]; holders?: string[] }[]
): Capture {
  const folds = framed.flatMap(({ row, frames, holders }) => {
    const at = capture.rows[row];
    if (!at) return [];
    return rowFolds(frames).map((f) => ({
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
