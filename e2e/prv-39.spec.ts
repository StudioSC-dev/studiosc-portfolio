import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect } from "@playwright/test";
import { test } from "./support/test";
import { transformSync } from "esbuild";
import { addsFile, cleanEnv, git, gitOk, prRange, ROOT } from "./support/git";

/**
 * PRV-39: main's suite passes again. The root-cause record (AC3) and the
 * check that nothing but tests, the harness and the one amended app file
 * changed (AC4).
 */
const TICKET = "docs/tickets/PRV-39.md";
const MERGED = "docs/boards/merged.json";
const TURNTABLE = "components/range/fragments/turntable/Demo.tsx";

/** The four tests named in Evidence, by file and full title. */
const EVIDENCE = [
  "e2e/fidelity-harness.spec.ts › fidelity harness › runs from an empty cache, regenerates exactly, refuses a mismatched runtime",
  "e2e/fidelity-harness.spec.ts › fidelity harness › a rows row still reports each kind of drift",
  "e2e/lab.spec.ts › turntable",
  "e2e/profiles.spec.ts › PRV-10 fidelity rows",
];

function chromiumOnly() {
  test.skip(
    test.info().project.name !== "chromium",
    "PRV-39's checks read the repository: they run once, in Chromium"
  );
}

/** The cells of each row of the ticket's "Root causes" table. */
function causeRows(ticket: string): string[][] {
  const start = ticket.indexOf("\n## Root causes\n");
  if (start < 0) return [];
  const rest = ticket.slice(start + 1);
  const next = rest.indexOf("\n## ");
  const section = next < 0 ? rest : rest.slice(0, next);
  return section
    .split("\n")
    .filter((l) => l.startsWith("|"))
    .slice(2)
    .map((l) =>
      l
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split("|")
        .map((c) => c.trim())
    );
}

const LEFT_ALONE = /^left alone: \S.{9,}/;
const SHAS = /^`[0-9a-f]{7,40}`(?:, `[0-9a-f]{7,40}`)*$/;
/** The two runs Evidence names; every Evidence test failed in both. */
const RUNS = ["PRV-9", "8467e44"];
/** Evidence tests whose two runs failed for different causes: a row for each run, never one for both. */
const SPLIT = [EVIDENCE[0], EVIDENCE[3]];
/** The first test's 8467e44 failure, the click timeout PRV-39 fixes: its own row names the click timeout and its fix commits. */
const CLICK = { title: EVIDENCE[0], run: "8467e44" };

/**
 * What the table lacks: an Evidence test with no row for one of the runs
 * ("both" covers the two, except for a `SPLIT` test), a row whose test or
 * run is not in Evidence, a row with no cause, a fix that is neither
 * commits `isCommit` accepts nor "left alone" with a reason, and the click
 * timeout's row merged away, given another cause or left alone.
 */
function causeProblems(
  ticket: string,
  isCommit: (sha: string) => boolean
): string[] {
  const rows = causeRows(ticket);
  const problems: string[] = [];
  const named = rows.map((r) => (r[0] ?? "").replace(/^`|`$/g, ""));
  const runsOf = (run: string) =>
    run === "both" ? RUNS : RUNS.includes(run) ? [run] : [];
  for (const title of EVIDENCE) {
    const runs = rows.flatMap((r, i) =>
      named[i] !== title || (SPLIT.includes(title) && r[1] === "both")
        ? []
        : runsOf(r[1] ?? "")
    );
    if (!named.includes(title)) problems.push(`${title}: no row`);
    else
      for (const run of RUNS)
        if (!runs.includes(run)) problems.push(`${title}: no row for ${run}`);
  }
  rows.forEach((row, i) => {
    const title = named[i];
    if (row.length !== 4) {
      problems.push(`row ${i + 1}: ${row.length} cells, not 4`);
      return;
    }
    const [, run, cause, fix] = row;
    if (!EVIDENCE.includes(title)) problems.push(`${title}: not in Evidence`);
    if (!runsOf(run).length)
      problems.push(`${title}: run ${run} is not in Evidence`);
    if (cause.length < 20) problems.push(`${title}: no root cause`);
    if (SPLIT.includes(title) && run === "both")
      problems.push(`${title}: a row for each run, not both`);
    if (title === CLICK.title && run === CLICK.run) {
      if (!/\bclick\b/.test(cause) || !/\btimeout\b/.test(cause))
        problems.push(
          `${title}: ${CLICK.run}'s row does not name the click timeout`
        );
      if (!SHAS.test(fix))
        problems.push(
          `${title}: ${CLICK.run}'s click timeout is fixed, so its row names the fix commits`
        );
    }
    if (LEFT_ALONE.test(fix)) return;
    if (!SHAS.test(fix)) {
      problems.push(`${title}: no fix commit and not left alone with a reason`);
      return;
    }
    for (const sha of fix.match(/[0-9a-f]{7,40}/g)!)
      if (!isCommit(sha))
        problems.push(`${title}: ${sha} is not in the branch`);
  });
  return problems;
}

