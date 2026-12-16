import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import { isDeepStrictEqual } from "node:util";
import path from "node:path";
import * as prettier from "prettier";
import ts from "typescript";
import {
  chromium,
  expect,
  type Browser,
  type Locator,
  type Page,
} from "@playwright/test";
import { test } from "./support/test";
import {
  FONT_WAIT_MS,
  PROBE_WAIT_MS,
  checkSite,
  pairName,
  stillRow,
  renderedKey,
  usesKey,
  type FontPin,
  type FontPinEvent,
  type Only,
} from "../scripts/boards/check";
import {
  TOLERANCE,
  applyToReference,
  boardTitles,
  cappedContent,
  compareControl,
  compareFrames,
  compareLayout,
  compareMotion,
  compareRow,
  controlRefusal,
  describe as describeFailure,
  drawnKeys,
  flatFrames,
  foldCapture,
  frameOverlap,
  frameOverlaps,
  listFrameProblem,
  listFrameRows,
  listedStill,
  listRefusals,
  themeDiffers,
  boundMotion,
  framedRows,
  keyRowsFor,
  listRowsFor,
  resolveFrames,
  resolveRows,
  rowMotion,
  stillDiffers,
  type Failure,
  type Listed,
  type Refusal,
  type Where,
} from "../scripts/boards/compare";
import {
  THEMES,
  activeDeviations,
  checkSections,
  isAccepted,
  loadBoards,
  packSpec,
  parseDeviations,
  pinProblems,
  readJson,
  readSpec,
  refPath,
  runtimeCopies,
  sha256,
  stableJson,
  stateName,
  unpackSpec,
  walk,
  WIDTHS,
  type BoardsDir,
  type Capture,
  type Deviation,
  type FramedRecord,
  type KeyMeasure,
  type Later,
  type Manifest,
  type Motion,
  type Row,
  type RowMeasure,
  type Sections,
  type SpecFile,
  type Theme,
  type Width,
} from "../scripts/boards/model";
import { checkImage, isImageCandidate } from "../scripts/image-metadata";
import {
  BOARD_ORIGIN,
  IN_FLIGHT_AT,
  INPAGE,
  RASTER_ARGS,
  boardContext,
  captureState,
  HOST_BUSY_EXIT,
  HostBusyError,
  contentType,
  hostBusy,
  load,
  pickShot,
  rowQueries,
  runSteps,
  shoot,
  siteContext,
  toWebp,
} from "../scripts/boards/capture";
import { runtimeBytes, runtimeSource } from "../scripts/boards-regen";
import {
  CANVAS,
  RUNTIME,
  startFixtureServer,
  type FixtureServer,
} from "./fixtures/fidelity/server";
import { DRIFTS, type Drift } from "./fixtures/fidelity/drifts";
import {
  ROWS_OMITTED_FORM,
  boardMarks,
  boardThemes,
  expiringTickets,
  expiryStages,
  hiddenFor,
  laterBuilt,
  laterFor,
  laterSelector,
  markRows,
  omittedFor,
  pendingFor,
  plannedCaptures,
  registerHash,
  rowStates,
  listFramesFor,
  renderedFor,
  renderedPlan,
  renderedSelector,
  loopSelectorProblem,
  rowsOmittedFor,
  rowsOmittedProblem,
  type BoardTheme,
  type Hide,
  type PlannedCapture,
  type Register,
} from "../scripts/boards/plan";
import { scanText, isBinary } from "./support/denylist";
import { exifGpsSegment, jpegWithSegment } from "./support/dirty-images";
import {
  ROOT,
  cleanEnv,
  existsAt,
  git,
  gitBuffer,
  prRange,
  treeFiles,
  type PrRange,
} from "./support/git";
import { throwawayRepo } from "./support/throwaway";

/**
 * PRV-22's harness: the committed boards and references, the regeneration
 * gate, and the fidelity check itself, run against a fixture canvas (three
 * fixture boards and a stand-in runtime) and a fixture site that drifts one
 * thing at a time.
 */
const BOARDS = path.join(ROOT, "docs/boards");
const SPEC_FILE = "e2e/fidelity-harness.spec.ts";

function chromiumOnly() {
  test.skip(
    test.info().project.name !== "chromium",
    "runs once, in the chromium project"
  );
}

const tmp = (prefix: string) => mkdtempSync(path.join(os.tmpdir(), prefix));

/** A copy of a boards directory whose ref/ is linked, not copied. */
function boardsCopy(src: string, prefix: string): string {
  const dir = tmp(prefix);
  cpSync(src, dir, {
    recursive: true,
    filter: (f) => path.relative(src, f) !== "ref",
  });
  symlinkSync(path.join(src, "ref"), path.join(dir, "ref"));
  return dir;
}

const flipByte = (buf: Buffer, at = Math.floor(buf.length / 2)) => {
  const out = Buffer.from(buf);
  out[at] ^= 0x01;
  return out;
};

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });

/**
 * The environment for a child run: no git, CI, GitHub Actions or Playwright
 * worker variables. A nested Playwright run that sees GitHub Actions captures
 * the PR diff, fetching the base with --depth=1 and making the repo shallow.
 */
function childEnv(extra: Record<string, string | undefined> = {}) {
  const env = cleanEnv();
  for (const key of Object.keys(env))
    if (
      /^(TEST_|PW_|PLAYWRIGHT_(?!BROWSERS_PATH)|FIDELITY_|FIXTURE_|UI_VERIFY|BOARDS_|GITHUB_)/.test(
        key
      )
    )
      delete env[key];
  for (const key of ["CI", "PR_HEAD_SHA", "PR_BASE_SHA"]) delete env[key];
  return { ...env, ...extra };
}

/**
 * boards:regen in a child process. It runs asynchronously so this worker's
 * fixture server can answer the runtime fetch meanwhile.
 */
const regen = (
  dir: string,
  env: Record<string, string>,
  args: string[] = [],
  script = path.join(ROOT, "scripts/boards-regen.ts")
) =>
  new Promise<{ status: number | null; stderr: string }>((resolve, reject) => {
    const child = spawn(
      path.join(ROOT, "node_modules/.bin/tsx"),
      [script, "--dir", dir, ...args],
      { cwd: ROOT, env: childEnv(env), stdio: ["ignore", "ignore", "pipe"] }
    );
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (d: string) => (stderr += d));
    // A range board plans every expiry stage's variants (PRV-30): about
    // 150 captures, near 15 minutes on an idle host.
    const timer = setTimeout(() => child.kill("SIGKILL"), 45 * 60_000);
    child.on("error", reject);
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, stderr });
    });
  });

/** Every file under `dir` with its sha256, links followed. */
const snapshot = (dir: string) =>
  Object.fromEntries(
    walk(dir).map((f) => [f, sha256(readFileSync(path.join(dir, f)))])
  );

/** The nested fidelity run: the spec on the fixture site, in `cwd`. */
async function nestedRun(cwd: string, env: Record<string, string>) {
  const port = await freePort();
  const out = tmp("fidelity-out-");
  const run = spawnSync(
    path.join(cwd, "node_modules/.bin/playwright"),
    [
      "test",
      "--config",
      "e2e/fixtures/fidelity/playwright.config.ts",
      "--workers=1",
    ],
    {
      cwd,
      env: childEnv({
        FIXTURE_PORT: String(port),
        FIXTURE_OUTPUT: out,
        ...env,
      }),
      encoding: "utf8",
      timeout: 20 * 60_000,
    }
  );
  return { status: run.status, output: `${run.stdout}${run.stderr}`, out };
}

const pngSize = (buf: Buffer) => {
  expect(buf.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
};

test.describe("fidelity harness", () => {
  test("boards pinned and stale references rejected", () => {
    chromiumOnly();
    const all = readdirSync(BOARDS).sort();
    const boards = all.filter((f) => f.endsWith(".dc.html"));
    expect(boards.filter((f) => f.startsWith("range-"))).toHaveLength(5);
    expect(boards.filter((f) => f.startsWith("pages-"))).toHaveLength(20);
    expect(readdirSync(path.join(BOARDS, "img"))).toHaveLength(12);
    const expected = [
      ...boards,
      "stickies.json",
      "img/",
      "fonts/",
      "ref/",
      "spec.json",
      "manifest.json",
      "sections.json",
      "deviations.md",
      "merged.json",
    ];
    expect(pinProblems(BOARDS, expected)).toEqual([]);
    // Nothing else sits at the top: no other canvas direction, no Main board.
    expect(
      all.filter((f) => !expected.includes(f) && !expected.includes(`${f}/`))
    ).toEqual([]);

    const manifest = readJson<Manifest>(path.join(BOARDS, "manifest.json"));
    const board = "range-phone.dc.html";
    const font = Object.keys(manifest.fonts).find((f) => f.endsWith(".woff2"))!;

    // A changed board byte, or font byte, is named with its sha256.
    for (const rel of [board, `fonts/${font}`]) {
      const dir = boardsCopy(BOARDS, "pins-");
      try {
        const bytes = flipByte(readFileSync(path.join(dir, rel)));
        writeFileSync(path.join(dir, rel), bytes);
        const problems = pinProblems(dir);
        expect(problems.join("\n")).toContain(
          `${rel}: sha256 ${sha256(bytes)} differs`
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }

    // A reference recorded from another board, runtime or font is stale.
    const stale: [
      string,
      (r: ReturnType<typeof readSpec>["boards"][string]) => void,
      string,
    ][] = [
      ["board", (r) => (r.board = "0".repeat(64)), "made from board sha256"],
      [
        "runtime",
        (r) => (r.runtime = "1".repeat(64)),
        "made from runtime sha256",
      ],
      [
        "font",
        (r) => (r.fonts[font] = "2".repeat(64)),
        "made from other font sha256s",
      ],
    ];
    for (const [, mutate, needle] of stale) {
      const dir = boardsCopy(BOARDS, "stale-");
      try {
        const spec = readSpec(path.join(dir, "spec.json"));
        mutate(spec.boards[board]);
        writeFileSync(path.join(dir, "spec.json"), packSpec(spec));
        const problems = pinProblems(dir);
        expect(problems.join("\n")).toContain(
          `spec.json: ${board} references were ${needle}`
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }

    // A shot replaced at its own path by another valid WebP is named: each
    // shot's sha256 is recorded with its row.
    {
      const dir = boardsCopy(BOARDS, "shot-");
      try {
        // The copy's ref/ links to the committed one: this case writes a
        // shot, so it gets a ref/ of its own.
        rmSync(path.join(dir, "ref"));
        cpSync(path.join(BOARDS, "ref"), path.join(dir, "ref"), {
          recursive: true,
        });
        const spec = readSpec(path.join(dir, "spec.json"));
        const shots = [
          ...new Set(
            Object.values(spec.boards[board].captures).flatMap((c) =>
              Object.values(c.rows).flatMap((r) => (r?.shot ? [r.shot] : []))
            )
          ),
        ];
        const [victim, other] = shots;
        const bytes = readFileSync(path.join(dir, other));
        expect(bytes.subarray(0, 4).toString()).toBe("RIFF");
        writeFileSync(path.join(dir, victim), bytes);
        expect(pinProblems(dir).join("\n")).toContain(
          `${victim}: sha256 ${sha256(bytes)} differs from the`
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
      // None of the cases above reached the committed references.
      expect(pinProblems(BOARDS)).toEqual([]);
    }

    // Each board records only the photos it loaded: a board with no photo
    // records none, so a photo it never loads cannot make it stale.
    const spec = readSpec(path.join(BOARDS, "spec.json"));
    expect(
      Object.keys(spec.boards["pages-404-desktop.dc.html"].images)
    ).toEqual([]);
    expect(
      Object.keys(spec.boards["pages-post-life-desktop.dc.html"].images).sort()
    ).toEqual(
      [
        ...new Set(
          readFileSync(
            path.join(BOARDS, "pages-post-life-desktop.dc.html"),
            "utf8"
          ).match(/(?<=img\/)[a-z0-9_-]+\.[a-z]+/g)
        ),
      ].sort()
    );
  });

  test("committed boards pass the PRV-1 guards", () => {
    chromiumOnly();
    test.setTimeout(10 * 60_000);
    const files = walk(BOARDS);
    // Image guard: every photo and every reference shot.
    const images = files.filter((f) =>
      isImageCandidate(f, readFileSync(path.join(BOARDS, f)))
    );
    expect(images.filter((f) => f.startsWith("img/"))).toHaveLength(12);
    expect(images.filter((f) => f.startsWith("ref/")).length).toBeGreaterThan(
      0
    );
    const dirty = images.flatMap((f) =>
      checkImage(f, readFileSync(path.join(BOARDS, f))).map((r) => `${f}: ${r}`)
    );
    expect(dirty).toEqual([]);

    // Docs denylist, under the docs rules.
    const hits = files.flatMap((f) => {
      const content = readFileSync(path.join(BOARDS, f));
      if (isBinary(content)) return [];
      return scanText(`docs/boards/${f}`, content.toString("utf8")).map(
        (h) => `docs/boards/${f}:${h.line}: ${h.rule}`
      );
    });
    expect(hits).toEqual([]);

    // Pre-push: the boards pushed through PRV-1's hook with a fixture list.
    const repo = throwawayRepo(
      [".husky/pre-push", "scripts/privacy-scan.ts", "e2e/support/denylist.ts"],
      "boards-push-"
    );
    try {
      const root = path.dirname(repo.dir);
      const list = path.join(root, "private-list.txt");
      writeFileSync(
        list,
        "# fixture private list\nquokka-harbour-17\nZephyrine Analytics\n"
      );
      for (const f of files)
        repo.write(`docs/boards/${f}`, readFileSync(path.join(BOARDS, f)));
      repo.git(["add", "--", "docs/boards"]);
      repo.git(["commit", "-q", "-m", "add the boards"]);
      const remote = path.join(root, "remote.git");
      repo.git(["init", "-q", "--bare", remote]);
      repo.git(["remote", "add", "origin", remote]);
      const push = repo.run("git", ["push", "origin", "main"], {
        env: { PREFLIGHT_PRIVATE_LIST: list },
      });
      expect(push.status, push.output).toBe(0);
      expect(push.output).not.toContain("push refused");
    } finally {
      repo.remove();
    }
  });

  test("exports stay byte-exact, photos still guarded", () => {
    chromiumOnly();
    test.setTimeout(5 * 60_000);
    const repo = throwawayRepo(
      [
        ".husky/pre-commit",
        ".lintstagedrc.json",
        ".prettierrc",
        ".prettierignore",
        "scripts/image-metadata.ts",
        "scripts/boards-staged.ts",
        "e2e/support/ico.ts",
      ],
      "boards-commit-"
    );
    try {
      const exact = [
        "docs/boards/range-phone.dc.html",
        "docs/boards/pages-contact-desktop.dc.html",
        "docs/boards/sections.json",
        "docs/boards/deviations.md",
        "docs/boards/stickies.json",
        "docs/boards/fonts/google.css",
        "docs/boards/img/holly-chair.jpg",
        "e2e/fixtures/fidelity/canvas/fx-phone.dc.html",
        "e2e/fixtures/fidelity/canvas/sections.json",
      ];
      const before = Object.fromEntries(
        exact.map((f) => [f, sha256(readFileSync(path.join(ROOT, f)))])
      );
      for (const f of exact) repo.write(f, readFileSync(path.join(ROOT, f)));
      // A loose file outside the exact trees shows the formatter does run.
      repo.write("notes/loose.json", '{"a":1}');
      repo.git(["add", "--", ...exact, "notes/loose.json"]);
      const commit = repo.run("git", ["commit", "-m", "add the boards"]);
      expect(commit.status, commit.output).toBe(0);
      for (const f of exact) {
        expect(sha256(readFileSync(path.join(repo.dir, f))), f).toBe(before[f]);
        const committed = repo.git(["rev-parse", `HEAD:${f}`]).trim();
        const blob = repo.git(["hash-object", path.join(ROOT, f)]).trim();
        expect(committed, `${f} as committed`).toBe(blob);
      }
      expect(
        readFileSync(path.join(repo.dir, "notes/loose.json"), "utf8")
      ).toBe('{ "a": 1 }\n');

      // A dirty copy of a board photo is still blocked by the image entry.
      const photo = readFileSync(path.join(BOARDS, "img/holly-chair.jpg"));
      repo.write(
        "docs/boards/img/holly-chair-copy.jpg",
        jpegWithSegment(photo, exifGpsSegment())
      );
      repo.git(["add", "--", "docs/boards/img/holly-chair-copy.jpg"]);
      const blocked = repo.run("git", ["commit", "-m", "add a dirty photo"]);
      expect(blocked.status).not.toBe(0);
      expect(blocked.output).toContain("docs/boards/img/holly-chair-copy.jpg");
      expect(blocked.output).toContain("APP1 segment (Exif)");
      expect(repo.git(["rev-list", "--count", "HEAD"]).trim()).toBe("2");
    } finally {
      repo.remove();
    }
  });

  test("runtime never committed", () => {
    chromiumOnly();
    expect(
      readFileSync(path.join(ROOT, ".gitignore"), "utf8").split("\n")
    ).toContain(".cache/");
    const ignored = spawnSync(
      "git",
      ["check-ignore", "-q", ".cache/boards/support.js"],
      {
        cwd: ROOT,
        env: cleanEnv(),
      }
    );
    expect(ignored.status, ".cache/boards/support.js is ignored").toBe(0);
    // Lint never reads the cached runtime either.
    const linted = spawnSync(
      process.execPath,
      [
        "-e",
        'new (require("eslint").ESLint)().isPathIgnored(".cache/boards/support.js").then((y) => process.exit(y ? 0 : 1))',
      ],
      { cwd: ROOT, env: cleanEnv() }
    );
    expect(linted.status, "eslint ignores .cache/").toBe(0);
    const manifest = readJson<Manifest>(path.join(BOARDS, "manifest.json"));
    expect(manifest.runtime.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(runtimeCopies(treeFiles("HEAD"), manifest.runtime.sha256)).toEqual(
      []
    );

    // A fixture tree that commits its pinned runtime fails the same check.
    const repo = throwawayRepo([], "runtime-");
    try {
      repo.write(
        "docs/boards/manifest.json",
        readFileSync(path.join(CANVAS, "manifest.json"))
      );
      repo.write("public/vendor/support.js", readFileSync(RUNTIME));
      repo.git(["add", "--", "docs", "public"]);
      repo.git(["commit", "-q", "-m", "commit the runtime"]);
      const fixtureSha = readJson<Manifest>(
        path.join(repo.dir, "docs/boards/manifest.json")
      ).runtime.sha256;
      const tracked = repo
        .git(["ls-files", "-z"])
        .split("\0")
        .filter(Boolean)
        .map((f) => ({
          path: f,
          content: readFileSync(path.join(repo.dir, f)),
        }));
      expect(runtimeCopies(tracked, fixtureSha)).toEqual([
        "public/vendor/support.js",
      ]);
    } finally {
      repo.remove();
    }
  });

  test("nested runs keep the repo a full clone", async () => {
    chromiumOnly();
    test.setTimeout(10 * 60_000);
    // A full-history copy whose origin can serve its own HEAD. Under GitHub
    // Actions, Playwright's PR diff capture would fetch that base with
    // --depth=1 and leave the copy shallow, as it did to the CI clone.
    const root = tmp("fidelity-actions-");
    const clone = path.join(root, "repo");
    const event = path.join(root, "event.json");
    const actions: Record<string, string> = {
      GITHUB_ACTIONS: "true",
      GITHUB_EVENT_NAME: "pull_request",
      GITHUB_EVENT_PATH: event,
    };
    const saved = Object.keys(actions).map((k) => [k, process.env[k]] as const);
    try {
      git(["clone", "-q", "--shared", ROOT, clone]);
      symlinkSync(
        path.join(ROOT, "node_modules"),
        path.join(clone, "node_modules")
      );
      const base = git(["rev-parse", "HEAD"], { cwd: clone }).trim();
      writeFileSync(
        event,
        JSON.stringify({
          pull_request: { title: "fixture", number: 1, base: { sha: base } },
        })
      );
      const shallow = () =>
        git(["rev-parse", "--is-shallow-repository"], { cwd: clone }).trim();
      expect(shallow()).toBe("false");
      // This worker runs as if under Actions; the nested run inherits it.
      Object.assign(process.env, actions);
      const one: Only = {
        rows: ["fx/opener"],
        widths: ["1440"],
        themes: ["light"],
        states: ["default"],
        rm: false,
      };
      const run = await nestedRun(clone, {
        FIDELITY_ONLY: JSON.stringify(one),
      });
      expect(run.status, run.output).toBe(0);
      rmSync(run.out, { recursive: true, force: true });
      expect(shallow(), "the nested run made the repo shallow").toBe("false");
    } finally {
      for (const [k, v] of saved)
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("runs from an empty cache, regenerates exactly, refuses a mismatched runtime", async () => {
    chromiumOnly();
    test.setTimeout(40 * 60_000);

    // A fresh copy of the committed tree: no .cache/, committed refs only.
    const clone = tmp("fidelity-clone-");
    try {
      const archive = spawnSync("git", ["archive", "--format=tar", "HEAD"], {
        cwd: ROOT,
        env: cleanEnv(),
        maxBuffer: 1 << 30,
      });
      expect(archive.status).toBe(0);
      const untar = spawnSync("tar", ["-x", "-C", clone], {
        input: archive.stdout,
      });
      expect(untar.status).toBe(0);
      symlinkSync(
        path.join(ROOT, "node_modules"),
        path.join(clone, "node_modules")
      );
      expect(existsSync(path.join(clone, ".cache"))).toBe(false);
      const run = await nestedRun(clone, {});
      expect(run.status, run.output).toBe(0);
      expect(run.output).toMatch(/1 passed/);
      expect(existsSync(path.join(clone, ".cache"))).toBe(false);
    } finally {
      rmSync(clone, { recursive: true, force: true });
    }

    // Regen against the fixture canvas, its runtime served locally.
    const server = await startFixtureServer();
    const dir = tmp("fidelity-regen-");
    const work = path.join(dir, "canvas");
    try {
      cpSync(CANVAS, work, {
        recursive: true,
        filter: (f) => !["ref", "spec.json"].includes(path.relative(CANVAS, f)),
      });
      const cache = path.join(dir, "cache");
      // The manifest's relative runtime.url, resolved against the canvas
      // origin: the path production takes, with no URL override.
      const env = { BOARDS_CACHE: cache, BOARDS_RUNTIME_BASE: server.url };
      expect(existsSync(cache)).toBe(false);
      const first = await regen(work, env);
      expect(first.status, first.stderr).toBe(0);
      const pinned = readJson<Manifest>(path.join(CANVAS, "manifest.json"))
        .runtime.sha256;
      expect(sha256(readFileSync(path.join(cache, "support.js")))).toBe(pinned);
      // Byte for byte: every reference shot and spec.json.
      const committed = snapshot(CANVAS);
      expect(snapshot(work)).toEqual(committed);

      // One changed board: only its references move.
      const changed = "fx-phone.dc.html";
      const boardFile = path.join(work, changed);
      writeFileSync(
        boardFile,
        readFileSync(boardFile, "utf8").replace(
          "#gallery figure { margin-top: 16px;",
          "#gallery figure { margin-top: 24px;"
        )
      );
      const manifest = readJson<Manifest>(path.join(work, "manifest.json"));
      const edited = sha256(readFileSync(boardFile));
      expect(edited, "the board edit applied").not.toBe(
        manifest.boards[changed].sha256
      );
      manifest.boards[changed].sha256 = edited;
      writeFileSync(
        path.join(work, "manifest.json"),
        `${JSON.stringify(manifest, null, 2)}\n`
      );
      const before = snapshot(work);
      const specBefore = readSpec(path.join(work, "spec.json"));
      const second = await regen(work, env, ["--board", changed]);
      expect(second.status, second.stderr).toBe(0);
      const after = snapshot(work);
      const specAfter = readSpec(path.join(work, "spec.json"));
      for (const f of Object.keys({ ...before, ...after })) {
        if (f.startsWith("ref/fx-phone/") || f === "spec.json") continue;
        expect(after[f], f).toBe(before[f]);
      }
      expect(
        Object.keys(after).some(
          (f) => f.startsWith("ref/fx-phone/") && after[f] !== before[f]
        )
      ).toBe(true);
      for (const board of Object.keys(specBefore.boards)) {
        if (board === changed) continue;
        expect(JSON.stringify(specAfter.boards[board]), board).toBe(
          JSON.stringify(specBefore.boards[board])
        );
      }
      expect(specAfter.boards[changed].board).toBe(
        manifest.boards[changed].sha256
      );
      expect(JSON.stringify(specAfter.boards[changed])).not.toBe(
        JSON.stringify(specBefore.boards[changed])
      );

      // One changed photo that only the phone board loads: regenerating that
      // board leaves every other board's entries and shots byte-identical,
      // and the tree is clean (the desktop boards never loaded it).
      const photo = path.join(work, "img", "four.webp");
      const swapped = readFileSync(path.join(CANVAS, "../site/alt.webp"));
      expect(sha256(swapped)).not.toBe(sha256(readFileSync(photo)));
      writeFileSync(photo, swapped);
      const m2 = readJson<Manifest>(path.join(work, "manifest.json"));
      m2.images["four.webp"].sha256 = sha256(swapped);
      writeFileSync(
        path.join(work, "manifest.json"),
        `${JSON.stringify(m2, null, 2)}\n`
      );
      const spec2 = readSpec(path.join(work, "spec.json"));
      expect(Object.keys(spec2.boards[changed].images)).toContain("four.webp");
      expect(
        Object.keys(spec2.boards["fx-desktop.dc.html"].images)
      ).not.toContain("four.webp");
      const before2 = snapshot(work);
      const third = await regen(work, env, ["--board", changed]);
      expect(third.status, third.stderr).toBe(0);
      const after2 = snapshot(work);
      const spec3 = readSpec(path.join(work, "spec.json"));
      for (const f of Object.keys({ ...before2, ...after2 })) {
        if (f.startsWith("ref/fx-phone/") || f === "spec.json") continue;
        if (f === "img/four.webp" || f === "manifest.json") continue;
        expect(after2[f], f).toBe(before2[f]);
      }
      for (const board of Object.keys(spec2.boards))
        if (board !== changed)
          expect(JSON.stringify(spec3.boards[board]), board).toBe(
            JSON.stringify(spec2.boards[board])
          );
      expect(spec3.boards[changed].images["four.webp"]).toBe(sha256(swapped));
      expect(pinProblems(work)).toEqual([]);

      // A fetched runtime one byte off: non-zero, the sha256 named, nothing written.
      const bad = flipByte(readFileSync(RUNTIME));
      server.setRuntime(bad);
      const emptyCache = path.join(dir, "cache-2");
      const held = snapshot(work);
      const fetched = await regen(work, { ...env, BOARDS_CACHE: emptyCache });
      expect(fetched.status).not.toBe(0);
      expect(fetched.stderr).toContain(sha256(bad));
      expect(fetched.stderr).toContain(pinned);
      expect(snapshot(work)).toEqual(held);
      expect(existsSync(path.join(emptyCache, "support.js"))).toBe(false);

      // A cached runtime one byte off: the same.
      mkdirSync(path.join(dir, "cache-3"));
      writeFileSync(path.join(dir, "cache-3", "support.js"), bad);
      const cached = await regen(work, {
        ...env,
        BOARDS_CACHE: path.join(dir, "cache-3"),
      });
      expect(cached.status).not.toBe(0);
      expect(cached.stderr).toContain(sha256(bad));
      expect(snapshot(work)).toEqual(held);

      // Production names its runtime by path only: with an empty cache and
      // no canvas origin, regen says which variable to set.
      const prod = readJson<Manifest>(path.join(BOARDS, "manifest.json"));
      expect(prod.runtime.url).toMatch(/^[\w./-]+$/);
      expect(runtimeSource(prod, undefined, undefined)).toBeNull();
      expect(runtimeSource(prod, undefined, "https://canvas.invalid/x")).toBe(
        `https://canvas.invalid/x/${prod.runtime.url}`
      );
      await expect(
        runtimeBytes(prod, path.join(dir, "cache-4"), undefined, undefined)
      ).rejects.toThrow(/set BOARDS_RUNTIME_BASE/);
    } finally {
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    }

    // The shot picked from repeated captures is the same whatever order
    // they come in: warm-up captures before the region settles are dropped,
    // a rendering that turns up now and then beside an established one never
    // replaces it, and a region split evenly between two renderings gives
    // the lower sha256 in either phase. A third rendering fails.
    const a = Buffer.from("rendering a");
    const b = Buffer.from("rendering b");
    const c = Buffer.from("rendering c");
    const lowest = sha256(a) < sha256(b) ? a : b;
    const highest = lowest === a ? b : a;
    /** The sequence, then its last element for good, or cycled. */
    const feed = (seq: Buffer[], cycle = false) => {
      let i = 0;
      return async () =>
        cycle ? seq[i++ % seq.length] : seq[Math.min(i++, seq.length - 1)];
    };
    const pick = async (seq: Buffer[], cycle = false) =>
      (await pickShot(feed(seq, cycle))).toString();
    // Settling on one rendering after a warm-up: that one, either way round.
    expect(await pick([highest, highest, lowest])).toBe(lowest.toString());
    expect(await pick([lowest, lowest, highest])).toBe(highest.toString());
    expect(await pick([a, b, a, a, a])).toBe(a.toString());
    // Flipping evenly for good, in either phase: the lowest.
    for (const seq of [
      [highest, lowest],
      [lowest, highest],
    ])
      expect(await pick(seq, true), seq.map(String).join()).toBe(
        lowest.toString()
      );
    // An occasional other rendering, in every starting phase of the cycle,
    // even when it has the lower sha256: the established one.
    for (const [usual, odd, run] of [
      [highest, lowest, 6],
      [highest, lowest, 3],
      [lowest, highest, 6],
    ] as const) {
      const cycle = [...Array<Buffer>(run).fill(usual), odd];
      for (let phase = 0; phase < cycle.length; phase++) {
        const seq = [...cycle.slice(phase), ...cycle.slice(0, phase)];
        expect(
          await pick(seq, true),
          `${run} of ${usual} then ${odd}, from ${phase}`
        ).toBe(usual.toString());
      }
    }
    await expect(pickShot(feed([a, a, a, b, c]))).rejects.toThrow(
      "3 different renderings"
    );
    await expect(pickShot(feed([a, b, c], true))).rejects.toThrow(
      "3 different renderings"
    );
  });

  /** A small page with the measurement script, as boards and the site get it. */
  async function measuredPage(browser: Browser) {
    const page = await browser.newPage();
    await page.addInitScript({ path: INPAGE });
    // A navigation, so the init script runs (setContent would not).
    await page.goto(
      `data:text/html,${encodeURIComponent(
        '<main><section id="r"><h1>Heading</h1><p>Text</p></section></main>'
      )}`
    );
    return page;
  }
  type Fid = {
    __fidelity: {
      motionStart(): void;
      motionTake(s: unknown): { name: string; direction: string }[];
      hide(e: { selector: string; mode?: string }[]): void;
      reduce(s: unknown): number[];
    };
  };

  test("records motion as it plays", async ({ browser }) => {
    chromiumOnly();
    const page = await measuredPage(browser);
    try {
      const motion = await page.evaluate(async () => {
        const f = (window as unknown as Fid).__fidelity;
        f.motionStart();
        const h1 = document.querySelector("h1")!;
        // Turned round straight after animate(): it plays backwards.
        h1.animate(
          [
            { transform: "translateX(24px)", opacity: 0 },
            { transform: "none", opacity: 1 },
          ],
          { duration: 240, id: "turned" }
        ).reverse();
        // Built by hand and started with play(), done within a frame.
        const short = new Animation(
          new KeyframeEffect(
            document.querySelector("p"),
            [{ opacity: 0 }, { opacity: 1 }],
            { duration: 1 }
          ),
          document.timeline
        );
        short.id = "short";
        short.play();
        await new Promise((r) => setTimeout(r, 100));
        return f.motionTake({
          rows: [{ id: "r", selector: "#r", exclude: [], named: [] }],
          keys: { heading: "h1", text: "p" },
        });
      });
      expect(motion.map((m) => `${m.name} ${m.direction}`).sort()).toEqual([
        "animate:short fade-in",
        "animate:turned exit x+ fade-out",
      ]);
    } finally {
      await page.close();
    }
  });

  /** A page of the given body with the measurement script (PRV-34). */
  async function framePage(browser: Browser, body: string) {
    const page = await browser.newPage();
    await page.addInitScript({ path: INPAGE });
    await page.goto(
      `data:text/html,${encodeURIComponent(
        `<style>body{margin:0;font:16px/24px sans-serif}</style>${body}`
      )}`
    );
    return page;
  }
  const FRAME_KEYS = {
    heading: "h1, h2",
    control: "a[href], button",
    frame: "article, figure",
    image: "img",
    text: "p, figcaption",
  };
  type FrameQueryRow = {
    id: string;
    selector: string;
    exclude?: string[];
    named?: [string, string][];
    frames: { id: string; selector: string }[];
  };
  /** The page's measure of one row with its frame rows. */
  const measureFrames = (page: Page, row: FrameQueryRow) =>
    page.evaluate(
      ({ row, keys }) =>
        (
          window as unknown as {
            __fidelity: { measure(s: unknown): Capture };
          }
        ).__fidelity.measure({
          rows: [{ exclude: [], named: [], ...row }],
          keys,
        }).rows[row.id]!,
      { row, keys: FRAME_KEYS }
    );

  test("a frame row's one match must be shown", async ({ browser }) => {
    chromiumOnly();
    // PRV-34 fix #1: a hidden element keeps its box, but is no frame.
    const page = await framePage(
      browser,
      '<section id="r"><h2>Title</h2><figure id="f" style="height:200px"><p>Inside</p></figure><p>After</p></section>'
    );
    try {
      const row = {
        id: "r",
        selector: "#r",
        frames: [{ id: "F", selector: "figure" }],
      };
      const shown = await measureFrames(page, row);
      expect(shown.frames!.F).toMatchObject({ count: 1, key: "frame:0" });
      expect(shown.frames!.F.hidden).toBeUndefined();
      // Planted: the same figure, hidden.
      await page.evaluate(() => {
        document.getElementById("f")!.style.visibility = "hidden";
      });
      const hidden = await measureFrames(page, row);
      expect(hidden.frames!.F).toEqual({ count: 1, hidden: true });
      // The check names the row, on the side the hidden one is on.
      const where = { state: "default", width: "1440", theme: "light" };
      const d = { ...FRAME_ROW, id: "F", section: ["r"] };
      const ok = resolveFrames("r", where, [d], shown, shown, shown);
      expect(ok.failures).toEqual([]);
      expect(ok.frames.map((f) => f.id)).toEqual(["F"]);
      const bad = resolveFrames("r", where, [d], shown, shown, hidden);
      expect(bad.frames).toEqual([]);
      expect(bad.failures.map(describeFailure)).toEqual([
        "r [default, 1440, light] frame F built: expected one shown element matching figure, got a hidden element",
      ]);
    } finally {
      await page.close();
    }
  });

  test("frame rows on one element, or one inside another, are named", async ({
    browser,
  }) => {
    chromiumOnly();
    // PRV-34 fix #4: each element is one frame row's, so its height
    // difference is folded once.
    const page = await framePage(
      browser,
      '<section id="r"><article id="a"><figure id="f" style="height:200px"><p>Inside</p></figure></article><figure id="g" style="height:50px"></figure></section>'
    );
    try {
      const m = await measureFrames(page, {
        id: "r",
        selector: "#r",
        frames: [
          { id: "A", selector: "#f" },
          { id: "B", selector: "#r > article > figure" },
          { id: "C", selector: "article" },
          { id: "D", selector: "#g" },
        ],
      });
      const f = m.frames!;
      expect(f.A.el).toBe(f.B.el);
      expect(f.A.path).toContain(f.C.el);
      expect(f.D.el).not.toBe(f.A.el);
      expect(frameOverlap(f.B, f.A)).toBe("the same element as");
      expect(frameOverlap(f.A, f.C)).toBe("inside the element of");
      expect(frameOverlap(f.C, f.A)).toBe("holding the element of");
      expect(frameOverlap(f.D, f.A)).toBeNull();
      expect(frameOverlap(f.D, f.C)).toBeNull();
      // The same ids on a second measure of the page.
      const again = await measureFrames(page, {
        id: "r",
        selector: "#r",
        frames: [{ id: "A", selector: "#f" }],
      });
      expect(again.frames!.A.el).toBe(f.A.el);
    } finally {
      await page.close();
    }
  });

  test("motion is left out only inside the frame finally measured", async ({
    browser,
  }) => {
    chromiumOnly();
    // PRV-34 fix #6: the selector matches one figure while the note in it
    // plays, then another by the time the row is measured. The note's
    // motion is outside the frame compared, so it stays in.
    const page = await framePage(
      browser,
      '<section id="r"><figure id="a" class="on" style="height:80px"><p id="n">Note</p></figure><figure id="b" style="height:80px"><p id="m">Other</p></figure></section>'
    );
    try {
      const row = {
        id: "r",
        selector: "#r",
        exclude: [],
        named: [],
        frames: [{ id: "F", selector: "figure.on" }],
      };
      const motion = await page.evaluate(
        async ({ row, keys }) => {
          const f = (
            window as unknown as {
              __fidelity: {
                motionStart(): void;
                motionTake(s: unknown): Motion[];
              };
            }
          ).__fidelity;
          f.motionStart();
          const fade = (id: string, name: string) =>
            document
              .getElementById(id)!
              .animate([{ opacity: 0 }, { opacity: 1 }], {
                duration: 1,
                id: name,
              });
          fade("n", "early");
          await new Promise((r) => setTimeout(r, 100));
          const early = f.motionTake({ rows: [row], keys });
          document.getElementById("a")!.classList.remove("on");
          document.getElementById("b")!.classList.add("on");
          fade("m", "late");
          await new Promise((r) => setTimeout(r, 100));
          return [...early, ...f.motionTake({ rows: [row], keys })];
        },
        { row, keys: FRAME_KEYS }
      );
      const m = await measureFrames(page, row);
      const held = [m.frames!.F.el!];
      const where = { state: "default", width: "1440", theme: "light" };
      const bound = boundMotion("r", where, motion, new Map(), held, m.keyEls!);
      expect(bound.failures).toEqual([]);
      expect(bound.motion.map((x) => x.name)).toEqual(["animate:early"]);
      // The record kept carries no page ids once bound.
      expect(bound.motion[0]).not.toHaveProperty("in");
      expect(bound.motion[0]).not.toHaveProperty("at");
    } finally {
      await page.close();
    }
  });

  /**
   * PRV-39: the motion a gallery's photo swap leaves, as "key direction
   * duration". Its photos swap with `transition`, and the motion is taken
   * before the swap's animations begin, while they run, or once they have
   * ended. With `twice`, a first swap settles before the second, as
   * runStepsAtRest does.
   */
  /**
   * A swap's fades run by the page with `animate()` rather than by a CSS
   * transition: each photo's opacity between `values` (shown, hidden), on
   * `easing`, changed to `retime` before the first frame if given.
   */
  interface Animated {
    values: [number, number];
    easing: string;
    retime?: string;
  }

  async function swapMotion(
    browser: Browser,
    transition: string,
    wait: "none" | "frames" | "end",
    twice: boolean,
    animated?: Animated
  ): Promise<string[]> {
    const img = (id: string, off: boolean) =>
      `<img id="${id}"${off ? ' class="off"' : ""} alt="" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">`;
    const page = await framePage(
      browser,
      `<style>img{position:absolute;inset:0;width:40px;height:40px;transition:${transition}}.off{opacity:0}</style>` +
        `<section id="r"><figure style="position:relative;height:80px">${img("z", true)}${img("a", false)}${img("b", true)}${img("c", true)}</figure></section>`
    );
    try {
      const motion = await page.evaluate(
        async ({ row, keys, wait, twice, animated }) => {
          const f = (
            window as unknown as {
              __fidelity: {
                motionStart(): void;
                motionSweep(): void;
                settle(): Promise<void>;
                motionTake(s: unknown): Motion[];
              };
            }
          ).__fidelity;
          const frame = () => new Promise((r) => requestAnimationFrame(r));
          const swap = (from: string, to: string) => {
            document.getElementById(from)!.classList.add("off");
            document.getElementById(to)!.classList.remove("off");
            if (!animated) return;
            const [shown, hidden] = animated.values;
            for (const [id, a, b] of [
              [from, shown, hidden],
              [to, hidden, shown],
            ] as const) {
              const anim = document
                .getElementById(id)!
                .animate([{ opacity: a }, { opacity: b }], {
                  duration: 200,
                  easing: animated.easing,
                });
              if (animated.retime)
                anim.effect!.updateTiming({ easing: animated.retime });
            }
          };
          f.motionStart();
          swap("a", "b");
          if (twice) {
            await frame();
            f.motionSweep();
            await f.settle();
            swap("b", "c");
          }
          if (wait === "frames") for (let i = 0; i < 3; i++) await frame();
          if (wait === "end") {
            await Promise.all(document.getAnimations().map((a) => a.finished));
            await frame();
          }
          return f.motionTake({ rows: [row], keys });
        },
        {
          row: { id: "r", selector: "#r", exclude: [], named: [] },
          keys: FRAME_KEYS,
          wait,
          twice,
          animated,
        }
      );
      return motion.map((m) => `${m.key} ${m.direction} ${m.duration}`);
    } finally {
      await page.close();
    }
  }

  for (const [swaps, expected] of [
    ["one swap", ["image:0 fade-out 200", "image:1 fade-in 200"]],
    [
      "a swap after a settled one",
      [
        "frame:0 fade-out 200",
        "image:0 fade-in 200",
        "image:0 fade-out 200",
        "image:1 fade-in 200",
      ],
    ],
  ] as const)
    for (const [when, wait] of [
      ["before the fades begin", "none"],
      ["while they run", "frames"],
      ["once they have ended", "end"],
    ] as const)
      test(`fades go to their own keys, ${swaps}, taken ${when}`, async ({
        browser,
      }) => {
        chromiumOnly();
        // PRV-39: a gallery swaps its photos with a fade-out and a fade-in. A
        // fade holds its photo at opacity 0 before it begins or once it has
        // ended, and a slow host takes the motion at either; each of the
        // last swap's fades still goes to its own photo. A two-click state
        // settles the first swap before the second, as runStepsAtRest does:
        // the photo that swap faded out has ended hidden on every host, so
        // it is no key and its fade goes to the frame. The idle photo,
        // hidden with no fade, is no key either.
        const got = await swapMotion(
          browser,
          "opacity 200ms",
          wait,
          swaps !== "one swap"
        );
        expect(got).toEqual(expected);
      });

  for (const [cut, transition] of [
    ["a stepped swap", "opacity 200ms steps(1, end)"],
    ["an instant swap", "none"],
  ] as const)
    for (const [swaps, fades] of [
      ["one swap", ["image:0 fade-out 200", "image:1 fade-in 200"]],
      [
        "a swap after a settled one",
        [
          "frame:0 fade-out 200",
          "image:0 fade-in 200",
          "image:0 fade-out 200",
          "image:1 fade-in 200",
        ],
      ],
    ] as const)
      for (const [when, wait] of [
        ["before the swap begins", "none"],
        ["while it runs", "frames"],
        ["once it has ended", "end"],
      ] as const)
        test(`a cut is no fade, ${cut}, ${swaps}, taken ${when}`, async ({
          browser,
        }) => {
          chromiumOnly();
          // PRV-39: the photos snap from one to the other. A stepped
          // transition runs for 200 ms but holds each photo's opacity and
          // then snaps it: each is a cut on its own photo, never a fade. An
          // instant swap runs nothing at all.
          const got = await swapMotion(
            browser,
            transition,
            wait,
            swaps !== "one swap"
          );
          expect(got).toEqual(
            transition === "none"
              ? []
              : fades.map((f) => f.replace("fade", "cut"))
          );
        });

  for (const [what, animated, kind] of [
    ["a fade run by the page", { values: [1, 0], easing: "linear" }, "fade"],
    [
      "a fade the page makes a step before its first frame",
      { values: [1, 0], easing: "linear", retime: "steps(1, end)" },
      "cut",
    ],
    [
      "a step from 1 to 0.3",
      { values: [1, 0.3], easing: "steps(1, start)" },
      "cut",
    ],
    [
      "a step from 0.21 to 0.05",
      { values: [0.21, 0.05], easing: "steps(1, start)" },
      "cut",
    ],
  ] as const)
    for (const [when, wait] of [
      ["before the swap begins", "none"],
      ["while it runs", "frames"],
      ["once it has ended", "end"],
    ] as const)
      test(`a page's own swap is told as it plays, ${what}, taken ${when}`, async ({
        browser,
      }) => {
        chromiumOnly();
        // PRV-39: the page runs each photo's opacity change itself. A
        // linear change fades. One retimed to a step before it is drawn,
        // or stepped between fractional opacities whose difference does
        // not round back exactly, only jumps: a cut, never a fade.
        const got = await swapMotion(browser, "none", wait, false, {
          values: [...animated.values],
          easing: animated.easing,
          ...("retime" in animated ? { retime: animated.retime } : {}),
        });
        expect(got).toEqual([
          `image:0 ${kind}-out 200`,
          `image:1 ${kind}-in 200`,
        ]);
      });

  test("a frame's copy is left out, root or not", async ({ browser }) => {
    chromiumOnly();
    // PRV-34 fix #10: a row whose own element is the frame reads no copy
    // without it.
    const page = await framePage(
      browser,
      '<figure id="r" style="height:120px"><p>Inside the root</p></figure>' +
        '<section id="s"><h2>Title</h2><figure style="height:120px"><img alt="one" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="40" height="40"><button aria-pressed="true">Zoom</button></figure><p>After</p></section>'
    );
    try {
      const root = await measureFrames(page, {
        id: "r",
        selector: "#r",
        frames: [{ id: "F", selector: "figure" }],
      });
      expect(root.copy).toBe("Inside the root");
      expect(root.frames!.F.count).toBe(1);
      expect(root.frameCopy).toBe("");
      const inner = await measureFrames(page, {
        id: "s",
        selector: "#s",
        frames: [{ id: "F", selector: "figure" }],
      });
      expect(inner.frameCopy).toBe("Title After");
    } finally {
      await page.close();
    }
  });

  test("hides what a later ticket adds, mounted before or after", async ({
    browser,
  }) => {
    chromiumOnly();
    const page = await measuredPage(browser);
    try {
      // A hide holds for elements mounted after it, as a picked plate's
      // interior is: removed, or hidden in place.
      const styles = await page.evaluate(() => {
        const f = (window as unknown as Fid).__fidelity;
        f.hide([
          { selector: ".inside", mode: "remove" },
          { selector: ".drawing", mode: "hide" },
        ]);
        const add = (cls: string) => {
          const el = document.createElement("div");
          el.className = cls;
          el.textContent = cls;
          document.querySelector("#r")!.append(el);
          return getComputedStyle(el);
        };
        const inside = add("inside");
        const drawing = add("drawing");
        return [inside.display, drawing.visibility];
      });
      expect(styles).toEqual(["none", "hidden"]);
    } finally {
      await page.close();
    }
  });

  test("omission keeps what shares the marker's place", async ({ browser }) => {
    chromiumOnly();
    // PRV-28: a whole-element omission leaves out the element bearing the
    // marker, and a wrapper only when the wrapper holds nothing else.
    const page = await browser.newPage();
    try {
      await page.addInitScript({ path: INPAGE });
      await page.goto(
        `data:text/html,${encodeURIComponent(
          [
            "<main>",
            // Beside an icon-only control: the marker goes, the control stays.
            '<section id="a"><div class="wrap"><p class="m">Sample</p>',
            '<button aria-label="Open"><svg width="16" height="16"><rect width="16" height="16"/></svg></button>',
            "</div><p>Other</p></section>",
            // Sharing an element with other text: that element stays whole;
            // an element of its own inside a line goes, the line stays.
            '<section id="b"><p class="shared">Illustrative wording and the line it marks</p>',
            '<p class="line">The line <span class="m">Illustrative wording</span></p></section>',
            // A wrapper left holding nothing else goes with the marker.
            '<section id="c"><div class="foot"><p>Sample</p></div><p>Kept</p></section>',
            "</main>",
          ].join("")
        )}`
      );
      const keys = loadBoards(BOARDS).sections.keys;
      const seen = await page.evaluate((keys) => {
        const f = (window as unknown as Fid).__fidelity;
        const counts = f.reduce({
          entries: [
            { selector: "#a", mode: "omit", text: "Sample" },
            { selector: "#b", mode: "omit", text: "Illustrative wording" },
            { selector: "#c", mode: "omit", text: "Sample" },
          ],
          keys,
        });
        const shown = (sel: string) => {
          const el = document.querySelector(sel)!;
          const r = el.getBoundingClientRect();
          return r.width > 1 && r.height > 1;
        };
        return {
          counts,
          omitted: [...document.querySelectorAll("[data-fidelity-omit]")].map(
            (el) => `${el.closest("section")!.id} ${el.className}`
          ),
          shown: ["#a .wrap", "#a button", "#b .shared", "#b .line", "#c"].map(
            (s) => [s, shown(s)]
          ),
          line: (
            document.querySelector("#b .line") as HTMLElement
          ).innerText.trim(),
        };
      }, keys);
      expect(seen.counts).toEqual([1, 1, 1]);
      expect(seen.omitted.sort()).toEqual(["a m", "b m", "c foot"]);
      expect(Object.fromEntries(seen.shown)).toEqual({
        "#a .wrap": true,
        "#a button": true,
        "#b .shared": true,
        "#b .line": true,
        "#c": true,
      });
      expect(seen.line).toBe("The line");
    } finally {
      await page.close();
    }
  });

  /** The share of a shot's pixels that are its commonest colour. */
  async function flatness(page: Page, image: Buffer, type: string) {
    return page.evaluate(
      async ([data, mime]) => {
        const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
        const bm = await createImageBitmap(new Blob([bytes], { type: mime }));
        const canvas = new OffscreenCanvas(bm.width, bm.height);
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(bm, 0, 0);
        const px = ctx.getImageData(0, 0, bm.width, bm.height).data;
        const count = new Map<number, number>();
        for (let i = 0; i < px.length; i += 4) {
          const k =
            ((px[i] >> 3) << 10) | ((px[i + 1] >> 3) << 5) | (px[i + 2] >> 3);
          count.set(k, (count.get(k) ?? 0) + 1);
        }
        return Math.max(...count.values()) / (px.length / 4);
      },
      [image.toString("base64"), type] as const
    );
  }
  /** One flat colour: what a shot outside a view transition's frame shows. */
  const FLAT = 0.995;

  test("holds an in-flight state at one recorded frame", async () => {
    chromiumOnly();
    test.setTimeout(120_000);
    const fx = loadBoards(CANVAS);
    const manifest = readJson<Manifest>(path.join(CANVAS, "manifest.json"));
    const board = "fx-desktop.dc.html";
    const bt = boardThemes(fx.sections, board, "1440").find(
      (t) => t.theme === "light"
    )!;
    const queries = rowQueries(bt.rows, fx.sections.rows, "board");
    const browser = await chromium.launch({ args: RASTER_ARGS });
    try {
      const scratch = await browser.newPage();
      const run = async (state: string) => {
        const ctx = await boardContext(
          browser,
          fx.sections,
          CANVAS,
          manifest,
          readFileSync(RUNTIME),
          { width: "1440", reducedMotion: false }
        );
        try {
          const page = await ctx.newPage();
          await load(page, `${BOARD_ORIGIN}/${board}`, fx.sections.clock);
          const capture = await captureState(
            page,
            fx.sections,
            queries,
            { state, theme: "light", toggle: false },
            "board"
          );
          const shots: Record<string, string> = {};
          const flat: Record<string, number> = {};
          for (const [id, row] of Object.entries(capture.rows)) {
            if (!row) continue;
            const png = await shoot(page, row.box, capture.frame);
            shots[id] = sha256(png);
            flat[id] = await flatness(scratch, png, "image/png");
          }
          return { capture, shots, flat };
        } finally {
          await ctx.close();
        }
      };
      const settled = await run("default");
      const first = await run("theme-reveal");
      const again = await run("theme-reveal");

      // Held at the recorded fraction, framed by the viewport, and the same
      // frame each time: the same measurements and the same shot bytes.
      expect(first.capture.frame).toEqual({
        at: IN_FLIGHT_AT,
        viewport: [0, 0, 1440, 900],
      });
      expect(again.capture).toEqual(first.capture);
      expect(again.shots).toEqual(first.shots);

      // A row outside the viewport is not in the frame; one inside is.
      for (const [id, row] of Object.entries(settled.capture.rows)) {
        if (!row) continue;
        const out = row.box[1] >= 900;
        expect(first.capture.rows[id] === null, id).toBe(out);
      }
      expect(Object.keys(first.shots)).toContain("fx/range");

      // No shot is one flat colour unless the row is flat when settled too
      // (the fixture's opener text has no visible glyphs).
      for (const [id, share] of Object.entries(first.flat))
        if (share > FLAT)
          expect(
            settled.flat[id],
            `${id} is blank in flight only`
          ).toBeGreaterThan(FLAT);
      expect(first.flat["fx/range"]).toBeLessThan(FLAT);
      // Mid-reveal: the frame is neither theme alone.
      expect(first.shots["fx/range"]).not.toBe(settled.shots["fx/range"]);

      // The committed references: every in-flight capture with motion records
      // its frame, and none of its shots is blank where the settled state is
      // not.
      const real = loadBoards(BOARDS);
      let inFlight = 0;
      for (const [name, ref] of Object.entries(real.spec.boards))
        for (const [key, capture] of Object.entries(ref.captures)) {
          const state = key.split("/")[1].replace(/\+pre-.*|-rm$/g, "");
          if (!real.sections.states[state]?.inFlight) continue;
          // Reduced motion has no reveal to hold: the page as it lands.
          if (!key.endsWith("-rm"))
            expect(capture.frame, `${name} ${key}`).toBeDefined();
          const theme = key.split("/")[0];
          const base = ref.captures[`${theme}/default`];
          for (const [id, row] of Object.entries(capture.rows)) {
            if (!row?.shot) continue;
            inFlight++;
            const share = await flatness(
              scratch,
              readFileSync(path.join(BOARDS, row.shot)),
              "image/webp"
            );
            if (share <= FLAT) continue;
            const plain = base?.rows[id]?.shot;
            const plainShare = plain
              ? await flatness(
                  scratch,
                  readFileSync(path.join(BOARDS, plain)),
                  "image/webp"
                )
              : 0;
            expect(plainShare, `${name} ${key} ${id} is blank`).toBeGreaterThan(
              FLAT
            );
          }
        }
      expect(inFlight).toBeGreaterThan(0);
    } finally {
      await browser.close();
    }
  });

  test.describe("against the fixture site", () => {
    let server: FixtureServer;
    test.beforeAll(async () => {
      server = await startFixtureServer();
    });
    test.afterAll(async () => {
      await server.close();
    });

    const fixture = () => loadBoards(CANVAS);
    const W: Record<
      "L1" | "D1" | "L3" | "D3",
      Pick<Only, "widths" | "themes">
    > = {
      L1: { widths: ["1440"], themes: ["light"] },
      D1: { widths: ["1440"], themes: ["dark"] },
      L3: { widths: ["390"], themes: ["light"] },
      D3: { widths: ["390"], themes: ["dark"] },
    };
    const boardFor = (width: string, theme: string) =>
      width === "390"
        ? "fx-phone.dc.html"
        : theme === "dark"
          ? "fx-dark-desktop.dc.html"
          : "fx-desktop.dc.html";
    const refRow = (width: string, theme: string, state: string, row: string) =>
      fixture().spec.boards[boardFor(width, theme)].captures[
        `${theme}/${state}`
      ].rows[row]!;

    async function check(
      browser: Browser,
      drift: string | Drift | null,
      only: Only,
      boards?: CheckOptionsBoards
    ) {
      server.setDrift(typeof drift === "string" ? DRIFTS[drift] : drift);
      try {
        return await checkSite({
          dir: CANVAS,
          baseURL: server.url,
          browser,
          only,
          boards,
        });
      } finally {
        server.setDrift(null);
      }
    }

    /** The failure the scenario expects, named in full. */
    function expectFailure(failures: Failure[], want: Want, label: string) {
      const hit = failures.find(
        (f) =>
          (typeof want.property === "string"
            ? f.property === want.property
            : want.property.test(f.property)) &&
          (want.section === undefined || f.section === want.section) &&
          (want.state === undefined || f.state === want.state) &&
          (want.width === undefined || f.width === want.width) &&
          (want.theme === undefined || f.theme === want.theme) &&
          (want.expected === undefined ||
            String(f.expected) === String(want.expected)) &&
          (want.actual === undefined ||
            String(f.actual) === String(want.actual))
      );
      expect(
        hit,
        `${label}: no failure like ${JSON.stringify(want)} in\n${failures.map(describeFailure).join("\n")}`
      ).toBeDefined();
      const text = describeFailure(hit!);
      for (const part of [
        hit!.section,
        hit!.state,
        hit!.width,
        hit!.theme,
        hit!.property,
        String(hit!.expected),
        String(hit!.actual),
      ])
        expect(text).toContain(part);
    }

    test("catches each kind of drift", async ({ browser }) => {
      chromiumOnly();
      test.setTimeout(30 * 60_000);
      const fx = fixture();

      // The unchanged fixture passes everywhere: every built row, state,
      // width and theme, with motion on and reduced.
      const clean = await check(browser, null, {});
      expect(clean.failures.map(describeFailure)).toEqual([]);
      expect(clean.undrawn).toEqual(["fx/footer at 390"]);
      for (const w of ["1440", "390"])
        for (const t of ["light", "dark"])
          expect(
            clean.checked.some((c) => c.endsWith(`${w} ${t}`)),
            `${w} ${t}`
          ).toBe(true);
      expect(clean.checked).toContain("fx/range tab-2-rm 390 dark");

      // Partial build: fx/notes is unbuilt and absent from the site, between
      // two built rows. The unchanged run above skipped the gaps beside it;
      // built, it would be missing.
      const order = Object.entries(
        fx.spec.boards["fx-desktop.dc.html"].captures["light/default"].rows
      )
        .filter(([, r]) => r)
        .sort((a, b) => a[1]!.order - b[1]!.order)
        .map(([id]) => id);
      expect(
        order.slice(
          order.indexOf("fx/gallery"),
          order.indexOf("fx/gallery") + 3
        )
      ).toEqual(["fx/gallery", "fx/notes", "fx/list"]);
      const allBuilt: Sections = {
        ...fx.sections,
        rows: fx.sections.rows.map((r) => ({ ...r, built: true })),
      };
      const notes = await check(
        browser,
        null,
        {
          ...W.L1,
          states: ["default"],
          rm: false,
          rows: ["fx/gallery", "fx/notes", "fx/list"],
        },
        { sections: allBuilt }
      );
      expectFailure(
        notes.failures,
        { section: "fx/notes", property: "drawn", actual: "missing" },
        "unbuilt row once built"
      );
      // An in-scope element still fails in the partial build.
      const inScope = await check(browser, "text-colour", {
        ...W.L1,
        rows: ["fx/opener"],
        states: ["default"],
        rm: false,
      });
      expectFailure(
        inScope.failures,
        {
          section: "fx/opener",
          property: "key text:0 color",
          actual: "rgba(18, 52, 86, 1)",
        },
        "in-scope drift"
      );

      // Each case runs at both widths and both themes in one check; the
      // expected failure is named per combination, with the reference's own
      // values, or the combination must pass.
      type Combo = { width: "1440" | "390"; theme: "light" | "dark" };
      const COMBOS: Combo[] = (["1440", "390"] as const).flatMap((width) =>
        (["light", "dark"] as const).map((theme) => ({ width, theme }))
      );
      type Expect = (c: Combo) => Want | "pass" | null;
      type Case = [drift: string, only: Only, want: Expect | "pass"];
      const rowsIn = (rows: string[], states: string[], rm = false): Only => ({
        rows,
        states,
        rm,
      });
      const opener = (rm = false) => rowsIn(["fx/opener"], ["default"], rm);
      const ref = (c: Combo, row: string, state = "default") =>
        refRow(c.width, c.theme, state, row);
      const key = (c: Combo, row: string, k: string, state = "default") =>
        ref(c, row, state).keys.find((x) => x.key === k)!;
      const tokens = (c: Combo) =>
        fixture().spec.boards[boardFor(c.width, c.theme)].captures[
          `${c.theme}/default`
        ].tokens;
      /** Copy as a control failure quotes it: 60 characters at most. */
      const quoted = (t: string) =>
        JSON.stringify(t.length > 60 ? `${t.slice(0, 57)}...` : t);
      const list = (v: (string | number)[]) =>
        v.length ? v.map(String).join(", ") : "nothing";
      const gapBetween = (c: Combo, row: string, a: string, b: string) => {
        const ka = key(c, row, a);
        const kb = key(c, row, b);
        return Math.round((kb.box[1] - (ka.box[1] + ka.box[3])) * 100) / 100;
      };
      const rowGap = (c: Combo, a: string, b: string) =>
        ref(c, b).box[1] - (ref(c, a).box[1] + ref(c, a).box[3]);
      const pinned = readJson<Manifest>(path.join(CANVAS, "manifest.json"));
      const phoneOnly =
        (want: Expect): Expect =>
        (c) =>
          c.width === "390" ? want(c) : null;
      const darkOnly =
        (want: Expect): Expect =>
        (c) =>
          c.theme === "dark" ? want(c) : null;
      const photoControl =
        (control: string, state: string, row = "fx/gallery"): Expect =>
        (c) => ({
          section: row,
          state,
          property: "control photo",
          expected: `${control} shows another photo (board: ${list(ref(c, row).shows.photos)} to ${list(ref(c, row, state).shows.photos)})`,
          actual: `it stays ${list(ref(c, row).shows.photos)}`,
        });

      const plateControl =
        (control: string, state: string): Expect =>
        (c) => ({
          section: "fx/range",
          state,
          property: "control plate",
          expected: `${control} shows another plate (board: ${list(ref(c, "fx/range").shows.slides)} to ${list(ref(c, "fx/range", state).shows.slides)})`,
          actual: `it stays ${list(ref(c, "fx/range").shows.slides)}`,
        });
      const altFont = `alt-font.woff2 with sha256 ${sha256(
        readFileSync(path.join(CANVAS, "../site/alt-font.woff2"))
      )}`;

      const cases: Case[] = [
        // One thing each, named with its value.
        [
          "moved-10",
          opener(),
          (c) => ({
            section: "fx/opener",
            state: "default",
            property: "box x",
            expected: ref(c, "fx/opener").box[0],
            actual: ref(c, "fx/opener").box[0] + 10,
          }),
        ],
        [
          "order-swap",
          rowsIn(["fx/range", "fx/gallery"], ["default"]),
          () => ({
            section: "fx/range",
            property: "order",
            expected: "fx/range, fx/gallery",
            actual: "fx/gallery, fx/range",
          }),
        ],
        // Rendered order, across the unbuilt notes: the DOM is unchanged.
        [
          "css-order-swap",
          rowsIn(["fx/gallery", "fx/list"], ["default"]),
          () => ({
            section: "fx/gallery",
            property: "order",
            expected: "fx/gallery, fx/list",
            actual: "fx/list, fx/gallery",
          }),
        ],
        [
          "gap-6",
          rowsIn(["fx/range", "fx/gallery"], ["default"]),
          (c) => ({
            section: "fx/gallery",
            property: "gap after fx/range",
            expected: rowGap(c, "fx/range", "fx/gallery"),
            actual: rowGap(c, "fx/range", "fx/gallery") + 6,
          }),
        ],
        [
          "token",
          opener(),
          (c) => ({
            property: "token --accent",
            expected: tokens(c)["--accent"],
            actual: "rgba(255, 0, 0, 1)",
          }),
        ],
        [
          "font-size",
          opener(),
          (c) => ({
            property: "key heading:0 font-size",
            expected: key(c, "fx/opener", "heading:0").type!.size,
            actual: 57,
          }),
        ],
        [
          "word",
          opener(),
          (c) => ({
            property: "copy",
            expected: JSON.stringify(ref(c, "fx/opener").copy),
            actual: JSON.stringify(
              ref(c, "fx/opener").copy.replace(
                "made to be measured",
                "made to be checked"
              )
            ),
          }),
        ],
        [
          "frame-narrower",
          rowsIn(["fx/gallery"], ["default"]),
          (c) => ({
            property: "key image:0 width",
            expected: key(c, "fx/gallery", "image:0").box[2],
            actual: key(c, "fx/gallery", "image:0").box[2] - 10,
          }),
        ],
        [
          "no-animation",
          opener(),
          () => ({
            property: "motion heading:0 rise",
            expected: "enter y+ fade-in 560ms",
            actual: "does not run",
          }),
        ],
        [
          "duration-doubled",
          rowsIn(["fx/range"], ["tab-2"]),
          () => ({
            state: "tab-2",
            property: "motion frame:0 enter x+ fade-in duration",
            expected: "240ms",
            actual: "480ms",
          }),
        ],
        [
          "wrong-side",
          rowsIn(["fx/range"], ["tab-2"]),
          () => ({
            state: "tab-2",
            property: "motion frame:0 direction",
            expected: "plate-from-right enter x+ fade-in",
            actual: "plate-from-left enter x- fade-in",
          }),
        ],
        // Played backwards: the same keyframes, the other way.
        [
          "plate-reversed",
          rowsIn(["fx/range"], ["tab-2"]),
          () => ({
            state: "tab-2",
            property: "motion frame:0 direction",
            expected: "plate-from-right enter x+ fade-in",
            actual: "plate-from-right exit x+ fade-out",
          }),
        ],
        // The theme circle shrinking onto the toggle instead of growing.
        [
          "reveal-shrinks",
          rowsIn(["fx/header"], ["theme-reveal"]),
          (c) => {
            // Named as the toggle reads once the reveal has started.
            const button = `button[Switch to the ${c.theme} theme]`;
            return {
              section: "fx/header",
              state: "theme-reveal",
              property: "motion page direction",
              expected: `theme-reveal grow@${button}`,
              actual: `theme-reveal shrink@${button}`,
            };
          },
        ],
        // A row's motion in a state that is not its own.
        [
          "opener-moves-on-tab",
          rowsIn(["fx/opener", "fx/range"], ["tab-2"]),
          () => ({
            section: "fx/opener",
            state: "tab-2",
            property: "motion text:0 fade-in",
            expected: "no motion",
            actual: "fade-in 300ms",
          }),
        ],
        [
          "rm-animation",
          opener(true),
          () => ({
            state: "default-rm",
            property: "reduced motion",
            expected: "no animation",
            actual: "rise on heading:0",
          }),
        ],
        // Web Animations, and motion started by the first theme toggle.
        [
          "rm-waapi",
          opener(true),
          () => ({
            section: "fx/opener",
            state: "default-rm",
            property: "reduced motion",
            expected: "no animation",
            actual: "animate:effect on heading:0",
          }),
        ],
        // A short effect started by play(), finished before any sweep.
        [
          "rm-play",
          opener(true),
          () => ({
            section: "fx/opener",
            state: "default-rm",
            property: "reduced motion",
            expected: "no animation",
            actual: "animate:effect on heading:0",
          }),
        ],
        [
          "rm-toggle-motion",
          rowsIn(["fx/header"], ["default"], true),
          darkOnly(() => ({
            section: "fx/header",
            state: "default-rm",
            property: "reduced motion",
            expected: "no animation",
            actual: "fade-in on row",
          })),
        ],
        // Each control's visible result, against the state it starts from.
        [
          "tab-dead",
          rowsIn(["fx/range"], ["default", "tab-2"]),
          () => ({
            state: "tab-2",
            property: "control plate",
            expected:
              '"Two" shows another plate (board: 1 of 3: One to 2 of 3: Two)',
            actual: "it stays 1 of 3: One",
          }),
        ],
        [
          "plate-next-dead",
          rowsIn(["fx/range"], ["default", "plate-next"]),
          plateControl('"Next plate"', "plate-next"),
        ],
        [
          "plate-prev-dead",
          rowsIn(["fx/range"], ["default", "plate-prev"]),
          plateControl('"Previous plate"', "plate-prev"),
        ],
        [
          "gallery-dead",
          rowsIn(["fx/gallery"], ["default", "gallery-2"]),
          photoControl('"Next photo"', "gallery-2"),
        ],
        // The counter and thumbnail move and the picture does not: still a fail.
        [
          "gallery-counter-only",
          rowsIn(["fx/gallery"], ["default", "gallery-2"]),
          photoControl('"Next photo"', "gallery-2"),
        ],
        [
          "thumb-dead",
          rowsIn(["fx/gallery"], ["default", "photo-2-of-3"]),
          photoControl('"Photo 2 of 3"', "photo-2-of-3"),
        ],
        [
          "holly-dead",
          rowsIn(["fx/holly"], ["default", "holly-2"]),
          photoControl('"Next photo of Holly"', "holly-2", "fx/holly"),
        ],
        [
          "treat-dead",
          rowsIn(["fx/holly"], ["default", "holly-treat"]),
          (c) => ({
            section: "fx/holly",
            state: "holly-treat",
            property: "control copy",
            expected: '"Give Holly a treat" changes the text',
            actual: `the text stays ${quoted(ref(c, "fx/holly").copy)}`,
          }),
        ],
        [
          "contact-dead",
          rowsIn(["fx/contact"], ["default", "contact-sent"]),
          (c) => ({
            section: "fx/contact",
            state: "contact-sent",
            property: "control copy",
            expected: '"Send message" changes the text',
            actual: `the text stays ${quoted(ref(c, "fx/contact").copy)}`,
          }),
        ],
        [
          "contact-error-dead",
          rowsIn(["fx/contact"], ["default", "contact-error"]),
          (c) => ({
            section: "fx/contact",
            state: "contact-error",
            property: "control copy",
            expected: '"Send message" changes the text',
            actual: `the text stays ${quoted(ref(c, "fx/contact").copy)}`,
          }),
        ],
        // Back must undo forward, not merely differ from the first state.
        [
          "chips-back-dead",
          rowsIn(["fx/range"], ["chips-forward", "chips-back"]),
          phoneOnly((c) => {
            const fwd = ref(c, "fx/range", "chips-forward").shows.scroll;
            const back = ref(c, "fx/range", "chips-back").shows.scroll;
            return {
              state: "chips-back",
              property: "control scroll",
              expected: `"Scroll the categories back" scrolls back (board: ${list(fwd)} to ${list(back)})`,
              actual: `it does not scroll (${list(fwd)} to ${list(fwd)})`,
            };
          }),
        ],
        [
          "filter-dead",
          rowsIn(["fx/list"], ["default", "filter-live"]),
          (c) => ({
            state: "filter-live",
            property: "control copy",
            expected: '"Live" changes the text',
            actual: `the text stays ${quoted(ref(c, "fx/list").copy)}`,
          }),
        ],
        [
          "writing-dead",
          rowsIn(["fx/list"], ["default"]),
          () => ({
            section: "fx/list",
            property: 'link a[href="/blog/work"]',
            expected: "/blog/work",
            actual: "/",
          }),
        ],
        [
          "toggle-dead",
          opener(),
          darkOnly(() => ({
            property: "control",
            expected: '"Switch to the dark theme" switches the theme',
            actual: "no visible change",
          })),
        ],
        // Only the picture inside a frame changes: it passes.
        [
          "picture-only",
          rowsIn(["fx/gallery"], ["default", "gallery-2"]),
          "pass",
        ],
        // The site's fonts: the pinned files, loaded.
        [
          "fonts-wrong",
          opener(),
          () => ({
            section: "fx/opener",
            property: "font red hat text 400 700",
            expected: "a pinned red hat text file",
            actual: altFont,
          }),
        ],
        [
          "fonts-missing",
          opener(),
          () => ({
            section: "fx/opener",
            property: "font red hat text 400 700",
            expected: "loaded from a pinned file",
            actual: "failed to load missing.woff2",
          }),
        ],
        // The pinned file behind a local() source, and another font inline.
        [
          "fonts-local",
          opener(),
          () => ({
            section: "fx/opener",
            property: "font red hat text 400 700",
            expected: "loaded from a pinned file",
            actual: "a local() source: whatever font the machine has",
          }),
        ],
        [
          "fonts-inline",
          opener(),
          () => ({
            section: "fx/opener",
            property: "font red hat text 400 700",
            expected: "loaded from a pinned file",
            actual: "loaded from no file the site served",
          }),
        ],
        // Fonts are checked in every state, reduced motion included.
        [
          "fonts-wrong-rm",
          opener(true),
          () => ({
            section: "fx/opener",
            state: "default-rm",
            property: "font red hat text 400 700",
            expected: "a pinned red hat text file",
            actual: altFont,
          }),
        ],
        [
          "fonts-wrong-on-tab",
          rowsIn(["fx/range"], ["tab-2"]),
          () => ({
            section: "fx/range",
            state: "tab-2",
            property: "font red hat text 400 700",
            expected: "a pinned red hat text file",
            actual: altFont,
          }),
        ],
        // Every other property in scope.
        [
          "font-family",
          opener(),
          () => ({
            property: "key text:0 font-family",
            expected: "red hat text",
            actual: "serif",
          }),
        ],
        [
          "font-weight",
          opener(),
          () => ({
            property: "key heading:0 font-weight",
            expected: 600,
            actual: 700,
          }),
        ],
        [
          "text-colour",
          opener(),
          (c) => ({
            property: "key text:0 color",
            expected: key(c, "fx/opener", "text:0").color,
            actual: "rgba(18, 52, 86, 1)",
          }),
        ],
        [
          "background",
          rowsIn(["fx/range"], ["default"]),
          (c) => ({
            property: "key control:0 background",
            expected: key(c, "fx/range", "control:0").background,
            actual: "rgba(18, 52, 86, 1)",
          }),
        ],
        [
          "border",
          rowsIn(["fx/header"], ["default"]),
          () => ({ property: /^key control:\d+ border$/ }),
        ],
        [
          "frame-ratio",
          rowsIn(["fx/gallery"], ["default"]),
          (c) => ({
            property: "key image:0 aspect ratio",
            expected: key(c, "fx/gallery", "image:0").ratio,
          }),
        ],
        // The shape on its own: each side inside its tolerance, the ratio not.
        [
          "ratio-skew",
          rowsIn(["fx/gallery"], ["default"]),
          (c) => ({
            property: "key image:0 aspect ratio",
            expected: key(c, "fx/gallery", "image:0").ratio,
          }),
        ],
        [
          "frame-radius",
          rowsIn(["fx/gallery"], ["default"]),
          () => ({
            property: "key image:0 radius",
            expected: "0px",
            actual: "4px",
          }),
        ],
        [
          "frame-border",
          rowsIn(["fx/gallery"], ["default"]),
          (c) => ({
            property: "key image:0 border",
            expected: key(c, "fx/gallery", "image:0").border,
          }),
        ],
        // Each tolerance: at the limit passes, just beyond fails.
        ["x-at-limit", opener(), "pass"],
        ["x-beyond", opener(), () => ({ property: "box x" })],
        ["width-at-limit", opener(), "pass"],
        ["width-beyond", opener(), () => ({ property: "box width" })],
        ["height-at-limit", opener(), "pass"],
        ["height-beyond", opener(), () => ({ property: "box height" })],
        ["key-at-limit", opener(), "pass"],
        ["key-beyond", opener(), () => ({ property: "key text:0 y" })],
        ["inner-gap-at-limit", opener(), "pass"],
        [
          "inner-gap-beyond",
          opener(),
          (c) => ({
            property: "gap heading:0 to text:0",
            expected: gapBetween(c, "fx/opener", "heading:0", "text:0"),
            actual: gapBetween(c, "fx/opener", "heading:0", "text:0") + 3,
          }),
        ],
        [
          "gap-at-limit",
          rowsIn(["fx/range", "fx/gallery"], ["default"]),
          "pass",
        ],
        [
          "gap-beyond",
          rowsIn(["fx/range", "fx/gallery"], ["default"]),
          () => ({ property: "gap after fx/range" }),
        ],
        ["line-height-at-limit", opener(), "pass"],
        [
          "line-height-beyond",
          opener(),
          () => ({ property: "key text:0 line-height" }),
        ],
        ["tracking-at-limit", rowsIn(["fx/range"], ["default"]), "pass"],
        [
          "tracking-beyond",
          rowsIn(["fx/range"], ["default"]),
          () => ({ property: /^key text:\d+ letter-spacing$/ }),
        ],
        ["duration-at-limit", opener(), "pass"],
        [
          "duration-beyond",
          opener(),
          () => ({
            property: "motion heading:0 enter y+ fade-in duration",
            expected: "560ms",
            actual: "701ms",
          }),
        ],
      ];
      expect(pinned.runtime.url).toBe("published/support.js");
      for (const [drift, o, want] of cases) {
        const result = await check(browser, drift, o);
        expect(result.checked.length, drift).toBeGreaterThan(0);
        for (const c of COMBOS) {
          const label = `${drift} at ${c.width} ${c.theme}`;
          const here = result.failures.filter(
            (f) => f.width === c.width && f.theme === c.theme
          );
          const w = want === "pass" ? "pass" : want(c);
          if (w === null) continue;
          if (w === "pass")
            expect(here.map(describeFailure), label).toEqual([]);
          else expectFailure(here, { ...w, ...c }, label);
        }
      }

      // PRV-34: with a signed frame row on the gallery's figure, the row
      // still reports each selector that picks no element or two, on each
      // side on its own (the other side and the site unchanged), and each
      // change to the frame's left edge, top edge or width beyond a key's
      // tolerance, and a copy or box change outside the frame.
      const frameRow: Deviation = {
        id: "F1",
        section: ["fx/gallery"],
        state: ["default"],
        width: ["1440", "390"],
        theme: ["light", "dark"],
        property: "frame",
        board: "figure",
        built: "figure",
        from: "harness",
        accepted: "owner, 2026-12-01",
        expires: null,
      };
      const framed = (d: Deviation) => ({ deviations: [d], merged: [] });
      const figure = (c: Combo) => key(c, "fx/gallery", "frame:0").box;
      const counted = (
        side: "board" | "built",
        selector: string,
        actual: string
      ): [string, Drift | null, Deviation, Expect] => [
        `${side} selector ${selector}`,
        null,
        { ...frameRow, [side]: selector },
        () => ({
          section: "fx/gallery",
          state: "default",
          property: `frame F1 ${side}`,
          expected: `one element matching ${selector}`,
          actual,
        }),
      ];
      const frameCases: [string, Drift | null, Deviation, Expect][] = [
        counted("board", "figure.none", "no element"),
        counted("board", "figure, h2", "2 elements"),
        counted("built", "figure.none", "no element"),
        counted("built", "figure, h2", "2 elements"),
        [
          "frame hidden on the site",
          { css: "#gallery figure { visibility: hidden; }" },
          frameRow,
          () => ({
            property: "frame F1 built",
            expected: "one shown element matching figure",
            actual: "a hidden element",
          }),
        ],
        [
          "frame left edge",
          { css: "#gallery figure { position: relative; left: 3px; }" },
          frameRow,
          (c) => ({
            property: "frame F1 x",
            expected: figure(c)[0],
            actual: figure(c)[0] + 3,
          }),
        ],
        [
          "frame top edge",
          { css: "#gallery figure { position: relative; top: 3px; }" },
          frameRow,
          (c) => ({
            property: "frame F1 y",
            expected: figure(c)[1],
            actual: figure(c)[1] + 3,
          }),
        ],
        [
          "frame width",
          {
            css: "#gallery figure { width: 477px; max-width: calc(100% - 3px); }",
          },
          frameRow,
          (c) => ({
            property: "frame F1 width",
            expected: figure(c)[2],
            actual: figure(c)[2] - 3,
          }),
        ],
        [
          "copy outside the frame",
          {
            js: 'document.getElementById("gallery-title")?.replaceChildren("Pictures");',
          },
          frameRow,
          () => ({
            property: "copy",
            expected: JSON.stringify("Photos 1 of 3"),
            actual: JSON.stringify("Pictures 1 of 3"),
          }),
        ],
        [
          "box outside the frame",
          { css: "#gallery h2 { position: relative; left: 3px; }" },
          frameRow,
          (c) => ({
            property: "key heading:0 x",
            expected: key(c, "fx/gallery", "heading:0").box[0],
            actual: key(c, "fx/gallery", "heading:0").box[0] + 3,
          }),
        ],
      ];
      for (const [label, drift, row, want] of frameCases) {
        const result = await check(
          browser,
          drift,
          rowsIn(["fx/gallery"], ["default"]),
          framed(row)
        );
        for (const c of COMBOS) {
          const here = result.failures.filter(
            (f) => f.width === c.width && f.theme === c.theme
          );
          const w = { ...(want(c) as Want), ...c };
          expectFailure(here, w, `${label} at ${c.width} ${c.theme}`);
          // A selector case changes nothing else: its failure is the only one.
          if (/selector/.test(label))
            expect(here.map(describeFailure), label).toEqual([
              describeFailure(w as Failure),
            ]);
        }
      }
      // PRV-34 fix #5: the committed markup stands for the board only in a
      // state that runs no step on it; a frame row in another is refused.
      const stepped = await check(
        browser,
        null,
        rowsIn(["fx/gallery"], ["gallery-2"]),
        framed({ ...frameRow, state: ["gallery-2"] })
      );
      for (const c of COMBOS)
        expect(
          stepped.failures
            .filter(
              (f) =>
                f.width === c.width &&
                f.theme === c.theme &&
                f.property.startsWith("frame ")
            )
            .map(describeFailure),
          `stepped state at ${c.width} ${c.theme}`
        ).toEqual(
          // The markup also differs from gallery-2's reference (its photo),
          // which the static guard names too.
          expect.arrayContaining([
            `fx/gallery [gallery-2, ${c.width}, ${c.theme}] frame F1 board: expected a state the committed markup shows, got the board runs "Next photo" for gallery-2`,
          ])
        );
      // PRV-34 final round, rule 1: a state a control is checked from or
      // into takes no frame row, so nothing a frame leaves out feeds a
      // control. Signed for default, the row is refused once gallery-2's
      // control is checked from it.
      const controlled = await check(
        browser,
        null,
        rowsIn(["fx/gallery"], ["default", "gallery-2"]),
        framed(frameRow)
      );
      for (const c of COMBOS)
        expect(
          controlled.failures
            .filter(
              (f) =>
                f.width === c.width &&
                f.theme === c.theme &&
                f.property.startsWith("frame ")
            )
            .map(describeFailure),
          `control states at ${c.width} ${c.theme}`
        ).toEqual([
          `fx/gallery [default, ${c.width}, ${c.theme}] frame F1: expected a section and state no control is checked in, got the control check into gallery-2 starts here`,
        ]);
      // PRV-34 fix #8: a row signed for a state held in flight is checked
      // there too.
      const inFlight = await check(
        browser,
        null,
        rowsIn(["fx/header"], ["theme-reveal"]),
        framed({
          ...frameRow,
          section: ["fx/header"],
          state: ["theme-reveal"],
          board: "figure.none",
          built: "figure.none",
        })
      );
      for (const c of COMBOS) {
        const lines = inFlight.failures
          .filter(
            (f) =>
              f.width === c.width &&
              f.theme === c.theme &&
              f.property.startsWith("frame ")
          )
          .map(describeFailure);
        const at = `fx/header [theme-reveal, ${c.width}, ${c.theme}]`;
        const toggle =
          c.theme === "light"
            ? "Switch to the dark theme"
            : "Switch to the light theme";
        expect(lines, `in flight at ${c.width} ${c.theme}`).toEqual(
          expect.arrayContaining([
            `${at} frame F1 board: expected a state the committed markup shows, got the board runs "${toggle}" for theme-reveal`,
            `${at} frame F1 built: expected one element matching figure.none, got no element`,
          ])
        );
      }
      // PRV-34 fix #9: with reduced motion, an animation inside the frame
      // (a non-key element in the figure) is left out where a frame row is
      // signed for the state, and reported where none is.
      const rmFrame: Drift = {
        css: "@media (prefers-reduced-motion: reduce) { #gallery .frame { animation: rise 560ms ease-out both !important; } }",
      };
      const reduced = (r: { failures: Failure[] }, c: Combo) =>
        r.failures
          .filter(
            (f) =>
              f.width === c.width &&
              f.theme === c.theme &&
              (f.property === "reduced motion" ||
                f.property.startsWith("frame "))
          )
          .map(describeFailure);
      const rmUnsigned = await check(
        browser,
        rmFrame,
        rowsIn(["fx/gallery"], ["default"], true),
        { deviations: [], merged: [] }
      );
      const rmSigned = await check(
        browser,
        rmFrame,
        rowsIn(["fx/gallery"], ["default"], true),
        framed({ ...frameRow, state: ["default-rm"] })
      );
      for (const c of COMBOS) {
        expect(
          reduced(rmUnsigned, c),
          `rm unsigned ${c.width} ${c.theme}`
        ).toEqual([
          `fx/gallery [default-rm, ${c.width}, ${c.theme}] reduced motion: expected no animation, got rise on frame:0`,
        ]);
        expect(reduced(rmSigned, c), `rm signed ${c.width} ${c.theme}`).toEqual(
          []
        );
      }

      // PRV-29: a holly-style deck whose transition really changes direction
      // still regenerates to a different spec.json. Each photo slides in on
      // a CSS transition from its resting offset; the second click of the
      // two-click state comes back to the first photo, as "Next photo of
      // Holly" does on the real boards. Only the offset's direction differs.
      // PRV-33: and the check reports the changed line as drift.
      const deck = tmp("fidelity-deck-");
      try {
        const cache = path.join(deck, "cache");
        const env = { BOARDS_CACHE: cache, BOARDS_RUNTIME_BASE: server.url };
        const board = "fx-desktop.dc.html";
        const regenDeck = async (offset: string) => {
          // A minus sign is kept, so the two offsets get directories apart.
          const work = path.join(
            deck,
            offset.replace(/-/g, "m").replace(/\W+/g, "_")
          );
          cpSync(CANVAS, work, {
            recursive: true,
            filter: (f) => path.relative(CANVAS, f) !== "ref",
          });
          const file = path.join(work, board);
          const html = readFileSync(file, "utf8");
          const css = deckCss(offset);
          const slid = html.replace("</style>", `${css}\n</style>`);
          expect(slid, "the deck edit applied").not.toBe(html);
          writeFileSync(file, slid);
          const manifest = readJson<Manifest>(path.join(work, "manifest.json"));
          manifest.boards[board].sha256 = sha256(readFileSync(file));
          writeFileSync(
            path.join(work, "manifest.json"),
            `${JSON.stringify(manifest, null, 2)}\n`
          );
          const sections = readJson<Sections>(path.join(work, "sections.json"));
          const next = { role: "button", name: "Next photo of Holly" };
          sections.states["holly-3"] = {
            steps: [{ click: next }, { click: next }],
            from: "holly-2",
          };
          for (const row of sections.rows)
            if (row.id === "fx/holly") row.states = [...row.states, "holly-3"];
          writeFileSync(
            path.join(work, "sections.json"),
            `${JSON.stringify(sections, null, 2)}\n`
          );
          const run = await regen(work, env, ["--board", board]);
          expect(run.status, run.stderr).toBe(0);
          const spec = readSpec(path.join(work, "spec.json"));
          return {
            work,
            json: JSON.stringify(spec.boards[board]),
            slides: spec.boards[board].captures["light/holly-3"].motion
              .filter((m) => m.name === "transition:transform")
              .map((m) => `${m.key} ${m.direction}`),
          };
        };
        const right = await regenDeck("translate(12px, -4px)");
        const left = await regenDeck("translate(-12px, 4px)");
        expect(right.slides).toEqual([
          "image:0 enter x+y-",
          "image:0 exit x+y-",
          "row enter x+y-",
          "row exit x+y-",
        ]);
        expect(left.slides).toEqual(
          right.slides.map((m) => m.replace("x+y-", "x-y+"))
        );
        expect(left.json).not.toBe(right.json);

        // The site's deck slides in from the right. Checked against the
        // right-hand board it matches; against the board whose pile now
        // slides in from the left, each changed line is reported.
        const checkDeck = async (work: string) => {
          server.setDrift({ css: deckCss("translate(12px, -4px)") });
          try {
            const result = await checkSite({
              dir: work,
              baseURL: server.url,
              browser,
              only: {
                rows: ["fx/holly"],
                states: ["holly-3"],
                widths: ["1440"],
                themes: ["light"],
                rm: false,
              },
            });
            expect(result.checked).toContain("fx/holly holly-3 1440 light");
            return result.failures;
          } finally {
            server.setDrift(null);
          }
        };
        expect(
          (await checkDeck(right.work)).map(describeFailure),
          "the right-hand deck against the right-hand board"
        ).toEqual([]);
        const drifted = await checkDeck(left.work);
        for (const key of ["image:0", "row"])
          for (const [was, now] of [
            ["enter x-y+", "enter x+y-"],
            ["exit x-y+", "exit x+y-"],
          ])
            expectFailure(
              drifted,
              {
                section: "fx/holly",
                state: "holly-3",
                width: "1440",
                theme: "light",
                property: `motion ${key} direction`,
                expected: `transition:transform ${was}`,
                actual: `transition:transform ${now}`,
              },
              `the left-hand board's ${key} ${was}`
            );
        expect(
          drifted
            .filter((f) => !/^motion (image:0|row) direction$/.test(f.property))
            .map(describeFailure),
          "only the direction lines drift"
        ).toEqual([]);
      } finally {
        rmSync(deck, { recursive: true, force: true });
      }
    });

    test("deviations are exact, accepted and expire", async ({ browser }) => {
      chromiumOnly();
      test.setTimeout(15 * 60_000);
      const fx = fixture();
      const head =
        "| id | section | state | width | theme | property | board | built | from | accepted | expires |\n|---|---|---|---|---|---|---|---|---|---|---|\n";
      const register = (rows: Deviation[]) =>
        parseDeviations(
          head +
            rows
              .map(
                (d) =>
                  `| ${d.id} | ${d.section.join(", ")} | ${d.state.join(", ")} | ${d.width.join(", ")} | ${d.theme.join(", ")} | \`${d.property}\` | \`${d.board}\` | \`${d.built}\` | ${d.from} | ${d.accepted} | ${d.expires ?? "-"} |`
              )
              .join("\n")
        );
      const only: Only = {
        widths: ["1440"],
        themes: ["light"],
        rows: ["fx/opener"],
        states: ["default"],
        rm: false,
      };
      const copy: Deviation = {
        id: "D1",
        section: ["fx/opener"],
        state: ["default"],
        width: ["1440"],
        theme: ["light"],
        property: "copy",
        board: "made to be measured",
        built: "made to be checked",
        from: "harness",
        accepted: "owner, 2026-11-20",
        expires: null,
      };
      const run = (
        drift: string,
        deviations: Deviation[],
        merged: string[] = [],
        o: Only = only
      ) => check(browser, drift, o, { deviations, merged });
      // The register round-trips through markdown.
      expect(register([copy])).toEqual([copy]);

      const accepted = await run("word", register([copy]));
      expect(accepted.failures.map(describeFailure)).toEqual([]);
      const unaccepted = await run(
        "word",
        register([{ ...copy, accepted: "" }])
      );
      expectFailure(unaccepted.failures, { property: "copy" }, "unaccepted");
      const differing: [string, Partial<Deviation>][] = [
        ["section", { section: ["fx/range"] }],
        ["state", { state: ["tab-2"] }],
        ["width", { width: ["390"] }],
        ["theme", { theme: ["dark"] }],
        ["property", { property: "key text:0 color" }],
        ["board", { board: "made to be weighed" }],
        ["built", { built: "made to be tested" }],
      ];
      for (const [field, change] of differing) {
        const r = await run("word", register([{ ...copy, ...change }]));
        expectFailure(r.failures, { property: "copy" }, `differing ${field}`);
      }
      // Expiry: once the ticket is merged the mismatch fails again.
      const expiring = { ...copy, expires: "PRV-50" };
      expect((await run("word", register([expiring]))).failures).toEqual([]);
      expectFailure(
        (await run("word", register([expiring]), ["PRV-50"])).failures,
        { property: "copy" },
        "expired copy"
      );

      // A numeric deviation: exact values, then the board's tolerance after expiry.
      const h = refRow("1440", "light", "default", "fx/opener").box[3];
      const taller: Deviation = {
        ...copy,
        id: "D2",
        property: "box height",
        board: String(h),
        built: String(h + 10),
        expires: "PRV-50",
      };
      expect(
        (await run("taller-10", register([taller]))).failures.map(
          describeFailure
        )
      ).toEqual([]);
      expectFailure(
        (await run("taller-10", register([taller]), ["PRV-50"])).failures,
        { property: "box height", expected: h, actual: h + 10 },
        "expired height"
      );
      expect(
        (await run("taller-3", register([taller]), ["PRV-50"])).failures.map(
          describeFailure
        )
      ).toEqual([]);
      expectFailure(
        (
          await run(
            "taller-10",
            register([{ ...taller, built: String(h + 9) }])
          )
        ).failures,
        { property: "box height" },
        "other built value"
      );

      // Acceptance is exactly `owner, YYYY-MM-DD`: rejection text is not.
      for (const text of [
        "Rejected by owner, 2026-11-20",
        "owner, not yet",
        "owner, 2026-13-40",
      ]) {
        expect(isAccepted({ ...copy, accepted: text }), text).toBe(false);
        expectFailure(
          (await run("word", register([{ ...copy, accepted: text }]))).failures,
          { property: "copy" },
          `accepted as ${JSON.stringify(text)}`
        );
      }

      // A later ticket's elements: hidden on the board only while an accepted
      // deviation names that row's entry, and only until the ticket merges.
      // The fixture register lists two (the CV link in the header, L1, and in
      // the footer, L2), both PRV-19, neither accepted.
      const both: Only = { ...only, rows: ["fx/header", "fx/footer"] };
      const listed = fx.deviations.filter((d) => d.property === "later");
      expect(listed.map((d) => [d.id, d.section, d.accepted])).toEqual([
        ["L1", ["fx/header"], ""],
        ["L2", ["fx/footer"], ""],
      ]);
      const accept = (d: Deviation) => ({
        ...d,
        accepted: "owner, 2026-11-20",
      });
      const [l1, l2] = listed;
      expectFailure(
        (await run("cv-absent", fx.deviations, [], both)).failures,
        { section: "fx/header", property: "copy" },
        "no accepted later deviation"
      );
      expect(
        (
          await run("cv-absent", [accept(l1), accept(l2)], [], both)
        ).failures.map(describeFailure)
      ).toEqual([]);
      expectFailure(
        (await run("cv-absent", [accept(l1), accept(l2)], ["PRV-19"], both))
          .failures,
        { section: "fx/header", property: "copy" },
        "expired later"
      );
      // One of the two accepted: only the header's link may be hidden, so the
      // reference both share does not stand in for it.
      expectFailure(
        (await run("cv-absent", [accept(l1), l2], [], both)).failures,
        {
          section: "fx/header",
          property: "reference",
          expected: "fx-desktop.dc.html light/default+pre-L1",
          actual: "missing from spec.json (run boards:regen)",
        },
        "one of two accepted"
      );
      const desktop = boardThemes(fx.sections, "fx-desktop.dc.html", "1440")[0];
      const planned = plannedCaptures(fx.sections, desktop, {
        deviations: [accept(l1), l2],
        merged: [],
      }).find((p) => p.key === "light/default+pre-L1")!;
      expect(planned.hide).toEqual([
        { selector: ':is(header) :is(a[href^="/cv/"])', mode: "remove" },
      ]);
      expect(fx.merged).toEqual([]);
    });

    test("a frame row compares a differing element as one frame", async ({
      browser,
    }) => {
      chromiumOnly();
      test.setTimeout(30 * 60_000);
      const head =
        "| id | section | state | width | theme | property | board | built | from | accepted | expires |\n|---|---|---|---|---|---|---|---|---|---|---|\n";
      const register = (rows: Deviation[]) =>
        parseDeviations(
          head +
            rows
              .map(
                (d) =>
                  `| ${d.id} | ${d.section.join(", ")} | ${d.state.join(", ")} | ${d.width.join(", ")} | ${d.theme.join(", ")} | \`${d.property}\` | \`${d.board}\` | \`${d.built}\` | ${d.from} | ${d.accepted} | ${d.expires ?? "-"} |`
              )
              .join("\n")
        );
      // The gallery's figure as a frame row, at both widths and themes.
      const F1: Deviation = {
        id: "F1",
        section: ["fx/gallery"],
        state: ["default"],
        width: ["1440", "390"],
        theme: ["light", "dark"],
        property: "frame",
        board: "figure",
        built: "figure",
        from: "harness",
        accepted: "owner, 2026-12-01",
        expires: null,
      };
      expect(register([F1])).toEqual([F1]);
      const COMBOS = (["1440", "390"] as const).flatMap((width) =>
        (["light", "dark"] as const).map((theme) => ({ width, theme }))
      );
      const only: Only = {
        rows: ["fx/gallery", "fx/list", "fx/holly"],
        states: ["default"],
        rm: false,
      };
      const run = (
        drift: Drift | null,
        deviations: Deviation[],
        merged: string[] = [],
        o: Only = only
      ) => check(browser, drift, o, { deviations, merged });
      const lines = (failures: Failure[]) => failures.map(describeFailure);

      // The site's frame grows by exactly GROW px, and everything inside it
      // differs: the picture's place, the caption's words, colour and
      // motion, and the picture's fade, which the board plays.
      const GROW = 40;
      const grown: Drift = {
        css: [
          `#gallery figure { padding-bottom: ${GROW}px; }`,
          "#gallery figure .frame { position: relative; left: 12px; }",
          "#gallery figcaption { color: #123456; animation: fade-in 420ms ease-out both; }",
          "#gallery .frame img.on { animation: none; }",
        ].join("\n"),
        js: 'document.querySelector("#gallery figcaption")?.replaceChildren("Three pictures, drawn otherwise.");',
      };
      const gallery = (c: (typeof COMBOS)[number]) =>
        refRow(c.width, c.theme, "default", "fx/gallery");
      const baseline = await run(grown, []);
      for (const c of COMBOS) {
        const here = baseline.failures.filter(
          (f) => f.width === c.width && f.theme === c.theme
        );
        const label = `no frame row at ${c.width} ${c.theme}`;
        for (const want of [
          {
            property: "box height",
            expected: gallery(c).box[3],
            actual: gallery(c).box[3] + GROW,
          },
          { property: "copy" },
          { property: /^key image:0 x$/ },
          { property: /^key text:0 color$/ },
          { property: /^key control:0 y$/ },
          { property: "motion image:0 photo-fade" },
          { property: /^motion text:0 / },
        ] as Want[])
          expectFailure(here, { section: "fx/gallery", ...want, ...c }, label);
      }
      // With the frame row, the figure is compared as one frame: nothing
      // inside it, the keys after it, the section's height and the gap after
      // the next section all pass once the 40px is removed.
      const signed = await run(grown, register([F1]));
      expect(lines(signed.failures)).toEqual([]);
      for (const c of COMBOS)
        for (const row of only.rows!)
          expect(signed.checked).toContain(
            `${row} default ${c.width} ${c.theme}`
          );
      // Planted: an independent extra 8px after the frame is still reported,
      // in the section's height and on each key after the frame.
      const planted = await run(
        {
          ...grown,
          css: `${grown.css}\n#gallery .pager { margin-top: 24px; }`,
        },
        register([F1])
      );
      for (const c of COMBOS) {
        const here = planted.failures.filter(
          (f) => f.width === c.width && f.theme === c.theme
        );
        const label = `8px beyond the frame at ${c.width} ${c.theme}`;
        expectFailure(
          here,
          {
            section: "fx/gallery",
            property: "box height",
            expected: gallery(c).box[3],
            actual: gallery(c).box[3] + 8,
            ...c,
          },
          label
        );
        const pager = gallery(c).keys.find((k) => k.key === "control:0")!;
        expectFailure(
          here,
          {
            section: "fx/gallery",
            property: "key control:0 y",
            expected: pager.box[1],
            actual: pager.box[1] + 8,
            ...c,
          },
          label
        );
      }

      // Two downstream gaps on a page laid out like the work post at 1440:
      // the article holds the frame, the rail beside it starts above the
      // frame's end, and two sections follow. The rail's gap after the
      // article has one endpoint after the frame (the article's end), and so
      // has the next section's gap after the rail (its start); the last gap
      // has both. Δ = 451 (464px on the board, 915px built).
      const where = { state: "default", width: "1440", theme: "light" };
      const shows = { photos: [], slides: [], scroll: [], pressed: [] };
      const k = (key: string, box: Box4, ratio?: boolean): KeyMeasure => ({
        key,
        label: key,
        box,
        color: "rgba(0, 0, 0, 1)",
        background: "rgba(0, 0, 0, 0)",
        border: "none",
        radius: "0px",
        ...(ratio
          ? { ratio: Math.round((box[2] / box[3]) * 10000) / 10000 }
          : {}),
      });
      const m = (
        box: Box4,
        keys: KeyMeasure[],
        copy: string,
        order: number
      ): RowMeasure => ({ box, copy, keys, order, shows });
      const D: Deviation = {
        ...F1,
        id: "D",
        section: ["article"],
        width: ["1440"],
        theme: ["light"],
      };
      const boardArticle = m(
        [120, 478, 736, 2514],
        [
          k("frame:0", [0, 0, 736, 2514], true),
          k("frame:1", [0, 628, 736, 464], true),
          k("text:0", [0, 20, 736, 150]),
          k("text:1", [25, 701, 640, 26]),
          k("text:2", [0, 1172, 736, 180]),
        ],
        "Before. A static flowchart. After.",
        1
      );
      const still: RowMeasure = {
        ...boardArticle,
        frames: {
          D: {
            count: 1,
            box: [0, 628, 736, 464],
            key: "frame:1",
            inner: ["text:1"],
            outer: ["frame:0"],
          },
        },
        frameCopy: "Before. After.",
      };
      // The site's article: the frame is 915px tall, two keys inside it
      // differ from the board's one, and the key after it is 451px lower.
      const site = (extra = 0): Capture => ({
        tokens: {},
        motion: [],
        rows: {
          article: {
            ...m(
              [120, 478, 736, 2965],
              [
                k("frame:0", [0, 0, 736, 2965], true),
                k("frame:1", [0, 628, 736, 915], true),
                k("text:0", [0, 20, 736, 150]),
                k("text:1", [139, 981, 28, 30]),
                k("text:2", [300, 1300, 40, 30]),
                k("text:3", [0, 1623 + extra, 736, 180]),
              ],
              "Before. Yes No A generated diagram. After.",
              1
            ),
            frames: {
              D: {
                count: 1,
                box: [0, 628, 736, 915],
                key: "frame:1",
                inner: ["text:1", "text:2"],
                outer: ["frame:0"],
              },
            },
            frameCopy: "Before. After.",
          },
          rail: m([936, 502, 384, 252], [], "Rail", 2),
          more: m([80, 3443 + extra, 1280, 266], [], "More", 3),
          foot: m([0, 3749 + extra, 1440, 80], [], "Foot", 4),
        },
      });
      const board: Capture = {
        tokens: {},
        motion: [],
        rows: {
          article: boardArticle,
          rail: m([936, 502, 384, 252], [], "Rail", 2),
          more: m([80, 2992, 1280, 266], [], "More", 3),
          foot: m([0, 3298, 1440, 80], [], "Foot", 4),
        },
      };
      const order = ["article", "rail", "more", "foot"];
      const built = new Set(order);
      const compared = (capture: Capture) => {
        const s = capture.rows.article!;
        const { frames, failures } = resolveFrames(
          "article",
          where,
          [D],
          boardArticle,
          still,
          s
        );
        expect(failures).toEqual([]);
        const rows = framedRows(frames, boardArticle, still, s);
        return {
          frames,
          row: compareRow("article", where, rows.board, rows.site),
          frame: compareFrames("article", where, frames),
          layout: compareLayout(
            where,
            order,
            built,
            board,
            foldCapture(capture, [{ row: "article", frames }])
          ),
        };
      };
      const exact = compared(site());
      expect(exact.frames.map((f) => f.site[3] - f.board[3])).toEqual([451]);
      expect(lines([...exact.row, ...exact.frame, ...exact.layout])).toEqual(
        []
      );
      // Without the fold, the two single-endpoint gaps are off by Δ and the
      // gap with both endpoints after the frame is not.
      expect(lines(compareLayout(where, order, built, board, site()))).toEqual(
        lines([
          {
            section: "rail",
            ...where,
            property: "gap after article",
            expected: -2490,
            actual: -2941,
          },
          {
            section: "more",
            ...where,
            property: "gap after rail",
            expected: 2238,
            actual: 2689,
          },
        ])
      );
      // Planted: 8px more after the frame, beyond Δ, is reported on the key
      // that follows the frame and in the gap that has one endpoint moved.
      const shifted = compared(site(8));
      expect(
        lines([...shifted.row, ...shifted.frame, ...shifted.layout])
      ).toEqual(
        lines([
          {
            section: "article",
            ...where,
            property: "key text:1 y",
            expected: 1172,
            actual: 1180,
          },
          {
            section: "article",
            ...where,
            property: "gap frame D to text:1",
            expected: 80,
            actual: 88,
          },
          {
            section: "more",
            ...where,
            property: "gap after rail",
            expected: 2238,
            actual: 2246,
          },
        ])
      );

      // Signing and expiry, at one width and theme: each field changed on its
      // own leaves exactly the failures the run has without the row.
      const one: Only = { ...only, widths: ["1440"], themes: ["light"] };
      const without = lines((await run(grown, [], [], one)).failures);
      expect(without.length).toBeGreaterThan(0);
      expect(
        lines((await run(grown, register([F1]), [], one)).failures)
      ).toEqual([]);
      const changed: [string, Partial<Deviation>, string[]?][] = [
        ["no acceptance", { accepted: "" }],
        ["acceptance without a date", { accepted: "owner" }],
        ["an impossible date", { accepted: "owner, 2026-13-01" }],
        ["acceptance by someone else", { accepted: "Owner, 2026-12-01" }],
        ["another section", { section: ["fx/contact"] }],
        ["another state", { state: ["default-rm"] }],
        ["another width", { width: ["390"] }],
        ["another theme", { theme: ["dark"] }],
        ["an expired row", { expires: "PRV-50" }, ["PRV-50"]],
      ];
      for (const [label, change, merged] of changed) {
        const rows = register([{ ...F1, ...change }]);
        expect(
          lines((await run(grown, rows, merged ?? [], one)).failures),
          label
        ).toEqual(without);
      }
      // Moved to a section the run checks that has no figure, the row no
      // longer applies to the gallery and reports its own selectors there
      // (sorted: a section's frame failures come before its row's).
      expect(
        lines(
          (
            await run(
              grown,
              register([{ ...F1, section: ["fx/list"] }]),
              [],
              one
            )
          ).failures
        ).sort()
      ).toEqual(
        [
          ...without,
          ...lines(
            (["board", "built"] as const).map((side) => ({
              section: "fx/list",
              state: "default",
              width: "1440",
              theme: "light",
              property: `frame F1 ${side}`,
              expected: "one element matching figure",
              actual: "no element",
            }))
          ),
        ].sort()
      );
      // Before its ticket merges, the expiring row applies.
      expect(
        lines(
          (await run(grown, register([{ ...F1, expires: "PRV-50" }]), [], one))
            .failures
        )
      ).toEqual([]);
    });

    test("sections mapped, dark from the boards", () => {
      chromiumOnly();
      const real = loadBoards(BOARDS);
      const { problems, undrawn } = checkSections(real);
      expect(problems).toEqual([]);
      const nulls = real.sections.rows.flatMap((r) =>
        (["1440", "390"] as const)
          .filter((w) => r.sources[w] === null)
          .map((w) => `${r.id} at ${w}`)
      );
      expect(undrawn).toEqual(nulls);
      expect(undrawn).toContain("home/contact at 390");
      for (const row of real.sections.rows) {
        expect(row.ticket, row.id).toMatch(/^PRV-\d+$/);
        expect(row.route, row.id).toMatch(/^\//);
        expect(typeof row.built, row.id).toBe("boolean");
        for (const w of ["1440", "390"] as const) {
          const src = row.sources[w];
          if (!src) continue;
          const pin = real.manifest.boards[src.dark.board];
          // Dark is the dark board as drawn, or a light board's own toggle.
          expect(
            (pin.theme === "dark" && src.dark.theme === "drawn") ||
              (pin.theme === "light" && src.dark.theme === "toggle"),
            `${row.id} ${w} dark`
          ).toBe(true);
        }
      }
      // The section ids the ticket names are all mapped.
      const boardsSel = real.sections.rows.map((r) => r.board).join(" ");
      for (const id of [
        "range-title",
        "people",
        "holly-title",
        "writing-title",
        "work",
        "contact-title",
        "person-name",
      ])
        expect(boardsSel, id).toContain(id);
      expect(checkSections(loadBoards(CANVAS)).problems).toEqual([]);

      const broken = (mutate: (b: BoardsDir) => void) => {
        const b = loadBoards(BOARDS);
        b.sections = structuredClone(b.sections);
        mutate(b);
        return checkSections(b);
      };
      const row = "home/opener";
      const at = (b: BoardsDir) => b.sections.rows.find((r) => r.id === row)!;
      // A drawn width and theme without a board fails.
      expect(
        broken((b) => (at(b).sources["390"]!.dark.board = "")).problems.join(
          "\n"
        )
      ).toContain(`${row}: 390 dark is drawn but names no board`);
      // Dark said to be drawn on a light board fails.
      expect(
        broken(
          (b) =>
            (at(b).sources["390"]!.dark = {
              board: "range-phone.dc.html",
              theme: "drawn",
            })
        ).problems.join("\n")
      ).toContain("range-phone.dc.html is drawn light, not dark");
      // Dark from a toggle with no rendered dark state fails.
      expect(
        broken((b) => {
          delete b.spec.boards["range-phone.dc.html"].captures["dark/default"];
        }).problems.join("\n")
      ).toContain(
        `${row}: no rendered dark/default reference on range-phone.dc.html`
      );
      // An undrawn width is skipped and listed, never failed, but only with
      // its evidence: the board at that width, measured without the row.
      expect(undrawn).toContain("home/contact at 390");
      const contact = real.sections.rows.find((r) => r.id === "home/contact")!;
      expect(contact.undrawn).toEqual({ "390": "range-phone.dc.html" });
      // A drawn row relabelled undrawn fails: with no evidence, with evidence
      // that is no phone board, and with the phone board that draws it.
      expect(
        broken((b) => (at(b).sources["390"] = null)).problems.join("\n")
      ).toContain(
        `${row}: 390 is marked undrawn but names no board that leaves it out`
      );
      expect(
        broken((b) => {
          at(b).sources["390"] = null;
          at(b).undrawn = { "390": "range-light-desktop.dc.html" };
        }).problems.join("\n")
      ).toContain(
        `${row}: range-light-desktop.dc.html, the undrawn evidence at 390, is not a pinned 390 board`
      );
      expect(
        broken((b) => {
          at(b).sources["390"] = null;
          at(b).undrawn = { "390": "range-phone.dc.html" };
        }).problems.join("\n")
      ).toContain(`${row}: range-phone.dc.html draws this row at 390`);
      // Evidence from another page's board fails, even where that board
      // measured the row as absent: only the board that draws the row's own
      // page can show it left out.
      const elsewhere = broken((b) => {
        at(b).sources["390"] = null;
        at(b).undrawn = { "390": "pages-404-phone.dc.html" };
        b.spec = structuredClone(b.spec);
        b.spec.boards["pages-404-phone.dc.html"].captures["light/default"].rows[
          row
        ] = null;
      });
      expect(elsewhere.problems.join("\n")).toContain(
        `${row}: pages-404-phone.dc.html, the undrawn evidence at 390, does not draw /`
      );
      expect(elsewhere.undrawn).not.toContain(`${row} at 390`);

      // PRV-5's variants show each plate's shell only: the interior a later
      // ticket draws is gone even though the plate mounts after the hide
      // (when its tab is picked). The full build keeps it.
      const interiors: Record<string, string[]> = {
        D11: ["finance", "sites", "testing"],
        D12: ["mobile", "ai", "3d"],
      };
      // Those variants left the live spec when the boards were redrawn
      // (STU-539): they are read from the last commit that holds them.
      const past = unpackSpec(git(["show", PRE_EXPIRY_SPEC])).boards;
      let shells = 0;
      for (const board of [
        "range-light-desktop.dc.html",
        "range-dark-desktop.dc.html",
        "range-phone.dc.html",
      ])
        for (const [key, cap] of [
          ...Object.entries(past[board].captures),
          ...Object.entries(real.spec.boards[board].captures),
        ]) {
          const pre = /\+pre-([^-]+)/.exec(key)?.[1].split("+") ?? [];
          for (const [d, plates] of Object.entries(interiors))
            for (const k of plates) {
              const plate = cap.rows[`home/plate-${k}`];
              if (!plate) continue;
              const inside = cap.rows[`home/plate-${k}-interior`];
              if (pre.includes(d)) {
                shells++;
                expect(inside, `${board} ${key} ${k}`).toBeNull();
              } else if (!key.includes("+pre-"))
                expect(inside, `${board} ${key} ${k}`).not.toBeNull();
            }
        }
      expect(shells).toBeGreaterThan(0);

      // PRV-5 keeps each peek's frame and title; the status line above a
      // Finance, Sites or Testing peek drawing goes with the drawing (D13).
      const desk = past["range-light-desktop.dc.html"].captures;
      const listed = Object.keys(desk).find(
        (k) =>
          k.startsWith("light/default+pre-") &&
          k.includes("D13") &&
          !k.endsWith("-rm")
      )!;
      const base = desk["light/default"].rows["home/range"]!.copy;
      const shell = desk[listed].rows["home/range"]!.copy;
      for (const status of ["Live, tested", "In QA"])
        expect(base, status).toContain(status);
      expect(shell).not.toContain("Live, tested");
      expect(shell).not.toContain("In QA");
      expect(shell).toContain(
        "Testing StudioSC Portfolio Finance Tally & Trace"
      );

      // Every board's palette is recorded where the boards define it, and the
      // dark boards' differs from the light ones'.
      const names = real.sections.tokens.names;
      for (const [board, ref] of Object.entries(real.spec.boards))
        for (const [key, cap] of Object.entries(ref.captures)) {
          const got = Object.keys(cap.tokens);
          expect(got.length, `${board} ${key}`).toBeGreaterThan(0);
          expect(
            got.filter((n) => !names.includes(n)),
            board
          ).toEqual([]);
        }
      const light =
        real.spec.boards["range-light-desktop.dc.html"].captures[
          "light/default"
        ].tokens;
      expect(Object.keys(light).sort()).toEqual(
        names.filter((n) => n !== "--error").sort()
      );
      expect(
        broken((b) => {
          b.spec = structuredClone(b.spec);
          b.spec.boards["range-phone.dc.html"].captures[
            "light/default"
          ].tokens = {};
        }).problems.join("\n")
      ).toContain(
        "spec.json: range-phone.dc.html light/default has no colour tokens at div:has(> main)"
      );
      expect(
        broken((b) => {
          b.spec = structuredClone(b.spec);
          b.spec.boards["range-dark-desktop.dc.html"].captures[
            "dark/default"
          ].tokens = light;
        }).problems.join("\n")
      ).toContain(
        "spec.json: range-light-desktop.dc.html light and range-dark-desktop.dc.html dark have the same palette"
      );
    });

    test("writes verifier pairs, fails on a mismatch, leaves the site unchanged", async () => {
      chromiumOnly();
      test.setTimeout(30 * 60_000);
      // Motion on and reduced, and the theme reveal held in flight.
      const only: Only = {
        rows: ["fx/header", "fx/opener", "fx/range"],
        states: ["default", "tab-2", "theme-reveal"],
      };
      const drifted = await nestedRun(ROOT, {
        UI_VERIFY: "1",
        FIXTURE_DRIFT: "font-size",
        FIDELITY_ONLY: JSON.stringify(only),
      });
      try {
        expect(drifted.status, drifted.output).not.toBe(0);
        expect(drifted.output).toContain(
          "key heading:0 font-size: expected 56, got 57"
        );
        const pairs = path.join(drifted.out, "fidelity");
        const want: string[] = [];
        for (const w of ["1440", "390"])
          for (const t of ["light", "dark"])
            for (const rm of ["", "-rm"]) {
              for (const s of ["default", "theme-reveal"])
                want.push(pairName("fx/header", `${s}${rm}`, w, t));
              want.push(pairName("fx/opener", `default${rm}`, w, t));
              for (const s of ["default", "tab-2"])
                want.push(pairName("fx/range", `${s}${rm}`, w, t));
            }
        const written = readdirSync(pairs).sort();
        expect(written).toEqual(
          want.flatMap((n) => [`${n}-board.png`, `${n}-site.png`]).sort()
        );
        for (const n of want) {
          const b = pngSize(readFileSync(path.join(pairs, `${n}-board.png`)));
          const s = pngSize(readFileSync(path.join(pairs, `${n}-site.png`)));
          expect(s, n).toEqual(b);
          expect(b[0] * b[1], n).toBeGreaterThan(0);
        }
      } finally {
        rmSync(drifted.out, { recursive: true, force: true });
      }

      // The numbers pass; a verifier row reporting a visible mismatch fails.
      const one: Only = {
        rows: ["fx/opener"],
        widths: ["1440"],
        themes: ["light"],
        states: ["default"],
        rm: false,
      };
      const reports = tmp("verifier-");
      try {
        const report = (visible: string) => {
          const file = path.join(reports, `${visible}.json`);
          writeFileSync(
            file,
            JSON.stringify([
              {
                pair: pairName("fx/opener", "default", "1440", "light"),
                visible,
                note: "the h1 sits lower",
              },
            ])
          );
          return file;
        };
        const base = { UI_VERIFY: "1", FIDELITY_ONLY: JSON.stringify(one) };
        const matched = await nestedRun(ROOT, {
          ...base,
          FIDELITY_VERIFIER_REPORT: report("match"),
        });
        expect(matched.status, matched.output).toBe(0);
        rmSync(matched.out, { recursive: true, force: true });
        const mismatch = await nestedRun(ROOT, {
          ...base,
          FIDELITY_VERIFIER_REPORT: report("mismatch"),
        });
        expect(mismatch.status).not.toBe(0);
        expect(mismatch.output).toContain(
          "verifier: fx.opener-default-1440-light shows a visible mismatch"
        );
        expect(mismatch.output).not.toMatch(
          /\] (box|key|copy|token|gap|motion|order)/
        );
        rmSync(mismatch.out, { recursive: true, force: true });
      } finally {
        rmSync(reports, { recursive: true, force: true });
      }

      // The diff stays inside this ticket's paths while the base lacks it.
      const range = prRange();
      if (!range || existsAt(range.base, SPEC_FILE)) return;
      const allowed =
        /^(docs\/boards\/|e2e\/fidelity(-harness)?\.spec\.ts$|e2e\/fixtures\/fidelity\/|scripts\/boards[/.-]|package\.json$|eslint\.config\.mjs$|docs\/tickets\/PRV-22\.md$|\.gitignore$|\.prettierignore$|\.lintstagedrc\.json$|\.husky\/|\.github\/workflows\/ci\.yml$)/;
      const changed = git([
        "diff",
        "--name-only",
        "--no-renames",
        `${range.base}...${range.head}`,
      ])
        .split("\n")
        .filter(Boolean);
      expect(changed.length).toBeGreaterThan(0);
      expect(changed.filter((f) => !allowed.test(f))).toEqual([]);
    });

    test("records theme-reveal motion under the reproduced timing condition", async ({
      browser,
    }) => {
      chromiumOnly();
      test.setTimeout(5 * 60_000);
      const fx = fixture();
      const only: Only = {
        rows: ["fx/header"],
        widths: ["1440"],
        themes: ["dark"],
        states: ["theme-reveal"],
        rm: false,
      };
      const missed = [
        "fx/header [theme-reveal, 1440, dark] motion page theme-reveal: expected grow@button[Switch to the dark theme] 560ms, got does not run",
        "fx/header [theme-reveal, 1440, dark] motion page -ua-view-transition-group-anim-root: expected none 250ms, got does not run",
      ];
      const failures = async (site: typeof checkSite, js: string) => {
        server.setDrift({ js });
        try {
          const result = await site({
            dir: CANVAS,
            baseURL: server.url,
            browser,
            only,
          });
          return result.failures.map(describeFailure);
        } finally {
          server.setDrift(null);
        }
      };

      // The harness as PRV-22 merged it, before PRV-25's fix.
      const old = tmp("fidelity-pre-fix-");
      try {
        const archive = spawnSync(
          "git",
          ["archive", "--format=tar", PRE_FIX, "scripts/boards"],
          { cwd: ROOT, env: cleanEnv(), maxBuffer: 1 << 28 }
        );
        expect(archive.status).toBe(0);
        const untar = spawnSync("tar", ["-x", "-C", old], {
          input: archive.stdout,
        });
        expect(untar.status).toBe(0);
        const preFix = createRequire(__filename)(
          path.join(old, "scripts/boards/check.ts")
        ) as { checkSite: typeof checkSite };
        // The reveal is ready only after the fixed wait has run out: the
        // pre-fix harness takes its record first and sees neither motion.
        expect(await failures(preFix.checkSite, LATE_REVEAL)).toEqual(missed);
      } finally {
        rmSync(old, { recursive: true, force: true });
      }

      // The fixed harness, under the same condition: both motions, within
      // the duration tolerance.
      expect(await failures(checkSite, LATE_REVEAL)).toEqual([]);

      // The fixed capture itself: the board's motions, and the reveal held
      // at the in-flight point the verifier's shot is taken at.
      const motion =
        fx.spec.boards["fx-dark-desktop.dc.html"].captures["dark/theme-reveal"]
          .motion;
      const site = async (js: string) => {
        const ctx = await siteContext(browser, fx.sections, server.url, {
          width: "1440",
          reducedMotion: false,
        });
        const page = await ctx.newPage();
        server.setDrift({ js });
        try {
          await load(page, "/", fx.sections.clock);
        } finally {
          server.setDrift(null);
        }
        return { ctx, page };
      };
      /** The dark row's reveal captured, and what the page then holds. */
      const reveal = async (js: string) => {
        const { ctx, page } = await site(js);
        try {
          const capture = await captureState(
            page,
            fx.sections,
            rowQueries(
              fx.sections.rows.filter((r) => r.built),
              fx.sections.rows,
              "site"
            ),
            { state: "theme-reveal", theme: "dark", toggle: true },
            "site"
          );
          const held = await page.evaluate(() =>
            document
              .getAnimations()
              .filter((a) => a.playState !== "finished")
              .map((a) => {
                const t = a.effect!.getComputedTiming();
                return {
                  name: (a as CSSAnimation).animationName,
                  state: a.playState,
                  at: Number(t.localTime) / Number(t.activeDuration),
                };
              })
          );
          const theme = await page.evaluate(
            () => document.documentElement.dataset.theme
          );
          return { capture, held, theme };
        } finally {
          await ctx.close();
        }
      };
      const halfway = [
        {
          name: "-ua-view-transition-group-anim-root",
          state: "paused",
          at: IN_FLIGHT_AT,
        },
        { name: "theme-reveal", state: "paused", at: IN_FLIGHT_AT },
      ];
      const frame = { at: IN_FLIGHT_AT, viewport: [0, 0, 1440, 900] };
      const late = await reveal(LATE_REVEAL);
      expect(late.capture.motion).toEqual(motion);
      expect(late.capture.frame).toEqual(frame);
      expect(late.held).toEqual(halfway);

      // The driver resuming 800 ms after the reveal is ready, longer than
      // either animation runs: both are still held at the midpoint, armed
      // before the step and held in the page the moment the reveal is ready.
      const slow = await reveal(SLOW_DRIVER);
      expect(slow.capture.motion).toEqual(motion);
      expect(slow.capture.frame).toEqual(frame);
      expect(slow.held).toEqual(halfway);
      expect(await failures(checkSite, SLOW_DRIVER)).toEqual([]);

      // A short transition, not held, plays and is torn down (its
      // animations cancelled to idle) before the recorder's frames come
      // round, as on a slow host: it still counts as run.
      const short = await measuredPage(browser);
      try {
        const ran = await short.evaluate(async () => {
          const f = (
            window as unknown as {
              __fidelity: {
                motionStart(): void;
                transitionReady(): Promise<void>;
                motionTake(s: unknown): { name: string; duration: number }[];
              };
            }
          ).__fidelity;
          const style = document.createElement("style");
          style.textContent =
            "::view-transition-group(*), ::view-transition-image-pair(*), ::view-transition-old(*), ::view-transition-new(*) { animation-duration: 1ms !important; }";
          document.head.append(style);
          // Every animation frame callback runs three frames late.
          const raf = window.requestAnimationFrame.bind(window);
          window.requestAnimationFrame = (cb) => raf(() => raf(() => raf(cb)));
          f.motionStart();
          const t = document.startViewTransition(() => {
            document.querySelector("h1")!.textContent = "Changed";
          });
          await f.transitionReady();
          await t.finished;
          const live = document
            .getAnimations()
            .filter((a) =>
              (a.effect as KeyframeEffect).pseudoElement?.startsWith(
                "::view-transition"
              )
            ).length;
          const taken = f.motionTake({
            rows: [{ id: "r", selector: "#r", exclude: [], named: [] }],
            keys: { heading: "h1", text: "p" },
          });
          return { live, names: taken.map((m) => `${m.name} ${m.duration}`) };
        });
        expect(ran.live).toBe(0);
        expect(ran.names).toContain("-ua-view-transition-group-anim-root 1");
      } finally {
        await short.close();
      }

      // A reveal the page skips once it is ready never plays: the theme
      // still switches, and neither motion counts.
      const skipped = await site(SKIP_ON_READY);
      try {
        const page = skipped.page;
        const theme = () =>
          page.evaluate(() => document.documentElement.dataset.theme);
        await runSteps(page, fx.sections.theme.light);
        await expect.poll(theme).toBe("dark");
        await runSteps(page, fx.sections.theme.dark);
        await expect.poll(theme).toBe("light");
      } finally {
        await skipped.ctx.close();
      }
      const cancelled = await reveal(SKIP_ON_READY);
      expect(cancelled.capture.motion).toEqual([]);
      expect(cancelled.theme).toBe("light");
      const skips = await failures(checkSite, SKIP_ON_READY);
      expect(skips).toEqual(expect.arrayContaining(missed));

      // A page whose reveal really does not run still fails: no view
      // transition, the theme toggle still switching the theme.
      const still = await site(NO_VIEW_TRANSITION);
      try {
        await runSteps(still.page, fx.sections.theme.light);
        const theme = await still.page.evaluate(
          () => document.documentElement.dataset.theme
        );
        expect(theme).toBe("dark");
      } finally {
        await still.ctx.close();
      }
      const none = await failures(checkSite, NO_VIEW_TRANSITION);
      expect(none).toEqual(expect.arrayContaining(missed));
    });

    test("the fragment sans stands for IBM Plex Sans", async ({ browser }) => {
      chromiumOnly();
      test.setTimeout(15 * 60_000);
      const alt = readFileSync(path.join(FIXTURE_SITE, "alt-font.woff2"));
      const proxy = await withFiles(server.url, {
        [CUT_URL]: readFileSync(path.join(ROOT, PLEX_CUT)),
        "/cut/other.woff2": alt,
      });
      const rows = ["fx/opener"];
      const dir = await plexCanvas(
        browser,
        server,
        proxy.url,
        inCut(rows),
        rows
      );
      try {
        // STU-873: each run with D16 whose signed face loads sends its first
        // font query after the probe line painted in the cut.
        let probed = 0;
        const run = async (drift: Drift, deviations: Deviation[]) => {
          const events: FontPinEvent[] = [];
          const result = await plexRun(
            browser,
            server,
            proxy.url,
            dir,
            drift,
            rows,
            deviations,
            [],
            { trace: (e) => events.push(e) }
          );
          if (events.some((e) => e.kind.startsWith("probe-"))) {
            probed++;
            expectProbeFirst(events, PLEX_NAME, `run ${probed} with D16`);
          }
          return result;
        };
        const row = fixtureD16();

        // The board draws the row in IBM Plex Sans and the site serves the cut
        // under its built family: with D16 in force the row passes.
        const passed = await run(inCut(rows), [row]);
        expect(passed.checked).toEqual(["fx/opener default 1440 light"]);
        expect(passed.failures.map(describeFailure)).toEqual([]);

        // Without D16 the family is a mismatch.
        expectFailure(
          (await run(inCut(rows), [])).failures,
          {
            section: "fx/opener",
            property: /^key \S+ font-family$/,
            expected: PLEX,
            actual: PLEX_BUILT.toLowerCase(),
          },
          "without D16"
        );

        // With D16 in force, each way a face of the built family can be other
        // than the signed file alone fails.
        const signed = `loaded from the signed file alone, sha256 ${sha256(readFileSync(path.join(ROOT, PLEX_CUT)))}`;
        expectFailure(
          (await run(inCut(rows, plexFace("/cut/other.woff2")), [row]))
            .failures,
          {
            property: `font ${PLEX} 400 600`,
            expected: signed,
            actual: `other.woff2 with sha256 ${sha256(alt)}`,
          },
          "other bytes under the built family"
        );
        // PRV-32: the PR base's cut, served under the cut's own URL, is not
        // the file D16 signs. The failure names its digest against D16's.
        const baseCut = prv32BaseCut();
        const d16 = new RegExp(`^${PLEX_BUILT} sha256:([0-9a-f]{64})$`).exec(
          row.built
        )?.[1];
        expect(d16, "D16 signs the committed cut").toBe(
          sha256(readFileSync(path.join(ROOT, PLEX_CUT)))
        );
        expect(sha256(baseCut.bytes), "the PR base's cut differs").not.toBe(
          d16
        );
        const baseProxy = await withFiles(server.url, {
          [CUT_URL]: baseCut.bytes,
        });
        try {
          expectFailure(
            (
              await plexRun(
                browser,
                server,
                baseProxy.url,
                dir,
                inCut(rows),
                rows,
                [row]
              )
            ).failures,
            {
              property: `font ${PLEX} 400 600`,
              expected: `loaded from the signed file alone, sha256 ${d16}`,
              actual: `${path.basename(CUT_URL)} with sha256 ${sha256(baseCut.bytes)}`,
            },
            `the PR base's cut (${baseCut.commit}) under the cut's URL`
          );
        } finally {
          await baseProxy.close();
        }
        expectFailure(
          (
            await run(
              inCut(
                rows,
                plexFace(CUT_URL, "400 600", 'local("IBM Plex Sans"), ')
              ),
              [row]
            )
          ).failures,
          {
            property: `font ${PLEX} 400 600`,
            expected: signed,
            actual: "a local() source: whatever font the machine has",
          },
          "a local() source"
        );
        expectFailure(
          (await run(inCut(rows, plexFace("/cut/missing.woff2")), [row]))
            .failures,
          {
            property: `font ${PLEX} 400 600`,
            expected: signed,
            actual: "failed to load missing.woff2",
          },
          "a failed font request"
        );
        // An inline font first and the cut second, with the cut fetched on
        // its own: the face loads the inline bytes, so the cut's response
        // does not make it the signed file.
        const inline = `url(data:font/woff2;base64,${alt.toString("base64")}) format("woff2"), `;
        expectFailure(
          (
            await run(
              {
                ...inCut(rows, plexFace(CUT_URL, "400 600", inline)),
                js: `void fetch(${JSON.stringify(CUT_URL)});`,
              },
              [row]
            )
          ).failures,
          {
            property: `font ${PLEX} 400 600`,
            expected: signed,
            actual: `2 sources: an inline font, ${path.basename(CUT_URL)}`,
          },
          "an inline font with the cut fetched apart"
        );

        // Each run of the row: the weight it uses, its first family and the
        // font that paints its glyphs.
        const heading = "We build fixtures.";
        const line = "A page made to be measured, with one of";
        expectFailure(
          (await run(inCut(rows, plexFace(CUT_URL, "400 500")), [row]))
            .failures,
          {
            section: "fx/opener",
            property: `font ${PLEX} 600`,
            expected: "a loaded face of the signed file at 600 normal",
            actual: `no loaded face: the text falls back: "${heading}"`,
          },
          "a used weight outside the face"
        );
        expectFailure(
          (await run(inCut(rows, ""), [row])).failures,
          {
            section: "fx/opener",
            property: `font ${PLEX} 400`,
            expected: "a loaded face of the signed file at 400 normal",
            actual: `no loaded face: the text falls back: "${line}"`,
          },
          "only the fallback face"
        );
        // One inline run, outside the text selectors, at a weight the face
        // lacks; and a control's placeholder at that weight.
        const bold = `const p = document.querySelector('[data-board-section="fx/opener"] p'); p.innerHTML = p.innerHTML.replace("measured", '<span style="font-weight: 700">measured</span>');`;
        expectFailure(
          (await run({ ...inCut(rows), js: bold }, [row])).failures,
          {
            section: "fx/opener",
            property: `font ${PLEX} 700`,
            expected: "a loaded face of the signed file at 700 normal",
            actual: `no loaded face: the text falls back: "measured"`,
          },
          "an inline run at a weight outside the face"
        );
        // The same run in an element with display: contents, which has no
        // box of its own: its text still renders, and is still checked.
        const contents = bold.replace(
          'style="font-weight: 700"',
          'style="display: contents; font-weight: 700"'
        );
        expect(contents).toContain("display: contents");
        expectFailure(
          (await run({ ...inCut(rows), js: contents }, [row])).failures,
          {
            section: "fx/opener",
            property: `font ${PLEX} 700`,
            expected: "a loaded face of the signed file at 700 normal",
            actual: `no loaded face: the text falls back: "measured"`,
          },
          "a display: contents run at a weight outside the face"
        );
        const field = `document.querySelector('[data-board-section="fx/opener"] h1').insertAdjacentHTML("afterend", '<input placeholder="Search the work" style="font-weight: 700">');`;
        expectFailure(
          (await run({ ...inCut(rows), js: field }, [row])).failures,
          {
            section: "fx/opener",
            property: `font ${PLEX} 700`,
            expected: "a loaded face of the signed file at 700 normal",
            actual: `no loaded face: the text falls back: "Search the work"`,
          },
          "a placeholder at a weight outside the face"
        );
        // next/font's fallback face as the computed first family: the
        // harness reads its name as the built family, and the text fails.
        const fallbackName = `__${PLEX_BUILT}_Fallback_abcdef`;
        expectFailure(
          (
            await run(
              {
                css: [
                  plexFace(CUT_URL),
                  `@font-face { font-family: ${fallbackName}; src: local(Arial); size-adjust: 101.13%; }`,
                  setIn(`${fallbackName}, ${PLEX_BUILT}`, rows),
                ].join("\n"),
              },
              [row]
            )
          ).failures,
          {
            section: "fx/opener",
            property: `font ${PLEX} 400`,
            expected: `the ${PLEX} face first`,
            actual: `the fallback face ${fallbackName} first: "${line}"`,
          },
          "the fallback face first"
        );
        // A glyph the face leaves out (its unicode-range skips W) is painted
        // by another font, though the cut loads for the rest.
        const noW = plexFace(CUT_URL).replace(
          "font-display: swap;",
          "font-display: swap; unicode-range: U+0-56, U+58-10FFFF;"
        );
        expect(noW).toContain("unicode-range");
        expect((await run(inCut(rows, noW), [row])).failures).toContainEqual(
          expect.objectContaining({
            section: "fx/opener",
            property: expect.stringMatching(/^font ibm plex sans \d+$/),
            expected: `painted by the signed file (${PLEX_NAME})`,
            actual: expect.stringMatching(
              new RegExp(
                `^painted by (${PLEX_NAME}, .+|.+, ${PLEX_NAME}): "${heading.replace(".", "\\.")}"$`
              )
            ),
          })
        );
        // A child element set in another family inside a run: its glyphs are
        // its own run's, not the parent's, so the parent's text, painted by
        // the cut, passes.
        const manropeFace = `@font-face { font-family: __Manrope_8c2def02; font-style: normal; font-weight: 400 800; src: url(/cut/other.woff2) format("woff2"); }`;
        const child = `const p = document.querySelector('[data-board-section="fx/opener"] p'); p.innerHTML = p.innerHTML.replace("measured", '<span style="font-family: __Manrope_8c2def02 !important">measured</span>');`;
        const mixed = await run(
          { css: `${inCut(rows).css}\n${manropeFace}`, js: child },
          [row]
        );
        expect(
          mixed.failures
            .filter((f) => f.property.startsWith(`font ${PLEX} `))
            .map(describeFailure)
        ).toEqual([]);
        expect(probed, "runs whose signed face loaded").toBe(8);
      } finally {
        rmSync(dir, { recursive: true, force: true });
        await proxy.close();
      }
    });

    // STU-873: the font pin waits, bounded, for what it samples, and real
    // failures still fail.
    test("a font that answers late is waited for and passes", async ({
      browser,
    }) => {
      chromiumOnly();
      test.setTimeout(5 * 60_000);
      const cut = readFileSync(path.join(ROOT, PLEX_CUT));
      const proxy = await withFiles(server.url, { [CUT_URL]: cut });
      const rows = ["fx/opener"];
      const dir = await plexCanvas(
        browser,
        server,
        proxy.url,
        inCut(rows),
        rows
      );
      // The gate is up before the check starts. The heading asks for the
      // signed file's 700 face once the capture has settled.
      const gate = await heldFont(proxy.url, LATE_URL, cut);
      try {
        const events: FontPinEvent[] = [];
        let heldInWait: Promise<number> | null = null;
        const result = await plexRun(
          browser,
          server,
          gate.url,
          dir,
          lateHeading(rows),
          rows,
          [fixtureD16()],
          [],
          {
            trace: (e) => {
              events.push(e);
              if (e.kind === "font-wait")
                heldInWait = gate.held(1).then((n) => {
                  gate.release();
                  return n;
                });
            },
          }
        );
        expect(
          await heldInWait,
          "the face's request was held while the pin waited"
        ).toBe(1);
        expect(gate.asked(), "the face was asked for once").toBe(1);
        const waits = events.filter((e) => e.kind.startsWith("font-"));
        expect(waits.map((e) => e.kind)).toEqual(["font-wait", "font-ready"]);
        expect(
          (waits[1] as { ms: number }).ms,
          "released before the deadline"
        ).toBeLessThan(FONT_WAIT_MS);
        expect(events.indexOf(waits[1])).toBeLessThan(
          events.findIndex((e) => e.kind === "sample")
        );
        expect(result.checked).toEqual(["fx/opener default 1440 light"]);
        expect(result.failures.map(describeFailure)).toEqual([]);
        // Chromium reports the signed file painting the heading.
        expectProbeFirst(events, PLEX_NAME, "a late font");
        const sample = events.find((e) => e.kind === "sample");
        const heading =
          sample?.kind === "sample"
            ? sample.runs.find((r) => r.text === "We build fixtures.")
            : undefined;
        expect(heading?.sample.queries.length).toBeGreaterThan(0);
        for (const q of heading!.sample.queries)
          expect(q).toEqual({
            nodeId: expect.any(Number),
            fonts: [{ familyName: PLEX_NAME, isCustomFont: true }],
          });
      } finally {
        gate.release();
        await gate.close();
        await proxy.close();
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test("a font that never loads still fails as a fallback", async ({
      browser,
    }) => {
      chromiumOnly();
      test.setTimeout(5 * 60_000);
      const cut = readFileSync(path.join(ROOT, PLEX_CUT));
      const alt = readFileSync(path.join(FIXTURE_SITE, "alt-font.woff2"));
      const proxy = await withFiles(server.url, {
        [CUT_URL]: cut,
        "/cut/other.woff2": alt,
      });
      const rows = ["fx/opener"];
      const dir = await plexCanvas(
        browser,
        server,
        proxy.url,
        inCut(rows),
        rows
      );
      const gate = await heldFont(proxy.url, LATE_URL, cut);
      // Another origin, which would answer any request that reached it.
      let reached = 0;
      const elsewhere = http.createServer((_, res) => {
        reached++;
        res.writeHead(200, { "access-control-allow-origin": "*" });
        res.end("answered");
      });
      const port = await freePort();
      await new Promise<void>((r) => elsewhere.listen(port, "127.0.0.1", r));
      // After the deadline the page asks for that origin and, only once it is
      // refused, for another font of the built family.
      const late = lateHeading(rows);
      const drift: Drift = {
        css: `${late.css}\n${plexFace("/cut/other.woff2", "900")}`,
        js: `${late.js}\n${afterFontWait(`
          const refused = await fetch("http://127.0.0.1:${port}/").then(
            () => false,
            () => true
          );
          if (refused) await document.fonts.load('900 16px ${PLEX_BUILT}');
        `)}`,
      };
      try {
        const events: FontPinEvent[] = [];
        let heldInWait: Promise<number> | null = null;
        let heldAtDeadline = 0;
        let askedAtSample = 0;
        const result = await plexRun(
          browser,
          server,
          gate.url,
          dir,
          drift,
          rows,
          [fixtureD16()],
          [],
          {
            trace: (e) => {
              events.push(e);
              if (e.kind === "font-wait") heldInWait = gate.held(1);
              if (e.kind === "font-deadline") heldAtDeadline = gate.waiting();
              if (e.kind === "sample") askedAtSample = gate.asked();
            },
          }
        );
        // The face never answered: the pin waited out its deadline and
        // reported the heading that fell back.
        expect(await heldInWait, "held while the pin waited").toBe(1);
        expect(heldAtDeadline, "still pending at the deadline").toBe(1);
        expect(askedAtSample, "asked for once, up to the sample").toBe(1);
        // Closing the page frees the held request, so the site may see it
        // once more. It is never answered.
        expect(gate.waiting(), "still pending after the check").toBe(
          gate.asked()
        );
        const waits = events.filter((e) => e.kind.startsWith("font-"));
        expect(waits.map((e) => e.kind)).toEqual([
          "font-wait",
          "font-deadline",
        ]);
        expect((waits[1] as { ms: number }).ms).toBeGreaterThanOrEqual(
          FONT_WAIT_MS
        );
        expect(waits[1]).toMatchObject({
          problem: "the page was still loading a font",
        });
        expect(result.checked).toEqual(["fx/opener default 1440 light"]);
        expectFailure(
          result.failures,
          {
            section: "fx/opener",
            property: `font ${PLEX} 700`,
            expected: "a loaded face of the signed file at 700 normal",
            actual: `no loaded face: the text falls back: "We build fixtures."`,
          },
          "a font that never loads"
        );
        // Requests made after the deadline still went through the route: the
        // other origin was refused, and the other font's bytes were digested.
        expect(reached, "requests that reached the other origin").toBe(0);
        expectFailure(
          result.failures,
          {
            section: "fx/opener",
            property: `font ${PLEX} 900`,
            expected: `loaded from the signed file alone, sha256 ${sha256(cut)}`,
            actual: `other.woff2 with sha256 ${sha256(alt)}`,
          },
          "a font asked for after the deadline"
        );
      } finally {
        gate.release();
        await gate.close();
        await new Promise((r) => elsewhere.close(r));
        await proxy.close();
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test("only the font given up on may be cancelled at close", async ({
      browser,
    }) => {
      chromiumOnly();
      test.setTimeout(5 * 60_000);
      const cut = readFileSync(path.join(ROOT, PLEX_CUT));
      const proxy = await withFiles(server.url, { [CUT_URL]: cut });
      const rows = ["fx/opener"];
      const dir = await plexCanvas(
        browser,
        server,
        proxy.url,
        inCut(rows),
        rows
      );
      // After the deadline the page asks for a font whose connection drops
      // and for one that is never answered. Neither was given up on.
      const DROPPED = "/cut/dropped.woff2";
      const STUCK = "/cut/stuck.woff2";
      const stuck = await heldFont(proxy.url, STUCK, cut, DROPPED);
      const gate = await heldFont(stuck.url, LATE_URL, cut);
      const late = lateHeading(rows);
      const drift: Drift = {
        ...late,
        js: `${late.js}\n${afterFontWait(`
          for (const url of ${JSON.stringify([DROPPED, STUCK])})
            void fetch(url).catch(() => {});
        `)}`,
      };
      // A route that throws rejects unhandled, which fails the test that runs
      // the check. Here those errors are collected instead.
      const thrown: string[] = [];
      const collect = (e: unknown) => void thrown.push(String(e));
      const listeners = process.listeners("unhandledRejection");
      process.removeAllListeners("unhandledRejection");
      process.on("unhandledRejection", collect);
      try {
        await plexRun(
          browser,
          server,
          gate.url,
          dir,
          drift,
          rows,
          [fixtureD16()],
          []
        );
        await new Promise((r) => setTimeout(r, 500));
        expect(
          thrown.filter((e) => e.includes(DROPPED)),
          "a dropped connection still throws"
        ).toHaveLength(1);
        expect(
          thrown.filter((e) => e.includes(STUCK)),
          "another request cancelled at close still throws"
        ).toHaveLength(1);
      } finally {
        process.removeListener("unhandledRejection", collect);
        for (const l of listeners) process.on("unhandledRejection", l);
        gate.release();
        stuck.release();
        await gate.close();
        await stuck.close();
        await proxy.close();
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test("an empty probe answer is asked again before any text", async ({
      browser,
    }) => {
      chromiumOnly();
      test.setTimeout(5 * 60_000);
      const proxy = await withFiles(server.url, {
        [CUT_URL]: readFileSync(path.join(ROOT, PLEX_CUT)),
      });
      const rows = ["fx/opener"];
      const dir = await plexCanvas(
        browser,
        server,
        proxy.url,
        inCut(rows),
        rows
      );
      try {
        // Chromium names no font for the probe line once, then answers.
        const events: FontPinEvent[] = [];
        const sent: string[] = [];
        const result = await plexRun(
          browser,
          server,
          proxy.url,
          dir,
          inCut(rows),
          rows,
          [fixtureD16()],
          [],
          {
            trace: (e) => events.push(e),
            cdp: fontFault((id, ids) => {
              const probe = ids.probe.includes(id);
              const empty = probe && !sent.length;
              sent.push(empty ? "probe: empty" : probe ? "probe" : "text");
              return empty ? { fonts: [] } : undefined;
            }),
          }
        );
        // The text is queried only after the probe's second answer.
        expect(sent).toEqual(["probe: empty", "probe", "text", "text"]);
        expectProbeFirst(events, PLEX_NAME, "an empty first answer");
        expect(result.checked).toEqual(["fx/opener default 1440 light"]);
        expect(result.failures.map(describeFailure)).toEqual([]);
      } finally {
        await proxy.close();
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test("a held reply or frame ends the wait at its deadline", async ({
      browser,
    }) => {
      chromiumOnly();
      test.setTimeout(10 * 60_000);
      const cut = readFileSync(path.join(ROOT, PLEX_CUT));
      const proxy = await withFiles(server.url, { [CUT_URL]: cut });
      const rows = ["fx/opener"];
      const dir = await plexCanvas(
        browser,
        server,
        proxy.url,
        inCut(rows),
        rows
      );
      // Past a deadline by this much, a wait is not bounded by it.
      const SLACK = 2_000;
      const check = async (
        url: string,
        drift: Drift,
        cdp?: FontPin["cdp"],
        trace?: (e: FontPinEvent) => void
      ) => {
        const events: FontPinEvent[] = [];
        let timer: NodeJS.Timeout | undefined;
        const result = await Promise.race([
          plexRun(browser, server, url, dir, drift, rows, [fixtureD16()], [], {
            trace: (e) => {
              events.push(e);
              trace?.(e);
            },
            cdp,
          }),
          new Promise<null>((r) => {
            timer = setTimeout(r, 60_000, null);
          }),
        ]);
        clearTimeout(timer);
        expect(result, "the check ended within 60 s").not.toBeNull();
        return { events, failures: plexFailures(result!.failures) };
      };
      /** The probe ran out of time for `problem`, and every run says so. */
      const expectNoProbe = (
        got: { events: FontPinEvent[]; failures: Failure[] },
        problem: string
      ) => {
        const ended = got.events.filter((e) => e.kind.startsWith("probe-"));
        expect(ended).toEqual([
          expect.objectContaining({ kind: "probe-deadline", problem }),
        ]);
        const { ms } = ended[0] as { ms: number };
        expect(ms).toBeGreaterThanOrEqual(PROBE_WAIT_MS);
        expect(ms).toBeLessThan(PROBE_WAIT_MS + SLACK);
        const at = `the signed file's probe named no face: ${problem}`;
        expect(
          got.failures.map((f) => ({ expected: f.expected, actual: f.actual }))
        ).toEqual(
          ["We build fixtures.", "A page made to be measured, with one of"].map(
            (text) => ({
              expected: "painted by the signed file",
              actual: `${at}: "${text}"`,
            })
          )
        );
      };
      // The page draws no frame once what `method` starts is done, though it
      // still holds the callbacks.
      const noFramesAfter = (method: string, done = "out") => `(() => {
        const f = window.__fidelity;
        const own = f.${method};
        const waiting = (window.framesHeld = []);
        f.${method} = function (spec) {
          const out = own.call(this, spec);
          void Promise.resolve(${done}).then(() => {
            window.requestAnimationFrame = (frame) => waiting.push(frame);
          });
          return out;
        };
      })();`;
      const gate = await heldFont(proxy.url, LATE_URL, cut);
      try {
        // The probe's reply comes after the deadline, naming the signed file:
        // it is not taken.
        let held = 0;
        const reply = await check(
          proxy.url,
          inCut(rows),
          async (method, params, send) => {
            const got = await send(method, params);
            if (method === "CSS.getPlatformFontsForNode" && !held++)
              await new Promise((r) => setTimeout(r, PROBE_WAIT_MS + SLACK));
            return got;
          }
        );
        expectNoProbe(
          reply,
          `its query got no answer within ${PROBE_WAIT_MS} ms`
        );

        // The probe answers empty and the page then draws no frame.
        const frame = await check(
          proxy.url,
          { ...inCut(rows), js: noFramesAfter("fontRuns") },
          fontFault((id, ids) =>
            ids.probe.includes(id) ? { fonts: [] } : undefined
          )
        );
        expectNoProbe(
          frame,
          `the page drew no frame within ${PROBE_WAIT_MS} ms`
        );

        // The page's late font loads and the page then draws no frame.
        const late = lateHeading(rows);
        const drawn = await check(
          gate.url,
          {
            ...late,
            js: `${late.js}\n${noFramesAfter("measure", `document.fonts.load('700 16px ${PLEX_BUILT}')`)}`,
          },
          undefined,
          (e) => {
            if (e.kind === "font-wait")
              void gate.held(1).then(() => gate.release());
          }
        );
        const waits = drawn.events.filter((e) => e.kind.startsWith("font-"));
        expect(waits).toEqual([
          expect.objectContaining({ kind: "font-wait" }),
          expect.objectContaining({
            kind: "font-deadline",
            problem: "the page drew no frame after its fonts loaded",
          }),
        ]);
        const { ms } = waits[1] as { ms: number };
        expect(ms).toBeGreaterThanOrEqual(FONT_WAIT_MS);
        expect(ms).toBeLessThan(FONT_WAIT_MS + SLACK);
      } finally {
        gate.release();
        await gate.close();
        await proxy.close();
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test("a missing glyph still fails the font check", async ({ browser }) => {
      chromiumOnly();
      test.setTimeout(5 * 60_000);
      const proxy = await withFiles(server.url, {
        [CUT_URL]: readFileSync(path.join(ROOT, PLEX_CUT)),
      });
      const rows = ["fx/opener"];
      const dir = await plexCanvas(
        browser,
        server,
        proxy.url,
        inCut(rows),
        rows
      );
      try {
        // The face skips W (unicode-range), so "We build fixtures." needs
        // another font for its W while the cut loads for the rest.
        const noW = plexFace(CUT_URL).replace(
          "font-display: swap;",
          "font-display: swap; unicode-range: U+0-56, U+58-10FFFF;"
        );
        const events: FontPinEvent[] = [];
        const result = await plexRun(
          browser,
          server,
          proxy.url,
          dir,
          inCut(rows, noW),
          rows,
          [fixtureD16()],
          [],
          { trace: (e) => events.push(e) }
        );
        // The signed face loaded: its probe painted in the cut, and no run
        // lacks a loaded face.
        expectProbeFirst(events, PLEX_NAME, "a missing glyph");
        expect(
          plexFailures(result.failures).filter((f) =>
            String(f.actual).startsWith("no loaded face")
          )
        ).toEqual([]);
        // Chromium reports a fallback face for the heading, beside the cut.
        const sample = events.find((e) => e.kind === "sample");
        const heading =
          sample?.kind === "sample"
            ? sample.runs.find((r) => r.text === "We build fixtures.")
            : undefined;
        const reported = heading!.sample.queries.flatMap((q) =>
          "fonts" in q ? q.fonts : []
        );
        const fallback = reported.filter((f) => !f.isCustomFont);
        expect(fallback.length, "a fallback face for W").toBeGreaterThan(0);
        expect(reported).toContainEqual({
          familyName: PLEX_NAME,
          isCustomFont: true,
        });
        // The diagnostic names the signed face it expected and the fallback
        // face Chromium reported, for the same text.
        const names = [
          ...new Map(
            reported.map((f) => [`${f.familyName}|${f.isCustomFont}`, f])
          ).values(),
        ].map((f) => f.familyName);
        expectFailure(
          result.failures,
          {
            section: "fx/opener",
            property: `font ${PLEX} 600`,
            expected: `painted by the signed file (${PLEX_NAME})`,
            actual: `painted by ${names.join(", ")}: "We build fixtures."`,
          },
          "a missing glyph"
        );
        for (const f of fallback) expect(names).toContain(f.familyName);
      } finally {
        await proxy.close();
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test("wrong font bytes still fail the font check", async ({ browser }) => {
      chromiumOnly();
      test.setTimeout(5 * 60_000);
      const cut = readFileSync(path.join(ROOT, PLEX_CUT));
      const alt = readFileSync(path.join(FIXTURE_SITE, "alt-font.woff2"));
      const proxy = await withFiles(server.url, { [CUT_URL]: cut });
      const rows = ["fx/opener"];
      const dir = await plexCanvas(
        browser,
        server,
        proxy.url,
        inCut(rows),
        rows
      );
      // A valid font, not the cut, served at the cut's own URL.
      const wrong = await withFiles(server.url, { [CUT_URL]: alt });
      try {
        const row = fixtureD16();
        const signed = new RegExp(`^${PLEX_BUILT} sha256:([0-9a-f]{64})$`).exec(
          row.built
        )?.[1];
        expect(signed, "D16 signs the cut").toBe(sha256(cut));
        expect(sha256(alt)).not.toBe(signed);
        const result = await plexRun(
          browser,
          server,
          wrong.url,
          dir,
          inCut(rows),
          rows,
          [row]
        );
        expectFailure(
          result.failures,
          {
            section: "fx/opener",
            property: `font ${PLEX} 400 600`,
            expected: `loaded from the signed file alone, sha256 ${signed}`,
            actual: `${path.basename(CUT_URL)} with sha256 ${sha256(alt)}`,
          },
          "wrong bytes at the signed URL"
        );
      } finally {
        await wrong.close();
        await proxy.close();
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test("font probe failures are reported as five separate outcomes", async ({
      browser,
    }) => {
      chromiumOnly();
      test.setTimeout(10 * 60_000);
      const proxy = await withFiles(server.url, {
        [CUT_URL]: readFileSync(path.join(ROOT, PLEX_CUT)),
      });
      const rows = ["fx/opener"];
      const dir = await plexCanvas(
        browser,
        server,
        proxy.url,
        inCut(rows),
        rows
      );
      const heading = "We build fixtures.";
      const line = "A page made to be measured, with one of";
      // The heading split in two text nodes, its text the same.
      const split = `document.querySelector('[data-board-section="fx/opener"] h1').firstChild.splitText(5);`;
      const outcomes = async (cdp: FontPin["cdp"], drift = inCut(rows)) => {
        const events: FontPinEvent[] = [];
        const result = await plexRun(
          browser,
          server,
          proxy.url,
          dir,
          drift,
          rows,
          [fixtureD16()],
          [],
          { trace: (e) => events.push(e), cdp }
        );
        return {
          events,
          painted: plexFailures(result.failures)
            .filter((f) => String(f.expected).startsWith("painted by"))
            .map((f) => ({ expected: f.expected, actual: f.actual })),
          outcomes: events.flatMap((e) =>
            e.kind === "outcome" ? [`${e.outcome}: ${e.text}`] : []
          ),
        };
      };
      const fonts = (familyName: string, isCustomFont: boolean) => ({
        fonts: [
          { familyName, postScriptName: "", isCustomFont, glyphCount: 1 },
        ],
      });
      try {
        // The signed probe never paints: the checker waits PROBE_WAIT_MS for
        // it, then every run names the failed probe.
        const start = Date.now();
        const probe = await outcomes(
          fontFault((id, ids) =>
            ids.probe.includes(id) ? { fonts: [] } : undefined
          )
        );
        expect(Date.now() - start).toBeGreaterThanOrEqual(PROBE_WAIT_MS);
        const deadline = probe.events.find((e) => e.kind === "probe-deadline");
        expect(deadline).toMatchObject({
          kind: "probe-deadline",
          problem: `no custom font painted it within ${PROBE_WAIT_MS} ms`,
        });
        expect(probe.events.indexOf(deadline!)).toBeLessThan(
          probe.events.findIndex((e) => e.kind === "sample")
        );
        const noProbe = `the signed file's probe named no face: no custom font painted it within ${PROBE_WAIT_MS} ms`;
        expect(probe.painted).toEqual([
          {
            expected: "painted by the signed file",
            actual: `${noProbe}: "${heading}"`,
          },
          {
            expected: "painted by the signed file",
            actual: `${noProbe}: "${line}"`,
          },
        ]);
        expect(probe.outcomes).toEqual([
          `probe-failed: ${heading}`,
          `probe-failed: ${line}`,
        ]);

        // The heading's element has no text node to query.
        const missing = await outcomes(
          fontFault(
            () => undefined,
            (root) => {
              for (const n of docNodes(root))
                n.children = n.children?.filter(
                  (c) =>
                    !(c.nodeType === 3 && c.nodeValue?.includes("We build"))
                );
            }
          )
        );
        const signed = `painted by the signed file (${PLEX_NAME})`;
        expect(missing.painted).toEqual([
          {
            expected: signed,
            actual: `no text node of the run to query: "${heading}"`,
          },
        ]);
        expect(missing.outcomes).toEqual([`node-missing: ${heading}`]);

        // The heading's font query throws.
        const threw = await outcomes(
          fontFault((id, ids) => {
            if (ids.heading.includes(id))
              throw new Error("induced query error");
            return undefined;
          })
        );
        expect(threw.painted).toEqual([
          {
            expected: signed,
            actual: `the font query threw: induced query error: "${heading}"`,
          },
        ]);
        expect(threw.outcomes).toEqual([`query-threw: ${heading}`]);

        // The heading's font query succeeds and names no font.
        const empty = await outcomes(
          fontFault((id, ids) =>
            ids.heading.includes(id) ? { fonts: [] } : undefined
          )
        );
        expect(empty.painted).toEqual([
          {
            expected: signed,
            actual: `Chromium reported no font: "${heading}"`,
          },
        ]);
        expect(empty.outcomes).toEqual([`empty-sample: ${heading}`]);

        // The heading is painted by a fallback face.
        const fell = await outcomes(
          fontFault((id, ids) =>
            ids.heading.includes(id)
              ? fonts("Induced Fallback", false)
              : undefined
          )
        );
        expect(fell.painted).toEqual([
          {
            expected: signed,
            actual: `painted by Induced Fallback: "${heading}"`,
          },
        ]);
        expect(fell.outcomes).toEqual([`fallback: ${heading}`]);

        // A query that throws and a fallback for the same run: the query's
        // exception is the one outcome.
        let halves: number[] = [];
        const both = await outcomes(
          fontFault((id, ids) => {
            halves = ids.heading;
            if (id === ids.heading[0]) throw new Error("induced query error");
            if (id === ids.heading[1]) return fonts("Induced Fallback", false);
            return undefined;
          }),
          { ...inCut(rows), js: split }
        );
        expect(both.painted).toEqual([
          {
            expected: signed,
            actual: `the font query threw: induced query error: "${heading}"`,
          },
        ]);
        expect(halves, "the heading in two text nodes").toHaveLength(2);
        // Both nodes were queried, and each kept its own answer.
        const sampled = both.events.flatMap((e) =>
          e.kind === "sample" ? e.runs.filter((r) => r.text === heading) : []
        );
        expect(sampled.map((r) => r.sample.queries)).toEqual([
          [
            { nodeId: halves[0], error: "induced query error" },
            {
              nodeId: halves[1],
              fonts: [{ familyName: "Induced Fallback", isCustomFont: false }],
            },
          ],
        ]);
        expect(both.outcomes).toEqual([`query-threw: ${heading}`]);
      } finally {
        await proxy.close();
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test("existing font pin checks and timeouts are preserved", async () => {
      const range = prRange();
      test.skip(!onStu873(range), STU873_ONLY);
      const fork = forkOf(range!);
      const at = (sha: string, file: string) => git(["show", `${sha}:${file}`]);
      // The base is read as the pre-commit hook formats it, so the hook's
      // reformatting of untouched lines is not counted as the PR's change.
      const based = async (file: string) =>
        prettier.format(at(fork, file), {
          ...(await prettier.resolveConfig(path.join(ROOT, file))),
          filepath: path.join(ROOT, file),
        });
      // The planted changes each fail, with the finding that names them,
      // read against the head or, given `base`, beside the PR's own changes.
      const planted = (
        file: string,
        edit: (s: string) => string,
        base?: string
      ) => {
        const head = at(range!.head, file);
        const after = edit(head);
        expect(after, `${file}: the plant applies`).not.toBe(head);
        const before = base ?? head;
        return scopeFindings(file, before, after, noIndexDiff(before, after));
      };
      const check = "scripts/boards/check.ts";
      expect(
        planted(check, (s) =>
          s.replace(
            "export function holdersOf(",
            "// planted\nexport function holdersOf("
          )
        ),
        "a change outside the font pin"
      ).toEqual([
        expect.stringMatching(/ \(new\): a change in holdersOf: \/\/ planted$/),
      ]);
      expect(
        planted(SPEC_FILE, (s) =>
          s.replace(
            '        expect(passed.checked).toEqual(["fx/opener default 1440 light"]);\n',
            ""
          )
        ),
        "an assertion removed"
      ).toEqual([
        expect.stringMatching(/ \(old\): assertion changed in .*: expect\(pas/),
      ]);
      // The painted-font pattern weakened, its matchers left as they are.
      expect(
        planted(SPEC_FILE, (s) =>
          s.replace(
            '`^painted by (${PLEX_NAME}, .+|.+, ${PLEX_NAME}): "${heading.replace(".", "\\\\.")}"$`',
            '"^painted by"'
          )
        ),
        "a pattern inside a multi-line assertion weakened"
      ).toEqual([
        expect.stringMatching(
          / \(old\): assertion changed in test: the fragment sans stands for IBM Plex Sans: expect\( ?\(await run\(inCut\(rows, noW\), \[row\]\)\)\.failures.*painted by/
        ),
      ]);
      expect(
        planted(SPEC_FILE, (s) =>
          s.replace(
            'IBM Plex Sans", async ({ browser }) => {\n      chromiumOnly();\n      test.setTimeout(15 * 60_000);',
            'IBM Plex Sans", async ({ browser }) => {\n      chromiumOnly();\n      test.setTimeout(16 * 60_000);'
          )
        ),
        "a timeout changed"
      ).toEqual([
        expect.stringMatching(
          / \(old\): timeout changed: test\.setTimeout\(15 \* 60_000\);$/
        ),
      ]);
      expect(
        planted(check, (s) =>
          s.replace(
            "              const report = await fontsReport(",
            "              await page.setViewportSize({ width: 1, height: 1 });\n              const report = await fontsReport("
          )
        ),
        "a shared setup change that is not the font pin's"
      ).toEqual([
        expect.stringMatching(
          / \(new\): a shared setup change that is not the font pin's: await page\.setViewportSize/
        ),
      ]);
      // The same change beside the font wait, in one hunk with the PR's own.
      expect(
        planted(
          check,
          (s) =>
            s.replace(
              "              if (covered.length)\n                await fontPinWait(",
              "              await page.setViewportSize({ width: 1, height: 1 });\n              if (covered.length)\n                await fontPinWait("
            ),
          await based(check)
        ),
        "a shared setup change beside the font pin's"
      ).toEqual([
        expect.stringMatching(
          / \(new\): a shared setup change that is not the font pin's: await page\.setViewportSize/
        ),
      ]);
      // STU-873's own diff passes.
      for (const file of STU873_FILES) {
        const base = await based(file);
        const head = at(range!.head, file);
        expect(
          scopeFindings(file, base, head, noIndexDiff(base, head)),
          file
        ).toEqual([]);
      }
    });

    test("the font pin fix stays within its file list", () => {
      const range = prRange();
      test.skip(!onStu873(range), STU873_ONLY);
      const changed = git([
        "diff",
        "--name-only",
        "--no-renames",
        `${range!.base}...${range!.head}`,
      ])
        .split("\n")
        .filter(Boolean);
      expect(changed.length).toBeGreaterThan(0);
      expect(changed.filter((f) => !STU873_FILES.includes(f))).toEqual([]);
    });

    test("font rows change only their own family", async ({ browser }) => {
      chromiumOnly();
      test.setTimeout(20 * 60_000);
      const own = (file: string) => readFileSync(path.join(ROOT, file));
      const manrope = own("app/fonts/manrope/manrope-latin.woff2");
      const mono = own("app/fonts/jetbrains-mono/jetbrains-mono-latin.woff2");
      const proxy = await withFiles(server.url, {
        [CUT_URL]: own(PLEX_CUT),
        "/cut/manrope.woff2": manrope,
        "/cut/mono.woff2": mono,
      });
      // fx/opener is the row D16's fixture copy names; fx/footer, on the same
      // page and also drawn in IBM Plex Sans, is not. fx/list is set in
      // Manrope and fx/contact in JetBrains Mono, each pinned in the copy of
      // the canvas, and the rest of the page in Red Hat Text.
      const plexRows = ["fx/opener", "fx/footer"];
      const rows = [...plexRows, "fx/list", "fx/contact"];
      const faces = (manropeSrc: string, monoSrc: string) =>
        [
          `@font-face { font-family: __Manrope_8c2def02; font-style: normal; font-weight: 400 800; src: url(${manropeSrc}) format("woff2"); }`,
          `@font-face { font-family: __JetBrains_Mono_14425ba9; font-style: normal; font-weight: 400 700; src: url(${monoSrc}) format("woff2"); }`,
          setIn("__Manrope_8c2def02, sans-serif", ["fx/list"]),
          setIn("__JetBrains_Mono_14425ba9, monospace", ["fx/contact"]),
        ].join("\n");
      // Served wrong, each other family loads another family's file: Manrope
      // and JetBrains Mono each other's, Red Hat Text the fixture's other
      // font, as fonts-wrong.css serves it.
      const served = (wrong: boolean): Drift => ({
        css: [
          inCut(plexRows).css,
          wrong
            ? faces("/cut/mono.woff2", "/cut/manrope.woff2")
            : faces("/cut/manrope.woff2", "/cut/mono.woff2"),
          wrong
            ? `@font-face { font-family: 'Red Hat Text'; font-style: normal; font-weight: 400 700; src: url(/alt-font.woff2) format('woff2'); }`
            : "",
        ].join("\n"),
      });
      const dir = await plexCanvas(
        browser,
        server,
        proxy.url,
        served(false),
        rows,
        {
          "fixture-manrope.woff2": {
            family: "Manrope",
            weight: "400 800",
            sha256: sha256(manrope),
          },
          "fixture-mono.woff2": {
            family: "JetBrains Mono",
            weight: "400 700",
            sha256: sha256(mono),
          },
        }
      );
      try {
        const run = (
          deviations: Deviation[],
          merged: string[] = [],
          drift = served(false)
        ) =>
          plexRun(
            browser,
            server,
            proxy.url,
            dir,
            drift,
            rows,
            deviations,
            merged
          );
        const plex = (r: { failures: Failure[] }) =>
          plexFailures(r.failures).map(describeFailure);
        const row = fixtureD16();
        const none = await run([]);
        for (const id of plexRows)
          expect(
            plexFailures(none.failures).filter((f) => f.section === id).length,
            `${id} without D16`
          ).toBeGreaterThan(0);

        // In force for fx/opener: its IBM Plex Sans failures go, and fx/footer
        // on the same page keeps exactly the failures it has without D16.
        const applied = await run([row]);
        expect(plex(applied)).toEqual(
          plexFailures(none.failures)
            .filter((f) => f.section !== "fx/opener")
            .map(describeFailure)
        );

        // One field at a time that does not match the run: nothing changes.
        const fields: [string, Partial<Deviation>][] = [
          ["section", { section: ["fx/gallery"] }],
          ["state", { state: ["tab-2"] }],
          ["width", { width: ["390"] }],
          ["theme", { theme: ["dark"] }],
        ];
        for (const [field, change] of fields)
          expect(
            plex(await run([{ ...row, ...change }])),
            `another ${field}`
          ).toEqual(plex(none));

        // Unsigned: the family mismatch returns.
        const unsigned = await run([{ ...row, accepted: "" }]);
        expect(plex(unsigned)).toEqual(plex(none));
        expectFailure(
          unsigned.failures,
          {
            section: "fx/opener",
            property: /^key \S+ font-family$/,
            expected: PLEX,
            actual: PLEX_BUILT.toLowerCase(),
          },
          "unsigned"
        );

        // Expiry: in force until its ticket is in the merged list.
        const expiring = { ...row, expires: "PRV-60" };
        expect(plex(await run([expiring]))).toEqual(plex(applied));
        const expired = await run([expiring], ["PRV-60"]);
        expect(plex(expired)).toEqual(plex(none));
        expectFailure(
          expired.failures,
          {
            section: "fx/opener",
            property: /^key \S+ font-family$/,
            expected: PLEX,
            actual: PLEX_BUILT.toLowerCase(),
          },
          "expired"
        );

        // The selected reference draws the row in Red Hat Text (the committed
        // fixture canvas): D16 does not apply there, to the family or the pin,
        // so other bytes under the built family fail no pin, as without D16.
        const fontsOf = (r: { failures: Failure[] }) =>
          r.failures
            .filter((f) => /^font |font-family$/.test(f.property))
            .map(describeFailure);
        const opener = ["fx/opener"];
        const otherBytes = inCut(opener, plexFace("/cut/manrope.woff2"));
        const plain = await plexRun(
          browser,
          server,
          proxy.url,
          CANVAS,
          otherBytes,
          opener,
          []
        );
        expect(
          fontsOf(plain).length,
          "the cut under Red Hat Text"
        ).toBeGreaterThan(0);
        expect(
          fontsOf(
            await plexRun(
              browser,
              server,
              proxy.url,
              CANVAS,
              otherBytes,
              opener,
              [row]
            )
          )
        ).toEqual(fontsOf(plain));

        // A font row whose built family is one the boards pin is not
        // applied: fx/opener set in Manrope's name keeps its family mismatch,
        // and Manrope's own text in fx/list, on the same page, keeps
        // Manrope's pins. Every failure is the same as without the row,
        // whether the row signs the cut served under Manrope's name or the
        // file the boards already pin for Manrope.
        const inManrope = (src: string): Drift => ({
          css: [
            `@font-face { font-family: __Manrope_8c2def02; font-style: normal; font-weight: 400 800; src: url(${src}) format("woff2"); }`,
            `@font-face { font-family: __JetBrains_Mono_14425ba9; font-style: normal; font-weight: 400 700; src: url(/cut/mono.woff2) format("woff2"); }`,
            setIn("__Manrope_8c2def02, sans-serif", ["fx/opener", "fx/list"]),
            setIn("__JetBrains_Mono_14425ba9, monospace", ["fx/contact"]),
            inCut(["fx/footer"]).css,
          ].join("\n"),
        });
        const signing = (bytes: Buffer): Deviation => ({
          ...row,
          built: `__Manrope_8c2def02 sha256:${sha256(bytes)}`,
        });
        const manropePins = (r: { failures: Failure[] }) =>
          r.failures
            .filter((f) => f.property.startsWith("font manrope "))
            .map(describeFailure);
        const cutNone = await run([], [], inManrope(CUT_URL));
        const cutSigned = await run(
          [signing(own(PLEX_CUT))],
          [],
          inManrope(CUT_URL)
        );
        expect(manropePins(cutNone).length).toBeGreaterThan(0);
        expect(cutSigned.failures.map(describeFailure)).toEqual(
          cutNone.failures.map(describeFailure)
        );
        const pinNone = await run([], [], inManrope("/cut/manrope.woff2"));
        const pinSigned = await run(
          [signing(manrope)],
          [],
          inManrope("/cut/manrope.woff2")
        );
        expectFailure(
          pinSigned.failures,
          {
            section: "fx/opener",
            property: /^key \S+ font-family$/,
            expected: PLEX,
            actual: "manrope",
          },
          "a row signing Manrope's pinned file"
        );
        expect(pinSigned.failures.map(describeFailure)).toEqual(
          pinNone.failures.map(describeFailure)
        );

        // Red Hat Text, Manrope and JetBrains Mono: every failure that is not
        // IBM Plex Sans's is the same as without D16, served right or wrong.
        const others = (r: { failures: Failure[] }) => {
          const p = new Set(plexFailures(r.failures));
          return r.failures.filter((f) => !p.has(f)).map(describeFailure);
        };
        expect(others(applied)).toEqual(others(none));
        expect(
          none.failures
            .filter((f) =>
              /^font (red hat text|manrope|jetbrains mono) /.test(f.property)
            )
            .map(describeFailure),
          "the other families served right"
        ).toEqual([]);
        const wrongNone = await run([], [], served(true));
        const wrongApplied = await run([row], [], served(true));
        expect(others(wrongApplied)).toEqual(others(wrongNone));
        for (const family of ["red hat text", "manrope", "jetbrains mono"])
          expect(
            wrongNone.failures.filter((f) =>
              f.property.startsWith(`font ${family} `)
            ).length,
            `${family} served wrong`
          ).toBeGreaterThan(0);
      } finally {
        rmSync(dir, { recursive: true, force: true });
        await proxy.close();
      }
    });
  });

  test("hidden header links leave no gap", async () => {
    chromiumOnly();
    const runtime = pinnedRuntime();
    test.skip(!runtime, NO_RUNTIME);
    test.setTimeout(90 * 60_000);
    const inputs = inputsAt(null);
    const d9 = inputs.register.deviations.find((d) => d.id === "D9")!;
    test.skip(inputs.register.merged.includes(d9.expires!), "D9 has expired");
    expect(d9.section).toEqual(["chrome/header"]);
    const row = inputs.sections.rows.find((r) => r.id === "chrome/header")!;
    /** The header's rendered nav links and its rendered empty list items. */
    const nav = (page: Page) =>
      page.evaluate((scope) => {
        const shown = (el: Element) => el.getClientRects().length > 0;
        const items = [...document.querySelectorAll(`:is(${scope}) li`)].filter(
          shown
        );
        return {
          links: [...document.querySelectorAll(`:is(${scope}) nav a`)]
            .filter(shown)
            .map((a) => (a.textContent ?? "").trim()),
          empty: items.filter(
            (li) => ![...li.querySelectorAll("*")].some(shown)
          ).length,
        };
      }, row.board);
    const browser = await chromium.launch({ args: RASTER_ARGS });
    const dirs: string[] = [];
    try {
      let checked = 0;
      const covered = new Set<string>();
      for (const width of d9.width as Width[])
        for (const theme of d9.theme as Theme[]) {
          const board = row.sources[width]![theme].board;
          const bt = boardThemes(inputs.sections, board, width).find(
            (b) => b.theme === theme
          )!;
          const plans = plannedCaptures(inputs.sections, bt, inputs.register);
          // Every D9 variant: today's, and each expiry stage's (PRV-30).
          const partial = plans.filter((p) => p.pending.includes("D9"));
          const states = partial.map((p) => stateName(p.state, { rm: p.rm }));
          const listed = [...d9.state].sort();
          expect([...new Set(states)].sort(), `${board} ${theme}`).toEqual(
            listed
          );
          for (const s of states) covered.add(`${width} ${theme} ${s}`);
          // The control: the same board with the Seth and Christine list
          // items left out of its source. The phone header draws neither.
          const html = readFileSync(path.join(BOARDS, board), "utf8");
          const items =
            /\s*<li><a href="\/(?:seth|christine)"[^>]*>[^<]*<\/a><\/li>/g;
          const found = html.match(items)?.length ?? 0;
          expect(found, board).toBe(width === "1440" ? 2 : 0);
          const control = boardsWith(board, html.replace(items, ""));
          dirs.push(control);
          for (const plan of partial) {
            const at = `${board} ${plan.key}`;
            const d9Hides = hidesOf(inputs, [row], plan, bt, "D9");
            expect(d9Hides.length, at).toBe(1);
            const rendered = await renderPlan(
              browser,
              BOARDS,
              inputs,
              runtime!,
              board,
              bt,
              plan,
              plan.hide,
              nav
            );
            const ref =
              inputs.spec.boards[board].captures[plan.key].rows[row.id]!;
            const made = rendered.capture.rows[row.id]!;
            // The rendered header is the one the partial reference holds.
            expect(keyBoxes(made), at).toEqual(keyBoxes(ref));
            expect(rendered.seen.empty, at).toBe(0);
            const others = plan.hide.filter(
              (h) => !d9Hides.includes(h.selector)
            );
            const ctl = await renderPlan(
              browser,
              control,
              inputs,
              runtime!,
              board,
              bt,
              plan,
              others,
              nav
            );
            const clean = ctl.capture.rows[row.id]!;
            expect(ctl.seen.empty, at).toBe(0);
            if (width === "1440") {
              const want = ["Work", "Writing", "Start a project"];
              expect(rendered.seen.links, at).toEqual(want);
              expect(ctl.seen.links, at).toEqual(want);
              const work = ref.keys.find((k) => k.label === "Work")!;
              const cleanWork = clean.keys.find((k) => k.label === "Work")!;
              const dx = Math.abs(work.box[0] - cleanWork.box[0]);
              expect(dx, at).toBeLessThanOrEqual(TOLERANCE.key);
            } else {
              // Theme toggle, wordmark and Menu button, as the unmodified header.
              const labels = ref.keys.map((k) => k.label);
              expect(labels.slice(1), at).toEqual(["StudioSC, home", "Menu"]);
              const toggle = /^Switch to the (light|dark) theme$/;
              expect(labels[0], at).toMatch(toggle);
              const cleanLabels = clean.keys.map((k) => k.label);
              expect(cleanLabels, at).toEqual(labels);
              for (const [i, k] of ref.keys.entries()) {
                const drift = keyDrift(k, clean.keys[i]);
                expect(drift, `${at} ${k.label}`).toEqual([]);
              }
            }
            checked++;
          }
        }
      const cases = d9.width.length * d9.theme.length * d9.state.length;
      expect(covered.size).toBe(cases);
      expect(checked).toBeGreaterThanOrEqual(cases);
    } finally {
      await browser.close();
      for (const d of dirs) rmSync(d, { recursive: true, force: true });
    }
  });

  test("hidden CV links leave no gap", async () => {
    chromiumOnly();
    const runtime = pinnedRuntime();
    test.skip(!runtime, NO_RUNTIME);
    test.setTimeout(90 * 60_000);
    const inputs = inputsAt(null);
    const d5 = inputs.register.deviations.find((d) => d.id === "D5")!;
    test.skip(inputs.register.merged.includes(d5.expires!), "D5 has expired");
    const cv = 'a[href^="/cv/"]';
    expect(d5.board).toBe(cv);
    /**
     * Every CV link on the page in document order: whether it sits in the
     * row, its key label, whether it is rendered, and whether its wrapper
     * holds anything else (a wrapper shared with other content stays).
     */
    const links = (scope: string) => (page: Page) =>
      page.evaluate(
        ([scope, sel]) => {
          const shown = (el: Element) => el.getClientRects().length > 0;
          const rows = [...document.querySelectorAll(scope)];
          return [...document.querySelectorAll(sel)].map((a) => ({
            inRow: rows.some((r) => r.contains(a)),
            label: (a.textContent ?? "")
              .replace(/\s+/g, " ")
              .trim()
              .slice(0, 40),
            shown: shown(a),
            shared: [...(a.parentElement?.children ?? [])].some(
              (c) => c !== a && shown(c)
            ),
          }));
        },
        [scope, cv] as const
      );
    const browser = await chromium.launch({ args: RASTER_ARGS });
    const dirs: string[] = [];
    try {
      let checked = 0;
      for (const id of d5.section) {
        const row = inputs.sections.rows.find((r) => r.id === id)!;
        for (const width of WIDTHS) {
          if (!row.sources[width] || !d5.width.includes(width)) continue;
          for (const theme of d5.theme as Theme[]) {
            const board = row.sources[width]![theme].board;
            const bt = boardThemes(inputs.sections, board, width).find(
              (b) => b.theme === theme
            )!;
            const plans = plannedCaptures(inputs.sections, bt, inputs.register);
            // The states sections.json maps for this row that D5 lists.
            const mapped = rowStates(inputs.sections, row, width);
            const partial = plans.filter(
              (p) =>
                p.pending.includes("D5") &&
                mapped.includes(p.state) &&
                d5.state.includes(stateName(p.state, { rm: p.rm }))
            );
            const where = `${id} ${board} ${theme}`;
            expect(partial.length, where).toBeGreaterThan(0);
            const html = readFileSync(path.join(BOARDS, board), "utf8");
            for (const plan of partial) {
              const at = `${id} ${board} ${plan.key}`;
              const d5Hides = hidesOf(inputs, [row], plan, bt, "D5");
              expect(d5Hides.length, at).toBe(1);
              const rendered = await renderPlan(
                browser,
                BOARDS,
                inputs,
                runtime!,
                board,
                bt,
                plan,
                plan.hide,
                links(row.board)
              );
              const inRow = rendered.seen.filter((l) => l.inRow);
              expect(inRow.length, at).toBeGreaterThan(0);
              const shown = inRow.filter((l) => l.shown);
              const alone = inRow.filter((l) => !l.shared);
              expect(shown, at).toEqual([]);
              expect(alone, at).toEqual([]);
              // The partial reference omits the CV links the full one draws.
              const caps = inputs.spec.boards[board].captures;
              const ref = caps[plan.key].rows[id]!;
              const fullKey = `${bt.theme}/${stateName(plan.state, { rm: plan.rm })}`;
              const full = caps[fullKey].rows[id]!;
              const cvLabels = inRow.map((l) => l.label);
              const refLabels = ref.keys.map((k) => k.label);
              const fullLabels = full.keys.map((k) => k.label);
              const leftIn = cvLabels.filter((l) => refLabels.includes(l));
              const notDrawn = cvLabels.filter((l) => !fullLabels.includes(l));
              expect(leftIn, at).toEqual([]);
              expect(notDrawn, at).toEqual([]);
              // The control: the row's CV links left out of the source.
              let n = 0;
              const omitted = html.replace(
                /\s*<a href="\/cv\/[^"]*"[^>]*>[\s\S]*?<\/a>/g,
                (m) => (rendered.seen[n++]?.inRow ? "" : m)
              );
              const inDom = rendered.seen.length;
              expect(n, `${at}: CV links in the source`).toBe(inDom);
              const control = boardsWith(board, omitted);
              dirs.push(control);
              const others = plan.hide.filter(
                (h) => !d5Hides.includes(h.selector)
              );
              const ctl = await renderPlan(
                browser,
                control,
                inputs,
                runtime!,
                board,
                bt,
                plan,
                others,
                links(row.board)
              );
              const kept = ctl.seen.filter((l) => l.inRow);
              expect(kept, at).toEqual([]);
              const clean = ctl.capture.rows[id]!;
              const [x, , w, h] = ref.box;
              const [cx, , cw, ch] = clean.box;
              const { sectionX, sectionWidth, sectionHeight } = TOLERANCE;
              expect(Math.abs(x - cx), at).toBeLessThanOrEqual(sectionX);
              expect(Math.abs(w - cw), at).toBeLessThanOrEqual(sectionWidth);
              expect(Math.abs(h - ch), at).toBeLessThanOrEqual(sectionHeight);
              const names = (r: RowMeasure) => r.keys.map((k) => k.label);
              expect(names(clean), at).toEqual(names(ref));
              for (const [i, k] of ref.keys.entries()) {
                const drift = keyDrift(k, clean.keys[i]);
                expect(drift, `${at} ${k.key} ${k.label}`).toEqual([]);
              }
              checked++;
            }
          }
        }
      }
      expect(checked).toBeGreaterThan(0);
    } finally {
      await browser.close();
      for (const d of dirs) rmSync(d, { recursive: true, force: true });
    }
  });

  test("regenerates the affected board references exactly", async () => {
    chromiumOnly();
    const range = prRange();
    // On PRV-27's PR, and on PRV-28's and PRV-30's (each extends it).
    test.skip(
      !range ||
        (existsAt(range.base, PRV27_TICKET) &&
          !onPrv28(range) &&
          !onPrv30(range)),
      `${PRV27_ONLY}; ${PRV28_ONLY}; ${PRV30_ONLY}`
    );
    test.setTimeout(60 * 60_000);
    if (onPrv30(range)) {
      test.setTimeout(RANGE_BOARDS.length * 45 * 60_000);
      await prv30RegeneratesExactly(range!);
      return;
    }
    const prv28 = onPrv28(range);
    const fork = forkOf(range!);
    const base = inputsAt(fork);
    const head = inputsAt(range!.head);
    const affected = affectedBoards(base, head);
    expect(affected.length).toBeGreaterThan(0);
    const changed = changedCaptures(base, head);
    // A field the unpacking would drop, on a changed D9 capture, is caught.
    const headText = git(["show", `${range!.head}:docs/boards/spec.json`]);
    const [first] = affected;
    const extra = repacked(headText, first, (b) => {
      const k = changed[first].find((c) => c in b.captures)!;
      b.captures[k].extra = true;
    });
    expect(() => specOf(extra, "mutation")).toThrow(/canonical/);
    // Committed: every capture whose plan is unchanged, and its reference
    // files, as at the base; only changed captures' references differ.
    const blobs = (sha: string) =>
      new Map(
        git(["ls-tree", "-r", sha, "--", "docs/boards/ref/"])
          .split("\n")
          .filter(Boolean)
          .map((l) => {
            const [meta, file] = l.split("\t");
            return [file.slice("docs/boards/".length), meta.split(" ")[2]];
          })
      );
    const baseBlobs = blobs(fork);
    const headBlobs = blobs(range!.head);
    const shots = (spec: SpecFile, board: string, keys: string[]) =>
      keys.flatMap((k) =>
        Object.values(spec.boards[board].captures[k]?.rows ?? {})
          .map((r) => r?.shot)
          .filter((f): f is string => !!f)
      );
    for (const board of affected) {
      const keys = changed[board];
      expect(keys.length, board).toBeGreaterThan(0);
      const { captures: was, ...wasMeta } = base.spec.boards[board];
      const { captures: now, ...nowMeta } = head.spec.boards[board];
      expect(nowMeta, board).toEqual(wasMeta);
      const kept = Object.keys(now).filter((k) => !keys.includes(k));
      const keptSince = Object.keys(was).filter((k) => !keys.includes(k));
      expect(kept.sort(), board).toEqual(keptSince.sort());
      // The paths changed captures held at the base.
      const displaced = new Set(shots(base.spec, board, keys));
      for (const k of kept) {
        if (prv28) {
          // PRV-28: an unchanged plan renders as at the base, but where its
          // shot is filed may move. Regen files each digest once, at the
          // first capture's path, so a shot moves only when the path it was
          // filed at belonged to a changed capture and no longer holds those
          // bytes. The file it names holds them.
          expect(withoutPaths(now[k]), `${board} ${k}`).toBe(
            withoutPaths(was[k])
          );
          for (const [id, row] of Object.entries(now[k].rows)) {
            if (!row?.shot) continue;
            const at = `${board} ${k} ${id}`;
            expect(sha256(blobAt(range!.head, row.shot)), at).toBe(row.shotSha);
            const from = was[k].rows[id]!.shot!;
            if (row.shot === from) continue;
            expect(displaced.has(from), `${at} moved off ${from}`).toBe(true);
            expect(headBlobs.get(from), `${at} moved off ${from}`).not.toBe(
              baseBlobs.get(from)
            );
          }
          continue;
        }
        const entry = JSON.stringify(now[k]);
        expect(entry, `${board} ${k}`).toBe(JSON.stringify(was[k]));
        for (const f of shots(head.spec, board, [k]))
          expect(headBlobs.get(f), `${board} ${k} ${f}`).toBe(baseBlobs.get(f));
      }
      // Reference files that differ from the base belong to changed captures
      // (on PRV-28, or to the moved shots of unchanged ones).
      const mine = new Set([
        ...shots(head.spec, board, keys),
        ...shots(base.spec, board, keys),
        ...(prv28
          ? [...shots(head.spec, board, kept), ...shots(base.spec, board, kept)]
          : []),
      ]);
      const prefix = `ref/${board.replace(/\.dc\.html$/, "")}/`;
      const moved = [...new Set([...baseBlobs.keys(), ...headBlobs.keys()])]
        .filter((f) => f.startsWith(prefix))
        .filter((f) => baseBlobs.get(f) !== headBlobs.get(f));
      expect(
        moved.filter((f) => !mine.has(f)),
        board
      ).toEqual([]);
    }
    // Every unaffected board: its spec.json entry and its reference files
    // as at the base.
    for (const board of Object.keys(head.manifest.boards)) {
      if (affected.includes(board)) continue;
      const prefix = `ref/${board.replace(/\.dc\.html$/, "")}/`;
      expect(JSON.stringify(head.spec.boards[board]), board).toBe(
        JSON.stringify(base.spec.boards[board])
      );
      for (const f of new Set([...baseBlobs.keys(), ...headBlobs.keys()]))
        if (f.startsWith(prefix))
          expect(headBlobs.get(f), f).toBe(baseBlobs.get(f));
    }
    // PRV-28: every opener tab-sites capture of the range boards keeps its
    // base path and digest (owner, 2026-11-27), whatever else moves.
    if (prv28) {
      let tabSites = 0;
      for (const board of RANGE_BOARDS)
        for (const [k, cap] of Object.entries(
          base.spec.boards[board].captures
        )) {
          if (!/^(light|dark)\/tab-sites(\+pre-[^-]+)?(-rm)?$/.test(k))
            continue;
          const was = cap.rows["home/opener"];
          if (!was?.shot) continue;
          const now = head.spec.boards[board].captures[k]?.rows["home/opener"];
          const at = `${board} ${k} home/opener`;
          expect(now?.shot, at).toBe(was.shot);
          expect(now?.shotSha, at).toBe(was.shotSha);
          expect(headBlobs.get(was.shot), at).toBe(baseBlobs.get(was.shot));
          tabSites++;
        }
      expect(tabSites).toBeGreaterThan(0);
    }
    // Regenerated from the committed tree with the pinned runtime: every
    // changed capture's entry, reference paths and bytes are the committed ones.
    if (!pinnedRuntime()) {
      test
        .info()
        .annotations.push({ type: "partial", description: NO_RUNTIME });
      return;
    }
    const dir = tmp("fidelity-prv27-");
    try {
      const archive = spawnSync(
        "git",
        ["archive", "--format=tar", range!.head, "docs/boards"],
        { cwd: ROOT, env: cleanEnv(), maxBuffer: 1 << 30 }
      );
      expect(archive.status).toBe(0);
      const untar = spawnSync("tar", ["-x", "-C", dir], {
        input: archive.stdout,
      });
      expect(untar.status).toBe(0);
      const work = path.join(dir, "docs/boards");
      const committed = snapshot(work);
      const cache = runtimeCache();
      // One board per run, each inside regen's time limit on a loaded host.
      for (const board of affected) {
        const run = await regen(work, { BOARDS_CACHE: cache }, [
          "--board",
          board,
        ]);
        expect(run.status, `${board}: ${run.stderr}`).toBe(0);
      }
      const made = specOf(
        readFileSync(path.join(work, "spec.json"), "utf8"),
        "the regenerated tree"
      );
      const fresh = snapshot(work);
      // On PRV-28, the whole regenerated tree (spec.json's bytes, every
      // reference file, nothing extra) is the committed one.
      if (prv28) expect(fresh).toEqual(committed);
      // On PRV-28, every capture of an affected board (moved shots too).
      for (const board of affected)
        for (const k of prv28
          ? Object.keys(head.spec.boards[board].captures)
          : changed[board]) {
          const at = `${board} ${k}`;
          const entry = JSON.stringify(made.boards[board].captures[k]);
          const want = JSON.stringify(head.spec.boards[board].captures[k]);
          expect(entry, at).toBe(want);
          for (const f of shots(made, board, [k])) {
            expect(committed[f], `${at} ${f}`).toBeDefined();
            expect(fresh[f], `${at} ${f}`).toBe(committed[f]);
          }
        }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("deviations carry the owner's signatures", () => {
    chromiumOnly();
    const range = prRange();
    test.skip(!range || existsAt(range.base, PRV27_TICKET), PRV27_ONLY);
    const fork = forkOf(range!);
    const base = inputsAt(fork);
    const head = inputsAt(range!.head);
    const before = base.register.deviations;
    const after = head.register.deviations;
    const ids = (rows: Deviation[]) => rows.map((d) => d.id);
    expect(ids(after)).toEqual(ids(before));
    const accepted = Object.fromEntries(after.map((d) => [d.id, d.accepted]));
    expect(accepted.D1).toBe("");
    for (let n = 2; n <= 14; n++)
      expect(accepted[`D${n}`], `D${n}`).toBe("owner, 2026-11-26");
    // Every other field as at the base, but D9's board selector (D5 is
    // unchanged).
    const rest = (d: Deviation) => ({
      ...d,
      accepted: "",
      board: d.id === "D9" ? "" : d.board,
    });
    for (const [i, d] of after.entries())
      expect(rest(d), d.id).toEqual(rest(before[i]));
    const d9 = after.find((d) => d.id === "D9")!;
    const items = 'li:has(> a[href="/seth"]), li:has(> a[href="/christine"])';
    expect(d9.board).toBe(items);
    // The mapped sections hide exactly the D9 and D5 board selectors, and
    // every other value in sections.json is as at the base.
    expect(sectionProblems(base, head)).toEqual([]);
    // A hide mode changed alongside D9's selector (the list items kept in
    // the layout, invisible) is caught.
    const mutated = structuredClone(head);
    const header = mutated.sections.rows.find((r) => r.id === "chrome/header")!;
    header.later!.find((l) => l.ticket === "PRV-10")!.hide[0].mode = "hide";
    expect(sectionProblems(base, mutated).length).toBeGreaterThan(0);
    // The register's text: only the sentence on acceptance changed.
    const prose = (sha: string) =>
      git(["show", `${sha}:docs/boards/deviations.md`])
        .split("\n")
        .filter((l) => !l.trim().startsWith("|"));
    const was = prose(fork);
    const now = prose(range!.head);
    const old =
      "PRV-22 seeds the rows below. None is accepted: the owner signs each one, with the date, before it applies.";
    const sentence =
      "PRV-22 seeds the rows below. A row applies once the owner signs and dates it in the `accepted` column, subject to the matching and expiry rules above.";
    expect(was).toContain(old);
    expect(now).toEqual(was.map((l) => (l === old ? sentence : l)));
  });

  test("PRV-27 changes only scoped paths", () => {
    chromiumOnly();
    const range = prRange();
    test.skip(!range || existsAt(range.base, PRV27_TICKET), PRV27_ONLY);
    const fork = forkOf(range!);
    const base = inputsAt(fork);
    const head = inputsAt(range!.head);
    // Affected boards: those whose capture plans (hide selectors included)
    // differ between the base and the head.
    const affected = affectedBoards(base, head);
    expect(affected.length).toBeGreaterThan(0);
    const refDir = (board: string) =>
      `docs/boards/ref/${board.replace(/\.dc\.html$/, "")}/`;
    const scoped = [
      "docs/boards/deviations.md",
      "docs/boards/sections.json",
      "docs/boards/spec.json",
      "e2e/fidelity-harness.spec.ts",
      PRV27_TICKET,
    ];
    const changed = git([
      "diff",
      "--name-only",
      "--no-renames",
      `${range!.base}...${range!.head}`,
    ])
      .split("\n")
      .filter(Boolean);
    const inScope = (f: string) =>
      scoped.includes(f) || affected.some((b) => f.startsWith(refDir(b)));
    expect(changed).toContain(PRV27_TICKET);
    expect(changed.filter((f) => !inScope(f))).toEqual([]);
    // Every unaffected board: its spec.json entry and its reference files'
    // paths and bytes as at the base.
    const files = (sha: string, board: string) =>
      git(["ls-tree", "-r", sha, "--", refDir(board)]);
    const boards = Object.keys(head.manifest.boards).sort();
    expect(boards).toEqual(Object.keys(base.manifest.boards).sort());
    // An unused table entry on an unaffected board is caught.
    const unaffected = boards.find((b) => !affected.includes(b))!;
    const headText = git(["show", `${range!.head}:docs/boards/spec.json`]);
    const padded = repacked(headText, unaffected, (b) => {
      b.table["0000000000000000"] = { unused: true };
    });
    expect(() => specOf(padded, "mutation")).toThrow(/canonical/);
    for (const board of boards.filter((b) => !affected.includes(b))) {
      const entry = JSON.stringify(head.spec.boards[board]);
      expect(entry, board).toBe(JSON.stringify(base.spec.boards[board]));
      expect(files(range!.head, board), board).toBe(files(fork, board));
    }
  });

  test("font rows are exact and signed", () => {
    chromiumOnly();
    // The register as PRV-31 leaves it: later tickets may sign rows of their
    // own and change D16 (PRV-32), so this runs on PRV-31's PR, and on
    // PRV-32's for the one cell it changes.
    const range = prRange();
    const prv32 =
      !!range &&
      existsAt(range.base, PRV31_TICKET) &&
      !existsAt(range.base, PRV32_TICKET);
    test.skip(
      !range || (existsAt(range.base, PRV31_TICKET) && !prv32),
      `${PRV31_ONLY}, or PRV-32's`
    );
    const register = loadBoards(BOARDS).deviations;
    if (prv32) {
      // PRV-32: D16 binds the rebuilt cut alone. The register at the head is
      // the register at the event's PR base, character for character, with
      // only D16's Built digest changed from the base cut's to the head's.
      const baseText = git([
        "show",
        `${range!.base}:docs/boards/deviations.md`,
      ]);
      const headText = git([
        "show",
        `${range!.head}:docs/boards/deviations.md`,
      ]);
      const baseCut = gitBuffer(["show", `${range!.base}:${PLEX_CUT}`]);
      const headCut = gitBuffer(["show", `${range!.head}:${PLEX_CUT}`]);
      expect(
        sha256(headCut),
        "the head's cut differs from the base's"
      ).not.toBe(sha256(baseCut));
      const authorised = d16Rebuilt(baseText, sha256(baseCut), sha256(headCut));
      expect(headText, "the register: only D16's Built digest changes").toBe(
        authorised
      );
      const head16 = parseDeviations(headText).find((d) => d.id === "D16");
      expect(head16?.built).toBe(`${PLEX_BUILT} sha256:${sha256(headCut)}`);
      expect(isAccepted(head16!)).toBe(true);
      // Controls: any other change to the register's text fails, even one
      // the parser reads as the same (an expiry of "-" written "none"), and
      // a base whose digest is not only in D16's Built cell has no
      // authorised edit.
      const row = (text: string, id: string) =>
        text
          .split("\n")
          .find((l) => new RegExp(`^\\|\\s*${id}\\s*\\|`).test(l))!;
      const d1 = row(authorised, "D1");
      expect(d1, "D1 never expires").toMatch(/\| - \|$/);
      const relabelled = authorised.replace(
        d1,
        d1.replace(/\| - \|$/, "| none |")
      );
      expect(parseDeviations(relabelled)).toEqual(parseDeviations(authorised));
      expect(relabelled).not.toBe(authorised);
      const d16Row = row(baseText, "D16");
      expect(() =>
        d16Rebuilt(
          baseText.replace(
            d16Row,
            d16Row.replace(
              /(\| )([^|`]+\(owner ruling)/,
              `$1${sha256(baseCut)} $2`
            )
          ),
          sha256(baseCut),
          sha256(headCut)
        )
      ).toThrow(/once/);
      expect(() =>
        d16Rebuilt(
          baseText.replace(`${PLEX_BUILT} sha256:`, "otherFont sha256:"),
          sha256(baseCut),
          sha256(headCut)
        )
      ).toThrow(/Built cell/);
      return;
    }
    const fonts = register.filter((d) => d.property === "font");
    expect(fonts.map((d) => d.id)).toEqual(["D16"]);
    expect(fonts[0]).toEqual({
      id: "D16",
      section: ["home/plate-finance-interior", "home/plate-ai-interior"],
      state: [
        "tab-finance",
        "tab-finance-rm",
        "plate-next",
        "plate-next-rm",
        "tab-ai",
        "tab-ai-rm",
      ],
      width: ["1440", "390"],
      theme: ["light", "dark"],
      property: "font",
      board: "IBM Plex Sans",
      built: `${PLEX_BUILT} sha256:${sha256(readFileSync(path.join(ROOT, PLEX_CUT)))}`,
      from: "the cut keeps the fragment font under the 40 KiB gate with the peso sign (owner ruling 2026-11-27)",
      accepted: "owner, 2026-11-27",
      expires: null,
    });
    expect(isAccepted(fonts[0])).toBe(true);
    // The register's prose describes the kind.
    const prose = readFileSync(path.join(BOARDS, "deviations.md"), "utf8")
      .split("\n")
      .filter((l) => !l.trim().startsWith("|"))
      .join("\n");
    expect(prose).toMatch(
      /^- `font` rows let a built family stand for a board family\./m
    );
    for (const part of [
      "`<family> sha256:<hex>`",
      "the selected\n  reference draws that section's text in the board family",
      "`font-family`",
      "`local()`",
      "A `font` row suppresses no failure",
    ])
      expect(prose, part).toContain(part);
    // Every row the PR base has is unchanged; D16 is the one row added.
    const before = parseDeviations(
      git(["show", `${forkOf(range!)}:docs/boards/deviations.md`])
    );
    for (const d of before)
      expect(
        register.find((x) => x.id === d.id),
        d.id
      ).toEqual(d);
    expect(
      register
        .filter((d) => !before.some((b) => b.id === d.id))
        .map((d) => d.id)
    ).toEqual(["D16"]);
  });

  test("PRV-31 changes only scoped paths", async ({ baseURL }) => {
    chromiumOnly();
    test.setTimeout(10 * 60_000);
    const range = prRange();
    test.skip(!range || existsAt(range.base, PRV31_TICKET), PRV31_ONLY);
    const fork = forkOf(range!);
    const head = range!.head;
    const changed = git([
      "diff",
      "--name-only",
      "--no-renames",
      `${range!.base}...${head}`,
    ])
      .split("\n")
      .filter(Boolean);
    expect(changed).toContain(PRV31_TICKET);
    expect(changed.filter((f) => !PRV31_SCOPE.includes(f))).toEqual([]);
    // The tolerances, spec.json, ref/, sections.json and manifest.json are
    // as at the base.
    const object = (sha: string, p: string) =>
      git(["rev-parse", `${sha}:${p}`]).trim();
    for (const p of [
      "docs/boards/spec.json",
      "docs/boards/ref",
      "docs/boards/sections.json",
      "docs/boards/manifest.json",
    ])
      expect(object(head, p), p).toBe(object(fork, p));
    const tolerances = (text: string) =>
      /export const TOLERANCE = \{[^}]*\} as const;/.exec(text)?.[0];
    const before = tolerances(
      git(["show", `${fork}:scripts/boards/compare.ts`])
    );
    expect(before, "TOLERANCE at the base").toBeDefined();
    expect(tolerances(git(["show", `${head}:scripts/boards/compare.ts`]))).toBe(
      before
    );
    // PRV-2's "one superfamily, within size", run on its own against the
    // build under test, still passes.
    const out = tmp("prv31-prv2-");
    try {
      const config = path.join(out, "playwright.config.ts");
      writeFileSync(
        config,
        [
          `import { defineConfig, devices } from ${JSON.stringify(createRequire(__filename).resolve("@playwright/test"))};`,
          "export default defineConfig({",
          `  testDir: ${JSON.stringify(path.join(ROOT, "e2e"))},`,
          `  outputDir: ${JSON.stringify(path.join(out, "results"))},`,
          '  reporter: "line",',
          "  retries: 0,",
          `  use: { baseURL: ${JSON.stringify(baseURL)} },`,
          '  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],',
          "});",
        ].join("\n")
      );
      const run = spawnSync(
        path.join(ROOT, "node_modules/.bin/playwright"),
        [
          "test",
          "--config",
          config,
          "--workers=1",
          "e2e/design-tokens.spec.ts",
          "-g",
          "one superfamily, within size",
        ],
        { cwd: ROOT, env: childEnv(), encoding: "utf8", timeout: 8 * 60_000 }
      );
      const output = `${run.stdout}${run.stderr}`;
      expect(run.status, output).toBe(0);
      expect(output).toMatch(/\b1 passed\b/);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

  test("dark opener expects the light board's load motion", async () => {
    chromiumOnly();
    const range = prRange();
    test.skip(!onPrv28(range), PRV28_ONLY);
    test.setTimeout(30 * 60_000);
    const base = inputsAt(forkOf(range!));
    const head = inputsAt(range!.head);
    const caps = (inputs: BoardInputs, board: string) =>
      inputs.spec.boards[board].captures;
    const loadRows = head.sections.rows.filter((r) => LOAD_ROWS.includes(r.id));
    // The ruling is applied where it was given: the dark 1440 source of the
    // opener and the range names the light desktop board, and nothing else
    // does.
    for (const row of head.sections.rows)
      for (const w of WIDTHS)
        for (const t of THEMES) {
          const want =
            w === "1440" && t === "dark" && LOAD_ROWS.includes(row.id)
              ? RANGE_LIGHT
              : undefined;
          expect(row.sources[w]?.[t].loadMotion, `${row.id} ${w} ${t}`).toBe(
            want
          );
        }
    // Every capture of the three range boards is a capture of the base once
    // D15 is taken out of its pending list.
    for (const board of RANGE_BOARDS) {
      const now = Object.keys(caps(head, board)).map((k) =>
        keyWithout(k, "D15")
      );
      expect(now.sort(), board).toEqual(Object.keys(caps(base, board)).sort());
    }
    // The light desktop and phone boards' motion, load motion included, is
    // the base's in every capture.
    for (const board of [RANGE_LIGHT, RANGE_PHONE])
      for (const [k, cap] of Object.entries(caps(head, board)))
        expect(cap.motion, `${board} ${k}`).toEqual(
          caps(base, board)[keyWithout(k, "D15")].motion
        );
    // Dark against light, capture by capture: the opener's and the range's
    // motion is the light board's (names, targets and directions exactly,
    // durations within tolerance), in every state the light board records
    // its load motion and every other.
    let loads = 0;
    for (const [k, light] of Object.entries(caps(head, RANGE_LIGHT))) {
      const dk = k.replace(/^light\//, "dark/");
      const dark = caps(head, RANGE_DARK)[dk];
      expect(dark, dk).toBeDefined();
      const where = { state: dk, width: "1440", theme: "dark" };
      const named = (m: Motion[]) =>
        m.map((x) => `${x.key}|${x.name}|${x.direction}`).sort();
      for (const row of loadRows) {
        const l = rowMotion(light.motion, row);
        const d = rowMotion(dark.motion, row);
        expect(named(d), `${dk} ${row.id}`).toEqual(named(l));
        expect(
          compareMotion(row.id, where, l, d).map(describeFailure),
          `${dk} ${row.id}`
        ).toEqual([]);
      }
      const names = light.motion
        .filter((m) => LOAD_ROWS.includes(m.row ?? ""))
        .map((m) => m.name);
      if (LOAD_NAMES.some((n) => names.includes(n))) {
        loads++;
        expect(k, "load motion with reduced motion").not.toMatch(/-rm$/);
        for (const n of LOAD_NAMES) expect(names, `${k} ${n}`).toContain(n);
      }
    }
    // The full board and its partial build, before and after D15.
    expect(loads).toBeGreaterThanOrEqual(2);
    const darkKeys = Object.keys(caps(head, RANGE_DARK));
    expect(darkKeys).toContain("dark/default");
    expect(
      darkKeys.filter((k) => /^dark\/default\+pre-\S*D15/.test(k)).length
    ).toBeGreaterThan(0);
    // Dark desktop, every capture (both D15 variants of each default):
    // reduced motion still runs nothing, and the motion an interaction
    // records is the base's. A default capture's motion is its load motion:
    // what is not the opener's or the range's is the base's too.
    for (const [k, cap] of Object.entries(caps(head, RANGE_DARK))) {
      const was = caps(base, RANGE_DARK)[keyWithout(k, "D15")];
      if (k.endsWith("-rm")) expect(cap.motion, k).toEqual([]);
      const loading = /^dark\/default(\+pre-[^-]+)?$/.test(k);
      const strip = (m: Motion[]) =>
        loading ? m.filter((x) => !LOAD_ROWS.includes(x.row ?? "")) : m;
      expect(strip(cap.motion), k).toEqual(strip(was.motion));
      if (loading) expect(strip(was.motion).length, k).toBe(was.motion.length);
    }

    // With the pinned runtime: a fixture that plays the opening animation in
    // dark (the dark board, not held as a still frame) passes the dark
    // references' load motion, and one that skips it (the dark board as
    // drawn) fails with "does not run". Fixtures render as a site does,
    // with their own load motion.
    const runtime = pinnedRuntime();
    if (!runtime) {
      test
        .info()
        .annotations.push({ type: "partial", description: NO_RUNTIME });
      return;
    }
    const own = structuredClone(head);
    for (const row of own.sections.rows)
      for (const w of WIDTHS)
        for (const t of THEMES) delete row.sources[w]?.[t].loadMotion;
    const html = readFileSync(path.join(BOARDS, RANGE_DARK), "utf8");
    const still = "const seen = !!st.seen || true;";
    expect(html.split(still).length - 1).toBe(1);
    const playing = boardsWith(
      RANGE_DARK,
      html.replace(still, "const seen = !!st.seen || false;")
    );
    const browser = await chromium.launch({ args: RASTER_ARGS });
    try {
      const bt = boardThemes(own.sections, RANGE_DARK, "1440").find(
        (b) => b.theme === "dark"
      )!;
      const plans = plannedCaptures(own.sections, bt, own.register).filter(
        (p) => p.state === "default" && !p.rm
      );
      expect(plans.length).toBeGreaterThanOrEqual(2);
      const none = async () => null;
      for (const plan of plans) {
        const ref = caps(head, RANGE_DARK)[plan.key];
        const where = { state: "default", width: "1440", theme: "dark" };
        const args = [own, runtime, RANGE_DARK, bt, plan, plan.hide] as const;
        const plays = await renderPlan(browser, playing, ...args, none);
        const skips = await renderPlan(browser, BOARDS, ...args, none);
        for (const row of loadRows) {
          const want = rowMotion(ref.motion, row);
          expect(want.length, `${plan.key} ${row.id}`).toBeGreaterThan(0);
          const pass = compareMotion(
            row.id,
            where,
            want,
            rowMotion(plays.capture.motion, row)
          );
          expect(pass.map(describeFailure), `${plan.key} ${row.id}`).toEqual(
            []
          );
          const fail = compareMotion(
            row.id,
            where,
            want,
            rowMotion(skips.capture.motion, row)
          );
          expect(
            fail.map((f) => [f.property, f.actual]),
            `${plan.key} ${row.id}`
          ).toEqual(
            [...want]
              .sort((a, b) =>
                `${a.key}|${a.direction}`.localeCompare(
                  `${b.key}|${b.direction}`
                )
              )
              .map((m) => [`motion ${m.key} ${m.name}`, "does not run"])
          );
        }
      }
    } finally {
      await browser.close();
      rmSync(playing, { recursive: true, force: true });
    }
  });

  test("credit links deferred until PRV-8", async () => {
    chromiumOnly();
    test.setTimeout(40 * 60_000);
    const head = inputsAt(null);
    const { deviations, merged } = head.register;
    // D15 as signed, its expiry included, before anything can skip: a D15
    // expiring with a ticket already merged fails here rather than skipping.
    expect(d15Problems(deviations), "D15 as signed").toEqual([]);
    // The control expires D15 with a merged ticket other than its own.
    const other = merged.find((t) => t !== D15_SIGNED.expires);
    expect(
      other,
      `a merged ticket other than ${D15_SIGNED.expires} for the control`
    ).toBeDefined();
    const early = deviations.map((d) =>
      d.id === "D15" ? { ...d, expires: other! } : d
    );
    expect(d15Problems(early), "D15 expiring with a merged ticket").toEqual([
      `D15 expires: expected "PRV-8", got ${JSON.stringify(other)}`,
    ]);
    const d15 = deviations.find((d) => d.id === "D15")!;
    test.skip(merged.includes(d15.expires!), "PRV-8 has merged: D15 expired");
    const row = head.sections.rows.find((r) => r.id === DASHBOARDS)!;
    expect(row.later).toEqual([
      { ticket: "PRV-8", hide: [{ selector: CREDIT_LINKS, mode: "unwrap" }] },
    ]);
    const active = activeDeviations(deviations, merged);
    const after: BoardInputs = {
      ...head,
      register: { deviations, merged: [...merged, "PRV-8"] },
    };
    const activeAfter = activeDeviations(deviations, after.register.merged);
    const controls = (r: RowMeasure) =>
      r.keys.filter((k) => k.key.startsWith("control:")).map((k) => k.label);
    interface Case {
      board: string;
      bt: BoardTheme;
      where: { state: string; width: Width; theme: Theme };
      plan: PlannedCapture;
      later: PlannedCapture;
      ref: RowMeasure;
    }
    const cases: Case[] = [];
    // Every drawn width, theme and state, reduced motion included, as the
    // check reads it: the credit is plain text, neither name a control. The
    // board as drawn (the full-board capture) still links both.
    for (const width of WIDTHS) {
      const src = row.sources[width];
      if (!src) continue;
      for (const theme of THEMES) {
        const board = src[theme].board;
        const bt = boardThemes(head.sections, board, width).find(
          (b) => b.theme === theme
        )!;
        for (const state of rowStates(head.sections, row, width))
          for (const rm of [false, true]) {
            const where = { state: stateName(state, { rm }), width, theme };
            const at = `${board} ${theme} ${where.state}`;
            const pending = laterFor(active, merged, bt.rows, where);
            expect(pending, at).toContain("D15");
            const key = `${theme}/${stateName(state, { rm, pending })}`;
            const plan = plannedCaptures(head.sections, bt, head.register).find(
              (p) => p.key === key
            )!;
            expect(plan, `${at} plan`).toBeDefined();
            const ref = head.spec.boards[board].captures[key]?.rows[row.id];
            expect(ref, `${at} reference`).toBeTruthy();
            expect(ref!.copy, at).toContain(CREDIT);
            expect(controls(ref!), at).not.toContain("Seth");
            expect(controls(ref!), at).not.toContain("Christine");
            expect(
              ref!.keys.map((k) => k.label),
              at
            ).toContain(CREDIT);
            const drawn =
              head.spec.boards[board].captures[
                `${theme}/${stateName(state, { rm })}`
              ].rows[row.id]!;
            expect(controls(drawn), at).toEqual(
              expect.arrayContaining(["Seth", "Christine"])
            );
            // With PRV-8 merged, the capture the check reads hides
            // everything it hid before but the links.
            const pendingAfter = laterFor(
              activeAfter,
              after.register.merged,
              bt.rows,
              where
            );
            expect(pendingAfter, at).toEqual(
              pending.filter((d) => d !== "D15")
            );
            const later = plannedCaptures(
              head.sections,
              bt,
              after.register
            ).find(
              (p) =>
                p.key ===
                `${theme}/${stateName(state, { rm, pending: pendingAfter })}`
            )!;
            expect(later.hide, at).toEqual(
              plan.hide.filter((h) => h.mode !== "unwrap")
            );
            cases.push({ board, bt, where, plan, later, ref: ref! });
          }
      }
    }
    expect(cases.length).toBe(
      d15.width.length * d15.theme.length * d15.state.length
    );

    // With the pinned runtime, against fixture plates rendered as regen
    // renders the board, with every other hide the capture makes.
    const runtime = pinnedRuntime();
    if (!runtime) {
      test
        .info()
        .annotations.push({ type: "partial", description: NO_RUNTIME });
      return;
    }
    const linked =
      /Built by <a href="#seth">Seth<\/a> · Tested by <a href="#christine">Christine<\/a>/g;
    const credit = new RegExp(`\\s*<p [^>]*>${linked.source}</p>`, "g");
    const dirs = new Map<string, { plain: string; omitted: string }>();
    for (const board of new Set(cases.map((c) => c.board))) {
      const html = readFileSync(path.join(BOARDS, board), "utf8");
      expect(html.match(linked)?.length ?? 0, board).toBeGreaterThan(0);
      expect(html.match(credit)?.length, board).toBe(
        html.match(linked)?.length
      );
      dirs.set(board, {
        plain: boardsWith(board, html.replace(linked, CREDIT)),
        omitted: boardsWith(board, html.replace(credit, "")),
      });
    }
    const browser = await chromium.launch({ args: RASTER_ARGS });
    try {
      const none = async () => null;
      for (const c of cases) {
        const at = `${c.board} ${c.where.theme} ${c.where.state}`;
        const { plain, omitted } = dirs.get(c.board)!;
        const render = async (dir: string, inputs: BoardInputs) =>
          (
            await renderPlan(
              browser,
              dir,
              inputs,
              runtime,
              c.board,
              c.bt,
              c.plan,
              c.later.hide,
              none
            )
          ).capture.rows[row.id] ?? null;
        const fxPlain = await render(plain, head);
        const fxLinked = await render(BOARDS, head);
        const fxOmitted = await render(omitted, head);
        // Before PRV-8: the committed reference, as the check applies it.
        const ref = applyToReference(c.ref, row.id, c.where, active);
        const vs = (r: RowMeasure, fx: RowMeasure | null) =>
          compareRow(row.id, c.where, r, fx).map(describeFailure);
        expect(vs(ref, fxPlain), `${at} plain`).toEqual([]);
        expect(vs(ref, fxLinked).length, `${at} linked`).toBeGreaterThan(0);
        expect(vs(ref, fxOmitted).length, `${at} omitted`).toBeGreaterThan(0);
        // After PRV-8: the reference regen renders for that register (the
        // board's links in place) wants the links.
        const made = await renderPlan(
          browser,
          BOARDS,
          after,
          runtime,
          c.board,
          c.bt,
          c.later,
          c.later.hide,
          none
        );
        const refAfter = applyToReference(
          made.capture.rows[row.id]!,
          row.id,
          c.where,
          activeAfter
        );
        expect(controls(refAfter), at).toEqual(
          expect.arrayContaining(["Seth", "Christine"])
        );
        expect(vs(refAfter, fxLinked), `${at} linked after`).toEqual([]);
        expect(
          vs(refAfter, fxPlain).length,
          `${at} plain after`
        ).toBeGreaterThan(0);
      }
    } finally {
      await browser.close();
      for (const d of dirs.values())
        for (const dir of Object.values(d))
          rmSync(dir, { recursive: true, force: true });
    }
  });

  test("D19 is the owner's signed credit-link row", () => {
    chromiumOnly();
    const range = prRange();
    const head = inputsAt(range ? range.head : null);
    const { deviations, merged } = head.register;
    // D19 as signed, its expiry included, before anything can skip: a D19
    // expiring with a ticket already merged fails here rather than skipping.
    expect(d19Problems(deviations), "D19 as signed").toEqual([]);
    const other = merged.find((t) => t !== D19_SIGNED.expires);
    expect(
      other,
      `a merged ticket other than ${D19_SIGNED.expires} for the control`
    ).toBeDefined();
    const early = deviations.map((d) =>
      d.id === "D19" ? { ...d, expires: other! } : d
    );
    expect(d19Problems(early), "D19 expiring with a merged ticket").toEqual([
      `D19 expires: expected "PRV-8", got ${JSON.stringify(other)}`,
    ]);
    const d19 = deviations.find((d) => d.id === "D19")!;
    expect(isAccepted(d19), "D19 is signed").toBe(true);
    // The signed line, once, after D16; the register's last row only in
    // PRV-36's own PR, since a later PR appends rows after it (PRV-44).
    const lines = (
      range
        ? git(["show", `${range.head}:docs/boards/deviations.md`])
        : readFileSync(path.join(BOARDS, "deviations.md"), "utf8")
    ).split("\n");
    expect(lines.filter((l) => l === D19_ROW)).toHaveLength(1);
    expect(d19PlaceProblems(lines, onPrv36(range))).toEqual([]);
    // Its sections and states are the derived cells: each interior's drawn
    // states at both widths, the lab interiors left out.
    for (const id of D19_INTERIORS) {
      const row = head.sections.rows.find((r) => r.id === id)!;
      for (const width of WIDTHS)
        expect(rowStates(head.sections, row, width), `${id} ${width}`).toEqual(
          D19_CELLS[id]
        );
    }
    for (const id of LAB_INTERIORS) expect(d19.section).not.toContain(id);
    // For the work audit: PRV-8 has not merged at the PR base.
    if (onPrv36(range)) {
      const baseMerged = JSON.parse(
        git(["show", `${range!.base}:docs/boards/merged.json`])
      ) as string[];
      expect(baseMerged, "the PR base's merged.json").not.toContain("PRV-8");
    }
    test.skip(merged.includes(d19.expires!), "PRV-8 has merged: D19 expired");
    // AC2: each interior carries the Dashboards plate's entry, which D19
    // stands for; the lab interiors carry none.
    const dashboards = head.sections.rows.find((r) => r.id === DASHBOARDS)!;
    expect(dashboards.later).toEqual([D19_ENTRY]);
    for (const id of D19_INTERIORS) {
      const row = head.sections.rows.find((r) => r.id === id)!;
      expect(row.later, id).toEqual([D19_ENTRY]);
      expect(laterSelector(row.later![0].hide), id).toBe(d19.board);
      expect(laterBuilt(row.later![0]), id).toBe(d19.built);
    }
    for (const id of LAB_INTERIORS) {
      const row = head.sections.rows.find((r) => r.id === id);
      expect(row, id).toBeDefined();
      expect(row!.later ?? [], id).not.toContainEqual(D19_ENTRY);
    }
    // Without the three entries, sections.json is the PR base's.
    if (onPrv36(range))
      expect(withoutD19(head.sections)).toEqual(
        inputsAt(forkOf(range!)).sections
      );
  });

  test("credit links deferred on the interiors until PRV-8", async () => {
    chromiumOnly();
    test.setTimeout(180 * 60_000);
    const head = inputsAt(null);
    const { deviations, merged } = head.register;
    expect(d19Problems(deviations), "D19 as signed").toEqual([]);
    test.skip(merged.includes("PRV-8"), "PRV-8 has merged: D19 expired");
    const controls = (r: RowMeasure) =>
      r.keys.filter((k) => k.key.startsWith("control:")).map((k) => k.label);
    // AC3 on the committed references: every key planned with D19 pending
    // against its twin.
    const twins = d19TwinProblems(head);
    expect(twins.problems).toEqual([]);
    expect(twins.pairs.length, "parent shot pairs").toBeGreaterThan(0);
    // Planted: an interior keeps a link, and an out-of-cell entry differs.
    const planted = structuredClone(head);
    // A D19 variant whose interior is drawn (D11 leaves the plates' contents
    // out until PRV-6, so its stages draw none), and one the check plans at
    // the head's register: a stage whose rows have expired (D14 once PRV-7
    // merges) is never read, so a plant there would go unseen.
    const planned = new Set(
      boardThemes(
        head.sections,
        RANGE_LIGHT,
        head.manifest.boards[RANGE_LIGHT].width
      ).flatMap((bt) =>
        plannedCaptures(head.sections, bt, head.register).map((p) => p.key)
      )
    );
    const [firstKey] = Object.entries(planted.spec.boards[RANGE_LIGHT].captures)
      .filter(
        ([k, c]) =>
          planned.has(k) &&
          keyParts(k).pending.includes("D19") &&
          D19_INTERIORS.some((id) => c.rows[id])
      )
      .map(([k]) => k);
    expect(firstKey).toBeDefined();
    const twin =
      planted.spec.boards[RANGE_LIGHT].captures[keyWithout(firstKey, "D19")];
    const cap = planted.spec.boards[RANGE_LIGHT].captures[firstKey];
    const interior = D19_INTERIORS.find((id) => cap.rows[id])!;
    const seth = twin.rows[interior]!.keys.find(
      (k) => isCredit(k) && k.label === "Seth"
    )!;
    cap.rows[interior]!.keys.push(seth);
    cap.rows["home/contact"]!.copy += "!";
    expect(d19TwinProblems(planted).problems).toEqual(
      expect.arrayContaining([
        `${RANGE_LIGHT} ${firstKey} ${interior}: still counts a credit link`,
        `${RANGE_LIGHT} ${firstKey} home/contact: differs from ${keyWithout(firstKey, "D19")}`,
      ])
    );
    // Planted: a parent row's measure changes beside its shot.
    const plate = d19Parents(interior)[1];
    cap.rows[plate]!.box = [
      cap.rows[plate]!.box[0] + 3,
      ...cap.rows[plate]!.box.slice(1),
    ] as [number, number, number, number];
    expect(d19TwinProblems(planted).problems).toContain(
      `${RANGE_LIGHT} ${firstKey} ${plate}: differs from ${keyWithout(firstKey, "D19")}`
    );
    // The parent shots differ from their twins' only at the two names'
    // underlines, inside the interior's credit line.
    {
      const browser = await chromium.launch({ args: RASTER_ARGS });
      try {
        const file = (shot: string) => readFileSync(path.join(BOARDS, shot));
        expect(await underlineProblems(browser, twins.pairs, file)).toEqual([]);
        // Planted: the credit line moved elsewhere in the shot; a twin from
        // the other parent row (a difference that is not the underlines).
        const [p] = twins.pairs;
        const moved = {
          ...p,
          credit: [p.credit[0], p.credit[1] + 100, p.credit[2], p.credit[3]],
        } satisfies UnderlinePair;
        const rowOf = (q: UnderlinePair) => q.at.split(" ").pop();
        const other = twins.pairs.find(
          (q) =>
            q.at.split(" ")[0] === p.at.split(" ")[0] && rowOf(q) !== rowOf(p)
        );
        expect(other, "a pair for the other parent row").toBeDefined();
        const themed = { ...p, twinShot: other!.twinShot };
        const caught = await underlineProblems(browser, [moved, themed], file);
        expect(caught).toEqual([
          expect.stringContaining(`${p.at}: strong pixels`),
          expect.stringMatching(
            new RegExp(
              `^${escapeRe(p.at)}: (\\d+ pixels differ strongly|its shot's size differs)$`
            )
          ),
        ]);
      } finally {
        await browser.close();
      }
    }
    // No capture on the range boards records a credit link in these rows
    // outside D19's cells, and none with D19 pending records one at all;
    // home/contact still counts both names.
    let contact = 0;
    for (const board of RANGE_BOARDS)
      for (const [key, c] of Object.entries(head.spec.boards[board].captures)) {
        const { state, pending } = keyParts(key);
        for (const id of D19_INTERIORS) {
          const r = c.rows[id];
          if (!r || !r.keys.some(isCredit)) continue;
          expect(D19_CELLS[id], `${board} ${key} ${id}`).toContain(state);
          expect(pending, `${board} ${key} ${id}`).not.toContain("D19");
        }
        if (pending.includes("D19") && c.rows["home/contact"]) {
          expect(controls(c.rows["home/contact"]!), `${board} ${key}`).toEqual(
            expect.arrayContaining(["Seth", "Christine"])
          );
          contact++;
        }
      }
    expect(contact, "home/contact drawn with D19 pending").toBeGreaterThan(0);

    // AC4: PRV-6's register (on top of PRV-4 and PRV-5) and the same with
    // PRV-8 merged.
    const before: Register = {
      deviations,
      merged: [...new Set([...merged, "PRV-5", "PRV-6"])],
    };
    const after: Register = {
      deviations,
      merged: [...before.merged, "PRV-8"],
    };
    expect(expiringTickets(head.register)).toContain("PRV-8");
    const staged = (m: string[]) =>
      m
        .filter(
          (t) =>
            merged.includes(t) || expiringTickets(head.register).includes(t)
        )
        .sort();
    const stages = expiryStages(head.register).map((s) => [...s].sort());
    expect(stages).toContainEqual(staged(before.merged));
    expect(stages).toContainEqual(staged(after.merged));
    const activeBefore = activeDeviations(deviations, before.merged);
    const activeAfter = activeDeviations(deviations, after.merged);
    interface Case {
      id: string;
      board: string;
      bt: BoardTheme;
      where: { state: string; width: Width; theme: Theme };
      plan: PlannedCapture;
      later: PlannedCapture;
      refBefore: RowMeasure;
      refAfter: RowMeasure;
    }
    const cases: Case[] = [];
    for (const cell of d19Cells()) {
      const row = head.sections.rows.find((r) => r.id === cell.id)!;
      const board = row.sources[cell.width]![cell.theme].board;
      const bt = boardThemes(head.sections, board, cell.width).find(
        (b) => b.theme === cell.theme
      )!;
      const where = {
        state: stateName(cell.state, { rm: cell.rm }),
        width: cell.width,
        theme: cell.theme,
      };
      const at = `${board} ${cell.id} ${cell.theme} ${where.state}`;
      const pendBefore = laterFor(activeBefore, before.merged, bt.rows, where);
      const pendAfter = laterFor(activeAfter, after.merged, bt.rows, where);
      expect(pendBefore, at).toContain("D19");
      expect(pendAfter, at).toEqual(pendBefore.filter((d) => d !== "D19"));
      const keyBefore = `${cell.theme}/${stateName(cell.state, { rm: cell.rm, pending: pendBefore })}`;
      const keyAfter = `${cell.theme}/${stateName(cell.state, { rm: cell.rm, pending: pendAfter })}`;
      expect(keyAfter, at).toBe(keyWithout(keyBefore, "D19"));
      // Both stages plan without a conflict, and the full plan makes both.
      for (const register of [before, after])
        expect(() =>
          plannedCaptures(head.sections, bt, register)
        ).not.toThrow();
      const plans = plannedCaptures(head.sections, bt, head.register);
      const plan = plans.find((p) => p.key === keyBefore)!;
      const later = plans.find((p) => p.key === keyAfter)!;
      expect(plan, `${at} ${keyBefore}`).toBeDefined();
      expect(later, `${at} ${keyAfter}`).toBeDefined();
      expect(later.hide, at).toEqual(
        plan.hide.filter((h) => h.mode !== "unwrap")
      );
      const captures = head.spec.boards[board].captures;
      const refBefore = captures[keyBefore]?.rows[cell.id];
      const refAfter = captures[keyAfter]?.rows[cell.id];
      expect(refBefore, `${at} ${keyBefore}`).toBeTruthy();
      expect(refAfter, `${at} ${keyAfter}`).toBeTruthy();
      expect(refBefore!.copy, at).toBe(refAfter!.copy);
      expect(refBefore!.copy, at).toContain(CREDIT);
      expect(controls(refBefore!), at).not.toContain("Seth");
      expect(controls(refBefore!), at).not.toContain("Christine");
      expect(controls(refAfter!), at).toEqual(
        expect.arrayContaining(["Seth", "Christine"])
      );
      cases.push({
        id: cell.id,
        board,
        bt,
        where,
        plan,
        later,
        refBefore: refBefore!,
        refAfter: refAfter!,
      });
    }
    expect(cases).toHaveLength(
      D19_SIGNED.width.length *
        D19_SIGNED.theme.length *
        D19_SIGNED.state.length
    );
    // The ticket's examples, from PRV-36's original register (PRV-4, PRV-5
    // and PRV-6 merged): the key the check reads once PRV-8 merges. And
    // with PRV-7 merged first (D14 expired) and PRV-8 still pending, the
    // desktop key loses D14 too.
    const exampleKey = (m: string[], width: Width) => {
      const reg = [...m, "PRV-8"];
      const row = head.sections.rows.find(
        (r) => r.id === "home/plate-finance-interior"
      )!;
      const board = row.sources[width]!.light.board;
      const bt = boardThemes(head.sections, board, width).find(
        (b) => b.theme === "light"
      )!;
      const where = { state: "tab-finance", width, theme: "light" as Theme };
      const pending = laterFor(
        activeDeviations(deviations, reg),
        reg,
        bt.rows,
        where
      );
      const before = laterFor(
        activeDeviations(deviations, m),
        m,
        bt.rows,
        where
      );
      expect(before, `${width} ${m.join("+")}`).toContain("D19");
      return `light/${stateName("tab-finance", { rm: false, pending })}`;
    };
    const original = ["PRV-4", "PRV-5", "PRV-6"];
    expect(exampleKey(original, "1440")).toBe("light/tab-finance+pre-D14");
    expect(exampleKey(original, "390")).toBe("light/tab-finance");
    expect(exampleKey([...original, "PRV-7"], "1440")).toBe(
      "light/tab-finance"
    );
    expect(exampleKey([...original, "PRV-7"], "390")).toBe("light/tab-finance");

    // With the pinned runtime, against fixture plates rendered as regen
    // renders the board, with every other hide the capture makes.
    const runtime = pinnedRuntime();
    if (!runtime) {
      test
        .info()
        .annotations.push({ type: "partial", description: NO_RUNTIME });
      return;
    }
    const linked =
      /Built by <a href="#seth">Seth<\/a> · Tested by <a href="#christine">Christine<\/a>/g;
    const credit = new RegExp(`\\s*<p [^>]*>${linked.source}</p>`, "g");
    const dirs = new Map<string, { plain: string; omitted: string }>();
    for (const board of new Set(cases.map((c) => c.board))) {
      const html = readFileSync(path.join(BOARDS, board), "utf8");
      expect(html.match(linked)?.length ?? 0, board).toBeGreaterThan(0);
      expect(html.match(credit)?.length, board).toBe(
        html.match(linked)?.length
      );
      dirs.set(board, {
        plain: boardsWith(board, html.replace(linked, CREDIT)),
        omitted: boardsWith(board, html.replace(credit, "")),
      });
    }
    const browser = await chromium.launch({ args: RASTER_ARGS });
    try {
      const none = async () => null;
      for (const c of cases) {
        const at = `${c.board} ${c.id} ${c.where.theme} ${c.where.state}`;
        const { plain, omitted } = dirs.get(c.board)!;
        const render = async (dir: string) =>
          (
            await renderPlan(
              browser,
              dir,
              head,
              runtime,
              c.board,
              c.bt,
              c.plan,
              c.later.hide,
              none
            )
          ).capture.rows[c.id] ?? null;
        const fxPlain = await render(plain);
        const fxLinked = await render(BOARDS);
        const fxOmitted = await render(omitted);
        const vs = (r: RowMeasure, fx: RowMeasure | null) =>
          compareRow(c.id, c.where, r, fx).map(describeFailure);
        // Before PRV-8: the committed reference, as the check applies it.
        const refB = applyToReference(c.refBefore, c.id, c.where, activeBefore);
        expect(vs(refB, fxPlain), `${at} plain`).toEqual([]);
        expect(vs(refB, fxLinked).length, `${at} linked`).toBeGreaterThan(0);
        expect(vs(refB, fxOmitted).length, `${at} omitted`).toBeGreaterThan(0);
        // After PRV-8: the committed reference the check then reads wants
        // the links.
        const refA = applyToReference(c.refAfter, c.id, c.where, activeAfter);
        expect(vs(refA, fxLinked), `${at} linked after`).toEqual([]);
        expect(vs(refA, fxPlain).length, `${at} plain after`).toBeGreaterThan(
          0
        );
      }
    } finally {
      await browser.close();
      for (const d of dirs.values())
        for (const dir of Object.values(d))
          rmSync(dir, { recursive: true, force: true });
    }
  });

  test("D19 leaves Dashboards and D15 alone", () => {
    chromiumOnly();
    const range = prRange();
    test.skip(!onPrv36(range), PRV36_ONLY);
    test.setTimeout(20 * 60_000);
    const fork = forkOf(range!);
    const base = inputsAt(fork);
    const head = inputsAt(range!.head);
    // D15's line, its parsed cells and the Dashboards row as at the base.
    const d15Line = (sha: string) =>
      git(["show", `${sha}:docs/boards/deviations.md`])
        .split("\n")
        .filter((l) => l.startsWith("| D15 |"));
    expect(d15Line(fork)).toHaveLength(1);
    expect(d15Line(range!.head)).toEqual(d15Line(fork));
    expect(d15Problems(head.register.deviations)).toEqual([]);
    const row = (inputs: BoardInputs) =>
      inputs.sections.rows.find((r) => r.id === DASHBOARDS);
    expect(row(head)).toEqual(row(base));
    // Every capture and shot the base had, as at the base (a shot re-filed
    // under a D19 variant's name keeps its bytes); nothing else changes.
    const { moved, problems } = prv36Changes(range!);
    expect(problems).toEqual([]);
    test.info().annotations.push({
      type: "re-filed shots",
      description: `${moved.length} pre-existing shots re-filed under a D19 variant's name, same bytes`,
    });
    // Planted: a pre-existing Dashboards entry changes; a pre-existing shot
    // changes bytes; a shot moves to a path no variant names.
    const key = Object.keys(head.spec.boards[RANGE_LIGHT].captures).find(
      (k) =>
        head.spec.boards[RANGE_LIGHT].captures[k].rows[DASHBOARDS]?.shot &&
        head.spec.boards[RANGE_LIGHT].captures[k].rows[DASHBOARDS]?.shot ===
          base.spec.boards[RANGE_LIGHT].captures[k]?.rows[DASHBOARDS]?.shot
    )!;
    expect(key).toBeDefined();
    const planted = (
      plant: (spec: SpecFile, blobs: Map<string, string>) => void
    ) => prv36Changes(range!, plant).problems;
    expect(
      planted((spec) => {
        spec.boards[RANGE_LIGHT].captures[key].rows[DASHBOARDS]!.copy += "!";
      })
    ).toContain(`${RANGE_LIGHT} ${key}: its entry differs from the base`);
    const shot =
      head.spec.boards[RANGE_LIGHT].captures[key].rows[DASHBOARDS]!.shot!;
    expect(
      planted((_, blobs) => {
        blobs.set(shot, "0".repeat(40));
      })
    ).toContainEqual(expect.stringContaining("differs from the base"));
    expect(
      planted((spec, blobs) => {
        const r = spec.boards[RANGE_LIGHT].captures[key].rows[DASHBOARDS]!;
        const elsewhere = `${path.dirname(r.shot!)}/planted.webp`;
        blobs.set(elsewhere, blobs.get(r.shot!)!);
        r.shot = elsewhere;
      })
    ).toContainEqual(
      expect.stringContaining(`${RANGE_LIGHT} ${key} ${DASHBOARDS}: re-filed`)
    );
  });

  test("D19 regenerates the range references exactly", async () => {
    chromiumOnly();
    const range = prRange();
    test.skip(!onPrv36(range), PRV36_ONLY);
    test.setTimeout(RANGE_BOARDS.length * 45 * 60_000);
    const { fork, base, affected, added, problems } = prv36Changes(range!);
    expect(problems).toEqual([]);
    // Only the range boards' plans change, and only by D19's variants.
    expect(affected).toEqual([...RANGE_BOARDS].sort());
    const total = affected.reduce((n, b) => n + added[b].length, 0);
    for (const board of affected)
      test.info().annotations.push({
        type: board,
        description: `${added[board].length} D19 variants added`,
      });
    // The base's register with D19 and its entries taken back out plans
    // exactly the base's keys: what the head adds is D19's doing.
    const head = inputsAt(range!.head);
    const withoutRow: Register = {
      deviations: head.register.deviations.filter((d) => d.id !== "D19"),
      merged: head.register.merged,
    };
    for (const board of affected) {
      const pin = head.manifest.boards[board];
      const keys = boardThemes(withoutD19(head.sections), board, pin.width)
        .flatMap((bt) =>
          plannedCaptures(withoutD19(head.sections), bt, withoutRow)
        )
        .map((p) => p.key)
        .sort();
      expect(keys, board).toEqual(
        Object.keys(base.spec.boards[board].captures).sort()
      );
    }
    if (fork === PRV36_COUNTED_BASE)
      expect(total).toBe(PRV36_ADDED_AT_COUNTED_BASE);
    if (!pinnedRuntime()) {
      test
        .info()
        .annotations.push({ type: "partial", description: NO_RUNTIME });
      return;
    }
    const dir = tmp("fidelity-prv36-");
    try {
      const archive = spawnSync(
        "git",
        ["archive", "--format=tar", range!.head, "docs/boards"],
        { cwd: ROOT, env: cleanEnv(), maxBuffer: 1 << 30 }
      );
      expect(archive.status).toBe(0);
      const untar = spawnSync("tar", ["-x", "-C", dir], {
        input: archive.stdout,
      });
      expect(untar.status).toBe(0);
      const work = path.join(dir, "docs/boards");
      const committed = snapshot(work);
      for (const board of affected) {
        const run = await regen(work, { BOARDS_CACHE: runtimeCache() }, [
          "--board",
          board,
        ]);
        expect(run.status, `${board}: ${run.stderr}`).toBe(0);
      }
      expect(snapshot(work)).toEqual(committed);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("PRV-6 passes its interior rows after merging D19", async () => {
    chromiumOnly();
    const target = process.env.PRV36_SCRATCH_MERGE?.trim();
    test.skip(
      !!process.env.CI || !target,
      "a local proof: set PRV36_SCRATCH_MERGE to the PRV-6 commit"
    );
    test.setTimeout(6 * 60 * 60_000);
    const prv6 = git(["rev-parse", "--verify", `${target}^{commit}`]).trim();
    const head = git(["rev-parse", "HEAD"]).trim();
    // PRV-6 itself is untouched: every worktree on its commit, and its
    // remote branch, read before and after.
    const watched = () => ({
      trees: worktrees()
        .filter((w) => w.head === prv6)
        .map((w) => ({
          ...w,
          status: git(["-C", w.path, "status", "--porcelain"]),
        })),
      remote: git([
        "for-each-ref",
        "--format=%(refname) %(objectname)",
        "refs/remotes/origin/seth/prv-6-real-plates",
      ]),
    });
    const was = watched();
    const runtime = pinnedRuntime();
    expect(runtime, NO_RUNTIME).not.toBeNull();
    const dir = tmp("fidelity-prv36-merge-");
    const log: string[] = [];
    const run = (
      cmd: string,
      args: string[],
      env: Record<string, string> = {}
    ) => {
      const out = spawnSync(cmd, args, {
        cwd: dir,
        env: childEnv(env),
        encoding: "utf8",
        maxBuffer: 1 << 28,
        timeout: 4 * 60 * 60_000,
      });
      log.push(`$ ${cmd} ${args.join(" ")}\n${out.stdout}${out.stderr}`);
      return out;
    };
    try {
      // A scratch clone outside every worktree, at PRV-6's commit.
      expect(
        run("git", ["clone", "-q", "--no-checkout", ROOT, "."]).status
      ).toBe(0);
      expect(run("git", ["checkout", "-q", "--detach", prv6]).status).toBe(0);
      // A whole merge of this head also brings in main since PRV-6 forked
      // (PRV-5's squash, PRV-34), whose source conflicts are PRV-6's to
      // resolve when it merges main. The log records them; the proof takes
      // only what PRV-36 adds to the board inputs: D19's line as the
      // register's last row, and the three later entries. spec.json and
      // ref/ are never merged: regen makes them at this tree.
      run("git", ["merge-tree", "--write-tree", "--name-only", prv6, head]);
      const boards = path.join(dir, "docs/boards");
      const register = readFileSync(
        path.join(boards, "deviations.md"),
        "utf8"
      ).split("\n");
      expect(register).not.toContain(D19_ROW);
      const last = register.findLastIndex((l) => /^\| D\d+ \|/.test(l));
      expect(last, "the register's last row").toBeGreaterThan(0);
      register.splice(last + 1, 0, D19_ROW);
      writeFileSync(path.join(boards, "deviations.md"), register.join("\n"));
      const sections = readJson<Sections>(path.join(boards, "sections.json"));
      for (const id of D19_INTERIORS) {
        const row = sections.rows.find((r) => r.id === id);
        expect(row, id).toBeDefined();
        expect(row!.later ?? [], id).toEqual([]);
        row!.later = [structuredClone(D19_ENTRY)];
      }
      writeFileSync(
        path.join(boards, "sections.json"),
        `${JSON.stringify(sections, null, 2)}\n`
      );
      expect(
        run("git", ["diff", "--name-only"]).stdout.split("\n").filter(Boolean)
      ).toEqual(["docs/boards/deviations.md", "docs/boards/sections.json"]);
      cpSync(runtimeCache(), path.join(dir, ".cache/boards"), {
        recursive: true,
      });
      expect(
        run("cp", ["-al", path.join(ROOT, "node_modules"), "node_modules"])
          .status
      ).toBe(0);
      for (const board of RANGE_BOARDS) {
        const r = await regen(
          boards,
          { BOARDS_CACHE: path.join(dir, ".cache/boards") },
          ["--board", board],
          path.join(dir, "scripts/boards-regen.ts")
        );
        log.push(`regen ${board}: ${r.status}\n${r.stderr}`);
        expect(r.status, `${board}: ${r.stderr}`).toBe(0);
      }
      // Both checks at that tree, every interior cell, no failures.
      const port = String(3200 + Math.floor(Math.random() * 100));
      const checks = run(
        path.join(dir, "node_modules/.bin/playwright"),
        [
          "test",
          "e2e/real-plates.spec.ts",
          "e2e/fidelity.spec.ts",
          "--project=chromium",
          "--workers=1",
          "--retries=0",
          "--reporter=list",
          "--grep",
          "PRV-6 fidelity rows|built rows match the boards",
        ],
        {
          E2E_PORT: port,
          FIDELITY_ONLY: JSON.stringify({ rows: D19_INTERIORS }),
        }
      );
      expect(checks.stdout, checks.stderr).toMatch(/\b2 passed\b/);
      expect(checks.status, checks.stdout).toBe(0);
    } finally {
      await test.info().attach("scratch-merge.log", {
        body: log.join("\n"),
        contentType: "text/plain",
      });
      rmSync(dir, { recursive: true, force: true });
    }
    expect(watched()).toEqual(was);
  });

  test("PRV-36 changes only scoped paths", () => {
    chromiumOnly();
    const range = prRange();
    test.skip(!onPrv36(range), PRV36_ONLY);
    test.setTimeout(20 * 60_000);
    const fork = forkOf(range!);
    const show = (sha: string, p: string) => git(["show", `${sha}:${p}`]);
    const files = git([
      "diff",
      "--name-only",
      "--no-renames",
      `${range!.base}...${range!.head}`,
    ])
      .split("\n")
      .filter(Boolean);
    const diff = {
      files,
      baseRegister: show(fork, "docs/boards/deviations.md"),
      headRegister: show(range!.head, "docs/boards/deviations.md"),
      baseSections: inputsAt(fork).sections,
      headSections: inputsAt(range!.head).sections,
    };
    expect(prv36ScopeProblems(diff)).toEqual([]);
    // The manifest, merged.json and the comparison as at the base.
    const object = (sha: string, p: string) =>
      git(["rev-parse", `${sha}:${p}`]).trim();
    for (const p of [
      "docs/boards/manifest.json",
      "docs/boards/merged.json",
      "scripts/boards/compare.ts",
    ])
      expect(object(range!.head, p), p).toBe(object(fork, p));
    // spec.json and ref/ change only as AC6 allows.
    expect(prv36Changes(range!).problems).toEqual([]);
    // Disallowed fixture diffs, each caught.
    const sectionsWith = (edit: (s: Sections) => void) => {
      const s = structuredClone(diff.headSections);
      edit(s);
      return s;
    };
    const row = (s: Sections, id: string) => s.rows.find((r) => r.id === id)!;
    const d15 = diff.headRegister
      .split("\n")
      .find((l) => l.startsWith("| D15 |"))!;
    const cases: [string, Partial<typeof diff>, string][] = [
      [
        "a changed D15 cell",
        {
          headRegister: diff.headRegister.replace(
            d15,
            d15.replace("| 1440, 390 |", "| 1440 |")
          ),
        },
        "deviations.md: changes beyond D19's line",
      ],
      [
        "a later entry on the Dashboards plate",
        {
          headSections: sectionsWith((s) =>
            row(s, DASHBOARDS).later!.push(structuredClone(D19_ENTRY))
          ),
        },
        "sections.json: changes beyond D19's later entries",
      ],
      [
        "a later entry on a lab interior",
        {
          headSections: sectionsWith((s) => {
            row(s, LAB_INTERIORS[0]).later = [structuredClone(D19_ENTRY)];
          }),
        },
        "sections.json: changes beyond D19's later entries",
      ],
      [
        "an edit to scripts/boards/",
        { files: [...files, "scripts/boards/plan.ts"] },
        "scripts/boards/plan.ts: outside PRV-36's scope",
      ],
      [
        "a non-range board's reference",
        {
          files: [...files, "docs/boards/ref/pages-work-desktop/x.webp"],
        },
        "docs/boards/ref/pages-work-desktop/x.webp: outside PRV-36's scope",
      ],
    ];
    for (const [name, change, want] of cases)
      expect(prv36ScopeProblems({ ...diff, ...change }), name).toContain(want);
    // The allowed fixture: the PR's own diff, and a range board's reference.
    expect(
      prv36ScopeProblems({
        ...diff,
        files: [...files, "docs/boards/ref/range-phone/x.webp"],
      })
    ).toEqual([]);
  });

  test("unsourced Christine lines leave no row", async () => {
    chromiumOnly();
    const range = prRange();
    test.skip(!onPrv28(range), PRV28_ONLY);
    test.setTimeout(120 * 60_000);
    const base = inputsAt(forkOf(range!));
    const head = inputsAt(range!.head);
    const { deviations, merged } = head.register;
    const byId = (inputs: BoardInputs, id: string) =>
      inputs.register.deviations.find((d) => d.id === id)!;
    // The rows keep their base cells; D7 and D8 now expire with PRV-6.
    for (const id of OMITTED) {
      const was = byId(base, id);
      const now = byId(head, id);
      expect(now, id).toEqual({
        ...was,
        expires: id === "D7" || id === "D8" ? "PRV-6" : was.expires,
      });
      expect([now.property, now.built], id).toEqual(["copy", ""]);
      // Each section the row names leaves the row's text out as a whole.
      for (const section of now.section) {
        const row = head.sections.rows.find((r) => r.id === section)!;
        expect(row.omit, `${id} ${section}`).toContainEqual({
          text: now.board,
        });
      }
    }
    // No other row is applied that way: every omit entry is one of these.
    const listed = head.sections.rows.flatMap((r) =>
      (r.omit ?? []).map((o) => `${r.id} ${o.text}`)
    );
    const want = OMITTED.flatMap((id) => {
      const d = byId(head, id);
      return d.section.map((s) => `${s} ${d.board}`);
    });
    expect(listed.sort()).toEqual(want.sort());

    interface Case {
      board: string;
      bt: BoardTheme;
      where: { state: string; width: Width; theme: Theme };
      plan: PlannedCapture;
      targets: { row: Row; text: string }[];
    }
    const targetsOf = (
      inputs: BoardInputs,
      bt: BoardTheme,
      where: { state: string; width: string; theme: string }
    ) => {
      const active = activeDeviations(
        inputs.register.deviations,
        inputs.register.merged
      );
      return omittedFor(active, bt.rows, where).map((h) => ({
        row: bt.rows.find((r) => r.board === h.selector)!,
        text: h.text!,
      }));
    };
    const parse = (label: string) => ({
      state: label.replace(/-rm$/, ""),
      rm: label.endsWith("-rm"),
    });
    // sections.json is the base's but for what PRV-28 adds (the omit lists,
    // the dark opener's and range's load motion, D15's entry), so no state,
    // width or source a case below rests on has been taken away.
    expect(
      withoutPrv28(head.sections),
      "sections.json against the base"
    ).toEqual(base.sections);
    // Every drawn combination the rows list at the base, read from the base
    // sections and references: each capture the base draws the section in
    // exists at the head, draws it, and has no element, key or text of the
    // line; for a Christine line, the plate is shorter than at the base.
    const cases = new Map<string, Case>();
    let seen = 0;
    for (const id of OMITTED) {
      const d = byId(base, id);
      for (const section of d.section) {
        const was = base.sections.rows.find((r) => r.id === section);
        expect(was, `${id} ${section} at the base`).toBeDefined();
        for (const width of d.width as Width[]) {
          const src = was!.sources[width];
          if (!src) continue;
          for (const theme of d.theme as Theme[]) {
            const board = src[theme].board;
            const baseBt = boardThemes(base.sections, board, width).find(
              (b) => b.theme === theme
            )!;
            const bt = boardThemes(head.sections, board, width).find(
              (b) => b.theme === theme
            )!;
            expect(bt, `${id} ${board} ${theme} at the head`).toBeDefined();
            const headPlans = plannedCaptures(head.sections, bt, head.register);
            for (const label of d.state) {
              const { state, rm } = parse(label);
              if (!rowStates(base.sections, was!, width).includes(state))
                continue;
              const where = { state: label, width, theme };
              const basePlans = plannedCaptures(
                base.sections,
                baseBt,
                base.register
              ).filter((p) => p.state === state && p.rm === rm);
              const plans = headPlans.filter(
                (p) => p.state === state && p.rm === rm
              );
              let drawn = 0;
              for (const bp of basePlans) {
                const before =
                  base.spec.boards[board].captures[bp.key]?.rows[section];
                if (!before) continue;
                drawn++;
                const at = `${id} ${board} ${bp.key} ${section}`;
                const plan = plans.find(
                  (p) => keyWithout(p.key, "D15") === bp.key
                );
                expect(plan, `${at} planned at the head`).toBeDefined();
                const ref =
                  head.spec.boards[board].captures[plan!.key]?.rows[section];
                expect(ref, `${at} drawn at the head`).toBeTruthy();
                expect(
                  targetsOf(head, bt, where).map(
                    (t) => `${t.row.id} ${t.text}`
                  ),
                  at
                ).toContain(`${section} ${d.board}`);
                expect(ref!.copy, at).not.toContain(d.board);
                expect(
                  ref!.keys.map((k) => k.label),
                  at
                ).not.toContain(d.board.slice(0, 40));
                if (d.board.startsWith("Checked by Christine.")) {
                  expect(before.copy, at).toContain(d.board);
                  expect(
                    before.box[3] - ref!.box[3],
                    at
                  ).toBeGreaterThanOrEqual(20);
                }
              }
              expect(
                drawn,
                `${id} ${board} ${label} ${section}`
              ).toBeGreaterThan(0);
              seen++;
              // The capture the check reads, or the full board where that
              // one hides the row.
              const pending = laterFor(
                activeDeviations(deviations, merged),
                merged,
                bt.rows,
                where
              );
              const read = `${theme}/${stateName(state, { rm, pending })}`;
              const full = `${theme}/${stateName(state, { rm })}`;
              const key = head.spec.boards[board].captures[read].rows[section]
                ? read
                : full;
              const plan = plans.find((p) => p.key === key)!;
              const ck = `${board} ${key}`;
              const targets = targetsOf(head, bt, where).filter(
                (t) => head.spec.boards[board].captures[key].rows[t.row.id]
              );
              cases.set(ck, { board, bt, where, plan, targets });
            }
          }
        }
      }
    }
    expect(seen).toBeGreaterThan(0);

    // With the pinned runtime: a fixture plate without the line (its board
    // source without it) matches the reference within tolerance; a fixture
    // that renders it fails. Fixtures render with every other hide the
    // capture makes. Then with PRV-6 merged, for D7 and D8: the reference
    // regen renders draws the line, the fixture with the line matches and
    // the one without it fails.
    const runtime = pinnedRuntime();
    if (!runtime) {
      test
        .info()
        .annotations.push({ type: "partial", description: NO_RUNTIME });
      return;
    }
    const texts = OMITTED.map((id) => byId(head, id).board);
    const fixtures = new Map<string, string>();
    const fixture = (board: string, keep: string[]) => {
      const k = `${board} ${keep.join("|")}`;
      if (!fixtures.has(k))
        fixtures.set(
          k,
          boardsWith(
            board,
            withoutTexts(
              readFileSync(path.join(BOARDS, board), "utf8"),
              texts.filter((t) => !keep.includes(t)),
              board
            )
          )
        );
      return fixtures.get(k)!;
    };
    const browser = await chromium.launch({ args: RASTER_ARGS });
    const none = async () => null;
    const render = async (
      dir: string,
      inputs: BoardInputs,
      c: Pick<Case, "board" | "bt">,
      plan: PlannedCapture,
      hide: Hide[]
    ) =>
      (
        await renderPlan(
          browser,
          dir,
          inputs,
          runtime,
          c.board,
          c.bt,
          plan,
          hide,
          none
        )
      ).capture;
    const site = (h: Hide[]) => h.filter((x) => x.mode !== "omit");
    try {
      const active = activeDeviations(deviations, merged);
      for (const [ck, c] of cases) {
        const cap = head.spec.boards[c.board].captures[c.plan.key];
        const clean = await render(
          fixture(c.board, []),
          head,
          c,
          c.plan,
          site(c.plan.hide)
        );
        for (const t of c.targets) {
          const at = `${ck} ${t.row.id}`;
          const ref = applyToReference(
            cap.rows[t.row.id]!,
            t.row.id,
            c.where,
            active
          );
          const fx = clean.rows[t.row.id] ?? null;
          expect(
            compareRow(t.row.id, c.where, ref, fx).map(describeFailure),
            `${at} without`
          ).toEqual([]);
          expect(Math.abs(ref.box[3] - fx!.box[3]), at).toBeLessThanOrEqual(
            TOLERANCE.sectionHeight
          );
          for (const [i, k] of ref.keys.entries())
            expect(keyDrift(k, fx!.keys[i]), `${at} ${k.key}`).toEqual([]);
        }
        for (const text of new Set(c.targets.map((t) => t.text))) {
          const shown = await render(
            fixture(c.board, [text]),
            head,
            c,
            c.plan,
            site(c.plan.hide)
          );
          for (const t of c.targets.filter((x) => x.text === text)) {
            const ref = applyToReference(
              cap.rows[t.row.id]!,
              t.row.id,
              c.where,
              active
            );
            expect(
              compareRow(t.row.id, c.where, ref, shown.rows[t.row.id] ?? null)
                .length,
              `${ck} ${t.row.id} with ${JSON.stringify(text)}`
            ).toBeGreaterThan(0);
          }
        }
      }
      // PRV-6 sources the Finance and Testing lines.
      const after: BoardInputs = {
        ...head,
        register: { deviations, merged: [...merged, "PRV-6"] },
      };
      const activeAfter = activeDeviations(deviations, after.register.merged);
      let sourced = 0;
      for (const id of ["D7", "D8"]) {
        const d = byId(head, id);
        expect(d.expires).toBe("PRV-6");
        const row = head.sections.rows.find((r) => r.id === d.section[0])!;
        for (const width of d.width as Width[])
          for (const theme of d.theme as Theme[]) {
            const board = row.sources[width]![theme].board;
            const bt = boardThemes(head.sections, board, width).find(
              (b) => b.theme === theme
            )!;
            for (const label of d.state) {
              const { state, rm } = parse(label);
              const where = { state: label, width, theme };
              const pending = laterFor(
                activeAfter,
                after.register.merged,
                bt.rows,
                where
              );
              const key = `${theme}/${stateName(state, { rm, pending })}`;
              const plan = plannedCaptures(
                head.sections,
                bt,
                after.register
              ).find((p) => p.key === key)!;
              const at = `${id} ${board} ${key} PRV-6 merged`;
              expect(plan, at).toBeDefined();
              expect(
                plan.hide.filter((h) => h.mode === "omit").map((h) => h.text),
                at
              ).not.toContain(d.board);
              const c = { board, bt };
              const made = await render(BOARDS, after, c, plan, plan.hide);
              const ref = applyToReference(
                made.rows[row.id]!,
                row.id,
                where,
                activeAfter
              );
              expect(ref.copy, at).toContain(d.board);
              const withLine = await render(
                fixture(board, [d.board]),
                after,
                c,
                plan,
                site(plan.hide)
              );
              const without = await render(
                fixture(board, []),
                after,
                c,
                plan,
                site(plan.hide)
              );
              expect(
                compareRow(
                  row.id,
                  where,
                  ref,
                  withLine.rows[row.id] ?? null
                ).map(describeFailure),
                `${at} with the line`
              ).toEqual([]);
              expect(
                compareRow(row.id, where, ref, without.rows[row.id] ?? null)
                  .length,
                `${at} without the line`
              ).toBeGreaterThan(0);
              sourced++;
            }
          }
      }
      expect(sourced).toBe(2 * 2 * 2 * 4);
    } finally {
      await browser.close();
      for (const dir of fixtures.values())
        rmSync(dir, { recursive: true, force: true });
    }
  });

  test("PRV-28 cases hold through the site check", async ({ browser }) => {
    chromiumOnly();
    test.skip(!onPrv28(prRange()), PRV28_ONLY);
    test.setTimeout(60 * 60_000);
    // One case per outcome through checkSite, the site-mode path: a board
    // variant served as a site page, its row's site selector the board's,
    // the check picking the reference. For D15's expiry, a copy of the
    // boards with PRV-8 added to merged.json is regenerated and read.
    const runtime = pinnedRuntime();
    if (!runtime) {
      test
        .info()
        .annotations.push({ type: "partial", description: NO_RUNTIME });
      return;
    }
    const head = inputsAt(null);
    const texts = OMITTED.map(
      (id) => head.register.deviations.find((d) => d.id === id)!.board
    );
    const source = (board: string) =>
      readFileSync(path.join(BOARDS, board), "utf8");
    const run = async (
      dir: string,
      board: string,
      html: string,
      row: string,
      width: Width,
      theme: Theme
    ) => {
      const site = await boardSite(html, runtime);
      try {
        return await checkSite({
          dir,
          baseURL: site.url,
          browser,
          only: {
            rows: [row],
            states: ["default"],
            widths: [width],
            themes: [theme],
            rm: false,
          },
          boards: { sections: servedSections(head.sections, row) },
        });
      } finally {
        await site.close();
      }
    };
    const summary = (r: { failures: Failure[] }) =>
      r.failures.map(describeFailure);
    // The credit's links counted as controls, or missing as controls: the
    // plate's control keys differ (keys are numbered, so by position).
    const controlsDiffer = (r: { failures: Failure[] }) =>
      r.failures.some(
        (f) => f.section === DASHBOARDS && /^key control:/.test(f.property)
      );

    // AC1: the dark opener plays the light board's load motion.
    const dark = source(RANGE_DARK);
    const still = "const seen = !!st.seen || true;";
    const playing = dark.replace(still, "const seen = !!st.seen || false;");
    expect(playing).not.toBe(dark);
    const plays = await run(
      BOARDS,
      RANGE_DARK,
      playing,
      "home/opener",
      "1440",
      "dark"
    );
    expect(plays.checked).toEqual(["home/opener default 1440 dark"]);
    expect(summary(plays), "dark opener that plays").toEqual([]);
    const skips = await run(
      BOARDS,
      RANGE_DARK,
      dark,
      "home/opener",
      "1440",
      "dark"
    );
    const notRun = skips.failures.filter((f) => f.actual === "does not run");
    expect(notRun.length, summary(skips).join("\n")).toBeGreaterThan(0);
    expect(
      notRun.map((f) => f.property.split(" ").pop()).sort(),
      "dark opener held still"
    ).toEqual(expect.arrayContaining(["fade-in", "rise"]));

    // AC2: the Dashboards credit as plain text before PRV-8, linked after.
    const light = source(RANGE_LIGHT);
    const linked =
      /Built by <a href="#seth">Seth<\/a> · Tested by <a href="#christine">Christine<\/a>/g;
    const bare = withoutTexts(light, texts, RANGE_LIGHT);
    const plain = bare.replace(linked, CREDIT);
    expect(plain).not.toBe(bare);
    const plainBefore = await run(
      BOARDS,
      RANGE_LIGHT,
      plain,
      DASHBOARDS,
      "1440",
      "light"
    );
    expect(plainBefore.checked).toEqual([`${DASHBOARDS} default 1440 light`]);
    expect(summary(plainBefore), "plain credit before PRV-8").toEqual([]);
    const linkedBefore = await run(
      BOARDS,
      RANGE_LIGHT,
      bare,
      DASHBOARDS,
      "1440",
      "light"
    );
    expect(
      controlsDiffer(linkedBefore),
      `linked credit before PRV-8:\n${summary(linkedBefore).join("\n")}`
    ).toBe(true);
    const after = tmp("fidelity-prv8-");
    try {
      cpSync(BOARDS, after, { recursive: true });
      const merged = readJson<string[]>(path.join(after, "merged.json"));
      writeFileSync(
        path.join(after, "merged.json"),
        `${JSON.stringify([...merged, "PRV-8"])}\n`
      );
      const made = await regen(after, { BOARDS_CACHE: runtimeCache() }, [
        "--board",
        RANGE_LIGHT,
      ]);
      expect(made.status, made.stderr).toBe(0);
      const linkedAfter = await run(
        after,
        RANGE_LIGHT,
        bare,
        DASHBOARDS,
        "1440",
        "light"
      );
      expect(summary(linkedAfter), "linked credit after PRV-8").toEqual([]);
      const plainAfter = await run(
        after,
        RANGE_LIGHT,
        plain,
        DASHBOARDS,
        "1440",
        "light"
      );
      expect(
        controlsDiffer(plainAfter),
        `plain credit after PRV-8:\n${summary(plainAfter).join("\n")}`
      ).toBe(true);
    } finally {
      rmSync(after, { recursive: true, force: true });
    }

    // AC3: the work list without the "Sample" badge, and with it.
    const work = "pages-work-desktop.dc.html";
    const list = source(work);
    const clean = withoutTexts(list, ["Sample"], work);
    expect(clean).not.toBe(list);
    const without = await run(
      BOARDS,
      work,
      clean,
      "work/list",
      "1440",
      "light"
    );
    expect(without.checked).toEqual(["work/list default 1440 light"]);
    expect(summary(without), "work list without the badge").toEqual([]);
    const shown = await run(BOARDS, work, list, "work/list", "1440", "light");
    expect(summary(shown).length, "work list with the badge").toBeGreaterThan(
      0
    );
  });

  test("PRV-28 changes only scoped paths", () => {
    chromiumOnly();
    const range = prRange();
    test.skip(!onPrv28(range), PRV28_ONLY);
    const fork = forkOf(range!);
    const base = inputsAt(fork);
    const head = inputsAt(range!.head);
    const affected = affectedBoards(base, head);
    expect(affected).toEqual([...PRV28_BOARDS].sort());
    const refDir = (board: string) =>
      `docs/boards/ref/${board.replace(/\.dc\.html$/, "")}/`;
    const changed = git([
      "diff",
      "--name-only",
      "--no-renames",
      `${range!.base}...${range!.head}`,
    ])
      .split("\n")
      .filter(Boolean);
    const inScope = (f: string) =>
      f.startsWith("scripts/boards/") ||
      PRV28_SCOPE.includes(f) ||
      affected.some((b) => f.startsWith(refDir(b)));
    expect(changed).toContain(PRV28_TICKET);
    expect(changed.filter((f) => !inScope(f))).toEqual([]);
    // The manifest, merged.json and every tolerance as at the base.
    const object = (sha: string, p: string) =>
      git(["rev-parse", `${sha}:${p}`]).trim();
    for (const p of ["docs/boards/manifest.json", "docs/boards/merged.json"])
      expect(object(range!.head, p), p).toBe(object(fork, p));
    const tolerances = (text: string) =>
      /export const TOLERANCE = \{[^}]*\} as const;/.exec(text)?.[0];
    const before = tolerances(
      git(["show", `${fork}:scripts/boards/compare.ts`])
    );
    expect(before, "TOLERANCE at the base").toBeDefined();
    expect(
      tolerances(git(["show", `${range!.head}:scripts/boards/compare.ts`]))
    ).toBe(before);
    // Every pre-existing row but D6–D8 as at the base, D15 the one row
    // added; D7 and D8 change only their expiry (D6 none).
    const was = base.register.deviations;
    const now = head.register.deviations;
    expect(now.map((d) => d.id).sort()).toEqual(
      [...was.map((d) => d.id), "D15"].sort()
    );
    for (const d of was) {
      const n = now.find((x) => x.id === d.id)!;
      const expiry = d.id === "D7" || d.id === "D8" ? "PRV-6" : d.expires;
      expect(n, d.id).toEqual({ ...d, expires: expiry });
    }
    // Every unaffected board: its spec.json entry and its reference files'
    // paths and bytes as at the base.
    const files = (sha: string, board: string) =>
      git(["ls-tree", "-r", sha, "--", refDir(board)]);
    const boards = Object.keys(head.manifest.boards).sort();
    expect(boards).toEqual(Object.keys(base.manifest.boards).sort());
    for (const board of boards.filter((b) => !affected.includes(b))) {
      const entry = JSON.stringify(head.spec.boards[board]);
      expect(entry, board).toBe(JSON.stringify(base.spec.boards[board]));
      expect(files(range!.head, board), board).toBe(files(fork, board));
    }
  });

  test("every expiry stage resolves its reference", () => {
    chromiumOnly();
    // Every set of merged expiring tickets (read from the register's later
    // rows), every row, width, theme and state the check compares: the key
    // the check's own lookup asks for is committed, with its shots.
    const boards = loadBoards(BOARDS);
    const tickets = laterTickets(boards.deviations, boards.merged);
    const stages = mergeStages(boards.deviations, boards.merged);
    expect(stages.length).toBe(2 ** tickets.length);
    const requests = stageRequests(boards);
    for (const s of stages)
      expect(
        requests.filter((r) => r.stage.join("+") === s.tickets.join("+"))
          .length,
        `[${s.tickets.join(", ")}]`
      ).toBeGreaterThan(0);
    test.info().annotations.push({
      type: "expiry stages",
      description: `${tickets.join(", ")}: ${stages.length} stages, ${new Set(requests.map((r) => `${r.board} ${r.key}`)).size} references`,
    });
    expect(unresolved(boards.spec, requests, BOARDS)).toEqual([]);
    // The scenario sees a gap: a variant only a later stage reads, taken
    // out of a copy of the spec, is reported missing, and a shot whose
    // recorded digest is off is reported.
    const today = new Set(
      requests.filter((r) => !r.stage.length).map((r) => `${r.board} ${r.key}`)
    );
    const later = requests.find(
      (r) => r.stage.length && !today.has(`${r.board} ${r.key}`)
    );
    if (later) {
      const gap = structuredClone(boards.spec);
      delete gap.boards[later.board].captures[later.key];
      expect(unresolved(gap, requests, BOARDS)).toContainEqual(
        expect.stringContaining(`${later.board} ${later.key}: missing`)
      );
      const off = structuredClone(boards.spec);
      const row = Object.values(
        off.boards[later.board].captures[later.key].rows
      ).find((r) => r?.shot)!;
      row.shotSha = "0".repeat(64);
      expect(unresolved(off, requests, BOARDS)).toContainEqual(
        expect.stringContaining("holds other bytes")
      );
      // A drawn row whose shot path and digest are gone is reported too.
      const bare = structuredClone(boards.spec);
      const [id, drawnRow] = Object.entries(
        bare.boards[later.board].captures[later.key].rows
      ).find(([, r]) => r?.shot)!;
      delete drawnRow!.shot;
      delete drawnRow!.shotSha;
      expect(unresolved(bare, requests, BOARDS)).toContainEqual(
        `[${later.stage.join(", ")}] ${later.board} ${later.key}: ${id} has no shot`
      );
    }
  });

  test("expiry-stage variants hide only pending rows", () => {
    chromiumOnly();
    const live = loadBoards(BOARDS);
    // Today's merged list holds every checked variant to the rules. Once the
    // last expiring ticket has merged it has no pending rows left to read, so
    // the scenario below is built on the pre-expiry list, whatever merges.
    expect(expiryVariantChecks(live).problems).toEqual([]);
    // The references for that list were dropped when the boards were redrawn
    // (STU-539), so they are read from the last commit that holds them.
    const boards = {
      ...live,
      merged: PRV30_PRE_EXPIRY_MERGED,
      spec: unpackSpec(git(["show", PRE_EXPIRY_SPEC])),
    };
    const { sections, spec, deviations } = boards;
    const tickets = laterTickets(deviations, boards.merged);
    const byId = (id: string) => deviations.find((d) => d.id === id)!;
    const { problems, reveals, pairs } = expiryVariantChecks(boards);
    expect(problems).toEqual([]);
    expect(pairs).toBeGreaterThan(0);
    // The same references once any one expiring ticket merges, before they
    // are regenerated: fewer stages, so a merge may be read at one stage
    // only, and every check still holds.
    for (const t of tickets)
      expect(
        expiryVariantChecks({ ...boards, merged: [...boards.merged, t] })
          .problems,
        `with ${t} merged`
      ).toEqual([]);
    // A planted wrong-stage shot (Sol's case): light/tab-finance+pre-D14
    // given the home/range shot of light/tab-finance+pre-D11+D13+D14, read
    // before any expiring ticket merges.
    const preExpiry = boards;
    expect(laterTickets(deviations, preExpiry.merged)).toEqual([
      "PRV-10",
      "PRV-19",
      "PRV-6",
      "PRV-7",
      "PRV-8",
    ]);
    const wrong = structuredClone(preExpiry);
    const caps = wrong.spec.boards[RANGE_LIGHT].captures;
    const early = caps["light/tab-finance+pre-D11+D13+D14"].rows["home/range"]!;
    Object.assign(caps["light/tab-finance+pre-D14"].rows["home/range"]!, {
      shot: early.shot,
      shotSha: early.shotSha,
    });
    expect(expiryVariantChecks(wrong).problems).toContainEqual(
      expect.stringContaining(
        `${RANGE_DARK} + ${RANGE_LIGHT} tab-finance +PRV-6 [D11+D13+D7] home/range: its controls disagree`
      )
    );
    // And on the dark board, where every merge still changes the shot:
    // dark/tab-finance+pre-D14 given the home/range shot of
    // dark/tab-finance+pre-D11+D13, a variant with other deviations naming
    // home/range in force.
    const wrongDark = structuredClone(preExpiry);
    const dark = wrongDark.spec.boards[RANGE_DARK].captures;
    const earlyDark = dark["dark/tab-finance+pre-D11+D13"].rows["home/range"]!;
    Object.assign(dark["dark/tab-finance+pre-D14"].rows["home/range"]!, {
      shot: earlyDark.shot,
      shotSha: earlyDark.shotSha,
    });
    expect(expiryVariantChecks(wrongDark).problems).toContainEqual(
      `${RANGE_DARK} dark tab-finance home/range: one shot for [D13] (dark/tab-finance+pre-D11+D13) and [D14] (dark/tab-finance+pre-D14)`
    );
    // PRV-36 (sol#1): a row the boards draw, removed from both sides of
    // its merges (Dashboards at light desktop default, motion on), is
    // still a control that disagrees; only D19's interiors under D11 are
    // skipped.
    const gone = structuredClone(preExpiry);
    let removed = 0;
    for (const [k, c] of Object.entries(gone.spec.boards[RANGE_LIGHT].captures))
      if (
        keyParts(k).state === "default" &&
        !keyParts(k).rm &&
        c.rows[DASHBOARDS]
      ) {
        delete c.rows[DASHBOARDS];
        removed++;
      }
    expect(removed, "Dashboards captures removed").toBeGreaterThan(1);
    expect(expiryVariantChecks(gone).problems).toContainEqual(
      expect.stringMatching(
        new RegExp(
          `^${escapeRe(`${RANGE_DARK} + ${RANGE_LIGHT} default +PRV-8 [D15] ${DASHBOARDS}: its controls disagree`)}`
        )
      )
    );
    // Every expiring deviation, lifted, draws more somewhere.
    const expiring = deviations
      .filter(
        (d) =>
          isAccepted(d) &&
          d.expires &&
          tickets.includes(d.expires) &&
          (d.property === "later" || (d.property === "copy" && d.built === ""))
      )
      .map((d) => d.id);
    expect(expiring.filter((id) => !reveals.get(id))).toEqual([]);

    // The ticket's case: with D9 expired and D5 pending, chrome/header
    // shows the Seth and Christine list items (as the board draws them with
    // nothing pending) and home/people omits the CV links (as today); with
    // D5 expired as well, both are drawn.
    const d9 = byId("D9");
    const d5 = byId("D5");
    const header = sections.rows.find((r) => r.id === "chrome/header")!;
    const exact = (row: RowMeasure | null | undefined) =>
      row ? JSON.stringify({ copy: row.copy, keys: row.keys }) : "absent";
    let named = 0;
    /** The phone's D9-and-D5-expired variants planted missing. */
    const dropped: string[] = [];
    for (const width of d9.width as Width[])
      for (const theme of d9.theme as Theme[]) {
        if (boards.merged.includes(d9.expires!)) break;
        if (boards.merged.includes(d5.expires!)) break;
        const board = header.sources[width]![theme].board;
        const bt = boardThemes(sections, board, width).find(
          (b) => b.theme === theme
        )!;
        expect(
          bt.rows.some((r) => r.id === "home/people"),
          `${board} ${theme}`
        ).toBe(true);
        const plans = new Map(
          plannedCaptures(sections, bt, boards).map((p) => [p.key, p])
        );
        for (const rm of [false, true]) {
          const where = { state: stateName("default", { rm }), width, theme };
          const key = (merged: string[]) =>
            `${theme}/${stateName("default", {
              rm,
              pending: pendingFor({ ...boards, merged }, bt.rows, where),
            })}`;
          const now = boards.merged;
          const k9 = key([...now, d9.expires!]);
          const k95 = key([...now, d9.expires!, d5.expires!]);
          const kNow = key(now);
          const kAll = key([...now, ...tickets]);
          const at = `${board} ${k9}`;
          expect(k9, at).toMatch(/\+pre-.*D5/);
          expect(k9, at).not.toMatch(/D9/);
          expect(k95, at).not.toMatch(/D5|D9/);
          const caps = spec.boards[board].captures;
          const row = (k: string, id: string) => caps[k]?.rows[id];
          // The header as the board draws it with D9 expired.
          expect(exact(row(k9, header.id)), at).toBe(
            exact(row(kAll, header.id))
          );
          expect(exact(row(k95, header.id)), at).toBe(
            exact(row(kAll, header.id))
          );
          if (width === "1440") {
            const labels = row(k9, header.id)!.keys.map((k) => k.label);
            expect(labels, at).toEqual(
              expect.arrayContaining(["Seth", "Christine"])
            );
            expect(
              row(kNow, header.id)!.keys.map((k) => k.label),
              at
            ).not.toContain("Seth");
          } else {
            // The phone header draws no Seth or Christine list item
            // (amendment 2026-12-01): D9's expiry removes its hide
            // directives and keeps the board's default header.
            const d9Hides = hiddenFor(deviations, now, bt.rows, where, [d9.id]);
            const keys = { now: kNow, d9: k9, d95: k95, all: kAll };
            expect(d9HeaderKept(plans, caps, d9Hides, keys, header.id)).toEqual(
              []
            );
            // Planted: the D9-expired plan still hiding D9's items, and its
            // header drawn from another shot.
            const stillHides = new Map(plans);
            stillHides.set(k9, {
              ...plans.get(k9)!,
              hide: [...plans.get(k9)!.hide, ...d9Hides],
            });
            expect(
              d9HeaderKept(stillHides, caps, d9Hides, keys, header.id)
            ).toContainEqual(expect.stringContaining(`${k9}: still hides`));
            const otherShot = structuredClone(caps);
            otherShot[k9].rows[header.id]!.shotSha = "0".repeat(64);
            expect(
              d9HeaderKept(plans, otherShot, d9Hides, keys, header.id)
            ).toContainEqual(`${k9}: ${header.id} differs from ${kAll}`);
            // Planted: the plan with D9 and D5 expired missing (Sol's case
            // is light/default+pre-D15).
            const unplanned = new Map(plans);
            unplanned.delete(k95);
            expect(
              d9HeaderKept(unplanned, caps, d9Hides, keys, header.id)
            ).toContainEqual(`${k95}: not planned`);
            dropped.push(k95);
          }
          // The CV links: omitted while D5 is pending, drawn once it expires.
          const cv = (k: string) => row(k, "home/people")!.copy.includes("CV");
          expect(cv(kAll), `${board} ${kAll}`).toBe(true);
          expect(cv(kNow), `${board} ${kNow}`).toBe(false);
          expect(cv(k9), at).toBe(false);
          expect(cv(k95), `${board} ${k95}`).toBe(true);
          expect(drawn(row(k9, "home/people")), at).toBe(
            drawn(row(kNow, "home/people"))
          );
          expect(drawn(row(k95, "home/people")), `${board} ${k95}`).toBe(
            drawn(row(kAll, "home/people"))
          );
          named++;
        }
      }
    if (
      !boards.merged.includes(d9.expires!) &&
      !boards.merged.includes(d5.expires!)
    ) {
      expect(named).toBe(d9.width.length * d9.theme.length * 2);
      // Sol's case, keyed from the register: light/default+pre-D15 while D15
      // is pending, light/default once its ticket (PRV-8) has merged.
      const d15 = byId("D15");
      expect(dropped).toContain(
        `light/${stateName("default", {
          pending: boards.merged.includes(d15.expires!) ? [] : [d15.id],
        })}`
      );
    }
  });

  test("a frame keeps the gap lines to its neighbours", () => {
    chromiumOnly();
    // PRV-34 fix #2: the key before the frame moves up 2px and the frame
    // down 2px, each within a key's tolerance; the gap between them grows
    // by 4px and is reported. The frame is 40px taller on the site.
    const board = synthRow(
      [0, 0, 100, 400],
      [
        synthKey("text:0", [0, 100, 100, 20]),
        synthKey("frame:0", [0, 122, 100, 200], true),
        synthKey("text:1", [0, 330, 100, 20]),
      ]
    );
    const still = synthStill(board, { F1: ["frame:0", [0, 122, 100, 200]] });
    const site = (before: number, frame: number) =>
      synthStill(
        synthRow(
          [0, 0, 100, 440],
          [
            synthKey("text:0", [0, before, 100, 20]),
            synthKey("frame:0", [0, frame, 100, 240], true),
            synthKey("text:1", [0, 370, 100, 20]),
          ]
        ),
        { F1: ["frame:0", [0, frame, 100, 240]] }
      );
    const row = { ...FRAME_ROW, section: ["s"] };
    expect(framedLines(row, board, still, site(100, 122))).toEqual([]);
    expect(framedLines(row, board, still, site(98, 124))).toEqual([
      "s [default, 1440, light] gap text:0 to frame F1: expected 2, got 6",
    ]);
  });

  test("a frame row is refused beside a key across its height", () => {
    chromiumOnly();
    // PRV-34 final round, rule 2: only the frame's ancestors may span its
    // height. A key beside it, or around it without holding it, refuses the
    // frame row on the side it is on, grown or not.
    const row = { ...FRAME_ROW, section: ["s"] };
    const beside = synthRow(
      [0, 0, 300, 400],
      [
        synthKey("frame:0", [0, 100, 150, 200], true),
        synthKey("text:0", [160, 150, 140, 200]),
        synthKey("text:1", [0, 320, 100, 20]),
      ]
    );
    const besideSite = (grow: number) =>
      synthStill(
        synthRow(
          [0, 0, 300, 440],
          [
            synthKey("frame:0", [0, 100, 150, 240], true),
            synthKey("text:0", [160, 150, 140, 200 + grow]),
            synthKey("text:1", [0, 360, 100, 20]),
          ]
        ),
        { F1: ["frame:0", [0, 100, 150, 240]] }
      );
    const besideStill = synthStill(beside, {
      F1: ["frame:0", [0, 100, 150, 200]],
    });
    expect(framedLines(row, beside, besideStill, besideSite(40))).toEqual([
      "s [default, 1440, light] frame F1 board: expected no key across the frame's height but its ancestors, got text:0 spans 150 to 350, the frame 100 to 300",
      "s [default, 1440, light] frame F1 built: expected no key across the frame's height but its ancestors, got text:0 spans 150 to 390, the frame 100 to 340",
    ]);
    // Sol's probe: a backdrop key around the figure that does not hold it,
    // grown 40px with it. Before, the fold took the 40px out of it.
    const around = synthRow(
      [0, 0, 100, 400],
      [
        synthKey("frame:0", [0, 100, 100, 200], true),
        synthKey("text:0", [0, 90, 100, 220]),
        synthKey("text:1", [0, 330, 100, 20]),
      ]
    );
    const aroundSite = synthStill(
      synthRow(
        [0, 0, 100, 440],
        [
          synthKey("frame:0", [0, 100, 100, 240], true),
          synthKey("text:0", [0, 90, 100, 300]),
          synthKey("text:1", [0, 370, 100, 20]),
        ]
      ),
      { F1: ["frame:0", [0, 100, 100, 240]] }
    );
    expect(
      framedLines(
        row,
        around,
        synthStill(around, { F1: ["frame:0", [0, 100, 100, 200]] }),
        aroundSite
      )
    ).toEqual([
      "s [default, 1440, light] frame F1 board: expected no key across the frame's height but its ancestors, got text:0 spans 90 to 310, the frame 100 to 300",
      "s [default, 1440, light] frame F1 built: expected no key across the frame's height but its ancestors, got text:0 spans 90 to 390, the frame 100 to 340",
    ]);
    // The same backdrop as the frame's ancestor is shortened by the frame's
    // 40px only, so its own 40px is still reported.
    const outer = (m: RowMeasure): RowMeasure => ({
      ...m,
      frames: { F1: { ...m.frames!.F1, outer: ["text:0"] } },
    });
    expect(
      framedLines(
        row,
        around,
        outer(synthStill(around, { F1: ["frame:0", [0, 100, 100, 200]] })),
        outer(aroundSite)
      )
    ).toEqual([
      "s [default, 1440, light] key text:0 height: expected 220, got 260",
      "s [default, 1440, light] gap text:0 to frame F1: expected -210, got -250",
    ]);
    // Between sections only the frame's section and the rows holding it are
    // shorter: a row around the frame that does not hold it keeps its 40px.
    const where = { state: "default", width: "1440", theme: "light" };
    const page = (grow: number, holders?: string[]) => {
      const ref: Capture = {
        tokens: {},
        motion: [],
        rows: {
          a: synthRow([0, 0, 100, 400], []),
          b: { ...synthRow([200, 50, 100, 300], []), order: 1 },
          w: { ...synthRow([300, 50, 100, 380], []), order: 2 },
          c: { ...synthRow([0, 440, 100, 50], []), order: 3 },
        },
      };
      const cap: Capture = {
        tokens: {},
        motion: [],
        rows: {
          a: synthRow([0, 0, 100, 440], []),
          b: { ...synthRow([200, 50, 100, 300 + grow], []), order: 1 },
          w: { ...synthRow([300, 50, 100, 420], []), order: 2 },
          c: { ...synthRow([0, 480, 100, 50], []), order: 3 },
        },
      };
      const frames = [
        {
          id: "F1",
          boardKey: "frame:0",
          board: [0, 100, 100, 200] as Box4,
          boardInner: [],
          siteKey: "frame:0",
          site: [0, 100, 100, 240] as Box4,
          siteInner: [],
        },
      ];
      return compareLayout(
        where,
        ["a", "b", "w", "c"],
        new Set(["a", "b", "w", "c"]),
        ref,
        foldCapture(cap, [{ row: "a", frames, holders }])
      ).map(describeFailure);
    };
    expect(page(0, ["a", "w"])).toEqual([]);
    expect(page(40, ["a", "w"])).toEqual([
      "w [default, 1440, light] gap after b: expected -300, got -340",
    ]);
    expect(page(0)).toEqual([
      "c [default, 1440, light] gap after w: expected 10, got -30",
    ]);
  });

  test("a frame's height difference is taken out once", () => {
    chromiumOnly();
    // PRV-34 fix #4, Sol's probe: two rows match one figure that is 40px
    // taller, and the key after it drifts 40px more; taking the difference
    // out twice would hide the drift. Both rows are named and the section
    // is compared without them.
    const board = synthRow(
      [0, 0, 100, 400],
      [
        synthKey("frame:0", [0, 100, 100, 200], true),
        synthKey("text:0", [0, 320, 100, 20]),
      ]
    );
    const on = (m: RowMeasure, el: number) => {
      for (const f of Object.values(m.frames!))
        Object.assign(f, { el, path: [3, 1] });
      return m;
    };
    const both = (box: Box4) => ({
      F1: ["frame:0", box] as [string, Box4],
      F2: ["frame:0", box] as [string, Box4],
    });
    const still = on(synthStill(board, both([0, 100, 100, 200])), 7);
    const site = on(
      synthStill(
        synthRow(
          [0, 0, 100, 480],
          [
            synthKey("frame:0", [0, 100, 100, 240], true),
            synthKey("text:0", [0, 400, 100, 20]),
          ]
        ),
        both([0, 100, 100, 240])
      ),
      7
    );
    const rows = [
      { ...FRAME_ROW, section: ["s"] },
      { ...FRAME_ROW, id: "F2", section: ["s"] },
    ];
    expect(framedLines(rows, board, still, site)).toEqual([
      "s [default, 1440, light] frame F2 board: expected an element no other frame row's element holds, is in or overlaps, got the same element as frame F1",
      "s [default, 1440, light] frame F2 built: expected an element no other frame row's element holds, is in or overlaps, got the same element as frame F1",
    ]);
    // One row alone reports the drift.
    expect(framedLines(rows[0], board, still, site)).toContain(
      "s [default, 1440, light] key text:0 y: expected 320, got 360"
    );
    // Across sections, on the site page: a frame inside another section's.
    const where = { state: "default", width: "1440", theme: "light" };
    const at: Box4 = [0, 0, 1440, 100];
    const across = frameOverlaps(where, [
      {
        section: "a",
        id: "F1",
        site: { count: 1, el: 4, path: [2, 1] },
        siteAt: at,
      },
      {
        section: "b",
        id: "F2",
        site: { count: 1, el: 9, path: [4, 2, 1] },
        siteAt: at,
      },
      {
        section: "c",
        id: "F3",
        site: { count: 1, el: 12, path: [2, 1] },
        siteAt: at,
      },
    ]);
    expect(across.failures.map(describeFailure)).toEqual([
      "a [default, 1440, light] frame F1 built: expected an element no other frame row's element holds, is in or overlaps, got holding the element of frame F2 (b)",
    ]);
    expect([...across.sections].sort()).toEqual(["a", "b"]);
  });

  test("frame rows whose boxes overlap are refused", () => {
    chromiumOnly();
    // PRV-34 final round, rule 3 (Sol's probe): two sibling frames, neither
    // holding the other, whose boxes overlap. Both grow 40px and end level,
    // so the page moves 40px, and the key after them is 80px lower than
    // that. Before, each was folded: 80px came out and 40px was hidden.
    const board = synthRow(
      [0, 0, 200, 400],
      [
        synthKey("frame:0", [0, 100, 120, 200], true),
        synthKey("frame:1", [80, 150, 120, 150], true),
        synthKey("text:0", [0, 320, 100, 20]),
      ]
    );
    const two = (a: Box4, b: Box4) => ({
      F1: ["frame:0", a] as [string, Box4],
      F2: ["frame:1", b] as [string, Box4],
    });
    const still = synthStill(
      board,
      two([0, 100, 120, 200], [80, 150, 120, 150])
    );
    const site = synthStill(
      synthRow(
        [0, 0, 200, 520],
        [
          synthKey("frame:0", [0, 100, 120, 240], true),
          synthKey("frame:1", [80, 150, 120, 190], true),
          synthKey("text:0", [0, 440, 100, 20]),
        ]
      ),
      two([0, 100, 120, 240], [80, 150, 120, 190])
    );
    const rows = [
      { ...FRAME_ROW, section: ["s"] },
      {
        ...FRAME_ROW,
        id: "F2",
        section: ["s"],
        board: "aside",
        built: "aside",
      },
    ];
    // In one section the other frame is also a key across F1's height.
    expect(framedLines(rows, board, still, site)).toEqual([
      "s [default, 1440, light] frame F1 board: expected no key across the frame's height but its ancestors, got frame:1 spans 150 to 300, the frame 100 to 300",
      "s [default, 1440, light] frame F1 built: expected no key across the frame's height but its ancestors, got frame:1 spans 150 to 340, the frame 100 to 340",
      "s [default, 1440, light] frame F2 board: expected an element no other frame row's element holds, is in or overlaps, got a box overlapping the box of frame F1",
      "s [default, 1440, light] frame F2 built: expected an element no other frame row's element holds, is in or overlaps, got a box overlapping the box of frame F1",
    ]);
    // Across sections, by page coordinates: a's frame reaches into b's
    // frame on the site only, two rows down the page.
    const where = { state: "default", width: "1440", theme: "light" };
    const across = frameOverlaps(where, [
      {
        section: "a",
        id: "F1",
        site: { count: 1, el: 4, path: [2, 1], box: [0, 50, 100, 300] },
        siteAt: [0, 0, 1440, 400],
        board: { count: 1, box: [0, 50, 100, 200] },
        boardAt: [0, 0, 1440, 300],
      },
      {
        section: "b",
        id: "F2",
        site: { count: 1, el: 9, path: [8, 1], box: [0, 20, 100, 100] },
        siteAt: [0, 320, 1440, 200],
        board: { count: 1, box: [0, 20, 100, 100] },
        boardAt: [0, 300, 1440, 200],
      },
    ]);
    expect(across.failures.map(describeFailure)).toEqual([
      "a [default, 1440, light] frame F1 built: expected an element no other frame row's element holds, is in or overlaps, got a box overlapping the box of frame F2 (b)",
    ]);
    expect([...across.sections].sort()).toEqual(["a", "b"]);
  });

  test("a dark capture holds a frame row only where colours alone change", () => {
    chromiumOnly();
    // PRV-34 final round, rule 4: the committed markup is the light page,
    // so a dark capture takes a frame row only where its reference is the
    // light one recoloured: the same keys, labels, boxes and copy order.
    const light = synthRow(
      [0, 0, 100, 400],
      [
        synthKey("frame:0", [0, 100, 100, 200], true),
        synthKey("text:0", [0, 320, 100, 20]),
      ],
      "Before. After."
    );
    const lower: RowMeasure = {
      ...light,
      keys: [light.keys[0], { ...light.keys[1], box: [0, 324, 100, 20] }],
    };
    const relabelled: RowMeasure = {
      ...light,
      keys: [light.keys[0], { ...light.keys[1], label: "Dark" }],
    };
    const key = "fx.dc.html light/default";
    expect(themeDiffers(light, light, key)).toBeNull();
    expect(themeDiffers(lower, light, key)).toBe(
      'key 1: text:0 "text:0" at 0,324,100,20 dark, text:0 "text:0" at 0,320,100,20 light'
    );
    expect(themeDiffers(relabelled, light, key)).toBe(
      'key 1: text:0 "Dark" at 0,320,100,20 dark, text:0 "text:0" at 0,320,100,20 light'
    );
    expect(themeDiffers({ ...light, copy: "After. Before." }, light, key)).toBe(
      "the copy differs from the light one's"
    );
    expect(themeDiffers(light, null, key)).toBe(
      "no light reference fx.dc.html light/default"
    );
    // D17: post-work/article's dark references are its light ones
    // recoloured, at both widths, default and default-rm.
    const real = loadBoards(BOARDS);
    const article = real.sections.rows.find(
      (r) => r.id === "post-work/article"
    )!;
    for (const width of ["1440", "390"] as const)
      for (const state of ["default", "default-rm"]) {
        const src = article.sources[width]!;
        const rowOf = (board: string, at: string) =>
          real.spec.boards[board].captures[at].rows["post-work/article"]!;
        const dark = rowOf(src.dark.board, `dark/${state}`);
        const lit = rowOf(src.light.board, `light/${state}`);
        expect(dark.keys.length, `${width} ${state}`).toBe(24);
        expect(
          themeDiffers(dark, lit, `${src.light.board} light/${state}`),
          `${width} ${state}`
        ).toBeNull();
      }
  });

  test("site motion is bound to a key by element", () => {
    chromiumOnly();
    // PRV-34 final round, rule 5 (Sol's probe): the frame takes out the
    // site's text:0, so text:1 is renumbered text:0. An earlier animation
    // named text:0, on an element no key is now (or one the frame took
    // out), must not stand for the renumbered text:1's motion.
    const where = { state: "default", width: "1440", theme: "light" };
    const renames = new Map<string, string | null>([
      ["frame:0", "frame F1"],
      ["text:0", null],
      ["text:1", "text:0"],
    ]);
    const keyEls = { "frame:0": 5, "text:0": 6, "text:1": 7 };
    const board: Motion[] = [
      { row: "s", key: "text:0", name: "rise", duration: 300, direction: "in" },
    ];
    const early = (at: number): Motion => ({
      row: "s",
      key: "text:0",
      name: "animate:early",
      duration: 300,
      direction: "in",
      in: [at, 1],
      at,
    });
    const lines = (site: Motion[]) => {
      const bound = boundMotion("s", where, site, renames, [5], keyEls);
      return [
        ...bound.failures,
        ...compareMotion("s", where, board, bound.motion),
      ].map(describeFailure);
    };
    expect(lines([early(99)])).toEqual([
      "s [default, 1440, light] motion text:0 animate:early unbound: expected a key the frame rows leave, by element, got in on an element no key is now",
      "s [default, 1440, light] motion text:0 rise: expected in 300ms, got does not run",
    ]);
    // An element the frame took out, though its animation played outside it.
    expect(lines([{ ...early(6), in: [3, 1] }])).toEqual([
      "s [default, 1440, light] motion text:0 animate:early unbound: expected a key the frame rows leave, by element, got in on text:0, taken out with a frame",
      "s [default, 1440, light] motion text:0 rise: expected in 300ms, got does not run",
    ]);
    // The renumbered key's own animation is bound to it and compared.
    expect(lines([{ ...early(7), key: "text:1", in: [7, 1] }])).toEqual([]);
  });

  test("a frame row holds only where the markup is the board", () => {
    chromiumOnly();
    // PRV-34 fix #5: in the markup a note is inside the figure, but the
    // board's state moved it below, keeping its key, label and copy order.
    // The site keeps it inside, so leaving it out on both sides would pass;
    // the row is refused instead.
    const ref = synthRow(
      [0, 0, 100, 400],
      [
        synthKey("frame:0", [0, 100, 100, 200], true),
        synthKey("text:0", [0, 310, 100, 20]),
      ]
    );
    const markup = synthRow(ref.box, [
      synthKey("frame:0", [0, 100, 100, 200], true),
      synthKey("text:0", [0, 250, 100, 20]),
    ]);
    const still = synthStill(markup, { F1: ["frame:0", [0, 100, 100, 200]] });
    expect(still.frames!.F1.inner).toEqual(["text:0"]);
    const site = synthStill(
      synthRow(ref.box, [
        synthKey("frame:0", [0, 100, 100, 200], true),
        synthKey("text:0", [0, 250, 100, 20]),
      ]),
      { F1: ["frame:0", [0, 100, 100, 200]] }
    );
    const row = { ...FRAME_ROW, section: ["s"] };
    expect(framedLines(row, ref, still, site)).toEqual([
      "s [default, 1440, light] frame F1 board: expected the keys inside figure inside it in spec.json, got text:0 is outside it",
    ]);
    // A state the board runs steps for is refused by name.
    const where = { state: "open", width: "1440", theme: "light" };
    const inside = synthStill(ref, { F1: ["frame:0", [0, 100, 100, 200]] });
    expect(
      resolveFrames("s", where, [row], ref, inside, inside, null).failures
    ).toEqual([]);
    expect(
      resolveFrames(
        "s",
        where,
        [row],
        ref,
        inside,
        inside,
        'the board runs "Open" for open'
      ).failures.map(describeFailure)
    ).toEqual([
      's [open, 1440, light] frame F1 board: expected a state the committed markup shows, got the board runs "Open" for open',
    ]);
  });

  test("a frame row is refused beside a key deviation", () => {
    chromiumOnly();
    // PRV-34 fix #7, Sol's probe: a signed row drops the board's text:1
    // ("Same", y 300). The site keeps that one and loses the next "Same"
    // (y 360), unsigned. Renumbered past the frame, the signed row would
    // drop the wrong one and hide the loss; the frame row is refused, and
    // the section is compared as signed.
    const same = (key: string, y: number): KeyMeasure => ({
      ...synthKey(key, [0, y, 100, 20]),
      label: "Same",
    });
    const other = (key: string): KeyMeasure => ({
      ...synthKey(key, [0, 420, 100, 20]),
      label: "Other",
    });
    const inside = { ...synthKey("text:0", [0, 60, 100, 20]), label: "X" };
    const frame = synthKey("frame:0", [0, 50, 100, 200], true);
    const board = synthRow(
      [0, 0, 100, 500],
      [frame, inside, same("text:1", 300), same("text:2", 360), other("text:3")]
    );
    const at: Record<string, [string, Box4]> = {
      F1: ["frame:0", [0, 50, 100, 200]],
    };
    const still = synthStill(board, at);
    const site = synthStill(
      synthRow(
        [0, 0, 100, 500],
        [frame, inside, same("text:1", 300), other("text:2")]
      ),
      at
    );
    const where = { state: "default", width: "1440", theme: "light" };
    const row = { ...FRAME_ROW, section: ["s"] };
    const signed: Deviation = {
      ...FRAME_ROW,
      id: "D9",
      section: ["s"],
      property: "key text:1",
      board: "Same",
      built: "absent",
    };
    const active = [row, signed];
    expect(keyRowsFor(active, "s", where)).toEqual([signed]);
    // A gap after a section names no key; a key row elsewhere is not here.
    expect(
      keyRowsFor(
        [
          { ...signed, property: "gap after s/top" },
          { ...signed, section: ["t"] },
          { ...signed, property: "gap text:0 to text:1" },
          { ...signed, property: "motion text:0 fade-in" },
        ],
        "s",
        where
      ).map((d) => d.property)
    ).toEqual(["gap text:0 to text:1", "motion text:0 fade-in"]);
    const resolved = resolveFrames(
      "s",
      where,
      [row],
      board,
      still,
      site,
      null,
      keyRowsFor(active, "s", where)
    );
    expect(resolved.frames).toEqual([]);
    const lines = [
      ...resolved.failures,
      ...compareRow(
        "s",
        where,
        applyToReference(board, "s", where, active),
        site
      ),
    ].map(describeFailure);
    expect(lines).toEqual([
      "s [default, 1440, light] frame F1: expected no deviation naming a key by its number here, got D9 (key text:1)",
      "s [default, 1440, light] key text:1 y: expected 360, got 300",
      "s [default, 1440, light] gap text:0 to text:1: expected 280, got 220",
      "s [default, 1440, light] gap text:1 to text:2: expected 40, got 100",
    ]);
  });

  test("a frame row is checked where its section is missing", () => {
    chromiumOnly();
    // PRV-34 fix #8: a side without the section has no element for the row.
    const m = synthStill(
      synthRow([0, 0, 100, 400], [synthKey("frame:0", [0, 100, 100, 200])]),
      { F1: ["frame:0", [0, 100, 100, 200]] }
    );
    const where = { state: "default", width: "1440", theme: "light" };
    const row = { ...FRAME_ROW, section: ["s"] };
    const lines = (ref: RowMeasure | null, site: RowMeasure | null) =>
      resolveFrames("s", where, [row], ref, m, site).failures.map(
        describeFailure
      );
    expect(lines(m, m)).toEqual([]);
    expect(lines(m, null)).toEqual([
      "s [default, 1440, light] frame F1 built: expected one element matching figure, got no element",
    ]);
    expect(lines(null, m)).toEqual([
      "s [default, 1440, light] frame F1 board: expected one element matching figure, got no element",
    ]);
  });

  test("D17 is the owner's signed frame row", async ({ browser }) => {
    chromiumOnly();
    test.setTimeout(10 * 60_000);
    const boards = loadBoards(BOARDS);
    const d17 = boards.deviations.find((d) => d.id === "D17");
    expect(d17, "D17 in the committed register").toBeDefined();
    // Every cell as AC4 writes it, in the register's text and as parsed.
    expect(d17Problems(d17!)).toEqual([]);
    expect(isAccepted(d17!)).toBe(true);
    const text = readFileSync(path.join(BOARDS, "deviations.md"), "utf8");
    expect(text.split("\n").filter((l) => /^\|\s*D17\s*\|/.test(l))).toEqual([
      D17_LINE,
    ]);
    // Planted: a change to any one cell is caught.
    for (const [field, value] of [
      ["section", ["post-work/toc"]],
      ["state", ["default"]],
      ["width", ["1440"]],
      ["theme", ["light"]],
      ["property", "copy"],
      ["board", "figure, figcaption"],
      ["built", "figure"],
      ["from", "the post's diagram"],
      ["accepted", "owner, 2026-12-02"],
      ["expires", "PRV-14"],
    ] as const)
      expect(d17Problems({ ...d17!, [field]: value }), field).toEqual([field]);
    // The register's header list describes the kind.
    const prose = text
      .split("\n")
      .filter((l) => !l.trim().startsWith("|"))
      .join("\n");
    expect(prose).toMatch(/^- `frame` rows compare one element as a frame\./m);
    // Each work-post board holds one figure, the diagram's frame.
    const row = boards.sections.rows.find((r) => r.id === "post-work/article")!;
    for (const width of WIDTHS)
      for (const theme of THEMES) {
        const board = row.sources[width]![theme].board;
        const html = readFileSync(path.join(BOARDS, board), "utf8");
        expect(html.match(/<figure[\s>]/g), board).toHaveLength(1);
        // Its selector picks that figure in the article, the reference's
        // frame:1, from the markup the reference measured.
        const ref =
          boards.spec.boards[board].captures[`${theme}/default`].rows[row.id]!;
        const still = await stillRow(browser, boards, board, width, row, [
          { id: "D17", selector: d17!.board },
          { id: "two", selector: "figure, figcaption" },
          { id: "built", selector: d17!.built },
        ]);
        expect(still, `${board} ${width} ${theme}`).not.toBeNull();
        expect(stillDiffers(ref, still!)).toBeNull();
        expect(still!.frames!.D17).toMatchObject({ count: 1, key: "frame:1" });
        expect(ref.keys.find((k) => k.key === "frame:1")!.label).toMatch(
          /^Bill due \(with due date\)/
        );
        // Planted: a selector that picks two elements, or none, is counted
        // as such (the board marks nothing aria-busy, so the built selector
        // also picks its one figure).
        expect(still!.frames!.two.count).toBe(2);
        expect(still!.frames!.built.count).toBe(1);
        const none = await stillRow(browser, boards, board, width, row, [
          { id: "D17", selector: "figure[aria-busy]" },
        ]);
        expect(none!.frames!.D17.count).toBe(0);
      }
  });

  test("PRV-34 changes only scoped paths", () => {
    chromiumOnly();
    const range = prRange();
    test.skip(!onPrv34(range), PRV34_ONLY);
    const fork = forkOf(range!);
    const changed = git([
      "diff",
      "--name-only",
      "--no-renames",
      `${range!.base}...${range!.head}`,
    ])
      .split("\n")
      .filter(Boolean);
    expect(changed).toContain(PRV34_TICKET);
    const show = (sha: string, p: string) => git(["show", `${sha}:${p}`]);
    const was = show(fork, REGISTER);
    const now = show(range!.head, REGISTER);
    expect(prv34Problems(changed, was, now)).toEqual([]);
    // The references, the manifest and the sections as at the base.
    const object = (sha: string, p: string) =>
      git(["rev-parse", `${sha}:${p}`]).trim();
    for (const p of [
      "docs/boards/spec.json",
      "docs/boards/ref",
      "docs/boards/manifest.json",
      "docs/boards/sections.json",
    ])
      expect(object(range!.head, p), p).toBe(object(fork, p));
    // The tolerances as at the base.
    const compareTs = "scripts/boards/compare.ts";
    expect(tolerances(show(range!.head, compareTs))).toBe(
      tolerances(show(fork, compareTs))
    );
    // Planted: a path outside the scope, a changed row besides D17, an edit
    // to the prose besides the kind, and a changed tolerance are reported.
    expect(
      prv34Problems([...changed, "components/blog/Mermaid.tsx"], was, now)
    ).toEqual(["components/blog/Mermaid.tsx: outside PRV-34's scope"]);
    expect(
      prv34Problems([...changed, "docs/boards/spec.json"], was, now)
    ).toEqual(["docs/boards/spec.json: outside PRV-34's scope"]);
    const d1 = now.split("\n").find((l) => /^\|\s*D1\s*\|/.test(l))!;
    expect(
      prv34Problems(
        changed,
        was,
        now.replace(d1, d1.replace("| - |", "| PRV-6 |"))
      )
    ).toEqual([`${REGISTER}: changes beyond the frame kind and D17`]);
    expect(
      prv34Problems(
        changed,
        was,
        now.replace(
          "PRV-22 seeds the rows below.",
          "PRV-22 seeded the rows below."
        )
      )
    ).toEqual([`${REGISTER}: changes beyond the frame kind and D17`]);
    const head = show(range!.head, compareTs);
    expect(tolerances(head.replace("key: 2,", "key: 3,"))).not.toBe(
      tolerances(head)
    );
  });

  test("D18 is the owner's signed rows row", async ({ browser }) => {
    chromiumOnly();
    test.setTimeout(10 * 60_000);
    const boards = loadBoards(BOARDS);
    const d18 = boards.deviations.find((d) => d.id === "D18");
    expect(d18, "D18 in the committed register").toBeDefined();
    // Every cell as AC5 writes it, in the register's text and as parsed.
    expect(d18Problems(d18!)).toEqual([]);
    expect(isAccepted(d18!)).toBe(true);
    const text = readFileSync(path.join(BOARDS, "deviations.md"), "utf8");
    expect(text.split("\n").filter((l) => /^\|\s*D18\s*\|/.test(l))).toEqual([
      D18_LINE,
    ]);
    // Planted: a change to any one cell is caught.
    for (const [field, value] of [
      ["section", ["blog-work/list", "blog-life/list"]],
      ["state", D18.state.filter((s) => s !== "filter-tt-rm")],
      ["width", ["1440"]],
      ["theme", ["light"]],
      ["property", "frame"],
      ["board", "ol > li"],
      ["built", "li"],
      ["from", "blog lists hold posts"],
      ["accepted", "owner, 2026-12-01"],
      ["expires", "PRV-14"],
    ] as const)
      expect(d18Problems({ ...d18!, [field]: value }), field).toEqual([field]);
    // The register's header list describes the kind.
    const prose = text
      .split("\n")
      .filter((l) => !l.trim().startsWith("|"))
      .join("\n");
    expect(prose).toMatch(
      /^- `rows` rows let a list hold posts the board doesn't draw\./m
    );
    // AC1: D18 covers exactly the inventory, the section's states with
    // their reduced-motion variants, and the ticket records it.
    const row = boards.sections.rows.find((r) => r.id === "blog-work/list")!;
    expect(row.states).toEqual(Object.keys(D18_INVENTORY));
    expect([...d18!.state].sort()).toEqual(
      Object.keys(D18_INVENTORY)
        .flatMap((s) => [s, `${s}-rm`])
        .sort()
    );
    const ticket = readFileSync(path.join(ROOT, PRV35_TICKET), "utf8");
    for (const width of WIDTHS)
      for (const [state, inv] of Object.entries(D18_INVENTORY)) {
        const box = D18_COUNT_BOX(width, state !== "default");
        const board = row.sources[width]!.light.board;
        expect(ticket, `${width} ${state}`).toContain(
          `| ${state === "default" ? `\`${board}\` (${width}) ` : ""}| \`${state}\` | ${inv.rows} | \`${inv.count}\` | ${box.join(", ")} |`
        );
      }
    // Each state's reference: every title link resolves through the board's
    // own data to one post, the rows and the count line are the inventory's.
    for (const width of WIDTHS)
      for (const theme of THEMES) {
        const board = row.sources[width]![theme].board;
        const html = readFileSync(path.join(BOARDS, board), "utf8");
        const titles = boardTitles(html);
        expect(titles.size, board).toBe(20);
        for (const [state, inv] of Object.entries(D18_INVENTORY))
          for (const rm of [false, true]) {
            const key = `${theme}/${stateName(state, { rm })}`;
            const ref = boards.spec.boards[board].captures[key].rows[row.id]!;
            const heads = ref.keys.filter((k) => k.key.startsWith("heading:"));
            const links = ref.keys.filter(
              (k) =>
                k.key.startsWith("control:") &&
                heads.some(
                  (h) =>
                    h.label === k.label &&
                    h.box[1] <= k.box[1] &&
                    k.box[1] < h.box[1] + h.box[3]
                )
            );
            expect(links, `${board} ${key}`).toHaveLength(inv.rows);
            for (const l of links)
              expect(
                titles.get(l.label),
                `${board} ${key} ${l.label}`
              ).toHaveLength(1);
            const count = ref.keys.find((k) => k.key === "text:1")!;
            expect(count.label, `${board} ${key}`).toBe(inv.count);
            expect(count.box, `${board} ${key}`).toEqual(
              D18_COUNT_BOX(width, state !== "default")
            );
          }
        // The board selector picks the list's row in the committed markup
        // (its sc-for template); planted, the built selector picks none.
        const still = await stillRow(browser, boards, board, width, row, [
          { id: "D18", selector: d18!.board },
          { id: "built", selector: d18!.built },
        ]);
        expect(still!.frames!.D18.count, board).toBeGreaterThanOrEqual(1);
        expect(still!.frames!.built.count, board).toBe(0);
      }
    // Planted: a title the data gives twice, or not at all, does not
    // resolve to one post.
    const twice = boardTitles(
      '[{"title": "Same", "href": "/blog/a"}, {"title": "Same", "href": "/blog/b"}]'
    );
    expect(twice.get("Same")).toEqual(["/blog/a", "/blog/b"]);
    expect(twice.get("Other")).toBeUndefined();
  });

  test("a rows row allows posts the board doesn't draw", async ({
    browser,
  }) => {
    chromiumOnly();
    test.setTimeout(5 * 60_000);
    const B = ["a", "b", "c", "d", "e"].map((n) => listPost(n));
    const board = { posts: B, count: "5 posts" };
    const long =
      "A much longer title that wraps onto a second line of the column";
    // Extra rows at the top (its title wraps), in the middle and trailing.
    const extras = (change: (p: ListPost) => ListPost = (p) => p) => [
      change(listPost("x", { title: long })),
      B[0],
      B[1],
      change(listPost("y")),
      B[2],
      B[3],
      B[4],
      change(listPost("z")),
    ];
    const lines = (
      posts: ListPost[],
      count = `${posts.length} posts`,
      css = ""
    ) => listLines(browser, board, { posts, count, css });
    // AC2, AC3: the board's rows are matched by the post they link to, and
    // the extra rows are taken out with their space and a board row gap.
    expect(await lines(B)).toEqual([]);
    expect(await lines(extras())).toEqual([]);
    // The wrapped title is taller than a board row: its own height is used.
    // Unsigned, the same page fails.
    expect(
      (
        await listLines(
          browser,
          board,
          { posts: extras(), count: "8 posts" },
          { rows: [] }
        )
      ).length
    ).toBeGreaterThan(0);
    // AC3, planted: an independent 8px shift of a matched row, and a list
    // 8px taller below its rows, are still reported.
    expect(
      await lines(
        extras().map((p) =>
          p.href === "/blog/c" ? { ...p, li: "margin-top:8px" } : p
        )
      )
    ).toEqual([
      "s [default, 1440, light] rows R1 extra /blog/y gap below: expected 49, got 57",
      "s [default, 1440, light] box height: expected 713, got 721",
      "s [default, 1440, light] key heading:3 y: expected 359, got 367",
      "s [default, 1440, light] key heading:4 y: expected 472, got 480",
      "s [default, 1440, light] key heading:5 y: expected 585, got 593",
      "s [default, 1440, light] key control:2 y: expected 362, got 370",
      "s [default, 1440, light] key control:3 y: expected 475, got 483",
      "s [default, 1440, light] key control:4 y: expected 588, got 596",
      "s [default, 1440, light] key text:7 y: expected 359, got 367",
      "s [default, 1440, light] key text:8 y: expected 399, got 407",
      "s [default, 1440, light] key text:9 y: expected 359, got 367",
      "s [default, 1440, light] key text:10 y: expected 472, got 480",
      "s [default, 1440, light] key text:11 y: expected 512, got 520",
      "s [default, 1440, light] key text:12 y: expected 472, got 480",
      "s [default, 1440, light] key text:13 y: expected 585, got 593",
      "s [default, 1440, light] key text:14 y: expected 625, got 633",
      "s [default, 1440, light] key text:15 y: expected 585, got 593",
      "s [default, 1440, light] gap text:5 to text:7: expected 49, got 57",
    ]);
    expect(await lines(extras(), "8 posts", "ol{margin-bottom:8px}")).toEqual([
      "s [default, 1440, light] box height: expected 713, got 721",
    ]);
    // AC2: an extra row must be a post the board does not draw.
    expect((await lines([...B, listPost("b")])).slice(0, 2)).toEqual([
      "s [default, 1440, light] rows R1 built: expected each post once, got /blog/b twice",
      "s [default, 1440, light] box height: expected 713, got 826",
    ]);
    // AC4, planted one at a time: an extra row that does not look like a
    // board row.
    const at = (style: Partial<ListPost>) =>
      lines(extras((p) => (p.href === "/blog/y" ? { ...p, ...style } : p)));
    expect(await at({ li: "grid-template-columns:100px 480px 140px" })).toEqual(
      [
        "s [default, 1440, light] rows R1 extra /blog/y text 3 right edge: expected 800, got 780",
      ]
    );
    expect(await at({ li: "margin-left:12px" })).toEqual([
      "s [default, 1440, light] rows R1 extra /blog/y x: expected 20, got 32",
      "s [default, 1440, light] rows R1 extra /blog/y width: expected 800, got 788",
      "s [default, 1440, light] rows R1 extra /blog/y heading 1 x: expected 140, got 152",
      "s [default, 1440, light] rows R1 extra /blog/y heading 1 right edge: expected 620, got 632",
      "s [default, 1440, light] rows R1 extra /blog/y control 1 x: expected 140, got 152",
      "s [default, 1440, light] rows R1 extra /blog/y text 1 x: expected 20, got 32",
      "s [default, 1440, light] rows R1 extra /blog/y text 1 right edge: expected 120, got 132",
      "s [default, 1440, light] rows R1 extra /blog/y text 2 x: expected 140, got 152",
      "s [default, 1440, light] rows R1 extra /blog/y text 2 right edge: expected 620, got 632",
      "s [default, 1440, light] rows R1 extra /blog/y text 3 x: expected 640, got 652",
      "s [default, 1440, light] rows R1 extra /blog/y text 3 right edge: expected 800, got 812",
    ]);
    expect(await at({ x: "margin-left:12px" })).toEqual([
      "s [default, 1440, light] rows R1 extra /blog/y text 2 x: expected 140, got 152",
    ]);
    expect(await at({ h2: "font-family:monospace" })).toEqual([
      "s [default, 1440, light] rows R1 extra /blog/y heading 1 font-family: expected serif, got monospace",
      "s [default, 1440, light] rows R1 extra /blog/y control 1 font-family: expected serif, got monospace",
    ]);
    expect(await at({ h2: "font-size:22px" })).toEqual([
      "s [default, 1440, light] rows R1 extra /blog/y heading 1 font-size: expected 24, got 22",
      "s [default, 1440, light] rows R1 extra /blog/y control 1 font-size: expected 24, got 22",
    ]);
    expect(await at({ h2: "font-weight:400" })).toEqual([
      "s [default, 1440, light] rows R1 extra /blog/y heading 1 font-weight: expected 600, got 400",
      "s [default, 1440, light] rows R1 extra /blog/y control 1 font-weight: expected 600, got 400",
    ]);
    expect(await at({ h2: "color:rgb(200, 0, 0)" })).toEqual([
      "s [default, 1440, light] rows R1 extra /blog/y heading 1 color: expected rgba(0, 0, 0, 1), got rgba(200, 0, 0, 1)",
    ]);
    expect(await at({ date: null })).toEqual([
      "s [default, 1440, light] rows R1 extra /blog/y heading 1 x: expected 140, got 20",
      "s [default, 1440, light] rows R1 extra /blog/y heading 1 right edge: expected 620, got 120",
      "s [default, 1440, light] rows R1 extra /blog/y control 1 x: expected 140, got 20",
      "s [default, 1440, light] rows R1 extra /blog/y text 1 spacing: expected below the row's top, got below heading 1",
      "s [default, 1440, light] rows R1 extra /blog/y text 2 spacing: expected below heading 1, got below the row's top",
      's [default, 1440, light] rows R1 extra /blog/y text 3: expected a text 3, as the board row\'s "Project", got none',
    ]);
    expect(await at({ x: "margin-top:20px" })).toEqual([
      "s [default, 1440, light] rows R1 extra /blog/y text 2 spacing: expected 8 below heading 1, got 20",
    ]);
    expect(await at({ li: "padding-top:40px" })).toEqual([
      "s [default, 1440, light] rows R1 extra /blog/y gap above: expected 49, got 65",
      "s [default, 1440, light] box height: expected 713, got 729",
      "s [default, 1440, light] key heading:3 y: expected 359, got 375",
      "s [default, 1440, light] key heading:4 y: expected 472, got 488",
      "s [default, 1440, light] key heading:5 y: expected 585, got 601",
      "s [default, 1440, light] key control:2 y: expected 362, got 378",
      "s [default, 1440, light] key control:3 y: expected 475, got 491",
      "s [default, 1440, light] key control:4 y: expected 588, got 604",
      "s [default, 1440, light] key text:7 y: expected 359, got 375",
      "s [default, 1440, light] key text:8 y: expected 399, got 415",
      "s [default, 1440, light] key text:9 y: expected 359, got 375",
      "s [default, 1440, light] key text:10 y: expected 472, got 488",
      "s [default, 1440, light] key text:11 y: expected 512, got 528",
      "s [default, 1440, light] key text:12 y: expected 472, got 488",
      "s [default, 1440, light] key text:13 y: expected 585, got 601",
      "s [default, 1440, light] key text:14 y: expected 625, got 641",
      "s [default, 1440, light] key text:15 y: expected 585, got 601",
      "s [default, 1440, light] gap text:5 to text:7: expected 49, got 65",
    ]);
    // sol#3, planted: the row itself 100px narrower, its children where
    // they were. Its own box is compared, not its children's.
    expect(await at({ li: "width:700px" })).toEqual([
      "s [default, 1440, light] rows R1 extra /blog/y width: expected 800, got 700",
    ]);
    // sol#5, planted: a visible role no board row has, inside the row's
    // bounds and moving nothing, is reported before the row is taken out.
    expect(
      await at({
        li: "position:relative",
        extra:
          '<img alt="" style="position:absolute;left:0;top:60px;width:16px;height:16px" src="data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 width=%2716%27 height=%2716%27/%3E">',
      })
    ).toEqual([
      's [default, 1440, light] rows R1 extra /blog/y image 1: expected only roles a board row here has, got a image 1 ""',
    ]);
    // Final pass, r1#3: a role whose edges the board's rows don't share
    // keeps the left-edge check against the reference row: the project at
    // x 650 against rows at 700 to 720 fails.
    const shifted = (n: string, left: number) =>
      listPost(n, { p: `margin-left:${left}px;width:50px` });
    const loose = [shifted("a", 60), shifted("b", 70), shifted("c", 80)];
    expect(
      await listLines(
        browser,
        { posts: loose, count: "3 posts" },
        {
          posts: [loose[0], shifted("y", 10), loose[1], loose[2]],
          count: "4 posts",
        }
      )
    ).toEqual([
      "s [default, 1440, light] rows R1 extra /blog/y text 3 x: expected 700, got 650",
    ]);
    // A right-aligned role (the project link) is held at the right edge the
    // board's rows keep, whatever its length; planted, 12px off it fails.
    const named = (n: string, project: string, more: Partial<ListPost> = {}) =>
      listPost(n, { project, ...more });
    const projects = {
      posts: [
        named("a", "Tally & Trace"),
        named("b", "Central Command"),
        named("c", "Tally & Trace"),
      ],
      count: "3 posts",
    };
    const withExtra = (more: Partial<ListPost> = {}, css = "") =>
      listLines(browser, projects, {
        posts: [
          ...projects.posts.slice(0, 2),
          named("y", "StudioSC Portfolio", more),
          projects.posts[2],
        ],
        count: "4 posts",
        css,
      });
    expect(await withExtra()).toEqual([]);
    expect(await withExtra({ p: "padding-right:12px" })).toEqual([
      "s [default, 1440, light] rows R1 extra /blog/y control 2 right edge: expected 800, got 788",
      "s [default, 1440, light] rows R1 extra /blog/y control 2 text right edge: expected 800, got 788",
    ]);
    // sol#4, planted: 12px of right padding on the link itself keeps its
    // box's right edge and moves its text; the text's edge is compared.
    expect(
      await withExtra({}, "li:nth-child(3) .p a{padding-right:12px}")
    ).toEqual([
      "s [default, 1440, light] rows R1 extra /blog/y control 2 text right edge: expected 800, got 788",
    ]);
    // The count line (amendment, decision 2): the rows shown and, filtered,
    // the list's total.
    const filtered = { posts: B.slice(0, 4), count: "4 of 20 posts" };
    const shown = (posts: ListPost[], count: string, total: number, css = "") =>
      listLines(browser, filtered, { posts, count, css }, { total });
    // Planted: "4 of 20" printed where 21 rows exist fails.
    expect(await shown(B.slice(0, 4), "4 of 20 posts", 21)).toEqual([
      "s [default, 1440, light] rows R1 count: expected 4 of 21 posts, got 4 of 20 posts",
    ]);
    // A correct count passes with an extra post in another filter.
    expect(await shown(B.slice(0, 4), "4 of 21 posts", 21)).toEqual([]);
    expect(
      await shown(
        [...B.slice(0, 2), listPost("y"), ...B.slice(2, 4)],
        "5 of 21 posts",
        21
      )
    ).toEqual([]);
    // Its type and colour are the board's; its right edge is kept.
    expect(
      await shown(
        B.slice(0, 4),
        "4 of 21 posts",
        21,
        ".c p{color:rgb(200, 0, 0)}"
      )
    ).toEqual([
      "s [default, 1440, light] key text:0 color: expected rgba(85, 85, 85, 1), got rgba(200, 0, 0, 1)",
    ]);
    expect(
      (
        await shown(B.slice(0, 4), "4 of 21 posts", 21, ".c{padding-right:8px}")
      ).slice(0, 1)
    ).toEqual([
      "s [default, 1440, light] rows R1 count right edge: expected 820.01, got 812.01",
    ]);
    // Its text sits in its box as the board's does: 8px of right padding
    // keeps its box's right edge and moves its text, and fails.
    expect(
      await shown(B.slice(0, 4), "4 of 21 posts", 21, ".c p{padding-right:8px}")
    ).toEqual([
      "s [default, 1440, light] rows R1 count text right edge: expected 820.01, got 812.01",
      ...(await listLines(
        browser,
        filtered,
        {
          posts: B.slice(0, 4),
          count: "4 of 21 posts",
          css: ".c p{padding-right:8px}",
        },
        { rows: [] }
      )),
    ]);
    // sol#2, planted: the count line is read by its visible text, never its
    // label: "3 posts" shown, "4 posts" in its label, fails.
    const three = { posts: B.slice(0, 3), count: "3 posts" };
    const withY = [B[0], listPost("y"), B[1], B[2]];
    expect(
      await listLines(browser, three, {
        posts: withY,
        count: "3 posts",
        countLabel: "4 posts",
      })
    ).toEqual([
      "s [default, 1440, light] rows R1 count: expected 4 posts, got 3 posts",
    ]);
    // A post titled like a count is a post, not the count line: on the
    // board and on the site, it neither passes nor fails as one.
    const titled = (n: string) => listPost(n, { title: "4 posts" });
    const counted = {
      posts: [B[0], titled("b"), B[2]],
      count: "3 posts",
    };
    const site = (count: string) =>
      listLines(browser, counted, {
        posts: [B[0], listPost("y"), titled("b"), B[2]],
        count,
      });
    expect(await site("4 posts")).toEqual([]);
    // Final pass, r1#1: an explicit label must agree with the visible
    // text, which alone counts the rows: "4 posts" shown, "3 posts" in its
    // label, fails.
    expect(
      await listLines(browser, three, {
        posts: withY,
        count: "4 posts",
        countLabel: "3 posts",
      })
    ).toEqual([
      "s [default, 1440, light] rows R1 count label: expected 4 posts, got 3 posts",
      's [default, 1440, light] copy: expected "Writing 3 posts a Sep Post A and more About a. Project b Sep Post B and more and more About b. Project c Sep Post C About c. Project", got "Writing 4 posts a Sep Post A and more About a. Project b Sep Post B and more and more About b. Project c Sep Post C About c. Project"',
    ]);
    expect(await site("5 posts")).toEqual([
      "s [default, 1440, light] rows R1 count: expected 4 posts, got 5 posts",
      's [default, 1440, light] copy: expected "Writing 3 posts a Sep Post A and more About a. Project b Sep 4 posts About b. Project c Sep Post C About c. Project", got "Writing 5 posts a Sep Post A and more About a. Project b Sep 4 posts About b. Project c Sep Post C About c. Project"',
    ]);
  });

  test("a rows row suppresses only where it is signed", async ({ browser }) => {
    chromiumOnly();
    test.setTimeout(5 * 60_000);
    // AC6: the extra rows pass only under an accepted, unexpired row whose
    // section, state, width, theme and selectors match. One field changed
    // per case.
    const B = ["a", "b", "c"].map((n) => listPost(n));
    const site = { posts: [B[0], listPost("y"), B[1], B[2]], count: "4 posts" };
    const board = { posts: B, count: "3 posts" };
    const lines = (row: Deviation, merged: string[] = []) =>
      listLines(browser, board, site, { rows: [row], merged });
    expect(await lines(LIST_ROW)).toEqual([]);
    const unsigned = await listLines(browser, board, site, { rows: [] });
    expect(unsigned.length).toBeGreaterThan(0);
    for (const [field, value] of [
      ["accepted", "owner 2026-12-02"],
      ["accepted", "Owner, 2026-12-02"],
      ["accepted", ""],
      ["section", ["t"]],
      ["state", ["default-rm"]],
      ["width", ["390"]],
      ["theme", ["dark"]],
    ] as const)
      expect(
        await lines({ ...LIST_ROW, [field]: value }),
        `${field} ${JSON.stringify(value)}`
      ).toEqual(unsigned);
    // sol#6, planted: a board selector that matches something other than
    // the board's post-row template does not activate the row.
    for (const board of ["h1", "ol"])
      expect(await lines({ ...LIST_ROW, board }), board).toEqual([
        `s [default, 1440, light] rows R1 board: expected post rows matching ${board}, each one the board repeats, got match 1 is not repeated`,
        ...unsigned,
      ]);
    // A selector that matches no row on either side fails closed.
    expect(
      (await lines({ ...LIST_ROW, board: "ol > li.none" })).slice(0, 2)
    ).toEqual([
      "s [default, 1440, light] rows R1 board: expected post rows matching ol > li.none in the committed board, got none",
      "s [default, 1440, light] box height: expected 487, got 600",
    ]);
    expect(
      (await lines({ ...LIST_ROW, built: "ol > li.none" })).slice(0, 2)
    ).toEqual([
      "s [default, 1440, light] rows R1 built: expected a row matching ol > li.none, got none",
      "s [default, 1440, light] box height: expected 487, got 600",
    ]);
    // Once its expiry ticket is merged, it stops.
    expect(await lines({ ...LIST_ROW, expires: "PRV-99" })).toEqual([]);
    expect(await lines({ ...LIST_ROW, expires: "PRV-99" }, ["PRV-99"])).toEqual(
      unsigned
    );
  });

  test("a rows row still reports each kind of drift", async ({ browser }) => {
    chromiumOnly();
    test.setTimeout(5 * 60_000);
    // AC7: with the rows row in force and an extra row on the page, each of
    // these is still reported.
    const B = ["a", "b", "c", "d"].map((n) => listPost(n));
    const board = { posts: B, count: "4 posts" };
    const y = listPost("y");
    const lines = (
      posts: ListPost[],
      more: {
        css?: string;
        titles?: { title: string; href: string | null }[];
        boardPosts?: ListPost[];
      } = {}
    ) =>
      listLines(
        browser,
        more.boardPosts
          ? { posts: more.boardPosts, count: board.count }
          : board,
        { posts, count: `${posts.length} posts`, css: more.css },
        { titles: more.titles }
      );
    expect(await lines([B[0], y, B[1], B[2], B[3]])).toEqual([]);
    // A board row missing.
    expect(await lines([B[0], y, B[2], B[3]])).toEqual([
      "s [default, 1440, light] rows R1: expected /blog/b, as on the board, got no built row",
      's [default, 1440, light] copy: expected "Writing 4 posts a Sep Post A and more About a. Project b Sep Post B and more and more About b. Project c Sep Post C About c. Project d Sep Post D and more About d. Project", got "Writing 4 posts a Sep Post A and more About a. Project y Sep Post Y and more About y. Project c Sep Post C About c. Project d Sep Post D and more About d. Project"',
      "s [default, 1440, light] key control:1 width: expected 273.13, got 169.11",
    ]);
    // Two rows swapped.
    expect((await lines([B[0], y, B[2], B[1], B[3]])).slice(0, 2)).toEqual([
      "s [default, 1440, light] rows R1 order: expected /blog/a, /blog/b, /blog/c, /blog/d, got /blog/a, /blog/c, /blog/b, /blog/d",
      "s [default, 1440, light] box height: expected 600, got 713",
    ]);
    // A changed title on a matched row.
    expect(
      await lines([B[0], y, { ...B[1], title: "Post B, renamed" }, B[2], B[3]])
    ).toEqual([
      's [default, 1440, light] copy: expected "Writing 4 posts a Sep Post A and more About a. Project b Sep Post B and more and more About b. Project c Sep Post C About c. Project d Sep Post D and more About d. Project", got "Writing 4 posts a Sep Post A and more About a. Project b Sep Post B, renamed About b. Project c Sep Post C About c. Project d Sep Post D and more About d. Project"',
      "s [default, 1440, light] key control:1 width: expected 273.13, got 168.22",
    ]);
    // A box change outside the rows.
    expect(
      await lines([B[0], y, B[1], B[2], B[3]], { css: "#s h1{font-size:44px}" })
    ).toEqual([
      "s [default, 1440, light] key heading:0 font-size: expected 40, got 44",
    ]);
    // A duplicate identity on the site, and in the board's data.
    expect(
      (await lines([B[0], y, B[1], B[1], B[2], B[3]])).slice(0, 2)
    ).toEqual([
      "s [default, 1440, light] rows R1 built: expected each post once, got /blog/b twice",
      "s [default, 1440, light] box height: expected 600, got 826",
    ]);
    expect(
      (
        await lines([B[0], y, B[1], B[2], B[3]], {
          titles: [...B, { title: "Post C", href: "/blog/c2" }],
        })
      ).slice(0, 2)
    ).toEqual([
      's [default, 1440, light] rows R1 board: expected a title the board\'s data links to one post, got "Post C" links 2 posts',
      "s [default, 1440, light] box height: expected 600, got 713",
    ]);
    // An unresolved link on the site, and a board title not in its data.
    expect(
      (await lines([B[0], { ...y, href: null }, B[1], B[2], B[3]])).slice(0, 2)
    ).toEqual([
      "s [default, 1440, light] rows R1 built: expected one title link on every row, got row 2 links nothing",
      "s [default, 1440, light] box height: expected 600, got 713",
    ]);
    expect(
      (await lines([B[0], y, B[1], B[2], B[3]], { titles: B.slice(1) })).slice(
        0,
        2
      )
    ).toEqual([
      "s [default, 1440, light] rows R1 board: expected a title the board's data links to one post, got \"Post A and more\" is not in the board's data",
      "s [default, 1440, light] box height: expected 600, got 713",
    ]);
    // sol#1, planted: a title link that names no post is not a new post,
    // and the section is compared as it is.
    const unsigned = (posts: ListPost[]) =>
      listLines(
        browser,
        board,
        { posts, count: `${posts.length} posts` },
        { rows: [] }
      );
    const hashed = [B[0], { ...y, href: "#" }, B[1], B[2], B[3]];
    expect(await lines(hashed)).toEqual([
      's [default, 1440, light] rows R1 built: expected a title link to a post on every row, got row 2 links "#", a fragment',
      ...(await unsigned(hashed)),
    ]);
    // A drawn post shown where the board does not draw it: in the board's
    // data (under another filter), so not a new post.
    const e = listPost("e");
    const shownElsewhere = [B[0], e, B[1], B[2], B[3]];
    expect(await lines(shownElsewhere, { titles: [...B, e] })).toEqual([
      "s [default, 1440, light] rows R1 extra /blog/e: expected a post the board's data does not hold, got a post the board draws in another state",
      ...(await unsigned(shownElsewhere)),
    ]);
    // Final pass, sol#1: a new post must be a post of the site's content,
    // /blog/<slug>; the site's root and an alias of the list page are not.
    for (const href of ["/", "/blog/work/"]) {
      const aliased = [B[0], { ...y, href }, B[1], B[2], B[3]];
      expect(await lines(aliased), href).toEqual([
        `s [default, 1440, light] rows R1 extra ${href.replace(/\/$/, "") || "/"}: expected a post of the site's content, /blog/<slug>, got no post`,
        ...(await unsigned(aliased)),
      ]);
    }
    // A motion change on a matched row: the board's fade is 300ms, the
    // site's 600ms; the extra row's own fade is left out.
    const fades = (n: number, ms: number): [string, number][] => [
      [`li:nth-child(${n}) h2`, ms],
    ];
    const site = [B[0], y, B[1], B[2], B[3]];
    expect(
      await listLines(
        browser,
        { ...board, animate: fades(2, 300) },
        {
          posts: site,
          count: "5 posts",
          animate: [...fades(3, 300), ["li:nth-child(2) h2", 300]],
        }
      )
    ).toEqual([]);
    expect(
      await listLines(
        browser,
        { ...board, animate: fades(2, 300) },
        { posts: site, count: "5 posts", animate: fades(3, 600) }
      )
    ).toEqual([
      "s [default, 1440, light] motion heading:2 fade-in duration: expected 300ms, got 600ms",
    ]);
  });

  test("D18b is the owner's signed rows-capped row", () => {
    const boards = loadBoards(BOARDS);
    const d18b = boards.deviations.find((d) => d.id === "D18b");
    expect(d18b, "D18b in the committed register").toBeDefined();
    expect(d18b).toEqual({
      id: "D18b",
      section: ["case/posts"],
      state: ["default", "default-rm"],
      width: ["1440", "390"],
      theme: ["light", "dark"],
      property: "rows-capped",
      board: "ol > li",
      built: "ol > li",
      from: "case-study posts panels hold posts published after the boards were drawn; the count follows the real posts and each shown post must look like a board row (owner, 2026-12-05)",
      accepted: "owner, 2026-12-05",
      expires: null,
    });
    expect(isAccepted(d18b!)).toBe(true);
    // In force for the case panel in each state, width and theme it names,
    // and only there; D18 is still the blog lists' one rows row.
    const active = activeDeviations(boards.deviations, boards.merged);
    for (const state of ["default", "default-rm"])
      for (const width of ["1440", "390"])
        for (const theme of ["light", "dark"]) {
          const where = { state, width, theme };
          expect(
            listRowsFor(active, "case/posts", where).map((d) => d.id)
          ).toEqual(["D18b"]);
          expect(
            listRowsFor(active, "blog-work/list", where).map((d) => d.id)
          ).toEqual(["D18"]);
        }
    expect(
      listRowsFor(active, "case/posts", {
        state: "default",
        width: "768",
        theme: "light",
      })
    ).toEqual([]);
    expect(boards.deviations.find((d) => d.id === "D18")?.property).toBe(
      "rows"
    );
  });

  test("a rows-capped row holds a panel's newest posts in the board's rows", async ({
    browser,
  }) => {
    chromiumOnly();
    test.setTimeout(5 * 60_000);
    const B = ["a", "b", "c"].map((n) => cappedPost(n));
    const board = { posts: B, count: "All 9 posts" };
    // A newer post first: every title its own width, the count one digit
    // wider.
    const N = [
      cappedPost("z", { title: "A newer post with a longer title than any" }),
      B[0],
      B[1],
    ];
    expect
      .soft(
        await cappedLines(browser, board, { posts: N, count: "All 10 posts" })
      )
      .toEqual([]);
    // The count on its own line at its left, as the phone panel draws it.
    const left = ".h{display:block}";
    expect
      .soft(
        await cappedLines(
          browser,
          { ...board, css: left },
          { posts: N, count: "All 10 posts", css: left }
        )
      )
      .toEqual([]);
    // A narrower count, and the board's own posts.
    expect
      .soft(
        await cappedLines(
          browser,
          { posts: B, count: "All 10 posts" },
          { posts: N, count: "All 9 posts" }
        )
      )
      .toEqual([]);
    expect.soft(await cappedLines(browser, board, board)).toEqual([]);
    // The committed board's boxes need not be the reference's (a runtime
    // colour's border is missing there): every box compared is the
    // reference's. Its labels must be the reference's.
    const site = { posts: N, count: "All 10 posts" };
    const lower = (m: RowMeasure): RowMeasure => ({
      ...m,
      keys: m.keys.map((k, i) => ({
        ...k,
        box: [k.box[0], k.box[1] + i, k.box[2], k.box[3]] as Box4,
      })),
      keyGlyph: Object.fromEntries(
        m.keys.flatMap((k, i) => {
          const g = m.keyGlyph?.[k.key];
          return g ? [[k.key, [g[0], g[1] + i, g[2], g[3]]]] : [];
        })
      ),
    });
    expect
      .soft(await cappedLines(browser, board, site, { still: lower }))
      .toEqual([]);
    const relabel = (m: RowMeasure): RowMeasure => ({
      ...m,
      keys: m.keys.map((k) =>
        k.key === "control:3" ? { ...k, label: "Another title" } : k
      ),
    });
    const relabelled = await cappedLines(browser, board, site, {
      still: relabel,
    });
    expect
      .soft(relabelled[0])
      .toBe(
        "s [default, 1440, light] rows R2 board: expected the committed board's copy and keys, as the reference's, got control:3 differ"
      );
    expect.soft(relabelled.length).toBeGreaterThan(1);
    // Unsigned, the same panel fails.
    expect
      .soft(
        (
          await cappedLines(
            browser,
            board,
            { posts: N, count: "All 10 posts" },
            { rows: [] }
          )
        ).length
      )
      .toBeGreaterThan(0);
  });

  test("a rows-capped row still reports a row's changed look", async ({
    browser,
  }) => {
    chromiumOnly();
    test.setTimeout(5 * 60_000);
    const B = ["a", "b", "c"].map((n) => cappedPost(n));
    const board = { posts: B, count: "All 9 posts" };
    const N = (change: (p: CappedPost, i: number) => CappedPost) =>
      [
        cappedPost("z", { title: "A newer post with a longer title" }),
        B[0],
        B[1],
      ].map(change);
    const lines = (posts: CappedPost[]) =>
      cappedLines(browser, board, { posts, count: "All 10 posts" });
    // Colour: the second row's date.
    expect
      .soft(await lines(N((p, i) => (i === 1 ? { ...p, d: "color:#a00" } : p))))
      .toEqual(PLANT_COLOUR);
    // Size: the first row's title.
    expect
      .soft(
        await lines(N((p, i) => (i === 0 ? { ...p, a: "font-size:20px" } : p)))
      )
      .toEqual(PLANT_SIZE);
    // Spacing: the second row's own padding.
    expect
      .soft(
        await lines(
          N((p, i) => (i === 1 ? { ...p, li: "padding-top:24px" } : p))
        )
      )
      .toEqual(PLANT_SPACING);
    // Spacing inside a title: wider than its text.
    expect
      .soft(
        await lines(
          N((p, i) => (i === 2 ? { ...p, a: "padding-right:12px" } : p))
        )
      )
      .toEqual(PLANT_PADDING);
  });

  test("a rows-capped row reports a row more or less", async ({ browser }) => {
    chromiumOnly();
    test.setTimeout(5 * 60_000);
    const B = ["a", "b", "c"].map((n) => cappedPost(n));
    const board = { posts: B, count: "All 9 posts" };
    const four = [cappedPost("z"), ...B];
    expect
      .soft(
        await cappedLines(browser, board, {
          posts: four,
          count: "All 10 posts",
        })
      )
      .toEqual(PLANT_FOURTH);
    expect
      .soft(
        await cappedLines(browser, board, {
          posts: B.slice(0, 2),
          count: "All 9 posts",
        })
      )
      .toEqual(PLANT_SECOND);
  });

  test("a rows-capped panel shows its newest posts and their real count", () => {
    const board = { rows: 3, count: "All 9 posts" };
    const newest = [..."zabcdefghi"].map((n) => `/blog/${n}`);
    const shown = newest.slice(0, 3);
    expect
      .soft(cappedContent(shown, "All 10 posts", board, newest))
      .toEqual([]);
    // Wrong order, and a stale list missing the newest post.
    expect
      .soft(
        cappedContent(
          ["/blog/a", "/blog/z", "/blog/b"],
          "All 10 posts",
          board,
          newest
        )
      )
      .toEqual([
        "rows: expected /blog/z, /blog/a, /blog/b, got /blog/a, /blog/z, /blog/b",
      ]);
    expect
      .soft(
        cappedContent(
          ["/blog/a", "/blog/b", "/blog/c"],
          "All 10 posts",
          board,
          newest
        )
      )
      .toEqual([
        "rows: expected /blog/z, /blog/a, /blog/b, got /blog/a, /blog/b, /blog/c",
      ]);
    // A wrong N: the board's, or one off.
    expect
      .soft(cappedContent(shown, "All 9 posts", board, newest))
      .toEqual(['count: expected "All 10 posts", got "All 9 posts"']);
    expect
      .soft(cappedContent(shown, "All 11 posts", board, newest))
      .toEqual(['count: expected "All 10 posts", got "All 11 posts"']);
    // Fewer posts than the board draws: all of them.
    expect
      .soft(
        cappedContent(
          newest.slice(0, 2),
          "All 2 posts",
          board,
          newest.slice(0, 2)
        )
      )
      .toEqual([]);
    // A board label without exactly one number.
    expect
      .soft(
        cappedContent(
          shown,
          "All 10 posts",
          { rows: 3, count: "All posts" },
          newest
        )
      )
      .toEqual(['board count: expected one number in "All posts"']);
  });

  test("a rows-capped count may change only its number", async ({
    browser,
  }) => {
    chromiumOnly();
    test.setTimeout(5 * 60_000);
    const B = ["a", "b", "c"].map((n) => cappedPost(n));
    const board = { posts: B, count: "All 9 posts" };
    const N = [cappedPost("z"), B[0], B[1]];
    const site = (count: string, css = "") =>
      cappedLines(browser, board, { posts: N, count, css });
    expect.soft(await site("All 10 articles")).toEqual(PLANT_LABEL_WORD);
    expect.soft(await site("Every 10 posts")).toEqual(PLANT_LABEL_LEAD);
    expect.soft(await site("All 10 posts.")).toEqual(PLANT_LABEL_STOP);
    // Its geometry follows its text only: padding is not the label's width.
    expect
      .soft(await site("All 10 posts", ".h a{padding-left:6px}"))
      .toEqual(PLANT_LABEL_PADDING);
    // Its look is compared as ever.
    expect
      .soft(await site("All 10 posts", ".h a{letter-spacing:0.05em}"))
      .toEqual(PLANT_LABEL_TRACKING);
    expect
      .soft(await site("All 10 posts", ".h a{color:#a00}"))
      .toEqual(PLANT_LABEL_COLOUR);
  });

  test("a rows-capped row leaves every other difference reported", async ({
    browser,
  }) => {
    chromiumOnly();
    test.setTimeout(5 * 60_000);
    const B = ["a", "b", "c"].map((n) => cappedPost(n));
    const board = { posts: B, count: "All 9 posts" };
    const N = [cappedPost("z"), B[0], B[1]];
    const site = (css: string) =>
      cappedLines(browser, board, { posts: N, count: "All 10 posts", css });
    // The next section, which no row names.
    expect.soft(await site("#n h2{color:#a00}")).toEqual(PLANT_NEXT);
    // The panel's heading, outside its rows.
    expect.soft(await site("#s h1{color:#a00}")).toEqual(PLANT_HEADING);
    // The space between the heading line and the list.
    expect.soft(await site("ol{margin-top:24px}")).toEqual(PLANT_GAP);
  });

  test("a rows-capped row reports the Sol audit's four looser cases", async ({
    browser,
  }) => {
    chromiumOnly();
    test.setTimeout(5 * 60_000);
    const B = ["a", "b", "c"].map((n) => cappedPost(n));
    const board = { posts: B, count: "All 9 posts" };
    const N = (change: (p: CappedPost, i: number) => CappedPost = (p) => p) =>
      [cappedPost("z"), B[0], B[1]].map(change);
    const lines = (
      posts: CappedPost[],
      css = "",
      count = "All 10 posts",
      boardCss = ""
    ) =>
      cappedLines(browser, { ...board, css: boardCss }, { posts, count, css });
    // Clean, each shape of the plants below with nothing planted.
    expect.soft(await lines(N())).toEqual([]);
    // 1. A row's own box, borders and paint.
    expect
      .soft(
        await lines(
          N((p, i) =>
            i === 0 ? { ...p, li: "margin-top:-8px;padding-top:24px" } : p
          )
        )
      )
      .toEqual(PLANT_ROW_EDGE);
    expect
      .soft(await lines(N(), "li{border-top-width:0 !important}"))
      .toEqual(PLANT_ROW_RULE);
    expect
      .soft(await lines(N(), "li{border-top-color:transparent !important}"))
      .toEqual(PLANT_ROW_RULE_COLOUR);
    expect
      .soft(await lines(N(), "li{background:#eee}"))
      .toEqual(PLANT_ROW_PAINT);
    // 2. A title's word spacing, and a date sliding in its cell.
    expect
      .soft(
        await lines(
          N((p, i) => (i === 0 ? { ...p, a: "word-spacing:4px" } : p))
        )
      )
      .toEqual(PLANT_WORD_SPACING);
    expect
      .soft(
        await lines(
          N((p, i) => (i === 1 ? { ...p, d: "text-align:right" } : p))
        )
      )
      .toEqual(PLANT_DATE_SLIDE);
    // 3. Extra visible copy in a row, beside the date and title.
    expect
      .soft(
        await lines(
          N((p, i) =>
            i === 1
              ? {
                  ...p,
                  li: "position:relative",
                  x: '<span style="position:absolute;right:0;top:0">Sponsored</span>',
                }
              : p
          )
        )
      )
      .toEqual(PLANT_EXTRA_COPY);
    // 4. The count's padding, within the width tolerance, and the next key's
    // movement past the text's delta.
    expect
      .soft(await lines(N(), ".h a{padding-right:1.5px}"))
      .toEqual(PLANT_COUNT_PADDING);
    const after = ".h{justify-content:flex-start}.h a{order:-1}";
    expect.soft(await lines(N(), after, "All 10 posts", after)).toEqual([]);
    expect
      .soft(
        await lines(
          N(),
          `${after}.h a{padding-right:1.5px}`,
          "All 10 posts",
          after
        )
      )
      .toEqual(PLANT_COUNT_PADDING_AFTER);
    expect
      .soft(
        await lines(
          N(),
          `${after}#s h1{position:relative;left:3px}`,
          "All 10 posts",
          after
        )
      )
      .toEqual(PLANT_HEADING_PAST_COUNT);
  });

  test("a rows-capped row reports the recheck's five looser cases", async ({
    browser,
  }) => {
    chromiumOnly();
    test.setTimeout(5 * 60_000);
    const B = ["a", "b", "c"].map((n) => cappedPost(n));
    const board = { posts: B, count: "All 9 posts" };
    const N = (change: (p: CappedPost, i: number) => CappedPost = (p) => p) =>
      [cappedPost("z"), B[0], B[1]].map(change);
    const lines = (
      posts: CappedPost[],
      css = "",
      count = "All 10 posts",
      boardCss = ""
    ) =>
      cappedLines(browser, { ...board, css: boardCss }, { posts, count, css });
    // 1. The board's border sides, widths and colour, from the recorded token.
    expect
      .soft(
        await lines(
          N(),
          "li{border-top:0 !important;border-bottom:1px solid #ccc !important}"
        )
      )
      .toEqual(PLANT_ROW_BORDER_SIDE);
    expect
      .soft(await lines(N(), "li{border-top-color:#a00 !important}"))
      .toEqual(PLANT_ROW_BORDER_COLOUR);
    // 2. Rows with a gap between them match rows with that gap.
    const gap = "li + li{margin-top:8px}";
    expect.soft(await lines(N(), gap, "All 10 posts", gap)).toEqual([]);
    // 3. Text moving inside its key: a date lifted, a title's shadow.
    expect
      .soft(
        await lines(
          N((p, i) => (i === 1 ? { ...p, ds: "position:relative;top:5px" } : p))
        )
      )
      .toEqual(PLANT_DATE_LIFT);
    expect
      .soft(
        await lines(
          N((p, i) => (i === 0 ? { ...p, a: "text-shadow:1px 1px #000" } : p))
        )
      )
      .toEqual(PLANT_TITLE_SHADOW);
    // 4. A title that is a word of the date is its own; copy in a boxless
    // wrapper in a row is kept.
    expect
      .soft(
        await lines(
          N((p, i) =>
            i === 0 ? { ...p, title: "Nov", date: "9 Nov 2026" } : p
          )
        )
      )
      .toEqual([]);
    expect
      .soft(
        await lines(
          N((p, i) =>
            i === 1
              ? {
                  ...p,
                  li: "position:relative",
                  x: '<span style="display:contents"><span style="position:absolute;right:0;top:0">Sponsored</span></span>',
                }
              : p
          )
        )
      )
      .toEqual(PLANT_EXTRA_COPY_BOXLESS);
    // 5. The count's look when its number is the board's, glyph widths
    // beside a padded child, and one tolerance for a key after the count.
    expect
      .soft(await lines(N(), ".h a{padding-right:1.5px}", "All 9 posts"))
      .toEqual(PLANT_COUNT_SAME_PADDING);
    expect
      .soft(
        await lines(
          N(),
          "",
          'All <span style="padding-right:6px">10</span> posts'
        )
      )
      .toEqual(PLANT_COUNT_SPAN_PADDING);
    const after = ".h{justify-content:flex-start}.h a{order:-1}";
    expect
      .soft(
        await lines(
          N(),
          `${after}.h{padding-left:1.9px}#s h1{position:relative;left:2px}`,
          "All 10 posts",
          after
        )
      )
      .toEqual(PLANT_COUNT_STACK);
  });

  test("D18 stays as it was beside rows-capped", async ({ browser }) => {
    chromiumOnly();
    test.setTimeout(5 * 60_000);
    // A case panel under a plain rows row: the board's rows are no
    // template (no sc-for), so D18's rules refuse it.
    const B = ["a", "b", "c"].map((n) => cappedPost(n));
    expect(
      await cappedLines(
        browser,
        { posts: B, count: "All 9 posts" },
        { posts: [cappedPost("z"), B[0], B[1]], count: "All 10 posts" },
        { rows: [{ ...CAPPED_ROW, property: "rows" }] }
      )
    ).toEqual(PLANT_D18_PANEL);
    // A blog list under D18's rules, extra row planted: reported as before.
    const L = ["a", "b", "c"].map((n) => listPost(n));
    expect(
      await listLines(
        browser,
        { posts: L, count: "3 posts" },
        {
          posts: [listPost("x", { h2: "font-size:28px" }), ...L],
          count: "4 posts",
        }
      )
    ).toEqual(PLANT_D18_LIST);
  });

  test("a rows-omitted row drops the board's marked rows", async ({
    browser,
  }) => {
    chromiumOnly();
    test.setTimeout(5 * 60_000);
    // AC1: section `n` draws its rows in the same markup, a marked one among
    // them; the row (signed for `s`) leaves it in place on both sides.
    const signed = await omitLines(
      browser,
      { projects: OMIT_BOARD },
      { projects: OMIT_REAL }
    );
    expect(signed.omitted).toEqual([
      "s Project X",
      "s Project Y",
      "s Project Z",
    ]);
    // The kept rows close up as the site's do: the rest of the section, row
    // by row, and the gap line to `n` all match.
    expect(signed.lines).toEqual([]);
    // The capture records the row (its section's element and the signed
    // line with it), the list its rows were in and what it left out.
    expect(signed.recorded).toEqual([
      {
        id: "O1",
        section: "s",
        root: "#s",
        selector: "ol > li",
        marker: "sample",
        register: registerHash(OMIT_ROW),
        lists: ["ol:nth-child(3)"],
        rows: ["/work/x", "/work/y", "/work/z"],
      },
    ]);
    // Unsigned, the same pages fail, and nothing is left out or recorded.
    const unsigned = await omitLines(
      browser,
      { projects: OMIT_BOARD },
      { projects: OMIT_REAL },
      { rows: [] }
    );
    expect(unsigned.omitted).toEqual([]);
    expect(unsigned.recorded).toBeUndefined();
    expect(unsigned.lines.length).toBeGreaterThan(0);
    // The board's data, parsed from its script: a row's case-study link
    // (trailing slash) and its name link name one entry; a credit link
    // names none.
    const html = omitHtml(OMIT_BOARD, { count: "6 projects" });
    expect(boardMarks(html, "sample")).toEqual({
      "/work/a": false,
      "/work/x": true,
      "/work/b": false,
      "/work/y": true,
      "/work/z": true,
      "/work/c": false,
      "/work/w": true,
      "/work/v": false,
    });
    // What regen hands the capture: the row selector, scoped in the page to
    // `s` and kept out of `n`, with the board's data added.
    expect(
      markRows(rowsOmittedFor([OMIT_ROW], OMIT_ROWS, OMIT_WHERE), html)
    ).toEqual([
      {
        selector: "ol > li",
        mode: "rows-omitted",
        id: "O1",
        section: "s",
        root: "#s",
        others: [{ id: "n", board: "#n" }],
        tracked: [],
        marker: "sample",
        credits: ["/seth", "/christine"],
        register: registerHash(OMIT_ROW),
        marks: boardMarks(html, "sample"),
      },
    ]);
  });

  test("a rows-omitted row applies only where it is signed", async ({
    browser,
  }) => {
    chromiumOnly();
    test.setTimeout(5 * 60_000);
    const omits = (h: Hide[]) => h.filter((x) => x.mode === "rows-omitted");
    const at = (where: Partial<Where>, section = "s", rows = [OMIT_ROW]) =>
      omits(
        rowsOmittedFor(
          activeDeviations(rows, []),
          OMIT_ROWS.filter((r) => r.id === section),
          { ...OMIT_WHERE, ...where }
        )
      ).length;
    // AC2: in force only in the section, state, width and theme it names.
    expect(at({})).toBe(1);
    expect(at({}, "n")).toBe(0);
    expect(at({ state: "default-rm" })).toBe(0);
    expect(at({ state: "filter-x" })).toBe(0);
    expect(at({ width: "390" })).toBe(0);
    expect(at({ theme: "dark" })).toBe(0);
    // Every value listed counts.
    const wide = {
      ...OMIT_ROW,
      state: ["default", "default-rm", "filter-x"],
      width: ["1440", "390"],
      theme: ["light", "dark"],
    };
    for (const where of [
      { state: "default-rm" },
      { state: "filter-x" },
      { width: "390" },
      { theme: "dark" },
    ])
      expect(at(where, "s", [wide]), JSON.stringify(where)).toBe(1);
    // Unsigned, or signed in any other form, it applies nowhere.
    for (const accepted of [
      "",
      "owner",
      "owner, 2026-02-30",
      "Owner, 2026-12-07",
    ])
      expect(at({}, "s", [{ ...OMIT_ROW, accepted }]), accepted).toBe(0);
    // Expired: its ticket in merged.json.
    const expiring = { ...OMIT_ROW, expires: "PRV-9" };
    expect(
      omits(
        rowsOmittedFor(
          activeDeviations([expiring], ["PRV-9"]),
          OMIT_ROWS,
          OMIT_WHERE
        )
      )
    ).toEqual([]);
    // Regen's plan: the capture the row names leaves the rows out, and no
    // other does.
    const bt = boardThemes(OMIT_SECTIONS, "omit.dc.html", "1440").find(
      (b) => b.theme === "light"
    )!;
    const plans = plannedCaptures(OMIT_SECTIONS, bt, {
      deviations: [OMIT_ROW],
      merged: [],
    });
    expect(plans.filter((p) => omits(p.hide).length).map((p) => p.key)).toEqual(
      ["light/default"]
    );
    const dark = boardThemes(OMIT_SECTIONS, "omit.dc.html", "1440").find(
      (b) => b.theme === "dark"
    )!;
    expect(
      plannedCaptures(OMIT_SECTIONS, dark, {
        deviations: [OMIT_ROW],
        merged: [],
      }).filter((p) => omits(p.hide).length)
    ).toEqual([]);
    for (const register of [
      { deviations: [{ ...OMIT_ROW, accepted: "" }], merged: [] },
      { deviations: [expiring], merged: ["PRV-9"] },
    ])
      expect(
        plannedCaptures(OMIT_SECTIONS, bt, register).filter(
          (p) => omits(p.hide).length
        ),
        JSON.stringify(register)
      ).toEqual([]);
    // An unmerged expiry is one of regen's expiry stages, as a later row's
    // is: here the stages need one reference drawn two ways, and the plan
    // stops, as it does for an omitting copy row.
    expect(expiringTickets({ deviations: [expiring], merged: [] })).toEqual([
      "PRV-9",
    ]);
    expect(() =>
      plannedCaptures(OMIT_SECTIONS, bt, { deviations: [expiring], merged: [] })
    ).toThrow(/need different references/);
    // Only a signed, readable row's expiry is staged: unsigned or malformed
    // rows, however many, add no stage, so they cannot crowd out the stages
    // that are checked.
    const many = (n: number, d: Partial<Deviation>) =>
      Array.from({ length: n }, (_, i) => ({
        ...OMIT_ROW,
        id: `E${i}`,
        expires: `PRV-${100 + i}`,
        ...d,
      }));
    const idle = {
      deviations: [
        ...many(31, { accepted: "" }),
        ...many(31, { board: "`li` where `sample` is true" }),
      ],
      merged: [],
    };
    expect(expiringTickets(idle)).toEqual([]);
    expect(expiryStages(idle)).toEqual([[]]);
    // More expiring tickets than regen stages stop the plan rather than go
    // unstaged.
    expect(expiryStages({ deviations: many(12, {}), merged: [] })).toHaveLength(
      4096
    );
    expect(() =>
      expiryStages({ deviations: many(13, {}), merged: [] })
    ).toThrow(/13 unmerged tickets expire rows .*: regen stages at most 12/);
    expect(() =>
      plannedCaptures(OMIT_SECTIONS, bt, {
        deviations: many(31, {}),
        merged: [],
      })
    ).toThrow(/31 unmerged tickets/);
    // The pages: an expired row leaves nothing out, and the list fails.
    const expired = await omitLines(
      browser,
      { projects: OMIT_BOARD },
      { projects: OMIT_REAL },
      { rows: [expiring], merged: ["PRV-9"] }
    );
    expect(expired.omitted).toEqual([]);
    expect(expired.lines.length).toBeGreaterThan(0);
    // A row signed for another theme leaves nothing out of this capture.
    const elsewhere = await omitLines(
      browser,
      { projects: OMIT_BOARD },
      { projects: OMIT_REAL },
      { where: { ...OMIT_WHERE, theme: "dark" } }
    );
    expect(elsewhere.omitted).toEqual([]);
    expect(elsewhere.lines.length).toBeGreaterThan(0);
    // AC5: on PRV-43's own PR, the committed register signs no
    // rows-omitted row, so no committed board's plan leaves a row out.
    // Later PRs sign such rows (D29, D30), so the check is PRV-43's alone.
    if (onPrv43(prRange())) {
      const real = loadBoards(BOARDS);
      let planned = 0;
      for (const [board, pin] of Object.entries(real.manifest.boards))
        for (const b of boardThemes(real.sections, board, pin.width))
          for (const p of plannedCaptures(real.sections, b, real)) {
            planned++;
            expect(omits(p.hide), `${board} ${p.key}`).toEqual([]);
          }
      expect(planned).toBeGreaterThan(0);
    }
  });

  test("a rows-omitted row cannot hide a real difference", async ({
    browser,
  }) => {
    chromiumOnly();
    test.setTimeout(5 * 60_000);
    // AC3: a kept row that differs on the site still fails, and only it.
    const moved = await omitLines(
      browser,
      { projects: OMIT_BOARD },
      {
        projects: OMIT_REAL.map((p) =>
          p.slug === "b" ? { ...p, li: "padding-top:28px" } : p
        ),
      }
    );
    expect(moved.omitted).toEqual([
      "s Project X",
      "s Project Y",
      "s Project Z",
    ]);
    expect(moved.lines.length).toBeGreaterThan(0);
    expect(moved.lines).toContainEqual(
      expect.stringMatching(/^s \[default, 1440, light\] key heading:2 y: /)
    );
    const retitled = await omitLines(
      browser,
      { projects: OMIT_BOARD },
      {
        projects: OMIT_REAL.map((p) =>
          p.slug === "c" ? { ...p, status: "In QA" } : p
        ),
      }
    );
    expect(retitled.lines).toContainEqual(
      expect.stringMatching(/^s \[default, 1440, light\] copy: /)
    );
    // A row its entry does not mark stays, though the selector matches it:
    // the site without it fails.
    const unmarked = OMIT_BOARD.map((p) =>
      p.slug === "b" ? { ...p, sample: false } : p
    );
    const kept = await omitLines(
      browser,
      { projects: unmarked },
      { projects: OMIT_REAL.filter((p) => p.slug !== "b") }
    );
    expect(kept.omitted).toEqual(["s Project X", "s Project Y", "s Project Z"]);
    expect(kept.lines.length).toBeGreaterThan(0);
    // Regen stops, naming the row, wherever a match is not one of the
    // section's repeated project rows bound to one entry of the board's
    // data, or the data is not read as data.
    const stops = async (
      board: Parameters<typeof omitLines>[1],
      rows = [OMIT_ROW]
    ) => {
      try {
        await omitLines(browser, board, { projects: OMIT_REAL }, { rows });
        return "regenerated";
      } catch (e) {
        return (e as Error).message;
      }
    };
    const withRow = (board: string) => [{ ...OMIT_ROW, board }];
    const swap = (slug: string, more: Partial<OmitProject>) =>
      OMIT_BOARD.map((p) => (p.slug === slug ? { ...p, ...more } : p));
    // A wrapper: the list itself, whose section also holds the heading.
    expect(
      await stops(
        { projects: OMIT_BOARD },
        withRow("`section > ol` where `sample` is true")
      )
    ).toMatch(
      /rows-omitted O1: section > ol matches a row whose list also holds a h1 that is not one of its rows/
    );
    // A part of a row: its heading.
    expect(
      await stops(
        { projects: OMIT_BOARD },
        withRow("`li > h2` where `sample` is true")
      )
    ).toMatch(
      /rows-omitted O1: li > h2 matches a row whose list also holds a p that is not one of its rows/
    );
    // A list item that is not a project: it names no entry.
    expect(
      await stops({
        projects: OMIT_BOARD,
        list: '<li class="promo"><p>Hire us</p><a href="/contact">Write to us</a></li>',
      })
    ).toMatch(
      /rows-omitted O1: ol > li matches a row whose links name no entry of the board's data, not one entry/
    );
    // A row that links to two entries.
    expect(
      await stops({
        projects: swap("a", { extra: '<a href="/work/x">X</a>' }),
      })
    ).toMatch(
      /rows-omitted O1: ol > li matches a row whose links name \/work\/a, \/work\/x of the board's data, not one entry/
    );
    // Two rows that name one entry.
    expect(
      await stops({
        projects: [...OMIT_BOARD, omitProject("x", true)],
        data: [...OMIT_BOARD, ...OMIT_NEXT],
      })
    ).toMatch(/rows-omitted O1: ol > li matches two rows that name \/work\/x/);
    // A tracked section inside the signed one: its rows are its own.
    expect(await stops({ projects: OMIT_BOARD, nested: true })).toMatch(
      /rows-omitted O1: ol > li matches a row inside n, another section/
    );
    // A match that holds a tracked section (the audit's case): `section >
    // div` matches the two wrappers that are all the section holds, each
    // naming one entry, and the marked one also holds section `n`.
    const wrapperHtml =
      '<section id="s"><div><h2><a href="/work/x">Project X</a></h2>' +
      '<section id="n"><h2>More</h2><p>Another list</p></section></div>' +
      '<div><h2><a href="/work/a">Project A</a></h2></div></section>' +
      omitData([omitProject("x", true), omitProject("a", false)]);
    const wrapper = {
      ...OMIT_ROW,
      board: "`section > div` where `sample` is true",
    };
    await expect(
      omitCapture(
        browser,
        wrapperHtml,
        "board",
        markRows(rowsOmittedFor([wrapper], OMIT_ROWS, OMIT_WHERE), wrapperHtml)
      )
    ).rejects.toThrow(
      /rows-omitted O1: section > div matches a row that holds n, another section/
    );
    // A match that holds an element the harness tracks: a key of `s`.
    const keyed = OMIT_ROWS.map((r) =>
      r.id === "s"
        ? { ...r, keys: { lead: { board: ".lead", site: ".lead" } } }
        : r
    );
    const keyHtml = omitHtml(swap("x", { extra: '<p class="lead">Lead</p>' }), {
      count: "6 projects",
    });
    await expect(
      omitCapture(
        browser,
        keyHtml,
        "board",
        markRows(rowsOmittedFor([OMIT_ROW], keyed, OMIT_WHERE), keyHtml)
      )
    ).rejects.toThrow(
      /rows-omitted O1: ol > li matches a row that holds key lead of s/
    );
    // A row with a link that is neither its entry nor a credit: content
    // that is not the project's.
    expect(
      await stops({
        projects: swap("x", { extra: '<a href="/contact">Write to us</a>' }),
      })
    ).toMatch(
      /rows-omitted O1: ol > li matches a row with a link to \/contact, which names neither its entry \/work\/x nor a credit/
    );
    // The selector matches no row.
    expect(
      await stops(
        { projects: OMIT_BOARD },
        withRow("`ol > li.none` where `sample` is true")
      )
    ).toMatch(/rows-omitted O1: ol > li\.none matches no row in s/);
    // The data: an entry without the marker, or with anything but the
    // boolean true or false.
    expect(
      await stops({
        projects: OMIT_BOARD,
        data: [...swap("a", { sample: null }), ...OMIT_NEXT],
      })
    ).toMatch(
      /rows-omitted O1: projects\[0\] \(\/work\/a\) gives sample nothing, not true or false/
    );
    // The board's scripts are parsed, not scanned (the audit's cases): a
    // declaration in a comment or a string declares nothing, and an array
    // changed on its way into the declaration, or after it, is not read.
    const marked = '[{"href": "/work/a", "sample": true}]';
    const read = (js: string) => {
      try {
        return JSON.stringify(
          boardMarks(
            `<script type="text/x-dc" data-dc-script>${js}</script>`,
            "sample"
          )
        );
      } catch (e) {
        return (e as Error).message;
      }
    };
    expect(read(`const projects = ${marked};`)).toBe('{"/work/a":true}');
    const none = "the board's scripts declare projects 0 times, not once";
    const changed = "the board's scripts change projects after declaring it: ";
    for (const [js, why] of [
      [`// const projects = ${marked};`, none],
      [`/* const projects = ${marked}; */`, none],
      [`const note = 'const projects = ${marked}';`, none],
      [`const note = \`const projects = ${marked}\`;`, none],
      [
        `const projects = ${marked}.map((p) => ({ ...p, sample: false }));`,
        "the board's projects is CallExpression, not a bare array literal",
      ],
      [
        `let projects = ${marked};\nprojects = projects.map((p) => ({ ...p, sample: false }));`,
        `${changed}an assignment (projects = projects.map((p) => ({ ...p, sample: false })))`,
      ],
      [
        `const projects = ${marked};\nprojects[0].sample = false;`,
        `${changed}an assignment (projects[0].sample = false)`,
      ],
      [
        `const projects = ${marked};\nprojects.splice(0, 1, { href: "/work/a", sample: false });`,
        `${changed}a call to splice`,
      ],
      [
        `const projects = [...${marked}];`,
        "projects[0] is not an object literal",
      ],
      [
        `const projects = [{ "href": "/work/a", ...{ "sample": false } }];`,
        "projects[0] has a property that is not a plain key: value",
      ],
      [
        `const projects = [{ "href": "/work/a", ["sample"]: true }];`,
        "projects[0] has a property that is not a plain key: value",
      ],
      [
        `const projects = [{ "href": "/work/a", "sample": true, "sample": false }];`,
        "projects[0] gives sample twice or as a prototype",
      ],
      [
        `const projects = [{ "href": "/work/a", "sample": !0 }];`,
        "projects[0].sample is PrefixUnaryExpression, not a literal value",
      ],
      [
        `const projects = ${marked}; function f(projects) {}`,
        "the board's scripts declare projects 2 times, not once",
      ],
    ] as [string, string][])
      expect.soft(read(js), js).toBe(why);
    const script = (entries: string) =>
      `<script type="text/x-dc" data-dc-script>const projects = [${entries}];</script>`;
    const entries = (sample: string) =>
      [...OMIT_BOARD, ...OMIT_NEXT]
        .map(
          (p) =>
            `{"href": "/work/${p.slug}", "sample": ${
              p.slug === "a" ? sample : String(p.sample)
            }}`
        )
        .join(", ");
    expect(
      await stops({ projects: OMIT_BOARD, script: script(entries('"true"')) })
    ).toMatch(
      /rows-omitted O1: projects\[0\] \(\/work\/a\) gives sample "true", not true or false/
    );
    expect(
      await stops({
        projects: OMIT_BOARD,
        script: script(entries("true && false")),
      })
    ).toMatch(
      /rows-omitted O1: projects\[0\]\.sample is BinaryExpression, not a literal value/
    );
    // Two entries that name one path, whatever their markers.
    for (const sample of [false, true])
      expect(
        await stops({
          projects: OMIT_BOARD,
          data: [...OMIT_BOARD, ...OMIT_NEXT, omitProject("a", sample)],
        }),
        String(sample)
      ).toMatch(
        /rows-omitted O1: projects\[0\] and projects\[8\] both name \/work\/a/
      );
    // Markup that only looks like data is not read: a commented-out script
    // marks nothing, and a board with no data stops.
    const real = omitData([...OMIT_BOARD, ...OMIT_NEXT]);
    expect(
      boardMarks(
        omitHtml(OMIT_BOARD, {
          count: "6 projects",
          script: `<!-- ${script('{"href": "/work/a", "sample": true}')} -->${real}`,
        }),
        "sample"
      )["/work/a"]
    ).toBe(false);
    expect(
      await stops({
        projects: OMIT_BOARD,
        script: `<!-- ${script('{"href": "/work/a", "sample": true}')} -->`,
      })
    ).toMatch(
      /rows-omitted O1: the board's scripts declare projects 0 times, not once/
    );
    // The board's data unread: nothing is left out unseen.
    const html = omitHtml(OMIT_BOARD, { count: "6 projects" });
    await expect(
      omitCapture(
        browser,
        html,
        "board",
        rowsOmittedFor([OMIT_ROW], OMIT_ROWS, OMIT_WHERE)
      )
    ).rejects.toThrow(/rows-omitted O1: no data from the board's markup/);
    // A section whose board element is not one element.
    const [entry] = markRows(
      rowsOmittedFor([OMIT_ROW], OMIT_ROWS, OMIT_WHERE),
      html
    );
    await expect(
      omitCapture(browser, html, "board", [{ ...entry, root: "section" }])
    ).rejects.toThrow(
      /rows-omitted O1: section \(s\) matches 2 elements, not one/
    );
    // A selector whose list reaches above the section's own element.
    await expect(
      omitCapture(browser, html, "board", [
        { ...entry, root: "#s > ol", selector: "section > ol > li" },
      ])
    ).rejects.toThrow(
      /rows-omitted O1: section > ol > li matches a row whose list is not inside s/
    );
  });

  test("a malformed rows-omitted row is rejected", async ({ browser }) => {
    chromiumOnly();
    test.setTimeout(10 * 60_000);
    // AC4: each malformed form, with its reason; the readable row has none.
    const steps = (sel: string, step: string) =>
      `selector ${sel} has a step ${step} that is not an element name, id, class or attribute test`;
    const forms: [Partial<Deviation>, string | null][] = [
      [{}, null],
      [
        { board: '`ol.list > li[data-kind="live"]` where `sample` is true' },
        null,
      ],
      [{ board: "`` where `sample` is true" }, "no selector"],
      [{ board: "`  ` where `sample` is true" }, "no selector"],
      [
        { board: "`ol > li` where `featured` is true" },
        "unknown marker featured",
      ],
      [{ board: "`ol > li` where `` is true" }, "unknown marker ``"],
      [{ board: "ol > li" }, "board ol > li is not of that form"],
      [
        { board: "`ol > li` where `sample`" },
        "board `ol > li` where `sample` is not of that form",
      ],
      [{ built: "" }, "built ``, not absent"],
      [{ built: "ol > li" }, "built ol > li, not absent"],
      // Selectors that could reach past their section, or past a row.
      [
        { board: "`li` where `sample` is true" },
        "selector li names no list: it must read <list> > <row>",
      ],
      [
        { board: "`#s li` where `sample` is true" },
        "selector #s li names no list: it must read <list> > <row>",
      ],
      [
        { board: "`ol > li) , (#n li` where `sample` is true" },
        steps("ol > li) , (#n li", "li) , (#n li"),
      ],
      [
        { board: "`ol > li, #n > li` where `sample` is true" },
        steps("ol > li, #n > li", "li, #n"),
      ],
      [
        { board: "`ol > :is(li, #n li)` where `sample` is true" },
        steps("ol > :is(li, #n li)", ":is(li, #n li)"),
      ],
      [
        { board: "`ol > li:has(a)` where `sample` is true" },
        steps("ol > li:has(a)", "li:has(a)"),
      ],
      [
        { board: "`div ol > li` where `sample` is true" },
        steps("div ol > li", "div ol"),
      ],
      [
        { board: "`ol > li ~ li` where `sample` is true" },
        steps("ol > li ~ li", "li ~ li"),
      ],
      [
        { board: "`ol >  > li` where `sample` is true" },
        steps("ol >  > li", "``"),
      ],
    ];
    for (const [change, why] of forms) {
      const d = { ...OMIT_ROW, ...change };
      expect(rowsOmittedProblem(d), JSON.stringify(change)).toBe(why);
      // A row that cannot be read leaves nothing out.
      expect(
        rowsOmittedFor([d], OMIT_ROWS, OMIT_WHERE).length,
        JSON.stringify(change)
      ).toBe(why ? 0 : 1);
    }
    // The pages: compared as if nothing were signed.
    for (const board of [
      "`ol > li` where `featured` is true",
      "`ol > li) , (#n li` where `sample` is true",
    ]) {
      const pages = await omitLines(
        browser,
        { projects: OMIT_BOARD },
        { projects: OMIT_REAL },
        { rows: [{ ...OMIT_ROW, board }] }
      );
      expect(pages.omitted, board).toEqual([]);
      expect(pages.lines.length, board).toBeGreaterThan(0);
    }
    // The check names the row in each section, state, width and theme it
    // names, and only there: the fixture site's list in every state, width
    // and theme it is checked in.
    const server = await startFixtureServer();
    try {
      const run = async (deviations: Deviation[]) =>
        (
          await checkSite({
            dir: CANVAS,
            baseURL: server.url,
            browser,
            only: { rows: ["fx/list"], rm: false },
            boards: { deviations },
          })
        ).failures
          .map(describeFailure)
          .sort();
      const on = (d: Partial<Deviation>): Deviation => ({
        ...OMIT_ROW,
        id: "O9",
        section: ["fx/list"],
        ...d,
      });
      expect(
        await run([
          on({
            board: "`#list > p` where `featured` is true",
            state: ["default", "filter-live"],
          }),
          on({ id: "O8", board: "`` where `sample` is true", theme: ["dark"] }),
          on({
            id: "O7",
            board: "`p` where `sample` is true",
            width: ["390"],
            state: ["filter-draft"],
          }),
        ])
      ).toEqual(
        [
          `fx/list [default, 1440, light] rows-omitted O9: expected ${ROWS_OMITTED_FORM}, got unknown marker featured`,
          `fx/list [filter-live, 1440, light] rows-omitted O9: expected ${ROWS_OMITTED_FORM}, got unknown marker featured`,
          `fx/list [default, 1440, dark] rows-omitted O8: expected ${ROWS_OMITTED_FORM}, got no selector`,
          `fx/list [filter-draft, 390, light] rows-omitted O7: expected ${ROWS_OMITTED_FORM}, got selector p names no list: it must read <list> > <row>`,
        ].sort()
      );
      // Elsewhere, unsigned, or in another section: nothing is named.
      expect(
        await run([
          on({ board: "ol", state: ["filter-qa"] }),
          on({ id: "O8", board: "ol", accepted: "" }),
          on({
            id: "O7",
            board: "`ol` where `sample` is true",
            section: ["fx/range"],
          }),
        ])
      ).toEqual([]);
    } finally {
      await server.close();
    }
  });

  test("a rows-omitted row goes through regen and the check", async ({
    browser,
  }) => {
    chromiumOnly();
    test.setTimeout(45 * 60_000);
    // AC1–AC3 end to end: a register on a copy of the fixture canvas signs
    // a rows-omitted row for one list, in the light theme only, at both
    // widths; boards:regen renders the boards in every state, theme and
    // motion setting the rows have; the check compares the fixture site,
    // which ships the real rows.
    const server = await startFixtureServer();
    const dir = tmp("fidelity-prv43-");
    const work = path.join(dir, "canvas");
    try {
      cpSync(CANVAS, work, { recursive: true });
      const data = omitData(
        [...FX_OMIT, ...FX_OMIT_NEXT].map((p) => omitProject(p.slug, p.sample))
      );
      const withOmit = (from: string) =>
        readFileSync(path.join(CANVAS, from), "utf8")
          .replace("</head>", `<style>${FX_OMIT_CSS}</style>\n</head>`)
          .replace(
            '<section id="holly"',
            `${fxOmitSections(FX_OMIT, FX_OMIT_NEXT)}  <section id="holly"`
          )
          .replace(
            '<script src="./support.js">',
            `${data}\n<script src="./support.js">`
          );
      const manifestFile = path.join(work, "manifest.json");
      const manifest = readJson<Manifest>(manifestFile);
      const boardFiles: Record<string, string> = {};
      for (const [file, from] of [
        [FX_OMIT_BOARD, "fx-desktop.dc.html"],
        [FX_OMIT_PHONE, "fx-phone.dc.html"],
      ]) {
        boardFiles[file] = withOmit(from);
        writeFileSync(path.join(work, file), boardFiles[file]);
        manifest.boards[file] = {
          ...manifest.boards[from],
          sha256: sha256(boardFiles[file]),
        };
      }
      writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
      const sectionsFile = path.join(work, "sections.json");
      const sections = readJson<Sections>(sectionsFile);
      sections.rows.push(...FX_OMIT_ROWS);
      writeFileSync(sectionsFile, `${JSON.stringify(sections, null, 2)}\n`);
      const registerFile = path.join(work, "deviations.md");
      const register = readFileSync(registerFile, "utf8").trimEnd();
      writeFileSync(
        registerFile,
        `${register}\n${registerLine(FX_OMIT_ROW)}\n`
      );
      expect(loadBoards(work).deviations.at(-1)).toEqual(FX_OMIT_ROW);

      const run = await regen(
        work,
        {
          BOARDS_CACHE: path.join(dir, "cache"),
          BOARDS_RUNTIME_BASE: server.url,
        },
        ["--board", FX_OMIT_BOARD, "--board", FX_OMIT_PHONE]
      );
      expect(run.status, run.stderr).toBe(0);
      // Only the captures the row is signed for leave rows out, at each
      // width, and each records the row, its section's element, the signed
      // line and the rows it left out: in the Live filter the Draft sample
      // is hidden by the board itself, and still bound.
      const hash = registerHash(FX_OMIT_ROW);
      for (const file of [FX_OMIT_BOARD, FX_OMIT_PHONE]) {
        const spec = loadBoards(work).spec.boards[file];
        const recorded = Object.fromEntries(
          Object.entries(spec.captures).map(([key, c]) => [
            key,
            (c.omitted ?? []).map(
              (o) =>
                `${o.id} ${o.section} ${o.root} ${o.register} ${o.lists.join(",")} ${o.rows.join(" ")}`
            ),
          ])
        );
        const light = [
          `O1 fx/omit #omit ${hash} ol:nth-child(2) /work/x /work/y`,
        ];
        expect(recorded, file).toEqual({
          "light/default": light,
          "light/default-rm": light,
          "light/filter-live": light,
          "light/filter-live-rm": light,
          "dark/default": [],
          "dark/default-rm": [],
          "dark/filter-live": [],
          "dark/filter-live-rm": [],
        });
        // The kept rows close up: the light list (and its parent) is two
        // rows shorter than the dark one, which draws every row, and the
        // light list renders the real rows alone.
        const row = (key: string, id: string) => spec.captures[key].rows[id]!;
        for (const id of ["fx/omit", "fx/omit-page"])
          expect(
            row("dark/default", id).box[3],
            `${file} ${id}`
          ).toBeGreaterThan(row("light/default", id).box[3]);
        expect(row("light/default", "fx/omit-next").box[3], file).toBe(
          row("dark/default", "fx/omit-next").box[3]
        );
        const copy = row("light/default", "fx/omit").copy;
        for (const kept of ["Project A", "Project B", "Project C"])
          expect(copy, `${file} ${kept}`).toContain(kept);
        for (const gone of ["Project X", "Project Y"]) {
          expect(copy, `${file} ${gone}`).not.toContain(gone);
          expect(row("dark/default", "fx/omit").copy, file).toContain(gone);
        }
      }
      // Every other board's references are as committed.
      for (const other of Object.keys(loadBoards(CANVAS).spec.boards))
        expect(loadBoards(work).spec.boards[other], other).toEqual(
          loadBoards(CANVAS).spec.boards[other]
        );

      const site = (rows: FxProject[], next: FxProject[], css = "") => ({
        replace: [
          [
            '<section id="holly"',
            `${fxOmitSections(rows, next)}  <section id="holly"`,
          ],
        ] as [string, string][],
        css: FX_OMIT_CSS + css,
      });
      const real = FX_OMIT.filter((p) => !p.sample);
      type Override = Partial<
        Pick<BoardsDir, "deviations" | "merged" | "sections">
      >;
      const check = async (only: Partial<Only>, boards: Override = {}) =>
        (
          await checkSite({
            dir: work,
            baseURL: server.url,
            browser,
            only: {
              rows: ["fx/omit", "fx/omit-next"],
              widths: ["1440"],
              ...only,
            },
            ...(Object.keys(boards).length ? { boards } : {}),
          })
        ).failures.map(describeFailure);
      const omitLinesOf = (lines: string[]) =>
        lines.filter((l) => l.includes("rows-omitted"));
      // AC1: in the light theme, every state and both motion settings, at
      // each width, the site's real rows pass, the next list (its own
      // sample shipped) and the parent with them.
      server.setDrift(site(real, FX_OMIT_NEXT));
      expect(
        await check({
          themes: ["light"],
          widths: ["1440", "390"],
          rows: ["fx/omit-page", "fx/omit", "fx/omit-next"],
        })
      ).toEqual([]);
      // AC2: the dark theme is not signed: its reference draws every row,
      // and the same site fails there, at each width.
      const dark = await check({
        themes: ["dark"],
        widths: ["1440", "390"],
        states: ["default"],
        rm: false,
      });
      for (const width of ["1440", "390"])
        expect(
          dark.some((l) => l.startsWith(`fx/omit [default, ${width}, dark] `)),
          width
        ).toBe(true);
      // AC2: a reference regen reduced fails once the row no longer applies
      // there: unsigned, expired, narrowed or removed, in every section
      // checked from it. The check reads what regen would plan today, not
      // the reduced reference.
      const say = (d: Deviation | null, root = "#omit") =>
        d
          ? `O1 in fx/omit at ${root}, register line ${registerHash(d)}`
          : "no rows-omitted row";
      const stale = (
        state: string,
        want: string,
        had = say(FX_OMIT_ROW),
        rows = ["fx/omit", "fx/omit-next"]
      ) =>
        rows.map(
          (r) =>
            `${r} [${state}, 1440, light] rows-omitted: expected a reference rendered with ${want}, got rendered with ${had} (run boards:regen)`
        );
      const light = { themes: ["light" as Theme], rm: false };
      // A parent-only check (the audit's case): the parent's boxes were
      // measured from the reduced capture, so once its child's row is
      // revoked the parent fails too; with the row signed it passes.
      const parent = { ...light, rows: ["fx/omit-page"], states: ["default"] };
      expect(await check(parent)).toEqual([]);
      expect(omitLinesOf(await check(parent, { deviations: [] }))).toEqual(
        stale("default", say(null), say(FX_OMIT_ROW), ["fx/omit-page"])
      );
      // The section's board element remapped (the audit's case): the same
      // row, selector and marker would leave rows out of another list, so
      // the reference is stale.
      const remapped = {
        ...sections,
        rows: sections.rows.map((r) =>
          r.id === "fx/omit" ? { ...r, board: "#omit-next" } : r
        ),
      };
      expect(
        omitLinesOf(
          await check({ ...light, states: ["default"] }, { sections: remapped })
        )
      ).toEqual(stale("default", say(FX_OMIT_ROW, "#omit-next")));
      expect(
        usesKey([
          {
            id: "O1",
            section: "s",
            root: "#first-list",
            selector: "ol > li",
            marker: "sample",
            register: hash,
          },
        ])
      ).not.toBe(
        usesKey([
          {
            id: "O1",
            section: "s",
            root: "#second-list",
            selector: "ol > li",
            marker: "sample",
            register: hash,
          },
        ])
      );
      for (const [why, boards] of [
        ["unsigned", { deviations: [{ ...FX_OMIT_ROW, accepted: "" }] }],
        [
          "expired",
          {
            deviations: [{ ...FX_OMIT_ROW, expires: "PRV-9" }],
            merged: ["PRV-9"],
          },
        ],
        ["removed", { deviations: [] }],
      ] as [string, Override][])
        expect(omitLinesOf(await check(light, boards)), why).toEqual([
          ...stale("default", say(null)),
          ...stale("filter-live", say(null)),
        ]);
      // Narrowed: where it no longer applies, and where it does, since the
      // reference records the line it was signed under.
      const narrowed = { ...FX_OMIT_ROW, state: ["default", "default-rm"] };
      expect(
        omitLinesOf(await check(light, { deviations: [narrowed] }))
      ).toEqual([
        ...stale("default", say(narrowed)),
        ...stale("filter-live", say(null)),
      ]);
      // A row signed since the reference was made fails until regenerated.
      const since = { ...FX_OMIT_ROW, id: "O2", section: ["fx/omit-next"] };
      expect(
        omitLinesOf(await check(light, { deviations: [FX_OMIT_ROW, since] }))
      ).toEqual(
        ["default", "filter-live"].flatMap((s) =>
          stale(
            s,
            `${say(FX_OMIT_ROW)}; O2 in fx/omit-next at #omit-next, register line ${registerHash(since)}`
          )
        )
      );
      // The rows a reference left out must be rows the board's data marks:
      // data changed under it (its pin aside) fails until regenerated.
      const boardFile = path.join(work, FX_OMIT_BOARD);
      const unmarked = boardFiles[FX_OMIT_BOARD].replace(
        '{"name":"Project X","href":"/work/x","sample":true}',
        '{"name":"Project X","href":"/work/x","sample":false}'
      );
      expect(unmarked).not.toBe(boardFiles[FX_OMIT_BOARD]);
      writeFileSync(boardFile, unmarked);
      try {
        expect(
          omitLinesOf(await check({ ...light, states: ["default"] }))
        ).toEqual(
          ["fx/omit", "fx/omit-next"].map(
            (r) =>
              `${r} [default, 1440, light] rows-omitted: expected O1 leaving out only rows the board's data marks sample, got it left out /work/x (run boards:regen)`
          )
        );
      } finally {
        writeFileSync(boardFile, boardFiles[FX_OMIT_BOARD]);
      }
      // AC3: a kept row that differs still fails, and the next section's gap
      // is still checked: moved down by a margin outside it, its own box
      // unchanged, it fails on the gap after `fx/omit` alone.
      server.setDrift(
        site(
          real.map((p) => (p.slug === "c" ? { ...p, slug: "d" } : p)),
          FX_OMIT_NEXT
        )
      );
      expect(
        (await check({ ...light, states: ["default"] })).some((l) =>
          l.startsWith("fx/omit [default, 1440, light] copy")
        )
      ).toBe(true);
      server.setDrift(
        site(real, FX_OMIT_NEXT, " #omit-next { margin-top: 40px; }")
      );
      const gap = await check({ ...light, states: ["default"] });
      const gapLine = gap.find((l) =>
        l.startsWith("fx/omit-next [default, 1440, light] gap after fx/omit: ")
      );
      expect(gapLine, gap.join("\n")).toBeDefined();
      const [, was, now] =
        /expected (-?[\d.]+), got (-?[\d.]+)$/.exec(gapLine!) ?? [];
      expect(Number(now) - Number(was), gapLine).toBeCloseTo(40, 0);
      // A site that drops a real row fails too: only marked rows are left
      // out.
      server.setDrift(
        site(
          real.filter((p) => p.slug !== "b"),
          FX_OMIT_NEXT
        )
      );
      expect(
        (await check({ ...light, states: ["default"] })).some((l) =>
          l.startsWith("fx/omit [default, 1440, light] ")
        )
      ).toBe(true);
    } finally {
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("PRV-35 changes only scoped paths", () => {
    chromiumOnly();
    const range = prRange();
    test.skip(!onPrv35(range), PRV35_ONLY);
    const fork = forkOf(range!);
    const changed = git([
      "diff",
      "--name-only",
      "--no-renames",
      `${range!.base}...${range!.head}`,
    ])
      .split("\n")
      .filter(Boolean);
    expect(changed).toContain(PRV35_TICKET);
    const show = (sha: string, p: string) => git(["show", `${sha}:${p}`]);
    const was = show(fork, REGISTER);
    const now = show(range!.head, REGISTER);
    expect(prv35Problems(changed, was, now)).toEqual([]);
    // The references, the manifest and the sections as at the base.
    const object = (sha: string, p: string) =>
      git(["rev-parse", `${sha}:${p}`]).trim();
    for (const p of [
      "docs/boards/spec.json",
      "docs/boards/ref",
      "docs/boards/manifest.json",
      "docs/boards/sections.json",
    ])
      expect(object(range!.head, p), p).toBe(object(fork, p));
    // The tolerances as at the base.
    const compareTs = "scripts/boards/compare.ts";
    expect(tolerances(show(range!.head, compareTs))).toBe(
      tolerances(show(fork, compareTs))
    );
    // Planted: a path outside the scope, a changed row besides D18, an edit
    // to the prose besides the kind, and a changed tolerance are reported.
    expect(
      prv35Problems([...changed, "components/blog/WorkList.tsx"], was, now)
    ).toEqual(["components/blog/WorkList.tsx: outside PRV-35's scope"]);
    expect(
      prv35Problems([...changed, "docs/boards/sections.json"], was, now)
    ).toEqual(["docs/boards/sections.json: outside PRV-35's scope"]);
    const d17 = now.split("\n").find((l) => /^\|\s*D17\s*\|/.test(l))!;
    expect(
      prv35Problems(
        changed,
        was,
        now.replace(d17, d17.replace("| - |", "| PRV-14 |"))
      )
    ).toEqual([`${REGISTER}: changes beyond the rows kind and D18`]);
    expect(
      prv35Problems(
        changed,
        was,
        now.replace(
          "PRV-22 seeds the rows below.",
          "PRV-22 seeded the rows below."
        )
      )
    ).toEqual([`${REGISTER}: changes beyond the rows kind and D18`]);
    // Planted: D18 out of number order, ahead of D17, is reported.
    const d18 = now.split("\n").find((l) => /^\|\s*D18\s*\|/.test(l))!;
    expect(
      prv35Problems(
        changed,
        was,
        now.replace(`${d18}\n`, "").replace(d17, `${d18}\n${d17}`)
      )
    ).toEqual([`${REGISTER}: changes beyond the rows kind and D18`]);
    const head = show(range!.head, compareTs);
    expect(tolerances(head.replace("key: 2,", "key: 3,"))).not.toBe(
      tolerances(head)
    );
  });

  test("PRV-30 changes only scoped paths", () => {
    chromiumOnly();
    const range = prRange();
    test.skip(!onPrv30(range), PRV30_ONLY);
    const fork = forkOf(range!);
    const changed = git([
      "diff",
      "--name-only",
      "--no-renames",
      `${range!.base}...${range!.head}`,
    ])
      .split("\n")
      .filter(Boolean);
    expect(changed).toContain(PRV30_TICKET);
    // The paths the scenario allows are the ticket's own AC4 list.
    const ticket = git(["show", `${range!.head}:${PRV30_TICKET}`]);
    expect(ac4Paths(ticket)).toEqual([...PRV30_SCOPE, PRV30_REF].sort());
    expect(
      changed.filter(
        (f) => !PRV30_SCOPE.includes(f) && !f.startsWith(PRV30_REF)
      )
    ).toEqual([]);
    // The manifest, the register, the sections, merged.json and the
    // comparison (every tolerance in it) as at the base.
    const object = (sha: string, p: string) =>
      git(["rev-parse", `${sha}:${p}`]).trim();
    for (const p of [
      "docs/boards/manifest.json",
      "docs/boards/deviations.md",
      "docs/boards/sections.json",
      "docs/boards/merged.json",
      "scripts/boards/compare.ts",
    ])
      expect(object(range!.head, p), p).toBe(object(fork, p));
    // Every pre-existing spec.json entry and reference file as at the base,
    // judged with each side's planner; only the expiry-stage variants are
    // added, on the boards whose plans change.
    const { affected, added, replanned, problems } = prv30Changes(range!);
    expect(problems).toEqual([]);
    expect(affected).toEqual([...RANGE_BOARDS].sort());
    // Planted defects in a copy of the head's spec, each reported: a row
    // the named re-render does not list changes; a listed row changes a
    // field it does not name; the named moved shot is filed elsewhere, with
    // the same bytes.
    const planted = (
      plant: (spec: SpecFile, blobs: Map<string, string>) => void
    ) => prv30Changes(range!, plant).problems;
    const key = "light/plate-next";
    const listed = PRV30_RERENDERED[RANGE_LIGHT][key]
      .split(" ")
      .map((c) => c.split(":")[0]);
    expect(
      planted((spec) => {
        const rows = spec.boards[RANGE_LIGHT].captures[key].rows;
        const id = Object.keys(rows).find(
          (r) => rows[r] && !listed.includes(r)
        )!;
        rows[id]!.box = [
          rows[id]!.box[0],
          rows[id]!.box[1] + 1,
          rows[id]!.box[2],
          rows[id]!.box[3],
        ];
      })
    ).toContainEqual(
      expect.stringContaining(`${RANGE_LIGHT} ${key}: changes [`)
    );
    expect(
      planted((spec) => {
        spec.boards[RANGE_LIGHT].captures[key].rows[listed[0]]!.copy += "!";
      })
    ).toContainEqual(
      expect.stringContaining(`${RANGE_LIGHT} ${key}: changes [`)
    );
    const m = PRV30_MOVED[0];
    expect(
      planted((spec, blobs) => {
        const row = spec.boards[m.board].captures[m.key].rows[m.row]!;
        const elsewhere = `${path.dirname(m.to)}/planted.webp`;
        blobs.set(elsewhere, blobs.get(row.shot!)!);
        row.shot = elsewhere;
      })
    ).toContainEqual(
      expect.stringContaining(
        `${m.board} ${m.key} ${m.row}: not moved as named`
      )
    );
    for (const board of affected) {
      expect(added[board].length, board).toBeGreaterThan(0);
      test.info().annotations.push({
        type: board,
        description: `${added[board].length} variants added; re-planned (an expiring copy row no longer leaves its text out): ${replanned[board].join(", ") || "none"}`,
      });
    }
  });
});

/**
 * PRV-29: regenerating the real boards gives the same output however fast
 * the host is. These need the pinned canvas runtime in .cache/boards/, which
 * CI does not have; the root-cause record and the scope check run anywhere.
 */
test.describe("real-board regeneration across host speeds", () => {
  /** The pinned runtime, or null when .cache/boards/ lacks it. */
  const pinnedRuntime = (): Buffer | null => {
    const file = path.join(ROOT, ".cache/boards/support.js");
    if (!existsSync(file)) return null;
    const bytes = readFileSync(file);
    const pin = readJson<Manifest>(path.join(BOARDS, "manifest.json")).runtime
      .sha256;
    return sha256(bytes) === pin ? bytes : null;
  };
  const NO_RUNTIME = "the pinned canvas runtime is not in .cache/boards/";

  test("real-board regeneration does not depend on host speed", async () => {
    chromiumOnly();
    // The opener case regenerates its board four times.
    test.setTimeout(90 * 60_000);

    // AC1: one root-cause record per capture PRV-27 saw change, and every
    // case cited by a record that names the case's row.
    const doc = readFileSync(path.join(ROOT, TICKET_29), "utf8");
    const at = doc.indexOf("\n## Root cause\n");
    expect(at, "a Root cause section").toBeGreaterThan(0);
    const records = doc
      .slice(at)
      .split(/\n## (?!Root cause)/)[0]
      .split("\n### ")
      .slice(1);
    for (const row of ["home/holly", "home/opener"])
      expect(
        records.some((r) => r.startsWith(`\`${row}\``)),
        `a root-cause record for ${row}`
      ).toBe(true);
    for (const c of HOST_SPEED_CASES) {
      const record = records.find((r) => r.includes(`\`${c.id}\``));
      expect(record, `a root-cause record cites ${c.id}`).toBeDefined();
      expect(record, `${c.id}'s record names ${c.row}`).toContain(
        `\`${c.row}\``
      );
    }

    // AC2: the same two conditions, at the base and at the head.
    const runtime = pinnedRuntime();
    test.skip(!runtime, NO_RUNTIME);
    skipWhenBusy();
    const manifest = readJson<Manifest>(path.join(BOARDS, "manifest.json"));
    const sections = readJson<Sections>(path.join(BOARDS, "sections.json"));
    const register = {
      deviations: parseDeviations(
        readFileSync(path.join(BOARDS, "deviations.md"), "utf8")
      ),
      merged: readJson<string[]>(path.join(BOARDS, "merged.json")),
    };
    const old = tmp("fidelity-pre-prv29-");
    const hosts = tmp("fidelity-hosts-");
    const slow = path.join(hosts, "slow-host.cjs");
    writeFileSync(slow, SLOW_HOST);
    const browser = await chromium.launch({ args: RASTER_ARGS });
    try {
      const archive = spawnSync(
        "git",
        [
          "archive",
          "--format=tar",
          PRE_PRV29,
          "scripts/boards",
          "scripts/boards-regen.ts",
        ],
        { cwd: ROOT, env: cleanEnv(), maxBuffer: 1 << 28 }
      );
      expect(archive.status).toBe(0);
      const untar = spawnSync("tar", ["-x", "-C", old], {
        input: archive.stdout,
      });
      expect(untar.status).toBe(0);
      symlinkSync(
        path.join(ROOT, "node_modules"),
        path.join(old, "node_modules")
      );
      const base = createRequire(__filename)(
        path.join(old, "scripts/boards/capture.ts")
      ) as CaptureCode;
      const head: CaptureCode = {
        boardContext,
        load,
        captureState,
        rowQueries,
        shoot,
      };

      /** What one capture of a case records under one condition. */
      const observeKey = async (
        code: CaptureCode,
        c: HostSpeedCase,
        key: string,
        condition: "normal" | "reproduced"
      ) => {
        const width = manifest.boards[c.board].width;
        const bt = boardThemes(sections, c.board, width).find(
          (t) => t.theme === c.theme
        )!;
        const plan = plannedCaptures(sections, bt, register).find(
          (p) => p.key === key
        )!;
        const row = sections.rows.find((r) => r.id === c.row)!;
        const ctx = await code.boardContext(
          browser,
          sections,
          BOARDS,
          manifest,
          runtime!,
          { width, reducedMotion: false }
        );
        const page = await ctx.newPage();
        const locator = Object.getPrototypeOf(page.locator("html")) as {
          click: Locator["click"];
        };
        const click = locator.click;
        try {
          if (c.kind === "steps" && condition === "normal") {
            // A host that is never behind: the deck has not moved when the
            // next click lands.
            const cdp = await ctx.newCDPSession(page);
            await cdp.send("Animation.enable");
            await cdp.send("Animation.setPlaybackRate", {
              playbackRate: 0.01,
            });
          }
          if (c.kind === "steps" && condition === "reproduced")
            // A slow driver: each click lands after the last slide ended.
            locator.click = async function (this: Locator, ...args) {
              await new Promise((r) => setTimeout(r, SLOW_CLICK_MS));
              return click.apply(this, args);
            };
          await code.load(page, `${BOARD_ORIGIN}/${c.board}`, sections.clock);
          const capture = await skipWhenRefused(
            code.captureState(
              page,
              sections,
              code.rowQueries([row], sections.rows, "board"),
              { state: plan.state, theme: bt.theme, toggle: bt.toggle },
              "board",
              { hide: plan.hide }
            )
          );
          return JSON.stringify(capture.motion.filter((m) => m.row === c.row));
        } finally {
          locator.click = click;
          await ctx.close();
        }
      };

      /** A shot case's two captures in a spec: each one's file and digest. */
      const filedIn = (spec: SpecFile, c: ShotCase) =>
        JSON.stringify(
          [c.key, c.twin].map((key) => {
            const row = spec.boards[c.board].captures[key].rows[c.row];
            return { shot: row?.shot, shotSha: row?.shotSha };
          })
        );

      /**
       * What regeneration files a shot case's two captures under, at one
       * revision, under one condition: its board regenerated on its own by
       * that revision's boards:regen, each capture's reference file and WebP
       * digest read from the spec.json it writes. Normal is a plain run;
       * reproduced preloads SLOW_HOST.
       */
      const filed = async (
        script: string,
        c: ShotCase,
        condition: "normal" | "reproduced"
      ) => {
        const work = tmp("fidelity-host-speed-shot-");
        try {
          cpSync(BOARDS, work, {
            recursive: true,
            filter: (f) =>
              !["ref", "spec.json"].includes(path.relative(BOARDS, f)),
          });
          const run = await regen(
            work,
            {
              BOARDS_CACHE: path.join(ROOT, ".cache/boards"),
              ...(condition === "reproduced"
                ? { NODE_OPTIONS: `--require ${slow}`, SLOW_HOST_ROOT: ROOT }
                : {}),
            },
            ["--board", c.board],
            script
          );
          skipWhenStoppedBusy(run);
          expect(run.status, `${c.board}, ${condition}: ${run.stderr}`).toBe(0);
          return filedIn(readSpec(path.join(work, "spec.json")), c);
        } finally {
          rmSync(work, { recursive: true, force: true });
        }
      };

      for (const c of HOST_SPEED_CASES)
        await test.step(c.id, async () => {
          if (c.kind === "steps") {
            const baseNormal = await observeKey(base, c, c.key, "normal");
            const baseReproduced = await observeKey(
              base,
              c,
              c.key,
              "reproduced"
            );
            expect(baseReproduced, `${c.id} at the base`).not.toBe(baseNormal);
            const headNormal = await observeKey(head, c, c.key, "normal");
            const headReproduced = await observeKey(
              head,
              c,
              c.key,
              "reproduced"
            );
            expect(headReproduced, `${c.id} at the head`).toBe(headNormal);
            return;
          }
          const committed = filedIn(
            readSpec(path.join(BOARDS, "spec.json")),
            c
          );
          const shared = (JSON.parse(committed) as { shot: string }[]).map(
            (r) => r.shot
          );
          expect(new Set(shared).size, `${c.id}: one reference file`).toBe(1);
          const oldScript = path.join(old, "scripts/boards-regen.ts");
          const headScript = path.join(ROOT, "scripts/boards-regen.ts");
          const baseNormal = await filed(oldScript, c, "normal");
          const baseReproduced = await filed(oldScript, c, "reproduced");
          // Chromium 160 draws the opener's word one way (STU-539), so the
          // base no longer depends on the host. If this fails, the second
          // rendering is back: expect the base to differ again.
          expect(baseNormal, `${c.id} at the base, normal`).toBe(committed);
          expect(baseReproduced, `${c.id} at the base, reproduced`).toBe(
            committed
          );
          const headNormal = await filed(headScript, c, "normal");
          expect(headNormal, `${c.id} at the head, normal`).toBe(committed);
          const headReproduced = await filed(headScript, c, "reproduced");
          expect(headReproduced, `${c.id} at the head, reproduced`).toBe(
            committed
          );
        });
    } finally {
      await browser.close();
      rmSync(old, { recursive: true, force: true });
      rmSync(hosts, { recursive: true, force: true });
    }
  });

  test("pinned-runtime regeneration matches committed outputs across host speeds", async () => {
    chromiumOnly();
    const runtime = pinnedRuntime();
    test.skip(!runtime, NO_RUNTIME);
    skipWhenBusy();
    const manifest = readJson<Manifest>(path.join(BOARDS, "manifest.json"));
    const boards = Object.keys(manifest.boards).sort();
    // One board per run, twice each: one regen can take minutes.
    test.setTimeout(boards.length * 2 * 15 * 60_000);
    const spec = sha256(readFileSync(path.join(BOARDS, "spec.json")));
    const refs = snapshot(path.join(BOARDS, "ref"));
    const committed = readSpec(path.join(BOARDS, "spec.json"));
    /** A board's reference files, by path under its ref/ folder. */
    const boardRefs = (root: string, board: string) => {
      const dir = path.join(root, "ref", board.replace(/\.dc\.html$/, ""));
      return existsSync(dir) ? snapshot(dir) : {};
    };
    const dir = tmp("fidelity-host-speed-");
    const preload = path.join(dir, "slow-host.cjs");
    writeFileSync(preload, SLOW_HOST);
    const conditions: [string, Record<string, string>][] = [
      ["normal", {}],
      [
        "slow host",
        { NODE_OPTIONS: `--require ${preload}`, SLOW_HOST_ROOT: ROOT },
      ],
    ];
    try {
      for (const [label, extra] of conditions) {
        // One output tree per condition, every board regenerated into it
        // from nothing, one board per run.
        const work = path.join(dir, label.replace(/\W+/g, "-"));
        cpSync(BOARDS, work, {
          recursive: true,
          filter: (f) =>
            !["ref", "spec.json"].includes(path.relative(BOARDS, f)),
        });
        for (const board of boards) {
          const run = await regen(
            work,
            { BOARDS_CACHE: path.join(ROOT, ".cache/boards"), ...extra },
            ["--board", board]
          );
          skipWhenStoppedBusy(run);
          expect(run.status, `${board}, ${label}: ${run.stderr}`).toBe(0);
          // Each board as it is done, so a later refusal on a busy host can
          // skip only the boards not yet captured.
          expect(
            readSpec(path.join(work, "spec.json")).boards[board],
            `${board}, ${label}: its spec.json entry`
          ).toEqual(committed.boards[board]);
          expect(
            boardRefs(work, board),
            `${board}, ${label}: its ref/ files`
          ).toEqual(boardRefs(BOARDS, board));
        }
        expect(
          sha256(readFileSync(path.join(work, "spec.json"))),
          `${label}: spec.json`
        ).toBe(spec);
        expect(snapshot(path.join(work, "ref")), `${label}: ref/`).toEqual(
          refs
        );
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("PRV-29 changes only scoped paths", () => {
    chromiumOnly();
    const range = prRange();
    test.skip(!range, "a build without PR_HEAD_SHA has no PR to judge");
    const { base, head } = range!;
    test.skip(
      existsAt(base, TICKET_29),
      `${base} already holds ${TICKET_29}: PRV-29's scope is checked on its own PR`
    );
    expect(existsAt(head, TICKET_29), "the PR adds its ticket").toBe(true);
    const changed = git([
      "diff",
      "--name-only",
      "--no-renames",
      `${base}...${head}`,
    ])
      .split("\n")
      .filter(Boolean);
    const scope =
      /^(scripts\/boards\/|e2e\/fidelity-harness\.spec\.ts$|docs\/boards\/spec\.json$|docs\/boards\/ref\/|docs\/tickets\/PRV-29\.md$)/;
    expect(
      changed.filter((f) => !scope.test(f)),
      "outside Scope"
    ).toEqual([]);

    // Tolerances (compare.ts), row definitions (sections.json), the
    // deviations register and the manifest equal the base.
    for (const f of [
      "scripts/boards/compare.ts",
      "docs/boards/sections.json",
      "docs/boards/deviations.md",
      "docs/boards/manifest.json",
    ])
      expect(git(["rev-parse", `${head}:${f}`]), f).toBe(
        git(["rev-parse", `${base}:${f}`])
      );

    // No reference file changes. In spec.json only the recorded motion of
    // the rows and states the root-cause record lists may change; every
    // other field, frame metadata and the spec's version included, equals
    // the base.
    expect(
      changed.filter((f) => f.startsWith("docs/boards/ref/")),
      "reference files"
    ).toEqual([]);
    const record = git(["show", `${head}:${TICKET_29}`]);
    for (const [row, states] of Object.entries(RECORDED_CHANGES))
      expect(record, `the root-cause record lists ${row}`).toContain(
        `\`${row}\`: ${states.map((st) => `\`${st}\``).join(", ")}.`
      );
    const recorded = (row: string | null, key: string) => {
      const state = key
        .slice(key.indexOf("/") + 1)
        .replace(/-rm$/, "")
        .split("+")[0];
      return row !== null && !!RECORDED_CHANGES[row]?.includes(state);
    };
    const rest = (capture: Capture, key: string) =>
      JSON.stringify({
        ...capture,
        motion: capture.motion.filter((m) => !recorded(m.row, key)),
      });
    // Unpacking drops what it does not know (an unknown field, an unused
    // table entry): each side must pack back to its own bytes, so nothing
    // the comparison below cannot see is in either file.
    const specAt = (sha: string) => {
      const text = git(["show", `${sha}:docs/boards/spec.json`]);
      const spec = unpackSpec(text);
      expect(packSpec(spec), `${sha}: spec.json packs back to its bytes`).toBe(
        text
      );
      return spec;
    };
    {
      const was = specAt(base);
      const now = specAt(head);
      const { boards: wasBoards, ...wasTop } = was;
      const { boards: nowBoards, ...nowTop } = now;
      expect(JSON.stringify(nowTop), "the spec's top level").toBe(
        JSON.stringify(wasTop)
      );
      expect(Object.keys(nowBoards)).toEqual(Object.keys(wasBoards));
      const stray: string[] = [];
      for (const [board, b] of Object.entries(nowBoards)) {
        const { captures: ca, ...restA } = wasBoards[board];
        const { captures: cb, ...restB } = b;
        if (JSON.stringify(restA) !== JSON.stringify(restB)) stray.push(board);
        expect(Object.keys(cb), board).toEqual(Object.keys(ca));
        for (const [key, capture] of Object.entries(cb))
          if (rest(capture, key) !== rest(ca[key], key))
            stray.push(`${board} ${key}`);
      }
      expect(stray, "spec.json changes outside the recorded captures").toEqual(
        []
      );
    }
  });
});

/** PRV-29's ticket, with the root-cause records. */
const TICKET_29 = "docs/tickets/PRV-29.md";

/** The capture code PRV-29 starts from: its PR base on main (PRV-4). */
const PRE_PRV29 = "2473f216fb51a6598b5492e6dd0fdc07bc0254e8";

/**
 * The captures the PRV-29 fix changes, row by row, as the root-cause record
 * lists them: their recorded motion is all that changes in spec.json.
 */
const RECORDED_CHANGES: Record<string, readonly string[]> = {
  "home/holly": ["holly-3", "holly-4", "holly-5", "holly-6"],
  "seth/photos": ["gallery-3", "gallery-4"],
  "christine/photos": ["gallery-3", "gallery-4"],
  "post-life/gallery": ["gallery-3", "gallery-4", "gallery-5", "gallery-6"],
};

/** The capture code one revision exports: what the host-speed cases run. */
type CaptureCode = {
  boardContext: typeof boardContext;
  load: typeof load;
  captureState: typeof captureState;
  rowQueries: typeof rowQueries;
  shoot: typeof shoot;
};

/**
 * The two captures PRV-27 saw change between runs, each with the case that
 * reproduces it: the holly deck's recorded start direction after three
 * "Next photo" clicks, and the opener's shot once "Sites" is chosen. A
 * gallery's two-click state records its fades the way the holly deck
 * records its slides, so the holly fix changes it too: it has a case of its
 * own. A "steps" case compares the row's recorded motion. A "shot" case
 * regenerates the board and compares the reference file and WebP digest
 * regeneration records for the row in two captures that share one file
 * when both are drawn alike.
 */
const HOST_SPEED_CASES = [
  {
    id: "holly-start-direction",
    kind: "steps",
    row: "home/holly",
    board: "range-light-desktop.dc.html",
    theme: "light",
    key: "light/holly-4",
  },
  {
    id: "gallery-click-mid-fade",
    kind: "steps",
    row: "seth/photos",
    board: "range-profile-seth-desktop.dc.html",
    theme: "light",
    key: "light/gallery-3",
  },
  {
    id: "opener-tab-sites-shot",
    kind: "shot",
    row: "home/opener",
    board: "range-dark-desktop.dc.html",
    theme: "dark",
    key: "dark/tab-sites",
    // The reduced-motion capture: Chromium 145 drew its word the other way.
    twin: "dark/tab-sites-rm",
  },
] as const;
type HostSpeedCase = (typeof HOST_SPEED_CASES)[number];
type ShotCase = Extract<HostSpeedCase, { kind: "shot" }>;

/** Longer than the holly deck's 220 ms slide and 300 ms tuck, and a
 * gallery's 200 ms fade. */
const SLOW_CLICK_MS = 600;
/** Long enough for the page's own late rendering to land first. */
const SLOW_SHOT_MS = 800;

/**
 * The slow host for boards:regen, preloaded into the child with
 * NODE_OPTIONS: the page draws frames all the time, every click waits
 * SLOW_CLICK_MS, the first shot after the capture's in-page work waits
 * SLOW_SHOT_MS, and so does the first request for a full-page shot after a
 * read of the viewport comes back. Its state is shared by the whole run, and
 * its waits do not keep shot requests in order: fixRendering()'s one-pixel
 * full-page request reaches Chromium while its viewport read still waits.
 * That order is kept on purpose (PRV-29, Known gaps): with the two requests
 * in order, a loaded host can give the opener its late rendering.
 */
const SLOW_HOST = `"use strict";
const { createRequire } = require("node:module");
const pw = createRequire(process.env.SLOW_HOST_ROOT + "/package.json")("@playwright/test");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// The capture's in-page work has run, and no shot has been asked for since.
let captured = false;
// A read of the viewport has come back, and no full-page shot has followed.
let read = false;
const slowShot = async (fullPage) => {
  if (captured) {
    captured = false;
    await sleep(${SLOW_SHOT_MS});
  }
  if (fullPage && read) {
    read = false;
    await sleep(${SLOW_SHOT_MS});
  }
};
const wrap = (obj, name, make) => {
  const proto = Object.getPrototypeOf(obj);
  const mark = "__slowHost_" + name;
  if (proto[mark]) return;
  proto[mark] = true;
  proto[name] = make(proto[name]);
};
wrap(pw.chromium, "launch", (launch) => async function (...a) {
  const browser = await launch.apply(this, a);
  wrap(browser, "newContext", (newContext) => async function (...b) {
    const ctx = await newContext.apply(this, b);
    wrap(ctx, "newCDPSession", (newCDPSession) => async function (...c) {
      const session = await newCDPSession.apply(this, c);
      wrap(session, "send", (send) => async function (method, params) {
        const shot = method === "Page.captureScreenshot";
        const beyond = shot && !!params && params.captureBeyondViewport === true;
        if (shot) await slowShot(beyond);
        const result = await send.call(this, method, params);
        if (shot && !beyond) read = true;
        return result;
      });
      return session;
    });
    wrap(ctx, "newPage", (newPage) => async function (...c) {
      const page = await newPage.apply(this, c);
      await page.addInitScript(() => {
        const loop = () => requestAnimationFrame(loop);
        loop();
      });
      wrap(page, "evaluate", (evaluate) => function (fn, ...d) {
        if (String(fn).includes("__fidelity")) captured = true;
        return evaluate.call(this, fn, ...d);
      });
      wrap(page, "screenshot", (screenshot) => async function (opts) {
        const fullPage = !!opts && opts.fullPage === true;
        await slowShot(fullPage);
        const result = await screenshot.call(this, opts);
        if (!fullPage) read = true;
        return result;
      });
      wrap(page.locator("html"), "click", (click) => async function (...d) {
        await sleep(${SLOW_CLICK_MS});
        return click.apply(this, d);
      });
      return page;
    });
    return ctx;
  });
  return browser;
});
`;

/** The fidelity harness before PRV-25: PRV-22's merge commit on main. */
const PRE_FIX = "f0f08ab405cad5a5acf45f9a8e8e8f63b7485f56";

/**
 * PRV-25's timing condition, injected into the fixture site: the page's
 * second view transition (the dark row's reveal, after the toggle into dark)
 * holds its DOM update until the harness next calls its recorder, so the
 * reveal is ready only after the harness's fixed wait has run out, however
 * fast the host is. Chromium keeps running frames while a transition's
 * update is pending, so the wait of three frames and 60 ms runs out just as
 * it does when a loaded host makes the reveal late.
 */
const LATE_REVEAL = `(() => {
  const start = Document.prototype.startViewTransition;
  let n = 0;
  Document.prototype.startViewTransition = function (update) {
    if (++n !== 2) return start.call(this, update);
    const f = window.__fidelity;
    const calls = ["transitionReady", "motionTake"].filter((k) => k in f);
    const own = Object.fromEntries(calls.map((k) => [k, f[k]]));
    let release;
    const held = new Promise((r) => (release = r));
    for (const k of calls)
      f[k] = function (...args) {
        Object.assign(f, own);
        release();
        return own[k].apply(this, args);
      };
    return start.call(this, () => held.then(update));
  };
})();`;

/**
 * A slow driver: the harness's wait for the dark row's reveal returns 800 ms
 * after the reveal is ready, longer than either of its animations runs.
 */
const SLOW_DRIVER = `(() => {
  const f = window.__fidelity;
  const start = Document.prototype.startViewTransition;
  let n = 0;
  let late = false;
  Document.prototype.startViewTransition = function (update) {
    if (++n === 2) late = true;
    return start.call(this, update);
  };
  const ready = f.transitionReady;
  f.transitionReady = async function (...args) {
    await ready.apply(this, args);
    if (!late) return;
    late = false;
    await new Promise((r) => setTimeout(r, 800));
  };
})();`;

/**
 * The page skips the dark row's reveal in its own ready callback: the theme
 * switches, and the reveal never plays.
 */
const SKIP_ON_READY = `(() => {
  const start = Document.prototype.startViewTransition;
  let n = 0;
  Document.prototype.startViewTransition = function (update) {
    const t = start.call(this, update);
    if (++n === 2) t.ready.then(() => t.skipTransition());
    return t;
  };
})();`;

/** No view transition at all: the toggle switches the theme in one step. */
const NO_VIEW_TRANSITION =
  'Object.defineProperty(document, "startViewTransition", { value: undefined });';

type Want = Partial<Omit<Failure, "property">> & { property: string | RegExp };
type Box4 = [number, number, number, number];
type CheckOptionsBoards = Parameters<typeof checkSite>[0]["boards"];

/** PRV-31's ticket. */
const PRV31_TICKET = "docs/tickets/PRV-31.md";
/** PRV-32's ticket: it rebuilt the cut, so D16's built hash changed. */
const PRV32_TICKET = "docs/tickets/PRV-32.md";
/** The site's IBM Plex Sans cut (lib/fonts.ts), and the family the build serves it under. */
const PLEX_CUT = "app/fonts/ibm-plex-sans/ibm-plex-sans-latin-peso.woff2";
const PLEX_BUILT = "ibmPlexSans";
/** The family name inside the cut, as Chromium names the font it paints. */
const PLEX_NAME = "SSC Fragment Sans";
/** IBM Plex Sans as the harness reads the boards' family. */
const PLEX = "ibm plex sans";
const FIXTURE_SITE = path.join(ROOT, "e2e/fixtures/fidelity/site");
/** Where the proxy in front of the fixture site serves the cut. */
const CUT_URL = "/cut/ibm-plex-sans-latin-peso.woff2";

/**
 * The register PRV-32 authorises from `text`, the PR base's: `text` with D16's
 * Built digest, `from`, written `to`, and nothing else changed. `from` must
 * occur once in the text, as D16's whole Built cell.
 */
function d16Rebuilt(text: string, from: string, to: string): string {
  if (text.split(from).length !== 2) {
    throw new Error(`the base cut's digest is not in the register once`);
  }
  const d16 = parseDeviations(text).find((d) => d.id === "D16");
  if (d16?.built !== `${PLEX_BUILT} sha256:${from}`) {
    throw new Error(`D16's Built cell does not name the base cut`);
  }
  return text.replace(from, to);
}

/**
 * The cut from before PRV-32: on PRV-32's own PR the event's base; on any
 * later build the parent of the commit that added PRV-32's ticket, the base
 * PRV-32 was judged against. Its D16 there names its bytes.
 */
function prv32BaseCut(): { commit: string; bytes: Buffer } {
  const range = prRange();
  let commit: string;
  if (range && !existsAt(range.base, PRV32_TICKET)) {
    commit = range.base;
  } else {
    const head = range?.head ?? git(["rev-parse", "HEAD"]).trim();
    const added = git([
      "log",
      "--diff-filter=A",
      "--format=%H",
      head,
      "--",
      PRV32_TICKET,
    ])
      .split("\n")
      .filter(Boolean)
      .at(-1);
    if (!added)
      throw new Error(`no commit before ${head} adds ${PRV32_TICKET}`);
    commit = git(["rev-parse", "--verify", `${added}^1`]).trim();
  }
  const bytes = gitBuffer(["show", `${commit}:${PLEX_CUT}`]);
  const d16 = parseDeviations(
    git(["show", `${commit}:docs/boards/deviations.md`])
  ).find((d) => d.id === "D16");
  expect(d16?.built, `${commit}: D16 names its cut`).toBe(
    `${PLEX_BUILT} sha256:${sha256(bytes)}`
  );
  return { commit, bytes };
}

/** A face under the built family, as next/font/local declares the cut. */
const plexFace = (url: string, weight = "400 600", before = "") =>
  `@font-face { font-family: ${PLEX_BUILT}; font-style: normal; font-weight: ${weight}; font-display: swap; src: ${before}url(${url}) format("woff2"); }`;
/** next/font's size-adjusted fallback for the cut, as the build declares it. */
const PLEX_FALLBACK = `@font-face { font-family: "${PLEX_BUILT} Fallback"; src: local(Arial); ascent-override: 101.35%; descent-override: 27.19%; line-gap-override: 0%; size-adjust: 101.13%; }`;
/** Sets every element of the rows in `family`. */
const setIn = (family: string, rows: string[]) =>
  `${rows.map((r) => `[data-board-section="${r}"], [data-board-section="${r}"] *`).join(", ")} { font-family: ${family} !important; }`;
/** The rows set in the cut, as the site sets a fragment: `faces`, then the fallback. */
const inCut = (rows: string[], faces = plexFace(CUT_URL)): Drift => ({
  css: [
    faces,
    PLEX_FALLBACK,
    setIn(`${PLEX_BUILT}, "${PLEX_BUILT} Fallback"`, rows),
  ].join("\n"),
});

/**
 * STU-873: the signed file's 700 face, at its own URL, which nothing on the
 * page asks for until the heading is set at 700.
 */
const LATE_URL = `${CUT_URL}?late`;
/**
 * The rows set in the cut, and a heading that asks for the 700 face only
 * once the capture has settled and measured: when the checker's last
 * measure() returns, before the font pin samples.
 */
const lateHeading = (rows: string[]): Drift => ({
  ...inCut(rows, `${plexFace(CUT_URL)}\n${plexFace(LATE_URL, "700")}`),
  js: `(() => {
    const f = window.__fidelity;
    const measure = f.measure;
    let asked = false;
    f.measure = function (spec) {
      const out = measure.call(this, spec);
      if (!asked) {
        asked = true;
        document
          .querySelector('[data-board-section="fx/opener"] h1')
          .style.setProperty("font-weight", "700");
        void document.fonts.load('700 16px ${PLEX_BUILT}');
      }
      return out;
    };
  })();`,
});

/** D16, copied onto the fixture: fx/opener in its default state, 1440, light. */
const fixtureD16 = (): Deviation => {
  const d16 = loadBoards(BOARDS).deviations.find((d) => d.id === "D16");
  expect(d16, "D16 in the committed register").toBeDefined();
  return {
    ...d16!,
    section: ["fx/opener"],
    state: ["default"],
    width: ["1440"],
    theme: ["light"],
  };
};

/**
 * A board IBM Plex Sans key the site sets in another family, and every
 * font-pin failure for the family.
 */
const plexFailures = (failures: Failure[]) =>
  failures.filter(
    (f) =>
      f.property.startsWith(`font ${PLEX} `) ||
      (f.property.endsWith(" font-family") && String(f.expected) === PLEX)
  );

/**
 * A proxy in front of the fixture site that answers each path in `files`
 * with its bytes (as a font) and passes every other request through.
 */
async function withFiles(
  target: string,
  files: Record<string, Buffer>
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    void (async () => {
      const own = files[req.url ?? ""];
      if (own) {
        res.writeHead(200, {
          "content-type": "font/woff2",
          "cache-control": "no-store",
        });
        res.end(own);
        return;
      }
      const upstream = await fetch(new URL(req.url ?? "/", target));
      const body = Buffer.from(await upstream.arrayBuffer());
      const headers: Record<string, string> = {};
      upstream.headers.forEach((value, key) => {
        if (!/^(content-encoding|content-length|transfer-encoding)$/i.test(key))
          headers[key] = value;
      });
      res.writeHead(upstream.status, headers);
      res.end(body);
    })().catch(() => {
      res.writeHead(502);
      res.end();
    });
  });
  const port = await freePort();
  await new Promise<void>((resolve) =>
    server.listen(port, "127.0.0.1", resolve)
  );
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

/**
 * A copy of the fixture canvas whose 1440 light default references for
 * `rows` are the fixture site's own capture under `drift`, with the cut's
 * family recorded as IBM Plex Sans: the board draws those rows in IBM Plex
 * Sans, and every other measure is the site's. `pins` adds fonts to the
 * copy's google.css and manifest, by file name.
 */
async function plexCanvas(
  browser: Browser,
  fixture: FixtureServer,
  url: string,
  drift: Drift,
  rows: string[],
  pins: Record<string, { family: string; weight: string; sha256: string }> = {}
): Promise<string> {
  const dir = boardsCopy(CANVAS, "plex-canvas-");
  const manifest = readJson<Manifest>(path.join(dir, "manifest.json"));
  const css = path.join(dir, "fonts", manifest.fontCss);
  for (const [file, pin] of Object.entries(pins)) {
    manifest.fonts[file] = { sha256: pin.sha256 };
    writeFileSync(
      css,
      `${readFileSync(css, "utf8")}@font-face {\n  font-family: '${pin.family}';\n  font-style: normal;\n  font-weight: ${pin.weight};\n  src: url(https://fonts.gstatic.com/s/fixture/${file}) format('woff2');\n}\n`
    );
  }
  writeFileSync(path.join(dir, "manifest.json"), stableJson(manifest, 2));
  const fx = loadBoards(dir);
  const ref = fx.spec.boards["fx-desktop.dc.html"].captures["light/default"];
  fixture.setDrift(drift);
  const ctx = await siteContext(browser, fx.sections, url, {
    width: "1440",
    reducedMotion: false,
  });
  try {
    const page = await ctx.newPage();
    await load(page, "/", fx.sections.clock);
    const capture = await captureState(
      page,
      fx.sections,
      rowQueries(
        fx.sections.rows.filter((r) => rows.includes(r.id)),
        fx.sections.rows,
        "site"
      ),
      { state: "default", theme: "light", toggle: false },
      "site",
      { tokenNames: Object.keys(ref.tokens) }
    );
    for (const id of rows) {
      const site = capture.rows[id];
      const board = ref.rows[id];
      expect(site, `${id} on the fixture site`).toBeTruthy();
      expect(board, `${id} on the fixture board`).toBeTruthy();
      ref.rows[id] = {
        ...board!,
        box: site!.box,
        copy: site!.copy,
        shows: site!.shows,
        keys: site!.keys.map((k) =>
          k.type?.family === PLEX_BUILT.toLowerCase()
            ? { ...k, type: { ...k.type, family: PLEX } }
            : k
        ),
      };
    }
  } finally {
    await ctx.close();
    fixture.setDrift(null);
  }
  writeFileSync(path.join(dir, "spec.json"), packSpec(fx.spec));
  return dir;
}

/** The fidelity check of `rows` on the fixture site, at 1440 in light, default state. */
async function plexRun(
  browser: Browser,
  fixture: FixtureServer,
  url: string,
  dir: string,
  drift: Drift,
  rows: string[],
  deviations: Deviation[],
  merged: string[] = [],
  fontPin?: FontPin
) {
  fixture.setDrift(drift);
  try {
    return await checkSite({
      dir,
      baseURL: url,
      browser,
      only: {
        rows,
        widths: ["1440"],
        themes: ["light"],
        states: ["default"],
        rm: false,
      },
      boards: { deviations, merged },
      fontPin,
    });
  } finally {
    fixture.setDrift(null);
  }
}
/**
 * STU-873: in each font-pin sample, the first font query of the rows' text
 * was sent after the signed file's probe line painted in `family`, and no
 * probe ran out of time.
 */
function expectProbeFirst(
  events: FontPinEvent[],
  family: string,
  label: string
) {
  const samples = events.flatMap((e, i) => (e.kind === "sample" ? [i] : []));
  expect(samples.length, `${label}: font-pin samples`).toBeGreaterThan(0);
  let from = 0;
  for (const at of samples) {
    const span = events.slice(from, at);
    const first = span.findIndex((e) => e.kind === "query");
    expect(first, `${label}: font queries in sample ${at}`).toBeGreaterThan(-1);
    expect(
      span
        .slice(0, first)
        .flatMap((e) => (e.kind === "probe-ready" ? [e.family] : [])),
      `${label}: the probe painted before the first query of sample ${at}`
    ).toEqual([family]);
    expect(
      span.filter((e) => e.kind === "probe-deadline"),
      `${label}: no probe deadline`
    ).toEqual([]);
    from = at + 1;
  }
}

/**
 * A proxy in front of the fixture site that answers `held` with `bytes`
 * only after release(), drops the connection of a request for `dropped`, and
 * passes every other request through. waiting() counts the requests for
 * `held` still unanswered, asked() all of them.
 */
async function heldFont(
  target: string,
  held: string,
  bytes: Buffer,
  dropped?: string
) {
  let open!: () => void;
  const released = new Promise<void>((r) => (open = r));
  let waiting = 0;
  let asked = 0;
  const server = http.createServer((req, res) => {
    void (async () => {
      if (req.url === held) {
        asked++;
        waiting++;
        await released;
        waiting--;
        res.writeHead(200, {
          "content-type": "font/woff2",
          "cache-control": "no-store",
        });
        res.end(bytes);
        return;
      }
      if (req.url === dropped) {
        res.destroy();
        return;
      }
      const upstream = await fetch(new URL(req.url ?? "/", target));
      const body = Buffer.from(await upstream.arrayBuffer());
      const headers: Record<string, string> = {};
      upstream.headers.forEach((value, key) => {
        if (!/^(content-encoding|content-length|transfer-encoding)$/i.test(key))
          headers[key] = value;
      });
      res.writeHead(upstream.status, headers);
      res.end(body);
    })().catch(() => {
      res.destroy();
    });
  });
  const port = await freePort();
  await new Promise<void>((resolve) =>
    server.listen(port, "127.0.0.1", resolve)
  );
  return {
    url: `http://127.0.0.1:${port}`,
    waiting: () => waiting,
    asked: () => asked,
    /** Resolves with waiting() once `n` requests wait, or after 10 s. */
    held: async (n: number) => {
      for (let i = 0; i < 100 && waiting < n; i++)
        await new Promise((r) => setTimeout(r, 100));
      return waiting;
    },
    release: () => open(),
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/**
 * A drift script that runs `body` in the page once, between the font pin's
 * wait for the page's faces and its report of them.
 */
const afterFontWait = (body: string) => `(() => {
  const f = window.__fidelity;
  const fonts = f.fonts;
  f.fonts = async function (spec) {
    f.fonts = fonts;
    ${body}
    return fonts.call(this, spec);
  };
})();`;

/** A DOM node in a DOM.getDocument answer. */
interface DocNode {
  nodeId: number;
  nodeType: number;
  nodeValue?: string;
  attributes?: string[];
  children?: DocNode[];
  shadowRoots?: DocNode[];
}

/** Every node of a DOM.getDocument answer. */
const docNodes = (n: DocNode): DocNode[] => [
  n,
  ...[...(n.children ?? []), ...(n.shadowRoots ?? [])].flatMap(docNodes),
];

/** The text nodes of the element whose text starts with `text`. */
const textNodes = (root: DocNode, text: string) =>
  docNodes(root)
    .filter((n) =>
      (n.children ?? []).some(
        (c) => c.nodeType === 3 && c.nodeValue?.startsWith(text)
      )
    )
    .flatMap((n) => (n.children ?? []).filter((c) => c.nodeType === 3));

/**
 * A wrapper for the font pin's DevTools commands that answers the font query
 * of chosen nodes itself (STU-873): `fake(nodeId, ids)` returns the answer,
 * throws, or returns undefined to let Chromium answer. `ids` names the text
 * nodes of the heading and of the probe line, read from the document.
 */
function fontFault(
  fake: (
    nodeId: number,
    ids: { heading: number[]; probe: number[] }
  ) => unknown,
  strip?: (root: DocNode) => void
): NonNullable<FontPin["cdp"]> {
  const ids = { heading: [] as number[], probe: [] as number[] };
  return async (method, params, send) => {
    if (method === "DOM.getDocument") {
      const got = (await send(method, params)) as { root: DocNode };
      ids.heading = textNodes(got.root, "We bu").map((n) => n.nodeId);
      ids.probe = docNodes(got.root)
        .filter((n) => (n.attributes ?? []).some((a) => a.startsWith("probe:")))
        .flatMap((n) => (n.children ?? []).map((c) => c.nodeId));
      strip?.(got.root);
      return got;
    }
    if (method === "CSS.getPlatformFontsForNode") {
      const answer = fake(params.nodeId as number, ids);
      if (answer !== undefined) return answer;
    }
    return send(method, params);
  };
}

/** STU-873's font pin fix: the four files its PR may change. */
const STU873_FILES = [
  "scripts/boards/check.ts",
  "scripts/boards/inpage.js",
  "e2e/fidelity-harness.spec.ts",
  "e2e/design-tokens.spec.ts",
];
const STU873_SCOPE = "the font pin fix stays within its file list";
const STU873_ONLY =
  "STU-873's scope checks run on the PR that adds them, not on push builds";
/** The PR that adds STU-873's scope checks: its base has none. */
const onStu873 = (range: PrRange | null) =>
  !!range &&
  !git(["show", `${range.base}:${SPEC_FILE}`]).includes(STU873_SCOPE);

/**
 * Where STU-873 may change each file: the declarations, methods and tests
 * of the font pin's readiness, sampling, diagnostics and tracing, and its
 * scenarios (`own`), and the shared setup (`shared`), where only the font
 * pin's own lines, listed here as they read, may come or go.
 */
const STU873_OWNERS: Record<
  string,
  { own: string[]; shared: Record<string, string[]> }
> = {
  "scripts/boards/check.ts": {
    own: [
      "import node:fs",
      "import @playwright/test",
      "FONT_WAIT_MS",
      "PROBE_WAIT_MS",
      "CLOSE_WAIT_MS",
      "FontPinSend",
      "FontPinEvent",
      "FontPin",
      "pinTrace",
      "FontQuery",
      "RunSample",
      "FontOutcome",
      "LATE",
      "within",
      "msSince",
      "twoFrames",
      "ProbeResult",
      "queryFonts",
      "paintedRuns",
      "aliasFailures",
      "coveredFontFailures",
      "watchFonts",
      "fontPinWait",
    ],
    shared: {
      CheckOptions: [
        "/** The font pin's trace, and a wrapper for its DevTools commands (tests). */",
        "fontPin?: FontPin;",
      ],
      siteCapture: [
        "fonts: Map<string, string>",
        "fonts: Map<string, string>,",
        "giveUpFonts: () => void",
        "const fontRequests = watchFonts(ctx);",
        "await keep(page, capture, fonts);",
        "await keep(page, capture, fonts, fontRequests.giveUp);",
        "await ctx.close();",
        "await fontRequests.close();",
      ],
      checkSite: [
        "async (page, cap, fonts) => {",
        "async (page, cap, fonts, giveUpFonts) => {",
        "// The font pin samples faces that have loaded, or that ran",
        "// out of time (STU-873).",
        "if (covered.length)",
        "await fontPinWait(page, g.route, giveUpFonts, opts.fontPin);",
        "where",
        "where,",
        "opts.fontPin",
      ],
    },
  },
  "scripts/boards/inpage.js": {
    own: ["fontRuns"],
    shared: {},
  },
  "e2e/fidelity-harness.spec.ts": {
    own: [
      "import prettier",
      "import typescript",
      "import ../scripts/boards/check",
      "test: the fragment sans stands for IBM Plex Sans",
      "test: a font that answers late is waited for and passes",
      "test: a font that never loads still fails as a fallback",
      "test: only the font given up on may be cancelled at close",
      "test: an empty probe answer is asked again before any text",
      "test: a held reply or frame ends the wait at its deadline",
      "test: a missing glyph still fails the font check",
      "test: wrong font bytes still fail the font check",
      "test: font probe failures are reported as five separate outcomes",
      "test: existing font pin checks and timeouts are preserved",
      `test: ${STU873_SCOPE}`,
      "expectProbeFirst",
      "heldFont",
      "afterFontWait",
      "LATE_URL",
      "lateHeading",
      "DocNode",
      "docNodes",
      "textNodes",
      "fontFault",
      "STU873_FILES",
      "STU873_SCOPE",
      "STU873_ONLY",
      "onStu873",
      "STU873_OWNERS",
      "ownerOf",
      "DiffHunk",
      "diffHunks",
      "noIndexDiff",
      "assertionsOf",
      "EXPECTED",
      "TIMEOUT",
      "scopeFindings",
    ],
    shared: {
      plexRun: [
        "merged: string[] = []",
        "merged: string[] = [],",
        "fontPin?: FontPin",
        "fontPin,",
      ],
    },
  },
  "e2e/design-tokens.spec.ts": {
    own: [
      "import ../scripts/boards/check",
      "test: the fragment sans matches both production board rows",
    ],
    shared: {},
  },
};

/**
 * The owner of each line of `source`: the innermost test it is in (spec
 * files), else in inpage.js the outermost method that holds it, or the
 * outermost variable inside its wrapper, else its top-level statement's
 * name. Imports read `import <module>`.
 */
function ownerOf(source: string, file: string): (line: number) => string {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const starts = sf.getLineStarts();
  const nameOf = (n: ts.Node): string | null => {
    if (ts.isImportDeclaration(n))
      return `import ${(n.moduleSpecifier as ts.StringLiteral).text}`;
    if (ts.isVariableStatement(n))
      return n.declarationList.declarations[0].name.getText(sf);
    if (
      (ts.isFunctionDeclaration(n) ||
        ts.isInterfaceDeclaration(n) ||
        ts.isTypeAliasDeclaration(n) ||
        ts.isClassDeclaration(n) ||
        ts.isMethodDeclaration(n) ||
        ts.isVariableDeclaration(n)) &&
      n.name
    )
      return n.name.getText(sf);
    return null;
  };
  const isTest = (n: ts.Node): n is ts.CallExpression =>
    ts.isCallExpression(n) &&
    /^test(\.(skip|only|fixme))?$/.test(n.expression.getText(sf)) &&
    !!n.arguments[0] &&
    ts.isStringLiteralLike(n.arguments[0]);
  return (line) => {
    const pos = starts[Math.min(line, starts.length) - 1];
    let top: string | null = null;
    let inner: string | null = null;
    let variable: string | null = null;
    let test: string | null = null;
    const visit = (n: ts.Node, depth: number) => {
      if (pos < n.getFullStart() || pos >= n.getEnd()) return;
      const name = nameOf(n);
      if (depth === 0) top = name;
      else if (name && !inner && ts.isMethodDeclaration(n)) inner = name;
      else if (name && !inner && !variable && ts.isVariableStatement(n))
        variable = name;
      if (isTest(n))
        test = `test: ${(n.arguments[0] as ts.StringLiteral).text}`;
      n.forEachChild((c) => visit(c, depth + 1));
    };
    sf.forEachChild((c) => visit(c, 0));
    if (test) return test;
    if (file.endsWith(".js") && (inner ?? variable))
      return (inner ?? variable)!;
    return top ?? "(top level)";
  };
}

interface DiffHunk {
  file: string;
  removed: { line: number; text: string }[];
  added: { line: number; text: string }[];
}

/** The hunks of a `git diff -U0` of one file, with old and new line numbers. */
function diffHunks(file: string, diff: string): DiffHunk[] {
  const out: DiffHunk[] = [];
  let hunk: DiffHunk | null = null;
  let a = 0;
  let b = 0;
  for (const line of diff.split("\n")) {
    const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (m) {
      hunk = { file, removed: [], added: [] };
      out.push(hunk);
      a = Number(m[1]);
      b = Number(m[2]);
    } else if (!hunk || line.startsWith("+++") || line.startsWith("---"))
      continue;
    else if (line.startsWith("-"))
      hunk.removed.push({ line: a++, text: line.slice(1) });
    else if (line.startsWith("+"))
      hunk.added.push({ line: b++, text: line.slice(1) });
  }
  return out;
}

/** `git diff -U0` from `before` to `after`, two texts. */
function noIndexDiff(before: string, after: string): string {
  const dir = tmp("stu873-diff-");
  try {
    writeFileSync(path.join(dir, "a"), before);
    writeFileSync(path.join(dir, "b"), after);
    return spawnSync(
      "git",
      ["diff", "--no-index", "-U0", "--no-color", "a", "b"],
      { cwd: dir, encoding: "utf8" }
    ).stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Every assertion of `source`: the whole call that starts at `expect` or an
 * `expect...` helper, its arguments and matchers included, on one line, with
 * where it runs: its owner (ownerOf) and the conditions and loops around it.
 */
function assertionsOf(
  source: string,
  file: string
): { line: number; at: string; text: string }[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const owner = ownerOf(source, file);
  const flat = (text: string) => text.replace(/\s+/g, " ").trim();
  const out: { line: number; at: string; text: string }[] = [];
  const visit = (n: ts.Node, around: string[]) => {
    if (ts.isCallExpression(n)) {
      let root: ts.Expression = n;
      while (ts.isCallExpression(root) || ts.isPropertyAccessExpression(root))
        root = root.expression;
      if (ts.isIdentifier(root) && /^expect([A-Z]|$)/.test(root.text)) {
        const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
        const at = [owner(line), ...around].join(" > ");
        out.push({ line, at, text: flat(n.getText(sf)) });
        return;
      }
    }
    n.forEachChild((c) => {
      const body = ts.isIfStatement(n)
        ? c !== n.expression
        : ts.isIterationStatement(n, false) && c === n.statement;
      const head = flat(source.slice(n.getStart(sf), c.getStart(sf)));
      visit(c, body ? [...around, head] : around);
    });
  };
  visit(sf, []);
  return out;
}

/** An expected or actual value, and a timeout value, on a line. */
const EXPECTED = /\b(expected|actual):/;
const TIMEOUT = /timeout|setTimeout\(|waitForTimeout|\d_000\b|_MS\b/i;

/**
 * Why STU-873's diff of one file breaks its scope: an assertion that is not
 * in the head as a whole where it was, an expected value or a timeout value
 * removed and not put back word for word, a change outside the places the fix
 * may change, and a change in shared setup that is not the font pin's.
 */
function scopeFindings(
  file: string,
  fork: string,
  head: string,
  diff: string
): string[] {
  const out: string[] = [];
  const owners = STU873_OWNERS[file];
  if (!owners) return [`${file}: not one of STU-873's files`];
  const oldOwner = ownerOf(fork, file);
  const newOwner = ownerOf(head, file);
  const kept = assertionsOf(head, file).map((a) => `${a.at}: ${a.text}`);
  for (const a of assertionsOf(fork, file)) {
    const i = kept.indexOf(`${a.at}: ${a.text}`);
    if (i >= 0) kept.splice(i, 1);
    else
      out.push(
        `${file}:${a.line} (old): assertion changed in ${a.at}: ${a.text}`
      );
  }
  const hunks = diffHunks(file, diff);
  const added = new Set(
    hunks.flatMap((h) => h.added.map((l) => l.text.trim()))
  );
  for (const h of hunks) {
    for (const r of h.removed) {
      const text = r.text.trim();
      if (EXPECTED.test(text) && !added.has(text))
        out.push(`${file}:${r.line} (old): expected value changed: ${text}`);
      if (TIMEOUT.test(text) && !added.has(text))
        out.push(`${file}:${r.line} (old): timeout changed: ${text}`);
    }
    // A blank line holds no code, whoever owns it.
    const lines = [
      ...h.removed.map((l) => ({ ...l, owner: oldOwner(l.line), side: "old" })),
      ...h.added.map((l) => ({ ...l, owner: newOwner(l.line), side: "new" })),
    ].filter((l) => l.text.trim());
    for (const l of lines) {
      const text = l.text.trim();
      const at = `${file}:${l.line} (${l.side})`;
      const shared = owners.shared[l.owner];
      if (shared) {
        if (!shared.includes(text))
          out.push(
            `${at}: a shared setup change that is not the font pin's: ${text}`
          );
      } else if (!owners.own.includes(l.owner))
        out.push(`${at}: a change in ${l.owner}: ${text}`);
    }
  }
  return out;
}

const PRV31_ONLY = "PRV-31's checks run on the PR that adds its ticket";
/** The paths PRV-31's PR may change. */
const PRV31_SCOPE = [
  "scripts/boards/check.ts",
  "scripts/boards/inpage.js",
  "docs/boards/deviations.md",
  "lib/fonts.ts",
  "e2e/fidelity-harness.spec.ts",
  "e2e/design-tokens.spec.ts",
  PRV31_TICKET,
];

/** PRV-27's ticket: its PR-boundary checks run on the PR that adds it. */
const PRV27_TICKET = "docs/tickets/PRV-27.md";
const PRV27_ONLY = "PRV-27's checks run on the PR that adds its ticket";
const NO_RUNTIME =
  "needs the pinned canvas runtime in .cache/boards/ (run locally; CI has none)";

/** Where a PR forked from its base: what it changed is judged from here. */
const forkOf = (range: PrRange) =>
  git(["merge-base", range.base, range.head]).trim();

/** The gitignored runtime cache regen reads. */
const runtimeCache = () =>
  path.resolve(ROOT, process.env.BOARDS_CACHE || ".cache/boards");

/**
 * The pinned canvas runtime from the gitignored cache, or null when the
 * cache has none. A cached runtime that is not the pinned bytes fails.
 */
function pinnedRuntime(): Buffer | null {
  const file = path.join(runtimeCache(), "support.js");
  if (!existsSync(file)) return null;
  const bytes = readFileSync(file);
  const pinned = readJson<Manifest>(path.join(BOARDS, "manifest.json"));
  expect(sha256(bytes), file).toBe(pinned.runtime.sha256);
  return bytes;
}

interface BoardInputs {
  manifest: Manifest;
  sections: Sections;
  register: Register;
  spec: SpecFile;
}

/** The board inputs in the working tree (sha null) or at a commit. */
function inputsAt(sha: string | null): BoardInputs {
  const read = (f: string) =>
    sha
      ? git(["show", `${sha}:docs/boards/${f}`])
      : readFileSync(path.join(BOARDS, f), "utf8");
  return {
    manifest: JSON.parse(read("manifest.json")) as Manifest,
    sections: JSON.parse(read("sections.json")) as Sections,
    register: {
      deviations: parseDeviations(read("deviations.md")),
      merged: JSON.parse(read("merged.json")) as string[],
    },
    spec: specOf(read("spec.json"), sha ?? "the working tree"),
  };
}

/**
 * Every board's capture plan (its rows, themes, states, partial builds and
 * hide selectors, and the rows it is the undrawn evidence for), as text.
 */
function capturePlans(inputs: BoardInputs): Record<string, string> {
  const { manifest, sections, register } = inputs;
  const out: Record<string, string> = {};
  for (const [board, pin] of Object.entries(manifest.boards)) {
    const evidence = sections.rows
      .filter((r) => r.undrawn?.[pin.width] === board)
      .map((r) => r.id);
    const themes = boardThemes(sections, board, pin.width).map((bt) => ({
      theme: bt.theme,
      toggle: bt.toggle,
      rows: bt.rows.map((r) => r.id),
      captures: plannedCaptures(sections, bt, register),
    }));
    out[board] = JSON.stringify({ evidence, themes });
  }
  return out;
}

/** The boards whose capture plans differ between two sets of inputs. */
function affectedBoards(base: BoardInputs, head: BoardInputs): string[] {
  const a = capturePlans(base);
  const b = capturePlans(head);
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter((board) => a[board] !== b[board])
    .sort();
}

/**
 * Per affected board, the capture keys whose plan (state, motion, partial
 * build and hide selectors) differs between the base and the head, or that
 * only one of them has.
 */
function changedCaptures(
  base: BoardInputs,
  head: BoardInputs
): Record<string, string[]> {
  const plans = (inputs: BoardInputs, board: string) => {
    const pin = inputs.manifest.boards[board];
    const out = new Map<string, string>();
    for (const bt of boardThemes(inputs.sections, board, pin.width))
      for (const plan of plannedCaptures(inputs.sections, bt, inputs.register))
        out.set(plan.key, JSON.stringify({ toggle: bt.toggle, plan }));
    return out;
  };
  const out: Record<string, string[]> = {};
  for (const board of affectedBoards(base, head)) {
    const a = plans(base, board);
    const b = plans(head, board);
    out[board] = [...new Set([...a.keys(), ...b.keys()])]
      .filter((k) => a.get(k) !== b.get(k))
      .sort();
  }
  return out;
}

/**
 * What differs in sections.json beyond PRV-27's one permitted change: each
 * section D9 and D5 list must hide exactly that deviation's board selector;
 * D5's entries equal the base; and with only the selector values of D9's
 * entries put back, the sections equal the base (a changed hide mode or an
 * added hide is a difference).
 */
function sectionProblems(base: BoardInputs, head: BoardInputs): string[] {
  const problems: string[] = [];
  const entry = (inputs: BoardInputs, section: string, ticket: string) =>
    inputs.sections.rows
      .find((r) => r.id === section)
      ?.later?.find((l) => l.ticket === ticket);
  const reset = structuredClone(head);
  for (const id of ["D9", "D5"]) {
    const d = head.register.deviations.find((x) => x.id === id)!;
    for (const section of d.section) {
      const now = entry(head, section, d.expires!);
      const was = entry(base, section, d.expires!);
      if (!now || !was) {
        problems.push(`${id} ${section}: no ${d.expires} entry`);
        continue;
      }
      if (laterSelector(now.hide) !== d.board)
        problems.push(`${id} ${section}: hides ${laterSelector(now.hide)}`);
      if (id === "D5" && !isDeepStrictEqual(now, was))
        problems.push(`D5 ${section}: its entry differs from the base`);
      if (id !== "D9" || now.hide.length !== was.hide.length) continue;
      const mine = entry(reset, section, d.expires!)!;
      mine.hide.forEach((h, i) => (h.selector = was.hide[i].selector));
    }
  }
  if (!isDeepStrictEqual(reset.sections, base.sections))
    problems.push("sections.json differs from the base beyond D9's selector");
  return problems;
}

/**
 * A committed spec.json, unpacked for comparison once it is exactly its own
 * canonical pack: an unknown field or an unused table entry, which unpacking
 * would drop, fails here instead.
 */
function specOf(text: string, where: string): SpecFile {
  const spec = unpackSpec(text);
  if (packSpec(spec) !== text)
    throw new Error(
      `${where}: spec.json is not its canonical pack (a field or table entry unpacking would drop)`
    );
  return spec;
}

/** A spec.json text with one packed board changed in memory. */
function repacked(
  text: string,
  board: string,
  change: (packed: {
    table: Record<string, unknown>;
    captures: Record<string, Record<string, unknown>>;
  }) => void
): string {
  const raw = JSON.parse(text) as {
    boards: Record<string, Parameters<typeof change>[0]>;
  };
  change(raw.boards[board]);
  return stableJson(raw, 4);
}

/** The boards directory with one board's source replaced, for a control. */
function boardsWith(board: string, source: string): string {
  const dir = tmp("fidelity-control-");
  for (const f of readdirSync(BOARDS))
    if (f !== "ref" && f !== board)
      symlinkSync(path.join(BOARDS, f), path.join(dir, f));
  writeFileSync(path.join(dir, board), source);
  return dir;
}

/**
 * One planned capture rendered as regen renders it, from `dir`, with the
 * given hides; `inspect` reads the page once the state is measured.
 */
async function renderPlan<T>(
  browser: Browser,
  dir: string,
  inputs: BoardInputs,
  runtime: Buffer,
  board: string,
  bt: BoardTheme,
  plan: PlannedCapture,
  hide: Hide[],
  inspect: (page: Page) => Promise<T>
): Promise<{ capture: Capture; seen: T }> {
  const { manifest, sections } = inputs;
  const evidence = sections.rows.filter(
    (r) => r.undrawn?.[bt.width] === board && !bt.rows.includes(r)
  );
  const queries = rowQueries([...bt.rows, ...evidence], sections.rows, "board");
  const refused: string[] = [];
  const ctx = await boardContext(
    browser,
    sections,
    dir,
    manifest,
    runtime,
    { width: bt.width, reducedMotion: plan.rm },
    refused
  );
  try {
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await load(page, `${BOARD_ORIGIN}/${board}`, sections.clock);
    const capture = await captureState(
      page,
      sections,
      queries,
      { state: plan.state, theme: bt.theme, toggle: bt.toggle },
      "board",
      { hide, allMotion: plan.rm }
    );
    const seen = await inspect(page);
    expect(errors, `${board} ${plan.key}`).toEqual([]);
    expect(refused, `${board} ${plan.key}`).toEqual([]);
    return { capture, seen };
  } finally {
    await ctx.close();
  }
}

/** The hides a plan applies for one deviation's entries, on these rows. */
function hidesOf(
  inputs: BoardInputs,
  rows: Row[],
  plan: PlannedCapture,
  where: { width: string; theme: string },
  id: string
): string[] {
  const { deviations, merged } = inputs.register;
  const state = stateName(plan.state, { rm: plan.rm });
  return hiddenFor(deviations, merged, rows, { ...where, state }, [id]).map(
    (h) => h.selector
  );
}

/** The key boxes of a row measure, by label, one line per key. */
const keyBoxes = (row: RowMeasure) =>
  row.keys.map((k) => `${k.key} ${k.label} ${k.box.join(",")}`);

/** The axes on which two key boxes differ by more than the key tolerance. */
const keyDrift = (a: KeyMeasure, b: KeyMeasure) =>
  (["x", "y", "width", "height"] as const).filter(
    (_, i) => Math.abs(a.box[i] - b.box[i]) > TOLERANCE.key
  );

/**
 * D15 as the owner signed it (2026-11-26) and kept it (2026-11-30): every
 * cell, its expiry included.
 */
const D15_SIGNED: Deviation = {
  id: "D15",
  section: ["home/plate-dashboards"],
  state: ["default", "default-rm"],
  width: ["1440", "390"],
  theme: ["light", "dark"],
  property: "later",
  board: 'a[href="#seth"], a[href="#christine"]',
  built: "text",
  from: 'the credit line "Built by Seth · Tested by Christine" ships as plain text until PRV-8 links the names',
  accepted: "owner, 2026-11-26",
  expires: "PRV-8",
};

/** How a register's D15 differs from the signed row, one line per cell. */
function d15Problems(deviations: Deviation[]): string[] {
  const d = deviations.find((x) => x.id === "D15");
  if (!d) return ["D15 is not in the register"];
  return (Object.keys(D15_SIGNED) as (keyof Deviation)[])
    .filter((k) => JSON.stringify(d[k]) !== JSON.stringify(D15_SIGNED[k]))
    .map(
      (k) =>
        `D15 ${k}: expected ${JSON.stringify(D15_SIGNED[k])}, got ${JSON.stringify(d[k])}`
    );
}

/**
 * Sections as they were before PRV-28: without its omit lists, the dark
 * opener's and range's load-motion source, and D15's entry in the
 * Dashboards plate's later list.
 */
function withoutPrv28(sections: Sections): Sections {
  const out = structuredClone(sections);
  for (const row of out.rows) {
    delete row.omit;
    if (LOAD_ROWS.includes(row.id)) delete row.sources["1440"]?.dark.loadMotion;
    if (row.id === DASHBOARDS && row.later) {
      row.later = row.later.filter((l) => l.ticket !== "PRV-8");
      if (!row.later.length) delete row.later;
    }
  }
  return out;
}

/**
 * Sections for serving a board as the site: only `id` is built, at `/`;
 * every row's site selectors are its board ones, the site's palette is read
 * where the board's is, the theme needs no toggle (the page is the board of
 * that theme), and the row opens no views.
 */
function servedSections(sections: Sections, id: string): Sections {
  const out = structuredClone(sections);
  out.rows = out.rows.map((r) => ({
    ...r,
    built: r.id === id,
    route: r.id === id ? "/" : r.route,
    site: r.board,
    keys: r.keys
      ? Object.fromEntries(
          Object.entries(r.keys).map(([n, k]) => [n, { ...k, site: k.board }])
        )
      : undefined,
    links: r.id === id ? undefined : r.links,
  }));
  out.tokens = { ...out.tokens, site: out.tokens.board };
  out.theme = { light: [], dark: [] };
  return out;
}

/**
 * A board page served as a site: `html` at `/`, the pinned runtime, the
 * board photos and the committed fonts, all from the one origin.
 */
async function boardSite(
  html: string,
  runtime: Buffer
): Promise<{ url: string; close: () => Promise<void> }> {
  const fonts = path.join(BOARDS, "fonts");
  const manifest = readJson<Manifest>(path.join(BOARDS, "manifest.json"));
  const page = html.replace(
    /href="https:\/\/fonts\.googleapis\.com\/css2\?[^"]*"/,
    'href="/fonts.css"'
  );
  expect(page, "the board's font stylesheet").not.toBe(html);
  const css = readFileSync(path.join(fonts, manifest.fontCss), "utf8").replace(
    /https:\/\/fonts\.gstatic\.com\/s\/[^)]*\/([^/)]+\.woff2)/g,
    "/fonts/$1"
  );
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://site.local");
    const send = (body: Buffer | string, type: string) => {
      res.writeHead(200, { "content-type": type, "cache-control": "no-store" });
      res.end(body);
    };
    const rel = decodeURIComponent(url.pathname);
    if (rel === "/") return send(page, contentType("x.html"));
    if (rel === "/fonts.css") return send(css, contentType("x.css"));
    if (rel === "/support.js") return send(runtime, contentType("x.js"));
    const font = /^\/fonts\/([^/]+\.woff2)$/.exec(rel)?.[1];
    if (font && font in manifest.fonts)
      return send(readFileSync(path.join(fonts, font)), contentType(font));
    const img = /^\/img\/([^/]+)$/.exec(rel)?.[1];
    if (img && img in manifest.images)
      return send(
        readFileSync(path.join(BOARDS, "img", img)),
        contentType(img)
      );
    res.writeHead(404);
    res.end();
  });
  const port = await freePort();
  await new Promise<void>((resolve) =>
    server.listen(port, "127.0.0.1", resolve)
  );
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

/** PRV-28's ticket: its PR-boundary checks run on the PR that adds it. */
const PRV28_TICKET = "docs/tickets/PRV-28.md";
const PRV28_ONLY = "PRV-28's checks run on the PR that adds its ticket";
/** The paths PRV-28's PR may change, beside scripts/boards/ and ref/. */
const PRV28_SCOPE = [
  "docs/boards/deviations.md",
  "docs/boards/sections.json",
  "docs/boards/spec.json",
  "e2e/fidelity-harness.spec.ts",
  PRV28_TICKET,
];
const RANGE_LIGHT = "range-light-desktop.dc.html";
const RANGE_DARK = "range-dark-desktop.dc.html";
const RANGE_PHONE = "range-phone.dc.html";
const RANGE_BOARDS = [RANGE_LIGHT, RANGE_DARK, RANGE_PHONE];
/**
 * The merged list AC2's planted cases read: PRV-30's, before any expiring
 * ticket merges. Every stage is then read, so the variants they plant into
 * stay read whatever merged.json says later.
 */
const PRV30_PRE_EXPIRY_MERGED = ["PRV-4"];
/** The last committed spec with a reference for every expiry stage. */
const PRE_EXPIRY_SPEC =
  "13e1121e96cdf3df6b7aed456e28c4886764bf0d:docs/boards/spec.json";
/** The boards PRV-28 regenerates: the range boards and the work boards. */
const PRV28_BOARDS = [
  ...RANGE_BOARDS,
  "pages-work-desktop.dc.html",
  "pages-work-phone.dc.html",
];
/** The rows whose dark desktop load motion is the light board's. */
const LOAD_ROWS = ["home/opener", "home/range"];
/** The opening animation's motions. */
const LOAD_NAMES = ["rise", "fade-in", "stage-in"];
const DASHBOARDS = "home/plate-dashboards";
const CREDIT = "Built by Seth · Tested by Christine";
const CREDIT_LINKS = 'a[href="#seth"], a[href="#christine"]';
/** The signed copy rows that leave their whole element out. */
const OMITTED = ["D3", "D4", "D6", "D7", "D8"];

/** Whether the run is PRV-28's PR: its head adds the ticket. */
const onPrv28 = (range: PrRange | null) =>
  !!range &&
  !existsAt(range.base, PRV28_TICKET) &&
  existsAt(range.head, PRV28_TICKET);

/** A capture key with one later deviation taken out of its pending list. */
function keyWithout(key: string, id: string): string {
  const m = /^([^/]+)\/(.+?)(?:\+pre-([^-]+))?(-rm)?$/.exec(key);
  if (!m) throw new Error(`not a capture key: ${key}`);
  const pending = (m[3]?.split("+") ?? []).filter((d) => d !== id);
  return `${m[1]}/${stateName(m[2], { rm: !!m[4], pending })}`;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A board's source without the given marker and Christine-line texts, as a
 * build that never ships them: the "Sample" badge (its data flag off), the
 * "Illustrative wording" marker's span, and a Christine line's whole footer
 * (its icon, its paragraph and any marker in it). Each text the board draws
 * is found exactly as often as expected, or the fixture fails.
 */
function withoutTexts(html: string, texts: string[], board: string): string {
  let out = html;
  const swap = (re: RegExp, by: string, text: string) => {
    const n = out.match(re)?.length ?? 0;
    expect(n, `${board} ${text}`).toBeGreaterThan(0);
    out = out.replace(re, by);
  };
  const marker = /\s*<span [^>]*>Illustrative wording<\/span>/g;
  const lines = texts.filter((t) => t.startsWith("Checked by Christine. "));
  for (const text of texts) {
    if (text === "Sample") {
      if (/sample: p\.sample\b/.test(out))
        swap(/sample: p\.sample\b/g, "sample: false", text);
    } else if (text === "Illustrative wording") {
      if (out.includes(text)) swap(marker, "", text);
    }
  }
  // A line whose marker stays (a fixture that shows only the marker) loses
  // its text but keeps its footer; otherwise the whole footer goes.
  const keepsMarker =
    !texts.includes("Illustrative wording") &&
    out.includes("Illustrative wording");
  for (const text of lines) {
    const tail = text.slice("Checked by Christine. ".length);
    if (!out.includes(tail)) continue;
    const line = `<strong style="font-weight: 600;">Checked by Christine\\.</strong> ${escapeRe(tail)}`;
    const footer = new RegExp(
      `\\s*<div style="[^"]*">\\s*<svg aria-hidden="true"(?:(?!</svg>)[\\s\\S])*</svg>\\s*<p style="margin: 0;">${line}(?:<span [^>]*>Illustrative wording</span>)?</p>(?:\\s*<span [^>]*>Illustrative wording</span>)?\\s*</div>`,
      "g"
    );
    expect(out.match(footer)?.length ?? 0, `${board} ${text}`).toBe(1);
    const own = out.match(footer)![0];
    out = out.replace(footer, () =>
      keepsMarker && own.includes("Illustrative wording")
        ? own.replace(new RegExp(line), "")
        : ""
    );
  }
  return out;
}

/** A capture's entry with its shot paths left out (their digests stay). */
const withoutPaths = (capture: Capture) =>
  JSON.stringify(capture, (k, v: unknown) => (k === "shot" ? undefined : v));

/** A committed file under docs/boards/ at a commit, as bytes. */
function blobAt(sha: string, rel: string): Buffer {
  const out = spawnSync("git", ["show", `${sha}:docs/boards/${rel}`], {
    cwd: ROOT,
    env: cleanEnv(),
    maxBuffer: 1 << 28,
  });
  expect(out.status, rel).toBe(0);
  return out.stdout;
}

const PRV34_TICKET = "docs/tickets/PRV-34.md";
const PRV34_ONLY = "PRV-34's checks run on the PR that adds its ticket";
const REGISTER = "docs/boards/deviations.md";

/** Whether the run is PRV-34's PR: its head adds the ticket. */
const onPrv34 = (range: PrRange | null) =>
  !!range &&
  !existsAt(range.base, PRV34_TICKET) &&
  existsAt(range.head, PRV34_TICKET);

/**
 * PRV-34's scope: scripts/boards/ and the fidelity spec it feeds, the
 * register, the harness and the ticket.
 */
const inPrv34Scope = (f: string) =>
  f.startsWith("scripts/boards/") ||
  [
    "e2e/fidelity.spec.ts",
    REGISTER,
    "e2e/fidelity-harness.spec.ts",
    PRV34_TICKET,
  ].includes(f);

/**
 * What PRV-34's PR changes beyond its scope: each path outside it, and a
 * register that is not the base's text with the frame kind's description
 * added right before the catch-all property line and D17 added as the last
 * row.
 */
function prv34Problems(changed: string[], was: string, now: string): string[] {
  const out = changed
    .filter((f) => !inPrv34Scope(f))
    .map((f) => `${f}: outside PRV-34's scope`);
  const lines = now.split("\n");
  const start = lines.findIndex((l) => l.startsWith("- `frame` rows"));
  const end = lines.findIndex((l, i) => i > start && !l.startsWith("  "));
  const row = lines.findIndex((l) => /^\|\s*D17\s*\|/.test(l));
  const last = lines.map((l) => l.startsWith("|")).lastIndexOf(true);
  if (
    start < 0 ||
    !lines[end]?.startsWith("- Any other property") ||
    row !== last ||
    lines[row] !== D17_LINE ||
    lines.filter((_, i) => (i < start || i >= end) && i !== row).join("\n") !==
      was
  )
    out.push(`${REGISTER}: changes beyond the frame kind and D17`);
  return out;
}

/** The TOLERANCE block of a compare.ts. */
const tolerances = (source: string) =>
  /export const TOLERANCE = \{[^}]*\} as const;/.exec(source)?.[0] ?? "none";

/** A synthetic key for the pure frame-row tests. */
const synthKey = (key: string, box: Box4, ratio = false): KeyMeasure => ({
  key,
  label: key,
  box,
  color: "rgba(0, 0, 0, 1)",
  background: "rgba(0, 0, 0, 0)",
  border: "none",
  radius: "0px",
  ...(ratio ? { ratio: Math.round((box[2] / box[3]) * 10000) / 10000 } : {}),
});
/** A synthetic row measure. */
const synthRow = (
  box: Box4,
  keys: KeyMeasure[],
  copy = "Copy"
): RowMeasure => ({
  box,
  copy,
  keys,
  order: 0,
  shows: { photos: [], slides: [], scroll: [], pressed: [] },
});
/**
 * A row measure with its frame rows resolved: for each id, the key it is and
 * its box; the keys inside a frame are those whose box lies within it.
 */
const synthStill = (
  m: RowMeasure,
  frames: Record<string, [string | null, Box4]>,
  frameCopy = m.copy
): RowMeasure => ({
  ...m,
  frames: Object.fromEntries(
    Object.entries(frames).map(([id, [key, box]]) => [
      id,
      {
        count: 1,
        box,
        key,
        inner: m.keys
          .filter(
            (k) =>
              k.key !== key &&
              k.box[0] >= box[0] &&
              k.box[1] >= box[1] &&
              k.box[0] + k.box[2] <= box[0] + box[2] &&
              k.box[1] + k.box[3] <= box[1] + box[3]
          )
          .map((k) => k.key),
      },
    ])
  ),
  frameCopy,
});
/** One section compared as the check compares a row with frame rows. */
function framedLines(
  rows: Deviation | Deviation[],
  ref: RowMeasure,
  still: RowMeasure,
  site: RowMeasure,
  where: Where = { state: "default", width: "1440", theme: "light" }
): string[] {
  const list = Array.isArray(rows) ? rows : [rows];
  const section = list[0].section[0];
  const { frames, failures } = resolveFrames(
    section,
    where,
    list,
    ref,
    still,
    site
  );
  if (!frames.length) return failures.map(describeFailure);
  const framed = framedRows(frames, ref, still, site);
  return [
    ...failures,
    ...compareRow(section, where, framed.board, framed.site),
    ...compareFrames(section, where, frames),
  ].map(describeFailure);
}

/** A frame row for the page-level tests: the figure on each side. */
const FRAME_ROW: Deviation = {
  id: "F1",
  section: ["fx/gallery"],
  state: ["default"],
  width: ["1440"],
  theme: ["light"],
  property: "frame",
  board: "figure",
  built: "figure",
  from: "harness",
  accepted: "owner, 2026-12-01",
  expires: null,
};

/** D17 as AC4 writes it, with the owner's default-rm of 2026-12-02. */
const D17: Deviation = {
  id: "D17",
  section: ["post-work/article"],
  state: ["default", "default-rm"],
  width: ["1440", "390"],
  theme: ["light", "dark"],
  property: "frame",
  board: "figure",
  built: "figure:not([aria-busy])",
  from: "the post's diagram is Mermaid generated from its own MDX; the board draws a static flowchart (owner, 2026-12-01) (default-rm added by the owner, 2026-12-02)",
  accepted: "owner, 2026-12-01",
  expires: null,
};
const D17_LINE =
  "| D17 | post-work/article | default, default-rm | 1440, 390 | light, dark | `frame` | `figure` | `figure:not([aria-busy])` | the post's diagram is Mermaid generated from its own MDX; the board draws a static flowchart (owner, 2026-12-01) (default-rm added by the owner, 2026-12-02) | owner, 2026-12-01 | - |";

/** The fields in which a register row differs from D17 as AC4 writes it. */
const d17Problems = (d: Deviation) =>
  (Object.keys(D17) as (keyof Deviation)[]).filter(
    (k) => !isDeepStrictEqual(d[k], D17[k])
  );

// --- PRV-35: rows rows ------------------------------------------------------

const PRV35_TICKET = "docs/tickets/PRV-35.md";
const PRV35_ONLY = "PRV-35's checks run on the PR that adds its ticket";

/** Whether the run is PRV-35's PR: its head adds the ticket. */
const onPrv35 = (range: PrRange | null) =>
  !!range &&
  !existsAt(range.base, PRV35_TICKET) &&
  existsAt(range.head, PRV35_TICKET);

/**
 * PRV-35's scope (AC9): scripts/boards/ and the fidelity spec it feeds, the
 * register, the harness and the ticket.
 */
const inPrv35Scope = (f: string) =>
  f.startsWith("scripts/boards/") ||
  [
    "e2e/fidelity.spec.ts",
    REGISTER,
    "e2e/fidelity-harness.spec.ts",
    PRV35_TICKET,
  ].includes(f);

/**
 * What PRV-35's PR changes beyond its scope: each path outside it, and a
 * register that is not the base's text with the rows kind's description
 * added right before the catch-all property line and D18 added in number
 * order, right after D17.
 */
function prv35Problems(changed: string[], was: string, now: string): string[] {
  const out = changed
    .filter((f) => !inPrv35Scope(f))
    .map((f) => `${f}: outside PRV-35's scope`);
  const lines = now.split("\n");
  const start = lines.findIndex((l) => l.startsWith("- `rows` rows"));
  const end = lines.findIndex((l, i) => i > start && !l.startsWith("  "));
  const row = lines.findIndex((l) => /^\|\s*D18\s*\|/.test(l));
  if (
    start < 0 ||
    !lines[end]?.startsWith("- Any other property") ||
    row < 1 ||
    !/^\|\s*D17\s*\|/.test(lines[row - 1]) ||
    lines[row] !== D18_LINE ||
    lines.filter((_, i) => (i < start || i >= end) && i !== row).join("\n") !==
      was
  )
    out.push(`${REGISTER}: changes beyond the rows kind and D18`);
  return out;
}

/** D18 as AC5 writes it, with the states the 2026-12-02 amendment decided. */
const D18: Deviation = {
  id: "D18",
  section: ["blog-work/list"],
  state: [
    "default",
    "default-rm",
    "filter-tt",
    "filter-tt-rm",
    "filter-cc",
    "filter-cc-rm",
    "filter-site",
    "filter-site-rm",
    "filter-workflow",
    "filter-workflow-rm",
  ],
  width: ["1440", "390"],
  theme: ["light", "dark"],
  property: "rows",
  board: "ol > sc-for > li",
  built: "ol > li",
  from: "blog lists hold posts published after the boards were drawn; each extra post must look like a board row (owner, 2026-12-02)",
  accepted: "owner, 2026-12-02",
  expires: null,
};
const D18_LINE =
  "| D18 | blog-work/list | default, default-rm, filter-tt, filter-tt-rm, filter-cc, filter-cc-rm, filter-site, filter-site-rm, filter-workflow, filter-workflow-rm | 1440, 390 | light, dark | `rows` | `ol > sc-for > li` | `ol > li` | blog lists hold posts published after the boards were drawn; each extra post must look like a board row (owner, 2026-12-02) | owner, 2026-12-02 | - |";

/** The fields in which a register row differs from D18 as AC5 writes it. */
const d18Problems = (d: Deviation) =>
  (Object.keys(D18) as (keyof Deviation)[]).filter(
    (k) => !isDeepStrictEqual(d[k], D18[k])
  );

/**
 * The amendment's inventory (AC1): each covered state's board rows and its
 * count line, at both widths, as the reference measures them.
 */
const D18_INVENTORY: Record<string, { rows: number; count: string }> = {
  default: { rows: 20, count: "20 posts" },
  "filter-tt": { rows: 9, count: "9 of 20 posts" },
  "filter-cc": { rows: 4, count: "4 of 20 posts" },
  "filter-site": { rows: 3, count: "3 of 20 posts" },
  "filter-workflow": { rows: 4, count: "4 of 20 posts" },
};
/** The count key's box by width: filtered or not at 1440, one at 390. */
const D18_COUNT_BOX = (width: string, filtered: boolean): Box4 =>
  width === "390"
    ? [16, 300, 358, 20]
    : filtered
      ? [1227, 304, 93, 24]
      : [1259, 304, 61, 24];

/** A post row on a synthetic blog list (PRV-35), with optional styles. */
interface ListPost {
  /** The title link's href; null draws the title without a link. */
  href: string | null;
  title: string;
  /** null leaves the date out. */
  date?: string | null;
  desc?: string;
  /** Inline styles of the row, its title, its summary, its date. */
  li?: string;
  h2?: string;
  x?: string;
  d?: string;
  /** The project, as a link (plain "Project" text when unset), and its style. */
  project?: string;
  p?: string;
  /** Markup added at the end of the row. */
  extra?: string;
}
/** Titles of varied length, as a board's are: "Post A and more"... */
const listPost = (n: string, more: Partial<ListPost> = {}): ListPost => ({
  href: `/blog/${n}`,
  title: `Post ${n.toUpperCase()}${" and more".repeat(n.charCodeAt(0) % 3)}`,
  date: `${n} Sep`,
  desc: `About ${n}.`,
  ...more,
});
const LIST_KEYS = {
  heading: "h1, h2",
  control: "a[href]",
  text: "p",
  image: "img",
};
/** The synthetic site's posts: /blog/a to /blog/z. */
const LIST_POSTS = new Set(
  [..."abcdefghijklmnopqrstuvwxyz"].map((n) => `/blog/${n}`)
);
/** The synthetic pages' site, served by the browser, never a server. */
const LIST_ORIGIN = "http://list.invalid";
const LIST_WHERE: Where = { state: "default", width: "1440", theme: "light" };
/** A signed rows row for the synthetic list: its rows on both sides. */
const LIST_ROW: Deviation = {
  id: "R1",
  section: ["s"],
  state: ["default"],
  width: ["1440"],
  theme: ["light"],
  property: "rows",
  board: "ol > sc-for > li",
  built: "ol > li",
  from: "harness",
  accepted: "owner, 2026-12-02",
  expires: null,
};
/**
 * A synthetic blog list page: section `s` (a heading, a right-aligned count
 * line, the posts as grid rows of date, title and summary, and project) and
 * section `n` after it. `css` is added to the page's styles; `countLabel`
 * gives the count line an accessible label; `repeat` puts the rows in an
 * sc-for, as a board repeats them.
 */
function listHtml(
  posts: ListPost[],
  count: string,
  css = "",
  countLabel?: string,
  repeat = false
): string {
  const rows = posts
    .map(
      (p) =>
        `<li style="${p.li ?? ""}">` +
        (p.date === null ? "" : `<p style="${p.d ?? ""}">${p.date}</p>`) +
        `<div><h2 style="${p.h2 ?? ""}">` +
        (p.href === null ? p.title : `<a href="${p.href}">${p.title}</a>`) +
        `</h2><p class="x" style="${p.x ?? ""}">${p.desc}</p></div>` +
        `<p class="p" style="${p.p ?? ""}">` +
        (p.project ? `<a href="/p">${p.project}</a>` : "Project") +
        `</p>${p.extra ?? ""}</li>`
    )
    .join("");
  return (
    "<style>body{margin:0;font:16px/24px sans-serif}" +
    "#s{width:800px;padding:20px 20px 40px}#s h1{margin:0;font:700 40px/48px serif}" +
    ".c{display:flex;justify-content:flex-end}.c p{margin:0;color:#555}" +
    "ol{list-style:none;margin:16px 0 0;padding:0}" +
    "li{display:grid;grid-template-columns:100px 480px 160px;column-gap:20px;padding:24px 0;border-top:1px solid #ccc}" +
    "h2{margin:0;font:600 24px/32px serif}h2 a{color:#123}li p{margin:0}" +
    `.x{margin-top:8px}.p{text-align:right}#n{padding:20px}#n h2{font-size:20px}${css}</style>` +
    `<section id="s"><h1>Writing</h1><div class="c"><p aria-live="polite"${countLabel ? ` aria-label="${countLabel}"` : ""}>${count}</p></div>` +
    `<ol>${repeat ? `<sc-for>${rows}</sc-for>` : rows}</ol></section><section id="n"><h2>Next</h2></section>`
  );
}
/** Each post the synthetic board's data links to, as a board's script. */
const listTitles = (posts: { title: string; href: string | null }[]) =>
  boardTitles(
    `const posts = ${JSON.stringify(posts.map((p) => ({ title: p.title, href: p.href })))};`
  );
/**
 * A synthetic page's capture: sections `s` and `n`, the rows `lists` asks
 * for in `s`, and the motion of a fade on each element `animate` names
 * (selector, duration in ms).
 */
async function listCapture(
  browser: Browser,
  html: string,
  lists: { id: string; selector: string }[] = [],
  animate: [string, number][] = []
): Promise<Capture> {
  const page = await browser.newPage({ viewport: { width: 900, height: 800 } });
  try {
    await page.addInitScript({ path: INPAGE });
    // On a site of its own, so its links resolve as a built page's do.
    await page.route(`${LIST_ORIGIN}/**`, (route) =>
      route.fulfill({ contentType: "text/html", body: html })
    );
    await page.goto(`${LIST_ORIGIN}/blog/work`);
    return await page.evaluate(
      async ({ lists, keys, animate }) => {
        const f = (
          window as unknown as {
            __fidelity: {
              motionStart(): void;
              motionBegun(): Promise<void>;
              motionTake(s: unknown): Motion[];
              measure(s: unknown): Capture;
            };
          }
        ).__fidelity;
        const spec = {
          rows: [
            { id: "s", selector: "#s", exclude: [], named: [], lists },
            { id: "n", selector: "#n", exclude: [], named: [] },
          ],
          keys,
        };
        f.motionStart();
        for (const [selector, duration] of animate)
          document
            .querySelector(selector)!
            .animate([{ opacity: 0 }, { opacity: 1 }], {
              duration,
              id: "fade",
            });
        await new Promise((r) => setTimeout(r, 50));
        // A fade not yet begun holds its element at opacity 0, out of the
        // keys, the copy and the rows: on a starved host 50 ms can pass
        // without a frame (PRV-39).
        await f.motionBegun();
        const motion = f.motionTake(spec);
        const cap = f.measure(spec);
        cap.rows.n = { ...cap.rows.n!, order: 1 };
        return { ...cap, motion };
      },
      { lists, keys: LIST_KEYS, animate }
    );
  } finally {
    await page.close();
  }
}
/**
 * A synthetic list compared as the check compares it: the rows rows in
 * force (`rows`, through activeDeviations and listRowsFor with `merged`),
 * each resolved on both sides, then section `s` (copy, boxes, keys), its
 * motion and the gap line to `n`. `board` and `site` are the pages; the
 * board's data is `titles` (by default the board's own posts).
 */
async function listLines(
  browser: Browser,
  board: {
    posts: ListPost[];
    count: string;
    css?: string;
    animate?: [string, number][];
  },
  site: {
    posts: ListPost[];
    count: string;
    css?: string;
    animate?: [string, number][];
    /** The count line's accessible label, beside its visible text. */
    countLabel?: string;
  },
  opts: {
    rows?: Deviation[];
    merged?: string[];
    total?: number | null;
    titles?: { title: string; href: string | null }[];
    where?: Where;
  } = {}
): Promise<string[]> {
  const where = opts.where ?? LIST_WHERE;
  const active = listRowsFor(
    activeDeviations(opts.rows ?? [LIST_ROW], opts.merged ?? []),
    "s",
    where
  );
  const ref = await listCapture(
    browser,
    listHtml(board.posts, board.count, board.css, undefined, true),
    active.map((d) => ({ id: d.id, selector: d.board })),
    board.animate
  );
  const cap = await listCapture(
    browser,
    listHtml(site.posts, site.count, site.css, site.countLabel),
    active.map((d) => ({ id: d.id, selector: d.built })),
    site.animate
  );
  const failures: Failure[] = [];
  let listed: Listed | null = null;
  for (const d of active) {
    const r = resolveRows(
      "s",
      where,
      d,
      ref.rows.s!,
      listTitles(opts.titles ?? board.posts),
      ref.rows.s!,
      cap.rows.s!,
      opts.total === undefined ? site.posts.length : opts.total,
      LIST_POSTS
    );
    failures.push(...r.failures);
    listed = r.listed;
  }
  const bareRef = { ...ref.rows.s! };
  delete bareRef.lists;
  delete bareRef.listCounts;
  delete bareRef.keyText;
  delete bareRef.listCopy;
  delete bareRef.keyEls;
  failures.push(
    ...compareRow("s", where, bareRef, listed?.site ?? cap.rows.s!)
  );
  const row = { id: "s" } as Row;
  const bound = listed
    ? boundMotion(
        "s",
        where,
        rowMotion(cap.motion, row),
        listed.siteNames,
        listed.held,
        cap.rows.s!.keyEls ?? {}
      )
    : null;
  failures.push(
    ...(bound?.failures ?? []),
    ...compareMotion(
      "s",
      where,
      rowMotion(ref.motion, row),
      bound?.motion ??
        rowMotion(cap.motion, row).map((m) => {
          const rest = { ...m };
          delete rest.in;
          delete rest.at;
          return rest;
        })
    )
  );
  failures.push(
    ...compareLayout(
      where,
      ["s", "n"],
      new Set(["s", "n"]),
      ref,
      foldCapture(
        cap,
        listed ? [{ row: "s", folds: listed.folds, holders: ["s"] }] : []
      )
    )
  );
  return failures.map(describeFailure);
}

// What each rows-capped plant reports (each shown failing once before it passed).
/** The second row's date in another colour. */
const PLANT_COLOUR = [
  "s [default, 1440, light] key text:2 color: expected rgba(85, 85, 85, 1), got rgba(170, 0, 0, 1)",
];
/** The first row's title a size larger: its width follows its text, its size does not. */
const PLANT_SIZE = [
  "s [default, 1440, light] key control:1 font-size: expected 18, got 20",
];
/** The second row 8px taller above: every edge below its top. */
const PLANT_SPACING = [
  "s [default, 1440, light] rows R2 row 2 box height: expected 59, got 67",
  "s [default, 1440, light] rows R2 row 3 box top: expected 202, got 210",
  "s [default, 1440, light] box height: expected 301, got 309",
  "s [default, 1440, light] key control:2 y: expected 163, got 171",
  "s [default, 1440, light] key control:3 y: expected 222, got 230",
  "s [default, 1440, light] key text:2 y: expected 160, got 168",
  "s [default, 1440, light] key text:3 y: expected 160, got 168",
  "s [default, 1440, light] key text:4 y: expected 219, got 227",
  "s [default, 1440, light] key text:5 y: expected 219, got 227",
  "s [default, 1440, light] gap control:1 to text:2: expected 36, got 44",
];
/** The third row's title 12px wider than its text. */
const PLANT_PADDING = [
  "s [default, 1440, light] rows R2 row 3 control:3 width: expected 50.5, plus its text's 154.34, got 216.84",
  "s [default, 1440, light] rows R2 row 3 text:5 text style: expected inside 1: padding-right 0px, got padding-right 12px",
  "s [default, 1440, light] key control:3 width: expected 50.5, got 216.84",
];
/** A fourth row: the panel is compared as if unsigned. */
const PLANT_FOURTH = [
  "s [default, 1440, light] rows R2 count: expected 3 rows, as the board draws, got 4",
  "s [default, 1440, light] box height: expected 301, got 360",
  's [default, 1440, light] copy: expected "Writing All 9 posts a Nov 2026 Post A and more b Nov 2026 Post B and more and more c Nov 2026 Post C", got "Writing All 10 posts z Nov 2026 Post Z and more and more a Nov 2026 Post A and more b Nov 2026 Post B and more and more c Nov 2026 Post C"',
  "s [default, 1440, light] key control:0 x: expected 744.14, got 735.8",
  "s [default, 1440, light] key control:0 width: expected 75.86, got 84.2",
  "s [default, 1440, light] key control:1 width: expected 126.19, got 204.84",
  "s [default, 1440, light] key control:2 width: expected 204.84, got 126.19",
  "s [default, 1440, light] key control:3 width: expected 50.5, got 204.84",
  "s [default, 1440, light] key control:4: expected none, got Post C",
  "s [default, 1440, light] key text:6: expected none, got c Nov 2026",
  "s [default, 1440, light] key text:7: expected none, got Post C",
];
/** Two rows: the panel is compared as if unsigned. */
const PLANT_SECOND = [
  "s [default, 1440, light] rows R2 count: expected 3 rows, as the board draws, got 2",
  "s [default, 1440, light] box height: expected 301, got 242",
  's [default, 1440, light] copy: expected "Writing All 9 posts a Nov 2026 Post A and more b Nov 2026 Post B and more and more c Nov 2026 Post C", got "Writing All 9 posts a Nov 2026 Post A and more b Nov 2026 Post B and more and more"',
  "s [default, 1440, light] key control:3: expected Post C, got missing",
  "s [default, 1440, light] key text:4: expected c Nov 2026, got missing",
  "s [default, 1440, light] key text:5: expected Post C, got missing",
];
/** The count's last word changed. */
const PLANT_LABEL_WORD = [
  's [default, 1440, light] rows R2 count: expected "All <n> posts", got "All 10 articles"',
  's [default, 1440, light] copy: expected "Writing All 9 posts a Nov 2026 Post A and more b Nov 2026 Post B and more and more c Nov 2026 Post C", got "Writing All 10 articles a Nov 2026 Post A and more b Nov 2026 Post B and more and more c Nov 2026 Post C"',
  "s [default, 1440, light] key control:0 x: expected 744.14, got 723.27",
  "s [default, 1440, light] key control:0 width: expected 75.86, got 96.73",
];
/** The count's first word changed. */
const PLANT_LABEL_LEAD = [
  's [default, 1440, light] rows R2 count: expected "All <n> posts", got "Every 10 posts"',
  's [default, 1440, light] copy: expected "Writing All 9 posts a Nov 2026 Post A and more b Nov 2026 Post B and more and more c Nov 2026 Post C", got "Writing Every 10 posts a Nov 2026 Post A and more b Nov 2026 Post B and more and more c Nov 2026 Post C"',
  "s [default, 1440, light] key control:0 x: expected 744.14, got 714.09",
  "s [default, 1440, light] key control:0 width: expected 75.86, got 105.91",
];
/** The count with a full stop. */
const PLANT_LABEL_STOP = [
  's [default, 1440, light] rows R2 count: expected "All <n> posts", got "All 10 posts."',
  's [default, 1440, light] copy: expected "Writing All 9 posts a Nov 2026 Post A and more b Nov 2026 Post B and more and more c Nov 2026 Post C", got "Writing All 10 posts. a Nov 2026 Post A and more b Nov 2026 Post B and more and more c Nov 2026 Post C"',
  "s [default, 1440, light] key control:0 x: expected 744.14, got 731.64",
  "s [default, 1440, light] key control:0 width: expected 75.86, got 88.36",
];
/** The count 6px wider than its text. */
const PLANT_LABEL_PADDING = [
  "s [default, 1440, light] rows R2 count width: expected 75.86, plus its text's 8.34, got 90.2",
  "s [default, 1440, light] rows R2 count text style: expected padding-left 0px, got padding-left 6px",
  's [default, 1440, light] copy: expected "Writing All 9 posts a Nov 2026 Post A and more b Nov 2026 Post B and more and more c Nov 2026 Post C", got "Writing All 10 posts a Nov 2026 Post A and more b Nov 2026 Post B and more and more c Nov 2026 Post C"',
  "s [default, 1440, light] key control:0 x: expected 744.14, got 729.8",
  "s [default, 1440, light] key control:0 width: expected 75.86, got 90.2",
];
/** The count's letter-spacing: its geometry follows its text, its tracking does not. */
const PLANT_LABEL_TRACKING = [
  "s [default, 1440, light] rows R2 count text style: expected letter-spacing normal, got letter-spacing 0.75px",
  "s [default, 1440, light] key control:0 letter-spacing: expected 0em, got 0.05em",
];
/** The count in another colour. */
const PLANT_LABEL_COLOUR = [
  "s [default, 1440, light] key control:0 color: expected rgba(17, 34, 51, 1), got rgba(170, 0, 0, 1)",
];
/** The next section's heading in another colour. */
const PLANT_NEXT = [
  "n [default, 1440, light] key heading:0 color: expected rgba(0, 0, 0, 1), got rgba(170, 0, 0, 1)",
];
/** The panel's heading in another colour. */
const PLANT_HEADING = [
  "s [default, 1440, light] key heading:0 color: expected rgba(0, 0, 0, 1), got rgba(170, 0, 0, 1)",
];
/** 8px more between the heading line and the list. */
const PLANT_GAP = [
  "s [default, 1440, light] rows R2 row 1 box top: expected 84, got 92",
  "s [default, 1440, light] rows R2 row 2 box top: expected 143, got 151",
  "s [default, 1440, light] rows R2 row 3 box top: expected 202, got 210",
  "s [default, 1440, light] box height: expected 301, got 309",
  "s [default, 1440, light] key control:1 y: expected 104, got 112",
  "s [default, 1440, light] key control:2 y: expected 163, got 171",
  "s [default, 1440, light] key control:3 y: expected 222, got 230",
  "s [default, 1440, light] key text:0 y: expected 101, got 109",
  "s [default, 1440, light] key text:1 y: expected 101, got 109",
  "s [default, 1440, light] key text:2 y: expected 160, got 168",
  "s [default, 1440, light] key text:3 y: expected 160, got 168",
  "s [default, 1440, light] key text:4 y: expected 219, got 227",
  "s [default, 1440, light] key text:5 y: expected 219, got 227",
  "s [default, 1440, light] gap control:0 to text:0: expected 37, got 45",
];
/** A case panel under a plain rows row: D18's own refusals. */
const PLANT_D18_PANEL = [
  "s [default, 1440, light] rows R2 board: expected post rows matching ol > li, each one the board repeats, got match 1 is not repeated",
  "s [default, 1440, light] rows R2 board: expected post rows matching ol > li, each one the board repeats, got match 2 is not repeated",
  "s [default, 1440, light] rows R2 board: expected post rows matching ol > li, each one the board repeats, got match 3 is not repeated",
  "s [default, 1440, light] rows R2 board: expected post rows (title links) in the reference, got none",
  "s [default, 1440, light] rows R2 built: expected one title link on every row, got row 1 links nothing",
  "s [default, 1440, light] rows R2 built: expected one title link on every row, got row 2 links nothing",
  "s [default, 1440, light] rows R2 built: expected one title link on every row, got row 3 links nothing",
  's [default, 1440, light] copy: expected "Writing All 9 posts a Nov 2026 Post A and more b Nov 2026 Post B and more and more c Nov 2026 Post C", got "Writing All 10 posts z Nov 2026 Post Z and more and more a Nov 2026 Post A and more b Nov 2026 Post B and more and more"',
  "s [default, 1440, light] key control:0 x: expected 744.14, got 735.8",
  "s [default, 1440, light] key control:0 width: expected 75.86, got 84.2",
  "s [default, 1440, light] key control:1 width: expected 126.19, got 204.84",
  "s [default, 1440, light] key control:2 width: expected 204.84, got 126.19",
  "s [default, 1440, light] key control:3 width: expected 50.5, got 204.84",
];
// What the Sol audit's four looser cases report (the final expected lines: some also triggered an older check).
const PLANT_ROW_EDGE = [
  "s [default, 1440, light] rows R2 row 1 box top: expected 84, got 76",
  "s [default, 1440, light] rows R2 row 1 box height: expected 59, got 67",
];
const PLANT_ROW_RULE = [
  "s [default, 1440, light] rows R2 row 1 border top: expected 1px solid rgba(204, 204, 204, 1), got none",
  "s [default, 1440, light] rows R2 row 2 border top: expected 1px solid rgba(204, 204, 204, 1), got none",
  "s [default, 1440, light] rows R2 row 3 border top: expected 1px solid rgba(204, 204, 204, 1), got none",
  "s [default, 1440, light] key control:3 y: expected 222, got 219",
  "s [default, 1440, light] key text:4 y: expected 219, got 216",
  "s [default, 1440, light] key text:5 y: expected 219, got 216",
];
const PLANT_ROW_RULE_COLOUR = [
  "s [default, 1440, light] rows R2 row 1 border top: expected 1px solid rgba(204, 204, 204, 1), got 1px solid rgba(0, 0, 0, 0)",
  "s [default, 1440, light] rows R2 row 2 border top: expected 1px solid rgba(204, 204, 204, 1), got 1px solid rgba(0, 0, 0, 0)",
  "s [default, 1440, light] rows R2 row 3 border top: expected 1px solid rgba(204, 204, 204, 1), got 1px solid rgba(0, 0, 0, 0)",
];
// Chromium 160 reports a missing outline's width as 3px (medium), not 0px.
const PLANT_ROW_PAINT = [
  "s [default, 1440, light] rows R2 row 1 paint: expected rgba(0, 0, 0, 0) | none | none | none 3px | 0px | 1, got rgba(238, 238, 238, 1) | none | none | none 3px | 0px | 1",
  "s [default, 1440, light] rows R2 row 2 paint: expected rgba(0, 0, 0, 0) | none | none | none 3px | 0px | 1, got rgba(238, 238, 238, 1) | none | none | none 3px | 0px | 1",
  "s [default, 1440, light] rows R2 row 3 paint: expected rgba(0, 0, 0, 0) | none | none | none 3px | 0px | 1, got rgba(238, 238, 238, 1) | none | none | none 3px | 0px | 1",
];
const PLANT_WORD_SPACING = [
  "s [default, 1440, light] rows R2 row 1 control:1 text style: expected word-spacing 0px, got word-spacing 4px",
];
const PLANT_DATE_SLIDE = [
  "s [default, 1440, light] rows R2 row 2 text:2 text x: expected 0 into its box, got 43.27",
  "s [default, 1440, light] rows R2 row 2 text:2 text style: expected text-align start, got text-align right",
];
const PLANT_EXTRA_COPY = [
  's [default, 1440, light] copy: expected "Writing All 9 posts a Nov 2026 Post A and more b Nov 2026 Post B and more and more c Nov 2026 Post C", got "Writing All 9 posts a Nov 2026 Post A and more b Nov 2026 Post B and more and more Sponsored c Nov 2026 Post C"',
];
const PLANT_COUNT_PADDING = [
  "s [default, 1440, light] rows R2 count text style: expected padding-right 0px, got padding-right 1.5px",
];
const PLANT_COUNT_PADDING_AFTER = [
  "s [default, 1440, light] rows R2 count text style: expected padding-right 0px, got padding-right 1.5px",
];
const PLANT_HEADING_PAST_COUNT = [
  "s [default, 1440, light] key heading:0 x: expected 127.86, got 139.2",
];
// What the recheck's five looser cases report, each paired with a probe the code
// before it (77d1369) passed without a word, or rejected though it was right.
const PLANT_ROW_BORDER_SIDE = [
  "s [default, 1440, light] rows R2 row 1 border top: expected 1px solid rgba(204, 204, 204, 1), got none",
  "s [default, 1440, light] rows R2 row 1 border bottom: expected none, got 1px solid rgba(204, 204, 204, 1)",
  "s [default, 1440, light] rows R2 row 2 border top: expected 1px solid rgba(204, 204, 204, 1), got none",
  "s [default, 1440, light] rows R2 row 2 border bottom: expected none, got 1px solid rgba(204, 204, 204, 1)",
  "s [default, 1440, light] rows R2 row 3 border top: expected 1px solid rgba(204, 204, 204, 1), got none",
  "s [default, 1440, light] rows R2 row 3 border bottom: expected none, got 1px solid rgba(204, 204, 204, 1)",
];
const PLANT_ROW_BORDER_COLOUR = [
  "s [default, 1440, light] rows R2 row 1 border top: expected 1px solid rgba(204, 204, 204, 1), got 1px solid rgba(170, 0, 0, 1)",
  "s [default, 1440, light] rows R2 row 2 border top: expected 1px solid rgba(204, 204, 204, 1), got 1px solid rgba(170, 0, 0, 1)",
  "s [default, 1440, light] rows R2 row 3 border top: expected 1px solid rgba(204, 204, 204, 1), got 1px solid rgba(170, 0, 0, 1)",
];
const PLANT_DATE_LIFT = [
  "s [default, 1440, light] rows R2 row 2 text:2 text y: expected 3 into its box, got 8",
  "s [default, 1440, light] rows R2 row 2 text:2 text style: expected 1 elements in it, got 2",
];
const PLANT_TITLE_SHADOW = [
  "s [default, 1440, light] rows R2 row 1 control:1 text style: expected text-shadow none, got text-shadow rgb(0, 0, 0) 1px 1px 0px",
  "s [default, 1440, light] rows R2 row 1 text:1 text style: expected inside 1: text-shadow none, got text-shadow rgb(0, 0, 0) 1px 1px 0px",
];
const PLANT_EXTRA_COPY_BOXLESS = [
  's [default, 1440, light] copy: expected "Writing All 9 posts a Nov 2026 Post A and more b Nov 2026 Post B and more and more c Nov 2026 Post C", got "Writing All 9 posts a Nov 2026 Post A and more b Nov 2026 Post B and more and more Sponsored c Nov 2026 Post C"',
];
const PLANT_COUNT_SAME_PADDING = [
  "s [default, 1440, light] rows R2 count text style: expected padding-right 0px, got padding-right 1.5px",
];
const PLANT_COUNT_SPAN_PADDING = [
  "s [default, 1440, light] rows R2 count text style: expected 1 elements in it, got 2",
];
const PLANT_COUNT_STACK = [
  "s [default, 1440, light] key heading:0 x: expected 127.86, got 140.09",
];
/** A blog list's extra row a size larger, under D18: as before rows-capped. */
const PLANT_D18_LIST = [
  "s [default, 1440, light] rows R1 extra /blog/x heading 1 font-size: expected 24, got 28",
  "s [default, 1440, light] rows R1 extra /blog/x control 1 font-size: expected 24, got 28",
  "s [default, 1440, light] rows R1 extra /blog/x control 1 spacing: expected 3 below the row's top, got 0",
];
// --- D18b: rows-capped rows (PRV-12 amendment) -------------------------------

/** A post row on a synthetic case-study posts panel, with optional styles. */
interface CappedPost {
  href: string;
  title: string;
  date: string;
  /** Inline styles of the row, its date, its title link. */
  li?: string;
  d?: string;
  a?: string;
  /** Extra markup inside the row, after its date and title. */
  x?: string;
  /** A span's styles around the date's text. */
  ds?: string;
}
const cappedPost = (n: string, more: Partial<CappedPost> = {}): CappedPost => ({
  href: `/blog/${n}`,
  title: `Post ${n.toUpperCase()}${" and more".repeat(n.charCodeAt(0) % 3)}`,
  date: `${n} Nov 2026`,
  ...more,
});
/** A signed rows-capped row for the synthetic panel. */
const CAPPED_ROW: Deviation = {
  id: "R2",
  section: ["s"],
  state: ["default"],
  width: ["1440"],
  theme: ["light"],
  property: "rows-capped",
  board: "ol > li",
  built: "ol > li",
  from: "harness",
  accepted: "owner, 2026-12-05",
  expires: null,
};
/**
 * A synthetic case-study posts panel, as the case boards draw it: section
 * `s` (a heading and an "All N posts" link on one line, the count at its
 * right, then the posts as grid rows of date and title link, none in an
 * sc-for) and section `n` after it. `css` is added to the page's styles.
 */
function cappedHtml(
  posts: CappedPost[],
  count: string,
  css = "",
  bare = false
): string {
  const rows = posts
    .map(
      (p) =>
        `<li style="border-top:1px solid var(--rule);${p.li ?? ""}"><p class="d" style="${p.d ?? ""}">${p.ds ? `<span style="${p.ds}">${p.date}</span>` : p.date}</p>` +
        `<p><a href="${p.href}" style="${p.a ?? ""}">${p.title}</a></p>${p.x ?? ""}</li>`
    )
    .join("");
  return (
    `<style>${bare ? "" : ":root{--rule:#ccc}"}body{margin:0;font:16px/24px sans-serif}` +
    "#s{width:800px;padding:20px 20px 40px}" +
    ".h{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:8px 32px}" +
    "#s h1{margin:0;font:700 40px/48px serif}.h a{font:600 15px/24px sans-serif;color:#123}" +
    "ol{list-style:none;margin:16px 0 0;padding:0}" +
    "li{display:grid;grid-template-columns:120px minmax(0,1fr);column-gap:32px;padding:16px 0}" +
    "li p{margin:0}.d{color:#555;font-size:15px}li a{font:600 18px/26px serif;color:#123;text-decoration:none}" +
    `#n{padding:20px}#n h2{margin:0;font:600 20px/28px serif}${css}</style>` +
    `<section id="s"><div class="h"><h1>Writing</h1><a href="/blog/work?project=p">${count}</a></div>` +
    `<ol>${rows}</ol></section><section id="n"><h2>Next</h2></section>`
  );
}
/**
 * A synthetic posts panel compared as the check compares it: the rows rows
 * in force (`rows`, through activeDeviations and listRowsFor), each
 * resolved against the board's own markup, then sections `s` and `n`
 * (copy, boxes, keys), their motion and the gap line between them.
 */
async function cappedLines(
  browser: Browser,
  board: { posts: CappedPost[]; count: string; css?: string },
  site: { posts: CappedPost[]; count: string; css?: string },
  opts: {
    rows?: Deviation[];
    /** The committed board's measure, from the board page's own. */
    still?: (m: RowMeasure) => RowMeasure;
  } = {}
): Promise<string[]> {
  const where = LIST_WHERE;
  const active = listRowsFor(
    activeDeviations(opts.rows ?? [CAPPED_ROW], []),
    "s",
    where
  );
  const ref = await listCapture(
    browser,
    cappedHtml(board.posts, board.count, board.css),
    active.map((d) => ({ id: d.id, selector: d.board }))
  );
  // The committed board: measured as the check measures it, without the
  // runtime, so the colour the rows' border is drawn in (`--rule`) is unset.
  const still = await listCapture(
    browser,
    cappedHtml(board.posts, board.count, board.css, true),
    active.map((d) => ({ id: d.id, selector: d.board }))
  );
  const cap = await listCapture(
    browser,
    cappedHtml(site.posts, site.count, site.css),
    active.map((d) => ({ id: d.id, selector: d.built }))
  );
  // The reference as spec.json holds it: no check-only measures.
  const bare = (m: RowMeasure) => {
    const out = { ...m };
    delete out.lists;
    delete out.listCounts;
    delete out.keyText;
    delete out.keyStyle;
    delete out.keyGlyph;
    delete out.listCopy;
    delete out.keyEls;
    return out;
  };
  const failures: Failure[] = [];
  let listed: Listed | null = null;
  for (const d of active) {
    const r = resolveRows(
      "s",
      where,
      d,
      bare(ref.rows.s!),
      new Map(),
      opts.still ? opts.still(still.rows.s!) : still.rows.s!,
      cap.rows.s!,
      site.posts.length,
      LIST_POSTS,
      { "--rule": "rgba(204, 204, 204, 1)" }
    );
    failures.push(...r.failures);
    listed = r.listed;
  }
  failures.push(
    ...compareRow("s", where, bare(ref.rows.s!), listed?.site ?? cap.rows.s!),
    ...compareRow("n", where, bare(ref.rows.n!), cap.rows.n!)
  );
  const row = { id: "s" } as Row;
  const bound = listed
    ? boundMotion(
        "s",
        where,
        rowMotion(cap.motion, row),
        listed.siteNames,
        listed.held,
        cap.rows.s!.keyEls ?? {}
      )
    : null;
  failures.push(
    ...(bound?.failures ?? []),
    ...compareMotion(
      "s",
      where,
      rowMotion(ref.motion, row),
      bound?.motion ?? rowMotion(cap.motion, row)
    ),
    ...compareLayout(
      where,
      ["s", "n"],
      new Set(["s", "n"]),
      ref,
      foldCapture(
        cap,
        listed ? [{ row: "s", folds: listed.folds, holders: ["s"] }] : []
      )
    )
  );
  return failures.map(describeFailure);
}

/**
 * A project row on a synthetic work list (PRV-43), drawn as the work boards
 * draw theirs: its name links to its page, a credit links to a person (no
 * entry of the data), and a case-study link names its page again.
 */
const PRV43_TICKET = "docs/tickets/PRV-43.md";

/** Whether the run is PRV-43's PR: its head adds the ticket. */
const onPrv43 = (range: PrRange | null) =>
  !!range &&
  !existsAt(range.base, PRV43_TICKET) &&
  existsAt(range.head, PRV43_TICKET);

interface OmitProject {
  slug: string;
  name: string;
  status: string;
  /** Its entry's marker in the board's data; null leaves the marker out. */
  sample: boolean | null;
  /** Inline style of the row. */
  li?: string;
  /** Markup added at the end of the row. */
  extra?: string;
}
const omitProject = (
  slug: string,
  sample: boolean | null,
  more: Partial<OmitProject> = {}
): OmitProject => ({
  slug,
  name: `Project ${slug.toUpperCase()}`,
  status: "Live",
  sample,
  ...more,
});
/** The synthetic board's list: real rows and samples, interleaved. */
const OMIT_BOARD = [
  omitProject("a", false),
  omitProject("x", true),
  omitProject("b", false),
  omitProject("y", true),
  omitProject("z", true),
  omitProject("c", false),
];
/** The rows the synthetic site ships: the board's real ones. */
const OMIT_REAL = OMIT_BOARD.filter((p) => !p.sample);
/**
 * Section `n`'s rows, drawn as `s`'s are (the same list markup, so a row
 * selector for `s` matches them too), with a marked row of its own.
 */
const OMIT_NEXT = [omitProject("w", true), omitProject("v", false)];
/** The board's script data for these projects, as a board holds it. */
const omitData = (projects: OmitProject[]) =>
  `<script type="text/x-dc" data-dc-script>const projects = ${JSON.stringify(
    projects.map((p) => ({
      name: p.name,
      href: `/work/${p.slug}`,
      ...(p.sample === null ? {} : { sample: p.sample }),
    }))
  )};</script>`;
const omitRowHtml = (p: OmitProject) =>
  `<li style="${p.li ?? ""}"><h2><a href="/work/${p.slug}">${p.name}</a></h2>` +
  `<p>${p.status}</p><p>Built by <a href="/seth">Seth</a></p>` +
  `<p class="cs"><a href="/work/${p.slug}/" aria-label="Case study: ${p.name}">Case study</a></p>` +
  `${p.extra ?? ""}</li>`;
/**
 * A synthetic work list page: section `s` (a heading, a count line and the
 * projects as grid rows) and section `n` after it (its own rows, in the same
 * markup), or inside it with `nested`. The board's data is `script` when
 * given, else the data of `data` (by default every row drawn).
 */
function omitHtml(
  projects: OmitProject[],
  opts: {
    count: string;
    next?: OmitProject[];
    data?: OmitProject[];
    script?: string;
    list?: string;
    nested?: boolean;
    css?: string;
  }
): string {
  const next = opts.next ?? OMIT_NEXT;
  const n = `<section id="n"><h2>More</h2><ol>${next.map(omitRowHtml).join("")}</ol></section>`;
  const script = opts.script ?? omitData(opts.data ?? [...projects, ...next]);
  return (
    "<style>body{margin:0;font:16px/24px sans-serif}section{width:800px;padding:20px}" +
    "h1{margin:0;font:700 40px/48px serif}.c{margin:8px 0 0;color:#555}" +
    "ol{list-style:none;margin:16px 0 0;padding:0}" +
    "li{display:grid;grid-template-columns:200px 100px 200px 1fr;column-gap:20px;padding:20px 0;border-top:1px solid #ccc}" +
    `h2{margin:0;font:600 22px/30px serif}li p{margin:0}.cs{text-align:right}${opts.css ?? ""}</style>` +
    `<section id="s"><h1>Every project</h1><p class="c" aria-live="polite">${opts.count}</p>` +
    `<ol>${projects.map(omitRowHtml).join("")}${opts.list ?? ""}</ol>${opts.nested ? n : ""}</section>` +
    `${opts.nested ? "" : n}${script}`
  );
}
/** The synthetic list's sections, each on its own. */
const OMIT_ROWS: Row[] = ["s", "n"].map((id) => ({
  id,
  section: id,
  route: "/work",
  ticket: "PRV-43",
  built: true,
  board: `#${id}`,
  site: `#${id}`,
  sources: {
    "1440": {
      light: { board: "omit.dc.html", theme: "drawn" },
      dark: { board: "omit.dc.html", theme: "toggle" },
    },
    "390": null,
  },
  states: ["default", "filter-x"],
}));
const OMIT_SECTIONS: Sections = {
  version: 1,
  clock: "2026-11-20T12:00:00+08:00",
  timezone: "Asia/Manila",
  viewports: {
    "1440": { width: 900, height: 1000 },
    "390": { width: 390, height: 844 },
  },
  theme: { light: [], dark: [] },
  keys: LIST_KEYS,
  states: { "filter-x": { steps: [] } },
  tokens: { board: "body", site: "body", names: [] },
  rows: OMIT_ROWS,
};
const OMIT_WHERE: Where = { state: "default", width: "1440", theme: "light" };
/** A signed rows-omitted row for the synthetic list's section `s`. */
const OMIT_ROW: Deviation = {
  id: "O1",
  section: ["s"],
  state: ["default"],
  width: ["1440"],
  theme: ["light"],
  property: "rows-omitted",
  board: "`ol > li` where `sample` is true",
  built: "absent",
  from: "harness",
  accepted: "owner, 2026-12-07",
  expires: null,
};
/**
 * A synthetic page captured in its default state as regen (board, with
 * `hide`) or the check (site) captures one, and the rows it left out, as
 * `<section> <name>`. (The scenario on the fixture canvas renders the
 * states, themes and widths through regen itself.)
 */
async function omitCapture(
  browser: Browser,
  html: string,
  side: "board" | "site",
  hide: Hide[] = []
): Promise<{ capture: Capture; omitted: string[] }> {
  const page = await browser.newPage({
    viewport: { width: 900, height: 1000 },
  });
  try {
    await page.addInitScript({ path: INPAGE });
    await page.route(`${LIST_ORIGIN}/**`, (route) =>
      route.fulfill({ contentType: "text/html", body: html })
    );
    await page.goto(`${LIST_ORIGIN}/work`);
    const capture = await captureState(
      page,
      OMIT_SECTIONS,
      rowQueries(OMIT_ROWS, OMIT_ROWS, side),
      { state: "default", theme: "light", toggle: false },
      side,
      { hide }
    );
    const omitted = await page.evaluate(() =>
      [...document.querySelectorAll("li[data-fidelity-omit]")].map(
        (li) =>
          `${li.closest("section")!.id} ${li.querySelector("h2")!.textContent}`
      )
    );
    return { capture, omitted };
  } finally {
    await page.close();
  }
}
/**
 * A synthetic work list compared as regen and the check compare it: the
 * rows-omitted rows in force (`rows`, through activeDeviations and
 * rowsOmittedFor with `merged`, here `where`) leave rows out of the board's
 * capture, read through the board's own data (markRows), and sections `s`
 * and `n` are compared (copy, boxes, keys, the gap line). The count line
 * follows the site's rows through a signed `copy` row, as D31–D34 give it.
 * Returns the failure lines, the rows left out and the capture's record.
 */
async function omitLines(
  browser: Browser,
  board: {
    projects: OmitProject[];
    next?: OmitProject[];
    data?: OmitProject[];
    script?: string;
    list?: string;
    nested?: boolean;
  },
  site: { projects: OmitProject[]; next?: OmitProject[] },
  opts: { rows?: Deviation[]; merged?: string[]; where?: Where } = {}
): Promise<{
  lines: string[];
  omitted: string[];
  recorded: Capture["omitted"];
}> {
  const where = opts.where ?? OMIT_WHERE;
  const active = activeDeviations(opts.rows ?? [OMIT_ROW], opts.merged ?? []);
  const html = omitHtml(board.projects, {
    count: `${board.projects.length} projects`,
    next: board.next,
    data: board.data,
    script: board.script,
    list: board.list,
    nested: board.nested,
  });
  const ref = await omitCapture(
    browser,
    html,
    "board",
    markRows(rowsOmittedFor(active, OMIT_ROWS, where), html)
  );
  const cap = await omitCapture(
    browser,
    omitHtml(site.projects, {
      count: `${site.projects.length} projects`,
      next: site.next ?? board.next,
    }),
    "site"
  );
  const count: Deviation = {
    ...OMIT_ROW,
    id: "C1",
    property: "copy",
    board: `${board.projects.length} projects`,
    built: `${site.projects.length} projects`,
  };
  const failures: Failure[] = [];
  for (const id of ["s", "n"])
    failures.push(
      ...compareRow(
        id,
        OMIT_WHERE,
        applyToReference(ref.capture.rows[id]!, id, OMIT_WHERE, [count]),
        cap.capture.rows[id] ?? null
      )
    );
  failures.push(
    ...compareLayout(
      OMIT_WHERE,
      ["s", "n"],
      new Set(["s", "n"]),
      ref.capture,
      cap.capture
    )
  );
  return {
    lines: failures.map(describeFailure),
    omitted: ref.omitted,
    recorded: ref.capture.omitted,
  };
}

/**
 * The fixture canvas's work list for the regen scenario (PRV-43): a list of
 * projects in a section of its own (`fx/omit`) and a second list in the
 * same markup after it (`fx/omit-next`), both in one parent section
 * (`fx/omit-page`), each row filtered by the canvas's own Live and Draft
 * buttons. The board draws every project; the site ships the real ones.
 */
interface FxProject {
  slug: string;
  kind: "live" | "draft";
  sample: boolean;
}
const FX_OMIT = [
  { slug: "a", kind: "live", sample: false },
  { slug: "x", kind: "live", sample: true },
  { slug: "b", kind: "draft", sample: false },
  { slug: "y", kind: "draft", sample: true },
  { slug: "c", kind: "live", sample: false },
] satisfies FxProject[];
const FX_OMIT_NEXT = [
  { slug: "w", kind: "live", sample: true },
  { slug: "v", kind: "draft", sample: false },
] satisfies FxProject[];
const FX_OMIT_CSS =
  ".omit-list { list-style: none; margin-top: 16px; } " +
  ".omit-list li { display: flex; gap: 16px; padding: 12px 0; border-top: 1px solid var(--rule); } " +
  "#omit, #omit-next { padding-top: 16px; padding-bottom: 32px; }";
const fxRow = (p: FxProject) =>
  `<li data-kind="${p.kind}"><a href="/work/${p.slug}">Project ${p.slug.toUpperCase()}</a>` +
  `<span>${p.kind === "live" ? "Live" : "Draft"}</span><a href="/seth">Seth</a></li>`;
const fxOmitSections = (rows: FxProject[], next: FxProject[]) =>
  `<div id="omit-page" data-board-section="fx/omit-page"><p class="omit-lead">Work</p>` +
  `<section id="omit" aria-labelledby="omit-title" data-board-section="fx/omit">` +
  `<h2 id="omit-title">Every project</h2><ol class="omit-list">${rows.map(fxRow).join("")}</ol></section>\n` +
  `  <section id="omit-next" aria-labelledby="omit-next-title" data-board-section="fx/omit-next">` +
  `<h2 id="omit-next-title">More projects</h2><ol class="omit-list">${next.map(fxRow).join("")}</ol></section></div>\n`;
const FX_OMIT_BOARD = "fx-omit.dc.html";
const FX_OMIT_PHONE = "fx-omit-phone.dc.html";
const FX_OMIT_ROWS: Row[] = ["fx/omit-page", "fx/omit", "fx/omit-next"].map(
  (id) => ({
    id,
    section: id.slice(3),
    route: "/",
    ticket: "PRV-95",
    built: true,
    board: `#${id.slice(3)}`,
    site: `[data-board-section="${id}"]`,
    ...(id === "fx/omit-page" ? {} : { parent: "fx/omit-page" }),
    sources: {
      "1440": {
        light: { board: FX_OMIT_BOARD, theme: "drawn" },
        dark: { board: FX_OMIT_BOARD, theme: "toggle" },
      },
      "390": {
        light: { board: FX_OMIT_PHONE, theme: "drawn" },
        dark: { board: FX_OMIT_PHONE, theme: "toggle" },
      },
    },
    states: ["default", "filter-live"],
  })
);
/**
 * The register row the regen scenario signs: `fx/omit`'s samples, in the
 * light theme only, at both widths, in every state the row has.
 */
const FX_OMIT_ROW: Deviation = {
  id: "O1",
  section: ["fx/omit"],
  state: ["default", "default-rm", "filter-live", "filter-live-rm"],
  width: ["1440", "390"],
  theme: ["light"],
  property: "rows-omitted",
  board: "`ol > li` where `sample` is true",
  built: "absent",
  from: "fixture",
  accepted: "owner, 2026-12-08",
  expires: null,
};
/** A register row as deviations.md holds it. */
const registerLine = (d: Deviation) =>
  `| ${[
    d.id,
    d.section.join(", "),
    d.state.join(", "),
    d.width.join(", "),
    d.theme.join(", "),
    `\`${d.property}\``,
    d.board,
    `\`${d.built}\``,
    d.from,
    d.accepted,
    d.expires ?? "",
  ].join(" | ")} |`;

const PRV30_TICKET = "docs/tickets/PRV-30.md";
const PRV30_ONLY = "PRV-30's checks run on the PR that adds its ticket";
/** Where AC4 lets PRV-30's PR change files: any path under it. */
const PRV30_REF = "docs/boards/ref/";
/**
 * The paths PRV-30's PR may change, beside docs/boards/ref/: AC4's list as
 * the 2026-12-01 amendment corrects it (`scripts/boards/plan.ts`, not
 * `scripts/boards/regen.ts`).
 */
const PRV30_SCOPE = [
  "scripts/boards/check.ts",
  "scripts/boards/capture.ts",
  "scripts/boards/inpage.js",
  "scripts/boards/plan.ts",
  "docs/boards/spec.json",
  "e2e/fidelity-harness.spec.ts",
  PRV30_TICKET,
];

/**
 * The paths AC4 lists in a ticket's text, sorted, with each amendment that
 * reads "the allowed paths are `<new>` ..., not `<old>`" applied.
 */
function ac4Paths(ticket: string): string[] {
  const ac = ticket.split("\n").find((l) => /^\s*4\. /.test(l)) ?? "";
  const list = /lists only (.*?)\. The /.exec(ac)?.[1] ?? "";
  let paths = [...list.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
  for (const [, now, was] of ticket.matchAll(
    /the allowed paths are `([^`]+)`[^`\n]*, not `([^`]+)`/g
  ))
    paths = paths.map((p) => (p === was ? now : p));
  return [...new Set(paths)].sort();
}

/** Whether the run is PRV-30's PR: its head adds the ticket. */
const onPrv30 = (range: PrRange | null) =>
  !!range &&
  !existsAt(range.base, PRV30_TICKET) &&
  existsAt(range.head, PRV30_TICKET);

/**
 * The expiring tickets: the unmerged tickets named in the `expires` cells
 * of the register's `later` rows, read from the register.
 */
const laterTickets = (deviations: Deviation[], merged: string[]) =>
  [
    ...new Set(
      deviations
        .filter((d) => d.property === "later" && d.expires)
        .map((d) => d.expires!)
        .filter((t) => !merged.includes(t))
    ),
  ].sort();

/**
 * Every expiry stage: each set of the expiring tickets that may have
 * merged, the empty set first, as the tickets and the merged list the check
 * then reads.
 */
function mergeStages(deviations: Deviation[], merged: string[]) {
  const tickets = laterTickets(deviations, merged);
  const out: { tickets: string[]; merged: string[] }[] = [];
  for (let mask = 0; mask < 1 << tickets.length; mask++) {
    const set = tickets.filter((_, i) => mask & (1 << i));
    out.push({ tickets: set, merged: [...merged, ...set] });
  }
  return out;
}

/** One reference the fidelity check asks for at one expiry stage. */
interface StageRequest {
  stage: string[];
  board: string;
  width: Width;
  theme: Theme;
  state: string;
  rm: boolean;
  /** The rows that compare against it. */
  rows: string[];
  key: string;
}

/**
 * Every reference the check asks for at every expiry stage: for each row
 * (as if built, since a later ticket builds it), width and theme the
 * sections map, each state the check runs for it with motion on and
 * reduced, the key checkSite looks up (the production pendingFor over every
 * row the board draws there).
 */
function stageRequests(boards: BoardsDir): StageRequest[] {
  const { sections } = boards;
  const out = new Map<string, StageRequest>();
  for (const stage of mergeStages(boards.deviations, boards.merged)) {
    const at: BoardsDir = { ...boards, merged: stage.merged };
    for (const width of WIDTHS)
      for (const theme of THEMES)
        for (const row of sections.rows) {
          const src = row.sources[width];
          if (!src) continue;
          const board = src[theme].board;
          const onBoard = sections.rows.filter(
            (r) => r.sources[width]?.[theme].board === board
          );
          const states = new Set([
            "default",
            ...rowStates(sections, row, width),
          ]);
          for (const state of states)
            for (const rm of [false, true]) {
              const where = { state: stateName(state, { rm }), width, theme };
              const pending = pendingFor(at, onBoard, where);
              const key = `${theme}/${stateName(state, { rm, pending })}`;
              const id = `${stage.tickets.join("+")}|${board}|${key}`;
              const had = out.get(id);
              if (had) had.rows.push(row.id);
              else
                out.set(id, {
                  stage: stage.tickets,
                  board,
                  width,
                  theme,
                  state,
                  rm,
                  rows: [row.id],
                  key,
                });
            }
        }
  }
  return [...out.values()];
}

/**
 * The named D9 case on a board that draws no Seth or Christine list item
 * (the phone, per the 2026-12-01 amendment): the plan with D9 expired, and
 * with D5 expired as well, no longer carries D9's hide directives, which
 * today's plan does, and both draw the header as the board draws it with
 * nothing pending (its text, keys and shot). Each named variant must be
 * planned and captured first.
 */
function d9HeaderKept(
  plans: Map<string, PlannedCapture>,
  caps: Record<string, Capture>,
  d9Hides: Hide[],
  keys: { now: string; d9: string; d95: string; all: string },
  header: string
): string[] {
  const problems: string[] = [];
  for (const k of new Set([keys.now, keys.d9, keys.d95, keys.all])) {
    if (!plans.has(k)) problems.push(`${k}: not planned`);
    if (!caps[k]) problems.push(`${k}: not captured`);
  }
  if (problems.length) return problems;
  const hides = (k: string, h: Hide) =>
    plans.get(k)!.hide.some((x) => JSON.stringify(x) === JSON.stringify(h));
  if (!d9Hides.length) problems.push("D9 hides nothing here");
  for (const h of d9Hides) {
    if (!hides(keys.now, h))
      problems.push(`${keys.now}: does not hide ${h.selector}`);
    for (const k of [keys.d9, keys.d95])
      if (hides(k, h)) problems.push(`${k}: still hides ${h.selector}`);
  }
  const look = (k: string) => {
    const r = caps[k]?.rows[header];
    return r
      ? JSON.stringify({ copy: r.copy, keys: r.keys, shotSha: r.shotSha })
      : "absent";
  };
  for (const k of [keys.d9, keys.d95])
    if (look(k) !== look(keys.all))
      problems.push(`${k}: ${header} differs from ${keys.all}`);
  return problems;
}

/**
 * PRV-36: a merge that lifts only D19, read where D11 is pending on both
 * sides, on one of D19's interiors, which D11 leaves undrawn on both sides.
 * Only this case is skipped as a control in expiryVariantChecks.
 */
function d11HidesD19Interior(
  row: string,
  lifted: string[],
  a: { pending: string[] },
  b: { pending: string[] },
  ca: Capture,
  cb: Capture
): boolean {
  return (
    D19_INTERIORS.includes(row) &&
    lifted.length === 1 &&
    lifted[0] === "D19" &&
    a.pending.includes("D11") &&
    b.pending.includes("D11") &&
    !ca.rows[row] &&
    !cb.rows[row]
  );
}

/**
 * AC2 over a boards directory: every variant the check reads, per board,
 * theme, state and motion setting, judged against the register and against
 * its controls. Returns the problems, the deviations each merge reveals and
 * the merges judged.
 */
function expiryVariantChecks(boards: BoardsDir) {
  const { sections, spec, deviations } = boards;
  const tickets = laterTickets(deviations, boards.merged);
  const byId = (id: string) => deviations.find((d) => d.id === id)!;
  const problems: string[] = [];
  /** Per deviation, the variants in which lifting it draws more. */
  const reveals = new Map<string, number>();
  /**
   * The boards that draw the same rows at one width, in either theme (the
   * light and dark desktop boards, or one board drawing both themes), by
   * width and rows.
   */
  const family = (bt: { width: Width; rows: { id: string }[] }) =>
    `${bt.width} ${bt.rows
      .map((r) => r.id)
      .sort()
      .join(",")}`;
  const families = new Map<string, string[]>();
  for (const [board, pin] of Object.entries(boards.manifest.boards))
    for (const bt of boardThemes(sections, board, pin.width))
      families.set(
        family(bt),
        [...new Set([...(families.get(family(bt)) ?? []), board])].sort()
      );
  /**
   * Per board family, state with its motion setting, merged ticket, lifted
   * rows and target row: whether each merge that lifts them, in either
   * theme, changes that row's shot.
   */
  const controls = new Map<
    string,
    {
      /** The family, state and target row whose shots the merge judges. */
      scope: string;
      /** The merge, named after the family's boards. */
      label: string;
      lifted: string[];
      merges: { from: string; changes: boolean }[];
    }
  >();
  /**
   * Per board, theme, state with its motion setting and row: each variant
   * read, the deviations in force there that name the row itself, and the
   * row's shot.
   */
  const shots = new Map<
    string,
    { scope: string; key: string; own: string[]; shot: string }[]
  >();
  let pairs = 0;
  // Every variant the check reads, per board, theme, state and motion
  // setting: its pending later rows and the expiring copy rows in force.
  for (const [board, pin] of Object.entries(boards.manifest.boards))
    for (const bt of boardThemes(sections, board, pin.width)) {
      const states = new Set([
        "default",
        ...bt.rows.flatMap((r) => rowStates(sections, r, bt.width)),
      ]);
      const onBoard = (s: string) => bt.rows.some((r) => r.id === s);
      for (const state of states)
        for (const rm of [false, true]) {
          const where = {
            state: stateName(state, { rm }),
            width: bt.width,
            theme: bt.theme,
          };
          /** The expiring copy rows in force here at a stage. */
          const copiesAt = (merged: string[]) =>
            activeDeviations(deviations, merged)
              .filter(
                (d) =>
                  d.property === "copy" &&
                  d.built === "" &&
                  !!d.expires &&
                  d.section.some(onBoard) &&
                  d.state.includes(where.state) &&
                  d.width.includes(where.width) &&
                  d.theme.includes(where.theme)
              )
              .map((d) => d.id);
          const variantAt = (merged: string[]) => {
            const pending = pendingFor({ ...boards, merged }, bt.rows, where);
            return {
              pending,
              copies: copiesAt(merged),
              key: `${bt.theme}/${stateName(state, { rm, pending })}`,
            };
          };
          const variants = mergeStages(deviations, boards.merged).map(
            (stage) => ({ stage, ...variantAt(stage.merged) })
          );
          for (const v of new Map(variants.map((x) => [x.key, x])).values())
            for (const row of bt.rows) {
              const shot =
                spec.boards[board]?.captures[v.key]?.rows[row.id]?.shotSha;
              if (!shot) continue;
              const at = `${board} ${bt.theme} ${where.state} ${row.id}`;
              shots.set(at, [
                ...(shots.get(at) ?? []),
                {
                  scope: `${family(bt)} ${where.state} ${row.id}`,
                  key: v.key,
                  own: [...v.pending, ...v.copies]
                    .filter((id) => byId(id).section.includes(row.id))
                    .sort(),
                  shot,
                },
              ]);
            }
          // Merging one more ticket: the key drops exactly the later rows
          // that expire with it, the palette stays, and a copy row that
          // expires with it is left out before and drawn after.
          for (const v of variants)
            for (const t of tickets.filter(
              (x) => !v.stage.tickets.includes(x)
            )) {
              const a = v;
              const b = variantAt([...v.stage.merged, t]);
              const lifted = a.pending.filter((d) => !b.pending.includes(d));
              const copies = a.copies.filter((d) => !b.copies.includes(d));
              if (a.key === b.key && !copies.length) continue;
              const at = `${board} [${v.stage.tickets.join(", ")}] ${a.key} +${t} ${b.key}`;
              if (a.key === b.key) {
                problems.push(`${at}: one key for two references`);
                continue;
              }
              for (const d of b.pending)
                if (!a.pending.includes(d))
                  problems.push(`${at}: ${d} pending only after ${t}`);
              for (const d of [...lifted, ...copies])
                if (byId(d).expires !== t)
                  problems.push(`${at}: ${d} lifted by ${t}`);
              const ca = spec.boards[board]?.captures[a.key];
              const cb = spec.boards[board]?.captures[b.key];
              if (!ca || !cb) {
                problems.push(`${at}: a reference is missing`);
                continue;
              }
              // The control for this merge: the same merge at every other
              // stage and in the other theme of this board and state. It
              // changes each target row's shot at all of them or at none.
              // A merge read at one stage in one theme has no control; the
              // shot check below judges it by its own deviations.
              for (const r of new Set(
                [...lifted, ...copies].flatMap((id) =>
                  byId(id).section.filter(onBoard)
                )
              )) {
                // D11 removes the Finance, Sites and Testing plates'
                // contents until PRV-6, so where it is pending on both sides
                // D19's interiors are undrawn and lifting D19 shows nothing:
                // that is no control. Any other row missing on both sides
                // still counts.
                if (
                  d11HidesD19Interior(r, [...lifted, ...copies], a, b, ca, cb)
                )
                  continue;
                const merge = `${where.state} +${t} [${[...lifted, ...copies].join("+")}] ${r}`;
                const g = `${family(bt)} ${merge}`;
                const c = controls.get(g) ?? {
                  scope: `${family(bt)} ${where.state} ${r}`,
                  label: `${families.get(family(bt))!.join(" + ")} ${merge}`,
                  lifted: [...lifted, ...copies],
                  merges: [],
                };
                c.merges.push({
                  from: `${a.key} -> ${b.key}`,
                  changes:
                    (ca.rows[r]?.shotSha ?? null) !==
                    (cb.rows[r]?.shotSha ?? null),
                });
                controls.set(g, c);
              }
              for (const id of lifted)
                if (
                  byId(id)
                    .section.filter(onBoard)
                    .some((s) => measured(ca.rows[s]) !== measured(cb.rows[s]))
                )
                  reveals.set(id, (reveals.get(id) ?? 0) + 1);
              for (const id of copies) {
                const d = byId(id);
                const drawnIn = (c: Capture) =>
                  d.section
                    .filter(onBoard)
                    .some((s) => !!c.rows[s]?.copy.includes(d.board));
                if (drawnIn(ca))
                  problems.push(`${at}: ${id}'s text drawn before ${t}`);
                if (!drawnIn(cb))
                  problems.push(`${at}: ${id}'s text not drawn after ${t}`);
                else reveals.set(id, (reveals.get(id) ?? 0) + 1);
              }
              if (JSON.stringify(ca.tokens) !== JSON.stringify(cb.tokens))
                problems.push(`${at}: the palette changes`);
              pairs++;
            }
          // Each row draws only what its own deviations allow: two
          // variants that agree on the deviations naming the row, its
          // ancestors or its descendants draw it the same (its text and
          // its keys), whatever else is pending.
          const ids = [
            ...new Set(variants.flatMap((v) => [...v.pending, ...v.copies])),
          ];
          for (const row of bt.rows) {
            const own = ids.filter((id) =>
              byId(id)
                .section.filter(onBoard)
                .some((s) => lineage(sections, s).has(row.id))
            );
            const seen = new Map<string, { key: string; drawn: string }>();
            for (const v of variants) {
              const cap = spec.boards[board]?.captures[v.key];
              if (!cap) {
                problems.push(`${board} ${v.key}: missing`);
                continue;
              }
              const sig = [...v.pending, ...v.copies]
                .filter((id) => own.includes(id))
                .sort()
                .join("+");
              const now = drawn(cap.rows[row.id]);
              const had = seen.get(sig);
              if (!had) seen.set(sig, { key: v.key, drawn: now });
              else if (had.drawn !== now)
                problems.push(
                  `${board} ${row.id}: ${had.key} and ${v.key} draw it differently with [${sig}] pending`
                );
            }
          }
        }
    }
  // A merge its controls contradict: a reference from the wrong stage, or
  // a target drawn at one stage and not another. Deviations whose merge
  // leaves a row's shot as it was at every control, and with at least one
  // control, are inert there.
  const inert = new Map<string, Set<string>>();
  for (const { scope, label, lifted, merges } of controls.values()) {
    if (
      new Set(merges.map((m) => m.from)).size > 1 &&
      merges.every((m) => !m.changes)
    )
      inert.set(scope, new Set([...(inert.get(scope) ?? []), ...lifted]));
    if (new Set(merges.map((m) => m.changes)).size > 1)
      problems.push(
        `${label}: its controls disagree (${[...new Set(merges.map((m) => `${m.from}: ${m.changes ? "changes" : "same"}`))].join("; ")})`
      );
  }
  // Each variant's own deviations decide the row's shot: two variants that
  // draw a row with one shot have the same deviations naming that row in
  // force, but for inert ones. A shot from another stage shares the shot
  // of a variant with other deviations in force.
  for (const [at, seen] of shots) {
    const skip = inert.get(seen[0].scope) ?? new Set<string>();
    const bySha = new Map<string, Map<string, string>>();
    for (const v of seen) {
      const own = v.own.filter((d) => !skip.has(d)).join("+");
      bySha.set(v.shot, (bySha.get(v.shot) ?? new Map()).set(own, v.key));
    }
    for (const owns of bySha.values())
      if (owns.size > 1)
        problems.push(
          `${at}: one shot for ${[...owns]
            .sort()
            .map(([own, key]) => `[${own}] (${key})`)
            .join(" and ")}`
        );
  }
  return { problems: [...new Set(problems)], reveals, pairs };
}

/**
 * The requests a spec cannot answer: a capture missing, a row it does not
 * measure, a drawn row without a shot path and digest, or a shot whose file
 * is missing or holds other bytes.
 */
function unresolved(
  spec: SpecFile,
  requests: StageRequest[],
  dir: string
): string[] {
  const problems: string[] = [];
  const files = new Map<string, string | null>();
  const digest = (rel: string) => {
    if (!files.has(rel)) {
      const f = path.join(dir, rel);
      files.set(rel, existsSync(f) ? sha256(readFileSync(f)) : null);
    }
    return files.get(rel);
  };
  for (const r of requests) {
    const at = `[${r.stage.join(", ")}] ${r.board} ${r.key}`;
    const cap = spec.boards[r.board]?.captures[r.key];
    if (!cap) {
      problems.push(`${at}: missing (${r.rows.join(", ")})`);
      continue;
    }
    for (const id of r.rows)
      if (!(id in cap.rows)) problems.push(`${at}: ${id} not measured`);
    for (const [id, row] of Object.entries(cap.rows)) {
      if (!row) continue;
      if (!row.shot || !row.shotSha) {
        problems.push(`${at}: ${id} has no shot`);
        continue;
      }
      const got = digest(row.shot);
      if (got === null) problems.push(`${at}: ${id} ${row.shot} missing`);
      else if (got !== row.shotSha)
        problems.push(`${at}: ${id} ${row.shot} holds other bytes`);
    }
  }
  return problems;
}

/** What a row draws, beside where it sits: its text and its keys' labels. */
const drawn = (row: RowMeasure | null | undefined) =>
  row
    ? JSON.stringify({
        copy: row.copy,
        keys: row.keys.map((k) => `${k.key} ${k.label}`),
      })
    : "absent";

/** Everything a row's measure holds but its place on the page. */
const measured = (row: RowMeasure | null | undefined) =>
  row
    ? JSON.stringify({
        copy: row.copy,
        keys: row.keys,
        shows: row.shows,
        shotSha: row.shotSha,
      })
    : "absent";

/** A row's ancestors and descendants in sections.json, and itself. */
function lineage(sections: Sections, id: string): Set<string> {
  const parent = new Map(sections.rows.map((r) => [r.id, r.parent]));
  const up = (x: string) => {
    const out: string[] = [];
    for (let p = parent.get(x); p; p = parent.get(p)) out.push(p);
    return out;
  };
  return new Set([
    id,
    ...up(id),
    ...sections.rows.filter((r) => up(r.id).includes(id)).map((r) => r.id),
  ]);
}

/**
 * A runner that prints every board's capture plans, keyed by board and
 * capture key, as the planner in a scripts/boards copy makes them from a
 * boards directory.
 */
const PLANS_RUNNER = `const path = require("node:path");
const { readFileSync } = require("node:fs");
const [scripts, dir] = process.argv.slice(2);
const plan = require(path.join(scripts, "plan.ts"));
const model = require(path.join(scripts, "model.ts"));
const manifest = model.readJson(path.join(dir, "manifest.json"));
const sections = model.readJson(path.join(dir, "sections.json"));
const register = {
  deviations: model.parseDeviations(readFileSync(path.join(dir, "deviations.md"), "utf8")),
  merged: model.readJson(path.join(dir, "merged.json")),
};
const out = {};
for (const [board, pin] of Object.entries(manifest.boards)) {
  out[board] = {};
  for (const bt of plan.boardThemes(sections, board, pin.width))
    for (const p of plan.plannedCaptures(sections, bt, register))
      out[board][p.key] = JSON.stringify({ toggle: bt.toggle, plan: p });
}
process.stdout.write(JSON.stringify(out));
`;

/**
 * Every board's capture plans at a commit, each made by that commit's own
 * planner from that commit's board inputs: board → key → plan.
 */
function plansAt(sha: string): Record<string, Record<string, string>> {
  const dir = tmp("fidelity-plans-");
  try {
    const archive = spawnSync(
      "git",
      [
        "archive",
        "--format=tar",
        sha,
        "scripts/boards",
        ...[
          "manifest.json",
          "sections.json",
          "deviations.md",
          "merged.json",
        ].map((f) => `docs/boards/${f}`),
      ],
      { cwd: ROOT, env: cleanEnv(), maxBuffer: 1 << 28 }
    );
    expect(archive.status, `git archive ${sha}`).toBe(0);
    const untar = spawnSync("tar", ["-x", "-C", dir], {
      input: archive.stdout,
    });
    expect(untar.status).toBe(0);
    const runner = path.join(dir, "plans.ts");
    writeFileSync(runner, PLANS_RUNNER);
    const run = spawnSync(
      path.join(ROOT, "node_modules/.bin/tsx"),
      [runner, path.join(dir, "scripts/boards"), path.join(dir, "docs/boards")],
      { cwd: ROOT, env: childEnv(), encoding: "utf8", maxBuffer: 1 << 28 }
    );
    expect(run.status, `plans at ${sha}: ${run.stderr}`).toBe(0);
    return JSON.parse(run.stdout) as Record<string, Record<string, string>>;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The blob of every committed file under docs/boards/ref/, by path. */
const refBlobs = (sha: string) =>
  new Map(
    git(["ls-tree", "-r", sha, "--", "docs/boards/ref/"])
      .split("\n")
      .filter(Boolean)
      .map((l) => {
        const [meta, file] = l.split("\t");
        return [file.slice("docs/boards/".length), meta.split(" ")[2]];
      })
  );

/**
 * The pre-existing captures PRV-30 re-renders, the one class of exception
 * the ticket's 2026-12-01 amendment names: bare keys (no deviation pending)
 * that the check reads only once PRV-6 has merged, which the base drew with
 * D7's or D8's text left out although D7 and D8 have expired there. Per
 * board and key, each row whose entry may differ from the base, with the
 * fields that differ (drawing the line moves the rows below it). Every
 * other row of these captures, and every other pre-existing capture,
 * equals the base.
 */
const PRV30_RERENDERED: Record<string, Record<string, string>> = {
  [RANGE_LIGHT]: {
    "light/plate-next":
      "chrome/footer:box home/contact:box home/holly:box,shotSha home/people:box home/plate-finance:box,keys,shotSha home/plate-finance-interior:box,copy,keys,shotSha home/range:box,keys,shotSha home/three:box home/work:box home/writing:box,shot,shotSha",
    "light/plate-next-rm":
      "chrome/footer:box home/contact:box home/holly:box,shotSha home/people:box home/plate-finance:box,keys,shotSha home/plate-finance-interior:box,copy,keys,shotSha home/range:box,keys,shotSha home/three:box home/work:box home/writing:box,shot,shotSha",
    "light/plate-prev":
      "chrome/footer:box home/contact:box home/holly:box,shotSha home/people:box home/plate-testing:box,keys,shotSha home/plate-testing-interior:box,copy,keys,shotSha home/range:box,keys,shotSha home/three:box home/work:box home/writing:box",
    "light/plate-prev-rm":
      "chrome/footer:box home/contact:box home/holly:box,shotSha home/people:box home/plate-testing:box,keys,shotSha home/plate-testing-interior:box,copy,keys,shotSha home/range:box,keys,shotSha home/three:box home/work:box home/writing:box",
    "light/tab-finance":
      "chrome/footer:box home/contact:box home/holly:box,shotSha home/people:box home/plate-finance:box,keys,shotSha home/plate-finance-interior:box,copy,keys,shotSha home/range:box,keys,shotSha home/three:box home/work:box home/writing:box,shot,shotSha",
    "light/tab-finance-rm":
      "chrome/footer:box home/contact:box home/holly:box,shotSha home/people:box home/plate-finance:box,keys,shotSha home/plate-finance-interior:box,copy,keys,shotSha home/range:box,keys,shotSha home/three:box home/work:box home/writing:box,shot,shotSha",
    "light/tab-testing":
      "chrome/footer:box home/contact:box home/holly:box,shotSha home/people:box home/plate-testing:box,keys,shotSha home/plate-testing-interior:box,copy,keys,shotSha home/range:box,keys,shotSha home/three:box home/work:box home/writing:box",
    "light/tab-testing-rm":
      "chrome/footer:box home/contact:box home/holly:box,shotSha home/people:box home/plate-testing:box,keys,shotSha home/plate-testing-interior:box,copy,keys,shotSha home/range:box,keys,shotSha home/three:box home/work:box home/writing:box",
  },
  [RANGE_DARK]: {
    "dark/plate-next":
      "chrome/footer:box home/contact:box home/holly:box,shotSha home/people:box home/plate-finance:box,keys,shotSha home/plate-finance-interior:box,copy,keys,shotSha home/range:box,keys,shotSha home/three:box home/work:box home/writing:box,shot,shotSha",
    "dark/plate-next-rm":
      "chrome/footer:box home/contact:box home/holly:box,shotSha home/people:box home/plate-finance:box,keys,shotSha home/plate-finance-interior:box,copy,keys,shotSha home/range:box,keys,shotSha home/three:box home/work:box home/writing:box,shot,shotSha",
    "dark/plate-prev":
      "chrome/footer:box home/contact:box home/holly:box,shotSha home/people:box home/plate-testing:box,keys,shotSha home/plate-testing-interior:box,copy,keys,shotSha home/range:box,keys,shotSha home/three:box home/work:box home/writing:box",
    "dark/plate-prev-rm":
      "chrome/footer:box home/contact:box home/holly:box,shotSha home/people:box home/plate-testing:box,keys,shotSha home/plate-testing-interior:box,copy,keys,shotSha home/range:box,keys,shotSha home/three:box home/work:box home/writing:box",
    "dark/tab-finance":
      "chrome/footer:box home/contact:box home/holly:box,shotSha home/people:box home/plate-finance:box,keys,shotSha home/plate-finance-interior:box,copy,keys,shotSha home/range:box,keys,shotSha home/three:box home/work:box home/writing:box,shot,shotSha",
    "dark/tab-finance-rm":
      "chrome/footer:box home/contact:box home/holly:box,shotSha home/people:box home/plate-finance:box,keys,shotSha home/plate-finance-interior:box,copy,keys,shotSha home/range:box,keys,shotSha home/three:box home/work:box home/writing:box,shot,shotSha",
    "dark/tab-testing":
      "chrome/footer:box home/contact:box home/holly:box,shotSha home/people:box home/plate-testing:box,keys,shotSha home/plate-testing-interior:box,copy,keys,shotSha home/range:box,keys,shotSha home/three:box home/work:box home/writing:box",
    "dark/tab-testing-rm":
      "chrome/footer:box home/contact:box home/holly:box,shotSha home/people:box home/plate-testing:box,keys,shotSha home/plate-testing-interior:box,copy,keys,shotSha home/range:box,keys,shotSha home/three:box home/work:box home/writing:box",
  },
  [RANGE_PHONE]: {
    "dark/plate-next":
      "home/holly:box home/people:box home/plate-finance:box,keys,shotSha home/plate-finance-interior:box,copy,keys,shotSha home/range:box,keys,shotSha home/three:box home/work:box,shotSha home/writing:box",
    "dark/plate-next-rm":
      "home/holly:box,shotSha home/people:box home/plate-finance:box,keys,shotSha home/plate-finance-interior:box,copy,keys,shotSha home/range:box,keys,shotSha home/three:box home/work:box,shotSha home/writing:box",
    "dark/plate-prev":
      "home/holly:box,shot,shotSha home/people:box,shotSha home/plate-testing:box,keys,shotSha home/plate-testing-interior:box,copy,keys,shotSha home/range:box,keys,shotSha home/three:box home/work:box home/writing:box",
    "dark/plate-prev-rm":
      "home/holly:box,shotSha home/people:box,shotSha home/plate-testing:box,keys,shotSha home/plate-testing-interior:box,copy,keys,shotSha home/range:box,keys,shotSha home/three:box home/work:box home/writing:box",
    "dark/tab-finance":
      "home/holly:box home/people:box home/plate-finance:box,keys,shotSha home/plate-finance-interior:box,copy,keys,shotSha home/range:box,keys,shotSha home/three:box home/work:box,shotSha home/writing:box",
    "dark/tab-finance-rm":
      "home/holly:box,shotSha home/people:box home/plate-finance:box,keys,shotSha home/plate-finance-interior:box,copy,keys,shotSha home/range:box,keys,shotSha home/three:box home/work:box,shotSha home/writing:box",
    "dark/tab-testing":
      "home/holly:box,shot,shotSha home/people:box,shotSha home/plate-testing:box,keys,shotSha home/plate-testing-interior:box,copy,keys,shotSha home/range:box,keys,shotSha home/three:box home/work:box home/writing:box",
    "dark/tab-testing-rm":
      "home/holly:box,shotSha home/people:box,shotSha home/plate-testing:box,keys,shotSha home/plate-testing-interior:box,copy,keys,shotSha home/range:box,keys,shotSha home/three:box home/work:box home/writing:box",
    "light/plate-next":
      "home/holly:box home/people:box home/plate-finance:box,keys,shotSha home/plate-finance-interior:box,copy,keys,shotSha home/range:box,keys,shotSha home/three:box home/work:box,shotSha home/writing:box",
    "light/plate-next-rm":
      "home/holly:box,shotSha home/people:box home/plate-finance:box,keys,shotSha home/plate-finance-interior:box,copy,keys,shotSha home/range:box,keys,shotSha home/three:box home/work:box,shotSha home/writing:box",
    "light/plate-prev":
      "home/holly:box,shot,shotSha home/people:box,shot,shotSha home/plate-testing:box,keys,shotSha home/plate-testing-interior:box,copy,keys,shotSha home/range:box,keys,shotSha home/three:box home/work:box,shot,shotSha home/writing:box",
    "light/plate-prev-rm":
      "home/holly:box,shotSha home/people:box,shot,shotSha home/plate-testing:box,keys,shotSha home/plate-testing-interior:box,copy,keys,shotSha home/range:box,keys,shotSha home/three:box home/work:box,shot,shotSha home/writing:box",
    "light/tab-finance":
      "home/holly:box home/people:box home/plate-finance:box,keys,shotSha home/plate-finance-interior:box,copy,keys,shotSha home/range:box,keys,shotSha home/three:box home/work:box,shotSha home/writing:box",
    "light/tab-finance-rm":
      "home/holly:box,shotSha home/people:box home/plate-finance:box,keys,shotSha home/plate-finance-interior:box,copy,keys,shotSha home/range:box,keys,shotSha home/three:box home/work:box,shotSha home/writing:box",
    "light/tab-testing":
      "home/holly:box,shot,shotSha home/people:box,shot,shotSha home/plate-testing:box,keys,shotSha home/plate-testing-interior:box,copy,keys,shotSha home/range:box,keys,shotSha home/three:box home/work:box,shot,shotSha home/writing:box",
    "light/tab-testing-rm":
      "home/holly:box,shotSha home/people:box,shot,shotSha home/plate-testing:box,keys,shotSha home/plate-testing-interior:box,copy,keys,shotSha home/range:box,keys,shotSha home/three:box home/work:box,shot,shotSha home/writing:box",
  },
};

/**
 * The one pre-existing capture whose plan is unchanged but whose shot moved,
 * named by the 2026-12-01 amendment: regen files a shot under the first
 * capture in plan order that makes it, and the base's name for this one
 * came from `light/plate-prev`, which now draws D8 and makes another shot.
 * No capture labelled `plate-prev` makes these bytes any more, so the base
 * path cannot be kept without regen remembering old paths. The digest and
 * bytes are the base's.
 */
const PRV30_MOVED = [
  {
    board: RANGE_PHONE,
    key: "dark/theme-reveal+pre-D5+D9-rm",
    row: "home/work",
    from: "ref/range-phone/home.work-plate-prev-390-light.webp",
    to: "ref/range-phone/home.work-plate-next-390-light.webp",
  },
];

/**
 * How a capture's rows differ from another's: each differing row with the
 * fields that differ, `row:field,field`, in row order.
 */
const rowChanges = (was: Capture, now: Capture) =>
  [...new Set([...Object.keys(was.rows), ...Object.keys(now.rows)])]
    .sort()
    .flatMap((id) => {
      const a = was.rows[id];
      const b = now.rows[id];
      if (JSON.stringify(a) === JSON.stringify(b)) return [];
      if (!a || !b) return [`${id}:${a ? "gone" : "new"}`];
      const fields = [...new Set([...Object.keys(a), ...Object.keys(b)])]
        .sort()
        .filter(
          (f) =>
            JSON.stringify(a[f as keyof RowMeasure]) !==
            JSON.stringify(b[f as keyof RowMeasure])
        );
      return [`${id}:${fields.join(",")}`];
    })
    .join(" ");

/** Each commit's capture plans, made once per run. */
const plansMemo = new Map<string, Record<string, Record<string, string>>>();
const plansOnce = (sha: string) => {
  if (!plansMemo.has(sha)) plansMemo.set(sha, plansAt(sha));
  return plansMemo.get(sha)!;
};

/**
 * What PRV-30's PR changed in the committed references, judged with each
 * side's own planner: the boards whose plans differ, the captures the head
 * adds, the captures whose plan the head changes (re-planned), and every
 * problem: a re-planned capture that is not one PRV30_RERENDERED names, is
 * not a bare key, is read at a stage where the copy row it now draws is
 * still in force, changes its plan beyond dropping that row's omission, or
 * differs from the base in any row or field the table does not name; a
 * pre-existing capture whose plan is unchanged but whose entry, shot path or
 * reference bytes differ, beyond the shot PRV30_MOVED names; a capture the
 * head drops; an unaffected board whose entry or files differ; and an opener
 * `tab-sites` capture off its base path or digest. `plant` edits the head's
 * spec and reference blobs first, for the scenarios' planted defects.
 */
function prv30Changes(
  range: PrRange,
  plant?: (spec: SpecFile, blobs: Map<string, string>) => void
) {
  const fork = forkOf(range);
  const base = inputsAt(fork);
  const head = inputsAt(range.head);
  const before = plansOnce(fork);
  const after = plansOnce(range.head);
  const boards = Object.keys(head.manifest.boards).sort();
  const affected = boards.filter(
    (b) => JSON.stringify(before[b]) !== JSON.stringify(after[b])
  );
  const added: Record<string, string[]> = {};
  const replanned: Record<string, string[]> = {};
  const problems: string[] = [];
  const baseBlobs = refBlobs(fork);
  const headBlobs = refBlobs(range.head);
  plant?.(head.spec, headBlobs);
  const prefix = (board: string) => `ref/${board.replace(/\.dc\.html$/, "")}/`;
  // The copy rows with an expiry that leave text out, by the text.
  const expiringOmits = new Map(
    head.register.deviations
      .filter((d) => d.property === "copy" && d.built === "" && d.expires)
      .map((d) => [d.board, d])
  );
  // What the check reads at every expiry stage, from the head's inputs.
  const requests = stageRequests({
    dir: BOARDS,
    sections: head.sections,
    manifest: head.manifest,
    spec: head.spec,
    deviations: head.register.deviations,
    merged: head.register.merged,
  });
  const moved = new Map(
    PRV30_MOVED.map((m) => [`${m.board} ${m.key} ${m.row}`, m])
  );
  const movedSeen = new Set<string>();
  for (const board of boards) {
    if (!affected.includes(board)) {
      if (
        JSON.stringify(head.spec.boards[board]) !==
        JSON.stringify(base.spec.boards[board])
      )
        problems.push(`${board}: its spec.json entry differs from the base`);
      for (const f of new Set([...baseBlobs.keys(), ...headBlobs.keys()]))
        if (
          f.startsWith(prefix(board)) &&
          baseBlobs.get(f) !== headBlobs.get(f)
        )
          problems.push(`${f}: differs from the base`);
      continue;
    }
    const { captures: was, ...wasMeta } = base.spec.boards[board];
    const { captures: now, ...nowMeta } = head.spec.boards[board];
    if (JSON.stringify(nowMeta) !== JSON.stringify(wasMeta))
      problems.push(`${board}: its pins or photos differ from the base`);
    added[board] = Object.keys(after[board]).filter(
      (k) => !(k in before[board])
    );
    replanned[board] = Object.keys(before[board]).filter(
      (k) => k in after[board] && after[board][k] !== before[board][k]
    );
    const named = PRV30_RERENDERED[board] ?? {};
    if (
      JSON.stringify([...replanned[board]].sort()) !==
      JSON.stringify(Object.keys(named).sort())
    )
      problems.push(
        `${board}: re-planned [${[...replanned[board]].sort().join(", ")}], named [${Object.keys(named).sort().join(", ")}]`
      );
    for (const k of Object.keys(before[board]))
      if (!(k in after[board]))
        problems.push(`${board} ${k}: no longer planned`);
    for (const k of Object.keys(after[board]))
      if (!now[k]) problems.push(`${board} ${k}: planned, not in spec.json`);
    // The base files the base's captures of this board name, so a row that
    // keeps its path is checked against the bytes it had.
    const unchangedFile = (rel: string) =>
      headBlobs.get(rel) === baseBlobs.get(rel);
    for (const k of Object.keys(was)) {
      if (!now[k]) {
        problems.push(`${board} ${k}: dropped from spec.json`);
        continue;
      }
      const { rows: wasRows, ...wasRest } = was[k];
      const { rows: nowRows, ...nowRest } = now[k];
      if (JSON.stringify(nowRest) !== JSON.stringify(wasRest))
        problems.push(`${board} ${k}: its motion or palette differs`);
      if (replanned[board].includes(k)) {
        // A named re-render: a bare key, read only where the copy row whose
        // omission it drops has expired, its plan otherwise the base's, and
        // only the named rows and fields changed.
        type Planned = { toggle: boolean; plan: PlannedCapture };
        const a = JSON.parse(before[board][k]) as Planned;
        const b = JSON.parse(after[board][k]) as Planned;
        if (k.includes("+pre-"))
          problems.push(`${board} ${k}: re-planned but not a bare key`);
        const left = [...a.plan.hide.map((h) => JSON.stringify(h))];
        for (const h of b.plan.hide) {
          const i = left.indexOf(JSON.stringify(h));
          if (i < 0)
            problems.push(`${board} ${k}: adds the hide ${h.selector}`);
          else left.splice(i, 1);
        }
        const dropped = left.map((s) => JSON.parse(s) as Hide);
        if (!dropped.length)
          problems.push(`${board} ${k}: re-planned without dropping a hide`);
        const reads = requests.filter((r) => r.board === board && r.key === k);
        if (!reads.length)
          problems.push(`${board} ${k}: no expiry stage reads it`);
        for (const h of dropped) {
          const d = h.mode === "omit" ? expiringOmits.get(h.text ?? "") : null;
          if (!d) {
            problems.push(`${board} ${k}: drops the hide ${h.selector}`);
            continue;
          }
          for (const r of reads)
            if (!r.stage.includes(d.expires!))
              problems.push(
                `${board} ${k}: read at [${r.stage.join(", ")}] while ${d.id} is in force`
              );
        }
        if (
          JSON.stringify({ ...a, plan: { ...a.plan, hide: [] } }) !==
          JSON.stringify({ ...b, plan: { ...b.plan, hide: [] } })
        )
          problems.push(`${board} ${k}: its plan changed beyond its hides`);
        const changes = rowChanges(was[k], now[k]);
        if (changes !== named[k])
          problems.push(
            `${board} ${k}: changes [${changes}], named [${named[k] ?? ""}]`
          );
        const listed = new Set(
          (named[k] ?? "").split(" ").map((c) => c.split(":")[0])
        );
        for (const [id, row] of Object.entries(nowRows))
          if (row?.shot && !listed.has(id) && !unchangedFile(row.shot))
            problems.push(
              `${board} ${k} ${id}: ${row.shot} differs from the base`
            );
        continue;
      }
      // A pre-existing variant whose plan is unchanged: its entry, shot
      // paths included, and its reference files as at the base, beyond the
      // one moved shot PRV30_MOVED names.
      const asWas = { ...now[k], rows: { ...nowRows } };
      for (const [id, row] of Object.entries(nowRows)) {
        const m = moved.get(`${board} ${k} ${id}`);
        if (!m || !row) continue;
        movedSeen.add(`${board} ${k} ${id}`);
        const old = wasRows[id];
        if (
          old?.shot !== m.from ||
          row.shot !== m.to ||
          row.shotSha !== old.shotSha ||
          headBlobs.get(m.to) !== baseBlobs.get(m.from)
        )
          problems.push(
            `${board} ${k} ${id}: not moved as named (${old?.shot} -> ${row.shot})`
          );
        asWas.rows[id] = { ...row, shot: old?.shot };
      }
      if (JSON.stringify(asWas) !== JSON.stringify(was[k]))
        problems.push(`${board} ${k}: its entry differs from the base`);
      for (const [id, row] of Object.entries(nowRows))
        if (
          row?.shot &&
          !moved.has(`${board} ${k} ${id}`) &&
          !unchangedFile(row.shot)
        )
          problems.push(
            `${board} ${k} ${id}: ${row.shot} differs from the base`
          );
    }
  }
  for (const m of moved.keys())
    if (!movedSeen.has(m)) problems.push(`${m}: the named move is not there`);
  // Every opener tab-sites capture keeps its base path and digest (owner,
  // 2026-11-27).
  let tabSites = 0;
  for (const board of RANGE_BOARDS)
    for (const [k, cap] of Object.entries(base.spec.boards[board].captures)) {
      if (!/^(light|dark)\/tab-sites(\+pre-[^-]+)?(-rm)?$/.test(k)) continue;
      const was = cap.rows["home/opener"];
      if (!was?.shot) continue;
      const now = head.spec.boards[board].captures[k]?.rows["home/opener"];
      if (
        now?.shot !== was.shot ||
        now?.shotSha !== was.shotSha ||
        headBlobs.get(was.shot) !== baseBlobs.get(was.shot)
      )
        problems.push(`${board} ${k} home/opener: off its base path or digest`);
      tabSites++;
    }
  if (!tabSites) problems.push("no opener tab-sites capture at the base");
  return { fork, base, head, affected, added, replanned, problems };
}

/**
 * PRV-30's part of "regenerates the affected board references exactly".
 * Committed: every pre-existing capture whose plan is unchanged keeps its
 * entry, shot paths and reference bytes, and every opener tab-sites capture
 * its base path and digest. With the pinned runtime: regenerating the
 * affected boards from the head's committed tree, one board per run,
 * reproduces spec.json byte for byte and every reference path and byte,
 * with nothing extra.
 */
async function prv30RegeneratesExactly(range: PrRange) {
  const { affected, problems } = prv30Changes(range);
  expect(problems).toEqual([]);
  expect(affected.length).toBeGreaterThan(0);
  if (!pinnedRuntime()) {
    test.info().annotations.push({ type: "partial", description: NO_RUNTIME });
    return;
  }
  const dir = tmp("fidelity-prv30-");
  try {
    const archive = spawnSync(
      "git",
      ["archive", "--format=tar", range.head, "docs/boards"],
      { cwd: ROOT, env: cleanEnv(), maxBuffer: 1 << 30 }
    );
    expect(archive.status).toBe(0);
    const untar = spawnSync("tar", ["-x", "-C", dir], {
      input: archive.stdout,
    });
    expect(untar.status).toBe(0);
    const work = path.join(dir, "docs/boards");
    const committed = snapshot(work);
    for (const board of affected) {
      const run = await regen(work, { BOARDS_CACHE: runtimeCache() }, [
        "--board",
        board,
      ]);
      expect(run.status, `${board}: ${run.stderr}`).toBe(0);
    }
    expect(snapshot(work)).toEqual(committed);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * PRV-33: repeated-click motion and the opener's settled shot do not depend
 * on timing, and both sides record a repeated click alike.
 */
test.describe("motion and opener captures", () => {
  test("motion and opener captures do not depend on timing", async () => {
    chromiumOnly();
    // Each frame case captures its state five times, every row shot.
    test.setTimeout(60 * 60_000);

    // AC1: a root-cause record for each instability, citing its cases.
    const doc = readFileSync(path.join(ROOT, TICKET_33), "utf8");
    const at = doc.indexOf("\n## Root cause\n");
    expect(at, "a Root cause section").toBeGreaterThan(0);
    const records = doc
      .slice(at)
      .split(/\n## (?!Root cause)/)[0]
      .split("\n### ")
      .slice(1);
    for (const [title, row] of [
      ["Repeated-click start direction", "home/holly"],
      ["Opener `tab-sites` frame", "home/opener"],
    ]) {
      const record = records.find((r) => r.startsWith(title));
      expect(record, `a root-cause record: ${title}`).toBeDefined();
      expect(record, `${title} names ${row}`).toContain(`\`${row}\``);
    }
    for (const c of TIMING_CASES) {
      const record = records.find((r) => r.includes(`\`${c.id}\``));
      expect(record, `a root-cause record cites ${c.id}`).toBeDefined();
      expect(record, `${c.id}'s record names ${c.row}`).toContain(
        `\`${c.row}\``
      );
      expect(record, `${c.id}'s record names ${c.board}`).toContain(
        `\`${c.board}\``
      );
    }

    // AC2: the same two conditions, at the base and at the head.
    const runtime = pinnedRuntime33();
    test.skip(!runtime, NO_RUNTIME_33);
    skipWhenBusy();
    const manifest = readJson<Manifest>(path.join(BOARDS, "manifest.json"));
    const sections = readJson<Sections>(path.join(BOARDS, "sections.json"));
    const register = {
      deviations: parseDeviations(
        readFileSync(path.join(BOARDS, "deviations.md"), "utf8")
      ),
      merged: readJson<string[]>(path.join(BOARDS, "merged.json")),
    };
    const committed = readSpec(path.join(BOARDS, "spec.json"));
    const archives = new Map<string, string>();
    /** The capture code at a revision, from a git archive of it. */
    const codeAt = (rev: string): CaptureCode => {
      let dir = archives.get(rev);
      if (!dir) {
        dir = tmp("fidelity-prv33-base-");
        archives.set(rev, dir);
        const archive = spawnSync(
          "git",
          ["archive", "--format=tar", rev, "scripts/boards"],
          { cwd: ROOT, env: cleanEnv(), maxBuffer: 1 << 28 }
        );
        expect(archive.status).toBe(0);
        const untar = spawnSync("tar", ["-x", "-C", dir], {
          input: archive.stdout,
        });
        expect(untar.status).toBe(0);
        symlinkSync(
          path.join(ROOT, "node_modules"),
          path.join(dir, "node_modules")
        );
      }
      return createRequire(__filename)(
        path.join(dir, "scripts/boards/capture.ts")
      ) as CaptureCode;
    };
    const head: CaptureCode = {
      boardContext,
      load,
      captureState,
      rowQueries,
      shoot,
    };
    const browser = await chromium.launch({ args: RASTER_ARGS });

    /**
     * One capture of a case's board, as regeneration makes it: every row the
     * board-theme draws is measured and shot in turn. Returns the case row's
     * recorded motion, or the WebP digest of its shot.
     */
    const observe = async (
      code: CaptureCode,
      c: TimingCase,
      key: string,
      condition: "normal" | "reproduced"
    ) => {
      const width = manifest.boards[c.board].width;
      const bt = boardThemes(sections, c.board, width).find(
        (t) => t.theme === c.theme
      )!;
      const plan = plannedCaptures(sections, bt, register).find(
        (p) => p.key === key
      );
      expect(plan, `${c.board} plans ${key}`).toBeDefined();
      const ctx = await code.boardContext(
        browser,
        sections,
        BOARDS,
        manifest,
        runtime!,
        { width, reducedMotion: plan!.rm }
      );
      const page = await ctx.newPage();
      const undo =
        condition === "reproduced"
          ? c.kind === "steps"
            ? await hostSpeed(ctx, page, "slow driver")
            : await loadedHost(ctx, page)
          : c.kind === "steps"
            ? await hostSpeed(ctx, page, "never behind")
            : () => {};
      try {
        await code.load(page, `${BOARD_ORIGIN}/${c.board}`, sections.clock);
        const rows =
          c.kind === "steps"
            ? [sections.rows.find((r) => r.id === c.row)!]
            : bt.rows;
        const capture = await skipWhenRefused(
          code.captureState(
            page,
            sections,
            code.rowQueries(rows, sections.rows, "board"),
            { state: plan!.state, theme: bt.theme, toggle: bt.toggle },
            "board",
            { hide: plan!.hide, allMotion: plan!.rm }
          )
        );
        if (c.kind === "steps")
          return JSON.stringify(capture.motion.filter((m) => m.row === c.row));
        let digest = "";
        for (const [id, row] of Object.entries(capture.rows)) {
          if (!row) continue;
          const png = await code.shoot(page, row.box, capture.frame);
          if (id === c.row) digest = sha256(await toWebp(page, png));
        }
        expect(digest, `${key} shoots ${c.row}`).not.toBe("");
        return digest;
      } finally {
        undo();
        await ctx.close();
      }
    };

    try {
      for (const c of TIMING_CASES)
        await test.step(c.id, async () => {
          const base = codeAt(c.base);
          if (c.kind === "steps") {
            // The affected record's directions in one capture: the record
            // must be there, and only its direction is compared.
            const affected = (json: string, label: string) => {
              const found = (JSON.parse(json) as Motion[])
                .filter(
                  (m) => m.key === c.affected.key && m.name === c.affected.name
                )
                .map((m) => m.direction)
                .sort();
              expect(
                found.length,
                `${c.id}, ${label}: ${c.affected.key} ${c.affected.name}`
              ).toBeGreaterThan(0);
              return found;
            };
            // The committed lines hold the direction at rest.
            const rested = committed.boards[c.board].captures[c.key].motion
              .filter(
                (m) =>
                  m.row === c.row &&
                  m.key === c.affected.key &&
                  m.name === c.affected.name
              )
              .map((m) => m.direction)
              .sort();
            expect(rested, `${c.id}: the committed direction`).toContain(
              c.affected.rested
            );
            // Both base captures hold every committed record, so the
            // difference between them is a direction, not a missing record.
            const baseNormal = affected(
              await observe(base, c, c.key, "normal"),
              "base, normal"
            );
            expect(baseNormal, `${c.id} at the base, normal`).toHaveLength(
              rested.length
            );
            const baseReproduced = affected(
              await observe(base, c, c.key, "reproduced"),
              "base, reproduced"
            );
            expect(
              baseReproduced,
              `${c.id} at the base, reproduced`
            ).toHaveLength(rested.length);
            expect(baseReproduced, `${c.id} at the base`).not.toEqual(
              baseNormal
            );
            for (const condition of ["normal", "reproduced"] as const)
              expect(
                affected(
                  await observe(head, c, c.key, condition),
                  `head, ${condition}`
                ),
                `${c.id} at the head, ${condition}`
              ).toEqual(rested);
            return;
          }
          const baseNormal = await observe(base, c, c.key, "normal");
          const baseReproduced = await observe(base, c, c.key, "reproduced");
          // Chromium 160 draws the opener's word one way (STU-539), so the
          // base no longer depends on timing. If this fails, the second
          // rendering is back: expect the base to differ again.
          expect(baseReproduced, `${c.id} at the base`).toBe(baseNormal);
          // The planned capture point is the state at rest, once the page
          // has drawn on after it settled. The base files that frame when
          // its first full-page shot is held back while the page draws on
          // (the reproduction), so that is the frame the head must file.
          const expected = baseReproduced;
          // The committed reference holds that frame: checked before the
          // head captures, which a busy host may refuse.
          const ref =
            committed.boards[c.board].captures[c.key].rows[c.row]?.shotSha;
          expect(ref, `${c.id}: the committed shot`).toBe(expected);
          for (const condition of ["normal", "reproduced"] as const)
            expect(
              await observe(head, c, c.key, condition),
              `${c.id} at the head, ${condition}`
            ).toBe(expected);
        });
    } finally {
      await browser.close();
      for (const dir of archives.values())
        rmSync(dir, { recursive: true, force: true });
    }
  });

  test("repeated-click motion is recorded the same on boards and site", async ({
    browser,
  }) => {
    chromiumOnly();
    test.setTimeout(20 * 60_000);
    const sections = readJson<Sections>(path.join(BOARDS, "sections.json"));
    const manifest = readJson<Manifest>(path.join(BOARDS, "manifest.json"));
    const spec = readSpec(path.join(BOARDS, "spec.json"));
    const row = sections.rows.find((r) => r.id === "home/holly")!;
    const html = pileFixture();
    const dir = tmp("fidelity-pile-");
    writeFileSync(path.join(dir, PILE_BOARD), html);
    const pinned: Manifest = {
      ...manifest,
      boards: {
        [PILE_BOARD]: { sha256: sha256(html), width: "1440", theme: "light" },
      },
    };
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://pile.local");
      if (url.pathname !== "/") {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(html);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const site = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
    try {
      const lines: Record<string, string> = {};
      for (const width of ["1440", "390"] as const) {
        // The states that click the same control more than once.
        const repeated = rowStates(sections, row, width).filter(
          (s) => (sections.states[s]?.steps?.length ?? 0) > 1
        );
        expect(repeated, `repeated clicks at ${width}`).toEqual([
          "holly-3",
          "holly-4",
          "holly-5",
          "holly-6",
        ]);
        for (const theme of THEMES)
          for (const state of repeated) {
            const seen: Record<string, string> = {};
            for (const side of ["board", "site"] as const)
              for (const condition of PILE_CONDITIONS) {
                const source = row.sources[width]![theme]!;
                // Each side reaches the theme as its check does: a board
                // drawn in it, or the toggle pressed; the site toggles.
                const toggle =
                  side === "board"
                    ? source.theme === "toggle"
                    : theme === "dark";
                const drawnDark =
                  side === "board" && theme === "dark" && !toggle;
                const opts = { width, reducedMotion: false };
                const ctx =
                  side === "board"
                    ? await boardContext(
                        browser,
                        sections,
                        dir,
                        pinned,
                        Buffer.from(""),
                        opts
                      )
                    : await siteContext(browser, sections, site, opts);
                const page = await ctx.newPage();
                const restore = await hostSpeed(ctx, page, condition);
                try {
                  await load(
                    page,
                    side === "board"
                      ? `${BOARD_ORIGIN}/${PILE_BOARD}${drawnDark ? "?theme=dark" : ""}`
                      : "/",
                    sections.clock
                  );
                  const capture = await captureState(
                    page,
                    sections,
                    rowQueries([row], sections.rows, side),
                    { state, theme, toggle },
                    side
                  );
                  seen[`${side} ${condition}`] = motionLines(
                    capture.motion,
                    row.id
                  );
                } finally {
                  restore();
                  await ctx.close();
                }
              }
            const label = `${state} ${width} ${theme}`;
            const [first, ...rest] = Object.values(seen);
            expect(first, `${label}: the slides are recorded`).toContain(
              "transition:transform enter"
            );
            for (const [k, v] of Object.entries(seen))
              expect(v, `${label}, ${k}`).toBe(first);
            expect(rest.length).toBe(Object.keys(seen).length - 1);
            lines[label] = first;
            // The fixture runs the board's own pile: it records what
            // regeneration committed for the real board.
            const committed =
              spec.boards[boardOf(row, width, theme)].captures[
                `${theme}/${state}`
              ];
            expect(committed, `${label} is committed`).toBeDefined();
            expect(first, `${label}: as committed`).toBe(
              motionLines(committed.motion, row.id)
            );
          }
      }
      expect(Object.keys(lines)).toHaveLength(16);
    } finally {
      await new Promise((r) => server.close(r));
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** The board a row is drawn on at a width and theme. */
const boardOf = (row: Row, width: Width, theme: Theme) =>
  row.sources[width]![theme]!.board;

/** A row's recorded motion, one line per motion, in recorded order. */
const motionLines = (motion: Motion[], row: string) =>
  motion
    .filter((m) => m.row === row)
    .map((m) => `${m.key} ${m.name} ${m.direction} ${m.duration}`)
    .join("\n");

/**
 * A holly-style deck for the fixture's two Holly photos: each slides in on a
 * 220 ms transform transition from its resting `offset`.
 */
const deckCss = (offset: string) =>
  `.frame.holly img { transform: ${offset}; transition: transform 220ms ease; }\n.frame.holly img.on { transform: none; }`;

/** The fixture page's name when it is served as a board. */
const PILE_BOARD = "pile.dc.html";

/**
 * The two host speeds a repeated click is captured under: one never behind
 * (the page's animation clock at 1/100, so no slide has moved when the next
 * click lands) and a slow driver (each click waits SLOW_CLICK_MS, longer
 * than the slide and the tuck, while the page draws frames throughout).
 */
const PILE_CONDITIONS = ["never behind", "slow driver"] as const;

/** The capture code PRV-33 starts from: its PR base on main (PRV-30). */
const PRE_PRV33 = "2e6f4a3";

/**
 * The two captures PRV-33 makes independent of timing, each with the case
 * that reproduces it. A "steps" case records the row's motion after
 * repeated clicks; its base is the capture code PRV-9 and PRV-10 are built
 * on, where the motion still depended on timing (see the root-cause record).
 * A "frame" case shoots the row once its state has settled; its base is
 * PRV-33's PR base.
 */
const TIMING_CASES = [
  {
    id: "pile-click-mid-slide",
    kind: "steps",
    row: "home/holly",
    board: "range-light-desktop.dc.html",
    theme: "light",
    key: "light/holly-4",
    base: PRE_PRV29,
    // The depth 2 to depth 1 slide, and its direction from rest.
    affected: {
      key: "image:2",
      name: "transition:transform",
      rested: "enter x-y+",
    },
  },
  {
    id: "opener-late-frame-dark",
    kind: "frame",
    row: "home/opener",
    board: "range-dark-desktop.dc.html",
    theme: "dark",
    key: "dark/tab-sites",
    base: PRE_PRV33,
  },
  {
    id: "opener-late-frame-light",
    kind: "frame",
    row: "home/opener",
    board: "range-light-desktop.dc.html",
    theme: "light",
    key: "light/tab-sites",
    base: PRE_PRV33,
  },
] as const;
type TimingCase = (typeof TIMING_CASES)[number];

/** The pinned runtime, or null when .cache/boards/ lacks it. */
function pinnedRuntime33(): Buffer | null {
  const file = path.join(ROOT, ".cache/boards/support.js");
  if (!existsSync(file)) return null;
  const bytes = readFileSync(file);
  const pin = readJson<Manifest>(path.join(BOARDS, "manifest.json")).runtime
    .sha256;
  return sha256(bytes) === pin ? bytes : null;
}
const NO_RUNTIME_33 = "the pinned canvas runtime is not in .cache/boards/";

/**
 * Skips a real board's capture on a busy host: the capture of a finished
 * animation that still fills refuses to run there (`hostBusy`), as CI skips
 * these for want of the pinned runtime.
 */
function skipWhenBusy() {
  const busy = hostBusy();
  test.skip(busy !== null, busy ?? "");
}

/**
 * The guard's refusal as a regeneration prints it when it stops there: the
 * trace of the HostBusyError fixRendering threw, with its load reading.
 */
const BUSY_STOP =
  /^HostBusyError: (the host is busy \(1-minute load [^\n]*)\n\s+at fixRendering /m;

/**
 * Skips, as skipWhenBusy does, when a real board's regeneration stopped
 * partway because the host became busy meanwhile (`hostBusy`): it exited
 * with the guard's own status (HOST_BUSY_EXIT), not on a boards:regen error
 * (a page error, whatever it says), and not killed or timed out.
 */
function skipWhenStoppedBusy(run: { status: number | null; stderr: string }) {
  const busy =
    run.status === HOST_BUSY_EXIT && !/^boards:regen: /m.test(run.stderr)
      ? BUSY_STOP.exec(run.stderr)
      : null;
  test.skip(busy !== null, busy?.[1] ?? "");
}

/**
 * A direct capture, skipped as skipWhenBusy does when the guard refused it
 * because the host became busy meanwhile (HostBusyError); any other error
 * fails.
 */
async function skipWhenRefused<T>(capture: Promise<T>): Promise<T> {
  try {
    return await capture;
  } catch (e) {
    test.skip(e instanceof HostBusyError, (e as Error).message);
    throw e;
  }
}

/**
 * A loaded host, for a new page: the page draws frames all the time, and
 * every request for a full-page shot (raw or through Playwright) waits
 * SLOW_SHOT_MS before it goes out, long enough for the page's own late
 * rendering to land first. Returns what undoes it.
 */
async function loadedHost(
  ctx: Awaited<ReturnType<Browser["newContext"]>>,
  page: Page
): Promise<() => void> {
  await page.addInitScript(() => {
    const loop = () => requestAnimationFrame(loop);
    loop();
  });
  const session = await ctx.newCDPSession(page);
  const cdp = Object.getPrototypeOf(session) as {
    send: (method: string, params?: Record<string, unknown>) => unknown;
  };
  await session.detach();
  const send = cdp.send;
  cdp.send = async function (this: unknown, method, params) {
    if (method === "Page.captureScreenshot" && params?.captureBeyondViewport)
      await new Promise((r) => setTimeout(r, SLOW_SHOT_MS));
    return send.call(this, method, params);
  };
  const shots = Object.getPrototypeOf(page) as {
    screenshot: Page["screenshot"];
  };
  const screenshot = shots.screenshot;
  shots.screenshot = async function (this: Page, opts) {
    if (opts?.fullPage) await new Promise((r) => setTimeout(r, SLOW_SHOT_MS));
    return screenshot.call(this, opts);
  };
  return () => {
    cdp.send = send;
    shots.screenshot = screenshot;
  };
}

/** Applies a host speed to a new page; returns what undoes it. */
async function hostSpeed(
  ctx: Awaited<ReturnType<Browser["newContext"]>>,
  page: Page,
  condition: (typeof PILE_CONDITIONS)[number]
): Promise<() => void> {
  if (condition === "never behind") {
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("Animation.enable");
    await cdp.send("Animation.setPlaybackRate", { playbackRate: 0.01 });
    return () => {};
  }
  await page.addInitScript(() => {
    const loop = () => requestAnimationFrame(loop);
    loop();
  });
  const proto = Object.getPrototypeOf(page.locator("html")) as {
    click: Locator["click"];
  };
  const click = proto.click;
  proto.click = async function (this: Locator, ...args) {
    await new Promise((r) => setTimeout(r, SLOW_CLICK_MS));
    return click.apply(this, args);
  };
  return () => {
    proto.click = click;
  };
}

/**
 * A page that runs Holly's pile script as the range boards carry it: the
 * board's own lines, from her treats to the `holly` object it draws (the
 * layout array, the depth, the tuck and untuck animations and the turns),
 * on six prints with the board's 220 ms transform transition and the
 * board's tuck keyframes. It carries both the board's and the site's row
 * selector, and a theme toggle, so it is captured as a board and as a site.
 */
function pileFixture(): string {
  const board = readFileSync(
    path.join(BOARDS, "range-light-desktop.dc.html"),
    "utf8"
  );
  const lines = board.split("\n");
  const from = lines.findIndex((l) => l.includes("const treats = st.treats"));
  const give = lines.findIndex(
    (l, i) => i > from && l.includes("give: () => hTurn(")
  );
  expect(from, "the board's pile script").toBeGreaterThan(0);
  expect(give, "the board's pile script ends").toBeGreaterThan(from);
  const script = lines.slice(from, give + 2).join("\n");
  expect(script.trimEnd().endsWith("};"), "the holly object closes").toBe(true);
  // Every range board carries the same pile.
  for (const other of ["range-dark-desktop.dc.html", "range-phone.dc.html"])
    expect(
      readFileSync(path.join(BOARDS, other), "utf8"),
      `${other} carries the same pile script`
    ).toContain(script);
  const keyframes = board.match(/@keyframes (?:un)?tuck-[ab]\{.*\}\}/g) ?? [];
  expect(keyframes, "the tuck keyframes").toHaveLength(4);
  const transition = "transition: transform 220ms ease;";
  const prints = board.match(/<img src="img\/holly-[^>]*>/g) ?? [];
  expect(prints, "six prints").toHaveLength(6);
  for (const p of prints) expect(p).toContain(transition);
  const photo =
    "data:image/svg+xml," +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600"><rect width="600" height="600" fill="#8a7"/></svg>'
    );
  const imgs = prints
    .map(
      (_, i) =>
        `<img src="${photo}" alt="" width="600" height="600" data-print="${i}" style="position: absolute; top: 0.75rem; left: 0.75rem; display: block; width: calc(100% - 1.5rem); height: calc(100% - 1.5rem); box-sizing: border-box; ${transition}">`
    )
    .join("\n      ");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Pile</title>
<style>
:root { --ink: #1a1a1a; --paper: #fbfaf7; }
:root.dark { --ink: #f2f0ea; --paper: #141414; }
body { margin: 0; background: var(--paper); color: var(--ink); font: 16px/24px sans-serif; }
${keyframes.join("\n")}
</style></head>
<body>
<header><button type="button" id="theme"></button></header>
<main>
  <section aria-labelledby="holly-title" data-board-section="home/holly" style="padding: 40px;">
    <h2 id="holly-title">Holly</h2>
    <div role="group" aria-label="Photos of Holly" style="position: relative; width: 13rem; height: 13rem;">
      ${imgs}
    </div>
    <button type="button" id="prev" aria-label="Previous photo of Holly">&lsaquo;</button>
    <p id="counter" aria-live="polite"></p>
    <button type="button" id="next" aria-label="Next photo of Holly">&rsaquo;</button>
  </section>
</main>
<script>
(() => {
  let st = {};
  let dark = location.search.includes("theme=dark");
  const set = (patch) => {
    st = Object.assign({}, st, patch);
    draw();
  };
  const view = () => {
${script}
    return holly;
  };
  let holly;
  const theme = document.getElementById("theme");
  function draw() {
    holly = view();
    document.querySelectorAll("[data-print]").forEach((img, i) => {
      img.alt = holly["alt" + i];
      img.style.zIndex = holly["z" + i];
      img.style.transform = holly["tf" + i];
      img.style.animation = holly["an" + i];
    });
    document.getElementById("counter").textContent = holly.counter;
    document.documentElement.classList.toggle("dark", dark);
    theme.textContent = dark ? "Switch to the light theme" : "Switch to the dark theme";
  }
  draw();
  document.getElementById("prev").addEventListener("click", () => holly.prev());
  document.getElementById("next").addEventListener("click", () => holly.next());
  theme.addEventListener("click", () => {
    dark = !dark;
    draw();
  });
})();
</script>
</body></html>
`;
}

test("PRV-33 changes only scoped paths", () => {
  chromiumOnly();
  const range = prRange();
  test.skip(!range, "a build without PR_HEAD_SHA has no PR to judge");
  const { base, head } = range!;
  test.skip(
    existsAt(base, TICKET_33),
    `${base} already holds ${TICKET_33}: PRV-33's scope is checked on its own PR`
  );
  expect(existsAt(head, TICKET_33), "the PR adds its ticket").toBe(true);
  const changed = git([
    "diff",
    "--name-only",
    "--no-renames",
    `${base}...${head}`,
  ])
    .split("\n")
    .filter(Boolean);
  const scope =
    /^(scripts\/boards\/|e2e\/fidelity-harness\.spec\.ts$|docs\/boards\/spec\.json$|docs\/boards\/ref\/|docs\/tickets\/PRV-33\.md$)/;
  expect(
    changed.filter((f) => !scope.test(f)),
    "outside Scope"
  ).toEqual([]);

  // Tolerances (compare.ts), row definitions (sections.json), the
  // deviations register and the manifest equal the base.
  for (const f of [
    "scripts/boards/compare.ts",
    "docs/boards/sections.json",
    "docs/boards/deviations.md",
    "docs/boards/manifest.json",
  ])
    expect(git(["rev-parse", `${head}:${f}`]), f).toBe(
      git(["rev-parse", `${base}:${f}`])
    );

  // The root-cause record lists every capture whose values may change.
  const record = git(["show", `${head}:${TICKET_33}`]);
  for (const [row, { states, boards }] of Object.entries(PRV33_MOTION))
    expect(record, `the record lists ${row}`).toContain(
      `\`${row}\`: ${states.map((s) => `\`${s}\``).join(", ")} on ${boards
        .map((b) => `\`${b}\``)
        .join(", ")}.`
    );
  expect(record, "the record lists the opener's captures").toContain(
    `\`home/opener\`: every \`${PRV33_OPENER.state}\` capture on ${PRV33_OPENER.boards
      .map((b) => `\`${b}\``)
      .join(", ")}.`
  );

  /** The state a capture key reaches: its theme, variant and -rm dropped. */
  const stateOf = (key: string) =>
    key
      .slice(key.indexOf("/") + 1)
      .replace(/-rm$/, "")
      .split("+")[0];
  const motionListed = (board: string, row: string | null, key: string) =>
    row !== null &&
    !!PRV33_MOTION[row]?.boards.includes(board) &&
    PRV33_MOTION[row].states.includes(stateOf(key));
  const openerListed = (board: string, key: string) =>
    (PRV33_OPENER.boards as readonly string[]).includes(board) &&
    stateOf(key) === PRV33_OPENER.state;
  /** A capture with what the record lets change left out. */
  const rest = (board: string, key: string, capture: Capture) => {
    const rows = { ...capture.rows };
    const opener = rows["home/opener"];
    if (opener && openerListed(board, key)) {
      const kept: Partial<RowMeasure> = { ...opener };
      delete kept.shot;
      delete kept.shotSha;
      rows["home/opener"] = kept as RowMeasure;
    }
    return JSON.stringify({
      ...capture,
      rows,
      motion: capture.motion.filter((m) => !motionListed(board, m.row, key)),
    });
  };
  // Each side must pack back to its own bytes, so nothing the comparison
  // below cannot see is in either file.
  const specAt = (sha: string) => {
    const text = git(["show", `${sha}:docs/boards/spec.json`]);
    const spec = unpackSpec(text);
    expect(packSpec(spec), `${sha}: spec.json packs back to its bytes`).toBe(
      text
    );
    return spec;
  };
  const was = specAt(base);
  const now = specAt(head);
  const { boards: wasBoards, ...wasTop } = was;
  const { boards: nowBoards, ...nowTop } = now;
  expect(JSON.stringify(nowTop), "the spec's top level").toBe(
    JSON.stringify(wasTop)
  );
  expect(Object.keys(nowBoards)).toEqual(Object.keys(wasBoards));
  const stray: string[] = [];
  for (const [board, b] of Object.entries(nowBoards)) {
    const { captures: ca, ...restA } = wasBoards[board];
    const { captures: cb, ...restB } = b;
    if (JSON.stringify(restA) !== JSON.stringify(restB)) stray.push(board);
    expect(Object.keys(cb), board).toEqual(Object.keys(ca));
    for (const [key, capture] of Object.entries(cb))
      if (rest(board, key, capture) !== rest(board, key, ca[key]))
        stray.push(`${board} ${key}`);
  }
  expect(stray, "spec.json changes outside the recorded captures").toEqual([]);

  // A reference file may be added, removed or changed only when every
  // capture that names it, at the base or the head, is a listed opener
  // capture's opener shot.
  const namedBy = new Map<string, string[]>();
  for (const spec of [was, now])
    for (const [board, b] of Object.entries(spec.boards))
      for (const [key, capture] of Object.entries(b.captures))
        for (const [row, m] of Object.entries(capture.rows))
          if (m?.shot)
            namedBy.set(m.shot, [
              ...(namedBy.get(m.shot) ?? []),
              row === "home/opener" && openerListed(board, key)
                ? "listed"
                : `${board} ${key} ${row}`,
            ]);
  const refs = changed.filter((f) => f.startsWith("docs/boards/ref/"));
  const unlisted = refs.filter((f) => {
    const users = namedBy.get(f.slice("docs/boards/".length)) ?? [];
    return !users.length || users.some((u) => u !== "listed");
  });
  expect(unlisted, "reference files outside the recorded captures").toEqual([]);
});

/** PRV-33's ticket, with the root-cause records. */
const TICKET_33 = "docs/tickets/PRV-33.md";

/**
 * The repeated-click captures PRV-33's root-cause record lists: on these
 * boards, these states' recorded motion of the row may change.
 */
const PRV33_MOTION: Record<
  string,
  { states: readonly string[]; boards: readonly string[] }
> = {
  "home/holly": {
    states: ["holly-3", "holly-4", "holly-5", "holly-6"],
    boards: [
      "range-light-desktop.dc.html",
      "range-dark-desktop.dc.html",
      "range-phone.dc.html",
    ],
  },
  "seth/photos": {
    states: ["gallery-3", "gallery-4"],
    boards: ["range-profile-seth-desktop.dc.html", "pages-seth-phone.dc.html"],
  },
  "christine/photos": {
    states: ["gallery-3", "gallery-4"],
    boards: [
      "range-profile-christine-desktop.dc.html",
      "pages-christine-phone.dc.html",
    ],
  },
  "post-life/gallery": {
    states: ["gallery-3", "gallery-4", "gallery-5", "gallery-6"],
    boards: [
      "pages-post-life-desktop.dc.html",
      "pages-post-life-phone.dc.html",
    ],
  },
};

/** The opener captures PRV-33's record lists: their opener shot may change. */
const PRV33_OPENER = {
  state: "tab-sites",
  boards: ["range-light-desktop.dc.html", "range-dark-desktop.dc.html"],
} as const;

/** PRV-36's ticket: its PR-boundary checks run on the PR that adds it. */
const PRV36_TICKET = "docs/tickets/PRV-36.md";
const PRV36_ONLY = "PRV-36's checks run on the PR that adds its ticket";
/** The paths PRV-36's PR may change, beside the range boards' ref/ files. */
const PRV36_SCOPE = [
  "docs/boards/deviations.md",
  "docs/boards/sections.json",
  "docs/boards/spec.json",
  "e2e/fidelity-harness.spec.ts",
  PRV36_TICKET,
];
/**
 * The main commit PRV-36 rebased onto (PRV-5's merge, after PRV-34), where
 * AC6 counts its keys.
 */
const PRV36_COUNTED_BASE = "9804df42b0a2941ca81fbf58294fba17fa7ab3ad";
/** The capture keys D19 adds at PRV36_COUNTED_BASE (AC6). */
const PRV36_ADDED_AT_COUNTED_BASE = 120;
/**
 * The interiors D19 covers and the states each is drawn and compared in
 * (each with its reduced-motion variant), the same at 1440 and 390.
 */
const D19_CELLS: Record<string, string[]> = {
  "home/plate-finance-interior": ["tab-finance", "plate-next"],
  "home/plate-sites-interior": ["tab-sites"],
  "home/plate-testing-interior": ["tab-testing", "plate-prev"],
};
const D19_INTERIORS = Object.keys(D19_CELLS);
/** The lab interiors: their plates draw no credit line, so D19 skips them. */
const LAB_INTERIORS = [
  "home/plate-mobile-interior",
  "home/plate-ai-interior",
  "home/plate-3d-interior",
];
/** D19's line in the register, exactly as signed (owner, 2026-12-02). */
const D19_ROW =
  '| D19 | home/plate-finance-interior, home/plate-sites-interior, home/plate-testing-interior | tab-finance, tab-finance-rm, plate-next, plate-next-rm, tab-sites, tab-sites-rm, tab-testing, tab-testing-rm, plate-prev, plate-prev-rm | 1440, 390 | light, dark | `later` | `a[href="#seth"], a[href="#christine"]` | `text` | each plate\'s credit line ships as plain text until PRV-8 links the names (owner, 2026-12-02: "Only the three with the line") | owner, 2026-12-02 | PRV-8 |';
/** D19 as the owner signed it (2026-12-02): every cell, its expiry included. */
const D19_SIGNED: Deviation = {
  id: "D19",
  section: D19_INTERIORS,
  state: Object.values(D19_CELLS)
    .flat()
    .flatMap((s) => [s, `${s}-rm`]),
  width: ["1440", "390"],
  theme: ["light", "dark"],
  property: "later",
  board: 'a[href="#seth"], a[href="#christine"]',
  built: "text",
  from: 'each plate\'s credit line ships as plain text until PRV-8 links the names (owner, 2026-12-02: "Only the three with the line")',
  accepted: "owner, 2026-12-02",
  expires: "PRV-8",
};
/** The later entry each D19 interior carries, as the Dashboards plate's. */
const D19_ENTRY: Later = {
  ticket: "PRV-8",
  hide: [{ selector: 'a[href="#seth"], a[href="#christine"]', mode: "unwrap" }],
};

/** Whether the run is PRV-36's PR: its head adds the ticket. */
const onPrv36 = (range: PrRange | null) =>
  !!range &&
  !existsAt(range.base, PRV36_TICKET) &&
  existsAt(range.head, PRV36_TICKET);

/** How a register's D19 differs from the signed row, one line per cell. */
function d19Problems(deviations: Deviation[]): string[] {
  const d = deviations.find((x) => x.id === "D19");
  if (!d) return ["D19 is not in the register"];
  return (Object.keys(D19_SIGNED) as (keyof Deviation)[])
    .filter((k) => JSON.stringify(d[k]) !== JSON.stringify(D19_SIGNED[k]))
    .map(
      (k) =>
        `D19 ${k}: expected ${JSON.stringify(D19_SIGNED[k])}, got ${JSON.stringify(d[k])}`
    );
}

/**
 * Where D19's line sits: after D16's, and, when `last` is set (PRV-36's own
 * PR), as the register's last row (rows added before it, such as PRV-34's
 * D17, keep their place).
 */
function d19PlaceProblems(lines: string[], last: boolean): string[] {
  const at = lines.indexOf(D19_ROW);
  const d16 = lines.findIndex((l) => l.startsWith("| D16 |"));
  const out: string[] = [];
  if (at < 0) return ["deviations.md: D19's signed line is missing"];
  if (d16 < 0 || d16 > at) out.push("deviations.md: D19 does not follow D16");
  if (last && lines[at + 1]?.startsWith("|"))
    out.push("deviations.md: D19 is not the register's last row");
  return out;
}

/** Every D19 cell: interior, width, theme and state (reduced motion too). */
function d19Cells() {
  const out: {
    id: string;
    width: Width;
    theme: Theme;
    state: string;
    rm: boolean;
  }[] = [];
  for (const id of D19_INTERIORS)
    for (const width of WIDTHS)
      for (const theme of THEMES)
        for (const state of D19_CELLS[id])
          for (const rm of [false, true])
            out.push({ id, width, theme, state, rm });
  return out;
}

/** Sections with D19's three later entries taken out, as at PRV-36's base. */
function withoutD19(sections: Sections): Sections {
  const out = structuredClone(sections);
  for (const row of out.rows) {
    if (!D19_INTERIORS.includes(row.id) || !row.later) continue;
    row.later = row.later.filter(
      (l) => JSON.stringify(l) !== JSON.stringify(D19_ENTRY)
    );
    if (!row.later.length) delete row.later;
  }
  return out;
}

/** A capture key's parts: theme, state, pending deviations, reduced motion. */
function keyParts(key: string) {
  const m = /^([^/]+)\/(.+?)(?:\+pre-([^-]+))?(-rm)?$/.exec(key);
  if (!m) throw new Error(`not a capture key: ${key}`);
  return {
    theme: m[1],
    state: m[2],
    pending: m[3]?.split("+") ?? [],
    rm: !!m[4],
  };
}

const isCredit = (k: KeyMeasure) =>
  k.key.startsWith("control:") &&
  (k.label === "Seth" || k.label === "Christine");

/**
 * How an interior's entry in a D19 variant differs from its twin's (the same
 * key without D19), beyond losing the Seth and Christine controls and the
 * gaps they make: its copy, order and what it shows are the twin's, its box
 * and every other key within the key tolerance, the remaining controls
 * renumbered in order. The twin must link both names.
 */
function creditProblems(
  at: string,
  was: RowMeasure | null | undefined,
  now: RowMeasure | null | undefined
): string[] {
  if (!was || !now) return was || now ? [`${at}: drawn on one side only`] : [];
  const out: string[] = [];
  const labels = was.keys.filter(isCredit).map((k) => k.label);
  if (labels.join(",") !== "Seth,Christine")
    out.push(`${at}: the twin links [${labels.join(", ")}]`);
  if (now.keys.some(isCredit)) out.push(`${at}: still counts a credit link`);
  if (now.copy !== was.copy) out.push(`${at}: its copy differs`);
  if (now.order !== was.order) out.push(`${at}: its order differs`);
  if (JSON.stringify(now.shows) !== JSON.stringify(was.shows))
    out.push(`${at}: what it shows differs`);
  if (now.box.some((v, i) => Math.abs(v - was.box[i]) > TOLERANCE.key))
    out.push(`${at}: its box moves`);
  let control = 0;
  const want = was.keys
    .filter((k) => !isCredit(k))
    .map((k) =>
      k.key.startsWith("control:") ? { ...k, key: `control:${control++}` } : k
    );
  if (want.length !== now.keys.length)
    out.push(`${at}: ${now.keys.length} keys, want ${want.length}`);
  want.forEach((w, i) => {
    const k = now.keys[i];
    if (!k) return;
    const rest = (x: KeyMeasure) => JSON.stringify({ ...x, box: null });
    if (rest(k) !== rest(w)) out.push(`${at} ${w.key} ${w.label}: differs`);
    else if (keyDrift(w, k).length)
      out.push(
        `${at} ${w.key} ${w.label}: moves on ${keyDrift(w, k).join(", ")}`
      );
  });
  return out;
}

/**
 * A parent row's shot in a D19 variant and its twin's, with the interior's
 * credit line in the shot's pixels: the one place the two may differ.
 */
interface UnderlinePair {
  at: string;
  shot: string;
  twinShot: string;
  credit: [number, number, number, number];
}

/** The rows whose shots draw an interior: the range and its plate. */
const d19Parents = (interior: string) => [
  "home/range",
  interior.replace(/-interior$/, ""),
];

/**
 * AC3 on committed references: every capture key the plan adds with D19
 * pending, against its twin (the same key without D19). The D19 interiors,
 * in their listed cells, lose only the credit links (creditProblems). The
 * rows whose shots draw that interior (the range and its plate) equal the
 * twin's in every field but `shot` and `shotSha`; where their shots differ,
 * the pair is returned for the pixel check (underlineProblems). Every other
 * entry, and the capture's motion, palette and frame, equal the twin's byte
 * for byte (amendment, 2026-12-02).
 */
function d19TwinProblems(inputs: BoardInputs): {
  problems: string[];
  pairs: UnderlinePair[];
} {
  const out: string[] = [];
  const pairs = new Map<string, UnderlinePair>();
  const noShot = (r: RowMeasure | null | undefined) =>
    JSON.stringify(r, (k, v: unknown) =>
      k === "shot" || k === "shotSha" ? undefined : v
    );
  for (const board of RANGE_BOARDS) {
    const pin = inputs.manifest.boards[board];
    const captures = inputs.spec.boards[board].captures;
    for (const bt of boardThemes(inputs.sections, board, pin.width))
      for (const plan of plannedCaptures(
        inputs.sections,
        bt,
        inputs.register
      )) {
        if (!plan.pending.includes("D19")) continue;
        const twinKey = keyWithout(plan.key, "D19");
        const now = captures[plan.key];
        const was = captures[twinKey];
        const at = `${board} ${plan.key}`;
        if (!now || !was) {
          out.push(`${at}: ${now ? `no twin ${twinKey}` : "missing"}`);
          continue;
        }
        const { rows: nowRows, ...nowRest } = now;
        const { rows: wasRows, ...wasRest } = was;
        if (JSON.stringify(nowRest) !== JSON.stringify(wasRest))
          out.push(
            `${at}: its motion, palette or frame differs from ${twinKey}`
          );
        const state = stateName(plan.state, { rm: plan.rm });
        const inCell = (id: string) =>
          D19_INTERIORS.includes(id) &&
          D19_CELLS[id].flatMap((s) => [s, `${s}-rm`]).includes(state);
        const interior = D19_INTERIORS.find((id) => inCell(id) && nowRows[id]);
        for (const id of new Set([
          ...Object.keys(wasRows),
          ...Object.keys(nowRows),
        ])) {
          const now = nowRows[id];
          const was = wasRows[id];
          if (inCell(id)) out.push(...creditProblems(`${at} ${id}`, was, now));
          else if (JSON.stringify(now) === JSON.stringify(was)) continue;
          else if (
            !interior ||
            !d19Parents(interior).includes(id) ||
            noShot(now) !== noShot(was)
          )
            out.push(`${at} ${id}: differs from ${twinKey}`);
          else {
            // The credit line in this row's shot: the interior's text key,
            // moved from the interior's box into the parent's.
            const line = nowRows[interior]!.keys.find(
              (k) => k.label === CREDIT
            );
            if (!line || !now!.shot || !was!.shot) {
              out.push(`${at} ${id}: its shot differs, no credit line`);
              continue;
            }
            const box = nowRows[interior]!.box;
            pairs.set(`${now!.shot} ${was!.shot}`, {
              at: `${at} ${id}`,
              shot: now!.shot,
              twinShot: was!.shot,
              credit: [
                box[0] + line.box[0] - now!.box[0],
                box[1] + line.box[1] - now!.box[1],
                line.box[2],
                line.box[3],
              ],
            });
          }
        }
      }
  }
  return { problems: out, pairs: [...pairs.values()] };
}

/** At most this many pixels differ strongly: the two names' underlines. */
const UNDERLINE_PIXELS = 90;
/** A channel difference above this is drawn, not lossy re-encoding noise. */
const UNDERLINE_LEVELS = 48;

/**
 * The pixel check on each parent pair: the two shots, decoded in Chromium,
 * differ by more than UNDERLINE_LEVELS in at most UNDERLINE_PIXELS pixels,
 * all in one pixel row inside the interior's credit line. Everything else
 * is lossy WebP re-encoding noise below that level.
 */
async function underlineProblems(
  browser: Browser,
  pairs: UnderlinePair[],
  file: (shot: string) => Buffer
): Promise<string[]> {
  const out: string[] = [];
  const page = await browser.newPage();
  try {
    for (const p of pairs) {
      const strong = await page.evaluate(
        async ({ a, b, level }) => {
          const decode = async (b64: string) => {
            const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
            const bmp = await createImageBitmap(
              new Blob([bytes], { type: "image/webp" })
            );
            const canvas = new OffscreenCanvas(bmp.width, bmp.height);
            const ctx = canvas.getContext("2d")!;
            ctx.drawImage(bmp, 0, 0);
            return ctx.getImageData(0, 0, bmp.width, bmp.height);
          };
          const x = await decode(a);
          const y = await decode(b);
          if (x.width !== y.width || x.height !== y.height)
            return { size: false, n: 0, x0: 0, y0: 0, x1: 0, y1: 0 };
          let n = 0;
          let [x0, y0, x1, y1] = [Infinity, Infinity, -1, -1];
          for (let i = 0; i < x.data.length; i += 4) {
            let d = 0;
            for (let c = 0; c < 3; c++)
              d = Math.max(d, Math.abs(x.data[i + c] - y.data[i + c]));
            if (d <= level) continue;
            n++;
            const px = (i / 4) % x.width;
            const py = Math.floor(i / 4 / x.width);
            [x0, y0] = [Math.min(x0, px), Math.min(y0, py)];
            [x1, y1] = [Math.max(x1, px), Math.max(y1, py)];
          }
          return { size: true, n, x0, y0, x1, y1 };
        },
        {
          a: file(p.shot).toString("base64"),
          b: file(p.twinShot).toString("base64"),
          level: UNDERLINE_LEVELS,
        }
      );
      const [cx, cy, cw, ch] = p.credit;
      if (!strong.size) out.push(`${p.at}: its shot's size differs`);
      else if (strong.n > UNDERLINE_PIXELS)
        out.push(`${p.at}: ${strong.n} pixels differ strongly`);
      else if (
        strong.n &&
        (strong.y0 !== strong.y1 ||
          strong.x0 < cx ||
          strong.x1 > cx + cw ||
          strong.y0 < cy ||
          strong.y1 > cy + ch)
      )
        out.push(
          `${p.at}: strong pixels ${strong.x0},${strong.y0}-${strong.x1},${strong.y1} outside the credit line ${p.credit.join(",")} or over several rows`
        );
    }
  } finally {
    await page.close();
  }
  return out;
}

/**
 * What PRV-36's PR changed in the committed references, judged with each
 * side's own planner: the boards whose plans differ, the capture keys the
 * head adds, the shots it re-files, and every problem. Only D19 variants are
 * added (each with D19 pending); no capture is dropped or re-planned; every
 * pre-existing capture equals the base's apart from re-filed shot paths. A
 * shot is re-filed only where regen now makes the same bytes first in a D19
 * variant, so the file is named after that variant (and the row of it that
 * draws the image first): same digest, same bytes, a path the base did not
 * have. Every file under the range boards'
 * ref/ is one a capture names; unaffected boards equal the base. `plant`
 * edits the head's spec and blobs first, for planted defects.
 */
function prv36Changes(
  range: PrRange,
  plant?: (spec: SpecFile, blobs: Map<string, string>) => void
) {
  const fork = forkOf(range);
  const base = inputsAt(fork);
  const head = inputsAt(range.head);
  const before = plansOnce(fork);
  const after = plansOnce(range.head);
  const boards = Object.keys(head.manifest.boards).sort();
  const affected = boards.filter(
    (b) => JSON.stringify(before[b]) !== JSON.stringify(after[b])
  );
  const added: Record<string, string[]> = {};
  const moved: string[] = [];
  const problems: string[] = [];
  const baseBlobs = refBlobs(fork);
  const headBlobs = refBlobs(range.head);
  plant?.(head.spec, headBlobs);
  const prefix = (board: string) => `ref/${board.replace(/\.dc\.html$/, "")}/`;
  for (const board of boards) {
    if (!affected.includes(board)) {
      if (
        JSON.stringify(head.spec.boards[board]) !==
        JSON.stringify(base.spec.boards[board])
      )
        problems.push(`${board}: its spec.json entry differs from the base`);
      for (const f of new Set([...baseBlobs.keys(), ...headBlobs.keys()]))
        if (
          f.startsWith(prefix(board)) &&
          baseBlobs.get(f) !== headBlobs.get(f)
        )
          problems.push(`${f}: differs from the base`);
      continue;
    }
    const pin = head.manifest.boards[board];
    const { captures: was, ...wasMeta } = base.spec.boards[board];
    const { captures: now, ...nowMeta } = head.spec.boards[board];
    if (JSON.stringify(nowMeta) !== JSON.stringify(wasMeta))
      problems.push(`${board}: its pins or photos differ from the base`);
    added[board] = Object.keys(after[board]).filter(
      (k) => !(k in before[board])
    );
    for (const k of Object.keys(before[board]))
      if (!(k in after[board]))
        problems.push(`${board} ${k}: no longer planned`);
      else if (after[board][k] !== before[board][k])
        problems.push(`${board} ${k}: re-planned`);
    for (const k of added[board]) {
      const { plan } = JSON.parse(after[board][k]) as { plan: PlannedCapture };
      if (!plan.pending.includes("D19"))
        problems.push(`${board} ${k}: added without D19 pending`);
      if (!(keyWithout(k, "D19") in before[board]))
        problems.push(`${board} ${k}: its twin is not planned at the base`);
      if (!now[k]) problems.push(`${board} ${k}: planned, not in spec.json`);
    }
    for (const k of Object.keys(now))
      if (!(k in was) && !added[board].includes(k))
        problems.push(`${board} ${k}: in spec.json, not an added variant`);
    for (const k of Object.keys(was)) {
      if (!now[k]) {
        problems.push(`${board} ${k}: dropped from spec.json`);
        continue;
      }
      if (withoutPaths(now[k]) !== withoutPaths(was[k]))
        problems.push(`${board} ${k}: its entry differs from the base`);
      for (const [id, row] of Object.entries(now[k].rows)) {
        const old = was[k].rows[id];
        if (!row?.shot || !old?.shot) continue;
        if (row.shot === old.shot) {
          if (headBlobs.get(row.shot) !== baseBlobs.get(old.shot))
            problems.push(
              `${board} ${k} ${id}: ${row.shot} differs from the base`
            );
          continue;
        }
        const label = (key: string) => key.slice(key.indexOf("/") + 1);
        // A D19 variant names the file: regen keeps one file per image on
        // a board, named after the first row and capture that draws it.
        const namedAfterVariant = added[board].some(
          (a) =>
            a.startsWith(`${keyParts(k).theme}/`) &&
            Object.entries(now[a]?.rows ?? {}).some(
              ([rid, r]) =>
                r?.shot === row.shot &&
                row.shot ===
                  refPath(board, rid, label(a), pin.width, keyParts(a).theme)
            )
        );
        if (
          baseBlobs.has(row.shot) ||
          !namedAfterVariant ||
          headBlobs.get(row.shot) !== baseBlobs.get(old.shot)
        )
          problems.push(
            `${board} ${k} ${id}: re-filed ${old.shot} -> ${row.shot} is not a D19 variant's same bytes`
          );
        else moved.push(`${board} ${k} ${id}`);
      }
    }
    // Every file under this board's ref/ is named by a capture.
    const named = new Set(
      Object.values(now).flatMap((c) =>
        Object.values(c.rows)
          .map((r) => r?.shot)
          .filter((f): f is string => !!f)
      )
    );
    for (const f of headBlobs.keys())
      if (f.startsWith(prefix(board)) && !named.has(f))
        problems.push(`${f}: no capture names it`);
    for (const f of named)
      if (!headBlobs.has(f)) problems.push(`${f}: named, not committed`);
  }
  return { fork, base, head, affected, added, moved, problems };
}

/**
 * What PRV-36's diff changes beyond its scope: a path outside it; any
 * register line but D19's, or D19's off its signed text or place (after
 * D16, the register's last row); and any sections.json change but the three interiors' later
 * entries, each exactly the Dashboards plate's.
 */
function prv36ScopeProblems(diff: {
  files: string[];
  baseRegister: string;
  headRegister: string;
  baseSections: Sections;
  headSections: Sections;
}): string[] {
  const out: string[] = [];
  const refDirs = RANGE_BOARDS.map(
    (b) => `docs/boards/ref/${b.replace(/\.dc\.html$/, "")}/`
  );
  if (!diff.files.includes(PRV36_TICKET))
    out.push(`${PRV36_TICKET}: not added`);
  for (const f of diff.files)
    if (!PRV36_SCOPE.includes(f) && !refDirs.some((d) => f.startsWith(d)))
      out.push(`${f}: outside PRV-36's scope`);
  const was = diff.baseRegister.split("\n");
  const now = diff.headRegister.split("\n");
  const at = now.indexOf(D19_ROW);
  if (at < 0 || now.lastIndexOf(D19_ROW) !== at)
    out.push("deviations.md: D19's signed line is not there once");
  else out.push(...d19PlaceProblems(now, true));
  if (JSON.stringify(now.filter((l) => l !== D19_ROW)) !== JSON.stringify(was))
    out.push("deviations.md: changes beyond D19's line");
  for (const id of D19_INTERIORS) {
    const row = diff.headSections.rows.find((r) => r.id === id);
    if (JSON.stringify(row?.later) !== JSON.stringify([D19_ENTRY]))
      out.push(`sections.json ${id}: its later list is not D19's entry`);
  }
  if (!isDeepStrictEqual(withoutD19(diff.headSections), diff.baseSections))
    out.push("sections.json: changes beyond D19's later entries");
  return out;
}

/** The worktrees of this repository: path and checked-out commit. */
function worktrees(): { path: string; head: string }[] {
  return git(["worktree", "list", "--porcelain"])
    .split("\n\n")
    .map((block) => ({
      path: /^worktree (.+)$/m.exec(block)?.[1] ?? "",
      head: /^HEAD ([0-9a-f]{40})$/m.exec(block)?.[1] ?? "",
    }))
    .filter((w) => w.path && w.head);
}

// --- PRV-46: signed copy rows at regen, and frame rows on lists -------------

const P46_TICKET = "docs/tickets/PRV-46.md";
const P46_ORIGIN = "http://p46.invalid";
/** Whether the run is PRV-46's PR: its base lacks the ticket, its head adds it. */
const onPrv46 = (range: PrRange | null) =>
  !!range &&
  !existsAt(range.base, P46_TICKET) &&
  existsAt(range.head, P46_TICKET);
const P46_ROW: Row = {
  id: "s",
  section: "s",
  route: "/work",
  ticket: "PRV-46",
  built: true,
  board: "#s",
  site: "#s",
  render: [{ text: "10 projects" }],
  sources: {
    "1440": {
      light: { board: "p46.dc.html", theme: "drawn" },
      dark: { board: "p46.dc.html", theme: "toggle" },
    },
    "390": null,
  },
  states: ["default"],
};
const P46_SECTIONS: Sections = {
  ...OMIT_SECTIONS,
  keys: LIST_KEYS,
  states: {},
  rows: [P46_ROW],
};
const P46_WHERE: Where = { state: "default", width: "1440", theme: "light" };
const P46_COPY: Deviation = {
  id: "D31",
  section: ["s"],
  state: ["default"],
  width: ["1440"],
  theme: ["light"],
  property: "copy",
  board: "10 projects",
  built: "4 projects",
  from: "harness",
  accepted: "owner, 2026-12-08",
  expires: null,
};
const P46_FRAME: Deviation = {
  id: "D28",
  section: ["s"],
  state: ["default"],
  width: ["1440", "390"],
  theme: ["light"],
  property: "frame",
  board: 'ol > sc-for > li > div[aria-hidden="true"]:first-child',
  built: "ol > li > .pv",
  from: "harness",
  accepted: "owner, 2026-12-08",
  expires: null,
};
/** D28 under no board loop: a list only at two frames or more. */
const P46_PLAIN: Deviation = { ...P46_FRAME, board: "ol > li > .pv" };
interface P46Card {
  /** The preview frame's height. */
  pv: number;
  /** Inline style added to its frame, heading. */
  pvStyle?: string;
  hStyle?: string;
}
/**
 * A work list page: a heading, a count line sized by its text and a list of
 * cards, each a preview frame (aria-hidden), a heading and a link.
 */
const p46Html = (
  count: string,
  cards: P46Card[],
  extra = "",
  more = ""
): string =>
  "<style>body{margin:0;font:16px/24px sans-serif}#s{width:800px;padding:20px}" +
  "h1{margin:0;font:700 40px/48px serif}.c{margin:8px 0 0 auto;width:fit-content;color:#555}" +
  "ol{list-style:none;margin:16px 0 0;padding:0}li{padding:20px 0;border-top:1px solid #ccc}" +
  ".pv{background:#ddd;width:200px}h2{margin:8px 0 0;font:600 22px/30px serif}</style>" +
  `<section id="s"><h1>Every project</h1><p class="c">${count}</p><ol>${cards
    .map(
      (c, i) =>
        `<li><div class="pv" aria-hidden="true" style="height:${c.pv}px;${c.pvStyle ?? ""}"></div>` +
        `<h2 style="${c.hStyle ?? ""}">Card ${i + 1}</h2><a href="/work/${i}">Open</a></li>`
    )
    .join("")}${extra}</ol>${more}</section>`;
async function p46Capture(
  browser: Browser,
  html: string,
  side: "board" | "site",
  opts: Parameters<typeof captureState>[5] = {},
  queries?: (q: ReturnType<typeof rowQueries>) => ReturnType<typeof rowQueries>,
  width = 1440
): Promise<Capture> {
  const page = await browser.newPage({ viewport: { width, height: 1000 } });
  try {
    await page.addInitScript({ path: INPAGE });
    await page.route(`${P46_ORIGIN}/**`, (route) =>
      route.fulfill({ contentType: "text/html", body: html })
    );
    await page.goto(`${P46_ORIGIN}/work`);
    const q = rowQueries([P46_ROW], [P46_ROW], side);
    return await captureState(
      page,
      P46_SECTIONS,
      queries ? queries(q) : q,
      { state: "default", theme: "light", toggle: false },
      side,
      opts
    );
  } finally {
    await page.close();
  }
}
/** The board page and the capture regen makes of it, with the copy rows in force. */
/** Where a p46 page is compared: its width as the plan names it. */
const p46Where = (width = 1440): Where => ({
  ...P46_WHERE,
  width: String(width),
});
const p46Board = (
  browser: Browser,
  html: string,
  rows: Deviation[],
  width = 1440
) => {
  const active = activeDeviations(rows, []);
  const where = p46Where(width);
  return p46Capture(
    browser,
    html,
    "board",
    {
      hide: renderedFor(active, [P46_ROW], where),
      listFrames: listFramesFor(active, [P46_ROW], where),
    },
    undefined,
    width
  );
};
/**
 * A list page compared as the check compares a row with a list frame row:
 * the frames the board capture recorded are paired by index with the site's.
 */
async function p46Lines(
  browser: Browser,
  board: string,
  site: string,
  opts: { deviation?: Deviation; width?: number; recorded?: FramedRecord } = {}
): Promise<string[]> {
  const d = opts.deviation ?? P46_FRAME;
  const width = opts.width ?? 1440;
  const ref = await p46Board(browser, board, [d], width);
  const rec = opts.recorded ?? ref.framed?.[0];
  if (!rec) return ["no frames recorded"];
  const stale = listFrameProblem(d, rec);
  if (stale) return [`frame ${d.id} board: ${stale}`];
  const { rows, at } = listFrameRows(d, rec);
  const cap = await p46Capture(
    browser,
    site,
    "site",
    {},
    (q) =>
      q.map((x) => ({
        ...x,
        frames: rows.map((r) => ({
          id: r.id,
          selector: r.built,
          ...at.get(r.id),
        })),
      })),
    width
  );
  return framedLines(
    rows,
    ref.rows.s!,
    listedStill(ref.rows.s!, d.id, rec),
    cap.rows.s!,
    p46Where(width)
  );
}
const P46_BOARD = p46Html("10 projects", [
  { pv: 100 },
  { pv: 100 },
  { pv: 100 },
  { pv: 100 },
]);
/** The site draws the same page, with taller frames, and the signed count. */
const p46Site = (n: number, pv = 160, each: Partial<P46Card>[] = []) =>
  p46Html(
    "10 projects",
    Array.from({ length: n }, (_, i) => ({ pv, ...each[i] }))
  );

test.describe("PRV-46 signed copy rows at regen and frame rows on lists", () => {
  test.beforeEach(() => chromiumOnly());

  for (const width of [1440, 390])
    test(`a copy row renders the reference with the signed text at ${width}`, async ({
      browser,
    }) => {
      const row = { ...P46_COPY, width: ["1440", "390"] };
      const where = p46Where(width);
      const drawn = await p46Board(browser, P46_BOARD, [row], width);
      const key = drawn.rendered?.[0].key;
      expect(key, "the drawn text is a key of its own").toMatch(/^text:\d+$/);
      expect(drawn.rendered).toEqual([
        { id: "D31", section: "s", text: "10 projects", to: "4 projects", key },
      ]);
      const plain = await p46Board(browser, P46_BOARD, [], width);
      const site = (css = "") =>
        p46Capture(
          browser,
          p46Html("4 projects", [
            { pv: 100 },
            { pv: 100 },
            { pv: 100 },
            { pv: 100 },
          ]).replace("</style>", `.c{${css}}</style>`),
          "site",
          {},
          undefined,
          width
        );
      // The comparison the check makes: the drawn key's left edge and width
      // exactly, everything else as before.
      const lines = (ref: Capture, cap: Capture) => {
        const { exact, failures } = drawnKeys(
          "s",
          where,
          ref.rendered ?? [],
          ref.rows.s!
        );
        return [
          ...failures,
          ...compareRow("s", where, ref.rows.s!, cap.rows.s!, exact),
        ].map(describeFailure);
      };
      const at = `s [default, ${width}, light]`;
      // The board's own line is wider than the site's: it fails unsigned.
      expect(lines(plain, await site())).toEqual(
        expect.arrayContaining([expect.stringMatching(/^s .* copy: /)])
      );
      // Drawn with the signed text, the aligned site passes.
      expect(lines(drawn, await site())).toEqual([]);
      // One pixel off, left or wider, is reported on the drawn key.
      const shifted = lines(drawn, await site("margin-right:1px"));
      expect(shifted).toEqual(
        expect.arrayContaining([
          expect.stringMatching(new RegExp(`^${escapeRe(at)} key ${key} x: `)),
        ])
      );
      const wider = lines(
        drawn,
        await site("padding-right:1px;margin-right:-1px")
      );
      expect(wider).toEqual(
        expect.arrayContaining([
          expect.stringMatching(
            new RegExp(`^${escapeRe(at)} key ${key} width: `)
          ),
        ])
      );
      expect(
        wider.some((l) => l.includes(`key ${key} x:`)),
        "x held"
      ).toBe(false);
      // A drawn text in no key of its own fails, by row.
      const unkeyed = await p46Board(
        browser,
        P46_BOARD.replace(
          '<p class="c">10 projects</p>',
          '<div class="c">10 projects</div>'
        ),
        [row],
        width
      );
      const none = `${at} copy render D31: expected a key element holding just "4 projects", got none: the element drawn is no key of its own (its edges cannot be compared exactly)`;
      expect(unkeyed.rendered?.[0].key).toBeNull();
      expect(lines(unkeyed, await site())).toContain(none);
      // An unkeyed span inside a keyed paragraph: the paragraph's box would
      // not move with the span, so it is not borrowed; the row fails.
      const span = (count: string) =>
        `<p class="c"><span style="display:inline-block">${count}</span></p>`;
      const inSpan = await p46Board(
        browser,
        P46_BOARD.replace('<p class="c">10 projects</p>', span("10 projects")),
        [row],
        width
      );
      expect(inSpan.rendered?.[0].key).toBeNull();
      const spanSite = await p46Capture(
        browser,
        p46Html("4 projects", [
          { pv: 100 },
          { pv: 100 },
          { pv: 100 },
          { pv: 100 },
        ])
          .replace('<p class="c">4 projects</p>', span("4 projects"))
          .replace("</style>", ".c span{margin-left:1px}</style>"),
        "site",
        {},
        undefined,
        width
      );
      expect(lines(inSpan, spanSite)).toContain(none);
      // The board runtime's bare interpolation wrapper is transparent: the
      // keyed paragraph holding just it is the element drawn.
      const interp = (inner: string, attrs = "", css = "") =>
        p46Board(
          browser,
          P46_BOARD.replace(
            '<p class="c">10 projects</p>',
            `<p class="c">${inner.replace("%", `<span class="sc-interp"${attrs}>10 projects</span>`)}</p>`
          ).replace("</style>", `${css}</style>`),
          [row],
          width
        );
      const bare = await interp("%");
      expect(bare.rendered?.[0].key, "bound to the paragraph").toBe(key);
      expect(lines(bare, await site())).toEqual([]);
      expect(lines(bare, await site("margin-right:1px"))).toEqual(
        expect.arrayContaining([
          expect.stringMatching(new RegExp(`^${escapeRe(at)} key ${key} x: `)),
        ])
      );
      // A styled, inline-block or otherwise classed wrapper has a box of
      // its own, and a paragraph holding more text is not just the count:
      // each still fails, by row.
      for (const [why, html] of [
        ["styled", await interp("%", ' style="color:red"')],
        [
          "inline-block",
          await interp("%", "", ".sc-interp{display:inline-block}"),
        ],
        ["more text", await interp("All %")],
      ] as const) {
        expect(html.rendered?.[0].key, why).toBeNull();
        expect(lines(html, await site()), why).toContain(none);
      }
      const classed = await p46Board(
        browser,
        P46_BOARD.replace(
          '<p class="c">10 projects</p>',
          '<p class="c"><span class="sc-interp x">10 projects</span></p>'
        ),
        [row],
        width
      );
      expect(classed.rendered?.[0].key, "another class").toBeNull();
      expect(lines(classed, await site()), "another class").toContain(none);
    });

  test("a copy row draws only the text, and once", async ({ browser }) => {
    const entry = (text: string, to: string, id = "D31") => ({
      selector: "#s",
      mode: "render" as const,
      text,
      to,
      id,
      section: "s",
    });
    // A picture inside the count line stays: a site without it fails.
    const pic =
      '<img alt="" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" style="width:12px;height:12px">';
    const withPic = P46_BOARD.replace(
      '<p class="c">10 projects</p>',
      `<p class="c">10 projects${pic}</p>`
    );
    const drawn = await p46Capture(browser, withPic, "board", {
      hide: [entry("10 projects", "4 projects")],
    });
    expect(drawn.rows.s!.keys.some((k) => k.key.startsWith("image:"))).toBe(
      true
    );
    expect(drawn.rows.s!.copy).toContain("4 projects");
    const bare = await p46Capture(
      browser,
      p46Html("4 projects", [
        { pv: 100 },
        { pv: 100 },
        { pv: 100 },
        { pv: 100 },
      ]),
      "site"
    );
    expect(
      compareRow("s", P46_WHERE, drawn.rows.s!, bare.rows.s!).map(
        describeFailure
      )
    ).toEqual(
      expect.arrayContaining([
        "s [default, 1440, light] key image:0: expected present, got missing",
      ])
    );
    // Text split over elements cannot be drawn without losing one: refused.
    await expect(
      p46Capture(
        browser,
        P46_BOARD.replace(
          '<p class="c">10 projects</p>',
          '<p class="c">10 <b>projects</b></p>'
        ),
        "board",
        { hide: [entry("10 projects", "4 projects")] }
      )
    ).rejects.toThrow(/D31: "10 projects" is 2 text nodes within #s, not one/);
    // An element one row drew is not drawn again.
    await expect(
      p46Capture(browser, P46_BOARD, "board", {
        hide: [
          entry("10 projects", "4 projects"),
          entry("4 projects", "3 projects", "D32"),
        ],
      })
    ).rejects.toThrow(/D32: "4 projects" is in an element D31 already drew/);
    // The check never applies a drawn row again, though its built text
    // holds its board text.
    const total = { ...P46_COPY, built: "10 projects total" };
    const ref = await p46Board(browser, P46_BOARD, [total]);
    expect(ref.rows.s!.copy).toContain("10 projects total");
    const active = activeDeviations([total], []);
    expect(
      applyToReference(ref.rows.s!, "s", P46_WHERE, active, ["D31"]).copy
    ).toBe(ref.rows.s!.copy);
    expect(
      applyToReference(ref.rows.s!, "s", P46_WHERE, active).copy,
      "an undrawn row applies as before"
    ).toContain("10 projects total total");
  });

  test("a copy row renders only where it is signed and named", async ({
    browser,
  }) => {
    const here = (d: Deviation, row: Row = P46_ROW, w: Where = P46_WHERE) =>
      renderedFor(activeDeviations([d], ["PRV-1"]), [row], w).length;
    expect(here(P46_COPY)).toBe(1);
    expect(here({ ...P46_COPY, state: ["filter-x"] }), "state").toBe(0);
    expect(here({ ...P46_COPY, width: ["390"] }), "width").toBe(0);
    expect(here({ ...P46_COPY, theme: ["dark"] }), "theme").toBe(0);
    expect(here({ ...P46_COPY, section: ["n"] }), "section").toBe(0);
    expect(here({ ...P46_COPY, built: "" }), "omit's empty value").toBe(0);
    expect(here({ ...P46_COPY, board: "9 projects" }), "other text").toBe(0);
    expect(here({ ...P46_COPY, expires: "PRV-1" }), "expired").toBe(0);
    expect(
      renderedFor(
        activeDeviations([{ ...P46_COPY, expires: "PRV-1" }], []),
        [P46_ROW],
        P46_WHERE
      ).length,
      "not yet expired"
    ).toBe(1);
    expect(here(P46_COPY, { ...P46_ROW, render: undefined }), "no entry").toBe(
      0
    );
    // Unsigned: the reference is the board's own, drawn as before.
    const own = await p46Board(browser, P46_BOARD, []);
    expect(own.rendered).toBeUndefined();
    // A text that is not one element's whole text stops regen, by row.
    for (const text of ["11 projects", "Card"]) {
      const miss = p46Capture(browser, P46_BOARD, "board", {
        hide: [
          {
            selector: "#s",
            mode: "render",
            text,
            to: "x",
            id: "D31",
            section: "s",
          },
        ],
      });
      await expect(miss).rejects.toThrow(/D31: 0 elements|D31: \d+ elements/);
    }
    // Planned captures carry the rows; a reference drawn with others is stale.
    const plan = plannedCaptures(
      P46_SECTIONS,
      boardThemes(P46_SECTIONS, "p46.dc.html", "1440").find(
        (b) => b.theme === "light"
      )!,
      { deviations: [P46_COPY], merged: [] }
    );
    const want = renderedPlan(
      plan.find((p) => p.key === "light/default")!.hide
    );
    expect(want).toEqual([
      { id: "D31", section: "s", text: "10 projects", to: "4 projects" },
    ]);
    expect(renderedKey(want)).not.toBe(renderedKey([]));
    expect(renderedKey(want)).not.toBe(
      renderedKey([{ ...want[0], to: "3 projects" }])
    );
  });

  for (const width of [1440, 390])
    test(`frame rows pair a list's frames at ${width}`, async ({ browser }) => {
      for (const n of [4, 3]) {
        const cards = Array.from({ length: n }, () => ({ pv: 100 }));
        const board = p46Html("10 projects", cards);
        // Taller frames and nothing else: it passes, with every edge after
        // a frame compared with the height differences removed.
        expect(
          await p46Lines(browser, board, p46Site(n), { width }),
          `${n} cards`
        ).toEqual([]);
        // Without the row the same page fails on the frames' heights.
        const ref = await p46Capture(
          browser,
          board,
          "board",
          {},
          undefined,
          width
        );
        const site = await p46Capture(
          browser,
          p46Site(n),
          "site",
          {},
          undefined,
          width
        );
        expect(
          compareRow("s", p46Where(width), ref.rows.s!, site.rows.s!).length,
          `${n} cards without the row`
        ).toBeGreaterThan(0);
      }
    });

  test("frame rows on a list cannot hide a real difference", async ({
    browser,
  }) => {
    const lines = (site: string, board = P46_BOARD) =>
      p46Lines(browser, board, site);
    const has = async (site: string, what: RegExp, board?: string) =>
      expect(await lines(site, board), what.source).toEqual(
        expect.arrayContaining([expect.stringMatching(what)])
      );
    // A different count on the site.
    await has(p46Site(3), /frame D28\.1 built: expected 4 elements/);
    await has(p46Site(5), /frame D28\.1 built: expected 4 elements/);
    // A frame's left edge, top edge or width.
    await has(
      p46Site(4, 160, [{}, { pvStyle: "margin-left:10px" }]),
      /frame D28\.2/
    );
    await has(
      p46Site(4, 160, [{}, {}, { pvStyle: "width:240px" }]),
      /frame D28\.3/
    );
    // A frame's top edge: its own line, and the gap before it.
    expect(
      await lines(p46Site(4, 160, [{ pvStyle: "margin-top:12px" }]))
    ).toEqual(
      expect.arrayContaining([
        "s [default, 1440, light] frame D28.1 y: expected 137, got 149",
        "s [default, 1440, light] gap text:0 to frame D28.1: expected 37, got 49",
      ])
    );
    // A hidden frame on the site is not a frame: one too few.
    await has(
      p46Site(4, 160, [{}, {}, {}, { pvStyle: "display:none" }]),
      /frame D28\.1 built: expected 4 elements/
    );
    // A hidden frame on the board is not one either: one too many.
    await has(
      p46Site(4),
      /frame D28\.1 built: expected 3 elements/,
      p46Html("10 projects", [
        { pv: 100 },
        { pv: 100, pvStyle: "display:none" },
        { pv: 100 },
        { pv: 100 },
      ])
    );
    // Frames of one row that overlap each other.
    expect(
      await lines(p46Site(4, 160, [{}, { pvStyle: "margin-top:-200px" }]))
    ).toEqual([
      "s [default, 1440, light] frame D28.2 built: expected an element no other frame row's element holds, is in or overlaps, got a box overlapping the box of frame D28.1",
    ]);
    // A key across a frame's height that is not its ancestor.
    await has(
      p46Html(
        "10 projects",
        Array.from({ length: 4 }, () => ({ pv: 160 })),
        "",
        '<p style="position:absolute;top:0;left:700px;height:900px;margin:0">x</p>'
      ),
      /no key across the frame's height/
    );
    // A difference outside the frames is still reported.
    await has(
      p46Site(4, 160, [{}, {}, { hStyle: "font-size:30px;line-height:40px" }]),
      /./
    );
    expect(
      (
        await lines(
          p46Site(4, 160, [
            {},
            {},
            { hStyle: "font-size:30px;line-height:40px" },
          ])
        )
      ).filter((l) => !l.includes("frame D28")).length
    ).toBeGreaterThan(0);
    // A selector the reference did not record: stale until regenerated.
    const ref = await p46Board(browser, P46_BOARD, [P46_FRAME]);
    expect(
      await p46Lines(browser, P46_BOARD, p46Site(4), {
        deviation: { ...P46_FRAME, board: "ol > li > h2" },
        recorded: ref.framed![0],
      })
    ).toEqual([
      expect.stringMatching(
        /frame D28 board: .*where the reference recorded ol > sc-for > li/
      ),
    ]);
  });

  test("frames of rows a rows-omitted row left out are not recorded", async ({
    browser,
  }) => {
    const html = omitHtml(OMIT_BOARD, { count: "6 projects" });
    const page = await browser.newPage({
      viewport: { width: 900, height: 1000 },
    });
    try {
      await page.addInitScript({ path: INPAGE });
      await page.route(`${LIST_ORIGIN}/**`, (route) =>
        route.fulfill({ contentType: "text/html", body: html })
      );
      await page.goto(`${LIST_ORIGIN}/work`);
      const capture = await captureState(
        page,
        OMIT_SECTIONS,
        rowQueries(OMIT_ROWS, OMIT_ROWS, "board"),
        { state: "default", theme: "light", toggle: false },
        "board",
        {
          hide: markRows(
            rowsOmittedFor(
              activeDeviations([OMIT_ROW], []),
              OMIT_ROWS,
              OMIT_WHERE
            ),
            html
          ),
          listFrames: [
            {
              id: "F1",
              section: "s",
              board: "ol > li > .cs",
              selector: "ol > li > .cs",
            },
          ],
        }
      );
      // Six rows drawn, three of them samples left out: three frames.
      expect(capture.framed?.[0].frames).toHaveLength(3);
      expect(capture.framed?.[0].frames.every((f) => !f.hidden)).toBe(true);
    } finally {
      await page.close();
    }
  });

  test("a frame row on one element still needs one match", async ({
    browser,
  }) => {
    // One element on the rendered board, the selector under no board loop:
    // nothing is recorded, and the row resolves from the markup as it did.
    const one = await p46Board(browser, p46Html("10 projects", [{ pv: 100 }]), [
      P46_PLAIN,
    ]);
    expect(one.framed).toBeUndefined();
    expect(one.rows.s).not.toHaveProperty("frames");
    expect(one.rows.s).not.toHaveProperty("frameCopy");
    expect(one.rows.s).not.toHaveProperty("keyEls");
    // The site matching four where the board has one still fails.
    const ref = one.rows.s!;
    const site = await p46Capture(browser, p46Site(4), "site", {}, (q) =>
      q.map((x) => ({
        ...x,
        frames: [{ id: "D28", selector: P46_FRAME.built }],
      }))
    );
    const still = synthStill(ref, { D28: [null, [0, 0, 200, 100]] });
    expect(
      resolveFrames("s", P46_WHERE, [P46_FRAME], ref, still, site.rows.s!, null)
        .failures.map(describeFailure)
        .join("\n")
    ).toContain("frame D28 built: expected one element matching");
    // A refusal still fails the frame row, by name.
    const refused = resolveFrames(
      "s",
      P46_WHERE,
      [P46_FRAME],
      ref,
      still,
      site.rows.s!,
      null,
      [],
      [
        {
          expected: "a section and state no control is checked in",
          actual: "the control check into filter starts here",
        },
      ]
    );
    expect(refused.failures.map(describeFailure)).toContain(
      "s [default, 1440, light] frame D28: expected a section and state no control is checked in, got the control check into filter starts here"
    );
  });

  test("a list under a board loop is recorded at one frame", async ({
    browser,
  }) => {
    // A filter can leave the board's loop one card: it is still a list.
    const board = p46Html("10 projects", [{ pv: 100 }]);
    const one = await p46Board(browser, board, [P46_FRAME]);
    expect(one.framed?.[0].frames).toHaveLength(1);
    expect(await p46Lines(browser, board, p46Site(1))).toEqual([]);
    expect(await p46Lines(browser, board, p46Site(2))).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/frame D28\.1 built: expected 1 elements/),
      ])
    );
    // No match at all is no list: the row resolves from the markup.
    expect(
      (await p46Board(browser, p46Html("10 projects", []), [P46_FRAME])).framed
    ).toBeUndefined();
  });

  test("a list counts only the frames that render", async ({ browser }) => {
    // The site's filtered-out card is in the markup, hidden: not a frame.
    const hiddenCard =
      '<li hidden><div class="pv" aria-hidden="true" style="height:160px"></div><h2>Card 5</h2></li>';
    expect(
      await p46Lines(
        browser,
        P46_BOARD,
        p46Html(
          "10 projects",
          Array.from({ length: 4 }, () => ({ pv: 160 })),
          hiddenCard
        )
      )
    ).toEqual([]);
    // The board's own filtered-out card is not recorded either.
    const board = await p46Board(
      browser,
      p46Html("10 projects", [{ pv: 100 }, { pv: 100 }], hiddenCard),
      [P46_FRAME]
    );
    expect(board.framed?.[0].frames).toHaveLength(2);
  });

  test("a list's frames must be apart on the board", async ({ browser }) => {
    // A frame placed outside the frame that holds it: the boxes are apart,
    // the elements are not.
    const nested = P46_BOARD.replace(
      '<div class="pv" aria-hidden="true" style="height:100px;"></div>',
      '<div class="pv" aria-hidden="true" style="height:100px;position:relative">' +
        '<ol style="position:absolute;left:400px;top:0;margin:0;padding:0"><li style="border:0;padding:0">' +
        '<div aria-hidden="true" style="width:40px;height:40px;background:#999"></div></li></ol></div>'
    );
    expect(nested).not.toBe(P46_BOARD);
    await expect(p46Board(browser, nested, [P46_FRAME])).rejects.toThrow(
      "D28.1 (s) and D28.2 (s): one frame's element holds the other's; a list's frames must be apart"
    );
  });

  test("the sc-for rewrite keeps the rest of the selector as written", async ({
    browser,
  }) => {
    expect(renderedSelector('ol > sc-for > li > div[data-label="a>b"]')).toBe(
      'ol > li > div[data-label="a>b"]'
    );
    expect(renderedSelector("ol>sc-for>li>.pv")).toBe("ol > li > .pv");
    expect(renderedSelector("ol > li:not(sc-for > li) > .pv")).toBe(
      "ol > li:not(sc-for > li) > .pv"
    );
    expect(renderedSelector("sc-for.x > li")).toBe("sc-for.x > li");
    expect(renderedSelector("[data-x='>'] > sc-for > li")).toBe(
      "[data-x='>'] > li"
    );
    // A selector list with an sc-for step in any branch is refused, by
    // row, and never recorded; one without, or a comma inside an
    // argument, is read as before.
    for (const board of [
      "sc-for > .a, sc-for > .b",
      ".a, sc-for > .b",
      "ol > sc-for > li > .pv,ol > li > h2",
    ]) {
      expect(loopSelectorProblem(board), board).toBe(
        `${board} is a selector list with an sc-for step: write one selector`
      );
      expect(
        listFramesFor(
          activeDeviations([{ ...P46_FRAME, board }], []),
          [P46_ROW],
          P46_WHERE
        ),
        board
      ).toEqual([]);
    }
    for (const board of [
      "ol > sc-for > li > .pv",
      ".a, .b",
      "ol > sc-for > li:is(.a, .b)",
      'ol > sc-for > li[data-x="a,b"]',
      ".sc-for-x, .b",
    ])
      expect(loopSelectorProblem(board), board).toBeNull();
    // The frame recorded is the one the signed value names.
    const board = p46Html("10 projects", [{ pv: 100 }, { pv: 50 }])
      .replace(
        'style="height:100px;"',
        'data-label="a>b" style="height:100px;"'
      )
      .replace(
        'style="height:50px;"',
        'data-label="a > b" style="height:50px;"'
      );
    const d = {
      ...P46_FRAME,
      board: 'ol > sc-for > li > div[data-label="a>b"]',
    };
    const rec = (await p46Board(browser, board, [d])).framed?.[0];
    expect(rec?.frames.map((f) => f.box[3])).toEqual([100]);
  });

  test("a list frame row is refused held in flight and beside board motion", () => {
    expect(listRefusals("default", false, [])).toEqual([]);
    const motion: Motion = {
      row: "s",
      key: "frame:1",
      name: "fade",
      duration: 0.2,
      direction: "normal",
    };
    const refused = listRefusals("theme", true, [motion]);
    expect(refused).toEqual([
      {
        expected:
          "a state not held in flight, where a list's frames are compared",
        actual: "theme is held in flight",
      },
      {
        expected:
          "no board motion in a list frame row's section (its frames are not recorded for motion)",
        actual: "fade on frame:1",
      },
    ]);
  });

  test("a held state stops a capture that would draw or leave rows out, by row", async ({
    browser,
  }) => {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 1000 },
    });
    try {
      await page.addInitScript({ path: INPAGE });
      await page.route(`${P46_ORIGIN}/**`, (route) =>
        route.fulfill({ contentType: "text/html", body: P46_BOARD })
      );
      await page.goto(`${P46_ORIGIN}/work`);
      const sections: Sections = {
        ...P46_SECTIONS,
        states: {
          held: { inFlight: true, steps: [] } as Sections["states"][string],
        },
      };
      await expect(
        captureState(
          page,
          sections,
          rowQueries([P46_ROW], [P46_ROW], "board"),
          { state: "held", theme: "light", toggle: false },
          "board",
          {
            hide: [
              {
                selector: "#s",
                mode: "render",
                text: "10 projects",
                to: "4 projects",
                id: "D31",
                section: "s",
              },
            ],
          }
        )
      ).rejects.toThrow(
        "held is held in flight: nothing can be unwrapped or left out (D31)"
      );
    } finally {
      await page.close();
    }
  });

  test("regen of the committed register is unchanged", () => {
    // No section holds a render entry and no copy row names one: the plan
    // of every committed board is what it was, with no render and no frame
    // record asked for. Later PRs sign such rows (PRV-11), so the check is
    // PRV-46's alone.
    test.skip(
      !onPrv46(prRange()),
      "the committed register is PRV-46's baseline only on its own PR"
    );
    const boards = loadBoards(BOARDS);
    for (const r of boards.sections.rows)
      expect(r.render, `${r.id} has no render entry`).toBeUndefined();
    const spec = boards.spec;
    for (const [board, ref] of Object.entries(spec.boards))
      for (const [key, c] of Object.entries(ref.captures)) {
        expect(c.rendered, `${board} ${key}`).toBeUndefined();
        expect(c.framed, `${board} ${key}`).toBeUndefined();
      }
    for (const [board, ref] of Object.entries(spec.boards))
      for (const bt of boardThemes(boards.sections, board, ref.width))
        for (const p of plannedCaptures(boards.sections, bt, boards))
          expect(
            p.hide.filter((h) => h.mode === "render"),
            `${board} ${p.key}`
          ).toEqual([]);
  });

  test("PRV-46 changes only scoped paths", () => {
    const range = prRange();
    test.skip(
      !onPrv46(range),
      `PRV-46's scope is checked on its own PR, which adds ${P46_TICKET}`
    );
    const { base, head } = range!;
    const changed = git([
      "diff",
      "--name-only",
      "--no-renames",
      `${base}...${head}`,
    ])
      .split("\n")
      .filter(Boolean);
    const scope =
      /^(scripts\/boards\/(plan|capture|inpage|check|compare|model)\.(ts|js)$|scripts\/boards-regen\.ts$|e2e\/fidelity-harness\.spec\.ts$|docs\/boards\/deviations\.md$|docs\/tickets\/PRV-46\.md$)/;
    expect(
      changed.filter((f) => !scope.test(f)),
      "outside Scope"
    ).toEqual([]);
    // No tolerance changes.
    const tol = (sha: string) =>
      /export const TOLERANCE = \{[^}]*\} as const;/.exec(
        git(["show", `${sha}:scripts/boards/compare.ts`])
      )?.[0];
    expect(tol(head)).toBe(tol(base));
  });
});

// --- PRV-46 amendment: zero-fold frame rows ---------------------------------

/** D28 as a list frame row in a control state pair: All, then Apps. */
const P46_PAIR_ROW: Deviation = { ...P46_FRAME, state: ["default", "apps"] };
const P46_APPS: Where = { state: "apps", width: "1440", theme: "light" };
/** What the site's preview frames hold: a screenshot's stand-in. */
const P46_SHOT = "<span>Screenshot of the project</span>";
interface P46GridOpts {
  /** Each card's frame height; four cards. */
  pv?: number[];
  /** What every frame holds (the board's "Preview to come" by default). */
  inFrame?: string;
  /** The filter pressed: 0 All, 1 Apps. */
  pressed?: 0 | 1;
  /** Inline style for card i's heading, its link, its frame. */
  hStyle?: Record<number, string>;
  aStyle?: Record<number, string>;
  pvStyle?: Record<number, string>;
}
/**
 * A work list as D28 draws it: filter links over a list of cards, each a
 * preview frame with its heading and link beside it.
 */
const p46Grid = (o: P46GridOpts = {}): string => {
  const pressed = o.pressed ?? 0;
  const current = (i: number) => (pressed === i ? ' aria-current="page"' : "");
  return (
    "<style>body{margin:0;font:16px/24px sans-serif}#s{width:800px;padding:20px}" +
    "h1{margin:0;font:700 40px/48px serif}nav a{margin-right:12px}" +
    "ol{list-style:none;margin:16px 0 0;padding:0}" +
    "li{display:grid;grid-template-columns:200px 1fr;column-gap:16px;padding:20px 0;border-top:1px solid #ccc}" +
    ".pv{background:#ddd;width:200px;overflow:hidden}h2{margin:0;font:600 22px/30px serif}</style>" +
    `<section id="s"><h1>Every project</h1><nav><a href="/work"${current(0)}>All</a>` +
    `<a href="/work?k=apps"${current(1)}>Apps</a></nav><ol>` +
    (o.pv ?? [100, 100, 100, 100])
      .map(
        (h, i) =>
          `<li><div class="pv" aria-hidden="true" style="height:${h}px;${o.pvStyle?.[i] ?? ""}">` +
          `${o.inFrame ?? "<span>Preview to come</span>"}</div>` +
          `<div><h2 style="${o.hStyle?.[i] ?? ""}">Card ${i + 1}</h2>` +
          `<a href="/work/${i}" style="${o.aStyle?.[i] ?? ""}">Open</a></div></li>`
      )
      .join("") +
    "</ol></section>"
  );
};
/**
 * One state of the list compared as the check compares it: the board's
 * frames recorded and paired with the site's, resolved with the refusals
 * given, and the section compared without its frames where they resolve,
 * as it is otherwise.
 */
async function p46State(
  browser: Browser,
  board: string,
  site: string,
  where: Where,
  refusals: Refusal[]
) {
  const ref = await p46Board(browser, board, [P46_PAIR_ROW]);
  const rec = ref.framed?.[0];
  if (!rec) throw new Error("no frames recorded");
  const { rows, at } = listFrameRows(P46_PAIR_ROW, rec);
  const cap = await p46Capture(browser, site, "site", {}, (q) =>
    q.map((x) => ({
      ...x,
      frames: rows.map((r) => ({
        id: r.id,
        selector: r.built,
        ...at.get(r.id),
      })),
    }))
  );
  const b = ref.rows.s!;
  const s = cap.rows.s!;
  const still = listedStill(b, P46_PAIR_ROW.id, rec);
  const resolve = (r: Refusal[]) =>
    resolveFrames("s", where, rows, b, still, s, null, [], r);
  const resolved = resolve(refusals);
  const f = resolved.frames.length
    ? framedRows(resolved.frames, b, still, s)
    : null;
  const lines = [
    ...resolved.failures,
    ...compareRow("s", where, f?.board ?? b, f?.site ?? s),
    ...(f ? compareFrames("s", where, resolved.frames) : []),
  ].map(describeFailure);
  return {
    lines,
    ref: b,
    site: s,
    flat: flatFrames(rows, b, still, s),
    resolve,
  };
}
const P46_FROM = "the control check into apps starts here";
const P46_INTO = "the control check into apps ends here";
/**
 * The pair All to Apps: each state with the control refusal, as the check
 * passes it there, and the control check between them.
 */
async function p46PairLines(
  browser: Browser,
  board: [string, string],
  site: [string, string]
): Promise<string[]> {
  const from = await p46State(browser, board[0], site[0], P46_WHERE, [
    controlRefusal(P46_FROM),
  ]);
  const into = await p46State(browser, board[1], site[1], P46_APPS, [
    controlRefusal(P46_INTO),
  ]);
  return [
    ...from.lines,
    ...into.lines,
    ...compareControl(
      "s",
      P46_APPS,
      '"Apps"',
      [from.ref, into.ref],
      [from.site, into.site]
    ).map(describeFailure),
  ];
}
const P46_PAIR_BOARD: [string, string] = [p46Grid(), p46Grid({ pressed: 1 })];
/** The site as D28 needs it: each preview frame exactly the board's box. */
const p46PairSite = (
  from: P46GridOpts = {},
  into: P46GridOpts = {}
): [string, string] => [
  p46Grid({ inFrame: P46_SHOT, ...from }),
  p46Grid({ inFrame: P46_SHOT, pressed: 1, ...into }),
];

test.describe("PRV-46 zero-fold frame rows", () => {
  test.beforeEach(() => chromiumOnly());

  /** The baseline every plant starts from: zero fold, beside headings, passes. */
  const baseline = async (browser: Browser) =>
    expect(
      await p46PairLines(browser, P46_PAIR_BOARD, p46PairSite()),
      "zero-fold baseline"
    ).toEqual([]);

  test("a zero-fold frame beside a heading in a control state pair passes", async ({
    browser,
  }) => {
    // The site's frames hold a screenshot, the board's "Preview to come";
    // every box is the board's. Both states are controlled, and each card's
    // heading and link sit beside its frame.
    await baseline(browser);
    const s = await p46State(
      browser,
      P46_PAIR_BOARD[0],
      p46PairSite()[0],
      P46_WHERE,
      [controlRefusal(P46_FROM)]
    );
    expect(s.flat).toBe(true);
    // Without the row the frames' contents differ.
    expect(compareRow("s", P46_WHERE, s.ref, s.site).length).toBeGreaterThan(0);
    // One frame on one element, a key beside it, the same box both sides.
    const row = { ...FRAME_ROW, section: ["s"] };
    const beside = synthRow(
      [0, 0, 300, 400],
      [
        synthKey("frame:0", [0, 100, 150, 200], true),
        synthKey("text:0", [160, 150, 140, 200]),
        synthKey("text:1", [0, 320, 100, 20]),
      ]
    );
    const still = synthStill(beside, { F1: ["frame:0", [0, 100, 150, 200]] });
    expect(framedLines(row, beside, still, still)).toEqual([]);
  });

  test("a zero-fold frame 1 px taller on the site is refused by name", async ({
    browser,
  }) => {
    await baseline(browser);
    const site = p46PairSite({ pv: [101, 100, 100, 100] })[0];
    const s = await p46State(browser, P46_PAIR_BOARD[0], site, P46_WHERE, [
      controlRefusal(P46_FROM),
    ]);
    expect(s.flat).toBe(false);
    // Rule 1 refuses every frame of the list, by name.
    expect(s.lines).toEqual(
      expect.arrayContaining(
        [1, 2, 3, 4].map(
          (n) =>
            `s [default, 1440, light] frame D28.${n}: expected a section and state no control is checked in, got ${P46_FROM}`
        )
      )
    );
    // Out of a control state the beside-key rule refuses it.
    expect(s.resolve([]).failures.map(describeFailure)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /^s \[default, 1440, light\] frame D28\.1 built: expected no key across the frame's height but its ancestors, got heading:1 spans /
        ),
      ])
    );
    // Shorter by a pixel too.
    const short = await p46State(
      browser,
      P46_PAIR_BOARD[0],
      p46PairSite({ pv: [100, 100, 100, 99] })[0],
      P46_WHERE,
      [controlRefusal(P46_FROM)]
    );
    expect(short.lines).toContain(
      `s [default, 1440, light] frame D28.4: expected a section and state no control is checked in, got ${P46_FROM}`
    );
  });

  test("a moved control beside a zero-fold frame still fails its control check", async ({
    browser,
  }) => {
    await baseline(browser);
    // Card 2's link, beside its frame, 3px to the right in the Apps state.
    expect(
      await p46PairLines(
        browser,
        P46_PAIR_BOARD,
        p46PairSite({}, { aStyle: { 1: "position:relative;left:3px" } })
      )
    ).toEqual([
      expect.stringMatching(
        /^s \[apps, 1440, light\] key control:3 x: expected [\d.]+, got [\d.]+$/
      ),
    ]);
    // The filter that does not press Apps on the site.
    expect(
      await p46PairLines(
        browser,
        P46_PAIR_BOARD,
        p46PairSite({}, { pressed: 0 })
      )
    ).toEqual([
      's [apps, 1440, light] control pressed: expected "Apps" presses another control (board: All to Apps), got it stays All',
    ]);
  });

  test("a control inside a zero-fold frame still fails", async ({
    browser,
  }) => {
    await baseline(browser);
    const visit = '<a href="/work/x">Visit</a>';
    for (const [board, site] of [
      [P46_PAIR_BOARD[0], p46Grid({ inFrame: visit })],
      [p46Grid({ inFrame: visit }), p46PairSite()[0]],
    ]) {
      const s = await p46State(browser, board, site, P46_WHERE, [
        controlRefusal(P46_FROM),
      ]);
      expect(s.flat).toBe(false);
      expect(s.lines).toContain(
        `s [default, 1440, light] frame D28.1: expected a section and state no control is checked in, got ${P46_FROM}`
      );
    }
  });

  test("a zero-fold frame holding a board key still takes the control refusal", async ({
    browser,
  }) => {
    await baseline(browser);
    // PRV-34 rule 1 guards what a control changes inside a frame (a photo,
    // a caption). A board frame holding any key keeps the refusal, fold or
    // no fold; only a frame with no key in it is exempt.
    for (const inFrame of ["<p>Preview to come</p>", "<h2>Preview</h2>"]) {
      const s = await p46State(
        browser,
        p46Grid({ inFrame }),
        p46PairSite()[0],
        P46_WHERE,
        [controlRefusal(P46_FROM)]
      );
      expect(s.flat, inFrame).toBe(false);
      expect(s.lines, inFrame).toContain(
        `s [default, 1440, light] frame D28.1: expected a section and state no control is checked in, got ${P46_FROM}`
      );
    }
  });

  test("a heading beside a zero-fold frame that moves is compared unfolded", async ({
    browser,
  }) => {
    await baseline(browser);
    // A key's tolerance is 2px (TOLERANCE.key, unchanged): one pixel past
    // it, card 2's heading beside its frame is reported, and only it.
    const moved = await p46PairLines(
      browser,
      P46_PAIR_BOARD,
      p46PairSite({ hStyle: { 1: "position:relative;top:3px" } })
    );
    expect(moved).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /^s \[default, 1440, light\] key heading:2 y: expected [\d.]+, got [\d.]+$/
        ),
      ])
    );
    expect(moved.every((l) => l.includes("heading:2"))).toBe(true);
    // At the tolerance it holds, as any key does.
    expect(
      await p46PairLines(
        browser,
        P46_PAIR_BOARD,
        p46PairSite({ hStyle: { 1: "position:relative;top:2px" } })
      )
    ).toEqual([]);
  });

  test("no refusal or tolerance changes outside the zero-fold case", async ({
    browser,
  }) => {
    // Every case that folds, or holds a control in a frame, or whose frame
    // is off the board's box: the control refusal resolves exactly as the
    // refusal did before (no foldOnly), failures and frames alike.
    const plain: Refusal = {
      expected: "a section and state no control is checked in",
      actual: P46_FROM,
    };
    expect(controlRefusal(P46_FROM)).toEqual({ ...plain, foldOnly: true });
    const cases: [string, string][] = [
      ["1 px taller", p46PairSite({ pv: [101, 100, 100, 100] })[0]],
      ["1 px shorter", p46PairSite({ pv: [100, 99, 100, 100] })[0]],
      ["60 px taller", p46PairSite({ pv: [160, 160, 160, 160] })[0]],
      [
        "3 px right",
        p46PairSite({ pvStyle: { 2: "position:relative;left:3px" } })[0],
      ],
      ["a control inside", p46Grid({ inFrame: '<a href="/x">Visit</a>' })],
    ];
    for (const [name, site] of cases) {
      const s = await p46State(browser, P46_PAIR_BOARD[0], site, P46_WHERE, [
        controlRefusal(P46_FROM),
      ]);
      expect(s.flat, name).toBe(false);
      expect(s.resolve([controlRefusal(P46_FROM)]), name).toEqual(
        s.resolve([plain])
      );
      expect(s.resolve([]).frames, `${name}: refused without one`).toEqual([]);
    }
    // The tolerances are PRV-22's.
    expect(TOLERANCE).toEqual({
      sectionX: 2,
      sectionWidth: 2,
      sectionHeight: 4,
      key: 2,
      gap: 2,
      lineHeight: 0.5,
      tracking: 0.005,
      duration: 0.25,
    });
  });
});

// --- PRV-46 amendment: copy through display:contents -----------------------

test.describe("PRV-46 copy through display:contents", () => {
  test.beforeEach(() => chromiumOnly());

  test("copyOf reads text inside display:contents", async ({ browser }) => {
    // The site's md:contents card wrapper has no box of its own: what it
    // holds is read, frame and all, as if the wrapper were not there.
    const card = (open: string, close: string, extra = "") =>
      "<style>body{margin:0;font:16px/24px sans-serif}#s{width:800px;padding:20px}" +
      "ol{list-style:none;margin:0;padding:0}.pv{height:100px;width:200px;background:#ddd}</style>" +
      `<section id="s"><h1>Every project</h1><ol><li>${open}` +
      '<div class="pv" aria-hidden="true"><span>Screenshot</span></div>' +
      `<h2>Card 1</h2><a href="/work/0">Open</a>${extra}${close}</li></ol></section>`;
    const wrapped = card('<div style="display:contents">', "</div>");
    const frames = (q: ReturnType<typeof rowQueries>) =>
      q.map((x) => ({
        ...x,
        frames: [{ id: "D28", selector: "ol > li .pv" }],
      }));
    const read = async (html: string) =>
      (await p46Capture(browser, html, "site", {}, frames)).rows.s!;
    const through = await read(wrapped);
    expect(through.copy).toBe("Every project Screenshot Card 1 Open");
    expect(through.frameCopy, "the frame left out").toBe(
      "Every project Card 1 Open"
    );
    // The same as the card without its wrapper.
    const bare = await read(card("", ""));
    expect(through.copy).toBe(bare.copy);
    expect(through.frameCopy).toBe(bare.frameCopy);
    // Nested wrappers too; what is hidden inside one stays unread.
    const nested = await read(
      card(
        '<div style="display:contents"><div style="display:contents">',
        "</div></div>",
        '<p style="display:none">Gone</p><p style="visibility:hidden">Unseen</p>'
      )
    );
    expect(nested.copy).toBe("Every project Screenshot Card 1 Open");
    // A frame through nested wrappers is left out whole.
    expect(nested.frameCopy).toBe("Every project Card 1 Open");
    // Text straight inside a wrapper is judged on its own: hidden, it is
    // not read.
    const direct = await read(
      card(
        "",
        "",
        '<p><span style="display:contents;visibility:hidden">Unseen</span>' +
          '<span style="display:contents">Seen</span></p>'
      )
    );
    expect(direct.copy).toBe("Every project Screenshot Card 1 Open Seen");
    // A wrapper is no boundary: inline text across it reads as one word.
    const inline = await read(
      card("", "", '<p>A<span style="display:contents">B</span>C</p>')
    );
    expect(inline.copy).toBe("Every project Screenshot Card 1 Open ABC");
  });

  test("no committed board has an element with display:contents", async ({
    browser,
  }) => {
    // Reading through display:contents changes no committed board's copy:
    // none of their markup computes it, on PRV-46's own PR.
    test.skip(
      !onPrv46(prRange()),
      "the committed boards are PRV-46's baseline only on its own PR"
    );
    const page = await browser.newPage();
    try {
      await page.route("**", (route) => route.abort());
      const boards = readdirSync(BOARDS).filter((f) => f.endsWith(".dc.html"));
      expect(boards.length).toBeGreaterThan(0);
      for (const f of boards) {
        await page.setContent(readFileSync(path.join(BOARDS, f), "utf8"), {
          waitUntil: "domcontentloaded",
        });
        const n = await page.evaluate(
          () =>
            [...document.querySelectorAll("*")].filter(
              (el) => getComputedStyle(el).display === "contents"
            ).length
        );
        expect(n, f).toBe(0);
      }
    } finally {
      await page.close();
    }
  });
});

// --- PRV-46 fix round: list frames and a copy row through regen and the check

/**
 * The fixture canvas's work list for the PRV-46 scenario: a parent section
 * (`fx/p46-page`) holding a list with a count line (`fx/p46`) and a second
 * list after it (`fx/p46-next`), each card a preview frame beside its
 * heading and link, filtered by the canvas's own Live and Draft buttons.
 * The board's frames say "Preview to come" and its count line is the
 * board's own; the site's frames hold a screenshot's stand-in.
 */
interface Fx46Card {
  slug: string;
  kind: "live" | "draft";
}
const FX46_FIRST: Fx46Card[] = [
  { slug: "a", kind: "live" },
  { slug: "b", kind: "draft" },
];
const FX46_NEXT: Fx46Card[] = [
  { slug: "c", kind: "live" },
  { slug: "d", kind: "live" },
  { slug: "e", kind: "draft" },
];
const FX46_CSS =
  ".p46-list { list-style: none; margin-top: 16px; } " +
  ".p46-list li { display: flex; gap: 16px; padding: 12px 0; border-top: 1px solid var(--rule); } " +
  ".p46-list li[hidden] { display: none; } " +
  ".p46-pv { flex: none; width: 120px; height: 64px; overflow: hidden; background: var(--rule); } " +
  ".p46-count { margin: 8px 0 0 auto; width: fit-content; } " +
  "#p46, #p46-next { padding-top: 16px; padding-bottom: 32px; }";
const fx46Card = (c: Fx46Card, inFrame: string) =>
  `<li data-kind="${c.kind}"><div class="p46-pv" aria-hidden="true">${inFrame}</div>` +
  `<div><h3>Project ${c.slug.toUpperCase()}</h3><a href="/work/${c.slug}">Open</a></div></li>`;
const fx46Sections = (
  first: Fx46Card[],
  next: Fx46Card[],
  count: string,
  inFrame: string
) =>
  `<div id="p46-page" data-board-section="fx/p46-page"><p class="p46-lead">Work</p>` +
  `<section id="p46" aria-labelledby="p46-title" data-board-section="fx/p46">` +
  `<h2 id="p46-title">Every project</h2><p class="p46-count">${count}</p>` +
  `<ol class="p46-list">${first.map((c) => fx46Card(c, inFrame)).join("")}</ol></section>\n` +
  `  <section id="p46-next" aria-labelledby="p46-next-title" data-board-section="fx/p46-next">` +
  `<h2 id="p46-next-title">More projects</h2>` +
  `<ol class="p46-list">${next.map((c) => fx46Card(c, inFrame)).join("")}</ol></section></div>\n`;
const FX46_BOARD = "fx-p46.dc.html";
const FX46_PHONE = "fx-p46-phone.dc.html";
const FX46_ROWS: Row[] = ["fx/p46-page", "fx/p46", "fx/p46-next"].map((id) => ({
  id,
  section: id.slice(3),
  route: "/",
  ticket: "PRV-95",
  built: true,
  board: `#${id.slice(3)}`,
  site: `[data-board-section="${id}"]`,
  ...(id === "fx/p46-page" ? {} : { parent: "fx/p46-page" }),
  ...(id === "fx/p46" ? { render: [{ text: "9 projects" }] } : {}),
  sources: {
    "1440": {
      light: { board: FX46_BOARD, theme: "drawn" },
      dark: { board: FX46_BOARD, theme: "toggle" },
    },
    "390": {
      light: { board: FX46_PHONE, theme: "drawn" },
      dark: { board: FX46_PHONE, theme: "toggle" },
    },
  },
  states: ["default", "filter-live", "theme-reveal"],
}));
/** The list frame row: both lists, in the light theme, at both widths. */
const FX46_FRAME: Deviation = {
  id: "F1",
  section: ["fx/p46", "fx/p46-next"],
  state: [
    "default",
    "default-rm",
    "filter-live",
    "filter-live-rm",
    "theme-reveal",
    "theme-reveal-rm",
  ],
  width: ["1440", "390"],
  theme: ["light"],
  property: "frame",
  board: "ol > sc-for > li > .p46-pv",
  built: "ol > li > .p46-pv",
  from: "fixture",
  accepted: "owner, 2026-12-09",
  expires: null,
};
/** The copy row: the board's count line drawn with the built count. */
const FX46_COPY: Deviation = {
  id: "C1",
  section: ["fx/p46"],
  state: ["default", "default-rm", "filter-live", "filter-live-rm"],
  width: ["1440", "390"],
  theme: ["light"],
  property: "copy",
  board: "9 projects",
  built: "2 projects",
  from: "fixture",
  accepted: "owner, 2026-12-09",
  expires: null,
};
const fx46Line = (d: Deviation) =>
  registerLine({ ...d, board: `\`${d.board}\`` });

test.describe("PRV-46 list frames and a copy row through regen and the check", () => {
  test("they go through regen and the check", async ({ browser }) => {
    chromiumOnly();
    test.setTimeout(45 * 60_000);
    const server = await startFixtureServer();
    const dir = tmp("fidelity-prv46-");
    const work = path.join(dir, "canvas");
    try {
      cpSync(CANVAS, work, { recursive: true });
      const withList = (from: string) =>
        readFileSync(path.join(CANVAS, from), "utf8")
          .replace("</head>", `<style>${FX46_CSS}</style>\n</head>`)
          .replace(
            '<section id="holly"',
            `${fx46Sections(FX46_FIRST, FX46_NEXT, "9 projects", "<span>Preview to come</span>")}  <section id="holly"`
          );
      const manifestFile = path.join(work, "manifest.json");
      const manifest = readJson<Manifest>(manifestFile);
      for (const [file, from] of [
        [FX46_BOARD, "fx-desktop.dc.html"],
        [FX46_PHONE, "fx-phone.dc.html"],
      ]) {
        const html = withList(from);
        expect(html).toContain('id="p46"');
        writeFileSync(path.join(work, file), html);
        manifest.boards[file] = {
          ...manifest.boards[from],
          sha256: sha256(html),
        };
      }
      writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
      const sectionsFile = path.join(work, "sections.json");
      const sections = readJson<Sections>(sectionsFile);
      sections.rows.push(...FX46_ROWS);
      writeFileSync(sectionsFile, `${JSON.stringify(sections, null, 2)}\n`);
      const registerFile = path.join(work, "deviations.md");
      const register = readFileSync(registerFile, "utf8").trimEnd();
      writeFileSync(
        registerFile,
        `${register}\n${fx46Line(FX46_FRAME)}\n${fx46Line(FX46_COPY)}\n`
      );
      expect(loadBoards(work).deviations.slice(-2)).toEqual([
        FX46_FRAME,
        FX46_COPY,
      ]);

      const run = await regen(
        work,
        {
          BOARDS_CACHE: path.join(dir, "cache"),
          BOARDS_RUNTIME_BASE: server.url,
        },
        ["--board", FX46_BOARD, "--board", FX46_PHONE]
      );
      expect(run.status, run.stderr).toBe(0);
      // Regen drew the count line in the signed captures only, recorded the
      // key holding it, and recorded each list's frames by section: two and
      // three by default, one and two in the Live filter (a one-card list
      // under the board's loop, and the Draft cards not drawn).
      for (const file of [FX46_BOARD, FX46_PHONE]) {
        const spec = loadBoards(work).spec.boards[file];
        for (const [key, c] of Object.entries(spec.captures)) {
          const signed = /^light\/(default|filter-live)(-rm)?$/.test(key);
          expect(
            (c.rendered ?? []).map((r) => `${r.id} ${r.section} ${r.to}`),
            `${file} ${key}`
          ).toEqual(signed ? ["C1 fx/p46 2 projects"] : []);
          if (signed)
            expect(c.rendered![0].key, `${file} ${key}`).toMatch(/^text:\d+$/);
          const lengths = Object.fromEntries(
            (c.framed ?? []).map((f) => [f.section, f.frames.length])
          );
          const live = key.startsWith("light/filter-live");
          const framed =
            key.startsWith("light/") && !key.includes("filter-draft");
          expect(lengths, `${file} ${key}`).toEqual(
            framed
              ? live
                ? { "fx/p46": 1, "fx/p46-next": 2 }
                : { "fx/p46": 2, "fx/p46-next": 3 }
              : {}
          );
        }
      }
      // Every other board's references are as committed.
      for (const other of Object.keys(loadBoards(CANVAS).spec.boards))
        expect(loadBoards(work).spec.boards[other], other).toEqual(
          loadBoards(CANVAS).spec.boards[other]
        );

      const site = (
        o: { first?: Fx46Card[]; next?: Fx46Card[]; css?: string } = {}
      ) => ({
        replace: [
          [
            '<section id="holly"',
            `${fx46Sections(o.first ?? FX46_FIRST, o.next ?? FX46_NEXT, "2 projects", "<span>Screenshot</span>")}  <section id="holly"`,
          ],
        ] as [string, string][],
        css: FX46_CSS + (o.css ?? ""),
      });
      type Override = Partial<
        Pick<BoardsDir, "deviations" | "merged" | "sections">
      >;
      const check = async (only: Partial<Only>, boards: Override = {}) =>
        (
          await checkSite({
            dir: work,
            baseURL: server.url,
            browser,
            only: {
              rows: ["fx/p46-page", "fx/p46", "fx/p46-next"],
              themes: ["light"],
              states: ["default", "filter-live"],
              widths: ["1440", "390"],
              ...only,
            },
            ...(Object.keys(boards).length ? { boards } : {}),
          })
        ).failures.map(describeFailure);
      const at = (row: string, state: string, width = "1440") =>
        `${row} [${state}, ${width}, light] `;

      // The site's frames are the board's boxes with other contents, and
      // its count line the signed text: every state, both motion settings,
      // both widths pass, through the real Live filter, its Draft cards in
      // the markup and hidden.
      server.setDrift(site());
      expect(await check({})).toEqual([]);

      // A frame one pixel taller: refused by name, beside the control
      // check (motion on) and beside the heading (reduced motion), in
      // each list.
      server.setDrift(site({ css: ".p46-pv { height: 65px; }" }));
      const taller = await check({ widths: ["1440"] as Width[] });
      for (const row of ["fx/p46", "fx/p46-next"]) {
        expect(taller, row).toContain(
          `${at(row, "default")}frame F1.1: expected a section and state no control is checked in, got the control check into filter-live starts here`
        );
        expect(
          taller.some(
            (l) =>
              l.startsWith(`${at(row, "default-rm")}frame F1.1 board: `) &&
              l.includes("no key across the frame's height but its ancestors")
          ),
          `${row} beside the heading`
        ).toBe(true);
      }

      // The count line one pixel left, or one pixel wider, at each width.
      for (const [css, axis] of [
        [".p46-count { margin-right: 1px; }", "x"],
        [".p46-count { padding-right: 1px; margin-right: -1px; }", "width"],
      ]) {
        server.setDrift(site({ css }));
        const lines = await check({ states: ["default"], rm: false });
        for (const width of ["1440", "390"])
          expect(
            lines.some((l) =>
              new RegExp(
                `^${escapeRe(at("fx/p46", "default", width))}key text:\\d+ ${axis}: `
              ).test(l)
            ),
            `${axis} at ${width}: ${lines.join("\n")}`
          ).toBe(true);
      }

      // The gap between the two lists, three pixels wider.
      server.setDrift(site({ css: "#p46-next { margin-top: 3px; }" }));
      const gap = await check({
        states: ["default"],
        rm: false,
        widths: ["1440"] as Width[],
      });
      expect(
        gap.some(
          (l) =>
            l.startsWith(at("fx/p46-page", "default")) && / gap /.test(` ${l}`)
        ) || gap.some((l) => /gap/.test(l) && l.includes("fx/p46")),
        gap.join("\n")
      ).toBe(true);

      // One card more in the shorter list: its own count, not the longer
      // list's, is the one it is held to.
      server.setDrift(
        site({ first: [...FX46_FIRST, { slug: "f", kind: "live" }] })
      );
      expect(
        await check({
          states: ["default"],
          rm: false,
          widths: ["1440"] as Width[],
        })
      ).toContain(
        `${at("fx/p46", "default")}frame F1.1 built: expected 2 elements matching ol > li > .p46-pv, the frames the reference recorded, got 3 elements`
      );

      server.setDrift(site());
      const light: Partial<Only> = {
        states: ["default"],
        rm: false,
        widths: ["1440"] as Width[],
      };
      // The copy row unsigned: the reference drawn with it is stale in
      // every section checked from it.
      expect(
        (await check(light, { deviations: [FX46_FRAME] })).filter((l) =>
          l.includes("copy render")
        )
      ).toEqual(
        ["fx/p46-page", "fx/p46", "fx/p46-next"].map(
          (r) =>
            `${at(r, "default")}copy render: expected a reference drawn with no copy row, got drawn with C1 in fx/p46 (9 projects as 2 projects) (run boards:regen)`
        )
      );
      // The copy row edited: stale in every section checked from it.
      expect(
        (
          await check(light, {
            deviations: [FX46_FRAME, { ...FX46_COPY, built: "3 projects" }],
          })
        ).filter((l) => l.includes("copy render"))
      ).toEqual(
        ["fx/p46-page", "fx/p46", "fx/p46-next"].map(
          (r) =>
            `${at(r, "default")}copy render: expected a reference drawn with C1 in fx/p46 (9 projects as 3 projects), got drawn with C1 in fx/p46 (9 projects as 2 projects) (run boards:regen)`
        )
      );
      // Newly signed where the reference was not drawn with it (the dark
      // theme): stale there too.
      expect(
        (
          await check(
            { ...light, themes: ["dark"] },
            {
              deviations: [
                FX46_FRAME,
                { ...FX46_COPY, theme: ["light", "dark"] },
              ],
            }
          )
        ).filter((l) => l.includes("copy render"))
      ).toEqual(
        ["fx/p46-page", "fx/p46", "fx/p46-next"].map(
          (r) =>
            `${r} [default, 1440, dark] copy render: expected a reference drawn with C1 in fx/p46 (9 projects as 2 projects), got drawn with no copy row (run boards:regen)`
        )
      );
      // A single frame row in another section of the page: refused, with
      // the list's, naming both.
      const single: Deviation = {
        ...FX46_FRAME,
        id: "F3",
        section: ["fx/p46-page"],
        board: ".p46-lead",
        built: ".p46-lead",
      };
      const mixed = (
        await check(light, { deviations: [FX46_FRAME, FX46_COPY, single] })
      ).filter((l) => / frame F[13] board: /.test(l));
      const both3 =
        "expected no list frame row and single frame row in different sections of one page (the single frame's board ancestry is not recorded), got F1 in fx/p46; F1 in fx/p46-next; F3 in fx/p46-page";
      expect(mixed.sort()).toEqual(
        [
          `${at("fx/p46", "default")}frame F1 board: ${both3}`,
          `${at("fx/p46-next", "default")}frame F1 board: ${both3}`,
          `${at("fx/p46-page", "default")}frame F3 board: ${both3}`,
        ].sort()
      );
      // A selector list with an sc-for step: refused, by row.
      const list = "ol > sc-for > li > .p46-pv, ol > sc-for > li > h3";
      const comma = (
        await check(light, {
          deviations: [{ ...FX46_FRAME, board: list }, FX46_COPY],
        })
      ).filter((l) => / frame F1 board: /.test(l));
      expect(comma).toEqual(
        ["fx/p46", "fx/p46-next"].map(
          (r) =>
            `${at(r, "default")}frame F1 board: expected one selector, with no top-level comma, under an sc-for step, got ${list} is a selector list with an sc-for step: write one selector`
        )
      );
      // A second frame row beside the list's: refused, naming both.
      const other: Deviation = {
        ...FX46_FRAME,
        id: "F2",
        section: ["fx/p46"],
        board: "h2",
        built: "h2",
      };
      const both = await check(light, {
        deviations: [FX46_FRAME, FX46_COPY, other],
      });
      for (const id of ["F1", "F2"])
        expect(both).toContain(
          `${at("fx/p46", "default")}frame ${id} board: expected one frame row on a list, and no other frame row, in the section, got F1, F2`
        );
      // Held in flight: the list's frames are refused, by name.
      const held = await check({
        states: ["theme-reveal"],
        rm: false,
        widths: ["1440"] as Width[],
      });
      for (const row of ["fx/p46", "fx/p46-next"])
        expect(held, row).toContain(
          `${at(row, "theme-reveal")}frame F1.1: expected a state not held in flight, where a list's frames are compared, got theme-reveal is held in flight`
        );
      // Board motion in the list's section: refused, by name.
      const specFile = path.join(work, "spec.json");
      const spec = readJson<{
        boards: Record<string, { captures: Record<string, Capture> }>;
      }>(specFile);
      spec.boards[FX46_BOARD].captures["light/default"].motion.push({
        row: "fx/p46",
        key: "heading:0",
        name: "p46-rise",
        duration: 300,
        direction: "fade-in",
      });
      writeFileSync(specFile, `${JSON.stringify(spec, null, 2)}\n`);
      expect(await check(light)).toContain(
        `${at("fx/p46", "default")}frame F1.1: expected no board motion in a list frame row's section (its frames are not recorded for motion), got p46-rise on heading:0`
      );
    } finally {
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
