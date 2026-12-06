/**
 * Pre-flight for a drafted post, and the hand-off after it:
 *
 *   npm run preflight -- <slug> [--dry-run] [--no-private-list]
 *
 * Every check is deterministic and prints one line per failure,
 * `<file>:<line>: <rule>: <what is wrong>`. A line never holds text matched
 * by a rule, text from the draft, or a parser's own message: messages are
 * fixed, and a path or address from the draft is printed only when no rule
 * matches it (otherwise `[withheld]`). The checks, in order:
 *
 *   file-access     the draft and its files are plain files, reached through
 *                   no symbolic link, and can be read
 *   frontmatter     lib/posts-schema.ts, plus the project and cover path
 *   image-source    every image is one the site renders: a processed variant
 *                   listed in public/blog/<slug>/photos.json for <Photo>
 *                   and the cover, the studio's Cloudinary account for a
 *                   Markdown image or <img>
 *   image-metadata  every local image the post uses, and every file in
 *                   public/blog/<slug>/, through scripts/image-metadata.ts
 *   alt             every image has alt text, with no TODO left
 *   staging         public/blog/<slug>/ holds only photos.json and the
 *                   variants it lists, the files the hand-off publishes
 *   denylist        PRV-1's committed denylist (e2e/support/denylist.ts),
 *                   over the post, its files and their names
 *   private-list    the owner's literals, a file outside the repo named by
 *                   PREFLIGHT_PRIVATE_LIST, over the same
 *   currency        no amount unless the frontmatter sets madeUpFigures: true
 *   build           PREFLIGHT_BUILD_CMD, or `npm run build`; last, and only
 *                   when every check before it passed
 *
 * `--no-private-list` is the check-only CI mode: it skips the private list
 * and never hands off. After a full pass (private list included) and without
 * --dry-run, the hand-off branches `seth/post-<slug>` from a freshly fetched
 * origin/main, stages the exact files above, makes a one-line commit, checks
 * that the branch holds that one commit and those files and nothing else,
 * pushes it (never forced) and opens a pull request for the owner's read.
 * Nothing here merges anything.
 */
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import matter from "gray-matter";
import remarkParse from "remark-parse";
import remarkMdx from "remark-mdx";
import { unified } from "unified";
import { parse as parseYaml } from "yaml";
import { scanLine } from "../e2e/support/denylist";
import {
  POST_CATEGORIES,
  POST_SLUG,
  RESERVED_POST_SLUGS,
  postFrontmatterSchema,
} from "../lib/posts-schema";
import { checkImage, isImageCandidate } from "./image-metadata";
import {
  Refusal,
  findPrivate,
  readPrivateList,
  type PrivateEntry,
} from "./privacy-scan";

export interface Failure {
  file: string;
  line: number;
  rule: string;
  message: string;
}

export interface Amount {
  line: number;
  text: string;
}

/** What `npm run photos` prints in place of alt text and a caption. */
const isPlaceholder = (value: string) =>
  /TODO/.test(value) || /^\s*todo/i.test(value);

// ---------------------------------------------------------------------------
// Currency.

const NUM = String.raw`(?:\d{1,3}(?:[., '  ]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d+)?)`;
const SCALE = String.raw`(?:\s?(?:k|m|bn|b)\b)?`;
const CODES =
  "usd|eur|gbp|jpy|aud|cad|sgd|chf|cny|rmb|hkd|nzd|inr|krw|php|thb|myr|idr|vnd|sek|nok|dkk|pln|czk|huf|zar|brl|mxn|aed|sar|ils|twd";
const WORDS =
  "pesos?|dollars?|euros?|pounds?|bucks?|yen|rupees?|baht|francs?|quid";
const GAP = String.raw`[\s  ]*`;
const AMOUNT = new RegExp(
  [
    String.raw`[$€£¥₱₹₩₽₺₫฿₪]${GAP}${NUM}${SCALE}`,
    String.raw`\b(?:${CODES})${GAP}${NUM}${SCALE}`,
    String.raw`${NUM}${GAP}(?:${CODES})\b`,
    String.raw`${NUM}${SCALE}${GAP}(?:${WORDS})\b`,
  ].join("|"),
  "gi"
);

