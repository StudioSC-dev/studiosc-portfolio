import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  expect,
  type Browser,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { test } from "./support/test";
import sharp from "sharp";
import { describe as describeFailure } from "../scripts/boards/compare";
import { stateName, type Sections } from "../scripts/boards/model";
import { rowStates } from "../scripts/boards/plan";
import { checkImage } from "../scripts/image-metadata";
import siteLoader from "../lib/image-loader";
import { parsePhoto } from "../components/gallery/PostGallery";
import { runPhotos } from "../scripts/photos/cli";
import {
  exifGpsSegment,
  jpegSegment,
  jpegWithSegment,
  xmpSegment,
} from "./support/dirty-images";
import { checkSiteWithDrawnLife } from "./support/drawn-life";
import { cleanEnv, git, prRange, ROOT, type PrRange } from "./support/git";
import { collectErrors, stubVercelInsights } from "./support/page";

/**
 * PRV-16: photos for posts (`npm run photos`) and the post `<Gallery>`.
 * Board: pages-post-life-desktop (1440) and pages-post-life-phone (390).
 */

const SIZES = {
  1440: { width: 1440, height: 900 },
  390: { width: 390, height: 844 },
} as const;
type Width = keyof typeof SIZES;
const WIDTHS = [1440, 390] as const;

const SPEC_FILE = "e2e/photos.spec.ts";
const SECTIONS = "docs/boards/sections.json";
const MERGED = "docs/boards/merged.json";
const POST = "content/blog/first-marathon.mdx";
const MARATHON = "/blog/first-marathon";
const MARATHON_DIR = "public/blog/first-marathon";
const TICKET = "docs/tickets/PRV-16.md";
const NO_PR = "a CI build without PR_HEAD_SHA (a push) has no PR to judge";
const PLACEHOLDERS = {
  alt: "TODO: describe this photo",
  caption: "TODO: caption",
};

const TSX = path.join(ROOT, "node_modules/.bin/tsx");
const CLI = path.join(ROOT, "scripts/photos/cli.ts");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");

function chromiumOnly(testInfo: TestInfo, seconds = 180) {
  test.skip(
    testInfo.project.name !== "chromium",
    "post photos are checked once, in Chromium, at the two board widths"
  );
  test.setTimeout(seconds * 1000);
}

// ---------------------------------------------------------------------------
// Temporary workspaces. Everything a test makes lives under one directory of
// the system's temporary folder, removed when the file is done.

const made: string[] = [];

function temp(label: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), `prv16-${label}-`));
  made.push(dir);
  return dir;
}

const servers: ChildProcess[] = [];

test.afterAll(() => {
  for (const server of servers)
    if (server.pid)
      try {
        process.kill(-server.pid);
      } catch {
        // already gone
      }
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
  made.length = 0;
  servers.length = 0;
});

/** `originals/` (the photos, outside the repo) beside `work/` (the repo root). */
function sandbox(label: string) {
  const root = temp(label);
  const originals = path.join(root, "originals");
  const work = path.join(root, "work");
  mkdirSync(originals);
  mkdirSync(work);
  return { root, originals, work };
}

/** `npm run photos -- <args>` as a process, in `cwd`. */
function photos(cwd: string, args: string[], env: Record<string, string> = {}) {
  const run = spawnSync(TSX, [CLI, ...args], {
    cwd,
    encoding: "utf8",
    env: cleanEnv({ NODE_NO_WARNINGS: "1", ...env }),
    timeout: 120_000,
  });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

const sha = (file: string) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");

/** Every file under `dir`: relative path to content hash; folders as "dir". */
function tree(dir: string): Record<string, string> {
  const found: Record<string, string> = {};
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      const key = path.relative(dir, full);
      if (entry.isSymbolicLink()) found[key] = `link ${readlinkSync(full)}`;
      else if (entry.isDirectory()) {
        found[key] = "dir";
        walk(full);
      } else found[key] = sha(full);
    }
  };
  walk(dir);
  return found;
}

// ---------------------------------------------------------------------------
// Synthetic photographs: a gradient with a red block in the stored top-left
// corner, so an orientation that was not applied shows in the pixels.

interface Source {
  name: string;
  format: "jpeg" | "png" | "webp";
  width: number;
  height: number;
  /** Exif orientation to store (JPEG only). */
  orientation?: number;
  /** Add Exif GPS and an XMP packet (JPEG only). */
  dirty?: boolean;
}

/** An Exif segment with an orientation and made-up GPS coordinates. */
function exifOrientationGps(orientation: number): Buffer {
  const tiff = Buffer.alloc(140);
  tiff.write("II", 0, "latin1");
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(8, 4);
  // IFD0 at 8: Orientation, then the GPS IFD pointer (38).
  tiff.writeUInt16LE(2, 8);
  tiff.writeUInt16LE(0x0112, 10);
  tiff.writeUInt16LE(3, 12);
  tiff.writeUInt32LE(1, 14);
  tiff.writeUInt16LE(orientation, 18);
  tiff.writeUInt16LE(0x8825, 22);
  tiff.writeUInt16LE(4, 24);
  tiff.writeUInt32LE(1, 26);
  tiff.writeUInt32LE(38, 30);
  tiff.writeUInt32LE(0, 34);
  // GPS IFD at 38: four entries, rationals at 92 and 116.
  const entries: [number, number, number, number][] = [
    [0x0001, 2, 2, 0x4e],
    [0x0002, 5, 3, 92],
    [0x0003, 2, 2, 0x45],
    [0x0004, 5, 3, 116],
  ];
  tiff.writeUInt16LE(entries.length, 38);
  entries.forEach(([tag, type, count, value], i) => {
    const at = 40 + i * 12;
    tiff.writeUInt16LE(tag, at);
    tiff.writeUInt16LE(type, at + 2);
    tiff.writeUInt32LE(count, at + 4);
    tiff.writeUInt32LE(value, at + 8);
  });
  [12, 34, 56, 123, 45, 6].forEach((deg, i) => {
    tiff.writeUInt32LE(deg, 92 + i * 8);
    tiff.writeUInt32LE(1, 96 + i * 8);
  });
  return jpegSegment(
    0xe1,
    Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff])
  );
}

async function writeSource(dir: string, source: Source): Promise<string> {
  const { width, height } = source;
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      const marker = x < width / 6 && y < height / 6;
      raw[i] = marker ? 255 : Math.floor((255 * x) / width);
      raw[i + 1] = marker ? 0 : Math.floor((255 * y) / height);
      raw[i + 2] = marker ? 0 : 128;
    }
  const image = sharp(raw, { raw: { width, height, channels: 3 } });
  let bytes: Buffer;
  if (source.format === "jpeg") {
    bytes = await image.jpeg({ quality: 70 }).toBuffer();
    if (source.dirty) {
      const exif = source.orientation
        ? exifOrientationGps(source.orientation)
        : exifGpsSegment();
      bytes = jpegWithSegment(jpegWithSegment(bytes, xmpSegment()), exif);
    }
  } else if (source.format === "png") bytes = await image.png().toBuffer();
  else bytes = await image.webp({ quality: 70 }).toBuffer();
  const file = path.join(
    dir,
    `${source.name}.${source.format === "jpeg" ? "jpg" : source.format}`
  );
  writeFileSync(file, bytes);
  return file;
}

/** A variant of `slug`'s photos as the manifest lists it. */
interface ListedVariant {
  src: string;
  width: number;
  height: number;
}
interface ListedManifest {
  photos: Record<string, { variants: ListedVariant[] }>;
}

const manifestAt = (root: string, slug: string): ListedManifest =>
  JSON.parse(
    readFileSync(path.join(root, "public/blog", slug, "photos.json"), "utf8")
  ) as ListedManifest;

// ---------------------------------------------------------------------------
// AC1: strips, orients, sizes.

interface SizeCase extends Source {
  /** The upright size of the source. */
  upright: { width: number; height: number };
}

const SIZE_CASES: SizeCase[] = [
  {
    name: "wide-jpeg",
    format: "jpeg",
    width: 2400,
    height: 1600,
    dirty: true,
    upright: { width: 2400, height: 1600 },
  },
  {
    name: "turned-jpeg",
    format: "jpeg",
    width: 1800,
    height: 1200,
    orientation: 6,
    dirty: true,
    upright: { width: 1200, height: 1800 },
  },
  {
    name: "middle-jpeg",
    format: "jpeg",
    width: 1000,
    height: 700,
    dirty: true,
    upright: { width: 1000, height: 700 },
  },
  {
    name: "small-jpeg",
    format: "jpeg",
    width: 600,
    height: 400,
    dirty: true,
    upright: { width: 600, height: 400 },
  },
  {
    name: "middle-png",
    format: "png",
    width: 1500,
    height: 900,
    upright: { width: 1500, height: 900 },
  },
  {
    name: "small-png",
    format: "png",
    width: 500,
    height: 500,
    upright: { width: 500, height: 500 },
  },
  {
    name: "wide-webp",
    format: "webp",
    width: 2000,
    height: 1000,
    upright: { width: 2000, height: 1000 },
  },
  {
    name: "small-webp",
    format: "webp",
    width: 700,
    height: 300,
    upright: { width: 700, height: 300 },
  },
];

