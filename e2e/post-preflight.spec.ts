import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, type Browser, type TestInfo } from "@playwright/test";
import remarkMdx from "remark-mdx";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { test } from "./support/test";
import { checkImage } from "../scripts/image-metadata";
import { findAmounts, imagesOf } from "../scripts/post-preflight";
import { DENYLIST, rulesFor } from "./support/denylist";
import { DENYLIST_FIXTURES } from "./support/denylist.fixtures";
import {
  exifGpsSegment,
  jpegWithSegment,
  pngChunk,
  pngWithChunk,
  xmpSegment,
} from "./support/dirty-images";
import { cleanEnv, git, prRange, ROOT, type PrRange } from "./support/git";
import { stubVercelInsights } from "./support/page";
import { throwawayRepo, type Throwaway } from "./support/throwaway";

/**
 * PRV-17: the `blog-post` skill, its voice guide and the pre-flight script
 * (`npm run preflight -- <slug>`). Every scenario runs the real scripts in a
 * throwaway git checkout, with the build stubbed; only the scope scenario
 * builds the site.
 */

const SPEC_FILE = "e2e/post-preflight.spec.ts";
const TICKET = "docs/tickets/PRV-17.md";
const SKILL_DIR = ".claude/skills/blog-post";
const NO_PR = "a CI build without PR_HEAD_SHA (a push) has no PR to judge";
const FIXTURES = path.join(ROOT, "e2e/fixtures/post-skill");

const LIFE = "lantern-walk";
const WORK = "ticket-notes";
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const fixture = (name: string) => readFileSync(path.join(FIXTURES, name));

function chromiumOnly(testInfo: TestInfo, seconds = 120) {
  test.skip(
    testInfo.project.name !== "chromium",
    "the post skill is checked once, in Chromium"
  );
  test.setTimeout(seconds * 1000);
}

// ---------------------------------------------------------------------------
// Throwaway checkouts.

const checkouts: Throwaway[] = [];
const servers: ChildProcess[] = [];
const temps: string[] = [];

test.afterAll(() => {
  for (const server of servers)
    if (server.pid)
      try {
        process.kill(-server.pid);
      } catch {
        // already gone
      }
  servers.length = 0;
  for (const c of checkouts) c.remove();
  checkouts.length = 0;
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
  temps.length = 0;
});

/** The files a checkout needs to run the pre-flight and the photo command. */
const COPIED = [
  "scripts/post-preflight.ts",
  "scripts/privacy-scan.ts",
  "scripts/image-metadata.ts",
  "scripts/photos/cli.ts",
  "scripts/photos/core.ts",
  "lib/posts-schema.ts",
  "e2e/support/denylist.ts",
  "e2e/support/ico.ts",
];

interface Checkout {
  t: Throwaway;
  dir: string;
  /** Outside the checkout: the owner's photos, the list, the remote, gh. */
  root: string;
  originals: string;
  privateList: string;
  remote: string;
  bin: string;
}

const BUILD_JS = `const fs = require("fs");
fs.appendFileSync("build-ran.txt", "ran\\n");
process.exit(Number(process.env.FIXTURE_BUILD_EXIT || 0));
`;

/** A `gh` that records its arguments and the body it is given, and does nothing else. */
const GH_SHIM = `#!/bin/sh
dir="$(dirname "$0")"
printf '%s\\n' "$*" >> "$dir/gh-calls.log"
cat > "$dir/gh-body.txt"
echo "https://example.test/pull/17"
`;
const PR_URL = "https://example.test/pull/17";

/** `git` first on PATH: it records its arguments, then runs the real one. */
const REAL_GIT = spawnSync("sh", ["-c", "command -v git"], {
  encoding: "utf8",
}).stdout.trim();
const GIT_SHIM = `#!/bin/sh
dir="$(dirname "$0")"
printf '%s\\n' "$*" >> "$dir/git-calls.log"
exec ${REAL_GIT} "$@"
`;
const gitCalls = (c: Checkout) =>
  existsSync(path.join(c.bin, "git-calls.log"))
    ? readFileSync(path.join(c.bin, "git-calls.log"), "utf8")
        .split("\n")
        .filter(Boolean)
    : [];

/** Whether any file under `dir` (ignored ones included) holds exactly these bytes. */
function holdsBytes(dir: string, bytes: Buffer): boolean {
  const want = sha(bytes);
  const walk = (at: string): boolean =>
    readdirSync(at, { withFileTypes: true }).some((e) => {
      if (e.name === "node_modules" || e.name === ".git") return false;
      const full = path.join(at, e.name);
      if (e.isDirectory()) return walk(full);
      return e.isFile() && sha(readFileSync(full)) === want;
    });
  return walk(dir);
}

function checkout(): Checkout {
  const t = throwawayRepo(COPIED, "prv17-");
  checkouts.push(t);
  const root = path.dirname(t.dir);
  const originals = path.join(root, "originals");
  const bin = path.join(root, "bin");
  const remote = path.join(root, "remote.git");
  mkdirSync(originals);
  mkdirSync(bin);
  writeFileSync(path.join(bin, "gh"), GH_SHIM, { mode: 0o755 });
  writeFileSync(path.join(bin, "git"), GIT_SHIM, { mode: 0o755 });
  const privateList = path.join(root, "private-list.txt");
  writeFileSync(privateList, "# made-up literals\nzz-no-such-literal\n");
  const scripts = (
    JSON.parse(read("package.json")) as {
      scripts: Record<string, string>;
    }
  ).scripts;
  t.write(
    "package.json",
    JSON.stringify({
      name: "fixture",
      private: true,
      scripts: {
        preflight: scripts.preflight,
        photos: scripts.photos,
        build: "node build.js",
      },
    })
  );
  t.write("build.js", BUILD_JS);
  t.write(
    "content/projects/fixture-project.mdx",
    fixture("fixture-project.mdx")
  );
  t.write("public/work/fixture-project/shot.png", fixture("case-shot.png"));
  t.git(["add", "-A"]);
  t.git(["commit", "-q", "-m", "fixture site"]);
  spawnSync("git", ["init", "-q", "--bare", remote]);
  t.git(["remote", "add", "origin", remote]);
  t.git(["push", "-q", "origin", "main"]);
  return { t, dir: t.dir, root, originals, privateList, remote, bin };
}

/** The synthetic photo: a clean JPEG with made-up GPS and XMP added. */
function dirtyPhoto(): Buffer {
  return jpegWithSegment(
    jpegWithSegment(fixture("lantern.jpg"), exifGpsSegment()),
    xmpSegment()
  );
}

const sha = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");

/** `npm run <script> -- <args>` in the checkout. */
function npm(
  c: Checkout,
  script: "preflight" | "photos",
  args: string[],
  env: Record<string, string | undefined> = {}
) {
  return c.t.run("npm", ["run", "--silent", script, "--", ...args], {
    env: {
      PATH: `${c.bin}:${process.env.PATH ?? ""}`,
      PREFLIGHT_PRIVATE_LIST: c.privateList,
      PREFLIGHT_BUILD_CMD: "node build.js",
      ...env,
    },
  });
}

/** The photo step of the life flow: the owner's photo, then the command. */
function lifePhotos(c: Checkout) {
  writeFileSync(path.join(c.originals, "lantern.jpg"), dirtyPhoto());
  return npm(c, "photos", [LIFE, path.join(c.originals, "lantern.jpg")]);
}

/** A life checkout with its photos made, its draft written and nothing run. */
function lifeDraft(mutate: (text: string) => string = (t) => t): Checkout {
  const c = checkout();
  const photos = lifePhotos(c);
  expect(photos.status, photos.output).toBe(0);
  c.t.write(
    `content/blog/${LIFE}.mdx`,
    mutate(fixture("life-post.mdx").toString())
  );
  return c;
}

function workDraft(mutate: (text: string) => string = (t) => t): Checkout {
  const c = checkout();
  c.t.write(
    `content/blog/${WORK}.mdx`,
    mutate(fixture("work-post.mdx").toString())
  );
  return c;
}

/** The 1-based line of the first line holding `needle`. */
function lineOf(text: string, needle: string): number {
  const at = text.split("\n").findIndex((l) => l.includes(needle));
  expect(at, `"${needle}" is in the text`).toBeGreaterThanOrEqual(0);
  return at + 1;
}

const buildRan = (c: Checkout) => existsSync(path.join(c.dir, "build-ran.txt"));
const postFile = (slug: string) => `content/blog/${slug}.mdx`;
const branches = (c: Checkout) =>
  c.t.git(["branch", "--format=%(refname:short)"]).trim();
const commits = (c: Checkout) =>
  c.t.git(["rev-list", "--count", "HEAD"]).trim();
/** The remote's refs other than main, which the checkout pushes when it is made. */
const remoteRefs = (c: Checkout) =>
  spawnSync("git", ["--git-dir", c.remote, "for-each-ref"], {
    encoding: "utf8",
  })
    .stdout.split("\n")
    .filter((l) => l && !l.endsWith("refs/heads/main"))
    .join("\n");
const ghCalls = (c: Checkout) =>
  existsSync(path.join(c.bin, "gh-calls.log"))
    ? readFileSync(path.join(c.bin, "gh-calls.log"), "utf8")
    : "";

