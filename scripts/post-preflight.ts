/**
 * Pre-flight for a drafted post, and the hand-off after it:
 *
 *   npm run preflight -- <slug> [--dry-run] [--no-private-list]
 *
 * Every check is deterministic and prints one line per failure,
 * `<file>:<line>: <rule>: <what is wrong>`, never the private text itself.
 * The checks, in order:
 *
 *   frontmatter     lib/posts-schema.ts, plus the project and cover path
 *   image-metadata  every image the post uses, and every file in
 *                   public/blog/<slug>/, through scripts/image-metadata.ts
 *   alt             every <Photo>, cover and Markdown image has alt text
 *   denylist        PRV-1's committed denylist (e2e/support/denylist.ts)
 *   private-list    the owner's literals, a file outside the repo named by
 *                   PREFLIGHT_PRIVATE_LIST (--no-private-list skips only this)
 *   currency        no amount unless the frontmatter sets madeUpFigures: true
 *   build           PREFLIGHT_BUILD_CMD, or `npm run build`; last, and only
 *                   when every check before it passed
 *
 * After a pass, and without --dry-run, the hand-off stages the draft and its
 * photos, branches `seth/post-<slug>`, makes a one-line commit, pushes it and
 * opens a pull request for the owner's read. Nothing here merges anything.
 */
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import matter from "gray-matter";
import { parse as parseYaml } from "yaml";
import { scanLine } from "../e2e/support/denylist";
import {
  POST_CATEGORIES,
  POST_SLUG,
  RESERVED_POST_SLUGS,
  postFrontmatterSchema,
} from "../lib/posts-schema";
import { checkImage, isImageCandidate } from "./image-metadata";
import { Refusal, findPrivate, readPrivateList } from "./privacy-scan";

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

const PLACEHOLDER = /TODO/;

/** A currency amount: a symbol or code with digits, or digits with a currency word. */
const AMOUNT = new RegExp(
  [
    String.raw`[$€£¥₱₹₩]\s?\d[\d,]*(?:\.\d+)?(?:\s?[kmb]\b)?`,
    String.raw`\b(?:usd|php|eur|gbp|jpy|aud|cad|sgd)\s?\d[\d,]*(?:\.\d+)?`,
    String.raw`\d[\d,]*(?:\.\d+)?\s?(?:usd|php|eur|gbp|jpy|aud|cad|sgd|pesos?|dollars?|euros?|bucks)\b`,
  ].join("|"),
  "gi"
);

/** Every currency amount in a text, with its line. */
export function findAmounts(text: string): Amount[] {
  const found: Amount[] = [];
  text.split(/\r?\n/).forEach((content, i) => {
    for (const match of content.matchAll(AMOUNT)) {
      found.push({ line: i + 1, text: match[0].trim() });
    }
  });
  return found;
}

/** The lines with each fenced code block emptied, so line numbers stay put. */
function maskFences(lines: string[]): string[] {
  let fence: string | null = null;
  return lines.map((line) => {
    const open = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (open && open[1][0] === fence[0] && open[1].length >= fence.length) {
        fence = null;
      }
      return "";
    }
    if (open) {
      fence = open[1];
      return "";
    }
    return line;
  });
}

interface Tag {
  line: number;
  attrs: Map<string, string | null>;
}

const isSpace = (c: string | undefined) => c !== undefined && /\s/.test(c);

/**
 * Every `<Photo ...>` in a text. An attribute written as a quoted string has
 * its text; any other form (`alt={...}`, a bare word) is null, because
 * next-mdx-remote drops expressions.
 */