test.describe("strips, orients, sizes", () => {
  for (const source of SIZE_CASES)
    test(source.name, async ({}, testInfo) => {
      chromiumOnly(testInfo);
      const { originals, work } = sandbox("sizes");
      const original = await writeSource(originals, source);
      const before = sha(original);
      if (source.dirty) {
        // The fixture really carries what the command must strip.
        const meta = await sharp(original).metadata();
        expect(meta.exif, "the fixture has Exif").toBeDefined();
        expect(meta.xmp, "the fixture has XMP").toBeDefined();
        expect(meta.orientation, "the fixture's orientation").toBe(
          source.orientation
        );
      }

      const run = photos(work, ["trail-notes", original]);
      expect(run.stderr).toBe("");
      expect(run.status).toBe(0);

      const dir = path.join(work, "public/blog/trail-notes");
      const files = readdirSync(dir).sort();
      expect(files).toEqual(
        [
          `${source.name}-1600.webp`,
          `${source.name}-800.webp`,
          "photos.json",
        ].sort()
      );
      const manifest = manifestAt(work, "trail-notes");
      const listed = manifest.photos[source.name].variants;
      expect(listed.map((v) => v.src)).toEqual([
        `/blog/trail-notes/${source.name}-800.webp`,
        `/blog/trail-notes/${source.name}-1600.webp`,
      ]);
      expect(Object.keys(manifest.photos)).toEqual([source.name]);

      for (const [index, requested] of [800, 1600].entries()) {
        const file = path.join(dir, path.basename(listed[index].src));
        const bytes = readFileSync(file);
        const meta = await sharp(bytes).metadata();
        const width = Math.min(requested, source.upright.width);
        expect(meta.format, `${requested}`).toBe("webp");
        expect(meta.width, `${requested}: decoded width`).toBe(width);
        expect(meta.height, `${requested}: decoded height`).toBe(
          Math.round((width * source.upright.height) / source.upright.width)
        );
        expect(listed[index].width, `${requested}: recorded width`).toBe(
          meta.width
        );
        expect(listed[index].height, `${requested}: recorded height`).toBe(
          meta.height
        );
        // No metadata of any kind, and the repo's own checker agrees.
        expect(meta.exif, `${requested}: Exif`).toBeUndefined();
        expect(meta.xmp, `${requested}: XMP`).toBeUndefined();
        expect(meta.icc, `${requested}: ICC`).toBeUndefined();
        expect(meta.orientation, `${requested}: orientation`).toBeUndefined();
        expect(checkImage(file, bytes), `${requested}: checker`).toEqual([]);
        expect(
          spawnSync(TSX, [path.join(ROOT, "scripts/image-metadata.ts"), file], {
            encoding: "utf8",
          }).status,
          `${requested}: scripts/image-metadata.ts`
        ).toBe(0);
        if (source.orientation) {
          // The stored top-left corner is red; upright it is the top-right.
          const { data, info } = await sharp(bytes)
            .raw()
            .toBuffer({ resolveWithObject: true });
          const at = (x: number, y: number) => {
            const i = (y * info.width + x) * info.channels;
            return [data[i], data[i + 1], data[i + 2]];
          };
          const corner = at(info.width - 6, 6);
          expect(corner[0], `${requested}: top-right red`).toBeGreaterThan(200);
          expect(corner[1], `${requested}: top-right green`).toBeLessThan(90);
          expect(
            at(5, 5)[0] > 200 && at(5, 5)[1] < 90,
            `${requested}: top-left is not the red corner`
          ).toBe(false);
        }
      }

      // The original is where it was, untouched, and no copy of it is in the
      // working tree.
      expect(sha(original)).toBe(before);
      const hashes = Object.values(tree(work));
      expect(hashes).not.toContain(before);
      expect(
        Object.keys(tree(work)).filter((f) =>
          f.endsWith(path.basename(original))
        )
      ).toEqual([]);
      expect(Object.keys(tree(work)).sort()).toEqual(
        [
          "public",
          "public/blog",
          "public/blog/trail-notes",
          ...files.map((f) => `public/blog/trail-notes/${f}`),
        ].sort()
      );
    });
});

// ---------------------------------------------------------------------------
// Copies of the working tree that are built and served (ports 4500-4599).

function linkOrCopyTree(src: string, dest: string): void {
  const linked = spawnSync("cp", ["-al", src, dest], { encoding: "utf8" });
  if (linked.status === 0) return;
  rmSync(dest, { recursive: true, force: true });
  if (spawnSync("cp", ["-a", src, dest]).status !== 0)
    throw new Error(`cannot copy ${src}`);
}

/** A copy of the working tree with node_modules linked in. */
function copyRepo(label: string): string {
  const dest = temp(label);
  cpSync(ROOT, dest, {
    recursive: true,
    filter: (src) =>
      !/^(node_modules|\.next|\.git|playwright-report|test-results)(\/|$)/.test(
        path.relative(ROOT, src)
      ),
  });
  linkOrCopyTree(
    path.join(ROOT, "node_modules"),
    path.join(dest, "node_modules")
  );
  return dest;
}

/** `commit`'s tree with node_modules linked in. */
function exportCommit(commit: string, label: string): string {
  const dir = temp(label);
  const archive = spawnSync(
    "sh",
    ["-c", 'git archive "$SHA" | tar -x -C "$DIR"'],
    { cwd: ROOT, env: cleanEnv({ SHA: commit, DIR: dir }) }
  );
  if (archive.status !== 0) throw new Error(`cannot export ${commit}`);
  linkOrCopyTree(
    path.join(ROOT, "node_modules"),
    path.join(dir, "node_modules")
  );
  return dir;
}

const BUILD_ENV = {
  NEXT_TELEMETRY_DISABLED: "1",
  RESEND_API_KEY: process.env.RESEND_API_KEY ?? "dummy-key-for-build",
};

