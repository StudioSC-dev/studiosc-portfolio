/**
 * Photos for a post, in one command:
 *
 *   npm run photos -- <post-slug> <photo>...
 *
 * Reads each JPEG, PNG or WebP where it is (originals are never copied into
 * the repo), turns it upright, strips every byte of metadata, and writes
 * `public/blog/<post-slug>/<name>-800.webp` and `<name>-1600.webp`, never wider
 * than the original, plus `photos.json` there: each variant's URL and its
 * encoded size, which lib/image-loader.ts serves the post's photos from.
 * Every output is checked with scripts/image-metadata.ts before anything is
 * kept, and a `<Gallery>` to paste into the post is printed.
 *
 * Nothing is written to public/ unless every photo passed: the variants are
 * made and checked in a temporary directory first.
 */
import {
  closeSync,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { POST_SLUG, RESERVED_POST_SLUGS } from "../../lib/posts-schema";
import { checkImage } from "../image-metadata";
import { writeVariants, type Variant } from "./core";

/** The widths a post photo is published at (`<name>-<width>.webp`). */
export const POST_WIDTHS = [800, 1600] as const;

/** Where a post's variants and manifest live, relative to the repo root. */
export const POST_PUBLIC = "public/blog";
export const POST_MANIFEST = "photos.json";

export const PLACEHOLDER_ALT = "TODO: describe this photo";
export const PLACEHOLDER_CAPTION = "TODO: caption";

export interface PostManifest {
  note: string;
  /** Keyed by photo name; each photo's variants, narrowest first. */
  photos: Record<string, { variants: Variant[] }>;
}

export interface RunOptions {
  /** The repo root: `public/blog/` is under it, relative inputs resolve from it. */
  cwd: string;
  /** The command's arguments: the post slug, then the photos. */
  args: string[];
  /** Tells why an image carries metadata; empty when it passes. */
  check?: (file: string, buf: Buffer) => string[];
  out: (text: string) => void;
  err: (text: string) => void;
  /** Test hook, called as a publish reaches each step: a throw simulates a failure there. */
  onPublish?: (step: "encoded" | "staged" | "swapping" | "restoring") => void;
}

type Kind = "jpeg" | "png" | "webp";

/** What the bytes are, or why they are refused. */
function kindOf(buf: Buffer): Kind | string {
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpeg";
  if (buf.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")))
    return "png";
  const head = buf.toString("latin1", 0, 16);
  if (head.startsWith("RIFF") && head.slice(8, 12) === "WEBP") return "webp";
  if (
    head.slice(4, 8) === "ftyp" &&
    /^(hei[cmsx]|hev[cmsx]|mif1|msf1)$/.test(head.slice(8, 12))
  )
    return "heic";
  return "unsupported";
}

/** `IMG 0042.JPG` -> `img-0042`: lowercase words and dashes, as writeVariants needs. */
function nameOf(file: string): string {
  return path
    .parse(file)
    .name.toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function readManifest(file: string): PostManifest | null {
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as PostManifest;
    return parsed && typeof parsed.photos === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * The first symbolic link on the output path (`public`, `public/blog`, the
 * post folder, or anything inside it), or the folder itself when it resolves
 * outside `public/blog/<slug>`; null when the path is plain.
 */
function symlinkOnOutputPath(cwd: string, slug: string): string | null {
  let at = cwd;
  for (const part of ["public", "blog", slug]) {
    at = path.join(at, part);
    let stat;
    try {
      stat = lstatSync(at);
    } catch {
      return null; // nothing there yet, so nothing to follow
    }
    if (stat.isSymbolicLink()) return path.relative(cwd, at);
  }
  for (const entry of readdirSync(at))
    if (lstatSync(path.join(at, entry)).isSymbolicLink())
      return path.relative(cwd, path.join(at, entry));
  const expected = path.join(realpathSync(cwd), POST_PUBLIC, slug);
  return realpathSync(at) === expected ? null : path.relative(cwd, at);
}

/** The `<Gallery>` to paste: one `<Photo>` per input; its src is the widest variant. */
function snippet(photos: { variants: Variant[] }[]): string {
  const lines = photos.map(({ variants }) => {
    const widest = variants[variants.length - 1];
    return `  <Photo src="${widest.src}" width="${widest.width}" height="${widest.height}" alt="${PLACEHOLDER_ALT}" caption="${PLACEHOLDER_CAPTION}" />`;
  });
  return `<Gallery>\n${lines.join("\n")}\n</Gallery>\n`;
}

/** Staging and backup folders a stopped run can leave beside a post folder. */
function leftoverNames(parent: string, slug: string): string[] {
  try {
    return readdirSync(parent)
      .filter((name) => name.startsWith(`.${slug}.new-`))
      .sort();
  } catch {
    return [];
  }
}

export async function runPhotos(options: RunOptions): Promise<number> {
  const { cwd, args, out, err } = options;
  const check = options.check ?? checkImage;
  const refuse = (message: string) => {
    err(`npm run photos: ${message}`);
    return 1;
  };

  const [slug, ...inputs] = args;
  if (slug === undefined)
    return refuse("usage: npm run photos -- <post-slug> <photo>...");
  if (!POST_SLUG.test(slug))
    return refuse(
      `"${slug}" is not a post slug: use lowercase words and dashes, like first-marathon`
    );
  if (RESERVED_POST_SLUGS.includes(slug))
    return refuse(
      `"${slug}" is reserved for the /blog/${slug} list: use the slug of the post the photos are for`
    );
  if (inputs.length === 0)
    return refuse(`no photos given: npm run photos -- ${slug} <photo>...`);

  // Read and judge every input before anything is made.
  const sources: { file: string; name: string; buf: Buffer }[] = [];
  for (const input of inputs) {
    const file = path.resolve(cwd, input);
    let buf: Buffer;
    try {
      buf = readFileSync(file);
    } catch {
      return refuse(`cannot read ${input}: check the path`);
    }
    const kind = kindOf(buf);
    if (kind === "heic")
      return refuse(
        `${input} is a HEIC photo, which cannot be decoded here: export it as JPEG first, then run this again`
      );
    if (kind === "unsupported")
      return refuse(`${input} is not a JPEG, PNG or WebP image`);
    try {
      await sharp(buf).metadata();
    } catch {
      return refuse(
        `${input} cannot be read as an image: is the file damaged?`
      );
    }
    const name = nameOf(input);
    if (!name)
      return refuse(
        `${input} has no usable name: rename it with letters or digits`
      );
    sources.push({ file: input, name, buf });
  }
  const seen = new Map<string, string>();
  for (const { file, name } of sources) {
    const clash = seen.get(name);
    if (clash)
      return refuse(
        `${clash} and ${file} would both write ${name}-${POST_WIDTHS[0]}.webp and ${name}-${POST_WIDTHS[1]}.webp: rename one of them`
      );
    seen.set(name, file);
  }

  const dir = path.join(cwd, POST_PUBLIC, slug);
  const parent = path.dirname(dir);
  const escaped = symlinkOnOutputPath(cwd, slug);
  if (escaped)
    return refuse(
      `${escaped} is a symbolic link, or the output path leads outside ${POST_PUBLIC}/${slug}: remove the link, then run this again`
    );

  // Everything this run creates is tracked by name, and only those exact
  // paths are ever removed.
  const lock = path.join(parent, `.${slug}.photos-lock`);
  const madeDirs: string[] = [];
  let lockHeld = false;
  let stage: string | undefined;
  let staged: string | undefined;
  try {
    // The output folders exist, plain, before anything is staged beside the
    // post folder, and a lock created exclusively there serialises the runs
    // for this post whatever their temporary directories are.
    for (const folder of [path.join(cwd, "public"), parent])
      try {
        mkdirSync(folder);
        madeDirs.push(folder);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    const parentReal = realpathSync(parent);
    const stillPlain = () =>
      symlinkOnOutputPath(cwd, slug) === null &&
      !lstatSync(parent).isSymbolicLink() &&
      realpathSync(parent) === parentReal;
    try {
      closeSync(openSync(lock, "wx"));
      lockHeld = true;
    } catch {
      const left = [`.${slug}.photos-lock`, ...leftoverNames(parent, slug)];
      return refuse(
        `another run is publishing ${POST_PUBLIC}/${slug} (or one stopped early): if none is running, delete ${left
          .map((name) => `${POST_PUBLIC}/${name}`)
          .join(", ")} and run this again`
      );
    }

    const manifestFile = path.join(dir, POST_MANIFEST);
    const manifest: PostManifest = readManifest(manifestFile) ?? {
      note: "Generated by npm run photos. Do not edit by hand.",
      photos: {},
    };
    // A file that is not one of this command's own would be overwritten.
    const ours = new Set(
      Object.values(manifest.photos).flatMap((p) =>
        p.variants.map((v) => path.basename(v.src))
      )
    );
    for (const { name } of sources)
      for (const width of POST_WIDTHS) {
        const file = `${name}-${width}.webp`;
        if (existsSync(path.join(dir, file)) && !ours.has(file))
          return refuse(
            `${POST_PUBLIC}/${slug}/${file} already exists and was not made by this command: rename the photo`
          );
      }

    // Make and check everything outside the repo first.
    stage = mkdtempSync(path.join(tmpdir(), "photos-"));
    const made: { name: string; variants: Variant[] }[] = [];
    for (const { file, name, buf } of sources) {
      let variants: Variant[];
      try {
        variants = await writeVariants(
          buf,
          name,
          stage,
          `/blog/${slug}`,
          POST_WIDTHS,
          { enlarge: false }
        );
      } catch {
        return refuse(`${file} cannot be decoded: is the file damaged?`);
      }
      made.push({ name, variants });
    }
    const rejected: string[] = [];
    for (const { variants } of made)
      for (const variant of variants) {
        const base = path.basename(variant.src);
        const problems = check(base, readFileSync(path.join(stage, base)));
        for (const problem of problems)
          rejected.push(`${POST_PUBLIC}/${slug}/${base}: ${problem}`);
      }
    if (rejected.length) {
      for (const line of rejected) err(line);
      return refuse(
        "a generated photo carries metadata or is not an allowed format, so nothing was written to public/"
      );
    }
    options.onPublish?.("encoded");

    // Build the new post folder beside the old one, in the same parent.
    if (!stillPlain())
      return refuse(
        `${POST_PUBLIC} changed while the photos were made (a symbolic link, or moved): nothing was written`
      );
    staged = mkdtempSync(path.join(parent, `.${slug}.new-`));
    if (existsSync(dir)) cpSync(dir, staged, { recursive: true });
    for (const { name, variants } of made) {
      for (const variant of variants)
        copyFileSync(
          path.join(stage, path.basename(variant.src)),
          path.join(staged, path.basename(variant.src))
        );
      manifest.photos[name] = { variants };
    }
    writeFileSync(
      path.join(staged, POST_MANIFEST),
      `${JSON.stringify(manifest, null, 2)}\n`
    );
    options.onPublish?.("staged");

    // Swap with renames. The old folder is kept until the new one is
    // confirmed in place, and when it cannot be put back it stays where it is.
    if (!stillPlain())
      return refuse(
        `${POST_PUBLIC} changed while the photos were made (a symbolic link, or moved): nothing was written`
      );
    const previous = `${staged}.old`;
    const hadOld = existsSync(dir);
    if (hadOld) renameSync(dir, previous);
    try {
      options.onPublish?.("swapping");
      renameSync(staged, dir);
      staged = undefined;
      if (!existsSync(manifestFile))
        throw new Error("the new folder is missing");
    } catch (error) {
      if (hadOld)
        try {
          options.onPublish?.("restoring");
          // The new folder is ours to remove only once it has been moved in.
          if (staged === undefined)
            rmSync(dir, { recursive: true, force: true });
          renameSync(previous, dir);
        } catch {
          err(
            `npm run photos: could not put ${POST_PUBLIC}/${slug} back: the previous folder is kept at ${previous}`
          );
        }
      throw error;
    }
    if (hadOld) rmSync(previous, { recursive: true, force: true });
    out(snippet(made));
    return 0;
  } finally {
    if (stage) rmSync(stage, { recursive: true, force: true });
    if (staged) rmSync(staged, { recursive: true, force: true });
    if (lockHeld) rmSync(lock, { force: true });
    for (const folder of madeDirs.reverse())
      try {
        rmdirSync(folder);
      } catch {
        // not empty: another run's files are in it
      }
  }
}

if (require.main === module) {
  runPhotos({
    cwd: process.cwd(),
    args: process.argv.slice(2),
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(`${text}\n`),
  }).then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    }
  );
}