function photoTags(text: string): Tag[] {
  const tags: Tag[] = [];
  for (const open of text.matchAll(/<Photo(?=[\s/>])/g)) {
    let i = open.index + open[0].length;
    const attrs = new Map<string, string | null>();
    while (i < text.length) {
      while (isSpace(text[i])) i++;
      if (i >= text.length || text[i] === ">" || text.startsWith("/>", i)) {
        break;
      }
      const name = /^[A-Za-z_:][\w:.-]*/.exec(text.slice(i))?.[0];
      if (!name) {
        i++;
        continue;
      }
      i += name.length;
      while (isSpace(text[i])) i++;
      if (text[i] !== "=") {
        attrs.set(name, null);
        continue;
      }
      i++;
      while (isSpace(text[i])) i++;
      const quote = text[i];
      if (quote === '"' || quote === "'") {
        const end = text.indexOf(quote, i + 1);
        const stop = end === -1 ? text.length : end;
        attrs.set(name, text.slice(i + 1, stop));
        i = stop + 1;
      } else if (quote === "{") {
        let depth = 0;
        for (; i < text.length; i++) {
          if (text[i] === "{") depth++;
          if (text[i] === "}" && --depth === 0) break;
        }
        attrs.set(name, null);
        i++;
      } else {
        attrs.set(name, null);
        i += /^[^\s/>]*/.exec(text.slice(i))![0].length;
      }
    }
    tags.push({ line: text.slice(0, open.index).split("\n").length, attrs });
  }
  return tags;
}

interface UsedImage {
  line: number;
  src: string;
  /** The alt text; null when it is missing or not a plain string. */
  alt: string | null;
  kind: "Photo" | "Markdown image" | "cover";
  caption?: string | null;
}

