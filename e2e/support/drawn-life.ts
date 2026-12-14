import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import matter from "gray-matter";
import {
  checkSite,
  type CheckOptions,
  type CheckResult,
} from "../../scripts/boards/check";
import { readJson, type Sections } from "../../scripts/boards/model";
import { cleanEnv, existsAt, git, gitBuffer, gitOk, ROOT } from "./git";

/**
 * The life pages as the boards draw them (PRV-20).
 *
 * The boards draw "Off the clock" with the life posts that existed when they
 * were drawn: the list (`blog-life/*`) shows exactly those, and the drawn life
 * post (`post-life/*`) has only the neighbours they give it. Each real life
 * post published since adds a card to the list and can give that post a newer
 * link, so the rows on those pages would fail on content the boards never
 * drew while the template is unchanged.
 *
 * Every row on a life page is therefore compared against a production build of
 * this working tree whose life posts are exactly the ones the life list boards
 * draw: the same code, styles, photos and drawn posts, with every other life
 * post left out of `content/blog/`. Every other row stays on the site under
 * test. The comparison itself is checkSite's, unchanged: the same references,
 * deviations and tolerances.
 *
 * The drawn posts themselves are restored as the boards drew them, from the
 * pinned DRAWN_LIFE_COMMIT: their MDX and their whole `public/blog/<slug>/`.
 * A drawn post whose photos have since been replaced (STU-901 put real race
 * photos in first-marathon) would otherwise fail rows the boards drew with
 * the old ones.
 */

/** The rows whose pages show the set of life posts. */
const LIFE_ROW = /^(blog-life|post-life)\//;

/** The title link of a post card a board draws, `/blog/<slug>`. */
const DRAWN_POST =
  /<h2\b[^>]*>\s*<a\b[^>]*?\shref="\/blog\/([a-z0-9]+(?:-[a-z0-9]+)*)"/g;

/**
 * `ids` split by where they are compared: `site`, the site under test, and
 * `drawnLife`, every row on a page a life row is on.
 */
export function splitLifeRows(
  sections: Sections,
  ids: string[]
): { site: string[]; drawnLife: string[] } {
  const routes = new Set(
    sections.rows.filter((r) => LIFE_ROW.test(r.id)).map((r) => r.route)
  );
  const routeOf = new Map(sections.rows.map((r) => [r.id, r.route]));
  const onLifePage = (id: string) => routes.has(routeOf.get(id) ?? "");
  return {
    site: ids.filter((id) => !onLifePage(id)),
    drawnLife: ids.filter(onLifePage),
  };
}

/**
 * The life posts the boards draw, in board order: the title links of the
 * life list on every board a `blog-life` row is drawn on, which must agree.
 * Each drawn life post page (`post-life` rows) must be one of them.
 */
