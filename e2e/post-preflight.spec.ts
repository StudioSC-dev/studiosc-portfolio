import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, type Browser, type TestInfo } from "@playwright/test";
import { checkImage } from "../scripts/image-metadata";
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
`;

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
const remoteRefs = (c: Checkout) =>
  spawnSync("git", ["--git-dir", c.remote, "for-each-ref"], {
    encoding: "utf8",
  }).stdout.trim();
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
  const tracked = life.t.git(["ls-files"]).split("\n");
  expect(tracked.some((f) => f.endsWith("lantern.jpg"))).toBe(false);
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
  const needsPhotos = npm(work, "photos", [WORK]);
  expect(needsPhotos.status).not.toBe(0);
  expect(existsSync(path.join(work.dir, "public/blog", WORK))).toBe(false);
  const workHead = work.t.git(["rev-parse", "HEAD"]);
  const workDry = npm(work, "preflight", [WORK, "--dry-run"]);
  expect(workDry.status, workDry.output).toBe(0);
  expect(flat(skill())).toMatch(/work post[^.]*no photos[^.]*skip/i);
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
    `${postFile(LIFE)}:1: frontmatter: the post file does not exist`
  );
  const noSlug = npm(missing, "preflight", []);
  expect(noSlug.status).not.toBe(0);
  expect(noSlug.output).toContain("usage: npm run preflight -- <slug>");
  expect(buildRan(missing)).toBe(false);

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

const CV_FACTS =
  "In an earlier contract we built a booking tool in React for Northwind Traders, a made-up client, as listed on our CVs.";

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
      const want = `${file}:${line}: denylist: matches the denylist rule "${rule.name}"`;
      expect(run.output, label).toContain(want);
      expect(
        run.output.includes(match),
        `${label}: the value is not echoed`
      ).toBe(false);
      expect(buildRan(c), label).toBe(false);
    }
  }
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
// AC4: alt text.

test("missing alt fails clearly", async ({}, testInfo) => {
  chromiumOnly(testInfo, 300);
  const SHOT = "/work/fixture-project/shot.png";
  const LANTERN = `/blog/${LIFE}/lantern-1600.webp`;
  type Site = "cover" | "Photo" | "case screenshot" | "Markdown image";
  const sites: Site[] = ["cover", "Photo", "case screenshot", "Markdown image"];
  const conditions = ["omitted", "blank", "TODO"] as const;
  const altOf = (cond: (typeof conditions)[number] | "ok") =>
    cond === "ok"
      ? "A made-up description"
      : cond === "TODO"
        ? "TODO: describe this photo"
        : "";
  /** The life post with every site's alt written as `alts[site]`; null omits it. */
  const build = (alts: Record<Site, string | null>) => {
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
      `  <Photo src="${SHOT}" width="600" height="400" ${attr(alts["case screenshot"])} caption="The sign-up form" />`,
      "</Gallery>",
      "",
      `![${alts["Markdown image"] ?? ""}](${SHOT}?v=2)`,
      "",
    ].join("\n");
  };
  const allOk = Object.fromEntries(
    sites.map((s) => [s, altOf("ok")])
  ) as Record<Site, string | null>;
  const marker = (site: Site, text: string) =>
    site === "cover"
      ? lineOf(text, "cover:")
      : site === "Photo"
        ? lineOf(text, `<Photo src="${LANTERN}"`)
        : site === "case screenshot"
          ? lineOf(text, `<Photo src="${SHOT}"`)
          : lineOf(text, `](${SHOT}`);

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
      const shown = site === "cover" || site === "Photo" ? LANTERN : SHOT;
      const want = `${postFile(LIFE)}:${marker(site, text)}: alt: ${site === "case screenshot" ? "Photo" : site} ${shown}`;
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
});

// ---------------------------------------------------------------------------
// AC5: dirty images.

test("dirty images fail", async ({}, testInfo) => {
  chromiumOnly(testInfo);
  const dirtyPng = pngWithChunk(
    fixture("case-shot.png"),
    pngChunk("tEXt", Buffer.from("Comment\0made-up note", "latin1"))
  );
  const dirtyJpeg = jpegWithSegment(fixture("lantern.jpg"), exifGpsSegment());

  // A referenced image from elsewhere in public/.
  const referenced = workDraft();
  referenced.t.write("public/work/fixture-project/shot.png", dirtyPng);
  const first = npm(referenced, "preflight", [WORK, "--dry-run"]);
  expect(first.status).not.toBe(0);
  const text = readFileSync(path.join(referenced.dir, postFile(WORK)), "utf8");
  const line = lineOf(text, "![The sign-up form");
  const shot = "public/work/fixture-project/shot.png";
  expect(first.output).toContain(
    `${postFile(WORK)}:${line}: image-metadata: ${shot}:`
  );
  expect(first.output).not.toContain("public/blog/");
  expect(buildRan(referenced)).toBe(false);

  // An unreferenced image under public/blog/<slug>/.
  const stray = workDraft();
  stray.t.write(`public/blog/${WORK}/stray.jpg`, dirtyJpeg);
  const second = npm(stray, "preflight", [WORK, "--dry-run"]);
  expect(second.status).not.toBe(0);
  expect(second.output).toContain(
    `public/blog/${WORK}/stray.jpg:0: image-metadata: public/blog/${WORK}/stray.jpg:`
  );
  expect(second.output).not.toContain(shot);
  expect(buildRan(stray)).toBe(false);

  // Control: the same files, clean, pass.
  const clean = workDraft();
  clean.t.write(`public/blog/${WORK}/stray.jpg`, fixture("lantern.jpg"));
  const third = npm(clean, "preflight", [WORK, "--dry-run"]);
  expect(third.status, third.output).toBe(0);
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
    expect(lines[0], item.label).toContain(`${postFile(WORK)}:`);
    expect(lines[0], item.label).toContain(`: frontmatter: ${item.field}`);
    if (item.extra) expect(lines[0], item.label).toContain(item.extra);
    expect(buildRan(c), item.label).toBe(false);
  }
  // A life post with no cover.
  const noCover = lifeDraft((t) => t.replace(/cover:\n(  .*\n)+/, ""));
  const run = npm(noCover, "preflight", [LIFE]);
  expect(run.status).not.toBe(0);
  expect(run.output).toContain(`${postFile(LIFE)}:`);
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
    `${postFile(WORK)}:${line}: private-list: matches a private list entry on line 2`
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
      expect(run.output, label).toContain(
        `${postFile(WORK)}:${figLine}: currency:`
      );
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
      .concat("\nWe paid $4.50 for the lantern.\n")
  );
  const before = commits(life);
  const run = npm(life, "preflight", [LIFE], withBin(life));
  expect(run.status, run.output).toBe(0);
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
  const body = readFileSync(path.join(life.bin, "gh-body.txt"), "utf8");
  expect(body).toContain("for your read");
  expect(body).toContain("Made-up figures");
  expect(body).toContain("$4.50");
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
  staged.t.write("notes.txt", "unrelated\n");
  staged.t.git(["add", "notes.txt"]);
  const refused = npm(staged, "preflight", [WORK], withBin(staged));
  expect(refused.status).not.toBe(0);
  expect(refused.output).toContain("already staged");
  expect(branches(staged)).toBe("main");
  expect(ghCalls(staged)).toBe("");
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
    for (const route of urls) {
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
      if (was.status === 200 && !route.startsWith("/api")) {
        const a = await chromeLinks(browser, served.url, route);
        const b = await chromeLinks(browser, String(baseURL), route);
        expect(b, `${route}: shared navigation`).toEqual(a);
      }
    }
  } finally {
    served.stop();
  }
});
