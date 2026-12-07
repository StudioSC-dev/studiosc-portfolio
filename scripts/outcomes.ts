import { readFileSync } from "node:fs";
import { Redis } from "@upstash/redis";
import { RANGE_CATEGORIES } from "../content/range";
import {
  CONTACT_SENT,
  DEPTHS,
  PEOPLE_IDS,
  PLACES,
  counterKey,
} from "../lib/outcomes";

/**
 * Prints the outcome table for one UTC month.
 *
 *   npm run outcomes -- --month YYYY-MM --baseline 0 --live <date> \
 *     --activated <date> [--cv-from <date>]
 *
 * Production reporting runs on the owner's machine with the Upstash read
 * credentials loaded for that one command. CI runs it against a fixture store:
 * OUTCOMES_FIXTURE names a JSON file of { "outcome:<name>:<YYYY-MM>": count },
 * and no Upstash credentials are needed.
 */

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

function fail(message: string): never {
  console.error(`outcomes: ${message}`);
  process.exit(2);
}

function parseArgs(argv: string[]): Record<string, string> {
  const args: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (!flag.startsWith("--") || value === undefined) {
      fail(`${flag} needs a value`);
    }
    args[flag.slice(2)] = value;
  }
  return args;
}

function dateArg(
  args: Record<string, string>,
  name: string,
  required: boolean
) {
  const value = args[name];
  if (value === undefined) {
    if (required) fail(`--${name} <YYYY-MM-DD> is required`);
    return undefined;
  }
  if (!DATE.test(value) || Number.isNaN(Date.parse(value))) {
    fail(`--${name} must be a date like 2026-12-01`);
  }
  return value;
}

/** A store of totals by key, read in one go. */
async function readCounts(keys: string[]): Promise<Map<string, number>> {
  const fixture = process.env.OUTCOMES_FIXTURE;
  if (fixture) {
    const data = JSON.parse(readFileSync(fixture, "utf8")) as Record<
      string,
      number
    >;
    return new Map(keys.map((key) => [key, Number(data[key] ?? 0)]));
  }
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) {
    fail("no store: set OUTCOMES_FIXTURE, or the Upstash read credentials");
  }
  const values = await new Redis({ url, token }).mget<(number | null)[]>(
    ...keys
  );
  return new Map(keys.map((key, i) => [key, Number(values[i] ?? 0)]));
}

interface Row {
  label: string;
  value: string;
  /** Why the row is outside the targets; empty when it counts. */
  incomplete: string;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const month = args.month;
  if (!month || !MONTH.test(month)) fail("--month YYYY-MM is required");
  const baseline = Number(args.baseline);
  if (args.baseline === undefined || !Number.isFinite(baseline)) {
    fail("--baseline <number> is required");
  }
  const live = dateArg(args, "live", true)!;
  const activated = dateArg(args, "activated", true)!;
  const cvFrom = dateArg(args, "cv-from", false);

  const currentMonth = new Date().toISOString().slice(0, 7);
  // A month is complete only when it ended and began after every start date.
  const ended = month < currentMonth;
  const after = (date: string) => month > date.slice(0, 7);
  const why = (...conditions: [boolean, string][]) =>
    conditions
      .filter(([ok]) => !ok)
      .map(([, reason]) => reason)
      .join("; ");
  const base: [boolean, string][] = [[ended, "the month has not ended"]];
  const homeRule = [
    ...base,
    [after(activated), `home live from ${activated}`],
  ] as [boolean, string][];
  const pageRule = [...base, [after(live), `live from ${live}`]] as [
    boolean,
    string,
  ][];
  const cvRule = (rule: [boolean, string][]): [boolean, string][] => [
    ...rule,
    [
      cvFrom !== undefined && after(cvFrom),
      cvFrom === undefined ? "no --cv-from" : `CV links from ${cvFrom}`,
    ],
  ];

  const names = [
    CONTACT_SENT,
    "home-view",
    "reach-two-of-us",
    ...DEPTHS.map((n) => `depth-${n}`),
    ...RANGE_CATEGORIES.map((c) => `tab-${c.id}`),
    ...PEOPLE_IDS.flatMap((p) =>
      PLACES.flatMap((w) => [`cv-${p}-${w}`, `email-${p}-${w}`])
    ),
  ];
  const counts = await readCounts(names.map((n) => counterKey(n, month)));
  const n = (name: string) => counts.get(counterKey(name, month)) ?? 0;

  const rows: Row[] = [];
  const add = (label: string, value: string, rule: [boolean, string][]) =>
    rows.push({ label, value, incomplete: why(...rule) });

  const enquiries = n(CONTACT_SENT);
  const versus =
    enquiries > baseline ? "above" : enquiries < baseline ? "below" : "at";
  add("enquiries", `${enquiries} (${versus} baseline ${baseline})`, homeRule);
  for (const person of PEOPLE_IDS) {
    for (const place of PLACES) {
      const rule = place === "home" ? homeRule : pageRule;
      add(
        `cv ${person} ${place}`,
        String(n(`cv-${person}-${place}`)),
        cvRule(rule)
      );
      add(
        `email ${person} ${place}`,
        String(n(`email-${person}-${place}`)),
        rule
      );
    }
  }
  const views = n("home-view");
  add("home views", String(views), homeRule);
  for (const category of RANGE_CATEGORIES) {
    add(`tab ${category.id}`, String(n(`tab-${category.id}`)), homeRule);
  }
  for (const depth of DEPTHS) {
    add(`depth ${depth}`, String(n(`depth-${depth}`)), homeRule);
  }
  const share = (count: number) =>
    views === 0 ? "unavailable" : `${((count / views) * 100).toFixed(1)}%`;
  add("second-plate share", share(n("depth-2")), homeRule);
  add("reach share", share(n("reach-two-of-us")), homeRule);

  console.log(`Outcomes for ${month} (UTC)`);
  for (const row of rows) {
    const status = row.incomplete
      ? `incomplete, outside targets: ${row.incomplete}`
      : "complete";
    console.log(`${row.label} | ${row.value} | ${status}`);
  }
  const counted = rows.filter((row) => !row.incomplete).length;
  console.log(`${counted} of ${rows.length} rows count toward targets`);
}

main().catch((error: unknown) => {
  console.error(
    "outcomes: failed:",
    error instanceof Error ? error.message : error
  );
  process.exit(1);
});
