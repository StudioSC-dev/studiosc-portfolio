import { spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { ROOT } from "./git";

/** Where specs reach the home: the Range home is served at `/` (PRV-11 turned the flag on). */
export const HOME_ROUTE = "/";

/** A built and served copy of the site, until `stop`. */
export interface Site {
  dir: string;
  url: string;
  stop: () => void;
}

function linkOrCopyTree(src: string, dest: string): void {
  const linked = spawnSync("cp", ["-al", src, dest], { encoding: "utf8" });
  if (linked.status === 0) return;
  rmSync(dest, { recursive: true, force: true });
  const copied = spawnSync("cp", ["-a", src, dest], { encoding: "utf8" });
  if (copied.status !== 0) throw new Error(`cannot copy ${src}`);
}

/** A copy of the working tree with node_modules linked in, for one build. */
export function copyRepo(label: string): string {
  const dest = mkdtempSync(path.join(tmpdir(), `prv11-${label}-`));
  cpSync(ROOT, dest, {
    recursive: true,
    filter: (src) => {
      const rel = path.relative(ROOT, src);
      return !/^(node_modules|\.next|\.git|playwright-report|test-results)(\/|$)/.test(
        rel
      );
    },
  });
  linkOrCopyTree(
    path.join(ROOT, "node_modules"),
    path.join(dest, "node_modules")
  );
  return dest;
}

/** A commit exported to a temp dir with node_modules linked in. */
export function exportCommit(sha: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "prv11-base-"));
  const archive = spawnSync(
    "sh",
    ["-c", 'git archive "$SHA" | tar -x -C "$DIR"'],
    { cwd: ROOT, env: { ...process.env, SHA: sha, DIR: dir } }
  );
  if (archive.status !== 0) throw new Error(`cannot export ${sha}`);
  linkOrCopyTree(
    path.join(ROOT, "node_modules"),
    path.join(dir, "node_modules")
  );
  return dir;
}

/** Writes `files` (path to text, relative to `dir`) into the tree. */
export function writeFiles(dir: string, files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    const target = path.join(dir, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
}

/** The first free port from 5350, the range the suite's own servers keep to. */
async function freePort(): Promise<number> {
  for (let port = 5350; port < 5400; port++) {
    const free = await new Promise<boolean>((resolve) => {
      const probe = createServer();
      probe.once("error", () => resolve(false));
      probe.listen(port, () => probe.close(() => resolve(true)));
    });
    if (free) return port;
  }
  throw new Error("no free port from 5350 to 5399");
}

/** Builds the tree in `dir` (`npm run build`) and serves it on a free port. */
export async function startSite(dir: string, label: string): Promise<Site> {
  const env = {
    ...process.env,
    NEXT_TELEMETRY_DISABLED: "1",
    RESEND_API_KEY: process.env.RESEND_API_KEY ?? "dummy-key-for-build",
  };
  const built = spawnSync("npm", ["run", "build"], {
    cwd: dir,
    encoding: "utf8",
    env,
    timeout: 540_000,
  });
  if (built.status !== 0) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(
      `${label} build failed:\n${built.stdout}\n${built.stderr}`.slice(-3000)
    );
  }
  const port = await freePort();
  const server = spawn(
    path.join(dir, "node_modules/.bin/next"),
    ["start", "-p", String(port)],
    { cwd: dir, env, stdio: "ignore" }
  );
  const stop = () => {
    server.kill();
    rmSync(dir, { recursive: true, force: true });
  };
  const url = `http://localhost:${port}`;
  const until = Date.now() + 60_000;
  for (;;) {
    try {
      if ((await fetch(url)).status < 500) break;
    } catch {
      // not up yet
    }
    if (Date.now() > until) {
      stop();
      throw new Error(`${label} server did not start`);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return { dir, url, stop };
}