/** Every currency amount in a text, repeats included, with its line. */
export function findAmounts(text: string): Amount[] {
  const found: Amount[] = [];
  text.split(/\r?\n/).forEach((content, i) => {
    for (const match of content.matchAll(AMOUNT)) {
      found.push({ line: i + 1, text: match[0].trim() });
    }
  });
  return found;
}

// ---------------------------------------------------------------------------
// The MDX tree.

interface Node {
  type: string;
  name?: string | null;
  url?: string;
  alt?: string | null;
  identifier?: string;
  attributes?: { type: string; name?: string; value?: unknown }[];
  position?: { start: { line: number } };
  children?: Node[];
}

interface UsedImage {
  line: number;
  /** The source; null when it is missing or not a plain string. */
  src: string | null;
  /** The alt text; null when it is missing or not a plain string. */
  alt: string | null;
  kind: "Photo" | "Markdown image" | "img" | "cover";
  caption?: string | null;
}

const attribute = (node: Node, name: string): string | null => {
  const found = node.attributes?.find(
    (a) => a.type === "mdxJsxAttribute" && a.name === name
  );
  return typeof found?.value === "string" ? found.value : null;
};

/** Every image the MDX renders, from its parsed tree (never evaluated). */
function imagesOf(body: string): UsedImage[] | null {
  let root: Node;
  try {
    root = unified()
      .use(remarkParse)
      .use(remarkMdx)
      .parse(body) as unknown as Node;
  } catch {
    return null;
  }
  const definitions = new Map<string, string>();
  const nodes: Node[] = [];
  const walk = (node: Node) => {
    nodes.push(node);
    if (node.type === "definition" && node.identifier && node.url !== undefined)
      definitions.set(node.identifier, node.url);
    node.children?.forEach(walk);
  };
  walk(root);
  const images: UsedImage[] = [];
  for (const node of nodes) {
    const line = node.position?.start.line ?? 1;
    if (node.type === "image") {
      images.push({
        line,
        src: node.url ?? null,
        alt: node.alt ?? null,
        kind: "Markdown image",
      });
    } else if (node.type === "imageReference") {
      images.push({
        line,
        src: definitions.get(node.identifier ?? "") ?? null,
        alt: node.alt ?? null,
        kind: "Markdown image",
      });
    } else if (
      (node.type === "mdxJsxFlowElement" ||
        node.type === "mdxJsxTextElement") &&
      (node.name === "Photo" || node.name === "img")
    ) {
      images.push({
        line,
        src: attribute(node, "src"),
        alt: attribute(node, "alt"),
        caption: node.name === "Photo" ? attribute(node, "caption") : undefined,
        kind: node.name === "Photo" ? "Photo" : "img",
      });
    }
  }
  return images;
}

// ---------------------------------------------------------------------------
// Files.

/** Why `rel` (under `cwd`) is not a plain file reached through plain folders; null when it is. */
function notPlain(cwd: string, rel: string, wantFile: boolean): string | null {
  let at = cwd;
  const parts = rel.split("/");
  for (const [i, part] of parts.entries()) {
    at = path.join(at, part);
    let stat;
    try {
      stat = lstatSync(at);
    } catch {
      return "does not exist";
    }
    if (stat.isSymbolicLink()) return "is, or sits inside, a symbolic link";
    const last = i === parts.length - 1;
    if (last && wantFile && !stat.isFile()) return "is not a plain file";
    if (!last && !stat.isDirectory()) return "is not a plain folder";
  }
  return null;
}

/** The file's bytes, or null when it cannot be read. */
function readBytes(cwd: string, rel: string): Buffer | null {
  try {
    return readFileSync(path.join(cwd, rel));
  } catch {
    return null;
  }
}

/** Every entry under a folder, as repo-relative paths; `broken` when one cannot be listed. */
function filesUnder(
  cwd: string,
  rel: string
): { files: string[]; broken: boolean } {
  const files: string[] = [];
  let broken = false;
  const walk = (dir: string) => {
    let entries;
    try {
      entries = readdirSync(path.join(cwd, dir), { withFileTypes: true });
    } catch {
      broken = true;
      return;
    }
    for (const entry of entries) {
      const child = path.posix.join(dir, entry.name);
      if (entry.isDirectory()) walk(child);
      else files.push(child);
    }
  };
  if (existsSync(path.join(cwd, rel))) walk(rel);
  return { files, broken };
}