/**
 * A commit of the branch under test. On PRV-39's own PR, a commit between
 * its base and head; once the ticket is on the base (the PR squash-merged),
 * those commits are gone, and a sha is only checked for its form.
 */
function inBranch(): (sha: string) => boolean {
  const range = prRange();
  if (!range || !addsFile(TICKET)) return () => true;
  return (sha) =>
    gitOk(["cat-file", "-e", `${sha}^{commit}`]) &&
    gitOk(["merge-base", "--is-ancestor", sha, range.head]) &&
    !gitOk(["merge-base", "--is-ancestor", sha, range.base]);
}

/** Where a PR may change files: tests, fixtures, the harness and capture, the ticket, the merged list and the amended turntable. */
const SCOPE =
  /^(e2e\/|scripts\/boards\/|docs\/tickets\/PRV-39\.md$|docs\/boards\/merged\.json$|components\/range\/fragments\/turntable\/Demo\.tsx$)/;

/** Changed paths outside Scope, and a merged list other than the base's with PRV-39 appended. */
function scopeProblems(
  changed: string[],
  mergedBase: string[],
  mergedHead: string[]
): string[] {
  const problems = changed
    .filter((f) => !SCOPE.test(f))
    .map((f) => `${f}: outside Scope`);
  if (JSON.stringify(mergedHead) !== JSON.stringify([...mergedBase, "PRV-39"]))
    problems.push(`${MERGED}: not the base's list with PRV-39 appended`);
  return problems;
}

/** A production build: every file under .next/static/chunks/, and every server HTML page with its build id normalised. */
interface Build {
  chunks: Map<string, string>;
  html: Map<string, string>;
}

/** The text the turntable's code alone carries in a chunk. */
const TURNTABLE_MARK = "data-cube";
/** The text the Range client alone carries (RangeSwitch, which loads the turntable). */
const RANGE_MARK = "Range controls must sit inside RangeSwitch";

/**
 * Whether two chunks are the same code, local names aside: each is minified
 * again with esbuild, which picks every local name afresh by its own rule
 * and leaves strings, properties and module ids as they are.
 */
function sameCode(a: string, b: string): boolean {
  if (a === b) return true;
  const names = (code: string) =>
    transformSync(code, { minifyIdentifiers: true, charset: "utf8" }).code;
  try {
    return names(a) === names(b);
  } catch {
    return false;
  }
}

/**
 * How the head's build differs from the base's beyond the turntable. The
 * one chunk that carries the turntable may change, and with it its
 * content-hashed name. The one chunk that carries the Range client may
 * change only by naming the turntable's new chunk, and with it its own
 * name. The new name can move the minifier's choice of local names, so
 * the two are compared with every local name chosen afresh (`sameCode`).
 * Every other chunk is the same, byte for byte, under the same name, and
 * every server HTML page is the same once those two renames are undone.
 * `renamed` collects the renames, base name to head name.
 */