/** The normal production build command, `npm run build`, in `dir`. */
function build(dir: string) {
  const run = spawnSync("npm", ["run", "build"], {
    cwd: dir,
    encoding: "utf8",
    env: cleanEnv(BUILD_ENV),
    timeout: 540_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  return { status: run.status, output: `${run.stdout}\n${run.stderr}` };
}

/** A free port in 4500-4599. */
async function freePort(): Promise<number> {
  const start = 4500 + Math.floor(Math.random() * 100);
  for (let i = 0; i < 100; i++) {
    const port = 4500 + ((start - 4500 + i) % 100);
    const free = await new Promise<boolean>((resolve) => {
      const probe = createServer();
      probe.once("error", () => resolve(false));
      probe.listen(port, () => probe.close(() => resolve(true)));
    });
    if (free) return port;
  }
  throw new Error("no free port in 4500-4599");
}

interface Site {
  url: string;
  stop: () => void;
}

/** `next start` for a built `dir`, in its own process group. */
async function start(dir: string): Promise<Site> {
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

// ---------------------------------------------------------------------------
// AC2: the printed snippet, and the post it builds into.

const FIXTURE_PHOTO = "e2e/fixtures/photos/trail.jpg";
const FIXTURE_POST = "e2e/fixtures/photos/photo-fixture.mdx";
const FIXTURE_SLUG = "photo-fixture";

interface Printed {
  src: string;
  width: string;
  height: string;
  alt: string;
  caption: string;
}

/** The `<Photo>` lines of a printed snippet, attribute by attribute. */
function parseSnippet(stdout: string): { lines: string[]; photos: Printed[] } {
  const lines = stdout.split("\n").filter((l) => l.trim() !== "");
  const photos = lines
    .filter((l) => l.includes("<Photo"))
    .map((line) => {
      const attr = (name: string) =>
        new RegExp(`\\b${name}="([^"]*)"`).exec(line)?.[1] ?? "";
      return {
        src: attr("src"),
        width: attr("width"),
        height: attr("height"),
        alt: attr("alt"),
        caption: attr("caption"),
      };
    });
  return { lines, photos };
}

/** A repo copy holding the fixture's photos, as the command made them. */
async function fixtureRepo(label: string) {
  const repo = copyRepo(label);
  const originals = temp(`${label}-originals`);
  const second = await writeSource(originals, {
    name: "ridge",
    format: "png",
    width: 700,
    height: 900,
  });
  const run = photos(repo, [
    FIXTURE_SLUG,
    path.join(ROOT, FIXTURE_PHOTO),
    second,
  ]);
  return { repo, run, originals, inputs: [FIXTURE_PHOTO, second] };
}

/** The fixture post with `gallery` where its marker is. */
function writeFixturePost(repo: string, gallery: string) {
  writeFileSync(
    path.join(repo, "content/blog", `${FIXTURE_SLUG}.mdx`),
    read(FIXTURE_POST).replace("GALLERY-HERE", gallery)
  );
}

test("snippet renders", async ({ browser }, testInfo) => {
  chromiumOnly(testInfo, 1200);
  const { repo, run, inputs } = await fixtureRepo("snippet");
  expect(run.status, run.stderr).toBe(0);
  const { lines, photos: printed } = parseSnippet(run.stdout);

  // One <Photo> per input, in input order, every attribute quoted, both
  // placeholders present, inside one <Gallery>.
  expect(lines[0]).toBe("<Gallery>");
  expect(lines[lines.length - 1]).toBe("</Gallery>");
  expect(printed).toHaveLength(inputs.length);
  for (const [index, photo] of printed.entries()) {
    const stem = path.parse(inputs[index]).name;
    expect(photo.src, `photo ${index + 1}`).toBe(
      `/blog/${FIXTURE_SLUG}/${stem}-1600.webp`
    );
    expect(photo.alt, `photo ${index + 1}`).toBe(PLACEHOLDERS.alt);
    expect(photo.caption, `photo ${index + 1}`).toBe(PLACEHOLDERS.caption);
    expect(
      lines.filter((l) => l.includes("<Photo"))[index],
      `photo ${index + 1}`
    ).toMatch(
      /^\s*<Photo src="[^"]+" width="\d+" height="\d+" alt="[^"]+" caption="[^"]+" \/>$/
    );
    // Its size is the decoded size of the file `src` names.
    const meta = await sharp(path.join(repo, "public", photo.src)).metadata();
    expect(photo.width, `photo ${index + 1}: width`).toBe(String(meta.width));
    expect(photo.height, `photo ${index + 1}: height`).toBe(
      String(meta.height)
    );
  }

  // With the placeholders filled in, the production build succeeds.
  const supplied = printed.map((_, i) => ({
    alt: `Alt text ${i + 1}`,
    caption: `Caption ${i + 1}`,
  }));
  const filled = run.stdout
    .split("\n")
    .map((line) => {
      const at = printed.findIndex((p) => line.includes(`"${p.src}"`));
      return at < 0
        ? line
        : line
            .replace(PLACEHOLDERS.alt, supplied[at].alt)
            .replace(PLACEHOLDERS.caption, supplied[at].caption);
    })
    .join("\n");
  writeFixturePost(repo, filled);
  const built = build(repo);
  expect(built.status, built.output.slice(-2500)).toBe(0);
  const site = await start(repo);
  try {
    const context = await browser.newContext({
      baseURL: site.url,
      viewport: SIZES[1440],
    });
    const page = await context.newPage();
    await stubVercelInsights(page);
    await page.goto(`/blog/${FIXTURE_SLUG}`, { waitUntil: "load" });
    const gallery = page.locator('figure[aria-label="Gallery"]');
    const photoImgs = gallery.locator("img[data-gallery-photo]");
    const caption = gallery.locator("figcaption");
    await expect(photoImgs).toHaveCount(printed.length);
    for (const [index, photo] of printed.entries()) {
      await gallery
        .getByRole("button", {
          name: `Photo ${index + 1} of ${printed.length}`,
        })
        .click();
      await expect(caption, `photo ${index + 1}`).toHaveText(
        supplied[index].caption
      );
      const img = photoImgs.nth(index);
      await expect(img, `photo ${index + 1}`).toHaveAttribute(
        "alt",
        supplied[index].alt
      );
      await expect(img, `photo ${index + 1}`).toHaveAttribute("src", photo.src);
      await expect(img, `photo ${index + 1}`).toHaveAttribute(
        "width",
        photo.width
      );
      await expect(img, `photo ${index + 1}`).toHaveAttribute(
        "height",
        photo.height
      );
      // The browser loaded a real file of the post (naturalWidth follows the
      // srcset density, so it is not compared with the file's own width).
      const loaded = await img.evaluate((el) => ({
        url: new URL((el as HTMLImageElement).currentSrc).pathname,
        decoded: (el as HTMLImageElement).complete,
        natural: (el as HTMLImageElement).naturalWidth,
      }));
      expect(loaded.decoded, `photo ${index + 1}: complete`).toBe(true);
      expect(loaded.natural, `photo ${index + 1}: decoded`).toBeGreaterThan(0);
      expect(
        existsSync(path.join(repo, "public", decodeURIComponent(loaded.url))),
        `photo ${index + 1}: ${loaded.url}`
      ).toBe(true);
      // It is this photo's own file, not another input's: the shown file and
      // every candidate its image and its thumbnail offer are variants of the
      // input at this position.
      const own = new RegExp(
        `^${path.parse(inputs[index]).name}-(800|1600)\\.webp$`
      );
      expect(path.basename(loaded.url), `photo ${index + 1}: shown`).toMatch(
        own
      );
      const candidates = async (target: Locator) =>
        (await target.getAttribute("srcset"))!
          .split(",")
          .map((c) => path.basename(c.trim().split(/\s+/)[0]));
      for (const url of await candidates(img))
        expect(url, `photo ${index + 1}: image srcset`).toMatch(own);
      const thumb = gallery
        .getByRole("button", {
          name: `Photo ${index + 1} of ${printed.length}`,
        })
        .locator("img");
      for (const url of await candidates(thumb))
        expect(url, `photo ${index + 1}: thumbnail srcset`).toMatch(own);
    }
    await context.close();
  } finally {
    site.stop();
  }
});

// ---------------------------------------------------------------------------
// A gallery of twelve 1800 px photos (800 and 1600 px variants), built once:
// the variant a phone picks, and the thumbnails at narrow widths.

const TWELVE = 12;
let twelve: Promise<Site> | undefined;
function twelveSite(): Promise<Site> {
  twelve ??= (async () => {
    const repo = copyRepo("twelve");
    const originals = temp("twelve-originals");
    // The fixture photo first (the post's cover is one of its variants).
    const inputs: string[] = [path.join(ROOT, FIXTURE_PHOTO)];
    for (let i = 2; i <= TWELVE; i++)
      inputs.push(
        await writeSource(originals, {
          name: `p${String(i).padStart(2, "0")}`,
          format: "jpeg",
          width: 1800,
          height: 1200,
        })
      );
    const run = photos(repo, [FIXTURE_SLUG, ...inputs]);
    if (run.status !== 0) throw new Error(run.stderr);
    let n = 0;
    writeFixturePost(
      repo,
      run.stdout
        .replace(new RegExp(PLACEHOLDERS.alt, "g"), () => `Alt ${++n}`)
        .replace(new RegExp(PLACEHOLDERS.caption, "g"), () => `Caption ${n}`)
    );
    const built = build(repo);
    if (built.status !== 0) throw new Error(built.output.slice(-2000));
    return start(repo);
  })();
  return twelve;
}
test.afterAll(async () => {
  if (twelve) (await twelve).stop();
});

test.describe("twelve wide photos", () => {
  for (const [width, scale, expected] of [
    [390, 1, 800],
    [390, 2, 800],
    [390, 2.15, 800],
    [390, 3, 1600],
    [320, 2, 800],
    [320, 3, 1600],
    [1440, 1, 1600],
    [1440, 2, 1600],
  ] as const)
    test(`a ${width} px screen at ${scale}x loads the ${expected} px file`, async ({
      browser,
    }, testInfo) => {
      chromiumOnly(testInfo, 1200);
      const site = await twelveSite();
      const context = await browser.newContext({
        baseURL: site.url,
        viewport: { width, height: 900 },
        deviceScaleFactor: scale,
      });
      const page = await context.newPage();
      await stubVercelInsights(page);
      await page.goto(`/blog/${FIXTURE_SLUG}`, { waitUntil: "load" });
      const active = page
        .locator('figure[aria-label="Gallery"] img[data-gallery-photo]')
        .first();
      await expect
        .poll(() =>
          active.evaluate((el) => {
            const img = el as HTMLImageElement;
            return img.complete && img.currentSrc
              ? new URL(img.currentSrc).pathname
              : "";
          })
        )
        .toBe(`/blog/${FIXTURE_SLUG}/trail-${expected}.webp`);
      // The file's width is within twice the rendered width at this density,
      // or it is the smallest there is.
      const rendered = await active.evaluate(
        (el) => el.getBoundingClientRect().width
      );
      expect(expected <= 2 * rendered * scale || expected === 800).toBe(true);
      await context.close();
    });

  for (const width of [320, 390, 1440])
    test(`the gallery fits a ${width} px screen`, async ({
      browser,
    }, testInfo) => {
      chromiumOnly(testInfo, 1200);
      const site = await twelveSite();
      const context = await browser.newContext({
        baseURL: site.url,
        viewport: { width, height: 900 },
      });
      const page = await context.newPage();
      await stubVercelInsights(page);
      await page.goto(`/blog/${FIXTURE_SLUG}`, { waitUntil: "load" });
      const gallery = page.locator('figure[aria-label="Gallery"]');
      await expect(gallery).toHaveCount(1);
      const buttons = gallery.getByRole("button");
      await expect(buttons).toHaveCount(TWELVE + 2);
      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth
      );
      expect(overflow).toBeLessThanOrEqual(0);
      const outside = await buttons.evaluateAll((all) =>
        all
          .map((b, i) => ({ i, box: b.getBoundingClientRect() }))
          .filter(
            ({ box }) => box.left < 0 || box.right > window.innerWidth + 0.5
          )
          .map(({ i }) => i)
      );
      expect(outside).toEqual([]);
      await context.close();
    });
});

for (const width of [320, 390])
  test(`the marathon gallery fits a ${width} px screen`, async ({
    browser,
    baseURL,
  }, testInfo) => {
    chromiumOnly(testInfo);
    const context = await browser.newContext({
      baseURL,
      viewport: { width, height: 900 },
    });
    const page = await context.newPage();
    await stubVercelInsights(page);
    await page.goto(MARATHON, { waitUntil: "load" });
    const buttons = page
      .locator('figure[aria-label="Gallery"]')
      .getByRole("button");
    await expect(buttons).toHaveCount(marathonShots().length + 2);
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth
    );
    expect(overflow).toBeLessThanOrEqual(0);
    const outside = await buttons.evaluateAll((all) =>
      all
        .map((b, i) => ({ i, box: b.getBoundingClientRect() }))
        .filter(
          ({ box }) => box.left < 0 || box.right > window.innerWidth + 0.5
        )
        .map(({ i }) => i)
    );
    expect(outside).toEqual([]);
    await context.close();
  });

// ---------------------------------------------------------------------------
// What a crashed `npm run photos` leaves under public/blog/ is never
// committed, built or served.

const STALE = [
  "public/blog/.first-marathon.photos-lock",
  "public/blog/.first-marathon.new-AbC123/photos.json",
  "public/blog/.first-marathon.new-AbC123.old/photos.json",
];

