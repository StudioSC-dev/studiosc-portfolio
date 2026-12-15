/**
 * Pre-flight for a drafted post, and the hand-off after it:
 *
 *   npm run preflight -- <slug> [--dry-run] [--no-private-list]
 *
 * Every check is deterministic and prints one line per failure,
 * `<file>:<line>: <rule>: <what is wrong>`. A line never holds text taken
 * from the draft, its files, their names or the slug: messages are fixed, and
 * a file is named by its role (post, manifest, photo-<n> in name order).
 * Find the exact file with the line number and the rule. The checks, in order:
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
 *   encoding        the draft and photos.json are plain UTF-8 text, no NUL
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
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import matter from "gray-matter";
import remarkGfm from "remark-gfm";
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
const isPlaceholder = (value: string) => /todo/i.test(value);

// ---------------------------------------------------------------------------
// Currency.

const NUM = String.raw`(?:\d{1,3}(?:[., '  ]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d+)?)`;
const SCALE = String.raw`(?:\s?(?:k|m|bn|b|thousand|million|billion)\b)?`;
const CODES =
  "usd|eur|gbp|jpy|aud|cad|sgd|chf|cny|rmb|hkd|nzd|inr|krw|php|thb|myr|idr|vnd|sek|nok|dkk|pln|czk|huf|zar|brl|mxn|aed|sar|ils|twd|rub|uah|egp|ngn|kes";
const WORDS =
  "pesos?|dollars?|euros?|pounds?|bucks?|yen|rupees?|baht|francs?|quid|rubles?|roubles?|dirhams?|riyals?|shekels?|kroner|kronor|zlotys?";
const SYMBOLS = "$€£¥₱₹₩₽₺₫฿₪₦";
const GAP = String.raw`[\s  ]*`;
const AMOUNT = new RegExp(
  [
    String.raw`(?:\b(?:US|CA|AU|NZ|HK|SG|MX|A|C|S|R|NT)(?=\$))?[${SYMBOLS}]${GAP}${NUM}${SCALE}`,
    String.raw`\b(?:${CODES})${GAP}${NUM}${SCALE}`,
    String.raw`${NUM}${SCALE}${GAP}(?:[${SYMBOLS}]|\b(?:${CODES})\b)`,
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
  /** The element repeats or spreads its props, so its rendered values are unknown. */
  unclear?: boolean;
  caption?: string | null;
}

const attribute = (node: Node, name: string): string | null => {
  const found = node.attributes?.find(
    (a) => a.type === "mdxJsxAttribute" && a.name === name
  );
  return typeof found?.value === "string" ? found.value : null;
};

/** An element that repeats a property, or spreads one in: its rendered value is not knowable here. */
const ambiguous = (node: Node): boolean => {
  const seen = new Set<string>();
  for (const a of node.attributes ?? []) {
    if (a.type !== "mdxJsxAttribute") return true;
    if (seen.has(a.name ?? "")) return true;
    seen.add(a.name ?? "");
  }
  return false;
};

/** Every image the MDX renders, from its parsed tree (never evaluated). */
export function imagesOf(body: string): UsedImage[] | null {
  let root: Node;
  try {
    root = unified()
      .use(remarkParse)
      .use(remarkMdx)
      .use(remarkGfm)
      .parse(body) as unknown as Node;
  } catch {
    return null;
  }
  const definitions = new Map<string, string>();
  const nodes: Node[] = [];
  const walk = (node: Node) => {
    nodes.push(node);
    // The first definition of a label wins, as in the renderer.
    if (
      node.type === "definition" &&
      node.identifier &&
      node.url !== undefined &&
      !definitions.has(node.identifier)
    )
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
        unclear: ambiguous(node),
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
  /** The SHA-256 of each published file's bytes, as validated. */
  hashes: Map<string, string>;
}

const sha256 = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");

/** UTF-8 text with no NUL, or null: a file the renderer reads as text must be exactly that. */
function plainText(buf: Buffer): string | null {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
    return text.includes("\0") ? null : text;
  } catch {
    return null;
  }
}

/** Whether anything, a link included, is at `rel`. */
function present(cwd: string, rel: string): boolean {
  try {
    lstatSync(path.join(cwd, rel));
    return true;
  } catch {
    return false;
  }
}