/** A site-relative image URL as a path under `public/`; null for anything else. */
function publicPath(src: string): string | null {
  if (!src.startsWith("/") || src.startsWith("//")) return null;
  try {
    return path.posix.join(
      "public",
      decodeURIComponent(src.replace(/[?#].*$/, ""))
    );
  } catch {
    return null;
  }
}

function checkFrontmatter(
  file: string,
  slug: string,
  lines: string[],
  closing: number,
  cwd: string
): { failures: Failure[]; data: Record<string, unknown> } {
  const failures: Failure[] = [];
  const fail = (line: number, message: string) =>
    failures.push({ file, line, rule: "frontmatter", message });
  const exact = (l: string) => l.replace(/\r$/, "") === "---";
  if (!exact(lines[0] ?? "") || closing < 1 || !exact(lines[closing])) {
    fail(1, "missing opening or closing --- delimiter");
    return { failures, data: {} };
  }
  const keyLine = (key: string) => {
    const at = lines
      .slice(0, closing)
      .findIndex((l) => new RegExp(`^${key}\\s*:`).test(l));
    return at === -1 ? 1 : at + 1;
  };
  let data: unknown;
  try {
    data =
      parseYaml(matter(lines.join("\n"), {}).matter, { schema: "core" }) ?? {};
  } catch (error) {
    fail(1, error instanceof Error ? error.message.split("\n")[0] : "bad YAML");
    return { failures, data: {} };
  }
  const result = postFrontmatterSchema.safeParse(data);
  if (!result.success) {
    for (const issue of result.error.issues) {
      const field = issue.path.join(".") || "(root)";
      const allowed =
        field === "category" ? ` (allowed: ${POST_CATEGORIES.join(", ")})` : "";
      fail(
        keyLine(String(issue.path[0] ?? "")),
        `${field}: ${issue.message}${allowed}`
      );
    }
    return { failures, data: (data ?? {}) as Record<string, unknown> };
  }
  const post = result.data;
  if (post.projectSlug) {
    const projects = path.join(cwd, "content/projects");
    const known = existsSync(projects)
      ? readdirSync(projects)
          .filter((f) => f.endsWith(".mdx"))
          .map((f) => f.replace(/\.mdx$/, ""))
      : [];
    if (!known.includes(post.projectSlug)) {
      fail(
        keyLine("projectSlug"),
        `projectSlug: no project "${post.projectSlug}"`
      );
    }
  }
  if (post.cover && !post.cover.src.startsWith(`/blog/${slug}/`)) {
    fail(keyLine("cover"), `cover.src: must be under /blog/${slug}/`);
  }
  return { failures, data: post as unknown as Record<string, unknown> };
}

/** Every file under a folder, recursively, as repo-relative paths. */
function filesUnder(cwd: string, rel: string): string[] {
  const dir = path.join(cwd, rel);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const child = path.posix.join(rel, entry.name);
    return entry.isDirectory() ? filesUnder(cwd, child) : [child];
  });
}

export interface Report {
  failures: Failure[];
  amounts: Amount[];
  figuresAllowed: boolean;
  title: string;
  category: string;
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
  };
  const fail = (f: string, line: number, rule: string, message: string) =>
    report.failures.push({ file: f, line, rule, message });

  if (!POST_SLUG.test(slug) || RESERVED_POST_SLUGS.includes(slug)) {
    fail(
      file,
      1,
      "frontmatter",
      `"${slug}" is not a usable post slug: use lowercase words and dashes, not work or life`
    );
    return report;
  }
  const full = path.join(cwd, file);
  if (!existsSync(full)) {
    fail(file, 1, "frontmatter", "the post file does not exist");
    return report;
  }
  const text = readFileSync(full, "utf8");
  const lines = text.replace(/^﻿/, "").split("\n");
  const closing = lines.findIndex((l, i) => i > 0 && l.startsWith("---"));

  // 1. Frontmatter.
  const front = checkFrontmatter(file, slug, lines, closing, cwd);
  report.failures.push(...front.failures);
  const data = front.data;
  if (typeof data.title === "string") report.title = data.title;
  if (typeof data.category === "string") report.category = data.category;
  report.figuresAllowed = data.madeUpFigures === true;

  // The images the post uses.
  const bodyStart = closing > 0 ? closing + 1 : 0;
  const body = maskFences(lines).map((l, i) => (i < bodyStart ? "" : l));
  const used: UsedImage[] = [];
  const cover = data.cover as { src?: unknown; alt?: unknown } | undefined;
  if (cover && typeof cover === "object") {
    used.push({
      line: lines.findIndex((l) => /^cover\s*:/.test(l)) + 1 || 1,
      src: typeof cover.src === "string" ? cover.src : "",
      alt: typeof cover.alt === "string" ? cover.alt : null,
      kind: "cover",
    });
  }
  for (const tag of photoTags(body.join("\n"))) {
    used.push({
      line: tag.line,
      src: tag.attrs.get("src") ?? "",
      alt: tag.attrs.get("alt") ?? null,
      caption: tag.attrs.get("caption"),
      kind: "Photo",
    });
  }
  body.forEach((content, i) => {
    for (const m of content.matchAll(/!\[([^\]]*)\]\(\s*([^)\s]+)[^)]*\)/g)) {
      used.push({ line: i + 1, src: m[2], alt: m[1], kind: "Markdown image" });
    }
  });

  // 3. Alt text, and caption placeholders left behind.
  for (const image of used) {
    const shown = image.src || "(no src)";
    if (image.alt === null || image.alt.trim() === "") {
      fail(file, image.line, "alt", `${image.kind} ${shown} has no alt text`);
    } else if (PLACEHOLDER.test(image.alt)) {
      fail(
        file,
        image.line,
        "alt",
        `${image.kind} ${shown} still has TODO alt text`
      );
    }
    if (typeof image.caption === "string" && PLACEHOLDER.test(image.caption)) {
      fail(
        file,
        image.line,
        "alt",
        `${image.kind} ${shown} still has a TODO caption`
      );
    }
  }

  // 2. Image metadata: every image the post uses, every file in its folder.
  const checked = new Set<string>();
  const checkFile = (rel: string, at: { file: string; line: number }) => {
    if (checked.has(rel)) return;
    checked.add(rel);
    const abs = path.join(cwd, rel);
    let stat;
    try {
      stat = lstatSync(abs);
    } catch {
      fail(at.file, at.line, "image-metadata", `${rel} does not exist`);
      return;
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      fail(at.file, at.line, "image-metadata", `${rel} is not a plain file`);
      return;
    }
    for (const problem of checkImage(rel, readFileSync(abs))) {
      fail(at.file, at.line, "image-metadata", `${rel}: ${problem}`);
    }
  };
  for (const image of used) {
    const rel = publicPath(image.src);
    if (!rel) continue;
    if (path.relative("public", rel).startsWith("..")) {
      fail(file, image.line, "image-metadata", `${image.src} leaves public/`);
      continue;
    }
    checkFile(rel, { file, line: image.line });
  }
  const own = filesUnder(cwd, `public/blog/${slug}`);
  for (const rel of own) {
    const stat = lstatSync(path.join(cwd, rel));
    if (
      stat.isSymbolicLink() ||
      isImageCandidate(rel, readFileSync(path.join(cwd, rel)))
    ) {
      checkFile(rel, { file: rel, line: 0 });
    }
  }

  // 4 and 5. The denylist and the owner's private list, over the post and
  // everything generated for it.
  let entries: ReturnType<typeof readPrivateList> | null = null;
  if (options.privateList) {
    try {
      entries = readPrivateList();
    } catch (error) {
      const why =
        error instanceof Refusal ? error.message : "the list cannot be read";
      fail(
        file,
        0,
        "private-list",
        `${why}. Fix: set PREFLIGHT_PRIVATE_LIST to your private list, a UTF-8 file outside the repo, or pass --no-private-list in CI`
      );
    }
  }
  const scanned = [
    { rel: file, buf: Buffer.from(text) },
    ...own
      .filter((rel) => lstatSync(path.join(cwd, rel)).isFile())
      .map((rel) => ({ rel, buf: readFileSync(path.join(cwd, rel)) })),
  ];
  for (const { rel, buf } of scanned) {
    const binary = buf.subarray(0, 8000).includes(0);
    const content = buf.toString(binary ? "latin1" : "utf8");
    if (!binary) {
      content.split(/\r?\n/).forEach((l, i) => {
        for (const hit of scanLine(rel, l, i + 1)) {
          fail(
            hit.file,
            hit.line,
            "denylist",
            `matches the denylist rule "${hit.rule}"`
          );
        }
      });
    }
    if (entries) {
      for (const hit of findPrivate(rel, content, entries)) {
        fail(hit.file, hit.line, "private-list", `matches a ${hit.rule}`);
      }
    }
  }

  // 6. Currency.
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
  return report;
}