test.describe("leftovers of a crashed run", () => {
  for (const file of STALE)
    test(`git ignores ${file}`, async ({}, testInfo) => {
      chromiumOnly(testInfo);
      const run = spawnSync("git", ["check-ignore", "-q", file], { cwd: ROOT });
      expect(run.status).toBe(0);
    });

  test("git does not ignore a post's own photos", async ({}, testInfo) => {
    chromiumOnly(testInfo);
    for (const file of [
      "public/blog/first-marathon/photos.json",
      "public/blog/first-marathon/holly-chair-800.webp",
    ])
      expect(
        spawnSync("git", ["check-ignore", "-q", file], { cwd: ROOT }).status,
        file
      ).toBe(1);
  });

  test("the build output does not contain them", async ({}, testInfo) => {
    chromiumOnly(testInfo, 1200);
    const repo = copyRepo("stale");
    for (const file of STALE) {
      mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
      writeFileSync(path.join(repo, file), "STALE");
    }
    const built = build(repo);
    expect(built.status, built.output.slice(-2000)).toBe(0);
    const names: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (/photos-lock|\.new-AbC123/.test(entry.name)) names.push(entry.name);
        if (entry.isDirectory()) walk(path.join(dir, entry.name));
      }
    };
    walk(path.join(repo, ".next"));
    expect(names).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// AC3: refusals.

/** A HEIC-looking file: an ISO media header with the `heic` brand. */
const HEIC = Buffer.concat([
  Buffer.from([0, 0, 0, 24]),
  Buffer.from("ftypheic", "latin1"),
  Buffer.alloc(24),
]);

interface Refusal {
  name: string;
  /** Builds the inputs in `originals` and returns the arguments. */
  args: (originals: string) => Promise<string[]>;
  /** What the message must say. */
  says: RegExp;
}

const jpegIn = (dir: string, name = "ok") =>
  writeSource(dir, { name, format: "jpeg", width: 900, height: 600 });

const REFUSALS: Refusal[] = [
  {
    name: "heic",
    args: async (dir) => {
      const file = path.join(dir, "shot.heic");
      writeFileSync(file, HEIC);
      return ["trail-notes", file];
    },
    says: /HEIC[\s\S]*export it as JPEG/i,
  },
  {
    name: "heic named jpg",
    args: async (dir) => {
      const file = path.join(dir, "shot.jpg");
      writeFileSync(file, HEIC);
      return ["trail-notes", file];
    },
    says: /HEIC[\s\S]*export it as JPEG/i,
  },
  {
    name: "reserved slug work",
    args: async (dir) => ["work", await jpegIn(dir)],
    says: /"work" is reserved/,
  },
  {
    name: "reserved slug life",
    args: async (dir) => ["life", await jpegIn(dir)],
    says: /"life" is reserved/,
  },
  {
    name: "path-like slug with a slash",
    args: async (dir) => ["trail/notes", await jpegIn(dir)],
    says: /not a post slug/,
  },
  {
    name: "traversal slug",
    args: async (dir) => ["../escape", await jpegIn(dir)],
    says: /not a post slug/,
  },
  {
    name: "traversal slug two levels up",
    args: async (dir) => ["../../escape", await jpegIn(dir)],
    says: /not a post slug/,
  },
  {
    name: "dot slug",
    args: async (dir) => ["..", await jpegIn(dir)],
    says: /not a post slug/,
  },
  {
    name: "absolute slug",
    args: async (dir) => [path.join(dir, "elsewhere"), await jpegIn(dir)],
    says: /not a post slug/,
  },
  {
    name: "uppercase slug",
    args: async (dir) => ["Trail", await jpegIn(dir)],
    says: /not a post slug/,
  },
  {
    name: "no slug",
    args: async () => [],
    says: /usage: npm run photos/,
  },
  {
    name: "no input files",
    args: async () => ["trail-notes"],
    says: /no photos given/,
  },
  {
    name: "missing file",
    args: async (dir) => ["trail-notes", path.join(dir, "gone.jpg")],
    says: /cannot read .*gone\.jpg/,
  },
  {
    name: "a folder",
    args: async (dir) => ["trail-notes", dir],
    says: /cannot read/,
  },
  {
    name: "a text file named jpg",
    args: async (dir) => {
      const file = path.join(dir, "notes.jpg");
      writeFileSync(file, "not an image\n");
      return ["trail-notes", file];
    },
    says: /not a JPEG, PNG or WebP/,
  },
  {
    name: "a gif",
    args: async (dir) => {
      const file = path.join(dir, "moving.gif");
      writeFileSync(
        file,
        Buffer.from("GIF89a\u0001\u0000\u0001\u0000", "latin1")
      );
      return ["trail-notes", file];
    },
    says: /not a JPEG, PNG or WebP/,
  },
  {
    name: "a damaged jpeg",
    args: async (dir) => {
      const file = path.join(dir, "damaged.jpg");
      const good = readFileSync(await jpegIn(dir, "source"));
      writeFileSync(file, good.subarray(0, 40));
      return ["trail-notes", file];
    },
    says: /cannot be (read|decoded)/,
  },
  {
    name: "one good photo and one refused",
    args: async (dir) => {
      const bad = path.join(dir, "shot.heic");
      writeFileSync(bad, HEIC);
      return ["trail-notes", await jpegIn(dir, "good"), bad];
    },
    says: /HEIC[\s\S]*export it as JPEG/i,
  },
  {
    name: "names that collide",
    args: async (dir) => {
      const a = await writeSource(dir, {
        name: "Ridge",
        format: "jpeg",
        width: 900,
        height: 600,
      });
      const b = await writeSource(dir, {
        name: "ridge",
        format: "png",
        width: 900,
        height: 600,
      });
      return ["trail-notes", a, b];
    },
    says: /would both write ridge-800\.webp and ridge-1600\.webp/,
  },
  {
    name: "names that collide once cleaned",
    args: async (dir) => {
      const a = await writeSource(dir, {
        name: "big view",
        format: "jpeg",
        width: 900,
        height: 600,
      });
      const b = await writeSource(dir, {
        name: "big-view",
        format: "jpeg",
        width: 900,
        height: 600,
      });
      return ["trail-notes", a, b];
    },
    says: /would both write big-view-800\.webp/,
  },
];

test.describe("clear refusals", () => {
  for (const refusal of REFUSALS)
    test(refusal.name, async ({}, testInfo) => {
      chromiumOnly(testInfo);
      const { root, originals, work } = sandbox("refuse");
      const args = await refusal.args(originals);
      const before = tree(root);
      const run = photos(work, args);
      expect(run.status, run.stdout).not.toBe(0);
      expect(run.stderr).toMatch(refusal.says);
      expect(run.stdout).not.toContain("<Gallery");
      expect(run.stdout).not.toContain("<Photo");
      // Nothing was created, changed or deleted anywhere in the workspace or
      // beside it.
      expect(tree(root)).toEqual(before);
    });

  test("a generated photo the checker rejects", async ({}, testInfo) => {
    chromiumOnly(testInfo);
    const { root, originals, work } = sandbox("rejected");
    const first = await jpegIn(originals, "first");
    const second = await jpegIn(originals, "second");
    const before = tree(root);
    const out: string[] = [];
    const err: string[] = [];
    const code = await runPhotos({
      cwd: work,
      args: ["trail-notes", first, second],
      out: (text) => out.push(text),
      err: (text) => err.push(text),
      // The checker finds fault with one generated file.
      check: (file, buf) =>
        file === "second-1600.webp" ? ["chunk EXIF"] : checkImage(file, buf),
    });
    expect(code).not.toBe(0);
    expect(err.join("\n")).toContain("second-1600.webp");
    expect(err.join("\n")).toContain("chunk EXIF");
    expect(err.join("\n")).not.toContain("first-800.webp");
    expect(out.join("")).not.toContain("<Gallery");
    expect(out.join("")).not.toContain("<Photo");
    expect(existsSync(path.join(work, "public/blog/trail-notes"))).toBe(false);
    expect(tree(root)).toEqual(before);
  });

  for (const where of ["post folder", "public/blog", "a file in the folder"]) {
    test(`a symbolic link at the ${where} is refused`, async ({}, testInfo) => {
      chromiumOnly(testInfo);
      const { root, originals, work } = sandbox(`link-${where.length}`);
      const outside = path.join(root, "elsewhere");
      mkdirSync(outside, { recursive: true });
      const first = await jpegIn(originals, "kept");
      if (where === "post folder") {
        mkdirSync(path.join(work, "public/blog"), { recursive: true });
        symlinkSync(outside, path.join(work, "public/blog/trail-notes"));
      } else if (where === "public/blog") {
        mkdirSync(path.join(work, "public"), { recursive: true });
        symlinkSync(outside, path.join(work, "public/blog"));
      } else {
        mkdirSync(path.join(work, "public/blog/trail-notes"), {
          recursive: true,
        });
        writeFileSync(path.join(outside, "target.txt"), "x");
        symlinkSync(
          path.join(outside, "target.txt"),
          path.join(work, "public/blog/trail-notes/link.txt")
        );
      }
      const before = tree(root);
      const run = photos(work, ["trail-notes", first]);
      expect(run.status).not.toBe(0);
      expect(run.stderr).toMatch(/symbolic link/);
      expect(run.stdout).not.toContain("<Photo");
      expect(tree(root)).toEqual(before);
      expect(readdirSync(outside).filter((f) => f !== "target.txt")).toEqual(
        []
      );
    });
  }

  test("a failed publish leaves the folder and manifest as they were", async ({}, testInfo) => {
    chromiumOnly(testInfo);
    const { root, originals, work } = sandbox("publish-fail");
    const kept = await jpegIn(originals, "kept");
    expect(photos(work, ["trail-notes", kept]).status).toBe(0);
    const extra = await jpegIn(originals, "extra");
    const before = tree(root);
    for (const step of ["staged", "swapping"] as const) {
      await expect(
        runPhotos({
          cwd: work,
          args: ["trail-notes", extra],
          out: () => undefined,
          err: () => undefined,
          onPublish: (at) => {
            if (at === step) throw new Error(`stopped at ${step}`);
          },
        })
      ).rejects.toThrow(`stopped at ${step}`);
      expect(tree(root), step).toEqual(before);
    }
  });

  test("a failed first publish leaves nothing behind", async ({}, testInfo) => {
    chromiumOnly(testInfo);
    const { root, originals, work } = sandbox("publish-first");
    const first = await jpegIn(originals, "first");
    const before = tree(root);
    for (const step of ["staged", "swapping"] as const) {
      await expect(
        runPhotos({
          cwd: work,
          args: ["trail-notes", first],
          out: () => undefined,
          err: () => undefined,
          onPublish: (at) => {
            if (at === step) throw new Error(`stopped at ${step}`);
          },
        })
      ).rejects.toThrow(`stopped at ${step}`);
      expect(tree(root), step).toEqual(before);
    }
  });

  test("a run refuses while another is publishing the same post, whatever its temp folder", async ({}, testInfo) => {
    chromiumOnly(testInfo);
    const { root, originals, work } = sandbox("publish-lock");
    const first = await jpegIn(originals, "first");
    // Another run holds the post's lock, beside the post folder.
    mkdirSync(path.join(work, "public/blog"), { recursive: true });
    writeFileSync(path.join(work, "public/blog/.trail-notes.photos-lock"), "");
    // A stopped run's staging folder and backup sit beside it.
    for (const left of [
      ".trail-notes.new-AbC123",
      ".trail-notes.new-AbC123.old",
    ])
      mkdirSync(path.join(work, "public/blog", left));
    const before = tree(root);
    const elsewhere = temp("other-tmp");
    const run = photos(work, ["trail-notes", first], { TMPDIR: elsewhere });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toMatch(/another run is publishing/);
    // The message names every leftover path, so the author can delete them.
    for (const left of [
      ".trail-notes.photos-lock",
      ".trail-notes.new-AbC123",
      ".trail-notes.new-AbC123.old",
    ])
      expect(run.stderr).toContain(`public/blog/${left}`);
    expect(run.stdout).not.toContain("<Photo");
    expect(tree(root)).toEqual(before);
  });

  test("a restore that fails keeps the previous folder and says where", async ({}, testInfo) => {
    chromiumOnly(testInfo);
    const { root, originals, work } = sandbox("publish-restore");
    const kept = await jpegIn(originals, "kept");
    expect(photos(work, ["trail-notes", kept]).status).toBe(0);
    const post = path.join(work, "public/blog/trail-notes");
    const previous = tree(post);
    const extra = await jpegIn(originals, "extra");
    const err: string[] = [];
    await expect(
      runPhotos({
        cwd: work,
        args: ["trail-notes", extra],
        out: () => undefined,
        err: (text) => err.push(text),
        onPublish: (at) => {
          if (at === "swapping" || at === "restoring")
            throw new Error(`stopped at ${at}`);
        },
      })
    ).rejects.toThrow("stopped at swapping");
    // The post folder is gone, the one backup holds every previous file, and
    // the message names it.
    expect(existsSync(post)).toBe(false);
    const backups = readdirSync(path.join(work, "public/blog")).filter((f) =>
      f.endsWith(".old")
    );
    expect(backups).toHaveLength(1);
    expect(tree(path.join(work, "public/blog", backups[0]))).toEqual(previous);
    expect(err.join("\n")).toContain(backups[0]);
    // Nothing else is left: no staging folder, no lock.
    expect(
      readdirSync(path.join(work, "public/blog")).filter(
        (f) => f !== backups[0]
      )
    ).toEqual([]);
    expect(root).toBeTruthy();
  });

  test("a failed first publish removes only what it made", async ({}, testInfo) => {
    chromiumOnly(testInfo);
    const { originals, work } = sandbox("publish-others");
    const first = await jpegIn(originals, "first");
    const other = path.join(work, "public/blog/other-post/photos.json");
    await expect(
      runPhotos({
        cwd: work,
        args: ["trail-notes", first],
        out: () => undefined,
        err: () => undefined,
        onPublish: (at) => {
          if (at !== "staged") return;
          // Another post is published meanwhile, in the same folder.
          mkdirSync(path.dirname(other), { recursive: true });
          writeFileSync(other, "{}");
          throw new Error("stopped");
        },
      })
    ).rejects.toThrow("stopped");
    expect(existsSync(other)).toBe(true);
    expect(readdirSync(path.join(work, "public/blog"))).toEqual(["other-post"]);
  });

  test("a folder swapped for a symbolic link during encoding is not followed", async ({}, testInfo) => {
    chromiumOnly(testInfo);
    const { root, originals, work } = sandbox("publish-swapped");
    const first = await jpegIn(originals, "first");
    const outside = path.join(root, "outside");
    mkdirSync(outside, { recursive: true });
    const err: string[] = [];
    const code = await runPhotos({
      cwd: work,
      args: ["trail-notes", first],
      out: () => undefined,
      err: (text) => err.push(text),
      onPublish: (at) => {
        if (at !== "encoded") return;
        const blog = path.join(work, "public/blog");
        renameSync(blog, `${blog}-moved`);
        symlinkSync(outside, blog);
      },
    });
    expect(code).not.toBe(0);
    expect(err.join("\n")).toMatch(/changed while the photos were made/);
    expect(readdirSync(outside)).toEqual([]);
  });

  test("overlapping runs never drop each other's photos", async ({}, testInfo) => {
    chromiumOnly(testInfo);
    const { originals, work } = sandbox("publish-overlap");
    const a = await jpegIn(originals, "alpha");
    const b = await jpegIn(originals, "beta");
    const run = (file: string) =>
      runPhotos({
        cwd: work,
        args: ["trail-notes", file],
        out: () => undefined,
        err: () => undefined,
      });
    const codes = await Promise.all([run(a), run(b)]);
    const listed = Object.keys(
      JSON.parse(
        readFileSync(
          path.join(work, "public/blog/trail-notes/photos.json"),
          "utf8"
        )
      ).photos
    ).sort();
    // Every run that succeeded has its photo in the manifest.
    expect(listed).toEqual(
      [codes[0] === 0 ? "alpha" : "", codes[1] === 0 ? "beta" : ""]
        .filter(Boolean)
        .sort()
    );
    expect(codes.filter((c) => c === 0).length).toBeGreaterThan(0);
  });

  test("the real checker rejects a generated photo that carries metadata", async ({}, testInfo) => {
    chromiumOnly(testInfo);
    const { root, originals, work } = sandbox("real-checker");
    const dirty = await writeSource(originals, {
      name: "dirty",
      format: "jpeg",
      width: 900,
      height: 600,
      dirty: true,
    });
    // An encoder that keeps metadata, as a regression would: the command's own
    // checker (not an injected one) has to catch it.
    const preload = path.join(originals, "keep-metadata.cjs");
    writeFileSync(
      preload,
      `const sharp = require(${JSON.stringify(path.join(ROOT, "node_modules/sharp"))});\n` +
        `const webp = sharp.prototype.webp;\n` +
        `sharp.prototype.webp = function (options) { return webp.call(this.keepExif().keepXmp(), options); };\n`
    );
    const before = tree(root);
    const run = photos(work, ["trail-notes", dirty], {
      NODE_OPTIONS: `--require ${preload}`,
    });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain("public/blog/trail-notes/dirty-800.webp");
    expect(run.stderr).toMatch(/EXIF|XMP/i);
    expect(run.stdout).not.toContain("<Photo");
    expect(tree(root)).toEqual(before);
    // The control: the same photo without the sabotaged encoder is accepted.
    expect(photos(work, ["trail-notes", dirty]).status).toBe(0);
  });

  test("a rejected run leaves an earlier run's photos as they were", async ({}, testInfo) => {
    chromiumOnly(testInfo);
    const { root, originals, work } = sandbox("rerun");
    const good = await jpegIn(originals, "kept");
    const first = photos(work, ["trail-notes", good]);
    expect(first.status).toBe(0);
    const extra = await jpegIn(originals, "extra");
    const before = tree(root);
    const code = await runPhotos({
      cwd: work,
      args: ["trail-notes", extra],
      out: () => undefined,
      err: () => undefined,
      check: () => ["chunk EXIF"],
    });
    expect(code).not.toBe(0);
    expect(tree(root)).toEqual(before);
  });
});

// ---------------------------------------------------------------------------
// AC4: the Gallery's props are checked. Each case runs the check the build
// runs, in-process (orchestrator-approved correction: a full build per case
// is too dear on the shared machine); one real build with one planted case
// proves the build wires the check in.

type Props = Record<string, string | undefined>;

const GOOD: Props = {
  src: "/blog/photo-fixture/trail-1600.webp",
  width: "1200",
  height: "800",
  alt: "Alt text",
  caption: "Caption",
};

interface PropCase {
  name: string;
  props: Props;
  says: RegExp;
}

const PROP_CASES: PropCase[] = [
  ...(["src", "alt", "caption", "width", "height"] as const).map(
    (missing): PropCase => ({
      name: `${missing} missing`,
      props: { ...GOOD, [missing]: undefined },
      says: new RegExp(`"${missing}" is required`),
    })
  ),
  ...(["width", "height"] as const).flatMap((dimension) =>
    [
      ["non-numeric", "wide"],
      ["zero", "0"],
      ["negative", "-12"],
      ["fractional", "12.5"],
    ].map(
      ([kind, value]): PropCase => ({
        name: `${dimension} ${kind}`,
        props: { ...GOOD, [dimension]: value },
        says: new RegExp(`"${dimension}" must be a positive whole number`),
      })
    )
  ),
  {
    name: "src in another post's folder",
    props: { ...GOOD, src: "/blog/other-post/trail-1600.webp" },
    says: /"src" must be under \/blog\/photo-fixture\//,
  },
  {
    name: "alt left as the placeholder",
    props: { ...GOOD, alt: PLACEHOLDERS.alt },
    says: /"alt" still holds the TODO placeholder/,
  },
  {
    name: "caption left as the placeholder",
    props: { ...GOOD, caption: PLACEHOLDERS.caption },
    says: /"caption" still holds the TODO placeholder/,
  },
  ...(["alt", "caption"] as const).flatMap((name) =>
    [
      ["TODO joined to a word", "TODOcaption"],
      ["TODO then an underscore", "TODO_caption"],
      ["lower-case todo", "todo: later"],
      ["TODO after spaces", "  TODO later"],
    ].map(
      ([kind, value]): PropCase => ({
        name: `${name} with ${kind}`,
        props: { ...GOOD, [name]: value },
        says: new RegExp(`"${name}" still holds the TODO placeholder`),
      })
    )
  ),
];

test.describe("gallery props checked", () => {
  test("TODO away from the start of a value passes", async ({}, testInfo) => {
    chromiumOnly(testInfo);
    expect(
      parsePhoto(
        FIXTURE_SLUG,
        { ...GOOD, alt: "A TODO list on a desk", caption: "Mastodon" },
        1
      )
    ).toMatchObject({ alt: "A TODO list on a desk", caption: "Mastodon" });
  });

  test("a good photo passes", async ({}, testInfo) => {
    chromiumOnly(testInfo);
    expect(parsePhoto(FIXTURE_SLUG, GOOD, 1)).toEqual({
      src: GOOD.src,
      alt: "Alt text",
      caption: "Caption",
      width: 1200,
      height: 800,
    });
  });

  for (const item of PROP_CASES)
    test(item.name, async ({}, testInfo) => {
      chromiumOnly(testInfo);
      expect(() => parsePhoto(FIXTURE_SLUG, item.props, 1)).toThrow(item.says);
      // The error names the post.
      expect(() => parsePhoto(FIXTURE_SLUG, item.props, 1)).toThrow(
        `content/blog/${FIXTURE_SLUG}.mdx`
      );
    });

  test("the production build fails on a planted bad photo", async ({}, testInfo) => {
    chromiumOnly(testInfo, 900);
    const { repo, run } = await fixtureRepo("props");
    expect(run.status, run.stderr).toBe(0);
    const good = parseSnippet(run.stdout).photos[0];
    writeFixturePost(
      repo,
      `<Gallery>\n  <Photo src="${good.src}" width="12.5" height="${good.height}" alt="Alt text" caption="Caption" />\n</Gallery>\n`
    );
    const built = build(repo);
    expect(built.status, built.output.slice(-1500)).not.toBe(0);
    expect(built.output).toContain(`content/blog/${FIXTURE_SLUG}.mdx`);
    expect(built.output).toMatch(/"width" must be a positive whole number/);
  });
});

// ---------------------------------------------------------------------------
// AC5 and AC6: the Gallery on the marathon post, as drawn.

interface Shot {
  alt: string;
  caption: string;
}

/** The marathon post's photos, in the order it lists them. */
function marathonShots(): Shot[] {
  return [...read(POST).matchAll(/<Photo\b[^>]*>/g)].map(([tag]) => {
    const attr = (name: string) =>
      new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1] ?? "";
    return { alt: attr("alt"), caption: attr("caption") };
  });
}

const marathonManifest = () =>
  JSON.parse(read(`${MARATHON_DIR}/photos.json`)) as ListedManifest;

const marathonUrls = () =>
  Object.values(marathonManifest().photos).flatMap((p) =>
    p.variants.map((v) => v.src)
  );

async function openMarathon(
  browser: Browser,
  baseURL: string,
  width: Width,
  options: { reducedMotion?: "reduce" | "no-preference"; scale?: number } = {}
) {
  const context = await browser.newContext({
    baseURL,
    viewport: SIZES[width],
    deviceScaleFactor: options.scale ?? 1,
    reducedMotion: options.reducedMotion ?? "no-preference",
  });
  const page = await context.newPage();
  await stubVercelInsights(page);
  await page.goto(MARATHON, { waitUntil: "load" });
  await page.locator("main").first().waitFor({ state: "visible" });
  await page.evaluate(() => document.fonts.ready);
  return { context, page };
}

/** Which photos are showing, by the opacity of each. */
const shown = (page: Page) =>
  page
    .locator('figure[aria-label="Gallery"] img[data-gallery-photo]')
    .evaluateAll((imgs) =>
      imgs.flatMap((img, index) =>
        getComputedStyle(img).opacity === "1" ? [index] : []
      )
    );

test.describe("gallery as drawn", () => {
  for (const width of WIDTHS)
    for (const motion of ["no-preference", "reduce"] as const)
      test(`${width} with ${motion === "reduce" ? "reduced" : "standard"} motion`, async ({
        browser,
        baseURL,
      }, testInfo) => {
        chromiumOnly(testInfo);
        const shots = marathonShots();
        const count = shots.length;
        expect(count).toBeGreaterThanOrEqual(2);
        const { context, page } = await openMarathon(browser, baseURL!, width, {
          reducedMotion: motion,
        });
        const gallery = page.locator('figure[aria-label="Gallery"]');
        await expect(gallery).toHaveCount(1);
        const photoImgs = gallery.locator("img[data-gallery-photo]");
        const thumbs = gallery.getByRole("button", {
          name: /^Photo \d+ of \d+$/,
        });
        const previous = gallery.getByRole("button", {
          name: "Previous photo",
        });
        const next = gallery.getByRole("button", { name: "Next photo" });
        const counter = gallery.locator("[data-gallery-counter]");
        const caption = gallery.locator("figcaption");
        await expect(photoImgs).toHaveCount(count);
        await expect(thumbs).toHaveCount(count);

        /** The change a pick makes, once settled. */
        const expectAt = async (index: number, step: string) => {
          await expect(counter, step).toHaveText(`${index + 1} / ${count}`);
          await expect(caption, step).toHaveText(shots[index].caption);
          await expect
            .poll(() => shown(page), { message: step })
            .toEqual([index]);
          for (let i = 0; i < count; i++) {
            await expect(
              thumbs.nth(i),
              `${step}: thumbnail ${i + 1}`
            ).toHaveAttribute("aria-pressed", i === index ? "true" : "false");
          }
          await expect(photoImgs.nth(index), step).toHaveAttribute(
            "alt",
            shots[index].alt
          );
        };

        await expectAt(0, "at the start");
        // Only one photo is showing, with its caption and "n / N".
        expect(await shown(page)).toEqual([0]);
        await expect(gallery.getByText(`1 / ${count}`)).toBeVisible();

        // Next, one photo at a time, wrapping from the last to the first.
        for (let step = 1; step <= count; step++) {
          await next.click();
          await expectAt(step % count, `next ${step}`);
        }
        // Previous wraps from the first to the last, then walks back.
        for (let step = 1; step <= count; step++) {
          await previous.click();
          await expectAt((count - step) % count, `previous ${step}`);
        }
        // Each thumbnail picks its own photo.
        // Every index once, in a fixed shuffled order built from the count.
        const order = Array.from({ length: count }, (_, i) => i).sort(
          (a, b) => ((a * 7) % (count + 1)) - ((b * 7) % (count + 1))
        );
        for (const index of order) {
          await thumbs.nth(index).click();
          await expectAt(index, `thumbnail ${index + 1}`);
        }

        // A pick crossfades over 200 ms with standard motion, and is instant
        // under reduced motion.
        await thumbs.nth(0).click();
        await expectAt(0, "back to the first");
        await next.click();
        const transitions = await page.evaluate(() =>
          document
            .getAnimations()
            .filter(
              (a): a is CSSTransition =>
                a instanceof CSSTransition && a.transitionProperty === "opacity"
            )
            .map((a) => {
              const keys = (a.effect as KeyframeEffect).getKeyframes();
              return {
                photo: [
                  ...document.querySelectorAll("img[data-gallery-photo]"),
                ].indexOf((a.effect as KeyframeEffect).target as Element),
                from: String(keys[0]?.opacity),
                to: String(keys[keys.length - 1]?.opacity),
                duration: a.effect?.getComputedTiming().duration,
                easing: a.effect?.getTiming().easing,
              };
            })
        );
        if (motion === "reduce") {
          expect(transitions).toEqual([]);
          expect(await shown(page)).toEqual([1]);
        } else {
          // Both halves of the crossfade run: the outgoing photo fades from
          // 1 to 0 and the incoming one from 0 to 1, each over 200 ms.
          const outgoing = transitions.filter((t) => t.photo === 0);
          const incoming = transitions.filter((t) => t.photo === 1);
          expect(transitions).toHaveLength(2);
          expect(outgoing).toHaveLength(1);
          expect(incoming).toHaveLength(1);
          expect([outgoing[0].from, outgoing[0].to]).toEqual(["1", "0"]);
          expect([incoming[0].from, incoming[0].to]).toEqual(["0", "1"]);
          for (const t of transitions) {
            expect(t.duration).toBe(200);
            expect(t.easing).toBe("ease");
          }
        }
        const duration = await photoImgs
          .nth(0)
          .evaluate((el) => getComputedStyle(el).transitionDuration);
        expect(duration).toBe(motion === "reduce" ? "0s" : "0.2s");
        // The frame has the 14px radius.
        const radius = await gallery
          .locator("div")
          .first()
          .evaluate((el) => getComputedStyle(el).borderTopLeftRadius);
        expect(radius).toBe("14px");
        await context.close();
      });

  for (const width of WIDTHS)
    for (const scale of [1, 2])
      test(`${width} requests only listed variants, at ${scale}x`, async ({
        browser,
        baseURL,
      }, testInfo) => {
        chromiumOnly(testInfo);
        const listed = marathonManifest();
        const urls = marathonUrls();
        const requested: string[] = [];
        const context = await browser.newContext({
          baseURL,
          viewport: SIZES[width],
          deviceScaleFactor: scale,
        });
        const page = await context.newPage();
        context.on("request", (request) => {
          const { pathname } = new URL(request.url());
          if (pathname.startsWith("/blog/first-marathon/"))
            requested.push(pathname);
        });
        await stubVercelInsights(page);
        await page.goto(MARATHON, { waitUntil: "load" });
        const gallery = page.locator('figure[aria-label="Gallery"]');
        await gallery.waitFor({ state: "visible" });
        // Visit every photo so each one loads.
        for (let i = 0; i < marathonShots().length; i++)
          await gallery.getByRole("button", { name: "Next photo" }).click();
        await page.waitForLoadState("load");
        const images = await gallery.locator("img").evaluateAll((imgs) =>
          imgs.map((img) => ({
            current: new URL((img as HTMLImageElement).currentSrc).pathname,
            rendered: img.getBoundingClientRect().width,
            complete: (img as HTMLImageElement).complete,
            thumb: img.closest("button") !== null,
          }))
        );
        expect(images).toHaveLength(2 * marathonShots().length);
        for (const image of images) {
          expect(urls, image.current).toContain(image.current);
          const own = Object.values(listed.photos).find((p) =>
            p.variants.some((v) => v.src === image.current)
          )!;
          const variant = own.variants.find((v) => v.src === image.current)!;
          const smallest = own.variants[0];
          expect(
            variant.width <= 2 * image.rendered * scale ||
              variant.src === smallest.src,
            `${image.current} for ${Math.round(image.rendered)} px at ${scale}x`
          ).toBe(true);
        }
        for (const pathname of requested.filter((p) => !p.includes("/cover-")))
          expect(urls, pathname).toContain(pathname);
        await context.close();
      });

  test("the loader returns the variant for each width", async ({}, testInfo) => {
    chromiumOnly(testInfo);
    // A fixture with two distinct encoded widths, made by the command.
    const { originals, work } = sandbox("loader");
    const file = await writeSource(originals, {
      name: "wide",
      format: "jpeg",
      width: 1800,
      height: 1200,
    });
    expect(photos(work, ["loader-post", file]).status).toBe(0);
    const listed = manifestAt(work, "loader-post").photos.wide.variants;
    expect(new Set(listed.map((v) => v.width)).size).toBe(2);
    const script = path.join(originals, "loader.ts");
    writeFileSync(
      script,
      `import imageLoader from ${JSON.stringify(path.join(ROOT, "lib/image-loader.ts"))};\n` +
        `const [src, ...widths] = process.argv.slice(2);\n` +
        `console.log(JSON.stringify(widths.map((w) => imageLoader({ src, width: Number(w) }))));\n`
    );
    const request = (src: string, widths: number[], cwd = work) =>
      JSON.parse(
        spawnSync(TSX, [script, src, ...widths.map(String)], {
          cwd,
          encoding: "utf8",
          env: cleanEnv({ NODE_NO_WARNINGS: "1" }),
        }).stdout
      ) as string[];
    // Either variant's URL, or any width in between, picks by width.
    const [small, large] = listed;
    expect(request(large.src, [small.width])).toEqual([small.src]);
    expect(request(large.src, [small.width + 1])).toEqual([large.src]);
    expect(request(large.src, [large.width])).toEqual([large.src]);
    expect(request(small.src, [large.width])).toEqual([large.src]);
    expect(request(small.src, [100, 3000])).toEqual([small.src, large.src]);
    // The committed marathon manifest has two widths for its first photo.
    const first = Object.values(marathonManifest().photos)[0].variants;
    const widths = first.map((v) => v.width);
    expect(first).toHaveLength(2);
    expect(new Set(widths).size).toBe(2);
    expect(request(first[first.length - 1].src, widths, ROOT)).toEqual(
      first.map((v) => v.src)
    );
    // A source that is not a listed variant is not served.
    const unknown = spawnSync(
      TSX,
      [script, "/blog/loader-post/other-800.webp", "800"],
      { cwd: work, encoding: "utf8", env: cleanEnv({ NODE_NO_WARNINGS: "1" }) }
    );
    expect(unknown.status).not.toBe(0);
  });
});

test.describe("marathon gallery", () => {
  for (const width of WIDTHS)
    test(`at ${width}`, async ({ browser, baseURL }, testInfo) => {
      chromiumOnly(testInfo);
      const urls = marathonUrls();
      const social = /(^|\.)(instagram\.com|facebook\.net)$/;
      const socialRequests: string[] = [];
      const context = await browser.newContext({
        baseURL,
        viewport: SIZES[width],
      });
      const page = await context.newPage();
      page.on("request", (request) => {
        if (social.test(new URL(request.url()).hostname))
          socialRequests.push(request.url());
      });
      const errors = collectErrors(page);
      await stubVercelInsights(page);
      await page.goto(MARATHON, { waitUntil: "load" });
      await page.waitForLoadState("networkidle");

      const gallery = page.locator('article figure[aria-label="Gallery"]');
      await expect(gallery).toHaveCount(1);
      await expect(gallery.locator("img[data-gallery-photo]")).toHaveCount(
        marathonShots().length
      );
      const sources = await gallery
        .locator("img")
        .evaluateAll((imgs) =>
          imgs.map((img) => new URL((img as HTMLImageElement).src).pathname)
        );
      for (const src of sources) expect(urls, src).toContain(src);
      // No link card, and nothing from Instagram or Facebook.
      await expect(
        page
          .locator("article a")
          .filter({ hasText: /View on (Instagram|Facebook)/ })
      ).toHaveCount(0);
      await expect(page.locator('a[href*="instagram.com"]')).toHaveCount(0);
      await expect(page.locator(".fb-post, #fb-root")).toHaveCount(0);
      expect(socialRequests).toEqual([]);
      expect(errors).toEqual([]);
      await context.close();
    });

  test("every srcset offers each width once", async ({ baseURL }, testInfo) => {
    chromiumOnly(testInfo);
    const html = await (await fetch(`${baseURL}${MARATHON}`)).text();
    const sets = [...html.matchAll(/ srcSet="([^"]*)"| srcset="([^"]*)"/g)].map(
      (m) => m[1] ?? m[2]
    );
    expect(sets.length).toBeGreaterThan(0);
    for (const set of sets) {
      const widths = set.split(",").map((c) => c.trim().split(/\s+/)[1]);
      expect(new Set(widths).size, set).toBe(widths.length);
    }
  });

  test("the post and its manifest", async ({}, testInfo) => {
    chromiumOnly(testInfo);
    const source = read(POST);
    expect(source).not.toMatch(/SocialPost|instagram|facebook/i);
    expect(source).toContain("<Gallery>");
    const urls = marathonUrls();
    expect(urls.length).toBeGreaterThan(0);
    for (const match of source.matchAll(/<Photo\b[^>]*\bsrc="([^"]*)"/g))
      expect(urls, match[1]).toContain(match[1]);
    for (const url of urls)
      expect(existsSync(path.join(ROOT, "public", url)), url).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// AC7: scope.

/** Paths a PRV-16 diff may touch; a trailing slash is a directory. */
const WHOLE = [
  "scripts/photos/",
  "components/gallery/",
  "app/blog/[slug]/page.tsx",
  "components/blog/ClientComponents.tsx",
  "components/blog/PostMore.tsx",
  "components/blog/SocialPost.tsx",
  POST,
  `${MARATHON_DIR}/`,
  "e2e/fixtures/photos/photo-fixture.mdx",
  "e2e/fixtures/photos/trail.jpg",
  "e2e/fixtures/marathon-card.json",
  SPEC_FILE,
  "lib/image-loader.ts",
  "e2e/guards.spec.ts",
  "e2e/writing.spec.ts",
  "package.json",
  ".gitignore",
  SECTIONS,
  MERGED,
  TICKET,
];

const inList = (file: string, list: string[]) =>
  list.some((s) => (s.endsWith("/") ? file.startsWith(s) : file === s));

/** What is outside the PRV-16 boundary, from `git diff --name-only`. */
const outsideScope = (files: string[]) =>
  files.filter((file) => !inList(file, WHOLE));

function ownPr(): { range: PrRange } | { skip: string } {
  const range = prRange();
  if (!range) return { skip: NO_PR };
  const has = spawnSync(
    "git",
    ["cat-file", "-e", `${range.base}:${SPEC_FILE}`],
    {
      cwd: ROOT,
    }
  );
  if (has.status === 0)
    return { skip: `${range.base} already holds ${SPEC_FILE}` };
  return { range };
}

const showJson = <T>(commit: string, file: string): T =>
  JSON.parse(git(["show", `${commit}:${file}`])) as T;

/** The scenario PRV-1 wrote for the link card, which AC6 replaces. */
const REMOVED_TEST = "marathon post embeds as links";

/** A spec file cut at each `  test(` line. */
function testBlocks(source: string): { title: string; text: string }[] {
  return source.split(/\n(?=  test\()/).map((text, i) => ({
    title: /^ {2}test\(\s*"([^"\\\n]*)",/.exec(text)?.[1] ?? `(part ${i})`,
    text,
  }));
}

/**
 * `before` with the marathon scenario cut out: every other block and every
 * other line stays, so the change is that one removal and nothing else.
 */
const withoutScenario = (before: string) =>
  testBlocks(before)
    .filter((block) => block.title !== REMOVED_TEST)
    .map((block) => block.text)
    .join("\n");

/** The header's and footer's links, in order, at one width. */
async function chromeLinks(browser: Browser, origin: string, route: string) {
  const context = await browser.newContext({
    viewport: SIZES[1440],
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
        ].map(
          (a) =>
            [
              (a.textContent ?? "").replace(/\s+/g, " ").trim(),
              a.getAttribute("href") ?? "",
            ] as [string, string]
        );
      return {
        header: list('[data-board-section="chrome/header"]'),
        footer: list('[data-board-section="chrome/footer"]'),
      };
    });
  } finally {
    await context.close();
  }
}

const locationOf = (r: Response) =>
  (r.headers.get("location") ?? "").replace(/^https?:\/\/localhost:\d+/, "");

test("changes stay within PRV-16 scope", async ({
  browser,
  baseURL,
}, testInfo) => {
  chromiumOnly(testInfo, 1200);
  const own = ownPr();
  test.skip(
    "skip" in own,
    `${"skip" in own ? own.skip : ""}: PRV-16's scope is checked on its own PR.`
  );
  const { base: tip, head } = (own as { range: PrRange }).range;
  // The branch is compared with where it left main, not with main's tip: what
  // main gained since is not this ticket's change.
  const base = git(["merge-base", tip, head]).trim();
  const files = git(["diff", "--name-only", "--no-renames", base, head])
    .split("\n")
    .filter(Boolean);
  expect(outsideScope(files)).toEqual([]);
  // Control: the boundary catches what it should.
  expect(
    outsideScope([
      "components/profile/Profile.tsx",
      "e2e/profiles.spec.ts",
      "docs/tickets/PRV-15.md",
      "public/img/seth-400.webp",
      "scripts/photos/manifest.json.bak",
      "app/globals.css",
      "content/blog/welcome.mdx",
      "scripts/photos/cli.ts",
      "docs/tickets/PRV-16.md",
      "e2e/fixtures/perf-baseline.json",
      "e2e/fixtures/photos/other.jpg",
    ])
  ).toEqual([
    "components/profile/Profile.tsx",
    "e2e/profiles.spec.ts",
    "docs/tickets/PRV-15.md",
    "public/img/seth-400.webp",
    "app/globals.css",
    "content/blog/welcome.mdx",
    "e2e/fixtures/perf-baseline.json",
    "e2e/fixtures/photos/other.jpg",
  ]);

  // package.json changes only scripts.photos.
  const pkgBefore = showJson<{ scripts: Record<string, string> }>(
    base,
    "package.json"
  );
  const pkgAfter = showJson<{ scripts: Record<string, string> }>(
    head,
    "package.json"
  );
  expect(pkgAfter.scripts.photos).toBe("tsx scripts/photos/cli.ts");
  expect({
    ...pkgAfter,
    scripts: { ...pkgAfter.scripts, photos: "" },
  }).toEqual({ ...pkgBefore, scripts: { ...pkgBefore.scripts, photos: "" } });
  expect(pkgBefore.scripts.photos).toBeUndefined();

  // guards.spec.ts changes by removing the marathon scenario, the import it
  // alone used, and nothing else.
  const guardsBefore = git(["show", `${base}:e2e/guards.spec.ts`]);
  const guardsAfter = git(["show", `${head}:e2e/guards.spec.ts`]);
  expect(guardsBefore).toContain(`test("${REMOVED_TEST}"`);
  expect(guardsAfter).not.toContain(REMOVED_TEST);
  expect(guardsAfter).toBe(
    withoutScenario(guardsBefore).replace(
      'import marathonCard from "./fixtures/marathon-card.json";\n',
      ""
    )
  );
  // The check itself: it refuses an edit to any other test.
  expect(
    withoutScenario(guardsBefore).replace(
      'test("every URL resolves"',
      'test("every URL resolves", /* x */'
    )
  ).not.toBe(guardsAfter);

  // sections.json changes only the PRV-16 rows' built flags, and merged.json
  // gains only PRV-16, last.
  const rowIds = [
    "post-life/header",
    "post-life/article",
    "post-life/gallery",
    "post-life/more",
  ];
  const before = showJson<Sections>(base, SECTIONS);
  const after = showJson<Sections>(head, SECTIONS);
  const strip = (s: Sections) => ({
    ...s,
    rows: s.rows.map((r) =>
      rowIds.includes(r.id) ? { ...r, built: false } : r
    ),
  });
  expect(strip(after)).toEqual(strip(before));
  expect(
    after.rows.filter((r) => r.ticket === "PRV-16").map((r) => r.id)
  ).toEqual(rowIds);
  for (const id of rowIds) {
    expect(before.rows.find((r) => r.id === id)?.built, id).toBe(false);
    expect(after.rows.find((r) => r.id === id)?.built, id).toBe(true);
  }
  expect(showJson<string[]>(head, MERGED)).toEqual([
    ...showJson<string[]>(base, MERGED),
    "PRV-16",
  ]);

  // urls.json is untouched.
  expect(git(["show", `${head}:e2e/fixtures/urls.json`])).toBe(
    git(["show", `${base}:e2e/fixtures/urls.json`])
  );
  const urls = showJson<{ urls: string[] }>(
    base,
    "e2e/fixtures/urls.json"
  ).urls;

  // Existing site photos resolve to the same URLs as at the base.
  const baseManifest = showJson<{
    images: Record<string, { variants: { src: string; width: number }[] }>;
  }>(base, "scripts/photos/manifest.json");
  for (const [key, entry] of Object.entries(baseManifest.images))
    for (const width of [16, 64, 400, 401, 800, 801, 1200, 3840]) {
      const expected =
        entry.variants.find((v) => v.width >= width) ??
        entry.variants[entry.variants.length - 1];
      expect(siteLoader({ src: key, width }), `${key} at ${width}`).toBe(
        expected.src
      );
    }

  // Every base URL answers as it did, with the same shared navigation; only
  // the marathon post shows a Gallery where the link card was.
  const dir = exportCommit(base, "base");
  const built = build(dir);
  expect(built.status, built.output.slice(-2000)).toBe(0);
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
      }
      if (was.status === 200 && !route.startsWith("/api")) {
        const [a, b] = [
          await chromeLinks(browser, served.url, route),
          await chromeLinks(browser, String(baseURL), route),
        ];
        expect(b, `${route}: shared navigation`).toEqual(a);
      }
    }
    // The link card at the base is gone, and a Gallery is there instead.
    const [oldPage, newPage] = await Promise.all([
      fetch(`${served.url}${MARATHON}`).then((r) => r.text()),
      fetch(`${baseURL}${MARATHON}`).then((r) => r.text()),
    ]);
    expect(oldPage).toContain("instagram.com/p/");
    expect(newPage).not.toContain("instagram.com");
    expect(newPage).toContain('aria-label="Gallery"');
  } finally {
    served.stop();
  }
});