/** Every check before the build. Diagnostics name a file by role, never by its name. */
export function checkPost(
  cwd: string,
  slug: string,
  options: { privateList: boolean }
): Report {
  const file = `content/blog/${slug}.mdx`;
  const POST = "post";
  const report: Report = {
    failures: [],
    amounts: [],
    figuresAllowed: false,
    title: "",
    category: "",
    privateListChecked: false,
    publish: [],
    hashes: new Map(),
  };
  const fail = (label: string, line: number, rule: string, message: string) =>
    report.failures.push({ file: label, line, rule, message });

  let entries: PrivateEntry[] | null = null;
  if (options.privateList) {
    try {
      entries = readPrivateList();
      report.privateListChecked = true;
    } catch (error) {
      const why =
        error instanceof Refusal ? error.message : "the list cannot be read";
      fail(
        POST,
        0,
        "private-list",
        `${why}. Fix: set PREFLIGHT_PRIVATE_LIST to your private list, a UTF-8 file outside the repo, or pass --no-private-list in CI`
      );
    }
  }

  if (!POST_SLUG.test(slug) || RESERVED_POST_SLUGS.includes(slug)) {
    fail(
      POST,
      1,
      "frontmatter",
      "the slug is not usable: use lowercase words and dashes, not work or life"
    );
    return report;
  }
  const problem = notPlain(cwd, file, true);
  if (problem) {
    fail(POST, 1, "file-access", `the post file ${problem}`);
    return report;
  }
  const bytes = readBytes(cwd, file);
  if (!bytes) {
    fail(POST, 1, "file-access", "the post file cannot be read");
    return report;
  }
  const text = plainText(bytes);
  if (text === null) {
    fail(
      POST,
      1,
      "encoding",
      "the post file is not plain UTF-8 text (invalid bytes or a NUL byte)"
    );
    return report;
  }
  report.hashes.set(file, sha256(bytes));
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
    fail(POST, 1, "frontmatter", "missing opening or closing --- delimiter");
  } else {
    let parsed: unknown = null;
    let readable = true;
    try {
      parsed =
        parseYaml(matter(lines.join("\n"), {}).matter, { schema: "core" }) ??
        {};
    } catch {
      readable = false;
      fail(POST, 1, "frontmatter", "the frontmatter is not valid YAML");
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
            POST,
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
              POST,
              keyLine("projectSlug"),
              "frontmatter",
              "projectSlug: names no project in content/projects/"
            );
          }
        }
        if (post.cover && !post.cover.src.startsWith(`/blog/${slug}/`)) {
          fail(
            POST,
            keyLine("cover"),
            "frontmatter",
            "cover.src: must be under this post's /blog/<slug>/ folder"
          );
        }
      }
    }
  }
  if (typeof data.title === "string") report.title = data.title.slice(0, 120);
  if (typeof data.category === "string")
    report.category = data.category.slice(0, 20);
  report.figuresAllowed = data.madeUpFigures === true;

  // The post's own folder: the manifest and the variants it lists, nothing else.
  const folder = `public/blog/${slug}`;
  const manifestRel = `${folder}/photos.json`;
  const own: string[] = [];
  const folderProblem = present(cwd, folder)
    ? notPlain(cwd, folder, false)
    : null;
  const allowed = new Set<string>();
  const variantSrcs = new Set<string>();
  /** The role label of a file in the folder: the manifest, or photo-<n> in name order. */
  const labels = new Map<string, string>();
  if (folderProblem) {
    fail("photos", 0, "file-access", `the photo folder ${folderProblem}`);
  } else if (present(cwd, folder)) {
    const found = filesUnder(cwd, folder);
    if (found.broken)
      fail("photos", 0, "file-access", "the photo folder cannot be listed");
    own.push(...found.files.sort());
    let n = 0;
    for (const rel of own)
      labels.set(rel, rel === manifestRel ? "manifest" : `photo-${++n}`);
  }
  const labelOf = (rel: string) =>
    rel === file ? POST : (labels.get(rel) ?? "photos");

  if (own.length) {
    allowed.add(manifestRel);
    const why = own.includes(manifestRel)
      ? notPlain(cwd, manifestRel, true)
      : "is missing";
    const raw = why ? null : readBytes(cwd, manifestRel);
    if (why) {
      fail("manifest", 0, "staging", `photos.json ${why}`);
    } else if (!raw) {
      fail("manifest", 0, "file-access", "photos.json cannot be read");
    } else {
      const manifestText = plainText(raw);
      let manifest: unknown = null;
      try {
        manifest = manifestText === null ? null : JSON.parse(manifestText);
      } catch {
        manifest = null;
      }
      if (manifestText === null) {
        fail("manifest", 0, "encoding", "photos.json is not plain UTF-8 text");
      } else if (
        !manifest ||
        typeof manifest !== "object" ||
        typeof (manifest as { photos?: unknown }).photos !== "object" ||
        (manifest as { photos?: unknown }).photos === null
      ) {
        fail(
          "manifest",
          0,
          "staging",
          "photos.json is not a valid photo manifest"
        );
      } else {
        const variantPath = new RegExp(
          `^/blog/${slug}/[A-Za-z0-9][A-Za-z0-9._-]*\\.webp$`
        );
        const photos = (
          manifest as { photos: Record<string, { variants?: unknown }> }
        ).photos;
        for (const photo of Object.values(photos)) {
          const variants = Array.isArray(photo?.variants)
            ? photo.variants
            : null;
          if (!variants || variants.length === 0) {
            fail(
              "manifest",
              0,
              "staging",
              "a photo in photos.json lists no variants"
            );
            continue;
          }
          for (const v of variants as {
            src?: unknown;
            width?: unknown;
            height?: unknown;
          }[]) {
            const ok =
              typeof v?.src === "string" &&
              variantPath.test(v.src) &&
              Number.isInteger(v.width) &&
              (v.width as number) > 0 &&
              Number.isInteger(v.height) &&
              (v.height as number) > 0;
            if (!ok) {
              fail(
                "manifest",
                0,
                "staging",
                "a variant in photos.json is not a .webp in this post's folder with whole-number dimensions"
              );
              continue;
            }
            const src = v.src as string;
            const rel = `public${src}`;
            variantSrcs.add(src);
            allowed.add(rel);
            if (!own.includes(rel)) {
              fail(
                "manifest",
                0,
                "staging",
                "a variant listed in photos.json is missing from the folder"
              );
            }
          }
        }
        report.hashes.set(manifestRel, sha256(raw));
      }
    }
    for (const rel of own) {
      if (!allowed.has(rel)) {
        fail(
          labelOf(rel),
          0,
          "staging",
          "this file is not a variant listed in photos.json, so the hand-off would not publish it: remove it, or make it with npm run photos"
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
      POST,
      1,
      "frontmatter",
      "the MDX cannot be parsed, so its images cannot be checked"
    );
  } else {
    used.push(...found);
  }

  for (const image of used) {
    const who = image.kind;
    if (image.unclear) {
      fail(
        POST,
        image.line,
        "image-source",
        `${who} repeats or spreads its properties, so what it renders cannot be checked`
      );
    }
    if (image.alt === null || image.alt.trim() === "") {
      fail(POST, image.line, "alt", `${who} has no alt text`);
    } else if (isPlaceholder(image.alt)) {
      fail(POST, image.line, "alt", `${who} still has TODO alt text`);
    }
    if (typeof image.caption === "string" && isPlaceholder(image.caption)) {
      fail(POST, image.line, "alt", `${who} still has a TODO caption`);
    }
    const src = image.src;
    if (src === null || src.trim() === "") {
      fail(POST, image.line, "image-source", `${who} has no readable src`);
    } else if (image.kind === "Photo" || image.kind === "cover") {
      if (!src.startsWith(`/blog/${slug}/`) || !variantSrcs.has(src)) {
        fail(
          POST,
          image.line,
          "image-source",
          `${who} source is not a variant listed in photos.json: process it with npm run photos`
        );
      }
    } else if (!CLOUDINARY.test(src)) {
      fail(
        POST,
        image.line,
        "image-source",
        publicPath(src) !== null
          ? `${who} source is a local file, which the site does not render as a Markdown image or <img>: process it with npm run photos and use <Photo>`
          : `${who} source cannot be verified: only the studio's Cloudinary account is allowed`
      );
    }
  }

  // Image metadata: every variant, and every local image the post refers to.
  const seenMeta = new Set<string>();
  const checkFile = (rel: string, label: string, line: number) => {
    if (seenMeta.has(`${rel}:${label}:${line}`)) return;
    seenMeta.add(`${rel}:${label}:${line}`);
    const why = notPlain(cwd, rel, true);
    if (why) {
      fail(label, line, "file-access", `an image file ${why}`);
      return;
    }
    const buf = readBytes(cwd, rel);
    if (!buf) {
      fail(label, line, "file-access", "an image file cannot be read");
      return;
    }
    if (checkImage(rel, buf).length) {
      fail(
        label,
        line,
        "image-metadata",
        "the image carries metadata or a structure the allowlist refuses; run npx tsx scripts/image-metadata.ts on it to see which"
      );
    }
  };
  for (const image of used) {
    const rel = image.src ? publicPath(image.src) : null;
    if (rel && !own.includes(rel)) checkFile(rel, POST, image.line);
  }
  for (const rel of own) {
    if (allowed.has(rel) && rel !== manifestRel)
      checkFile(rel, labelOf(rel), 0);
    else if (!allowed.has(rel)) {
      const buf = notPlain(cwd, rel, true) ? null : readBytes(cwd, rel);
      if (buf && isImageCandidate(rel, buf)) checkFile(rel, labelOf(rel), 0);
    }
  }

  // The denylist and the private list, over the post, its files and their names.
  const scanned: { rel: string; buf: Buffer | null; asText: boolean }[] = [
    { rel: file, buf: bytes, asText: true },
    ...own.map((rel) => ({
      rel,
      buf: notPlain(cwd, rel, true) ? null : readBytes(cwd, rel),
      asText: rel === manifestRel,
    })),
  ];
  const seen = new Set<string>();
  const hit = (label: string, line: number, rule: string, message: string) => {
    const key = `${label}:${line}:${rule}:${message}`;
    if (seen.has(key)) return;
    seen.add(key);
    fail(label, line, rule, message);
  };
  for (const { rel, buf, asText } of scanned) {
    const label = labelOf(rel);
    for (const h of scanLine(rel, path.posix.basename(rel), 0)) {
      hit(
        label,
        0,
        "denylist",
        `the file name matches the denylist rule "${h.rule}"`
      );
    }
    if (entries) {
      for (const h of findPrivate(rel, rel, entries)) {
        hit(label, 0, "private-list", `the file name matches a ${h.rule}`);
      }
    }
    if (!buf) continue;
    // A file the renderer reads as text is scanned whatever bytes it holds;
    // any other file is scanned as text unless it is binary.
    const binary = !asText && buf.subarray(0, 8000).includes(0);
    if (!binary) {
      buf
        .toString("utf8")
        .split(/\r?\n/)
        .forEach((l, i) => {
          for (const h of scanLine(rel, l, i + 1)) {
            hit(
              label,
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
          hit(
            label,
            binary ? 0 : h.line,
            "private-list",
            `matches a ${h.rule}`
          );
        }
    }
  }

  // Currency.
  report.amounts = findAmounts(text);
  if (!report.figuresAllowed) {
    for (const amount of report.amounts) {
      fail(
        POST,
        amount.line,
        "currency",
        "a currency amount appears; remove it, or set madeUpFigures: true if it is made up"
      );
    }
  }
  if (!report.failures.length) {
    report.publish = [file, ...own].sort();
    for (const rel of own) {
      if (!report.hashes.has(rel)) {
        const buf = readBytes(cwd, rel);
        if (!buf) {
          fail(
            labelOf(rel),
            0,
            "file-access",
            "a published file cannot be read"
          );
          report.publish = [];
        } else report.hashes.set(rel, sha256(buf));
      }
    }
  }
  return report;
}

// ---------------------------------------------------------------------------
// The hand-off.

/** Runs a command without the GIT_* variables a hook may have leaked; stdout as bytes. */
function run(cwd: string, cmd: string, args: string[], input?: string) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|PREFIX|COMMON_DIR)$/.test(key)) {
      delete env[key];
    }
  }
  const r = spawnSync(cmd, args, { cwd, env, input });
  return {
    status: r.status,
    bytes: r.stdout ?? Buffer.alloc(0),
    stdout: (r.stdout ?? Buffer.alloc(0)).toString("utf8"),
  };
}

