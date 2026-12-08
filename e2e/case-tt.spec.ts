import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, type Page, type TestInfo } from "@playwright/test";
import matter from "gray-matter";
import sharp from "sharp";
import { writeVariants } from "../scripts/photos/core";
import { checkWebp } from "../scripts/image-metadata";
import { checkSite } from "../scripts/boards/check";
import { describe as describeFailure } from "../scripts/boards/compare";
import { rowStates } from "../scripts/boards/plan";
import { parseDeviations, type Sections } from "../scripts/boards/model";
import { git, prRange, ROOT, type PrRange } from "./support/git";
import { stubVercelInsights } from "./support/page";
import { test } from "./support/test";

/**
 * PRV-13: the Tally & Trace case study shows current screens, built on made-up
 * data, with a provenance record for each file. Boards: pages-case-desktop and
 * pages-case-phone.
 */

const SIZES = {
  1440: { width: 1440, height: 900 },
  390: { width: 390, height: 844 },
} as const;
type Width = keyof typeof SIZES;
const WIDTHS = [1440, 390] as const;

const ROUTE = "/work/tallyandtrace";
const DIR = "public/work/tallyandtrace";
const PROVENANCE = "docs/provenance/tallyandtrace.md";
const PROJECT = "content/projects/tallyandtrace.mdx";
const SECTIONS = "docs/boards/sections.json";
const MERGED = "docs/boards/merged.json";
const DEVIATIONS = "docs/boards/deviations.md";
const TICKET = "docs/tickets/PRV-13.md";
const OWNED_ROWS = ["D20", "D21", "D22", "D23", "D24", "D25", "D26", "D27"];
const SPEC_FILE = "e2e/case-tt.spec.ts";
const PEOPLE_SPEC = "e2e/people.spec.ts";
const PRV13_ROWS = ["case/lead", "case/shots"];
const MAX_BYTES = 150 * 1024;

/**
 * The four slots in the board's order. The crop is the top-left of the source
 * screen, cut to the frame's ratio; the width is the one in the file name.
 */
const SLOTS = [
  {
    slot: "lead",
    file: "lead-1440.webp",
    name: "lead",
    crop: 810,
    width: 1440,
    height: 810,
    source: "design-tokens-dark-dashboard-desktop.png",
  },
  {
    slot: "Accounts",
    file: "accounts-960.webp",
    name: "accounts",
    crop: 900,
    width: 960,
    height: 600,
    source: "amounts-dark-accounts-desktop.png",
  },
  {
    slot: "Transactions",
    file: "transactions-960.webp",
    name: "transactions",
    crop: 900,
    width: 960,
    height: 600,
    source: "design-tokens-dark-transactions-desktop.png",
  },
  {
    slot: "Light mode",
    file: "light-960.webp",
    name: "light",
    crop: 900,
    width: 960,
    height: 600,
    source: "design-tokens-light-dashboard-desktop.png",
  },
] as const;
const CAPTIONS = ["Accounts", "Transactions", "Light mode"];

const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const bytes = (file: string) => readFileSync(path.join(ROOT, DIR, file));
const sha256 = (data: Buffer) =>
  createHash("sha256").update(data).digest("hex");

function chromiumOnly(testInfo: TestInfo) {
  test.skip(
    testInfo.project.name !== "chromium",
    "the case study is checked once, in Chromium, at the two board widths"
  );
}

async function open(page: Page, width: Width) {
  await page.setViewportSize(SIZES[width]);
  await stubVercelInsights(page);
  const response = await page.goto(ROUTE);
  expect(response?.status()).toBe(200);
  await expect(page.locator("h1")).toHaveCount(1);
}

const lead = (page: Page) => page.locator('[data-board-section="case/lead"]');
const shots = (page: Page) => page.locator('[data-board-section="case/shots"]');

/** Brings every image into view and waits until it has decoded. */
async function loaded(page: Page) {
  const images = page.locator(
    '[data-board-section="case/lead"] img, [data-board-section="case/shots"] img'
  );
  await expect(images).toHaveCount(4);
  for (const img of await images.all()) {
    await img.scrollIntoViewIfNeeded();
    await expect
      .poll(() =>
        img.evaluate(
          (el) =>
            (el as HTMLImageElement).complete &&
            (el as HTMLImageElement).naturalWidth
        )
      )
      .toBeGreaterThan(0);
  }
  return images;
}

