import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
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
import { cleanEnv, git, ROOT } from "./git";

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

async function freePort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

const BUILD_ENV = {
  NEXT_TELEMETRY_DISABLED: "1",
  RESEND_API_KEY: process.env.RESEND_API_KEY ?? "dummy-key-for-build",
};

export interface DrawnLifeSite {
  url: string;
  /** The life posts left out: every one the boards don't draw. */
  leftOut: string[];
  stop: () => void;
}

/**
 * Builds the working tree with only the life posts the boards draw and serves
 * it on a free port. `stop` ends the server and removes the copy.
 */
export async function serveDrawnLife(
  dir: string,
  sections: Sections
): Promise<DrawnLifeSite> {
  const drawn = drawnLifePosts(dir, sections);
  const root = mkdtempSync(path.join(tmpdir(), "drawn-life-"));
  let server: ChildProcess | null = null;
  const stop = () => {
    if (server?.pid)
      try {
        process.kill(-server.pid);
      } catch {
        // already gone
      }
    rmSync(root, { recursive: true, force: true });
  };
  try {
    copyWorkingTree(root);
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
    const built = spawnSync("npm", ["run", "build"], {
      cwd: root,
      encoding: "utf8",
      env: cleanEnv(BUILD_ENV),
      timeout: 540_000,
      maxBuffer: 64 * 1024 * 1024,
    });
    if (built.status !== 0)
      throw new Error(
        `the drawn-life build failed:\n${`${built.stdout}\n${built.stderr}`.slice(-3000)}`
      );
    const port = await freePort();
    server = spawn(
      path.join(root, "node_modules/.bin/next"),
      ["start", "-p", String(port)],
      { cwd: root, env: cleanEnv(BUILD_ENV), stdio: "ignore", detached: true }
    );
    const url = `http://localhost:${port}`;
    const until = Date.now() + 60_000;
    for (;;) {
      try {
        if ((await fetch(url)).status < 500) break;
      } catch {
        // not up yet
      }
      if (Date.now() > until)
        throw new Error("the drawn-life server did not start");
      await new Promise((r) => setTimeout(r, 500));
    }
    return { url, leftOut, stop };
  } catch (e) {
    stop();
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
      life.stop();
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