export function drawnLifePosts(dir: string, sections: Sections): string[] {
  const boards = new Set<string>();
  for (const row of sections.rows)
    if (row.id.startsWith("blog-life/"))
      for (const source of Object.values(row.sources))
        if (source) {
          boards.add(source.light.board);
          boards.add(source.dark.board);
        }
  if (!boards.size) throw new Error("no board draws the life list");
  let drawn: string[] | null = null;
  for (const board of boards) {
    const html = readFileSync(path.join(dir, board), "utf8");
    const slugs = [...html.matchAll(DRAWN_POST)].map((m) => m[1]);
    if (!slugs.length || new Set(slugs).size !== slugs.length)
      throw new Error(`${board}: cannot read the life posts it draws`);
    if (drawn && drawn.join(" ") !== slugs.join(" "))
      throw new Error(
        `${board} draws ${slugs.join(", ")}, another life board ${drawn.join(", ")}`
      );
    drawn = slugs;
  }
  const posts = drawn ?? [];
  for (const row of sections.rows)
    if (row.id.startsWith("post-life/")) {
      const slug = row.route.replace(/^\/blog\//, "");
      if (!posts.includes(slug))
        throw new Error(
          `${row.id} is drawn on ${row.route}, which the life list boards do not draw`
        );
    }
  return posts;
}

/** The life posts in a tree's `content/blog/`, by slug. */
function lifePosts(root: string): string[] {
  const dir = path.join(root, "content/blog");
  return readdirSync(dir)
    .filter((f) => f.endsWith(".mdx"))
    .filter(
      (f) =>
        matter(readFileSync(path.join(dir, f), "utf8"), {}).data.category ===
        "life"
    )
    .map((f) => f.replace(/\.mdx$/, ""));
}

/**
 * The commit the drawn life posts are restored from: origin/main before
 * STU-901, which still holds first-marathon with the six Holly stand-ins and
 * welcome as the boards draw them (`docs/boards/sections.json`, `spec.json`).
 * CI checks out with full history, so it is reachable there.
 */
export const DRAWN_LIFE_COMMIT = "22e7731ea2596e516f654149c51cd25f7cf5129f";

/**
 * Restores each drawn life post in the copy at `root` as `commit` holds it:
 * `content/blog/<slug>.mdx`, and `public/blog/<slug>/` replaced whole, so no
 * newer photo is left over. Everything is read from git; the real worktree is
 * not touched. Throws, before writing anything, when the commit cannot be
 * read or a path is missing at it.
 */
export function restoreDrawnLifePosts(
  root: string,
  slugs: string[],
  commit: string = DRAWN_LIFE_COMMIT
): void {
  if (!gitOk(["rev-parse", "--verify", "-q", `${commit}^{commit}`]))
    throw new Error(`cannot read the drawn life commit ${commit}`);
  const posts = slugs.map((slug) => {
    const mdx = `content/blog/${slug}.mdx`;
    const dir = `public/blog/${slug}`;
    if (!existsAt(commit, mdx))
      throw new Error(`${mdx} is missing at the drawn life commit ${commit}`);
    const files = gitOk(["cat-file", "-e", `${commit}:${dir}`])
      ? git([
          "ls-tree",
          "-r",
          "-z",
          "--name-only",
          "--full-tree",
          commit,
          "--",
          `${dir}/`,
        ])
          .split("\0")
          .filter(Boolean)
      : [];
    if (!files.length)
      throw new Error(`${dir}/ is missing at the drawn life commit ${commit}`);
    return { dir, files: [mdx, ...files] };
  });
  for (const post of posts) {
    rmSync(path.join(root, post.dir), { recursive: true, force: true });
    for (const file of post.files) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(
        path.join(root, file),
        gitBuffer(["cat-file", "blob", `${commit}:${file}`])
      );
    }
  }
}

/** The working tree as git sees it (tracked and new files), without test output. */
function copyWorkingTree(dest: string): void {
  const files = git([
    "ls-files",
    "-z",
    "--cached",
    "--others",
    "--exclude-standard",
  ])
    .split("\0")
    .filter((f) => f && !/^(playwright-report|test-results)\//.test(f));
  for (const file of new Set(files)) {
    const src = path.join(ROOT, file);
    // Tracked but deleted in the working tree.
    if (!existsSync(src)) continue;
    mkdirSync(path.dirname(path.join(dest, file)), { recursive: true });
    copyFileSync(src, path.join(dest, file));
  }
}

function linkOrCopyTree(src: string, dest: string): void {
  const linked = spawnSync("cp", ["-al", src, dest], { encoding: "utf8" });
  if (linked.status === 0) return;
  rmSync(dest, { recursive: true, force: true });
  if (spawnSync("cp", ["-a", src, dest]).status !== 0)
    throw new Error(`cannot copy ${src}`);
}

/** A free port, probed on loopback so the server binds where it was checked. */
async function freePort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

const BUILD_ENV = {
  NEXT_TELEMETRY_DISABLED: "1",
  RESEND_API_KEY: process.env.RESEND_API_KEY ?? "dummy-key-for-build",
};

const BUILD_TIMEOUT_MS = 540_000;
const START_TIMEOUT_MS = 60_000;
const STOP_WAIT_MS = 5_000;
const OUTPUT_TAIL = 3000;

export interface DrawnLifeSite {
  url: string;
  /** The life posts left out: every one the boards don't draw. */
  leftOut: string[];
  stop: () => Promise<void>;
}

const hasExited = (child: ChildProcess): boolean =>
  child.exitCode !== null || child.signalCode !== null;

/** Resolves true once `child` has exited, false if `ms` pass first. */
function exited(child: ChildProcess, ms: number): Promise<boolean> {
  if (hasExited(child)) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      child.removeListener("exit", onExit);
      resolve(false);
    }, ms);
    const onExit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    child.once("exit", onExit);
  });
}