function buildProblems(
  base: Build,
  head: Build,
  renamed: Map<string, string> = new Map()
): string[] {
  const problems: string[] = [];
  const name = (p: string) => path.basename(p);
  const undo = (text: string) => {
    let out = text;
    for (const [was, now] of renamed) out = out.split(now).join(was);
    return out;
  };
  const pinned = { base: new Set<string>(), head: new Set<string>() };
  /** The one chunk on each side that carries `mark`. */
  const pin = (label: string, mark: string) => {
    const [b, h] = [base, head].map((side) =>
      [...side.chunks.keys()].filter((p) => side.chunks.get(p)!.includes(mark))
    );
    if (b.length !== 1 || h.length !== 1) {
      problems.push(
        `${label}: in ${b.length} base and ${h.length} head chunks, not one each`
      );
      return null;
    }
    pinned.base.add(b[0]);
    pinned.head.add(h[0]);
    return [b[0], h[0]] as const;
  };
  const turntable = pin("the turntable", TURNTABLE_MARK);
  if (turntable && name(turntable[0]) !== name(turntable[1]))
    renamed.set(name(turntable[0]), name(turntable[1]));
  const range = pin("the Range client", RANGE_MARK);
  if (range) {
    if (!sameCode(base.chunks.get(range[0])!, undo(head.chunks.get(range[1])!)))
      problems.push(
        `chunk ${range[0]}: changed besides naming the turntable's chunk`
      );
    else if (name(range[0]) !== name(range[1]))
      renamed.set(name(range[0]), name(range[1]));
  }
  // Each side without its own pinned chunks: a path the turntable left is
  // no exception on the other side.
  const rest = (side: Build, pins: Set<string>) =>
    new Map([...side.chunks].filter(([p]) => !pins.has(p)));
  const [baseRest, headRest] = [
    rest(base, pinned.base),
    rest(head, pinned.head),
  ];
  for (const [p, text] of baseRest) {
    const after = headRest.get(p);
    if (after === undefined) problems.push(`chunk ${p}: only in the base`);
    else if (after !== text) problems.push(`chunk ${p}: changed`);
  }
  for (const p of headRest.keys())
    if (!baseRest.has(p)) problems.push(`chunk ${p}: only in the head`);
  for (const p of new Set([...base.html.keys(), ...head.html.keys()])) {
    const was = base.html.get(p);
    const now = head.html.get(p);
    if (was === undefined || now === undefined)
      problems.push(
        `html ${p}: only in the ${was === undefined ? "head" : "base"}`
      );
    else if (undo(now) !== was) problems.push(`html ${p}: changed`);
  }
  return problems;
}

/** Every file under `dir`, by its path relative to `dir`. */
function filesUnder(dir: string, keep: (p: string) => boolean): string[] {
  return (
    readdirSync(dir, {
      recursive: true,
      withFileTypes: true,
    }) as import("node:fs").Dirent[]
  )
    .filter((e) => e.isFile())
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)))
    .filter(keep)
    .sort();
}

/** Exports `sha` into `dir`, builds it with `next build` and reads the build. */
function buildAt(sha: string, dir: string): Build {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const archive = spawnSync(
    "sh",
    ["-c", 'git archive "$SHA" | tar -x -C "$DIR"'],
    {
      cwd: ROOT,
      env: cleanEnv({ SHA: sha, DIR: dir }),
    }
  );
  if (archive.status !== 0) throw new Error(`cannot export ${sha}`);
  const linked = spawnSync("cp", [
    "-al",
    path.join(ROOT, "node_modules"),
    path.join(dir, "node_modules"),
  ]);
  if (linked.status !== 0) throw new Error("cannot link node_modules");
  const built = spawnSync(path.join(dir, "node_modules/.bin/next"), ["build"], {
    cwd: dir,
    encoding: "utf8",
    env: cleanEnv({ NEXT_TELEMETRY_DISABLED: "1" }),
    timeout: 540_000,
  });
  if (built.status !== 0)
    throw new Error(
      `${sha} build failed:\n${`${built.stdout}${built.stderr}`.slice(-3000)}`
    );
  const next = path.join(dir, ".next");
  const id = readFileSync(path.join(next, "BUILD_ID"), "utf8").trim();
  const chunks = path.join(next, "static/chunks");
  const app = path.join(next, "server/app");
  return {
    chunks: new Map(
      filesUnder(chunks, () => true).map((p) => [
        p,
        readFileSync(path.join(chunks, p), "latin1"),
      ])
    ),
    html: new Map(
      filesUnder(app, (p) => p.endsWith(".html")).map((p) => [
        p,
        readFileSync(path.join(app, p), "utf8").split(id).join("BUILD_ID"),
      ])
    ),
  };
}