/** The text of one `## ` section of a Markdown file whose heading starts with `start`. */
function section(markdown: string, start: string): string {
  const found = markdown
    .split(/\n(?=## )/)
    .find((part) => part.startsWith(`## ${start}`));
  expect(found, `a "## ${start}" section`).toBeDefined();
  return flat(found ?? "");
}

/** Prose with its line wrapping folded, so a sentence matches across lines. */
const flat = (text: string) => text.replace(/\s*\n\s*/g, " ");
const skill = () => read(`${SKILL_DIR}/SKILL.md`);
const voice = () => read(`${SKILL_DIR}/voice-guide.md`);

// ---------------------------------------------------------------------------
// AC1: the dry run.

test("dry run strips and passes", async ({}, testInfo) => {
  chromiumOnly(testInfo);
  const doc = skill();
  const frontmatter = /^---\nname: blog-post\ndescription: .{20,}\n---\n/;
  expect(doc).toMatch(frontmatter);

  // The documented order: photos, then the draft, then the dry run.
  const photosStep = section(doc, "2. Photos");
  expect(photosStep).toContain("npm run photos -- <slug>");
  expect(photosStep).toMatch(/before (anything|the draft)/i);
  const preflightStep = section(doc, "4. Pre-flight");
  expect(preflightStep).toContain("npm run preflight -- <slug> --dry-run");
  const order = ["2. Photos", "3a. ", "3b. ", "4. Pre-flight"].map((h) =>
    doc.indexOf(`## ${h}`)
  );
  expect(order.every((at, i) => at > (order[i - 1] ?? -1))).toBe(true);

  // Both drafting flows apply the voice guide and stay inside the facts given.
  for (const heading of ["3a. Draft a life post", "3b. Draft a work post"]) {
    const flow = section(doc, heading);
    expect(flow).toContain("voice-guide.md");
    expect(flow).toMatch(/only (the )?facts? (in|from) /i);
    expect(flow).toMatch(/invent/i);
  }
  expect(section(doc, "3a. ")).toMatch(/notes/i);
  expect(section(doc, "3b. ")).toMatch(
    /epic or (the )?ticket|ticket or (the )?epic/i
  );

  // The voice guide: the "we", plain words, and each banned pattern.
  const guide = voice();
  expect(flat(guide)).toMatch(/husband-and-wife "we"/i);
  expect(flat(guide)).toMatch(/plain words/i);
  const banned = section(guide, "Banned patterns");
  expect(banned).toMatch(/lists of three/i);
  expect(banned).toMatch(/colon lists/i);
  expect(banned).toMatch(/nothing ships until/i);

  // A life post with an EXIF photo.
  const life = checkout();
  const original = path.join(life.originals, "lantern.jpg");
  writeFileSync(original, dirtyPhoto());
  const before = sha(readFileSync(original));
  expect(readFileSync(original).includes(Buffer.from("Exif"))).toBe(true);
  expect(existsSync(path.join(life.dir, postFile(LIFE)))).toBe(false);
  const photos = npm(life, "photos", [LIFE, original]);
  expect(photos.status, photos.output).toBe(0);
  // The photos ran before anything was drafted.
  expect(existsSync(path.join(life.dir, postFile(LIFE)))).toBe(false);
  const folder = path.join(life.dir, "public/blog", LIFE);
  const names = readdirSync(folder).sort();
  expect(names).toEqual([
    "lantern-1600.webp",
    "lantern-800.webp",
    "photos.json",
  ]);
  for (const name of names.filter((n) => n.endsWith(".webp"))) {
    const problems = checkImage(name, readFileSync(path.join(folder, name)));
    expect(problems, name).toEqual([]);
  }
  expect(sha(readFileSync(original))).toBe(before);
  // The original's bytes are nowhere in the checkout: not tracked, untracked,
  // ignored or under another name. The detector is shown to see such a copy.
  expect(holdsBytes(life.dir, readFileSync(original))).toBe(false);
  const copy = checkout();
  copy.t.write(".gitignore", "node_modules\nrenamed.dat\n");
  copy.t.write("renamed.dat", dirtyPhoto());
  expect(holdsBytes(copy.dir, dirtyPhoto())).toBe(true);
  const manifest = JSON.parse(
    readFileSync(path.join(folder, "photos.json"), "utf8")
  ) as {
    photos: Record<
      string,
      { variants: { src: string; width: number; height: number }[] }
    >;
  };
  const widest = manifest.photos.lantern.variants.at(-1)!;

  life.t.write(postFile(LIFE), fixture("life-post.mdx"));
  const draft = fixture("life-post.mdx").toString();
  const headBefore = life.t.git(["rev-parse", "HEAD"]);
  const dry = npm(life, "preflight", [LIFE, "--dry-run"]);
  expect(dry.status, dry.output).toBe(0);
  expect(dry.output).toContain(
    "--dry-run: stopped before the branch, commit, push"
  );
  expect(buildRan(life)).toBe(true);
  // The skill tells the drafter to keep a supplied date and projectSlug as given.
  for (const heading of ["3a. Draft a life post", "3b. Draft a work post"]) {
    expect(section(doc, heading)).toMatch(
      /keep a supplied publication date and `projectSlug` exactly as given/i
    );
  }
  // The supplied backdated date is kept; the cover and the Gallery use the processed variant.
  expect(draft).toContain('date: "2026-03-14"');
  expect(draft).toContain(`src: "${widest.src}"`);
  expect(draft).toContain(`width: ${widest.width}`);
  expect(draft).toContain(`height: ${widest.height}`);
  const photoTag = /<Photo[^>]*>/.exec(draft)?.[0] ?? "";
  expect(photoTag).toContain(`src="${widest.src}"`);
  expect(photoTag).toContain(`width="${widest.width}"`);
  expect(photoTag).toContain(`height="${widest.height}"`);
  expect(photoTag).toMatch(/alt="[^"]{8,}"/);
  expect(photoTag).toMatch(/caption="[^"]{4,}"/);
  expect(draft).toContain("<Gallery>");
  expect(photoTag).not.toContain("TODO");
  // It stopped before any git or hosting step.
  expect(life.t.git(["rev-parse", "HEAD"])).toBe(headBefore);
  expect(branches(life)).toBe("main");
  expect(remoteRefs(life)).toBe("");
  expect(ghCalls(life)).toBe("");

  // A work post from a ticket: no photos, and the photo command is skipped.
  const work = workDraft();
  // The documented work flow skips the photo command when there are no photos,
  // so nothing in its sequence creates a photo folder.
  expect(section(doc, "2. Photos")).toMatch(
    /work post[^.]*no photos[^.]*skip/i
  );
  expect(existsSync(path.join(work.dir, "public/blog", WORK))).toBe(false);
  const workHead = work.t.git(["rev-parse", "HEAD"]);
  const workDry = npm(work, "preflight", [WORK, "--dry-run"]);
  expect(workDry.status, workDry.output).toBe(0);
  expect(existsSync(path.join(work.dir, "public/blog", WORK))).toBe(false);
  expect(fixture("work-post.mdx").toString()).toContain(
    'projectSlug: "fixture-project"'
  );
  expect(work.t.git(["rev-parse", "HEAD"])).toBe(workHead);
  expect(branches(work)).toBe("main");
  expect(remoteRefs(work)).toBe("");
  expect(ghCalls(work)).toBe("");
});

// ---------------------------------------------------------------------------
// AC2: incomplete input and failed steps.

test("incomplete input and failed steps stop the flow", async ({}, testInfo) => {
  chromiumOnly(testInfo);
  const doc = skill();
  const input = section(doc, "1. Input");
  expect(input).toMatch(/ask(s)? once/i);
  expect(input).toMatch(
    /still missing[^.]*stop[^.]*before (writing|anything)/i
  );
  expect(input).toMatch(/life post[^.]*at least one photo/i);
  expect(input).toMatch(/work post[^.]*(may omit|without) photos/i);
  expect(input).toMatch(/publication date/i);
  expect(section(doc, "2. Photos")).toMatch(
    /fails[^.]*stop[^.]*before (the )?draft/i
  );
  expect(section(doc, "2. Photos")).toMatch(
    /not paste the command's output or the paths of the originals/i
  );
  expect(section(doc, "4. Pre-flight")).toMatch(
    /fails[^.]*stop[^.]*before (the )?hand-off/i
  );

  // A failed photo command writes nothing: no draft, no photo folder.
  const failedPhotos = checkout();
  const bad = path.join(failedPhotos.originals, "broken.jpg");
  writeFileSync(bad, "not an image");
  const photos = npm(failedPhotos, "photos", [LIFE, bad]);
  expect(photos.status).not.toBe(0);
  expect(existsSync(path.join(failedPhotos.dir, postFile(LIFE)))).toBe(false);
  expect(existsSync(path.join(failedPhotos.dir, "public/blog", LIFE))).toBe(
    false
  );

  // No post file at all, or no slug: the script stops without a trace.
  const missing = checkout();
  const noPost = npm(missing, "preflight", [LIFE]);
  expect(noPost.status).not.toBe(0);
  expect(noPost.output).toContain(
    `post:1: file-access: the post file does not exist`
  );
  const noSlug = npm(missing, "preflight", []);
  expect(noSlug.status).not.toBe(0);
  expect(noSlug.output).toContain("usage: npm run preflight -- <slug>");
  expect(buildRan(missing)).toBe(false);

  // A linked or unreadable file is a plain diagnostic, never a raw error or a read through the link.
  const linked = workDraft();
  linked.t.write("elsewhere.mdx", fixture("work-post.mdx"));
  rmSync(path.join(linked.dir, postFile(WORK)));
  symlinkSync(
    path.join(linked.dir, "elsewhere.mdx"),
    path.join(linked.dir, postFile(WORK))
  );
  const viaLink = npm(linked, "preflight", [WORK, "--dry-run"]);
  expect(viaLink.status).not.toBe(0);
  expect(viaLink.output).toContain(
    `post:1: file-access: the post file is, or sits inside, a symbolic link`
  );
  const dirLink = lifeDraft();
  const real = path.join(dirLink.dir, "public/blog", LIFE);
  const moved = path.join(dirLink.dir, "moved-photos");
  renameSync(real, moved);
  symlinkSync(moved, real);
  const viaDir = npm(dirLink, "preflight", [LIFE, "--dry-run"]);
  expect(viaDir.status).not.toBe(0);
  expect(viaDir.output).toContain(
    `photos:0: file-access: the photo folder is, or sits inside, a symbolic link`
  );
  expect(buildRan(dirLink)).toBe(false);
  const linkedManifest = lifeDraft();
  const manifestFile = path.join(
    linkedManifest.dir,
    `public/blog/${LIFE}/photos.json`
  );
  renameSync(manifestFile, path.join(linkedManifest.dir, "manifest-real.json"));
  symlinkSync(
    path.join(linkedManifest.dir, "manifest-real.json"),
    manifestFile
  );
  const viaManifest = npm(linkedManifest, "preflight", [LIFE, "--dry-run"]);
  expect(viaManifest.status).not.toBe(0);
  expect(viaManifest.output).toContain(
    "manifest:0: staging: photos.json is, or sits inside, a symbolic link"
  );
  const dangling = lifeDraft();
  const photoDir = path.join(dangling.dir, "public/blog", LIFE);
  rmSync(photoDir, { recursive: true });
  symlinkSync(path.join(dangling.dir, "no-such-folder"), photoDir);
  const viaDangling = npm(dangling, "preflight", [LIFE, "--dry-run"]);
  expect(viaDangling.status).not.toBe(0);
  expect(viaDangling.output).toContain(
    "photos:0: file-access: the photo folder is, or sits inside, a symbolic link"
  );
  expect(buildRan(dangling)).toBe(false);
  const locked = workDraft();
  chmodSync(path.join(locked.dir, postFile(WORK)), 0o000);
  const unreadable = npm(locked, "preflight", [WORK, "--dry-run"]);
  chmodSync(path.join(locked.dir, postFile(WORK)), 0o644);
  expect(unreadable.status).not.toBe(0);
  expect(unreadable.output).toContain(
    `post:1: file-access: the post file cannot be read`
  );
  expect(unreadable.output).not.toMatch(/EACCES|at .*node:|\/tmp\//);

  // A failed pre-flight stops before the hand-off: no branch, commit, push or PR.
  const failed = workDraft((t) =>
    t.replace('category: "work"', 'category: "blog"')
  );
  const headBefore = failed.t.git(["rev-parse", "HEAD"]);
  const run = npm(failed, "preflight", [WORK]);
  expect(run.status).not.toBe(0);
  expect(buildRan(failed)).toBe(false);
  expect(failed.t.git(["rev-parse", "HEAD"])).toBe(headBefore);
  expect(branches(failed)).toBe("main");
  expect(remoteRefs(failed)).toBe("");
  expect(ghCalls(failed)).toBe("");
});

// ---------------------------------------------------------------------------
// AC3: the denylist, through the shared scanner.

// The owner's ruling allows a CV-listed client project at CV level: its name,
// the role, the stack and what was done. This is taken from the public /seth
// profile (content/people.ts), so a blanket ban on client names fails it.
const CLOUD_URL_RE = /https:\/\/res\.cloudinary\.com\/[^\s)]+/;
const CV_FACTS =
  "At Space Reserve I was the lead engineer and solutions architect, on NestJS, PostgreSQL, Next.js, React Native and Google Cloud.";

test("private path fails clearly", async ({}, testInfo) => {
  chromiumOnly(testInfo, 240);
  const file = postFile(WORK);
  const rules = DENYLIST.filter((r) => rulesFor(file).includes(r));
  expect(rules.map((r) => r.name).sort()).toEqual(
    DENYLIST.map((r) => r.name).sort()
  );
  const modes: {
    label: string;
    flags: string[];
    env: Record<string, string | undefined>;
  }[] = [
    { label: "local", flags: [], env: {} },
    {
      label: "no private list",
      flags: ["--no-private-list"],
      env: { PREFLIGHT_PRIVATE_LIST: undefined },
    },
  ];
  for (const rule of rules) {
    const match = DENYLIST_FIXTURES[rule.name].matches[0];
    expect(rule.pattern.test(match), `${rule.name}: the fixture matches`).toBe(
      true
    );
    for (const mode of modes) {
      const c = workDraft(
        (t) => `${t}\nOne more note, ${match}, and that is all.\n`
      );
      const text = readFileSync(path.join(c.dir, file), "utf8");
      const line = lineOf(text, "One more note");
      const run = npm(
        c,
        "preflight",
        [WORK, "--dry-run", ...mode.flags],
        mode.env
      );
      const label = `${rule.name} (${mode.label})`;
      expect(run.status, label).not.toBe(0);
      const want = `post:${line}: denylist: matches the denylist rule "${rule.name}"`;
      expect(run.output, label).toContain(want);
      expect(
        run.output.includes(match),
        `${label}: the value is not echoed`
      ).toBe(false);
      expect(buildRan(c), label).toBe(false);
    }
  }
  // The privacy instructions come before any photo or draft, and name the CV-level exception.
  const doc = skill();
  const privacy = section(doc, "Privacy first");
  expect(doc.indexOf("## Privacy first")).toBeLessThan(
    doc.indexOf("## 2. Photos")
  );
  expect(doc.indexOf("## Privacy first")).toBeLessThan(doc.indexOf("## 3a. "));
  expect(privacy).toMatch(/look at every original/i);
  expect(privacy).toMatch(/address|licence plate|private message/i);
  expect(privacy).toMatch(/CV-level facts/i);
  expect(privacy).toMatch(/nothing beyond that level/i);
  for (const heading of ["3a. Draft a life post", "3b. Draft a work post"]) {
    expect(section(doc, heading)).toMatch(/privacy rules above/i);
  }
  expect(section(doc, "2. Photos")).toMatch(/privacy rules above/i);

  // The checks follow the shared denylist: swap one rule's pattern in the
  // checkout's copy. The old token must now pass and the new one fail, so a
  // stale local copy of the old rule cannot hide behind the shared one.
  const both = (t: string) =>
    `${t}\nOld token ${["LAB", "DOMAIN"].join("_")} here.\nNew token quillwick-rule here.\n`;
  const lineOfIn = (c: Checkout, needle: string) =>
    lineOf(readFileSync(path.join(c.dir, file), "utf8"), needle);
  const original = workDraft(both);
  const origRun = npm(original, "preflight", [WORK, "--dry-run"]);
  expect(origRun.output).toContain(
    `post:${lineOfIn(original, "Old token")}: denylist: matches the denylist rule "lab domain"`
  );
  expect(origRun.output).not.toContain(
    `post:${lineOfIn(original, "New token")}: denylist`
  );
  const swapped = workDraft(both);
  const shared = readFileSync(
    path.join(swapped.dir, "e2e/support/denylist.ts"),
    "utf8"
  );
  expect(shared).toContain("/\\bLAB_DOMAIN\\b/");
  swapped.t.write(
    "e2e/support/denylist.ts",
    shared.replace("/\\bLAB_DOMAIN\\b/", "/\\bquillwick-rule\\b/")
  );
  const followed = npm(swapped, "preflight", [WORK, "--dry-run"]);
  expect(followed.status).not.toBe(0);
  expect(followed.output).toContain(
    `post:${lineOfIn(swapped, "New token")}: denylist: matches the denylist rule "lab domain"`
  );
  expect(followed.output).not.toContain(
    `post:${lineOfIn(swapped, "Old token")}: denylist`
  );

  // A NUL byte never switches the text checks off: the draft fails, and no hand-off follows.
  const nul = workDraft(
    (t) => `${t}\nA path at /${"srv"}/private/place.\n\u0000\n`
  );
  const nulRun = npm(nul, "preflight", [WORK]);
  expect(nulRun.status).not.toBe(0);
  expect(nulRun.output).toContain("post:1: encoding:");
  expect(buildRan(nul)).toBe(false);
  expect(branches(nul)).toBe("main");
  expect(ghCalls(nul)).toBe("");
  const badBytes = workDraft();
  writeFileSync(
    path.join(badBytes.dir, postFile(WORK)),
    Buffer.concat([
      readFileSync(path.join(badBytes.dir, postFile(WORK))),
      Buffer.from([0xff, 0xfe, 0x41]),
    ])
  );
  expect(npm(badBytes, "preflight", [WORK, "--dry-run"]).output).toContain(
    "post:1: encoding:"
  );

  // CV-level client facts pass in both modes.
  for (const mode of modes) {
    const c = workDraft((t) => `${t}\n${CV_FACTS}\n`);
    const run = npm(
      c,
      "preflight",
      [WORK, "--dry-run", ...mode.flags],
      mode.env
    );
    expect(run.status, `${mode.label}: ${run.output}`).toBe(0);
  }
});

// ---------------------------------------------------------------------------
// AC4: alt text, in every image form the renderer accepts.

const CLOUD = (name: string) =>
  `https://res.cloudinary.com/dg0t8ipwi/image/upload/v1/fixture/${name}.png`;

/** The Markdown and MDX forms of one image; `alt` null means omitted. */
const FORMS: {
  name: string;
  kind: "Markdown image" | "img";
  make: (url: string, alt: string | null) => string;
}[] = [
  {
    name: "inline",
    kind: "Markdown image",
    make: (url, alt) => `![${alt ?? ""}](${url})`,
  },
  {
    name: "reference",
    kind: "Markdown image",
    make: (url, alt) => `![${alt ?? ""}][shot]\n\n[shot]: ${url}`,
  },
  {
    name: "multiline",
    kind: "Markdown image",
    make: (url, alt) => `![${alt ?? ""}](\n  ${url}\n)`,
  },
  {
    name: "angle",
    kind: "Markdown image",
    make: (url, alt) => `![${alt ?? ""}](<${url}>)`,
  },
  {
    name: "img",
    kind: "img",
    make: (url, alt) =>
      `<img src="${url}" ${alt === null ? "" : `alt="${alt}"`} />`,
  },
];

test("missing alt fails clearly", async ({}, testInfo) => {
  chromiumOnly(testInfo, 480);
  const LANTERN = `/blog/${LIFE}/lantern-1600.webp`;
  const sites = ["cover", "Photo", ...FORMS.map((f) => f.name)];
  const conditions = ["omitted", "blank", "TODO", "todo"] as const;
  const altOf = (cond: (typeof conditions)[number] | "ok") =>
    cond === "ok"
      ? "A made-up description"
      : cond === "TODO"
        ? "TODO: describe this photo"
        : cond === "todo"
          ? "todo: describe this photo"
          : " ";
  /** The life post with every site's alt written as `alts[site]`; null omits it. */
  const build = (alts: Record<string, string | null>) => {
    const attr = (v: string | null) => (v === null ? "" : `alt="${v}"`);
    return [
      "---",
      'title: "Alt text fixture"',
      'description: "A made-up post for the alt text checks."',
      'date: "2026-03-14"',
      'author: "Seth"',
      'category: "life"',
      "cover:",
      `  src: "${LANTERN}"`,
      "  width: 1000",
      "  height: 700",
      ...(alts.cover === null ? [] : [`  alt: "${alts.cover}"`]),
      "---",
      "",
      "We made a small gallery.",
      "",
      "<Gallery>",
      `  <Photo src="${LANTERN}" width="1000" height="700" ${attr(alts.Photo)} caption="The lantern" />`,
      "</Gallery>",
      "",
      ...FORMS.flatMap((f) => [
        `Form: ${f.name}.`,
        "",
        f.make(CLOUD(f.name), alts[f.name]),
        "",
      ]),
    ].join("\n");
  };
  const allOk = Object.fromEntries(
    sites.map((s) => [s, altOf("ok")])
  ) as Record<string, string | null>;
  const marker = (site: string, text: string) =>
    site === "cover"
      ? lineOf(text, "cover:")
      : site === "Photo"
        ? lineOf(text, `<Photo src="${LANTERN}"`)
        : lineOf(text, `Form: ${site}.`) + 2;
  const kindOf = (site: string) =>
    site === "cover" || site === "Photo"
      ? site
      : FORMS.find((f) => f.name === site)!.kind;
  const control = lifeDraft(() => build(allOk));
  const ok = npm(control, "preflight", [LIFE, "--dry-run"]);
  expect(ok.status, ok.output).toBe(0);

  for (const site of sites)
    for (const cond of conditions) {
      const alts = { ...allOk };
      alts[site] = cond === "omitted" ? null : altOf(cond);
      const c = lifeDraft(() => build(alts));
      const text = build(alts);
      const run = npm(c, "preflight", [LIFE, "--dry-run"]);
      const label = `${site} ${cond}`;
      expect(run.status, label).not.toBe(0);
      const altLines = run.output
        .split("\n")
        .filter((l) => l.includes(": alt: "));
      expect(altLines.length, `${label}: ${run.output}`).toBe(1);
      const want = `post:${marker(site, text)}: alt: ${kindOf(site)} `;
      expect(altLines[0], label).toContain(want);
      expect(buildRan(c), label).toBe(false);
    }
  // A leftover TODO caption fails too.
  const caption = lifeDraft(() =>
    build(allOk).replace('caption="The lantern"', 'caption="TODO: caption"')
  );
  const todo = npm(caption, "preflight", [LIFE, "--dry-run"]);
  expect(todo.status).not.toBe(0);
  expect(todo.output).toContain("still has a TODO caption");

  // A lowercase placeholder fails anywhere in the value, not only at its start.
  const mid = lifeDraft(() =>
    build({ ...allOk, Photo: "Our todo list on the table" })
  );
  const midRun = npm(mid, "preflight", [LIFE, "--dry-run"]);
  expect(midRun.status).not.toBe(0);
  expect(midRun.output).toContain(": alt: Photo still has TODO alt text");

  // A repeated property is refused: what renders is not what was checked.
  const dupAlt = lifeDraft(() =>
    build(allOk).replace(
      'caption="The lantern"',
      'caption="The lantern" alt=""'
    )
  );
  const dupRun = npm(dupAlt, "preflight", [LIFE, "--dry-run"]);
  expect(dupRun.status).not.toBe(0);
  expect(dupRun.output).toContain(
    ": image-source: Photo repeats or spreads its properties"
  );
  const spread = lifeDraft(() =>
    build(allOk).replace('caption="The lantern"', "{...extra}")
  );
  expect(npm(spread, "preflight", [LIFE, "--dry-run"]).output).toContain(
    "repeats or spreads its properties"
  );

  // The first definition of a reference label is the one that renders.
  const refs = (first: string, second: string) =>
    lifeDraft(
      () =>
        `${build(allOk)}\n![A made-up description][dup]\n\n[dup]: ${first}\n[dup]: ${second}\n`
    );
  const firstGood = refs(CLOUD("dup"), "/work/elsewhere.png");
  const goodRun = npm(firstGood, "preflight", [LIFE, "--dry-run"]);
  expect(goodRun.status, goodRun.output).toBe(0);
  const firstBad = refs("/work/elsewhere.png", CLOUD("dup"));
  const badRun = npm(firstBad, "preflight", [LIFE, "--dry-run"]);
  expect(badRun.status).not.toBe(0);
  expect(badRun.output).toContain(
    "image-source: Markdown image source is a local file"
  );

  // An image the site cannot render is refused with its own rule, not passed.
  const local = lifeDraft(() =>
    build(allOk).replace(CLOUD("inline"), "/work/fixture-project/shot.png")
  );
  const refused = npm(local, "preflight", [LIFE, "--dry-run"]);
  expect(refused.status).not.toBe(0);
  expect(refused.output).toContain(
    ": image-source: Markdown image source is a local file"
  );
  expect(buildRan(local)).toBe(false);
  const remote = lifeDraft(() =>
    build(allOk).replace(CLOUD("inline"), "https://images.example.test/a.png")
  );
  const other = npm(remote, "preflight", [LIFE, "--dry-run"]);
  expect(other.status).not.toBe(0);
  expect(other.output).toContain(
    ": image-source: Markdown image source cannot be verified"
  );
});

// ---------------------------------------------------------------------------
// AC5: dirty images.

test("dirty images fail", async ({}, testInfo) => {
  chromiumOnly(testInfo, 240);
  const dirtyPng = pngWithChunk(
    fixture("case-shot.png"),
    pngChunk("tEXt", Buffer.from("Comment\0made-up note", "latin1"))
  );
  const dirtyJpeg = jpegWithSegment(fixture("lantern.jpg"), exifGpsSegment());
  const shot = "public/work/fixture-project/shot.png";

  // A dirty image referenced from elsewhere in public/, in every image form.
  for (const form of FORMS) {
    const c = workDraft((t) =>
      t.replace(
        /!\[The sign-up form[^\n]*\n/,
        `Form: ${form.name}.\n\n${form.make("/work/fixture-project/shot.png", "A made-up description")}\n`
      )
    );
    c.t.write(shot, dirtyPng);
    const run = npm(c, "preflight", [WORK, "--dry-run"]);
    expect(run.status, form.name).not.toBe(0);
    const text = readFileSync(path.join(c.dir, postFile(WORK)), "utf8");
    const line = lineOf(text, `Form: ${form.name}.`) + 2;
    expect(run.output, form.name).toContain(`post:${line}: image-metadata:`);
    expect(buildRan(c), form.name).toBe(false);
  }

  // An unlisted image under public/blog/<slug>/: dirty or clean, it is not published.
  const stray = workDraft();
  stray.t.write(`public/blog/${WORK}/stray.jpg`, dirtyJpeg);
  const second = npm(stray, "preflight", [WORK, "--dry-run"]);
  expect(second.status).not.toBe(0);
  expect(second.output).toContain(`photo-1:0: image-metadata:`);
  expect(second.output).toContain(`photo-1:0: staging:`);
  expect(second.output).not.toContain(shot);
  expect(buildRan(stray)).toBe(false);
  const clean = workDraft();
  clean.t.write(`public/blog/${WORK}/stray.jpg`, fixture("lantern.jpg"));
  const third = npm(clean, "preflight", [WORK, "--dry-run"]);
  expect(third.status).not.toBe(0);
  expect(third.output).not.toContain("image-metadata");
  expect(third.output).toContain(`photo-1:0: staging:`);

  // The manifest authorises only this post's .webp variants, and every one must exist.
  const listsText = lifeDraft();
  const listed = path.join(listsText.dir, `public/blog/${LIFE}/photos.json`);
  const doc = JSON.parse(readFileSync(listed, "utf8")) as {
    photos: Record<
      string,
      { variants: { src: string; width: number; height: number }[] }
    >;
  };
  doc.photos.lantern.variants.push({
    src: `/blog/${LIFE}/notes.txt`,
    width: 10,
    height: 10,
  });
  listsText.t.write(`public/blog/${LIFE}/photos.json`, JSON.stringify(doc));
  listsText.t.write(`public/blog/${LIFE}/notes.txt`, "an unrelated note\n");
  const unrelated = npm(listsText, "preflight", [LIFE, "--dry-run"]);
  expect(unrelated.status).not.toBe(0);
  expect(unrelated.output).toContain(
    "manifest:0: staging: a variant in photos.json is not a .webp in this post's folder"
  );
  const missing = lifeDraft();
  rmSync(path.join(missing.dir, `public/blog/${LIFE}/lantern-800.webp`));
  const gone = npm(missing, "preflight", [LIFE, "--dry-run"]);
  expect(gone.status).not.toBe(0);
  expect(gone.output).toContain(
    "manifest:0: staging: a variant listed in photos.json is missing from the folder"
  );
  expect(buildRan(missing)).toBe(false);

  // A listed variant that is dirty fails; a clean one passes (the life flow).
  const life = lifeDraft();
  const folder = `public/blog/${LIFE}`;
  const variant = `${folder}/lantern-800.webp`;
  const good = readFileSync(path.join(life.dir, variant));
  life.t.write(variant, Buffer.concat([good, Buffer.from("Exif\0\0made-up")]));
  const dirty = npm(life, "preflight", [LIFE, "--dry-run"]);
  expect(dirty.status).not.toBe(0);
  expect(dirty.output).toContain("photo-2:0: image-metadata:");
  life.t.write(variant, good);
  const restored = npm(life, "preflight", [LIFE, "--dry-run"]);
  expect(restored.status, restored.output).toBe(0);
});

// ---------------------------------------------------------------------------
// AC6: frontmatter.

test("bad category fails", async ({}, testInfo) => {
  chromiumOnly(testInfo);
  const cases: {
    label: string;
    field: string;
    mutate: (t: string) => string;
    extra?: string;
  }[] = [
    {
      label: "category blog",
      field: "category",
      mutate: (t) => t.replace('category: "work"', 'category: "blog"'),
      extra: "allowed: work, life",
    },
    {
      label: "invalid date",
      field: "date",
      mutate: (t) => t.replace('date: "2026-04-02"', 'date: "2026-02-30"'),
    },
    {
      label: "unknown projectSlug",
      field: "projectSlug",
      mutate: (t) =>
        t.replace(
          'projectSlug: "fixture-project"',
          'projectSlug: "no-such-project"'
        ),
    },
  ];
  for (const item of cases) {
    const c = workDraft(item.mutate);
    const run = npm(c, "preflight", [WORK]);
    expect(run.status, item.label).not.toBe(0);
    const lines = run.output
      .split("\n")
      .filter((l) => l.includes(": frontmatter: "));
    expect(lines.length, `${item.label}: ${run.output}`).toBe(1);
    expect(lines[0], item.label).toContain(`post:`);
    expect(lines[0], item.label).toContain(`: frontmatter: ${item.field}`);
    if (item.extra) expect(lines[0], item.label).toContain(item.extra);
    expect(buildRan(c), item.label).toBe(false);
  }
  // The checks follow the shared schema: allow a category in the checkout's copy.
  const noteDraft = (t: string) =>
    t.replace('category: "work"', 'category: "note"');
  const strict = workDraft(noteDraft);
  expect(npm(strict, "preflight", [WORK, "--dry-run"]).status).not.toBe(0);
  const loose = workDraft(noteDraft);
  const schema = readFileSync(
    path.join(loose.dir, "lib/posts-schema.ts"),
    "utf8"
  );
  expect(schema).toContain('["work", "life"] as const');
  loose.t.write(
    "lib/posts-schema.ts",
    schema.replace(
      '["work", "life"] as const',
      '["work", "life", "note"] as const'
    )
  );
  const allowed = npm(loose, "preflight", [WORK, "--dry-run"]);
  expect(allowed.status, allowed.output).toBe(0);
  // A life post with no cover.
  const noCover = lifeDraft((t) => t.replace(/cover:\n(  .*\n)+/, ""));
  const run = npm(noCover, "preflight", [LIFE]);
  expect(run.status).not.toBe(0);
  expect(run.output).toContain(`post:`);
  expect(run.output).toContain(
    "frontmatter: cover: is required on a life post"
  );
  expect(buildRan(noCover)).toBe(false);
  // Control: the unbroken post passes.
  const ok = npm(workDraft(), "preflight", [WORK, "--dry-run"]);
  expect(ok.status, ok.output).toBe(0);
});

// ---------------------------------------------------------------------------
// AC7: the build gate.

test("build gate", async ({}, testInfo) => {
  chromiumOnly(testInfo);
  // No override: `npm run build` runs, last, and its result passes through.
  const pass = workDraft();
  const passed = npm(pass, "preflight", [WORK, "--dry-run"], {
    PREFLIGHT_BUILD_CMD: undefined,
  });
  expect(passed.status, passed.output).toBe(0);
  const runs = readFileSync(path.join(pass.dir, "build-ran.txt"), "utf8");
  expect(runs).toBe("ran\n");
  const failing = workDraft();
  const failed = npm(failing, "preflight", [WORK, "--dry-run"], {
    PREFLIGHT_BUILD_CMD: undefined,
    FIXTURE_BUILD_EXIT: "7",
  });
  expect(failed.status).toBe(7);
  expect(failed.output).toContain("build step failed");
  // A failed build on a non-dry run stops every hand-off action.
  const handed = workDraft();
  const handHead = handed.t.git(["rev-parse", "HEAD"]);
  const stop = npm(handed, "preflight", [WORK], { FIXTURE_BUILD_EXIT: "7" });
  expect(stop.status).toBe(7);
  expect(buildRan(handed)).toBe(true);
  expect(handed.t.git(["rev-parse", "HEAD"])).toBe(handHead);
  expect(branches(handed)).toBe("main");
  expect(handed.t.git(["diff", "--cached", "--name-only"]).trim()).toBe("");
  expect(remoteRefs(handed)).toBe("");
  expect(ghCalls(handed)).toBe("");
  // An earlier validation failure keeps the build from running.
  const early = workDraft((t) =>
    t.replace('category: "work"', 'category: "blog"')
  );
  const stopped = npm(early, "preflight", [WORK, "--dry-run"], {
    PREFLIGHT_BUILD_CMD: undefined,
  });
  expect(stopped.status).not.toBe(0);
  expect(buildRan(early)).toBe(false);
  expect(stopped.output).toContain("the build was not run");
  // PREFLIGHT_BUILD_CMD replaces the command; a failing one is named.
  const override = workDraft();
  const custom = npm(override, "preflight", [WORK, "--dry-run"], {
    PREFLIGHT_BUILD_CMD: "exit 3",
  });
  expect(custom.status).toBe(3);
  expect(custom.output).toContain("build step failed: exit 3 exited 3");
  expect(buildRan(override)).toBe(false);
});

// ---------------------------------------------------------------------------
// AC8: the private list, and made-up figures.

test("private list and figures", async ({}, testInfo) => {
  chromiumOnly(testInfo, 240);
  const LITERAL = "quillwick-annex";
  const plant = (t: string) =>
    `${t}\nWe met a friend at the Quillwick   Annex last week.\n`;
  const externalList = (c: Checkout) => {
    const file = path.join(c.root, "external-list.txt");
    writeFileSync(file, `# synthetic\n${LITERAL.replace("-", " ")}\n`);
    return file;
  };

  // The variable unset, the file missing, or the file inside the repo.
  const c = workDraft();
  const unset = npm(c, "preflight", [WORK, "--dry-run"], {
    PREFLIGHT_PRIVATE_LIST: undefined,
  });
  expect(unset.status).not.toBe(0);
  expect(unset.output).toContain("PREFLIGHT_PRIVATE_LIST is not set");
  expect(unset.output).toContain("Fix: set PREFLIGHT_PRIVATE_LIST");
  const gone = npm(c, "preflight", [WORK, "--dry-run"], {
    PREFLIGHT_PRIVATE_LIST: path.join(c.root, "no-such-list.txt"),
  });
  expect(gone.status).not.toBe(0);
  expect(gone.output).toContain("cannot be read");
  expect(gone.output).toContain("Fix:");
  c.t.write("inside-list.txt", "zz-no-such-literal\n");
  const inside = npm(c, "preflight", [WORK, "--dry-run"], {
    PREFLIGHT_PRIVATE_LIST: path.join(c.dir, "inside-list.txt"),
  });
  expect(inside.status).not.toBe(0);
  expect(inside.output).toContain("outside the repository");
  expect(inside.output).toContain("Fix:");
  for (const run of [unset, gone, inside])
    expect(run.output).not.toContain(
      "--no-private-list: the private list check was SKIPPED"
    );
  expect(buildRan(c)).toBe(false);

  // A literal from the external list fails; the same post passes without the list.
  const leaky = workDraft(plant);
  const list = externalList(leaky);
  const text = readFileSync(path.join(leaky.dir, postFile(WORK)), "utf8");
  const line = lineOf(text, "Quillwick");
  const hit = npm(leaky, "preflight", [WORK, "--dry-run"], {
    PREFLIGHT_PRIVATE_LIST: list,
  });
  expect(hit.status).not.toBe(0);
  expect(hit.output).toContain(
    `post:${line}: private-list: matches a private list entry on line 2`
  );
  expect(hit.output.toLowerCase()).not.toContain("annex");
  expect(buildRan(leaky)).toBe(false);
  const skipped = npm(
    leaky,
    "preflight",
    [WORK, "--dry-run", "--no-private-list"],
    {
      PREFLIGHT_PRIVATE_LIST: undefined,
    }
  );
  expect(skipped.status, skipped.output).toBe(0);
  expect(skipped.output).toContain(
    "--no-private-list: the private list check was SKIPPED"
  );

  // CI mode is check only: it never branches, commits, pushes or opens a pull request,
  // with or without a private-list hit, and never touches the index.
  for (const draft of [workDraft(), workDraft(plant)]) {
    const headBefore = draft.t.git(["rev-parse", "HEAD"]);
    const ci = npm(draft, "preflight", [WORK, "--no-private-list"], {
      PREFLIGHT_PRIVATE_LIST: undefined,
    });
    expect(ci.output).not.toContain(PR_URL);
    expect(draft.t.git(["rev-parse", "HEAD"])).toBe(headBefore);
    expect(branches(draft)).toBe("main");
    expect(draft.t.git(["diff", "--cached", "--name-only"]).trim()).toBe("");
    expect(remoteRefs(draft)).toBe("");
    expect(ghCalls(draft)).toBe("");
  }
  const checkOnly = workDraft();
  const ciRun = npm(checkOnly, "preflight", [WORK, "--no-private-list"], {
    PREFLIGHT_PRIVATE_LIST: undefined,
  });
  expect(ciRun.status, ciRun.output).toBe(0);
  expect(ciRun.output).toContain("check only: no hand-off");

  // No diagnostic repeats a private literal, whichever validator finds it.
  const secretList = (c: Checkout) => {
    const file = path.join(c.root, "secret-list.txt");
    writeFileSync(file, "# synthetic\nquillwick-annex\nquillwíck-ünnex\n");
    return file;
  };
  const echo = workDraft((t) =>
    t
      .replace(
        'projectSlug: "fixture-project"',
        'projectSlug: "quillwick-annex"'
      )
      .replace("![The sign-up form", "![TODO quillwick-annex")
      .replace(CLOUD_URL_RE, "https://quillwick-annex.example.test/a.png")
  );
  const echoed = npm(echo, "preflight", [WORK, "--dry-run"], {
    PREFLIGHT_PRIVATE_LIST: secretList(echo),
  });
  expect(echoed.status).not.toBe(0);
  expect(echoed.output).toContain("projectSlug: names no project");
  expect(echoed.output).toContain("private-list:");
  expect(echoed.output.toLowerCase()).not.toContain("quillwick");
  const yaml = workDraft((t) =>
    t.replace('title: "', 'title: [quillwick-annex\ntitle: "')
  );
  const broken = npm(yaml, "preflight", [WORK, "--dry-run"], {
    PREFLIGHT_PRIVATE_LIST: secretList(yaml),
  });
  expect(broken.status).not.toBe(0);
  expect(broken.output).toContain("frontmatter:");
  expect(broken.output.toLowerCase()).not.toContain("quillwick");

  // A private slug, a private chunk name in an image and a failing child command are never echoed.
  const slugRun = npm(
    workDraft(),
    "preflight",
    ["quillwick-annex", "--dry-run"],
    {
      PREFLIGHT_PRIVATE_LIST: secretList(echo),
    }
  );
  expect(slugRun.status).not.toBe(0);
  expect(slugRun.output).toContain(
    "post:1: file-access: the post file does not exist"
  );
  expect(slugRun.output.toLowerCase()).not.toContain("quillwick");
  const noList = npm(
    workDraft(),
    "preflight",
    ["quillwick-annex", "--dry-run"],
    {
      PREFLIGHT_PRIVATE_LIST: undefined,
    }
  );
  expect(noList.output).toContain("post:0: private-list:");
  expect(noList.output.toLowerCase()).not.toContain("quillwick");
  const chunk = workDraft((t) =>
    t.replace(CLOUD_URL_RE, "/work/fixture-project/shot.png")
  );
  chunk.t.write(
    "public/work/fixture-project/shot.png",
    pngWithChunk(
      fixture("case-shot.png"),
      pngChunk("qwkx", Buffer.from("made-up", "latin1"))
    )
  );
  const chunkList = path.join(chunk.root, "chunk-list.txt");
  writeFileSync(chunkList, "# synthetic\nqwkx\n");
  const chunkRun = npm(chunk, "preflight", [WORK, "--dry-run"], {
    PREFLIGHT_PRIVATE_LIST: chunkList,
  });
  expect(chunkRun.status).not.toBe(0);
  expect(chunkRun.output).toContain("image-metadata:");
  expect(chunkRun.output.toLowerCase()).not.toContain("qwkx");

  // A literal in a file name, in a listed file's bytes, or in UTF-8 text inside a binary.
  const names = workDraft();
  names.t.write(`public/blog/${WORK}/quillwick-annex.bin`, Buffer.from("x"));
  names.t.write(
    `public/blog/${WORK}/other.bin`,
    Buffer.concat([
      Buffer.from([0, 1, 2]),
      Buffer.from("quillwíck-ünnex", "utf8"),
    ])
  );
  const found = npm(names, "preflight", [WORK, "--dry-run"], {
    PREFLIGHT_PRIVATE_LIST: secretList(names),
  });
  expect(found.status).not.toBe(0);
  expect(found.output).toContain(
    "photo-2:0: private-list: the file name matches a private list entry on line 2"
  );
  expect(found.output).toContain(
    "photo-1:0: private-list: matches a private list entry on line 3"
  );
  expect(found.output.toLowerCase()).not.toContain("quillwick");
  expect(found.output.toLowerCase()).not.toContain("ünnex");

  const clean = workDraft();
  const cleanList = externalList(clean);
  const passes = npm(clean, "preflight", [WORK, "--dry-run"], {
    PREFLIGHT_PRIVATE_LIST: cleanList,
  });
  expect(passes.status, passes.output).toBe(0);
  expect(passes.output).not.toContain("SKIPPED");

  // Currency: fails in both modes unless madeUpFigures is true.
  const amounts = [
    "We paid $12.50 for it.",
    "It cost ₱1,200 in total.",
    "About 300 pesos each.",
    "Roughly USD 40 a night.",
    "A room was CHF 50 a night.",
    "It was 50 pounds each.",
    "We saw EUR  75 on the sign.",
    "The total was EUR 1.200,50 in the end.",
    "It cost 24 € at the door.",
    "About 500 RUB each.",
    "Nearly 12.5 million dollars in all.",
    "We saw US$ 24 on the board.",
  ];
  const modes = [[], ["--no-private-list"]];
  for (const amount of amounts)
    for (const flags of modes) {
      const env = flags.length ? { PREFLIGHT_PRIVATE_LIST: undefined } : {};
      const label = `${amount} ${flags.join(" ")}`;
      const fig = workDraft((t) => `${t}\n${amount}\n`);
      const figLine = lineOf(
        readFileSync(path.join(fig.dir, postFile(WORK)), "utf8"),
        amount
      );
      const run = npm(fig, "preflight", [WORK, "--dry-run", ...flags], env);
      expect(run.status, label).not.toBe(0);
      expect(run.output, label).toContain(`post:${figLine}: currency:`);
      const explicit = workDraft(
        (t) =>
          `${t.replace('author: "Seth"', 'author: "Seth"\nmadeUpFigures: false')}\n${amount}\n`
      );
      const no = npm(explicit, "preflight", [WORK, "--dry-run", ...flags], env);
      expect(no.status, `${label} (false)`).not.toBe(0);
      const yes = workDraft(
        (t) =>
          `${t.replace('author: "Seth"', 'author: "Seth"\nmadeUpFigures: true')}\n${amount}\n`
      );
      const ok = npm(yes, "preflight", [WORK, "--dry-run", ...flags], env);
      expect(ok.status, `${label}: ${ok.output}`).toBe(0);
      expect(ok.output, label).toContain("made-up figure on line");
    }

  // The detector lists every amount completely, repeats included.
  const listed = findAmounts(
    "EUR 1.200,50 then EUR 1.200,50 and CHF 50, 50 pounds, USD  40, $12.50, 300 pesos, ₱1,200, 24 €, 500 RUB, 12.5 million dollars, US$ 24."
  ).map((a) => a.text);
  expect(listed).toEqual([
    "EUR 1.200,50",
    "EUR 1.200,50",
    "CHF 50",
    "50 pounds",
    "USD  40",
    "$12.50",
    "300 pesos",
    "₱1,200",
    "24 €",
    "500 RUB",
    "12.5 million dollars",
    "US$ 24",
  ]);
});

// ---------------------------------------------------------------------------
// AC9: the hand-off.

test("hand-off never merges", async ({}, testInfo) => {
  chromiumOnly(testInfo, 240);
  const withBin = (c: Checkout) => ({
    PATH: `${c.bin}:${process.env.PATH ?? ""}`,
  });

  // The documented hand-off holds no merge command.
  const handOff = section(skill(), "5. Hand-off");
  const script = read("scripts/post-preflight.ts");
  const MERGE = /gh pr merge|git merge|--auto\b|--admin|--squash|--merge\b/;
  expect(handOff).not.toMatch(MERGE);
  expect(script).not.toMatch(MERGE);
  expect(skill()).not.toMatch(MERGE);
  expect(handOff).toContain("seth/post-<slug>");
  expect(handOff).toContain("gh pr create");
  expect(handOff).toMatch(/never merges/i);

  // A life post with made-up figures, handed off for real (against a local remote).
  const life = lifeDraft((t) =>
    t
      .replace('author: "Seth"', 'author: "Seth"\nmadeUpFigures: true')
      .concat(
        "\nWe paid $4.50 for the lantern, then $4.50 again, and EUR 1.200,50.\n"
      )
  );
  life.t.git(["push", "-q", "origin", "main"]);
  const before = commits(life);
  const run = npm(life, "preflight", [LIFE], withBin(life));
  expect(run.status, run.output).toBe(0);
  // The owner is given the pull request link gh printed.
  expect(run.output).toContain(`pull request: ${PR_URL}`);
  const branch = `seth/post-${LIFE}`;
  expect(life.t.git(["branch", "--show-current"]).trim()).toBe(branch);
  expect(Number(commits(life))).toBe(Number(before) + 1);
  const subject = life.t.git(["log", "-1", "--format=%s"]).trim();
  expect(subject).toBe(`add the ${LIFE} post`);
  expect(subject).toBe(subject.toLowerCase());
  const message = life.t.git(["log", "-1", "--format=%B"]).trim();
  expect(message).toBe(subject);
  expect(message).not.toMatch(/co-authored|claude|generated with|session/i);
  const files = life.t
    .git(["show", "--name-only", "--format=", "HEAD"])
    .trim()
    .split("\n")
    .sort();
  expect(files).toEqual([
    `content/blog/${LIFE}.mdx`,
    `public/blog/${LIFE}/lantern-1600.webp`,
    `public/blog/${LIFE}/lantern-800.webp`,
    `public/blog/${LIFE}/photos.json`,
  ]);
  expect(life.t.git(["status", "--porcelain"]).includes("lantern.jpg")).toBe(
    false
  );
  const pushed = spawnSync(
    "git",
    ["--git-dir", life.remote, "rev-parse", `refs/heads/${branch}`],
    { encoding: "utf8" }
  );
  expect(pushed.stdout.trim()).toBe(life.t.git(["rev-parse", "HEAD"]).trim());
  const calls = ghCalls(life).trim().split("\n");
  expect(calls.length).toBe(1);
  expect(calls[0]).toMatch(
    /^pr create --title add the lantern-walk post --body-file -$/
  );
  expect(ghCalls(life)).not.toMatch(/merge/);
  // What git was asked to do: exact paths, an explicit fetch, a one-branch push.
  const gcalls = gitCalls(life);
  const add = gcalls.find((l) => / add -- /.test(l)) ?? "";
  expect(add.split(" add -- ")[1]?.split(" ").sort()).toEqual(files);
  const fetchCall = gcalls.find((l) => / fetch /.test(l)) ?? "";
  expect(fetchCall).toContain("--no-tags");
  expect(fetchCall).toContain("refs/heads/main");
  const pushCall = gcalls.find((l) => / push /.test(l)) ?? "";
  expect(pushCall).toContain("push.followTags=false");
  expect(pushCall).toContain("--no-follow-tags");
  expect(pushCall).toContain(`refs/heads/${branch}:refs/heads/${branch}`);
  expect(pushCall).not.toMatch(/--force|--mirror| -f /);
  const body = readFileSync(path.join(life.bin, "gh-body.txt"), "utf8");
  expect(body).toContain("for your read");
  expect(body).toContain("Made-up figures");
  const amountLine = lineOf(
    readFileSync(path.join(life.dir, postFile(LIFE)), "utf8"),
    "We paid $4.50"
  );
  expect(body).toContain(`- line ${amountLine}: $4.50`);
  expect(body).toContain("EUR 1.200,50");
  expect(body.match(/\$4\.50/g)?.length).toBe(2);
  expect(body).not.toMatch(/merge[ds]? (it|this)\b/i);

  // A work post with no figures: no photo folder, no figures section.
  const work = workDraft();
  const workRun = npm(work, "preflight", [WORK], withBin(work));
  expect(workRun.status, workRun.output).toBe(0);
  const workFiles = work.t
    .git(["show", "--name-only", "--format=", "HEAD"])
    .trim();
  expect(workFiles).toBe(`content/blog/${WORK}.mdx`);
  const workBody = readFileSync(path.join(work.bin, "gh-body.txt"), "utf8");
  expect(workBody).not.toContain("Made-up figures");

  // Refusals leave nothing behind: another change already staged, or the branch exists.
  const staged = workDraft();
  staged.t.git(["push", "-q", "origin", "main"]);
  staged.t.write("notes.txt", "unrelated\n");
  staged.t.git(["add", "notes.txt"]);
  const refused = npm(staged, "preflight", [WORK], withBin(staged));
  expect(refused.status).not.toBe(0);
  expect(refused.output).toContain("tracked files are changed or staged");
  expect(branches(staged)).toBe("main");
  expect(ghCalls(staged)).toBe("");
  expect(remoteRefs(staged)).not.toContain("seth/post-");

  // The branch starts from origin/main, not from whatever is checked out: an
  // unrelated local commit is never carried into the pull request.
  const local = workDraft();
  local.t.git(["push", "-q", "origin", "main"]);
  local.t.write("local-only.txt", "not for the post\n");
  local.t.git(["add", "local-only.txt"]);
  local.t.git(["commit", "-q", "-m", "an unrelated local commit"]);
  const carried = npm(local, "preflight", [WORK], withBin(local));
  expect(carried.status, carried.output).toBe(0);
  expect(local.t.git(["rev-list", "--count", "origin/main..HEAD"]).trim()).toBe(
    "1"
  );
  expect(
    local.t.git(["diff", "--name-only", "origin/main", "HEAD"]).trim()
  ).toBe(`content/blog/${WORK}.mdx`);
  expect(local.t.git(["ls-tree", "-r", "--name-only", "HEAD"])).not.toContain(
    "local-only.txt"
  );

  // An extra file in the post's photo folder blocks the hand-off; nothing is staged.
  const extra = lifeDraft();
  extra.t.git(["push", "-q", "origin", "main"]);
  extra.t.write(`public/blog/${LIFE}/notes.txt`, "an unrelated note\n");
  const blocked = npm(extra, "preflight", [LIFE], withBin(extra));
  expect(blocked.status).not.toBe(0);
  expect(blocked.output).toContain("photo-3:0: staging:");
  expect(branches(extra)).toBe("main");
  expect(ghCalls(extra)).toBe("");
  expect(remoteRefs(extra)).not.toContain("seth/post-");

  // A divergent branch of that name on origin is refused, and never overwritten.
  const diverged = workDraft();
  diverged.t.git(["push", "-q", "origin", "main"]);
  diverged.t.git(["push", "-q", "origin", `main:refs/heads/seth/post-${WORK}`]);
  const tip = remoteRefs(diverged);
  const clash = npm(diverged, "preflight", [WORK], withBin(diverged));
  expect(clash.status).not.toBe(0);
  expect(clash.output).toContain("already exists on origin");
  expect(remoteRefs(diverged)).toBe(tip);
  expect(branches(diverged)).toBe("main");
  expect(ghCalls(diverged)).toBe("");
  // A build that rewrites the draft after it was validated stops the hand-off.
  const rewrite = workDraft();
  rewrite.t.write(
    "build-rewrite.js",
    `require("fs").appendFileSync("content/blog/${WORK}.mdx", "\\nAdded by the build.\\n");\n`
  );
  const rewritten = npm(rewrite, "preflight", [WORK], {
    ...withBin(rewrite),
    PREFLIGHT_BUILD_CMD: "node build-rewrite.js",
  });
  expect(rewritten.status).not.toBe(0);
  expect(rewritten.output).toContain("changed after it was validated");
  expect(branches(rewrite)).toBe("main");
  expect(remoteRefs(rewrite)).toBe("");
  expect(ghCalls(rewrite)).toBe("");

  // A stale tracking ref, a narrow fetch mapping and followTags change nothing:
  // the commit's only parent is the fetched tip, and no tag is pushed.
  const stale = workDraft();
  const oldTip = stale.t.git(["rev-parse", "HEAD"]).trim();
  stale.t.write("newer.txt", "newer\n");
  stale.t.git(["add", "newer.txt"]);
  stale.t.git(["commit", "-q", "-m", "a newer commit on origin"]);
  const newTip = stale.t.git(["rev-parse", "HEAD"]).trim();
  stale.t.git(["push", "-q", "origin", "main"]);
  stale.t.git(["reset", "-q", "--hard", oldTip]);
  stale.t.git(["update-ref", "refs/remotes/origin/main", oldTip]);
  stale.t.git([
    "config",
    "remote.origin.fetch",
    "+refs/heads/other:refs/remotes/origin/other",
  ]);
  stale.t.git(["config", "push.followTags", "true"]);
  stale.t.git(["tag", "-a", "v1", "-m", "a local tag"]);
  const fresh = npm(stale, "preflight", [WORK], withBin(stale));
  expect(fresh.status, fresh.output).toBe(0);
  expect(
    stale.t
      .git(["rev-list", "--parents", "-n", "1", "HEAD"])
      .trim()
      .split(" ")[1]
  ).toBe(newTip);
  expect(
    spawnSync("git", ["--git-dir", stale.remote, "for-each-ref", "refs/tags"], {
      encoding: "utf8",
    }).stdout.trim()
  ).toBe("");
  expect(remoteRefs(stale)).toContain(`refs/heads/seth/post-${WORK}`);

  // A commit whose bytes are not the validated bytes (a clean filter here) is refused before the push.
  const filtered = workDraft();
  filtered.t.write(".gitattributes", "content/blog/*.mdx filter=mut\n");
  filtered.t.git(["add", ".gitattributes"]);
  filtered.t.git(["commit", "-q", "-m", "add a filter"]);
  filtered.t.git(["push", "-q", "origin", "main"]);
  filtered.t.git(["config", "filter.mut.clean", "sed s/ticket/tick3t/"]);
  const changed = npm(filtered, "preflight", [WORK], withBin(filtered));
  expect(changed.status).not.toBe(0);
  expect(changed.output).toContain("differ from the validated files");
  expect(remoteRefs(filtered)).toBe("");
  expect(branches(filtered)).toBe("main");
  expect(ghCalls(filtered)).toBe("");

  // A commit that carries more than the validated files (a hook adds one) is refused before the push.
  const hooked = workDraft();
  const hooks = path.join(hooked.root, "hooks");
  mkdirSync(hooks);
  hooked.t.git(["config", "core.hooksPath", hooks]);
  writeFileSync(
    path.join(hooks, "pre-commit"),
    "#!/bin/sh\necho extra > hook-extra.txt\ngit add hook-extra.txt\n",
    { mode: 0o755 }
  );
  const extraRun = npm(hooked, "preflight", [WORK], withBin(hooked));
  expect(extraRun.status).not.toBe(0);
  expect(extraRun.output).toContain(
    "the commit differs from the validated files"
  );
  expect(remoteRefs(hooked)).toBe("");
  expect(branches(hooked)).toBe("main");
  expect(ghCalls(hooked)).toBe("");

  // A failing git command is reported without its own output or paths.
  const broken = workDraft();
  broken.t.git([
    "remote",
    "set-url",
    "origin",
    path.join(broken.root, "quillwick-annex.git"),
  ]);
  const fetchFail = npm(broken, "preflight", [WORK], withBin(broken));
  expect(fetchFail.status).not.toBe(0);
  expect(fetchFail.output).toContain("origin main could not be fetched");
  expect(fetchFail.output.toLowerCase()).not.toContain("quillwick");
  expect(ghCalls(broken)).toBe("");
  expect(read("scripts/post-preflight.ts")).not.toMatch(
    /--force|--force-with-lease|push[^\n]*\s-f\b/
  );
  const taken = workDraft();
  taken.t.git(["branch", `seth/post-${WORK}`]);
  const exists = npm(taken, "preflight", [WORK], withBin(taken));
  expect(exists.status).not.toBe(0);
  expect(exists.output).toContain("already exists");
  expect(ghCalls(taken)).toBe("");
  expect(remoteRefs(taken)).toBe("");
});

// ---------------------------------------------------------------------------
// AC10: scope.

/** Files a PRV-17 diff may touch; a trailing slash is a directory. */
const WHOLE = [
  `${SKILL_DIR}/`,
  "scripts/post-preflight.ts",
  "package.json",
  SPEC_FILE,
  TICKET,
];
const inList = (file: string, list: string[]) =>
  list.some((s) => (s.endsWith("/") ? file.startsWith(s) : file === s));

/** What is outside the boundary: `e2e/fixtures/` may gain files, never change one. */
function outsideScope(changes: { status: string; file: string }[]) {
  return changes
    .filter(
      ({ status, file }) =>
        !inList(file, WHOLE) &&
        !(status === "A" && file.startsWith("e2e/fixtures/"))
    )
    .map(({ file }) => file);
}

const changesOf = (base: string, head: string) =>
  git(["diff", "--name-status", "--no-renames", base, head])
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [status, file] = line.split("\t");
      return { status, file };
    });

function ownPr(): { range: PrRange } | { skip: string } {
  const range = prRange();
  if (!range) return { skip: NO_PR };
  const has = spawnSync(
    "git",
    ["cat-file", "-e", `${range.base}:${SPEC_FILE}`],
    { cwd: ROOT }
  );
  if (has.status === 0)
    return { skip: `${range.base} already holds ${SPEC_FILE}` };
  return { range };
}

const showJson = <T>(commit: string, file: string): T =>
  JSON.parse(git(["show", `${commit}:${file}`])) as T;

const locationOf = (r: Response) =>
  (r.headers.get("location") ?? "").replace(/^https?:\/\/localhost:\d+/, "");

const BUILD_ENV = {
  NEXT_TELEMETRY_DISABLED: "1",
  RESEND_API_KEY: process.env.RESEND_API_KEY ?? "dummy-key-for-build",
};

function temp(label: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), `prv17-${label}-`));
  temps.push(dir);
  return dir;
}