/** Signals a child's whole process group (it was started `detached`). */
function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    // already gone
  }
}

/** Ends a child's process group: SIGTERM, then SIGKILL after a bounded wait. */
async function endGroup(child: ChildProcess): Promise<void> {
  if (!hasExited(child)) {
    signalGroup(child, "SIGTERM");
    if (!(await exited(child, STOP_WAIT_MS))) {
      signalGroup(child, "SIGKILL");
      await exited(child, STOP_WAIT_MS);
    }
  }
  // Sweep anything the leader left behind in the group.
  signalGroup(child, "SIGKILL");
}

/** What a child has written, keeping only the end of it. */
function collect(child: ChildProcess): { text: () => string } {
  let out = "";
  const add = (chunk: Buffer | string) => {
    out = `${out}${chunk.toString()}`.slice(-64 * 1024);
  };
  child.stdout?.on("data", add);
  child.stderr?.on("data", add);
  return { text: () => out.slice(-OUTPUT_TAIL) };
}

/** `npm run build` in its own process group; the whole group dies on timeout. */
async function runBuild(root: string): Promise<void> {
  const child = spawn("npm", ["run", "build"], {
    cwd: root,
    env: cleanEnv({
      ...BUILD_ENV,
      npm_config_cache: path.join(root, ".npm-cache"),
      npm_config_update_notifier: "false",
    }),
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  const output = collect(child);
  const state: { failure: string | null } = { failure: null };
  child.once("error", (e) => {
    state.failure = `could not start: ${e.message}`;
  });
  const timer = setTimeout(() => {
    state.failure = `timed out after ${BUILD_TIMEOUT_MS / 1000}s`;
    signalGroup(child, "SIGKILL");
  }, BUILD_TIMEOUT_MS);
  try {
    // A spawn error may mean no exit event ever comes.
    await new Promise<void>((resolve) => {
      child.once("error", () => resolve());
      child.once("exit", () => resolve());
      if (hasExited(child)) resolve();
    });
    if (state.failure !== null) {
      signalGroup(child, "SIGKILL");
      await exited(child, STOP_WAIT_MS);
    } else if (child.exitCode !== 0) {
      state.failure = `exited with ${
        child.signalCode
          ? `signal ${child.signalCode}`
          : `code ${child.exitCode}`
      }`;
    }
  } finally {
    clearTimeout(timer);
  }
  // The group may outlive its leader; nothing of the build may keep running.
  signalGroup(child, "SIGKILL");
  if (state.failure !== null)
    throw new Error(
      `the drawn-life build failed (${state.failure}):\n${output.text()}`
    );
}

/**
 * Builds the working tree with only the life posts the boards draw and serves
 * it on a free loopback port. `stop` ends the server and its process group,
 * waits for it to exit, then removes the copy.
 */
export async function serveDrawnLife(
  dir: string,
  sections: Sections
): Promise<DrawnLifeSite> {
  const drawn = drawnLifePosts(dir, sections);
  const root = mkdtempSync(path.join(tmpdir(), "drawn-life-"));
  let server: ChildProcess | null = null;
  const stop = async () => {
    if (server) await endGroup(server);
    rmSync(root, { recursive: true, force: true });
  };
  try {
    copyWorkingTree(root);
    restoreDrawnLifePosts(root, drawn);
    linkOrCopyTree(
      path.join(ROOT, "node_modules"),
      path.join(root, "node_modules")
    );
    const life = lifePosts(root);
    const missing = drawn.filter((slug) => !life.includes(slug));
    if (missing.length)
      throw new Error(
        `the boards draw life posts content/blog/ doesn't hold: ${missing.join(", ")}`
      );
    const leftOut = life.filter((slug) => !drawn.includes(slug));
    for (const slug of leftOut)
      rmSync(path.join(root, "content/blog", `${slug}.mdx`));
    await runBuild(root);
    const port = await freePort();
    const child = spawn(
      path.join(root, "node_modules/.bin/next"),
      ["start", "-H", "127.0.0.1", "-p", String(port)],
      {
        cwd: root,
        env: cleanEnv(BUILD_ENV),
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      }
    );
    server = child;
    const output = collect(child);
    const health: { down: string | null } = { down: null };
    child.once("error", (e) => {
      health.down = `error: ${e.message}`;
    });
    child.once("exit", (code, signal) => {
      health.down = `exited with ${signal ? `signal ${signal}` : `code ${code}`}`;
    });
    const url = `http://127.0.0.1:${port}`;
    const until = Date.now() + START_TIMEOUT_MS;
    // Ready only once this child, still alive, has printed its own `- Local:`
    // line for the expected port and its `Ready in` line; a stranger answering
    // on the port can then not be mistaken for it.
    const local = new RegExp(
      `^\\s*-\\s*Local:\\s+http://127\\.0\\.0\\.1:${port}\\s*$`,
      "m"
    );
    const announced = () =>
      local.test(output.text()) && /\bReady in\b/.test(output.text());
    for (;;) {
      if (/EADDRINUSE|address already in use/i.test(output.text()))
        throw new Error(
          `the drawn-life server could not bind port ${port}:\n${output.text()}`
        );
      if (health.down !== null)
        throw new Error(
          `the drawn-life server ${health.down} before it was ready:\n${output.text()}`
        );
      const left = until - Date.now();
      if (left <= 0)
        throw new Error(
          `the drawn-life server did not start on ${url}:\n${output.text()}`
        );
      if (announced()) {
        try {
          const res = await fetch(url, {
            redirect: "manual",
            signal: AbortSignal.timeout(Math.min(left, 5_000)),
          });
          if (res.status < 400 && health.down === null) break;
        } catch {
          // not up yet
        }
      }
      await new Promise((r) => setTimeout(r, Math.min(500, left)));
    }
    return { url, leftOut, stop };
  } catch (e) {
    await stop();
    throw e;
  }
}

/**
 * checkSite for `opts.only.rows` (every built row when absent): the rows on a
 * life page against the drawn-life build, the rest against `opts.baseURL`,
 * each with the same options otherwise. The results are joined.
 */
export async function checkSiteWithDrawnLife(
  opts: CheckOptions
): Promise<CheckResult & { leftOut: string[] }> {
  const sections =
    opts.boards?.sections ??
    readJson<Sections>(path.join(opts.dir, "sections.json"));
  const ids =
    opts.only?.rows ?? sections.rows.filter((r) => r.built).map((r) => r.id);
  const split = splitLifeRows(sections, ids);
  const runs: CheckResult[] = [];
  let leftOut: string[] = [];
  if (split.site.length)
    runs.push(
      await checkSite({ ...opts, only: { ...opts.only, rows: split.site } })
    );
  if (split.drawnLife.length) {
    const life = await serveDrawnLife(opts.dir, sections);
    try {
      leftOut = life.leftOut;
      runs.push(
        await checkSite({
          ...opts,
          baseURL: life.url,
          only: { ...opts.only, rows: split.drawnLife },
        })
      );
    } finally {
      await life.stop();
    }
  }
  return {
    failures: runs.flatMap((r) => r.failures),
    checked: runs.flatMap((r) => r.checked),
    undrawn: [...new Set(runs.flatMap((r) => r.undrawn))],
    pairs: runs.flatMap((r) => r.pairs),
    leftOut,
  };
}