test.describe("prv-39", () => {
  test("every evidence test has a recorded cause", () => {
    chromiumOnly();
    const ticket = readFileSync(path.join(ROOT, TICKET), "utf8");
    expect(causeRows(ticket).length).toBeGreaterThanOrEqual(EVIDENCE.length);
    expect(causeProblems(ticket, inBranch())).toEqual([]);
  });

  // Planted, one at a time: each kind of gap in the table is reported.
  const ROW = (title: string, run: string, cause: string, fix: string) =>
    `| \`${title}\` | ${run} | ${cause} | ${fix} |`;
  const CAUSE = "A cause long enough to read as one.";
  const ALONE = "left alone: the host was starved";
  const table = (rows: string[]) =>
    [
      "# PRV-39",
      "",
      "## Root causes",
      "",
      "| Test | Run | Root cause | Fix |",
      "| --- | --- | --- | --- |",
      ...rows,
      "",
      "## After",
      "",
    ].join("\n");
  // The first and last tests' two runs have their own rows.
  const CLICK_CAUSE =
    "The click was not acknowledged within the capture's click timeout.";
  const full = [
    ROW(EVIDENCE[0], "PRV-9", CAUSE, "`abcdef1`"),
    ROW(EVIDENCE[0], "8467e44", CLICK_CAUSE, "`abcdef1`"),
    ROW(EVIDENCE[1], "both", CAUSE, "`abcdef1`"),
    ROW(EVIDENCE[2], "both", CAUSE, "`abcdef1`"),
    ROW(EVIDENCE[3], "PRV-9", CAUSE, "`abcdef1`"),
    ROW(EVIDENCE[3], "8467e44", CAUSE, "`abcdef1`"),
  ];
  const planted: [string, string, (sha: string) => boolean, string[]][] = [
    ["a complete table", table(full), () => true, []],
    [
      "a test with no row",
      table(full.slice(2)),
      () => true,
      [`${EVIDENCE[0]}: no row`],
    ],
    [
      "a test with no row for one run",
      table([
        ...full.slice(0, 2),
        ROW(EVIDENCE[1], "PRV-9", CAUSE, "`abcdef1`"),
        ...full.slice(3),
      ]),
      () => true,
      [`${EVIDENCE[1]}: no row for 8467e44`],
    ],
    [
      "the click timeout's row deleted",
      table([full[0], ...full.slice(2)]),
      () => true,
      [`${EVIDENCE[0]}: no row for 8467e44`],
    ],
    [
      "the click timeout merged into a row for both runs",
      table([ROW(EVIDENCE[0], "both", CAUSE, ALONE), ...full.slice(2)]),
      () => true,
      [
        `${EVIDENCE[0]}: no row for PRV-9`,
        `${EVIDENCE[0]}: no row for 8467e44`,
        `${EVIDENCE[0]}: a row for each run, not both`,
      ],
    ],
    [
      "the last test's runs merged into a row for both",
      table([
        ...full.slice(0, 4),
        ROW(EVIDENCE[3], "both", CAUSE, "`abcdef1`"),
      ]),
      () => true,
      [
        `${EVIDENCE[3]}: no row for PRV-9`,
        `${EVIDENCE[3]}: no row for 8467e44`,
        `${EVIDENCE[3]}: a row for each run, not both`,
      ],
    ],
    [
      "the click timeout's row given another cause",
      table([
        full[0],
        ROW(EVIDENCE[0], "8467e44", CAUSE, "`abcdef1`"),
        ...full.slice(2),
      ]),
      () => true,
      [`${EVIDENCE[0]}: 8467e44's row does not name the click timeout`],
    ],
    [
      "the click timeout left alone",
      table([
        full[0],
        ROW(EVIDENCE[0], "8467e44", CLICK_CAUSE, ALONE),
        ...full.slice(2),
      ]),
      () => true,
      [
        `${EVIDENCE[0]}: 8467e44's click timeout is fixed, so its row names the fix commits`,
      ],
    ],
    [
      "a run not in Evidence",
      table([...full, ROW(EVIDENCE[2], "PRV-1", CAUSE, "`abcdef1`")]),
      () => true,
      [`${EVIDENCE[2]}: run PRV-1 is not in Evidence`],
    ],
    [
      "a row with no cause",
      table([ROW(EVIDENCE[0], "PRV-9", "", "`abcdef1`"), ...full.slice(1)]),
      () => true,
      [`${EVIDENCE[0]}: no root cause`],
    ],
    [
      "a fix commit not in the branch",
      table(full),
      (sha) => sha !== "abcdef1",
      [0, 0, 1, 2, 3, 3].map(
        (i) => `${EVIDENCE[i]}: abcdef1 is not in the branch`
      ),
    ],
    [
      "left alone with no reason",
      table([
        ...full.slice(0, 2),
        ROW(EVIDENCE[1], "both", CAUSE, "left alone"),
        ...full.slice(3),
      ]),
      () => true,
      [`${EVIDENCE[1]}: no fix commit and not left alone with a reason`],
    ],
    [
      "left alone with a reason",
      table([
        ...full.slice(0, 2),
        ROW(EVIDENCE[1], "both", CAUSE, ALONE),
        ...full.slice(3),
      ]),
      () => true,
      [],
    ],
    [
      "a row for a test not in Evidence",
      table([...full, ROW("e2e/x.spec.ts › x", "both", CAUSE, "`abcdef1`")]),
      () => true,
      ["e2e/x.spec.ts › x: not in Evidence"],
    ],
    ["no table", "# PRV-39\n", () => true, EVIDENCE.map((t) => `${t}: no row`)],
  ];
  for (const [name, ticket, isCommit, problems] of planted)
    test(`the cause record reports ${name}`, () => {
      chromiumOnly();
      expect(causeProblems(ticket, isCommit)).toEqual(problems);
    });
  test("only tests and harness changed", () => {
    chromiumOnly();
    const range = prRange();
    test.skip(!range, "a build without PR_HEAD_SHA has no PR to judge");
    test.skip(!addsFile(TICKET), `the base already holds ${TICKET}`);
    test.setTimeout(30 * 60_000);
    const { base, head } = range!;
    const changed = git([
      "diff",
      "--name-only",
      "--no-renames",
      `${base}...${head}`,
    ])
      .split("\n")
      .filter(Boolean);
    expect(changed).toContain(TICKET);
    const merged = (sha: string) =>
      JSON.parse(git(["show", `${sha}:${MERGED}`])) as string[];
    expect(scopeProblems(changed, merged(base), merged(head))).toEqual([]);
    // The base and the head built one after the other in the same folder,
    // so nothing but their sources tells them apart.
    const dir = mkdtempSync(path.join(os.tmpdir(), "prv39-build-"));
    try {
      const was = buildAt(base, path.join(dir, "site"));
      const now = buildAt(head, path.join(dir, "site"));
      const renamed = new Map<string, string>();
      expect(buildProblems(was, now, renamed)).toEqual([]);
      test.info().annotations.push({
        type: "renamed chunks",
        description:
          [...renamed].map(([a, b]) => `${a} -> ${b}`).join(", ") || "none",
      });
      // Only the turntable's chunk and the chunk that names it moved.
      expect(renamed.size).toBeLessThanOrEqual(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // Planted, one at a time: what the scope and build checks report.
  const B = (
    chunks: Record<string, string>,
    html: Record<string, string> = {}
  ): Build => ({
    chunks: new Map(Object.entries(chunks)),
    html: new Map(Object.entries(html)),
  });
  const R = (load: string, name = "a") =>
    `function f(${name}){if(!${name})throw Error("${RANGE_MARK}");return load("${load}")}`;
  /** Another chunk that loads the turntable: not the Range client. */
  const U = 'other load("t1.js")';
  const base = B(
    {
      "a.js": "shared",
      "t1.js": "turn data-cube 1",
      "r1.js": R("t1.js"),
      "u1.js": U,
    },
    { "index.html": '<script src="r1.js"></script>' }
  );
  const builds: [string, Build, string[]][] = [
    ["the same build", base, []],
    [
      "the turntable changed, with the Range client that names it",
      B(
        {
          "a.js": "shared",
          "t2.js": "turn data-cube 2",
          "r2.js": R("t2.js"),
          "u1.js": U,
        },
        { "index.html": '<script src="r2.js"></script>' }
      ),
      [],
    ],
    [
      "another chunk changed",
      B(
        {
          "a.js": "shared!",
          "t1.js": "turn data-cube 1",
          "r1.js": R("t1.js"),
          "u1.js": U,
        },
        { "index.html": '<script src="r1.js"></script>' }
      ),
      ["chunk a.js: changed"],
    ],
    [
      "the turntable changed, with the Range client's local names moved",
      B(
        {
          "a.js": "shared",
          "t2.js": "turn data-cube 2",
          "r2.js": R("t2.js", "b"),
          "u1.js": U,
        },
        { "index.html": '<script src="r2.js"></script>' }
      ),
      [],
    ],
    [
      "a Range client that calls another function",
      B(
        {
          "a.js": "shared",
          "t2.js": "turn data-cube 2",
          "r2.js": R("t2.js").replace("return load", "return fetch"),
          "u1.js": U,
        },
        { "index.html": '<script src="r2.js"></script>' }
      ),
      [
        "chunk r1.js: changed besides naming the turntable's chunk",
        "html index.html: changed",
      ],
    ],
    [
      "a Range client that changed besides the name",
      B(
        {
          "a.js": "shared",
          "t2.js": "turn data-cube 2",
          "r2.js": `${R("t2.js")};x`,
          "u1.js": U,
        },
        { "index.html": '<script src="r2.js"></script>' }
      ),
      [
        "chunk r1.js: changed besides naming the turntable's chunk",
        "html index.html: changed",
      ],
    ],
    [
      "another importer renamed in place of the Range client",
      B(
        {
          "a.js": "shared",
          "t2.js": "turn data-cube 2",
          "r1.js": R("t1.js"),
          "u2.js": 'other load("t2.js")',
        },
        { "index.html": '<script src="r1.js"></script>' }
      ),
      ["chunk u1.js: only in the base", "chunk u2.js: only in the head"],
    ],
    [
      "another chunk at the path the turntable left",
      B(
        {
          "a.js": "shared",
          "t1.js": "unrelated",
          "t2.js": "turn data-cube 2",
          "r2.js": R("t2.js"),
          "u1.js": U,
        },
        { "index.html": '<script src="r2.js"></script>' }
      ),
      ["chunk t1.js: only in the head"],
    ],
    [
      "the Range client in two chunks",
      B(
        {
          ...Object.fromEntries(base.chunks),
          "r9.js": R("t1.js"),
        },
        Object.fromEntries(base.html)
      ),
      [
        "the Range client: in 1 base and 2 head chunks, not one each",
        "chunk r9.js: only in the head",
      ],
    ],
    [
      "a new chunk",
      B(
        { ...Object.fromEntries(base.chunks), "n.js": "new" },
        Object.fromEntries(base.html)
      ),
      ["chunk n.js: only in the head"],
    ],
    [
      "an HTML page changed",
      B(Object.fromEntries(base.chunks), {
        "index.html": '<script src="r1.js"></script><p>x</p>',
      }),
      ["html index.html: changed"],
    ],
  ];
  for (const [name, head, problems] of builds)
    test(`the build check reports ${name}`, () => {
      chromiumOnly();
      expect(buildProblems(base, head)).toEqual(problems);
    });
  const scopes: [string, string[], string[], string[], string[]][] = [
    [
      "scoped paths",
      [
        TICKET,
        TURNTABLE,
        "e2e/lab.spec.ts",
        "scripts/boards/capture.ts",
        MERGED,
      ],
      ["PRV-9"],
      ["PRV-9", "PRV-39"],
      [],
    ],
    [
      "a path outside Scope",
      [TICKET, "components/gallery/Gallery.tsx"],
      ["PRV-9"],
      ["PRV-9", "PRV-39"],
      ["components/gallery/Gallery.tsx: outside Scope"],
    ],
    [
      "PRV-39 not last",
      [TICKET, MERGED],
      ["PRV-9"],
      ["PRV-39", "PRV-9"],
      [`${MERGED}: not the base's list with PRV-39 appended`],
    ],
    [
      "another merged change",
      [TICKET, MERGED],
      ["PRV-9"],
      ["PRV-9", "PRV-40", "PRV-39"],
      [`${MERGED}: not the base's list with PRV-39 appended`],
    ],
  ];
  for (const [name, changed, was, now, problems] of scopes)
    test(`the scope check reports ${name}`, () => {
      chromiumOnly();
      expect(scopeProblems(changed, was, now)).toEqual(problems);
    });
});