const CLOUDINARY =
  /^https:\/\/res\.cloudinary\.com\/dg0t8ipwi\/(?:(?!\.)[\w.,-]+\/)*?upload\/(?:(?!\.)[\w.,-]+\/)*(?!\.)[\w.,-]+$/;

/** A site-relative image URL as a path under `public/`; null for anything else. */
function publicPath(src: string): string | null {
  if (!src.startsWith("/") || src.startsWith("//")) return null;
  try {
    const clean = decodeURIComponent(src.replace(/[?#].*$/, ""));
    const joined = path.posix.join("public", clean);
    return joined.startsWith("public/") ? joined : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Frontmatter.

/** Fields whose names may be printed. Any other key is the draft's own text. */
const FIELDS = new Set([
  "title",
  "description",
  "date",
  "author",
  "category",
  "projectSlug",
  "madeUpFigures",
  "cover",
  "src",
  "width",
  "height",
  "alt",
]);

function issueText(code: string, message: string): string {
  switch (code) {
    case "invalid_type":
      return "is missing or has the wrong type";
    case "too_small":
    case "too_big":
      return "is empty, too short or too long";
    case "invalid_format":
      return "is not in the allowed format";
    case "unrecognized_keys":
      return "has a key the schema does not allow";
    case "invalid_value":
      return "is not one of the allowed values";
    // The schema's own refinements carry fixed messages.
    case "custom":
      return message;
    default:
      return "is invalid";
  }
}

// ---------------------------------------------------------------------------
// The checks.

export interface Report {
  failures: Failure[];
  amounts: Amount[];
  figuresAllowed: boolean;
  title: string;
  category: string;
  /** Whether the private list was read and applied in this run. */
  privateListChecked: boolean;
  /** The files the hand-off publishes: the post and its manifest and variants. */
  publish: string[];
}

/** Every check before the build. */
export function checkPost(
  cwd: string,
  slug: string,
  options: { privateList: boolean }
): Report {
  const file = `content/blog/${slug}.mdx`;
  const report: Report = {
    failures: [],
    amounts: [],
    figuresAllowed: false,
    title: slug,
    category: "",
    privateListChecked: false,
    publish: [],
  };

  // The private list first, so every printed value can be judged against it.
  let entries: PrivateEntry[] | null = null;
  const listProblem: Failure[] = [];
  if (options.privateList) {
    try {
      entries = readPrivateList();
      report.privateListChecked = true;
    } catch (error) {
      const why =
        error instanceof Refusal ? error.message : "the list cannot be read";
      listProblem.push({
        file,
        line: 0,
        rule: "private-list",
        message: `${why}. Fix: set PREFLIGHT_PRIVATE_LIST to your private list, a UTF-8 file outside the repo, or pass --no-private-list in CI`,
      });
    }
  }
  const PROBE = "content/blog/probe.mdx";
  /** Text from the draft, safe to print: withheld when any rule matches it. */
  const safe = (text: string): string => {
    const hit =
      scanLine(PROBE, text, 1).length > 0 ||
      (entries !== null && findPrivate(PROBE, text, entries).length > 0);
    return hit ? "[withheld]" : text.replace(/\s+/g, " ").slice(0, 120);
  };
  const fail = (f: string, line: number, rule: string, message: string) =>
    report.failures.push({ file: safe(f), line, rule, message });
  report.failures.push(...listProblem);

  if (!POST_SLUG.test(slug) || RESERVED_POST_SLUGS.includes(slug)) {
    fail(
      file,
      1,
      "frontmatter",
      "the slug is not usable: use lowercase words and dashes, not work or life"
    );
    return report;
  }
  const problem = notPlain(cwd, file, true);
  if (problem) {
    fail(file, 1, "file-access", `the post file ${problem}`);
    return report;
  }
  const bytes = readBytes(cwd, file);
  if (!bytes) {
    fail(file, 1, "file-access", "the post file cannot be read");
    return report;
  }
  const text = bytes.toString("utf8");
  const lines = text.replace(/^﻿/, "").split("\n");
  const closing = lines.findIndex((l, i) => i > 0 && l.startsWith("---"));
  const exact = (l: string | undefined) =>
    (l ?? "").replace(/\r$/, "") === "---";

  // Frontmatter.
  let data: Record<string, unknown> = {};
  const keyLine = (key: string) => {
    const at = lines
      .slice(0, Math.max(closing, 0))
      .findIndex((l) => new RegExp(`^${key}\\s*:`).test(l));
    return at === -1 ? 1 : at + 1;
  };
  if (!exact(lines[0]) || closing < 1 || !exact(lines[closing])) {
    fail(file, 1, "frontmatter", "missing opening or closing --- delimiter");
  } else {
    let parsed: unknown = null;
    let readable = true;
    try {
      parsed =
        parseYaml(matter(lines.join("\n"), {}).matter, { schema: "core" }) ??
        {};
    } catch {
      readable = false;
      fail(file, 1, "frontmatter", "the frontmatter is not valid YAML");
    }
    if (readable) {
      const result = postFrontmatterSchema.safeParse(parsed);
      if (!result.success) {
        for (const issue of result.error.issues) {
          const names = issue.path.map(String);
          const known = names.every((n) => FIELDS.has(n));
          const field = known ? names.join(".") || "(root)" : "(unknown field)";
          const allowed =
            field === "category"
              ? ` (allowed: ${POST_CATEGORIES.join(", ")})`
              : "";
          fail(
            file,
            known ? keyLine(names[0] ?? "") : 1,
            "frontmatter",
            `${field}: ${issueText(issue.code, issue.message)}${allowed}`
          );
        }
        if (parsed && typeof parsed === "object")
          data = parsed as Record<string, unknown>;
      } else {
        data = result.data as unknown as Record<string, unknown>;
        const post = result.data;
        if (post.projectSlug) {
          const projects = path.join(cwd, "content/projects");
          let known: string[] = [];
          try {
            known = readdirSync(projects)
              .filter((f) => f.endsWith(".mdx"))
              .map((f) => f.replace(/\.mdx$/, ""));
          } catch {
            // no projects folder: nothing is known
          }
          if (!known.includes(post.projectSlug)) {
            fail(
              file,
              keyLine("projectSlug"),
              "frontmatter",
              "projectSlug: names no project in content/projects/"
            );
          }
        }
        if (post.cover && !post.cover.src.startsWith(`/blog/${slug}/`)) {
          fail(
            file,
            keyLine("cover"),
            "frontmatter",
            `cover.src: must be under /blog/${slug}/`
          );
        }
      }
    }
  }
  if (typeof data.title === "string") report.title = safe(data.title);
  if (typeof data.category === "string") report.category = safe(data.category);
  report.figuresAllowed = data.madeUpFigures === true;

  // The post's own folder: only photos.json and the variants it lists.
  const folder = `public/blog/${slug}`;
  const own: string[] = [];
  const folderProblem = existsSync(path.join(cwd, folder))
    ? notPlain(cwd, folder, false)
    : null;
  let listed = new Set<string>();
  const variantSrcs = new Set<string>();
  if (folderProblem) {
    fail(folder, 0, "file-access", `the photo folder ${folderProblem}`);
  } else {
    const found = filesUnder(cwd, folder);
    if (found.broken)
      fail(folder, 0, "file-access", "the photo folder cannot be listed");
    own.push(...found.files);
    const manifestRel = `${folder}/photos.json`;
    if (own.length) {
      listed = new Set([manifestRel]);
      const raw = own.includes(manifestRel)
        ? readBytes(cwd, manifestRel)
        : null;
      if (!raw) {
        fail(manifestRel, 0, "staging", "photos.json is missing or unreadable");
      } else {
        try {
          const manifest = JSON.parse(raw.toString("utf8")) as {
            photos?: Record<string, { variants?: { src?: unknown }[] }>;
          };
          for (const photo of Object.values(manifest.photos ?? {}))
            for (const v of photo.variants ?? [])
              if (typeof v.src === "string") {
                variantSrcs.add(v.src);
                listed.add(`public${v.src}`);
              }
        } catch {
          fail(manifestRel, 0, "staging", "photos.json is not valid JSON");
        }
      }
    }
    for (const rel of own) {
      if (!listed.has(rel)) {
        fail(
          rel,
          0,
          "staging",
          "this file is not in photos.json, so the hand-off would not publish it: remove it, or make it with npm run photos"
        );
      }
    }
  }

  // The images the post renders.
  const used: UsedImage[] = [];
  const cover = data.cover as { src?: unknown; alt?: unknown } | undefined;
  if (cover && typeof cover === "object") {
    used.push({
      line: keyLine("cover"),
      src: typeof cover.src === "string" ? cover.src : null,
      alt: typeof cover.alt === "string" ? cover.alt : null,
      kind: "cover",
    });
  }
  const bodyStart = closing > 0 ? closing + 1 : 0;
  const body = lines.map((l, i) => (i < bodyStart ? "" : l)).join("\n");
  const found = imagesOf(body);
  if (found === null) {
    fail(
      file,
      1,
      "frontmatter",
      "the MDX cannot be parsed, so its images cannot be checked"
    );
  } else {
    used.push(...found);
  }

  // Alt text, source and placeholders.
  for (const image of used) {
    const who = `${image.kind} ${safe(image.src ?? "(no src)")}`;
    if (image.alt === null || image.alt.trim() === "") {
      fail(file, image.line, "alt", `${who} has no alt text`);
    } else if (isPlaceholder(image.alt)) {
      fail(file, image.line, "alt", `${who} still has TODO alt text`);
    }
    if (typeof image.caption === "string" && isPlaceholder(image.caption)) {
      fail(file, image.line, "alt", `${who} still has a TODO caption`);
    }
    const src = image.src;
    if (src === null || src.trim() === "") {
      fail(file, image.line, "image-source", `${who} has no readable src`);
    } else if (image.kind === "Photo" || image.kind === "cover") {
      const ok = variantSrcs.has(src);
      if (!src.startsWith(`/blog/${slug}/`) || !ok) {
        fail(
          file,
          image.line,
          "image-source",
          `${who} is not a variant listed in ${folder}/photos.json: process it with npm run photos`
        );
      }
    } else if (!CLOUDINARY.test(src)) {
      const local = publicPath(src) !== null;
      fail(
        file,
        image.line,
        "image-source",
        local
          ? `${who} is a local file, which the site does not render as a Markdown image or <img>: process it with npm run photos and use <Photo>`
          : `${who} cannot be verified: only the studio's Cloudinary account is allowed`
      );
    }
  }

  // Image metadata: every local image the post uses, every file in its folder.
  const checked = new Set<string>();
  const checkFile = (rel: string, at: { file: string; line: number }) => {
    if (checked.has(rel)) return;
    checked.add(rel);
    const why = notPlain(cwd, rel, true);
    if (why) {
      fail(at.file, at.line, "file-access", `${safe(rel)} ${why}`);
      return;
    }
    const buf = readBytes(cwd, rel);
    if (!buf) {
      fail(at.file, at.line, "file-access", `${safe(rel)} cannot be read`);
      return;
    }
    for (const issue of checkImage(rel, buf)) {
      fail(at.file, at.line, "image-metadata", `${safe(rel)}: ${issue}`);
    }
  };
  for (const image of used) {
    const rel = image.src ? publicPath(image.src) : null;
    if (rel) checkFile(rel, { file, line: image.line });
  }
  for (const rel of own) {
    const buf = notPlain(cwd, rel, true) ? null : readBytes(cwd, rel);
    // Unreadable or linked files are reported by checkFile; text files are not images.
    if (buf && !isImageCandidate(rel, buf)) continue;
    checkFile(rel, { file: rel, line: 0 });
  }

  // The denylist and the private list, over the post, its files and their names.
  const scanned: { rel: string; buf: Buffer | null }[] = [
    { rel: file, buf: bytes },
    ...own.map((rel) =>
      notPlain(cwd, rel, true)
        ? { rel, buf: null }
        : { rel, buf: readBytes(cwd, rel) }
    ),
  ];
  const seen = new Set<string>();
  const hit = (rel: string, line: number, rule: string, message: string) => {
    const key = `${rel}:${line}:${rule}:${message}`;
    if (seen.has(key)) return;
    seen.add(key);
    fail(rel, line, rule, message);
  };
  for (const { rel, buf } of scanned) {
    for (const h of scanLine(rel, path.posix.basename(rel), 0)) {
      hit(
        rel,
        0,
        "denylist",
        `the file name matches the denylist rule "${h.rule}"`
      );
    }
    if (entries) {
      for (const h of findPrivate(rel, rel, entries)) {
        hit(rel, 0, "private-list", `the file name matches a ${h.rule}`);
      }
    }
    if (!buf) continue;
    const binary = buf.subarray(0, 8000).includes(0);
    if (!binary) {
      buf
        .toString("utf8")
        .split(/\r?\n/)
        .forEach((l, i) => {
          for (const h of scanLine(rel, l, i + 1)) {
            hit(
              rel,
              i + 1,
              "denylist",
              `matches the denylist rule "${h.rule}"`
            );
          }
        });
    }
    if (entries) {
      const decodings = binary
        ? [buf.toString("utf8"), buf.toString("latin1")]
        : [buf.toString("utf8")];
      for (const content of decodings)
        for (const h of findPrivate(rel, content, entries)) {
          hit(rel, binary ? 0 : h.line, "private-list", `matches a ${h.rule}`);
        }
    }
  }

  // Currency.
  report.amounts = findAmounts(text);
  if (!report.figuresAllowed) {
    for (const amount of report.amounts) {
      fail(
        file,
        amount.line,
        "currency",
        "a currency amount appears; remove it, or set madeUpFigures: true if it is made up"
      );
    }
  }
  report.publish = report.failures.length ? [] : [file, ...own].sort();
  return report;
}

// ---------------------------------------------------------------------------
// The hand-off.

/** Runs a command without the GIT_* variables a hook may have leaked. */
function run(cwd: string, cmd: string, args: string[], input?: string) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|PREFIX|COMMON_DIR)$/.test(key)) {
      delete env[key];
    }
  }
  const r = spawnSync(cmd, args, { cwd, env, input, encoding: "utf8" });
  return {
    status: r.status,
    stdout: r.stdout ?? "",
    output: `${r.stdout ?? ""}${r.stderr ?? ""}`,
  };
}

const sameList = (a: string, b: string[]) =>
  JSON.stringify(a.split("\n").filter(Boolean).sort()) ===
  JSON.stringify([...b].sort());

function handOff(
  cwd: string,
  slug: string,
  report: Report,
  out: (s: string) => void,
  err: (s: string) => void
): number {
  const branch = `seth/post-${slug}`;
  const stop = (why: string) => {
    err(`preflight: hand-off stopped: ${why}`);
    return 1;
  };
  const step = (label: string, args: string[], input?: string) => {
    const r = run(cwd, args[0], args.slice(1), input);
    if (r.status !== 0) {
      err(`preflight: hand-off stopped at ${label}:\n${r.output.trim()}`);
      return null;
    }
    return r;
  };
  const paths = report.publish;
  if (!report.privateListChecked || !paths.length) {
    return stop(
      "every check, the private list included, must have run and passed"
    );
  }
  const git = (...args: string[]) => ["git", "--literal-pathspecs", ...args];

  if (!step("fetch", git("fetch", "origin", "main"))) return 1;
  if (
    run(cwd, "git", ["rev-parse", "--verify", "-q", "origin/main"]).status !== 0
  )
    return stop("origin/main does not exist");
  const dirty = run(cwd, "git", [
    "status",
    "--porcelain",
    "--untracked-files=no",
  ]);
  if (dirty.status !== 0 || dirty.stdout.trim())
    return stop(
      "tracked files are changed or staged; commit or stash them first"
    );
  if (
    run(cwd, "git", ["rev-parse", "--verify", "-q", `refs/heads/${branch}`])
      .status === 0
  )
    return stop(`branch ${branch} already exists here`);
  const remote = run(cwd, "git", [
    "ls-remote",
    "--exit-code",
    "--heads",
    "origin",
    branch,
  ]);
  if (remote.status !== 2)
    return stop(
      `branch ${branch} already exists on origin, or origin cannot be asked`
    );

  const body = [
    `A ${report.category} post for your read before it merges: "${report.title}".`,
    "",
    `- Draft: content/blog/${slug}.mdx`,
    `- Photos: public/blog/${slug}/ (alt text and captions are drafted; edit them here)`,
    "- Nothing has been merged or published.",
    ...(report.figuresAllowed && report.amounts.length
      ? [
          "",
          "Made-up figures (madeUpFigures: true), every amount in the post:",
          ...report.amounts.map((a) => `- line ${a.line}: ${a.text}`),
        ]
      : []),
    "",
  ].join("\n");
  const title = `add the ${slug} post`;

  if (!step("branch", git("switch", "-c", branch, "--no-track", "origin/main")))
    return 1;
  if (!step("stage", git("add", "--", ...paths))) return 1;
  const staged = run(cwd, "git", ["diff", "--cached", "--name-only"]);
  if (!sameList(staged.stdout, paths))
    return stop("the index holds files other than the post and its photos");
  if (!step("commit", git("commit", "-q", "-m", title))) return 1;
  const count = run(cwd, "git", ["rev-list", "--count", "origin/main..HEAD"]);
  const files = run(cwd, "git", ["diff", "--name-only", "origin/main", "HEAD"]);
  if (count.stdout.trim() !== "1" || !sameList(files.stdout, paths))
    return stop(
      "the branch holds more than the one commit of the post and its photos; nothing was pushed"
    );
  if (!step("push", git("push", "-u", "origin", branch))) return 1;
  const pr = step(
    "pull request",
    ["gh", "pr", "create", "--title", title, "--body-file", "-"],
    body
  );
  if (!pr) return 1;
  const url = pr.stdout
    .split("\n")
    .map((l) => l.trim())
    .reverse()
    .find((l) => /^https?:\/\/\S+$/.test(l));
  out(`preflight: opened a pull request from ${branch} for the owner's read`);
  out(
    `preflight: pull request: ${url ?? "(gh printed no link; find it with gh pr view)"}`
  );
  return 0;
}

export function main(
  argv: string[],
  cwd: string,
  out: (s: string) => void,
  err: (s: string) => void
): number {
  const flags = argv.filter((a) => a.startsWith("--"));
  const positional = argv.filter((a) => !a.startsWith("--"));
  const unknown = flags.some(
    (f) => !["--dry-run", "--no-private-list"].includes(f)
  );
  if (unknown || positional.length !== 1) {
    err(
      `preflight: ${unknown ? "unknown flag; " : ""}usage: npm run preflight -- <slug> [--dry-run] [--no-private-list]`
    );
    return 2;
  }
  const slug = positional[0];
  const privateList = !flags.includes("--no-private-list");
  if (!privateList) {
    out(
      "preflight: --no-private-list: the private list check was SKIPPED (CI mode, check only: it never hands off)"
    );
  }
  const report = checkPost(cwd, slug, { privateList });
  if (report.failures.length) {
    for (const f of report.failures) {
      err(`${f.file}:${f.line}: ${f.rule}: ${f.message}`);
    }
    err(
      `preflight: ${report.failures.length} failure(s); the build was not run`
    );
    return 1;
  }
  if (report.figuresAllowed) {
    for (const a of report.amounts) {
      out(`preflight: made-up figure on line ${a.line}: ${a.text}`);
    }
  }

  // The build, last. Every check before it passed, so nothing it prints can
  // hold text a rule matches.
  const command = process.env.PREFLIGHT_BUILD_CMD || "npm run build";
  const build = spawnSync(command, { cwd, shell: true, stdio: "inherit" });
  if (build.status !== 0) {
    err(
      `preflight: build step failed: ${command} exited ${build.status ?? build.signal}`
    );
    return build.status || 1;
  }
  out("preflight: every check passed, build included");

  if (flags.includes("--dry-run")) {
    out(
      "preflight: --dry-run: stopped before the branch, commit, push and pull request"
    );
    return 0;
  }
  if (!privateList) {
    out("preflight: check only: no hand-off without the private list");
    return 0;
  }
  return handOff(cwd, slug, report, out, err);
}

if (require.main === module) {
  process.exit(
    main(
      process.argv.slice(2),
      process.cwd(),
      (s) => console.log(s),
      (s) => console.error(s)
    )
  );
}