/** Runs a command without the GIT_* variables a hook may have leaked. */
function run(cwd: string, cmd: string, args: string[], input?: string) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|PREFIX|COMMON_DIR)$/.test(key)) {
      delete env[key];
    }
  }
  const r = spawnSync(cmd, args, { cwd, env, input, encoding: "utf8" });
  return { status: r.status, output: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

function handOff(
  cwd: string,
  slug: string,
  report: Report,
  out: (s: string) => void,
  err: (s: string) => void
): number {
  const branch = `seth/post-${slug}`;
  const step = (label: string, cmd: string, args: string[], input?: string) => {
    const r = run(cwd, cmd, args, input);
    if (r.status !== 0) {
      err(`preflight: hand-off stopped at ${label}:\n${r.output.trim()}`);
      return false;
    }
    return true;
  };
  const staged = run(cwd, "git", ["diff", "--cached", "--name-only"]);
  if (staged.status !== 0 || staged.output.trim()) {
    err(
      "preflight: hand-off stopped: something else is already staged; commit or unstage it first"
    );
    return 1;
  }
  if (run(cwd, "git", ["rev-parse", "--verify", "-q", branch]).status === 0) {
    err(`preflight: hand-off stopped: branch ${branch} already exists`);
    return 1;
  }
  const paths = [`content/blog/${slug}.mdx`];
  if (existsSync(path.join(cwd, "public/blog", slug))) {
    paths.push(`public/blog/${slug}`);
  }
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
  const ok =
    step("branch", "git", ["switch", "-c", branch]) &&
    step("stage", "git", ["add", "--", ...paths]) &&
    step("commit", "git", ["commit", "-q", "-m", title]) &&
    step("push", "git", ["push", "-u", "origin", branch]) &&
    step(
      "pull request",
      "gh",
      ["pr", "create", "--title", title, "--body-file", "-"],
      body
    );
  if (!ok) return 1;
  out(`preflight: opened a pull request from ${branch} for the owner's read`);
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
  const unknown = flags.find(
    (f) => !["--dry-run", "--no-private-list"].includes(f)
  );
  if (unknown || positional.length !== 1) {
    err(
      `preflight: ${unknown ? `unknown flag ${unknown}; ` : ""}usage: npm run preflight -- <slug> [--dry-run] [--no-private-list]`
    );
    return 2;
  }
  const slug = positional[0];
  const privateList = !flags.includes("--no-private-list");
  if (!privateList) {
    out(
      "preflight: --no-private-list: the private list check was SKIPPED (CI mode)"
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

  // 7. The build, last.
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