/** `commit`'s tree with node_modules linked in. */
function exportCommit(commit: string, label: string): string {
  const dir = temp(label);
  const archive = spawnSync(
    "sh",
    ["-c", 'git archive "$SHA" | tar -x -C "$DIR"'],
    {
      cwd: ROOT,
      env: cleanEnv({ SHA: commit, DIR: dir }),
    }
  );
  if (archive.status !== 0) throw new Error(`cannot export ${commit}`);
  const src = path.join(ROOT, "node_modules");
  const dest = path.join(dir, "node_modules");
  if (spawnSync("cp", ["-al", src, dest]).status !== 0) {
    rmSync(dest, { recursive: true, force: true });
    cpSync(src, dest, { recursive: true });
  }
  return dir;
}

async function freePort(): Promise<number> {
  const first = 4900 + Math.floor(Math.random() * 100);
  for (let i = 0; i < 100; i++) {
    const port = 4900 + ((first - 4900 + i) % 100);
    const free = await new Promise<boolean>((resolve) => {
      const probe = createServer();
      probe.once("error", () => resolve(false));
      probe.listen(port, () => probe.close(() => resolve(true)));
    });
    if (free) return port;
  }
  throw new Error("no free port in 4900-4999");
}

/** `next start` for a built `dir`, in its own process group. */
async function start(dir: string): Promise<{ url: string; stop: () => void }> {
  const port = await freePort();
  const server = spawn(
    path.join(dir, "node_modules/.bin/next"),
    ["start", "-p", String(port)],
    {
      cwd: dir,
      env: cleanEnv(BUILD_ENV),
      stdio: "ignore",
      detached: true,
    }
  );
  servers.push(server);
  const stop = () => {
    if (server.pid)
      try {
        process.kill(-server.pid);
      } catch {
        // already gone
      }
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
      throw new Error(`${dir} did not start`);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return { url, stop };
}

/** The header's and footer's links, in order. */
async function chromeLinks(browser: Browser, origin: string, route: string) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    baseURL: origin,
  });
  try {
    const page = await context.newPage();
    await stubVercelInsights(page);
    await page.goto(route, { waitUntil: "load" });
    await page.locator("header a[href]").first().waitFor({ state: "visible" });
    await page.locator("footer a[href]").first().waitFor({ state: "attached" });
    return await page.evaluate(() => {
      const list = (root: string) =>
        [
          ...document.querySelectorAll<HTMLAnchorElement>(`${root} a[href]`),
        ].map((a) => [
          (a.textContent ?? "").replace(/\s+/g, " ").trim(),
          a.getAttribute("href") ?? "",
        ]);
      return {
        header: list('[data-board-section="chrome/header"]'),
        footer: list('[data-board-section="chrome/footer"]'),
      };
    });
  } finally {
    await context.close();
  }
}

