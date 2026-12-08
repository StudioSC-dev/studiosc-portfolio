/**
 * A case's MDX body, split into the sections the case template maps and the
 * ones it does not. Pure functions, so the page and the specs share them.
 */

export interface BodySection {
  heading: string;
  body: string;
}

export interface SplitBody {
  /** Everything before the first `## ` heading. */
  intro: string;
  sections: BodySection[];
}

/** Splits at `## ` headings, never inside a fenced code block. */
export function splitBody(content: string): SplitBody {
  const intro: string[] = [];
  const sections: { heading: string; lines: string[] }[] = [];
  // The opening fence's character and length: only a line of at least that
  // many of the same character, and only spaces or tabs after it, closes it.
  let fence: { char: string; length: number } | null = null;
  for (const line of content.split(/\r?\n/)) {
    if (fence === null) {
      const open = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
      // A backtick fence's info string holds no backtick.
      if (open && !(open[1][0] === "`" && open[2].includes("`")))
        fence = { char: open[1][0], length: open[1].length };
    } else {
      const close = /^\s*(`+|~+)[ \t]*$/.exec(line)?.[1];
      if (close && close[0] === fence.char && close.length >= fence.length)
        fence = null;
    }
    const heading = fence === null ? /^##\s+(.+?)\s*#*\s*$/.exec(line) : null;
    if (heading) {
      sections.push({ heading: heading[1], lines: [] });
    } else if (sections.length > 0) {
      sections[sections.length - 1].lines.push(line);
    } else {
      intro.push(line);
    }
  }
  return {
    intro: intro.join("\n").trim(),
    sections: sections.map((s) => ({
      heading: s.heading,
      body: s.lines.join("\n").trim(),
    })),
  };
}

export type Slot = "why" | "build" | "break" | "does" | "stack" | "screenshots";

/** The template slot a heading fills, or null when the template has none. */
export function slotOf(heading: string): Slot | null {
  const h = heading.trim().toLowerCase();
  if (h === "project overview") return "why";
  if (/^the build\b/.test(h)) return "build";
  if (/^the break\b/.test(h)) return "break";
  if (h === "features" || h === "planned features") return "does";
  if (h === "tech stack") return "stack";
  if (h === "screenshots") return "screenshots";
  return null;
}

/**
 * The items of a body that is only a bullet list (continuation lines join
 * their item), or null when it holds anything else.
 */
export function listItems(body: string): string[] | null {
  const items: string[] = [];
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const bullet = /^[-*]\s+(.*)$/.exec(line);
    if (bullet) items.push(bullet[1].trim());
    else if (items.length > 0 && /^\s/.test(raw))
      items[items.length - 1] += ` ${line}`;
    else return null;
  }
  return items.length > 0 ? items : null;
}

export interface Entry {
  name: string;
  text: string;
}

/**
 * `**Name**: text` as a name and its text. A note in italics right after the
 * name, `**Name** _(note)_: text`, closes the text as `text (note)`.
 */
export function parseEntry(item: string): Entry | null {
  const m = /^\*\*(.+?)\*\*\s*(?:_\((.+?)\)_)?\s*:?\s*(.*)$/.exec(item);
  if (!m || (!m[3] && !m[2])) return null;
  const note = m[2] ? ` (${m[2]})` : "";
  return { name: m[1].trim(), text: `${m[3].trim()}${note}`.trim() };
}

/** Every item of a list as an entry, or null when one is not. */
export function listEntries(body: string): Entry[] | null {
  const items = listItems(body);
  if (!items) return null;
  const entries = items.map(parseEntry);
  return entries.every((e): e is Entry => e !== null) ? entries : null;
}

/** "A", "A and B", "A, B and C". */
export function joinNames(names: string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** "February 2026" from "2026-02-24", in UTC so no timezone moves the month. */
export function monthYear(date: string): string {
  return new Date(date).toLocaleDateString("en-US", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** "19 Nov 2026", as the case board's post rows draw it. */
export function dayMonthYear(date: string): string {
  const d = new Date(date);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}