// ---------------------------------------------------------------------------
// AC8: the rows this ticket builds.

test("PRV-16 fidelity rows", async ({ browser }, testInfo) => {
  chromiumOnly(testInfo, 1800);
  const sections = JSON.parse(read(SECTIONS)) as Sections;
  const mine = sections.rows.filter((r) => r.ticket === "PRV-16");
  expect(mine.map((r) => r.id)).toEqual([
    "post-life/header",
    "post-life/article",
    "post-life/gallery",
    "post-life/more",
  ]);
  for (const row of mine) expect(row.built, row.id).toBe(true);
  const merged = JSON.parse(read(MERGED)) as string[];
  expect(merged).toContain("PRV-16");
  // PRV-16 is last only in its own PR; later PRs append their own tickets.
  if ("range" in ownPr()) expect(merged[merged.length - 1]).toBe("PRV-16");
  // Every comparison the harness owes these rows: each state the row draws at
  // a width, in both themes, with motion and again with reduced motion. A
  // width that no board draws is skipped.
  const owed = (state: string) => {
    const ticket = sections.states[state]?.ticket;
    return !ticket || merged.includes(ticket);
  };
  const wanted: string[] = [];
  for (const row of mine)
    for (const width of ["1440", "390"] as const) {
      expect(
        row.sources[width],
        `${row.id} is drawn at ${width}`
      ).toBeDefined();
      const states = rowStates(sections, row, width).filter(owed);
      expect(states.length, `${row.id} at ${width}`).toBeGreaterThan(0);
      for (const theme of ["light", "dark"])
        for (const state of states)
          for (const rm of [false, true])
            wanted.push(
              `${row.id} ${stateName(state, { rm })} ${width} ${theme}`
            );
    }
  expect(new Set(wanted).size, "no comparison is owed twice").toBe(
    wanted.length
  );
  // Against a build with only the life posts the boards draw
  // (e2e/support/drawn-life.ts): later life posts give this post neighbours
  // the board doesn't draw.
  const result = await checkSiteWithDrawnLife({
    dir: path.join(ROOT, "docs/boards"),
    baseURL: String(testInfo.project.use.baseURL),
    browser,
    only: { rows: mine.map((r) => r.id) },
  });
  expect([...result.checked].sort()).toEqual([...wanted].sort());
  expect(result.failures.map(describeFailure)).toEqual([]);
});