test("changes stay within PRV-17 scope", async ({
  browser,
  baseURL,
}, testInfo) => {
  chromiumOnly(testInfo, 1500);
  const own = ownPr();
  test.skip(
    "skip" in own,
    `${"skip" in own ? own.skip : ""}: PRV-17's scope is checked on its own PR.`
  );
  const { base: tip, head } = (own as { range: PrRange }).range;
  // The branch is compared with where it left its base, not with the base's tip.
  const base = git(["merge-base", tip, head]).trim();
  const changes = changesOf(base, head);
  expect(outsideScope(changes)).toEqual([]);
  // The ticket's own files are really changed.
  const files = changes.map((c) => c.file);
  expect(files).toContain("scripts/post-preflight.ts");
  expect(files).toContain(`${SKILL_DIR}/SKILL.md`);
  expect(files).toContain(`${SKILL_DIR}/voice-guide.md`);
  // Control: the boundary catches what it should.
  const control = outsideScope([
    { status: "M", file: "scripts/photos/cli.ts" },
    { status: "M", file: "e2e/fixtures/urls.json" },
    { status: "A", file: "e2e/fixtures/post-skill/new.jpg" },
    { status: "M", file: "app/globals.css" },
    { status: "A", file: "content/blog/welcome-2.mdx" },
    { status: "M", file: "docs/tickets/PRV-16.md" },
    { status: "M", file: "components/gallery/Gallery.tsx" },
    { status: "A", file: ".claude/skills/other/SKILL.md" },
    { status: "M", file: "scripts/post-preflight.ts" },
  ]);
  expect(control).toEqual([
    "scripts/photos/cli.ts",
    "e2e/fixtures/urls.json",
    "app/globals.css",
    "content/blog/welcome-2.mdx",
    "docs/tickets/PRV-16.md",
    "components/gallery/Gallery.tsx",
    ".claude/skills/other/SKILL.md",
  ]);

  // package.json changes only scripts.preflight.
  type Pkg = { scripts: Record<string, string> };
  const pkgBefore = showJson<Pkg>(base, "package.json");
  const pkgAfter = showJson<Pkg>(head, "package.json");
  expect(pkgAfter.scripts.preflight).toBe("tsx scripts/post-preflight.ts");
  expect(pkgBefore.scripts.preflight).toBeUndefined();
  const blank = (p: Pkg) => ({
    ...p,
    scripts: { ...p.scripts, preflight: "" },
  });
  expect(blank(pkgAfter)).toEqual(blank(pkgBefore));
  // Control: the comparison sees a change to any other value.
  const touched = { ...pkgAfter, version: "9.9.9" };
  expect(blank(touched)).not.toEqual(blank(pkgBefore));

  // urls.json is untouched; every URL at the base answers as it did.
  expect(git(["show", `${head}:e2e/fixtures/urls.json`])).toBe(
    git(["show", `${base}:e2e/fixtures/urls.json`])
  );
  const urls = showJson<{ urls: string[] }>(
    base,
    "e2e/fixtures/urls.json"
  ).urls;
  const dir = exportCommit(base, "base");
  const built = spawnSync("npm", ["run", "build"], {
    cwd: dir,
    encoding: "utf8",
    env: cleanEnv(BUILD_ENV),
    timeout: 540_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  expect(built.status, `${built.stdout}\n${built.stderr}`.slice(-2000)).toBe(0);
  const served = await start(dir);
  try {
    // A route that does not exist renders the 404 page, with the same navigation.
    let notFound = 0;
    for (const route of [...urls, "/no-such-page-prv17"]) {
      const [was, now] = await Promise.all([
        fetch(`${served.url}${route}`, { redirect: "manual" }),
        fetch(`${baseURL}${route}`, { redirect: "manual" }),
      ]);
      expect(now.status, route).toBe(was.status);
      expect(locationOf(now), route).toBe(locationOf(was));
      if (was.status === 308) {
        const [a, b] = await Promise.all([
          fetch(`${served.url}${locationOf(was)}`),
          fetch(`${baseURL}${locationOf(now)}`),
        ]);
        expect(b.status, `${route} leads to`).toBe(a.status);
        expect(b.status, `${route} leads to a page`).toBe(200);
      }
      // Every route that renders a page, a 404 or a redirect's final page included.
      const html = (was.headers.get("content-type") ?? "").includes(
        "text/html"
      );
      if (!route.startsWith("/api") && (html || was.status === 308)) {
        const a = await chromeLinks(browser, served.url, route);
        const b = await chromeLinks(browser, String(baseURL), route);
        expect(b, `${route}: shared navigation`).toEqual(a);
        if (was.status === 404) notFound++;
      }
    }
    expect(notFound, "a 404 page's navigation was compared").toBeGreaterThan(0);
  } finally {
    served.stop();
  }
});

// ---------------------------------------------------------------------------
// AC4, W7: the documented case-screenshot workflow, through the real renderer.

test("documented screenshot builds", async ({}, testInfo) => {
  chromiumOnly(testInfo, 900);
  const dir = exportCommit(git(["rev-parse", "HEAD"]).trim(), "shot");
  // The scripts under test, as they are in the working tree.
  for (const file of COPIED)
    copyFileSync(path.join(ROOT, file), path.join(dir, file));
  const shot = path.join(temp("originals"), "case-shot.png");
  writeFileSync(shot, fixture("case-shot.png"));
  const env = cleanEnv({
    ...BUILD_ENV,
    PREFLIGHT_PRIVATE_LIST: undefined,
    PREFLIGHT_BUILD_CMD: undefined,
  });
  const photos = spawnSync(
    "npm",
    ["run", "--silent", "photos", "--", WORK, shot],
    { cwd: dir, env, encoding: "utf8" }
  );
  expect(photos.status, `${photos.stdout}${photos.stderr}`).toBe(0);
  const manifest = JSON.parse(
    readFileSync(path.join(dir, "public/blog", WORK, "photos.json"), "utf8")
  ) as {
    photos: Record<
      string,
      { variants: { src: string; width: number; height: number }[] }
    >;
  };
  const widest = Object.values(manifest.photos)[0].variants.at(-1)!;
  writeFileSync(
    path.join(dir, postFile(WORK)),
    [
      "---",
      'title: "What we changed in the sign-up flow"',
      'description: "Notes from one ticket: we cut the sign-up form to three fields."',
      'date: "2026-04-02"',
      'author: "Seth"',
      'category: "work"',
      "---",
      "",
      "We cut the sign-up form from five fields to three.",
      "",
      "<Gallery>",
      `  <Photo src="${widest.src}" width="${widest.width}" height="${widest.height}" alt="A made-up sign-up form with three fields" caption="The shorter form" />`,
      "</Gallery>",
      "",
    ].join("\n")
  );
  // Pre-flight, with the real build as its last step.
  const run = spawnSync(
    "npm",
    [
      "run",
      "--silent",
      "preflight",
      "--",
      WORK,
      "--dry-run",
      "--no-private-list",
    ],
    {
      cwd: dir,
      env,
      encoding: "utf8",
      timeout: 600_000,
      maxBuffer: 64 * 1024 * 1024,
    }
  );
  expect(run.status, `${run.stdout}${run.stderr}`.slice(-2000)).toBe(0);
  expect(run.stdout).toContain("every check passed, build included");
  const served = await start(dir);
  try {
    const page = await fetch(`${served.url}/blog/${WORK}`);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain(widest.src);
    expect(html).toContain("A made-up sign-up form with three fields");
  } finally {
    served.stop();
  }
});

// ---------------------------------------------------------------------------
// STU-883: the preflight image list parses MDX as the site does (remark-gfm).

const BLOG_AT_BASE = "91bb4ac";

/** The images each blog post had at 91bb4ac, from the parser as it was then. */
const EXPECTED_BLOG_IMAGES: Record<string, unknown> = {
  "central-command-alerts.mdx": [],
  "central-command-homelab-integration.mdx": [],
  "central-command-security-hardening.mdx": [],
  "central-command.mdx": [
    {
      line: 94,
      src: "https://res.cloudinary.com/dg0t8ipwi/image/upload/v1781158931/Screenshot_2026-06-11_141905_coaujr.png",
      alt: "Central Command welcome page — One dashboard for everything you track, with Sign in with Google and a read-only demo",
      unclear: false,
      kind: "img",
    },
    {
      line: 103,
      src: "https://res.cloudinary.com/dg0t8ipwi/image/upload/v1781158931/Screenshot_2026-06-11_141927_cgbyln.png",
      alt: "Central Command read-only demo — weather, today's schedule, and a performance score",
      unclear: false,
      kind: "img",
    },
    {
      line: 112,
      src: "https://res.cloudinary.com/dg0t8ipwi/image/upload/v1781158932/Screenshot_2026-06-11_141936_jpop87.png",
      alt: "Central Command demo grid — calendar, tasks, health, gaming, rule-based insights, and news",
      unclear: false,
      kind: "img",
    },
  ],
  "coffee-and-cafes.mdx": [
    {
      line: 19,
      src: "/blog/coffee-and-cafes/coffee-01-1600.webp",
      alt: "Two iced lattes in bubble-shaped glasses printed UNIT 605 COFFEE on clay coasters",
      caption: "Unit 605 Coffee - San Juan, La Union",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 26,
      src: "/blog/coffee-and-cafes/coffee-02-1600.webp",
      alt: "My wife smiling at a round wooden table with iced coffee, curly fries and a sandwich, plants and etched glass behind her",
      caption: "A Slow Life Coffee - Rosario, La Union",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 33,
      src: "/blog/coffee-and-cafes/coffee-03-1600.webp",
      alt: "Me at the same cafe, sunglasses on my head, leaning on the table by the etched glass",
      caption: "A Slow Life Coffee - Rosario, La Union",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 40,
      src: "/blog/coffee-and-cafes/coffee-04-1600.webp",
      alt: "The two of us sitting on the concrete steps outside the cafe with our iced coffees",
      caption: "tnb coffee - Legazpi Village, Makati",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 47,
      src: "/blog/coffee-and-cafes/coffee-05-1600.webp",
      alt: "My wife in a cap with iced coffees, a burger, a katsu sandwich and pasta",
      caption: "Yardstick - Legazpi Village, Makati",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 54,
      src: "/blog/coffee-and-cafes/coffee-06-1600.webp",
      alt: "My wife with an iced matcha and a latte with latte art in front of her",
      caption: "Moai - Legazpi Village, Makati",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 61,
      src: "/blog/coffee-and-cafes/coffee-07-1600.webp",
      alt: "My wife with an iced latte and a small pastry on a wooden tray",
      caption: "Key Coffee - Glorietta, Makati",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 68,
      src: "/blog/coffee-and-cafes/coffee-08-1600.webp",
      alt: "Me at the same cafe, chin on my hand, with an espresso and a small chocolate cake on the wooden tray",
      caption: "Key Coffee - Glorietta, Makati",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 75,
      src: "/blog/coffee-and-cafes/coffee-09-1600.webp",
      alt: "My wife reading a book, with two iced lattes in front of her, one on a bubble coaster",
      caption: "Cafe Dalisay - Legazpi Village, Makati",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 82,
      src: "/blog/coffee-and-cafes/coffee-10-1600.webp",
      alt: "A selfie of the two of us in a cafe with old stone walls and an arched ceiling",
      caption: "Papakape - Fort Santiago, Intramuros",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 89,
      src: "/blog/coffee-and-cafes/coffee-11-1600.webp",
      alt: "My wife with two layered iced coffees, a croissant and an ensaymada",
      caption: "Anthology Coffee - Madrigal, Alabang",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 96,
      src: "/blog/coffee-and-cafes/coffee-12-1600.webp",
      alt: "Me holding a small cup, with an iced latte and a carafe on a red polka-dot tray",
      caption: "Couch Club - Kapitolyo, Pasig",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 103,
      src: "/blog/coffee-and-cafes/coffee-13-1600.webp",
      alt: "Me smiling with two iced lattes and toast under the Habagat Coffee signs",
      caption: "Habagat Coffee - Kapitolyo, Pasig",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 110,
      src: "/blog/coffee-and-cafes/coffee-14-1600.webp",
      alt: "My wife at an outdoor table with two iced coffees and a pepperoni pastry, the Grouphug sign behind her",
      caption: "Grouphug - Westgate, Alabang",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 117,
      src: "/blog/coffee-and-cafes/coffee-15-1600.webp",
      alt: "My wife sitting outside under the Muni Nook Cafe sign",
      caption: "Muni Nook Cafe - San Juan, La Union",
      unclear: false,
      kind: "Photo",
    },
  ],
  "coron-third-anniversary.mdx": [
    {
      line: 31,
      src: "/blog/coron-third-anniversary/37-1600.webp",
      alt: "An airport gate sign reading 5A beside a departure screen, with an airport bus outside the window",
      caption: "At the gate, Clark airport",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 38,
      src: "/blog/coron-third-anniversary/26-1600.webp",
      alt: "A pool deck with grey umbrellas and loungers beside a floating pier, with boats on a bay and green hills beyond",
      caption: "The pool deck and the floating pier",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 45,
      src: "/blog/coron-third-anniversary/34-1600.webp",
      alt: "My wife and I standing on a red mat on a wooden platform beside a turquoise lake with steep green cliffs, and a swimmer in a life vest at the left",
      caption: "At one of the lakes",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 52,
      src: "/blog/coron-third-anniversary/30-1600.webp",
      alt: "Two outrigger boats pulled up at the edge of a white sand beach, with a green island across the water",
      caption: "Boats at the beach",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 59,
      src: "/blog/coron-third-anniversary/31-1600.webp",
      alt: "A tall coconut palm leaning over a grassy shore, with a bamboo swing and a thatched hut at the left and a white sand beach beyond",
      caption: "Palms and a swing by the beach",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 66,
      src: "/blog/coron-third-anniversary/32-1600.webp",
      alt: "My wife and I on two bamboo swings under a red heart sign reading I Love Banana Island Resort, against a blue sky",
      caption: "On the Banana Island Resort swings",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 73,
      src: "/blog/coron-third-anniversary/35-1600.webp",
      alt: "A selfie of my wife and me at a wooden table under a thatched roof, with a white sand beach and blue water behind us",
      caption: "In a beach hut",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 80,
      src: "/blog/coron-third-anniversary/33-1600.webp",
      alt: "Four plates on a blue and white painted table, holding a grilled fish, a vegetable dish, shrimp and grilled meat, each with a cucumber garnish",
      caption: "The food on the table",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 87,
      src: "/blog/coron-third-anniversary/36-1600.webp",
      alt: "Two iced coffee drinks in tall glasses on a glass table, in front of a round wall sign reading Dayo",
      caption: "Iced coffees at Dayo",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 94,
      src: "/blog/coron-third-anniversary/27-1600.webp",
      alt: "The round yellow Epic Cafe sign on a wood-panelled wall above the counter, with takeaway cups in front",
      caption: "Epic Cafe",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 101,
      src: "/blog/coron-third-anniversary/28-1600.webp",
      alt: "A chalkboard reading Only in Coron and Tagbanua Coffee, above two glasses of iced black coffee",
      caption: "The Tagbanua coffee chalkboard at Epic",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 108,
      src: "/blog/coron-third-anniversary/29-1600.webp",
      alt: "Me smiling at a table in front of the Epic Cafe sign, with my hand on a glass with a straw",
      caption: "Me at Epic",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 115,
      src: "/blog/coron-third-anniversary/38-1600.webp",
      alt: "My wife smiling at a wooden cafe table and holding a camera, with trees and parked motorcycles outside the open front",
      caption: "My wife at Epic",
      unclear: false,
      kind: "Photo",
    },
  ],
  "first-marathon.mdx": [
    {
      line: 68,
      src: "/blog/first-marathon/img-7748-1600.webp",
      alt: "The Dream Village start arch at night, with runners gathering underneath it",
      caption: "The start line at night, runners already gathering",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 75,
      src: "/blog/first-marathon/img-6909-1600.webp",
      alt: "Selfie at night before the race: me and my wife smiling, with her personal trainer between us, and a crowd of runners behind",
      caption:
        "Me, my wife and my wife's personal trainer at the start. First marathon for all three of us",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 82,
      src: "/blog/first-marathon/img-6910-1600.webp",
      alt: "My wife and me posing before the start, her giving a thumbs up and me with my arm around her",
      caption: "Before the start, still fresh",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 89,
      src: "/blog/first-marathon/img-6912-1600.webp",
      alt: "My wife and me posing before the start, both giving a thumbs up",
      caption: "Thumbs up for the long night ahead",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 96,
      src: "/blog/first-marathon/img-7764-1600.webp",
      alt: "My wife and me running side by side along the road at night",
      caption: "Running side by side, in the dark",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 103,
      src: "/blog/first-marathon/img-7765-1600.webp",
      alt: "My wife and me running side by side in the rain at night, the road wet and shining",
      caption: "Then the rain showed up",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 110,
      src: "/blog/first-marathon/img-7766-1600.webp",
      alt: "My wife and me running side by side along a dark road, other runners behind us",
      caption: "Still side by side, one more stretch",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 117,
      src: "/blog/first-marathon/img-7839-1600.webp",
      alt: "My wife and me crossing the finish line hand in hand on the blue carpet, under a Garmin race clock reading 08:00:37",
      caption: "Crossing the finish line hand in hand",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 124,
      src: "/blog/first-marathon/img-7840-1600.webp",
      alt: "My wife bent over just after the finish, one hand braced on her leg and the other holding my hand, with me beside her and an out-of-focus runner in the foreground",
      caption: "Just after the finish, my wife catching her breath",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 131,
      src: "/blog/first-marathon/img-7752-1600.webp",
      alt: "Selfie in the rain after the finish, with my wife holding up her medal",
      caption: "Finisher selfie in the rain, my wife showing off her medal",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 138,
      src: "/blog/first-marathon/img-7759-1600.webp",
      alt: "Our two 42.2K finisher medals held side by side",
      caption: "Our two 42.2K finisher medals",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 145,
      src: "/blog/first-marathon/img-6914-1600.webp",
      alt: "My wife smiling as she sits in a cold-plunge tub",
      caption: "My wife enjoying the cold plunge afterwards",
      unclear: false,
      kind: "Photo",
    },
  ],
  "jev-audit-autonomy.mdx": [],
  "mamaw-run.mdx": [
    {
      line: 27,
      src: "/blog/mamaw-run/mamaw-1-1600.webp",
      alt: "A selfie of my wife and me in our Potato Head costumes in front of a blue arch reading BE at your BEST",
      caption: "Fresh potatoes, before the race",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 34,
      src: "/blog/mamaw-run/mamaw-2-1600.webp",
      alt: "My wife and me inside the Mamaw Run photo booth, with cartoon monsters around the frame",
      caption: "The photo booth got its two potatoes",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 41,
      src: "/blog/mamaw-run/mamaw-3-1600.webp",
      alt: "My wife and me holding hands on the grass before the start, with me giving a thumbs up",
      caption: "Holding hands before the start",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 48,
      src: "/blog/mamaw-run/mamaw-4-1600.webp",
      alt: "My wife and me running toward the camera with thumbs up, with towers behind us",
      caption: "Still smiling, thumbs up",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 55,
      src: "/blog/mamaw-run/mamaw-5-1600.webp",
      alt: "My wife running with her arms out wide and me beside her",
      caption: "My wife, arms out, flying",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 62,
      src: "/blog/mamaw-run/mamaw-6-1600.webp",
      alt: "My wife making peace signs with both hands and me giving a thumbs up, mid-race",
      caption: "Peace signs, mid-race",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 69,
      src: "/blog/mamaw-run/mamaw-7-1600.webp",
      alt: "My wife giving a thumbs up and me waving with both hands, in our Potato Head costumes on the road during the race",
      caption: "A thumbs up and a wave on the road",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 76,
      src: "/blog/mamaw-run/mamaw-8-1600.webp",
      alt: "Me bent over against a railing after the finish while a medical staffer helps with my cramp",
      caption: "The cramp caught up with me at the finish",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 83,
      src: "/blog/mamaw-run/mamaw-9-1600.webp",
      alt: "Me sitting in the medical aid tent with my medal, smiling",
      caption: "Medal on, in the medical aid tent",
      unclear: false,
      kind: "Photo",
    },
  ],
  "portfolio-qa-verified.mdx": [],
  "portfolio-security-hardening.mdx": [],
  "portfolio-site.mdx": [],
  "sea-to-summit-trail-series.mdx": [
    {
      line: 27,
      src: "/blog/sea-to-summit-trail-series/lian-1-1600.webp",
      alt: "My wife and I in a selfie on the trail beside a small stream, me in red sunglasses and my wife in a yellow bucket hat sticking her tongue out",
      caption: "Selfie by the stream, tongue out",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 34,
      src: "/blog/sea-to-summit-trail-series/lian-2-1600.webp",
      alt: "A black carabao with curved horns standing on the dry, straw-covered trail, with a calf lying down behind it",
      caption: "A carabao on the trail, looking right at us",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 41,
      src: "/blog/sea-to-summit-trail-series/lian-3-1600.webp",
      alt: "My wife and I at the summit beside two white crosses, with dry grass around us and the coast far below",
      caption: "Two crosses and a long way down to the sea",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 48,
      src: "/blog/sea-to-summit-trail-series/lian-4-1600.webp",
      alt: "My wife and I standing in dry golden grass under a hazy white sky",
      caption: "Dry grass and a very white sky",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 55,
      src: "/blog/sea-to-summit-trail-series/lian-5-1600.webp",
      alt: "My wife climbing down a rope on a rock face, with a race marshal reaching out to help her",
      caption: "My wife on the rope, with a marshal ready to help",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 62,
      src: "/blog/sea-to-summit-trail-series/lian-6-1600.webp",
      alt: "Me climbing a rocky section with both hands on the same orange rope",
      caption: "My turn on the rope",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 69,
      src: "/blog/sea-to-summit-trail-series/lian-7-1600.webp",
      alt: "My wife and I with our medals in front of the Sea-to-Summit Lian Trail Run banner, my wife holding up her 13 km medal",
      caption: "Medals, banner, 13 km done",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 76,
      src: "/blog/sea-to-summit-trail-series/lian-8-1600.webp",
      alt: "My wife and I at a table at the beach house after the race, each holding up a medal, with water bottles and glasses in front of us",
      caption: "Medals on the table at the beach house",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 93,
      src: "/blog/sea-to-summit-trail-series/calatagan-1-1600.webp",
      alt: "My wife and I in a selfie on a dirt road with our trekking poles raised in an X over our heads, with green hills behind us",
      caption: "Poles up on the dirt road",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 100,
      src: "/blog/sea-to-summit-trail-series/calatagan-2-1600.webp",
      alt: "My wife running toward the camera and making a peace sign, with me smiling behind her, both of us carrying trekking poles",
      caption: "My wife with a peace sign, me with the poles",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 107,
      src: "/blog/sea-to-summit-trail-series/calatagan-3-1600.webp",
      alt: "My wife holding a cup at the aid station table while a runner in a black cap with blue sunglasses reaches for food beside her, with watermelon and spring rolls on the table",
      caption: "Snack stop, with Nomad Terra Crawlers right beside us",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 114,
      src: "/blog/sea-to-summit-trail-series/calatagan-4-1600.webp",
      alt: "My wife and I kissing under the pink Calatagan Trail Run arch, with the finish arch behind us",
      caption: "A kiss under the arch, with the finish behind us",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 121,
      src: "/blog/sea-to-summit-trail-series/calatagan-5-1600.webp",
      alt: "My wife and I smiling in a selfie by the arch, my wife holding up her silver shell-shaped medal",
      caption: "Silver shell medal, same arch",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 128,
      src: "/blog/sea-to-summit-trail-series/calatagan-6-1600.webp",
      alt: "My wife and I holding up our medals in front of the Calatagan Trail Run 2026 backdrop, trekking poles in our hands",
      caption: "Backdrop photo, poles still in hand",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 135,
      src: "/blog/sea-to-summit-trail-series/calatagan-7-1600.webp",
      alt: "A film-style selfie of my wife and me smiling in front of the Calatagan Trail Run arch, with other runners behind us",
      caption: "A film-style selfie, because why not",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 142,
      src: "/blog/sea-to-summit-trail-series/calatagan-8-1600.webp",
      alt: "A selfie in the car after the race, my wife making a surprised face and me flexing my arm in sunglasses",
      caption: "Flexing in the car afterwards",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 157,
      src: "/blog/sea-to-summit-trail-series/lobo-1-1600.webp",
      alt: "My wife and I in a selfie by the black Salomon arch on the day before the race, my wife holding up her bib, with palm trees behind us",
      caption: "Kit pickup on October 10, with the Salomon arch behind us",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 164,
      src: "/blog/sea-to-summit-trail-series/lobo-2-1600.webp",
      alt: "My wife and me at the kit-pickup registration table, me making a peace sign, with volunteers checking runners in",
      caption: "Getting checked in",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 171,
      src: "/blog/sea-to-summit-trail-series/lobo-3-1600.webp",
      alt: "My wife and I running along a rocky beach trail, me with trekking poles, with a runner behind us",
      caption: "Poles out on the rocky beach",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 178,
      src: "/blog/sea-to-summit-trail-series/lobo-4-1600.webp",
      alt: "My wife and me walking on a white pebble beach with poles, with a large rock beside us, blue water and a mountain across the sea",
      caption: "Beach, rock, sea and a mountain",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 185,
      src: "/blog/sea-to-summit-trail-series/lobo-5-1600.webp",
      alt: "My wife walking up the pebble beach with a trekking pole, with turquoise water, an island and boats behind her",
      caption: "My wife on the pebbles",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 192,
      src: "/blog/sea-to-summit-trail-series/lobo-6-1600.webp",
      alt: "Me walking along the water's edge with a trekking pole, next to a large rock, with bright turquoise sea behind me",
      caption: "Me, and a lot of turquoise",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 199,
      src: "/blog/sea-to-summit-trail-series/lobo-7-1600.webp",
      alt: "My wife and me moving along a pebble beach with our poles, with turquoise sea behind us and driftwood in front",
      caption: "Both of us, poles in hand, sea behind",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 206,
      src: "/blog/sea-to-summit-trail-series/lobo-8-1600.webp",
      alt: "My wife and I holding up our white lighthouses in front of the pink Lobo Trail Run backdrop, trekking poles in hand",
      caption: "Lighthouses up at the Lobo backdrop",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 213,
      src: "/blog/sea-to-summit-trail-series/lobo-9-1600.webp",
      alt: "Two white 3D-printed lighthouses on a table, one labelled Sea-to-Summit Trail Run Series and one labelled Lobo, with my arm and its Salomon temporary tattoo beside them",
      caption: "The two lighthouses, and my Salomon tattoo",
      unclear: false,
      kind: "Photo",
    },
  ],
  "studiosc-revamp.mdx": [],
  "taipei-birthday-trip.mdx": [
    {
      line: 23,
      src: "/blog/taipei-birthday-trip/taipei-01-1600.webp",
      alt: "A seat-back screen on a plane showing Snoopy and the words Welcome Onboard Taipei",
      caption: "On the way to Taipei",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 30,
      src: "/blog/taipei-birthday-trip/taipei-02-1600.webp",
      alt: "My wife at Coffee Dumbo",
      caption: "Coffee Dumbo, near our hotel in Zhongshan",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 46,
      src: "/blog/taipei-birthday-trip/taipei-03-1600.webp",
      alt: "Me from behind, walking down a tree-lined sidewalk, with Taipei 101 far off under big clouds",
      caption: "Taipei 101 in the distance, near Daan Park",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 53,
      src: "/blog/taipei-birthday-trip/taipei-26-1600.webp",
      alt: "A latte with heart latte art",
      caption: "Noon Cafe, after the run",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 60,
      src: "/blog/taipei-birthday-trip/taipei-04-1600.webp",
      alt: "Me at the National Theater on the CKS plaza",
      caption: "National Theater, CKS Memorial Hall grounds",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 67,
      src: "/blog/taipei-birthday-trip/taipei-05-1600.webp",
      alt: "A selfie of my wife and me on the CKS Memorial Hall steps",
      caption: "On the CKS Memorial Hall steps",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 74,
      src: "/blog/taipei-birthday-trip/taipei-06-1600.webp",
      alt: "CKS Memorial Hall",
      caption: "CKS Memorial Hall",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 81,
      src: "/blog/taipei-birthday-trip/taipei-07-1600.webp",
      alt: "My wife at the Liberty Square gate",
      caption: "Liberty Square gate",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 88,
      src: "/blog/taipei-birthday-trip/taipei-08-1600.webp",
      alt: "A bartender at work in a dark bar",
      caption: "Warmflow, Banqiao",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 102,
      src: "/blog/taipei-birthday-trip/taipei-09-1600.webp",
      alt: "A breakfast spread of two flaky flatbreads, purple and yellow balls, two tall drinks, dipping sauces and a plate reading Tough life? Soft Omelet",
      caption: "Breakfast at Soft Power",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 109,
      src: "/blog/taipei-birthday-trip/taipei-10-1600.webp",
      alt: "Me at Simple Kaffa with a pour-over and a laptop",
      caption: "Simple Kaffa",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 116,
      src: "/blog/taipei-birthday-trip/taipei-11-1600.webp",
      alt: "My wife in front of the Christmas village's red screen at Huashan 1914",
      caption: "Huashan 1914 Creative Park",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 123,
      src: "/blog/taipei-birthday-trip/taipei-25-1600.webp",
      alt: "A mirror selfie of my wife and me, with Warhol and Picasso quotes on the mirror",
      caption: "Huashan",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 130,
      src: "/blog/taipei-birthday-trip/taipei-12-1600.webp",
      alt: "My wife hiding behind the book Taiwan Travelogue at a cafe table, with a camera beside her",
      caption: "The cozy cafe and bookstore at Huashan",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 137,
      src: "/blog/taipei-birthday-trip/taipei-24-1600.webp",
      alt: "A SERENDIPIC photo-booth strip of my wife and me",
      caption: "A photo-booth strip",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 159,
      src: "/blog/taipei-birthday-trip/taipei-23-1600.webp",
      alt: "My wife eating a flaky egg roll",
      caption: "Breakfast at Weiding",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 166,
      src: "/blog/taipei-birthday-trip/taipei-27-1600.webp",
      alt: "A latte and a foamy drink with a flower garnish on a Fika Fika Cafe coaster",
      caption: "Fika Fika Cafe",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 173,
      src: "/blog/taipei-birthday-trip/taipei-13-1600.webp",
      alt: "Me on a misty ridge trail with stone steps",
      caption: "Zero visibility from the start",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 180,
      src: "/blog/taipei-birthday-trip/taipei-14-1600.webp",
      alt: "My wife on a foggy grass trail",
      caption: "Fog all around",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 187,
      src: "/blog/taipei-birthday-trip/taipei-15-1600.webp",
      alt: "My wife on a stone path in a misty forest",
      caption: "Pushing on in the fog",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 194,
      src: "/blog/taipei-birthday-trip/taipei-16-1600.webp",
      alt: "A selfie of my wife and me in the fog",
      caption: "The two of us in the fog",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 201,
      src: "/blog/taipei-birthday-trip/taipei-17-1600.webp",
      alt: "My wife sitting in a forest bus shelter signed Boy Scouts Stop, beside a wet road",
      caption: "My wife loves the cold",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 208,
      src: "/blog/taipei-birthday-trip/taipei-18-1600.webp",
      alt: "A hot spring tub in a blue-tiled room",
      caption: "Our private hot spring bath at Marshal Zen Garden",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 215,
      src: "/blog/taipei-birthday-trip/taipei-28-1600.webp",
      alt: "My wife smiling in a booth at a restaurant with gnome figurines and garland",
      caption: "The bathhouse's tea shop at Marshal Zen Garden",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 222,
      src: "/blog/taipei-birthday-trip/taipei-19-1600.webp",
      alt: "My wife at Beitou Library",
      caption: "Beitou Library",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 229,
      src: "/blog/taipei-birthday-trip/taipei-20-1600.webp",
      alt: "My wife by the hot spring stream in Beitou",
      caption: "Exploring Beitou",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 245,
      src: "/blog/taipei-birthday-trip/taipei-21-1600.webp",
      alt: "My wife in a Catbus at a Ghibli shop",
      caption: "A Ghibli shop in Xinyi",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 252,
      src: "/blog/taipei-birthday-trip/taipei-22-1600.webp",
      alt: "Taipei 101 in fog",
      caption: "Taipei 101",
      unclear: false,
      kind: "Photo",
    },
  ],
  "tallyandtrace-columnar-pad-redesign.mdx": [],
  "tallyandtrace-per-account-solvency.mdx": [],
  "tallyandtrace-performance.mdx": [],
  "tallyandtrace-rework.mdx": [],
  "tallyandtrace-sentry.mdx": [],
  "tallyandtrace-sheet-cutover.mdx": [],
  "tallyandtrace-statement-reconciliation.mdx": [],
  "tallyandtrace-update.mdx": [
    {
      line: 117,
      src: "https://res.cloudinary.com/dg0t8ipwi/image/upload/v1783951977/Screenshot_1_xggxrp.png",
      alt: "Tally & Trace dashboard hero card: a Cash-Flow Timeline with the trough marked and an 'On track — lowest projected balance is ₱16,105.00 on Aug 2, 2026' banner",
      unclear: false,
      kind: "img",
    },
    {
      line: 124,
      src: "https://res.cloudinary.com/dg0t8ipwi/image/upload/v1783951976/Screenshot_2_bs9bjl.png",
      alt: "Tally & Trace forecast page: the running balance walked in date order with a 30/60/90-day toggle, the low point flagged at ₱16,105.00 on Aug 2, and Opening / Lowest / Close / Net Change tiles",
      unclear: false,
      kind: "img",
    },
  ],
  "tallyandtrace-wishlist-free-flow.mdx": [],
  "tallyandtrace.mdx": [],
  "trailhead-v2-rewrite.mdx": [],
  "trailhead-workstation-dispatcher.mdx": [],
  "triple-audit.mdx": [],
  "violet-hill-to-repulse-bay.mdx": [
    {
      line: 35,
      src: "/blog/violet-hill-to-repulse-bay/6-1600.webp",
      alt: "My wife and I on the bus, smiling in a selfie, with city buildings in the window",
      caption: "On the bus from Hong Kong Station",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 42,
      src: "/blog/violet-hill-to-repulse-bay/7-1600.webp",
      alt: "A selfie of my wife and me beside the wooden Violet Hill signpost, under a large tree",
      caption: "At the Violet Hill signpost",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 49,
      src: "/blog/violet-hill-to-repulse-bay/8-1600.webp",
      alt: "A selfie of my wife and me on a narrow dirt trail between trees",
      caption: "On the trail",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 56,
      src: "/blog/violet-hill-to-repulse-bay/9-1600.webp",
      alt: "A green reservoir with a stone dam wall at the right, below forested hills",
      caption: "The reservoir and its stone dam wall",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 63,
      src: "/blog/violet-hill-to-repulse-bay/10-1600.webp",
      alt: "Me standing on a path along the stone dam, with a tall apartment block behind the trees",
      caption: "On the dam path",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 70,
      src: "/blog/violet-hill-to-repulse-bay/11-1600.webp",
      alt: "A dark wooden signpost reading Violet Hill in Chinese and English, beside a dirt path",
      caption: "The Violet Hill signpost",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 77,
      src: "/blog/violet-hill-to-repulse-bay/12-1600.webp",
      alt: "My wife and I at the top of the hill, both making peace signs, with hazy hills behind us",
      caption: "At the top",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 84,
      src: "/blog/violet-hill-to-repulse-bay/13-1600.webp",
      alt: "Me smiling with my hands on my hips, with a bay and green hills behind me",
      caption: "Me, with the bay behind",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 91,
      src: "/blog/violet-hill-to-repulse-bay/14-1600.webp",
      alt: "My wife smiling with her hands on her hips, with the reservoir and hills behind her",
      caption: "My wife, with the reservoir behind",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 98,
      src: "/blog/violet-hill-to-repulse-bay/15-1600.webp",
      alt: "Me walking up a flight of stone steps, with a valley and a reservoir below",
      caption: "On the stone steps",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 105,
      src: "/blog/violet-hill-to-repulse-bay/16-1600.webp",
      alt: "My wife on the stone steps with her hands raised to her forehead against the light, with a reservoir in the valley behind",
      caption: "My wife on the steps, shading her eyes",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 112,
      src: "/blog/violet-hill-to-repulse-bay/17-1600.webp",
      alt: "A small signpost for Repulse Bay at the edge of a dirt path into the trees",
      caption: "The Repulse Bay signpost",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 119,
      src: "/blog/violet-hill-to-repulse-bay/18-1600.webp",
      alt: "Me on the sand giving a thumbs up, with a lifeguard tower and apartment buildings on the hillside behind",
      caption: "Me on the beach at Repulse Bay",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 126,
      src: "/blog/violet-hill-to-repulse-bay/19-1600.webp",
      alt: "My wife on the sand with one arm raised, standing in front of the lifeguard tower",
      caption: "My wife on the beach",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 133,
      src: "/blog/violet-hill-to-repulse-bay/20-1600.webp",
      alt: "A line of people standing at the water's edge on a wide beach, with small boats and hills beyond",
      caption: "People at the water's edge",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 140,
      src: "/blog/violet-hill-to-repulse-bay/21-1600.webp",
      alt: "The wide sandy beach with a lifeguard tower, tall trees and buildings against a green hill",
      caption: "The whole beach",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 147,
      src: "/blog/violet-hill-to-repulse-bay/22-1600.webp",
      alt: "Me at a cafe table in front of a concrete wall hung with small framed paintings, with part of another person at the left edge",
      caption: "Me at the cafe",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 154,
      src: "/blog/violet-hill-to-repulse-bay/23-1600.webp",
      alt: "My wife smiling at the cafe table and making a peace sign, with framed paintings on the wall behind her",
      caption: "My wife at the cafe",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 161,
      src: "/blog/violet-hill-to-repulse-bay/24-1600.webp",
      alt: "A golden retriever standing in the shallow surf on the sand",
      caption: "A golden retriever in the surf",
      unclear: false,
      kind: "Photo",
    },
    {
      line: 168,
      src: "/blog/violet-hill-to-repulse-bay/25-1600.webp",
      alt: "My wife and I with our arms spread wide in front of colourful temple statues, with the sea behind",
      caption: "At Tin Hau Temple",
      unclear: false,
      kind: "Photo",
    },
  ],
  "welcome.mdx": [],
};

/** The parser as it was at 91bb4ac: no remark-gfm. */
function imagesWithoutGfm(body: string): string[] {
  const found: string[] = [];
  const walk = (node: { type: string; url?: string; children?: unknown[] }) => {
    if (node.type === "image" && node.url) found.push(node.url);
    for (const child of node.children ?? []) walk(child as typeof node);
  };
  walk(
    unified()
      .use(remarkParse)
      .use(remarkMdx)
      .parse(body) as unknown as Parameters<typeof walk>[0]
  );
  return found;
}

const TABLE_BODY = [
  "[label]: ![table](/table.png)|Summary",
  "---|---",
  "Text|Description",
  "",
].join("\n");

const FOOTNOTE_BODY = [
  "See the note[^note].",
  "",
  "[^note]: ![footnote](/footnote.png)",
  "",
].join("\n");

test("an image in a table cell is found by the preflight image list", async ({}, testInfo) => {
  chromiumOnly(testInfo);
  const found = imagesOf(TABLE_BODY);
  expect(found).not.toBeNull();
  expect(found).toHaveLength(1);
  expect(found?.[0].src).toBe("/table.png");
  // Without remark-gfm the header is a link definition and no image is seen.
  expect(imagesWithoutGfm(TABLE_BODY)).toEqual([]);
});

test("an image in a footnote definition is found by the preflight image list", async ({}, testInfo) => {
  chromiumOnly(testInfo);
  const found = imagesOf(FOOTNOTE_BODY);
  expect(found).not.toBeNull();
  expect(found).toHaveLength(1);
  expect(found?.[0].src).toBe("/footnote.png");
  // The parser at 91bb4ac finds nothing here.
  expect(imagesWithoutGfm(FOOTNOTE_BODY)).toEqual([]);
});

test("committed blog posts keep the same preflight image lists", async ({}, testInfo) => {
  chromiumOnly(testInfo);
  const files = git(["ls-tree", "--name-only", BLOG_AT_BASE, "content/blog/"])
    .split("\n")
    .filter(Boolean);
  expect(files.length).toBeGreaterThan(0);
  // Every post at the base is covered, and no expected entry is stale.
  expect(files.map((f) => path.basename(f)).sort()).toEqual(
    Object.keys(EXPECTED_BLOG_IMAGES).sort()
  );
  for (const file of files) {
    const lines = git(["show", `${BLOG_AT_BASE}:${file}`]).split("\n");
    // The body is read as the script reads it: frontmatter lines blanked.
    const closing = lines.findIndex((l, i) => i > 0 && l.startsWith("---"));
    const start = closing > 0 ? closing + 1 : 0;
    const body = lines.map((l, i) => (i < start ? "" : l)).join("\n");
    expect(imagesOf(body), file).toEqual(
      EXPECTED_BLOG_IMAGES[path.basename(file)]
    );
  }
});

test("a malformed post body still gives no image list", async ({}, testInfo) => {
  chromiumOnly(testInfo);
  expect(imagesOf('<Photo src="/x.jpg"')).toBeNull();
  expect(imagesOf("{unclosed")).toBeNull();
});

/** The one scenario that introduces this PR's footnote test owns its scope. */
const FOOTNOTE_TEST =
  "an image in a footnote definition is found by the preflight image list";
const PARSER_PR_FILES = [
  "scripts/post-preflight.ts",
  SPEC_FILE,
  // The sibling dependency ticket in the same PR.
  "package.json",
  "package-lock.json",
];

test("preflight parser changes stay within the shared PR file list", async ({}, testInfo) => {
  chromiumOnly(testInfo);
  const range = prRange();
  test.skip(!range, NO_PR);
  const { base: tip, head } = range as PrRange;
  const baseSpec = spawnSync("git", ["show", `${tip}:${SPEC_FILE}`], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  test.skip(
    baseSpec.status === 0 && baseSpec.stdout.includes(FOOTNOTE_TEST),
    `${tip} already holds the footnote scenario: its scope is checked on its own PR.`
  );
  const base = git(["merge-base", tip, head]).trim();
  const files = changesOf(base, head).map((c) => c.file);
  expect(files).toContain("scripts/post-preflight.ts");
  expect(files).toContain(SPEC_FILE);
  expect(files.filter((f) => !PARSER_PR_FILES.includes(f))).toEqual([]);
  // Control: the list catches what it should.
  expect(
    ["scripts/post-preflight.ts", "app/globals.css", "package.json"].filter(
      (f) => !PARSER_PR_FILES.includes(f)
    )
  ).toEqual(["app/globals.css"]);
});