const sameList = (a: string, b: string[]) =>
  JSON.stringify(a.split("\n").filter(Boolean).sort()) ===
  JSON.stringify([...b].sort());

/** Config that could redirect a fetch or add refs to a push, neutralised on the command line. */
const GIT = [
  "git",
  "--literal-pathspecs",
  "-c",
  "push.followTags=false",
  "-c",
  "push.default=nothing",
  "-c",
  "remote.origin.mirror=false",
  "-c",
  "fetch.prune=false",
  "-c",
  "fetch.pruneTags=false",
  "-c",
  "remote.origin.tagOpt=--no-tags",
];

function handOff(
  cwd: string,
  slug: string,
  report: Report,
  out: (s: string) => void,
  err: (s: string) => void
): number {
  const branch = `seth/post-${slug}`;
  const refspec = `refs/heads/${branch}:refs/heads/${branch}`;
  const stop = (why: string) => {
    err(`preflight: hand-off stopped: ${why}`);
    return 1;
  };
  const g = (...args: string[]) => run(cwd, GIT[0], [...GIT.slice(1), ...args]);
  const paths = report.publish;
  if (!report.privateListChecked || !paths.length) {
    return stop(
      "every check, the private list included, must have run and passed"
    );
  }

  // What passed validation is what is published: a build that rewrote a file stops it.
  for (const rel of paths) {
    const buf = readBytes(cwd, rel);
    if (!buf || sha256(buf) !== report.hashes.get(rel)) {
      return stop(
        "a file changed after it was validated (did the build rewrite it?); run pre-flight again"
      );
    }
  }

  const fetched = g(
    "fetch",
    "--no-tags",
    "--no-recurse-submodules",
    "origin",
    "refs/heads/main"
  );
  if (fetched.status !== 0) return stop("origin main could not be fetched");
  const base = g(
    "rev-parse",
    "--verify",
    "-q",
    "FETCH_HEAD^{commit}"
  ).stdout.trim();
  if (!/^[0-9a-f]{40,64}$/.test(base))
    return stop("origin main could not be resolved");
  const dirty = g("status", "--porcelain", "--untracked-files=no");
  if (dirty.status !== 0 || dirty.stdout.trim())
    return stop(
      "tracked files are changed or staged; commit or stash them first"
    );
  if (g("rev-parse", "--verify", "-q", `refs/heads/${branch}`).status === 0)
    return stop("the post branch already exists here");
  const remote = g(
    "ls-remote",
    "--exit-code",
    "--heads",
    "origin",
    `refs/heads/${branch}`
  );
  if (remote.status !== 2)
    return stop(
      "the post branch already exists on origin, or origin cannot be asked"
    );

  const head = g("rev-parse", "--abbrev-ref", "HEAD").stdout.trim();
  const returnTo =
    head === "HEAD" ? g("rev-parse", "HEAD").stdout.trim() : head;
  /** Undoes the local branch, so a refusal leaves nothing behind. */
  const abort = (why: string) => {
    g("reset", "-q");
    g("switch", "-q", returnTo);
    g("branch", "-D", branch);
    return stop(why);
  };
  const bytesMatch = (ref: string) =>
    paths.every((rel) => {
      const blob = g("cat-file", "blob", `${ref}${rel}`);
      return blob.status === 0 && sha256(blob.bytes) === report.hashes.get(rel);
    });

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

  if (g("switch", "-c", branch, "--no-track", base).status !== 0)
    return stop("the branch could not be made");
  if (g("add", "--", ...paths).status !== 0)
    return abort("the files could not be staged");
  const staged = g("diff", "--cached", "--name-only");
  if (!sameList(staged.stdout, paths) || !bytesMatch(":"))
    return abort("the staged files differ from the validated files");
  if (g("commit", "-q", "-m", title).status !== 0)
    return abort("the commit could not be made");
  const parents = g("rev-list", "--parents", "-n", "1", "HEAD")
    .stdout.trim()
    .split(" ");
  const files = g("diff", "--name-only", base, "HEAD");
  if (
    parents.length !== 2 ||
    parents[1] !== base ||
    !sameList(files.stdout, paths) ||
    !bytesMatch("HEAD:")
  )
    return abort(
      "the commit differs from the validated files or is not one commit on origin main; nothing was pushed"
    );
  const sha = parents[0];

  const pushed = g(
    "push",
    "--no-follow-tags",
    "--set-upstream",
    "origin",
    refspec
  );
  if (pushed.status !== 0) return stop("the push failed");
  const there = g(
    "ls-remote",
    "--heads",
    "origin",
    `refs/heads/${branch}`
  ).stdout.split(/\s+/)[0];
  if (there !== sha)
    return stop("the pushed branch is not the validated commit");
  const pr = run(
    cwd,
    "gh",
    ["pr", "create", "--title", title, "--body-file", "-"],
    body
  );
  if (pr.status !== 0) return stop("the pull request could not be opened");
  const url = pr.stdout
    .split("\n")
    .map((l) => l.trim())
    .reverse()
    .find((l) => /^https?:\/\/\S+$/.test(l));
  out("preflight: opened a pull request for the owner's read");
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