const NO_PR =
  "PR_BASE_SHA and PR_HEAD_SHA are not both set, so there is no explicit PR range to judge";

/** The PR range only when it is named: a guessed base would be wrong on a stack. */
function explicitRange(): PrRange | null {
  const named = (name: string) => Boolean(process.env[name]?.trim());
  if (!named("PR_BASE_SHA") || !named("PR_HEAD_SHA")) return null;
  return prRange();
}

/** The PR this suite was written for: a base that already holds it is a later PR. */
function ownPr(): { range: PrRange } | { skip: string } {
  const range = explicitRange();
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

// ---------------------------------------------------------------------------
// AC1

/** The February screens: any reference to the old Cloudinary uploads. */
const FEBRUARY = /Screen_Shot_2026-02-24/;

test("no February screens", async ({ request }, testInfo) => {
  chromiumOnly(testInfo);
  const front = matter(read(PROJECT)).data;
  expect("thumbnail" in front).toBe(false);
  for (const route of [ROUTE, "/work", "/"]) {
    const response = await request.get(route);
    expect(response.status(), route).toBe(200);
    const html = await response.text();
    expect(FEBRUARY.test(html), route).toBe(false);
  }
});

// ---------------------------------------------------------------------------
// AC2

test("slots filled as drawn", async ({ page }, testInfo) => {
  chromiumOnly(testInfo);
  for (const width of WIDTHS) {
    await open(page, width);
    await loaded(page);
    const leadImg = lead(page).locator("img");
    await expect(leadImg).toHaveCount(1);
    const leadSrc = (await leadImg.getAttribute("src")) ?? "";
    expect(leadSrc.endsWith(`/${SLOTS[0].file}`)).toBe(true);
    const frames = shots(page).locator("figure");
    await expect(frames).toHaveCount(3);
    await expect(shots(page).locator("h2")).toHaveText("Screenshots");
    const srcs = await shots(page)
      .locator("img")
      .evaluateAll((els) =>
        els.map((el) => (el as HTMLImageElement).getAttribute("src") ?? "")
      );
    // prettier-ignore
    expect(srcs).toEqual(SLOTS.slice(1).map((s) => `/work/tallyandtrace/${s.file}`));
    const captions = await frames.locator("figcaption").allInnerTexts();
    expect(captions.map((c) => c.trim())).toEqual(CAPTIONS);
    const alts = await page
      .locator(
        '[data-board-section="case/lead"] img, [data-board-section="case/shots"] img'
      )
      .evaluateAll((els) => els.map((el) => (el as HTMLImageElement).alt));
    expect(alts).toHaveLength(4);
    for (const alt of alts) expect(alt).toMatch(/figures are made up/i);
  }
});

// ---------------------------------------------------------------------------
// AC3

/** Whether the rendered content of an image is stretched: its box under the
 * image's object-fit, against its intrinsic ratio. A cover or contain fit
 * scales both sides alike, so the content keeps the intrinsic ratio; a fill
 * stretches it to the box. */
function contentRatio(box: {
  w: number;
  h: number;
  fit: string;
  nw: number;
  nh: number;
}) {
  if (box.fit === "fill") return box.w / box.h;
  return box.nw / box.nh;
}

test("light and true", async ({ page }, testInfo) => {
  chromiumOnly(testInfo);
  for (const s of SLOTS) {
    const data = bytes(s.file);
    expect(data.length, s.file).toBeLessThanOrEqual(MAX_BYTES);
    expect(data.subarray(0, 4).toString("latin1"), s.file).toBe("RIFF");
    expect(data.subarray(8, 12).toString("latin1"), s.file).toBe("WEBP");
    expect(checkWebp(data), s.file).toEqual([]);
    const meta = await sharp(data).metadata();
    expect(meta.format, s.file).toBe("webp");
    // prettier-ignore
    expect([meta.exif, meta.xmp, meta.icc, meta.iptc], s.file).toEqual([undefined, undefined, undefined, undefined]);
    expect([meta.width, meta.height], s.file).toEqual([s.width, s.height]);
  }
  for (const width of WIDTHS) {
    await open(page, width);
    const images = await loaded(page);
    for (const [i, img] of (await images.all()).entries()) {
      const m = await img.evaluate((el) => {
        const e = el as HTMLImageElement;
        const r = e.getBoundingClientRect();
        return {
          w: r.width,
          h: r.height,
          fit: getComputedStyle(e).objectFit,
          nw: e.naturalWidth,
          nh: e.naturalHeight,
          frame: e.parentElement!.getBoundingClientRect(),
        };
      });
      const label = `${SLOTS[i].file} at ${width}`;
      const intrinsic = SLOTS[i].width / SLOTS[i].height;
      expect([m.nw, m.nh], label).toEqual([SLOTS[i].width, SLOTS[i].height]);
      // prettier-ignore
      expect(Math.abs(contentRatio(m) / intrinsic - 1), label).toBeLessThan(0.01);
      // The frame matches the picture, so the crop is small: every gallery
      // frame is 16 to 10 and the lead frame is 16 to 9 at 1440. At 390 the
      // lead frame is the board's 16 to 10 and covers the picture.
      if (i > 0 || width === 1440)
        expect(Math.abs(m.w / m.h / intrinsic - 1), label).toBeLessThan(0.01);
    }
  }
});

// ---------------------------------------------------------------------------
// AC4

interface Row {
  file: string;
  webp: string;
  source: string;
  commit: string;
  nonce: string;
}

/** The provenance table's rows. */
function provenanceRows(text: string): Row[] {
  return text
    .split("\n")
    .filter((l) => l.startsWith("|"))
    .map((l) =>
      l
        .split("|")
        .slice(1, -1)
        .map((c) => c.trim())
    )
    .filter((c) => c.length === 5 && c[0] !== "file" && !/^-+$/.test(c[0]))
    .map(([file, webp, source, commit, nonce]) => ({
      file,
      webp,
      source,
      commit,
      nonce,
    }));
}

/** PRV-8's photo script on a source screen with the publication settings. */
async function publish(
  slot: (typeof SLOTS)[number],
  png: Buffer
): Promise<Buffer> {
  const dir = mkdtempSync(path.join(tmpdir(), "prv13-"));
  try {
    const cropped = await sharp(png)
      .extract({ left: 0, top: 0, width: 1440, height: slot.crop })
      .png()
      .toBuffer();
    const [variant] = await writeVariants(
      cropped,
      slot.name,
      dir,
      "/work/tallyandtrace",
      [slot.width]
    );
    return readFileSync(path.join(dir, path.basename(variant.src)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("provenance matches", async ({ page }, testInfo) => {
  chromiumOnly(testInfo);
  const text = read(PROVENANCE);
  expect(/[\\/]/.test(text)).toBe(false);
  expect(/\b(home|tmp|srv)\b/.test(text)).toBe(false);
  const rows = provenanceRows(text);
  const published = readdirSync(path.join(ROOT, DIR))
    .filter((f) => f.endsWith(".webp"))
    .sort();
  expect(rows.map((r) => r.file).sort()).toEqual(published);
  // The variant list people.spec reads names exactly the files that ship.
  const shipped = published.map((f) => `${URL_DIR}/${f}`);
  // prettier-ignore
  expect(listedUrls(read(`${DIR}/photos.json`)).sort()).toEqual(shipped);
  // A malformed URL is not read as a file name.
  // prettier-ignore
  expect(listedUrls('[{"variants":[{"url":"le/work/tallyandtrace/ad-1440.webp"}]}]')).not.toEqual(["lead-1440.webp"].map((f) => `${URL_DIR}/${f}`));
  expect(rows).toHaveLength(4);
  for (const row of rows) {
    expect(row.webp).toBe(sha256(bytes(row.file)));
    expect(row.source).toMatch(/^[0-9a-f]{64}$/);
    expect(row.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(row.nonce).toMatch(/^[0-9a-f]{8}$/);
  }
  expect(new Set(rows.map((r) => r.commit)).size).toBe(1);
  expect(new Set(rows.map((r) => r.nonce)).size).toBe(1);

  // Each slot loads the WebP its row hashes.
  await open(page, 1440);
  const images = await loaded(page);
  const loadedSrcs = await images.evaluateAll((els) =>
    els.map((el) => (el as HTMLImageElement).currentSrc)
  );
  expect(loadedSrcs).toHaveLength(4);
  for (const [i, src] of loadedSrcs.entries()) {
    const body = await (await page.request.get(src)).body();
    // prettier-ignore
    expect(sha256(body), SLOTS[i].file).toBe(rows.find((r) => r.file === SLOTS[i].file)?.webp);
  }

  // The handoff: the screens' folder, the commit and the nonce of the run.
  const handoff = {
    screens: process.env.PRV13_SCREENS,
    commit: process.env.PRV13_TT_SHA,
    nonce: process.env.PRV13_NONCE,
  };
  if (!handoff.screens || !handoff.commit || !handoff.nonce) {
    testInfo.annotations.push({
      type: "handoff",
      description:
        "PRV13_SCREENS, PRV13_TT_SHA and PRV13_NONCE are not all set: the handoff checks did not run",
    });
    return;
  }
  for (const s of SLOTS) {
    const row = rows.find((r) => r.file === s.file)!;
    const png = readFileSync(path.join(handoff.screens, s.source));
    expect(row.source, s.file).toBe(sha256(png));
    expect(row.commit, s.file).toBe(handoff.commit);
    expect(row.nonce, s.file).toBe(handoff.nonce);
    expect(sha256(await publish(s, png)), s.file).toBe(row.webp);
  }
});

// ---------------------------------------------------------------------------
// AC5

const SCOPE = [
  "public/work/tallyandtrace/",
  PROVENANCE,
  PROJECT,
  SPEC_FILE,
  PEOPLE_SPEC,
  SECTIONS,
  MERGED,
  DEVIATIONS,
  TICKET,
];
const FRONT_FIELDS = ["thumbnail", "lead", "screenshots"];

const outsideScope = (files: string[]) =>
  files.filter(
    (f) => !SCOPE.some((s) => (s.endsWith("/") ? f.startsWith(s) : f === s))
  );

const URL_DIR = "/work/tallyandtrace";

/** The URLs a variant list names, each as written. */
function listedUrls(text: string): string[] {
  return (JSON.parse(text) as { variants: { url: string }[] }[]).flatMap((e) =>
    e.variants.map((v) => v.url)
  );
}

/** The 1-based line span of a function and the comment above it. */
function spanOf(lines: string[], name: string): [number, number] | undefined {
  const at = lines.findIndex((l) => l.startsWith(`function ${name}(`));
  if (at < 0) return undefined;
  let from = at;
  while (from > 0 && /^(\/\*\*| \*.*|\*\/)$/.test(lines[from - 1])) from--;
  const to = lines.findIndex((l, i) => i > at && l === "}");
  return [from + 1, to + 1];
}

/**
 * What PRV-13 may change in e2e/people.spec.ts: the local-photo lookup
 * (`postPhotoOf`), the slot check (`slotProblems`) and the controls its test
 * adds just before the Cloudinary loop. Any other changed line is a problem.
 */
function peopleSpecProblems(before: string, after: string): string[] {
  const dir = mkdtempSync(path.join(tmpdir(), "prv13-people-"));
  try {
    writeFileSync(path.join(dir, "a"), before);
    writeFileSync(path.join(dir, "b"), after);
    const out = spawnSync(
      "git",
      ["diff", "--no-index", "-U0", "--no-color", "a", "b"],
      { cwd: dir, encoding: "utf8" }
    ).stdout;
    const spans = (text: string, control: boolean) => {
      const lines = text.split("\n");
      const found = ["postPhotoOf", "slotProblems"].map((n) =>
        spanOf(lines, n)
      );
      const block = (start: string, end: string) => {
        const from = lines.findIndex((l) => l.includes(start));
        const to = lines.findIndex((l, i) => i > from && l === end);
        if (from >= 0) found.push([from + 1, to + 1]);
      };
      if (control) {
        block("A case's own screenshot", "  } finally {");
        block("Every file a case image names", "        }");
      }
      return found.filter((f): f is [number, number] => f !== undefined);
    };
    const was = spans(before, false);
    const now = spans(after, true);
    // Where the controls and the served-file loop are inserted: after the
    // line before `} finally {` that follows the last post control, and after
    // the picked-candidate check.
    const lines = before.split("\n");
    const last = lines.findIndex((l) =>
      l.includes("day-three-800.webp is not a")
    );
    const anchors = [
      lines.findIndex((l, i) => i > last && l === "  } finally {"),
      lines.findIndex((l) => l.includes("the picked candidate")) + 1,
    ];
    const inside = (at: number, count: number, within: [number, number][]) =>
      within.some(([f, t]) =>
        count === 0 ? at >= f - 1 && at <= t : at >= f && at + count - 1 <= t
      );
    const problems: string[] = [];
    for (const m of out.matchAll(
      /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm
    )) {
      const [bs, bc, as, ac] = [m[1], m[2], m[3], m[4]].map((v) =>
        v === undefined ? 1 : Number(v)
      );
      const insertion =
        bc === 0 && anchors.some((x) => x > 0 && bs >= x - 2 && bs <= x);
      const okBefore = insertion || inside(bs, bc, was);
      if (!okBefore || !inside(as, ac, now))
        problems.push(`people.spec changed outside the lookup at line ${as}`);
    }
    return problems;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** What changed in a project file outside the three fields PRV-13 may change. */
function protectedChanges(before: string, after: string): string[] {
  const a = matter(before);
  const b = matter(after);
  const problems: string[] = [];
  if (a.content !== b.content) problems.push("body");
  const rest = (d: Record<string, unknown>) =>
    Object.fromEntries(
      Object.entries(d).filter(([k]) => !FRONT_FIELDS.includes(k))
    );
  for (const k of new Set([
    ...Object.keys(rest(a.data)),
    ...Object.keys(rest(b.data)),
  ]))
    if (JSON.stringify(a.data[k]) !== JSON.stringify(b.data[k]))
      problems.push(`frontmatter ${k}`);
  return problems;
}

/** The manifest changes PRV-13 may make: its rows turn built, nothing else. */
function sectionsProblems(before: Sections, after: Sections): string[] {
  const strip = (s: Sections) => ({
    ...s,
    rows: s.rows.map((r) =>
      PRV13_ROWS.includes(r.id) ? { ...r, built: false } : r
    ),
  });
  const problems: string[] = [];
  if (JSON.stringify(strip(before)) !== JSON.stringify(strip(after)))
    problems.push("sections.json changed beyond the PRV-13 built flags");
  for (const id of PRV13_ROWS) {
    if (before.rows.find((r) => r.id === id)?.built !== false)
      problems.push(`${id} was not unbuilt at the base`);
    if (after.rows.find((r) => r.id === id)?.built !== true)
      problems.push(`${id} is not built`);
  }
  return problems;
}

/** What changed in deviations.md: rows D20 to D27 added, every other row as it was. */
function deviationsProblems(before: string, after: string): string[] {
  const was = parseDeviations(before);
  const now = parseDeviations(after);
  const out: string[] = [];
  for (const d of was) {
    const n = now.find((x) => x.id === d.id);
    if (!n) out.push(`${d.id} removed`);
    else if (JSON.stringify(n) !== JSON.stringify(d))
      out.push(`${d.id} changed`);
  }
  for (const d of now)
    if (!was.some((x) => x.id === d.id) && !OWNED_ROWS.includes(d.id))
      out.push(`${d.id} added`);
  for (const id of OWNED_ROWS)
    if (!now.some((d) => d.id === id)) out.push(`${id} not added`);
  return out;
}

const showJson = <T>(sha: string, file: string) =>
  JSON.parse(git(["show", `${sha}:${file}`])) as T;

/** Exports `sha`, builds it and serves it on a free port, until `stop`. */
async function serveCommit(
  sha: string
): Promise<{ url: string; stop: () => void }> {
  const dir = mkdtempSync(path.join(tmpdir(), "prv13-base-"));
  const archive = spawnSync(
    "sh",
    ["-c", 'git archive "$SHA" | tar -x -C "$DIR"'],
    { cwd: ROOT, env: { ...process.env, SHA: sha, DIR: dir } }
  );
  if (archive.status !== 0) throw new Error(`cannot export ${sha}`);
  const linked = spawnSync("cp", [
    "-al",
    path.join(ROOT, "node_modules"),
    path.join(dir, "node_modules"),
  ]);
  if (linked.status !== 0) {
    rmSync(path.join(dir, "node_modules"), { recursive: true, force: true });
    cpSync(path.join(ROOT, "node_modules"), path.join(dir, "node_modules"), {
      recursive: true,
    });
  }
  const built = spawnSync("npm", ["run", "build"], {
    cwd: dir,
    encoding: "utf8",
    env: {
      ...process.env,
      NEXT_TELEMETRY_DISABLED: "1",
      RESEND_API_KEY: process.env.RESEND_API_KEY ?? "dummy-key-for-build",
    },
    timeout: 540_000,
  });
  if (built.status !== 0) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(
      `base build failed:\n${`${built.stdout}\n${built.stderr}`.slice(-3000)}`
    );
  }
  const port = await new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, () => {
      const { port: free } = probe.address() as { port: number };
      probe.close(() => resolve(free));
    });
  });
  const server = spawn(
    path.join(dir, "node_modules/.bin/next"),
    ["start", "-p", String(port)],
    {
      cwd: dir,
      env: {
        ...process.env,
        RESEND_API_KEY: process.env.RESEND_API_KEY ?? "dummy-key-for-build",
      },
      stdio: "ignore",
    }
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
      throw new Error("base server did not start");
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return { url, stop };
}

const CHROME =
  '[data-board-section="chrome/header"], [data-board-section="chrome/footer"]';

/** A route's statuses (first response, each redirect hop, last) and its shared navigation links. */
async function navOf(
  browser: import("@playwright/test").Browser,
  origin: string,
  route: string
) {
  const context = await browser.newContext({
    viewport: SIZES[1440],
    baseURL: origin,
  });
  try {
    const page = await context.newPage();
    await stubVercelInsights(page);
    const response = await page.goto(route);
    const statuses: number[] = [];
    for (
      let request = response?.request() ?? null;
      request;
      request = request.redirectedFrom()
    )
      statuses.unshift((await request.response())?.status() ?? 0);
    await page.waitForLoadState("networkidle");
    const links = await page
      .locator(`:is(${CHROME}) a[href]`)
      .evaluateAll((els) =>
        els.map((el) => {
          const u = new URL((el as HTMLAnchorElement).href);
          return u.origin === location.origin
            ? `${u.pathname}${u.search}${u.hash}`
            : u.href;
        })
      );
    return { statuses, links: [...new Set(links)].sort() };
  } finally {
    await context.close();
  }
}

test("changes stay within PRV-13 scope", async ({ browser }, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(1_800_000);

  // Routine runs: the allowlist and the protected-content checks, inline.
  // prettier-ignore
  expect(outsideScope(["public/work/tallyandtrace/lead-1440.webp", PROVENANCE, PROJECT, SPEC_FILE, PEOPLE_SPEC, SECTIONS, MERGED])).toEqual([]);
  // prettier-ignore
  expect(outsideScope(["public/work/other/a.webp", "components/case/Images.tsx", "e2e/fixtures/urls.json", "package.json"])).toHaveLength(4);
  // people.spec: edits in the lookup, the slot check and the added controls pass; any other line fails.
  const sample = (lookup: string, other: string, control = "") =>
    [
      "const a = 1;",
      "/** The lookup. */",
      "function postPhotoOf(x) {",
      `  return ${lookup};`,
      "}",
      "/** The slot check. */",
      "function slotProblems(x) {",
      "  return 2;",
      "}",
      "function other() {",
      `  return ${other};`,
      "}",
      "  // day-three-800.webp is not a",
      ...(control ? [`  // A case's own screenshot`, `  ${control}`] : []),
      "  } finally {",
      "  rmSync();",
    ].join("\n");
  const was = sample("1", "3");
  expect(peopleSpecProblems(was, was)).toEqual([]);
  expect(peopleSpecProblems(was, sample("10", "3"))).toEqual([]);
  expect(peopleSpecProblems(was, sample("1", "3", "check();"))).toEqual([]);
  expect(peopleSpecProblems(was, sample("1", "30"))).toHaveLength(1);
  expect(
    peopleSpecProblems(was, was.replace("const a = 1;", "const a = 2;"))
  ).toHaveLength(1);
  const file = (front: string, body = "Body.\n") =>
    `---\ntitle: "X"\n${front}---\n\n${body}`;
  const plain = file('runsOn: ["A"]\n');
  // prettier-ignore
  expect(protectedChanges(plain, file('runsOn: ["A"]\nthumbnail: "t"\nlead:\n  src: "s"\nscreenshots: []\n'))).toEqual([]);
  // prettier-ignore
  expect(protectedChanges(plain, file('runsOn: ["B"]\n'))).toEqual(["frontmatter runsOn"]);
  // prettier-ignore
  expect(protectedChanges(plain, file('runsOn: ["A"]\n', "Changed.\n"))).toEqual(["body"]);
  const current = JSON.parse(read(SECTIONS)) as Sections;
  const unbuilt: Sections = {
    ...current,
    rows: current.rows.map((r) =>
      PRV13_ROWS.includes(r.id) ? { ...r, built: false } : r
    ),
  };
  expect(sectionsProblems(unbuilt, current)).toEqual([]);
  const tampered = structuredClone(current);
  tampered.rows.find((r) => r.id === "case/why")!.built = false;
  // prettier-ignore
  expect(sectionsProblems(unbuilt, tampered)).toEqual(["sections.json changed beyond the PRV-13 built flags"]);
  const half = structuredClone(current);
  half.rows.find((r) => r.id === "case/shots")!.built = false;
  expect(sectionsProblems(unbuilt, half)).toEqual(["case/shots is not built"]);

  // deviations.md: only the owner-signed rows D20 to D27 may be added.
  const register = (...ids: string[]) =>
    [
      "| id | section | state | width | theme | property | board | built | from | accepted | expires |",
      "|---|---|---|---|---|---|---|---|---|---|---|",
      ...ids.map(
        (id) =>
          `| ${id} | s | default | 1440 | light | \`copy\` | \`a\` | \`\` | why | owner, 2026-12-06 | - |`
      ),
    ].join("\n");
  // prettier-ignore
  expect(deviationsProblems(register("D1"), register("D1", ...OWNED_ROWS))).toEqual([]);
  // prettier-ignore
  expect(deviationsProblems(register("D1"), register("D1", ...OWNED_ROWS, "D28"))).toEqual(["D28 added"]);
  // prettier-ignore
  expect(deviationsProblems(register("D1", "D2"), register("D1", ...OWNED_ROWS))).toEqual(["D2 removed"]);
  // prettier-ignore
  expect(deviationsProblems(register("D1"), register("D1", ...OWNED_ROWS).replace("| D1 | s |", "| D1 | t |"))).toEqual(["D1 changed"]);
  // prettier-ignore
  expect(deviationsProblems(register("D1"), register("D1"))).toEqual(OWNED_ROWS.map((id) => `${id} not added`));

  // The audit: the real range, the live routes and the manifests.
  const pr = ownPr();
  test.skip("skip" in pr, "skip" in pr ? pr.skip : "");
  const { base, head } = (pr as { range: PrRange }).range;
  const changes = git(["diff", "--name-status", "--no-renames", base, head])
    .split("\n")
    .filter(Boolean)
    .map((l) => l.split("\t") as [string, string]);
  expect(outsideScope(changes.map(([, f]) => f))).toEqual([]);

  // public/work/tallyandtrace: the four files the page loads and the variant list, all added, at these exact paths.
  const own = changes.filter(([, f]) => f.startsWith(`${DIR}/`));
  expect(own.map(([s]) => s)).toEqual(["A", "A", "A", "A", "A"]);
  // prettier-ignore
  expect(own.map(([, f]) => f).sort()).toEqual([...SLOTS.map((s) => `${DIR}/${s.file}`), `${DIR}/photos.json`].sort());

  // e2e/people.spec.ts: only the lookup, the slot check and their controls.
  // prettier-ignore
  expect(peopleSpecProblems(git(["show", `${base}:${PEOPLE_SPEC}`]), git(["show", `${head}:${PEOPLE_SPEC}`]))).toEqual([]);

  // The project file: only thumbnail, lead and screenshots.
  // prettier-ignore
  expect(protectedChanges(git(["show", `${base}:${PROJECT}`]), git(["show", `${head}:${PROJECT}`]))).toEqual([]);

  // deviations.md: rows D20 to D27 added, signed by the owner, nothing else.
  // prettier-ignore
  expect(deviationsProblems(git(["show", `${base}:${DEVIATIONS}`]), git(["show", `${head}:${DEVIATIONS}`]))).toEqual([]);
  const signed = parseDeviations(git(["show", `${head}:${DEVIATIONS}`])).filter(
    (d) => OWNED_ROWS.includes(d.id)
  );
  // prettier-ignore
  expect(signed.map((d) => d.accepted)).toEqual(OWNED_ROWS.map(() => "owner, 2026-12-06"));

  // Manifests: only PRV-13's flags, and only PRV-13 added to merged.json.
  // prettier-ignore
  expect(sectionsProblems(showJson<Sections>(base, SECTIONS), showJson<Sections>(head, SECTIONS))).toEqual([]);
  // prettier-ignore
  expect(showJson<string[]>(head, MERGED)).toEqual([...showJson<string[]>(base, MERGED), "PRV-13"]);

  // Every URL at the base keeps its status and its shared navigation.
  const urls = showJson<{ urls: string[] }>(
    base,
    "e2e/fixtures/urls.json"
  ).urls;
  const served = await serveCommit(base);
  try {
    const headURL = String(testInfo.project.use.baseURL);
    for (const route of urls) {
      const before = await navOf(browser, served.url, route);
      const after = await navOf(browser, headURL, route);
      expect(after.statuses, route).toEqual(before.statuses);
      expect(after.links, route).toEqual(before.links);
    }
  } finally {
    served.stop();
  }
});

// ---------------------------------------------------------------------------
// AC6

test("PRV-13 fidelity rows", async ({ browser }, testInfo) => {
  chromiumOnly(testInfo);
  test.setTimeout(600_000);
  const sections = JSON.parse(read(SECTIONS)) as Sections;
  const mine = sections.rows.filter((r) => r.ticket === "PRV-13");
  expect(mine.map((r) => r.id)).toEqual(PRV13_ROWS);
  for (const row of mine) expect(row.built, row.id).toBe(true);
  expect(JSON.parse(read(MERGED))).toContain("PRV-13");
  const wanted: string[] = [];
  for (const row of mine)
    for (const width of ["1440", "390"] as const) {
      expect(row.sources[width], `${row.id} at ${width}`).toBeDefined();
      const states = rowStates(sections, row, width);
      expect(states.length, `${row.id} at ${width}`).toBeGreaterThan(0);
      for (const theme of ["light", "dark"])
        wanted.push(`${row.id} ${states[0]} ${width} ${theme}`);
    }
  expect(wanted).toHaveLength(8);
  const states = [...new Set(wanted.map((w) => w.split(" ")[1]))];
  const result = await checkSite({
    dir: path.join(ROOT, "docs/boards"),
    baseURL: String(testInfo.project.use.baseURL),
    browser,
    only: { rows: PRV13_ROWS, states, rm: false },
  });
  for (const comparison of wanted) expect(result.checked).toContain(comparison);
  expect(result.failures.map(describeFailure)).toEqual([]);
  // A width no board draws is skipped and listed for QA.
  testInfo.annotations.push({
    type: "undrawn",
    description: result.undrawn.join("; ") || "none",
  });
});
