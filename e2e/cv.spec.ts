import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  expect,
  test,
  type Browser,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { PDFDocument, PDFName, PDFString, StandardFonts } from "pdf-lib";
import { PEOPLE } from "../content/people";
import { checkSite } from "../scripts/boards/check";
import { describe as describeFailure } from "../scripts/boards/compare";
import { stateName, type Sections } from "../scripts/boards/model";
import { rowStates } from "../scripts/boards/plan";
import {
  cleanPdf,
  inspectPdf,
  metadataProblems,
  preflight,
  readPdf,
  readPrivateList,
} from "../scripts/pdf-clean";
import { git, prRange, ROOT, type PrRange } from "./support/git";
import { HOME_ROUTE } from "./support/home";
import { stubVercelInsights } from "./support/page";

/**
 * PRV-19: the two CV PDFs under /cv/, the Download CV links they switch on,
 * and the checks that keep private data out of them. The boards are the
 * expectation for the links and the fidelity rows; the owner's input files and
 * private list are local-only (CI has neither), so the same checks run there
 * on synthetic inputs.
 */

const SIZES = {
  1440: { width: 1440, height: 900 },
  390: { width: 390, height: 844 },
} as const;
type Width = keyof typeof SIZES;
const WIDTHS = [1440, 390] as const;
const PERSONS = ["seth", "christine"] as const;
type Person = (typeof PERSONS)[number];

const SPEC_FILE = "e2e/cv.spec.ts";
const NO_PR = "a CI build without PR_HEAD_SHA (a push) has no PR to judge";
const DOWNLOAD = "Download CV (PDF)";
const HISTORY = "The full history is in the CV.";
/** Local scenarios read the owner's files; CI has none of them. */
const LOCAL = !process.env.CI;

const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const pdfFile = (id: Person) => path.join(ROOT, "public/cv", `${id}.pdf`);

function chromiumOnly(testInfo: TestInfo) {
  test.skip(
    testInfo.project.name !== "chromium",
    "the CVs are checked once, in Chromium, at the two board widths"
  );
  test.setTimeout(180_000);
}

async function open(page: Page, route: string, width: Width) {
  await page.setViewportSize(SIZES[width]);
  await stubVercelInsights(page);
  const response = await page.goto(route, { waitUntil: "load" });
  await page.locator("main").first().waitFor({ state: "visible" });
  await page.evaluate(() => document.fonts.ready);
  return response;
}

test.beforeEach(({}, testInfo) => chromiumOnly(testInfo));

// ---------------------------------------------------------------------------
// Synthetic PDFs, for the checks CI can run.

/**
 * A PDF with one page per entry; a line break in an entry starts a new line on
 * that page, and an empty entry is a page with no text.
 */
async function makePdf(
  pages: string[],
  info: { title?: string; author?: string; producer?: string } = {}
): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const text of pages) {
    const page = doc.addPage([300, 200]);
    text
      .split("\n")
      .filter(Boolean)
      .forEach((line, i) =>
        page.drawText(line, { x: 20, y: 150 - i * 20, size: 12, font })
      );
  }
  if (info.title) doc.setTitle(info.title);
  if (info.author) doc.setAuthor(info.author);
  if (info.producer) doc.setProducer(info.producer);
  return doc.save({ useObjectStreams: false });
}

/** A private list file in a fresh directory; the caller removes the dir. */
function listFile(dir: string, text: string): string {
  const file = path.join(dir, "list.txt");
  writeFileSync(file, text);
  return file;
}

// ---------------------------------------------------------------------------

test.describe("CVs served", () => {
  for (const id of PERSONS) {
    test(`/cv/${id}.pdf is a PDF`, async ({ request, baseURL }) => {
      const res = await request.get(`${baseURL}/cv/${id}.pdf`);
      expect(res.status()).toBe(200);
      expect(res.headers()["content-type"]).toContain("application/pdf");
      const body = await res.body();
      expect(body.subarray(0, 5).toString("latin1")).toBe("%PDF-");
      expect(body.equals(readFileSync(pdfFile(id)))).toBe(true);
    });

    test(`/cv/${id}.pdf matches the owner's input`, async ({
      request,
      baseURL,
    }) => {
      test.skip(
        !LOCAL,
        "the owner's input files exist only on the owner's machine"
      );
      const source = process.env[`CV_SOURCE_${id.toUpperCase()}`];
      expect(source, `CV_SOURCE_${id.toUpperCase()} is set`).toBeTruthy();
      const served = await readPdf(
        new Uint8Array(
          await (await request.get(`${baseURL}/cv/${id}.pdf`)).body()
        )
      );
      const input = await readPdf(new Uint8Array(readFileSync(source!)));
      expect(served.title).toBe(input.title);
      expect(served.pages.length).toBe(input.pages.length);
      // One page at a time, so a difference names its page and nothing more.
      input.pages.forEach((_, i) => {
        expect(
          served.pages[i] === input.pages[i],
          `${id}.pdf page ${i + 1}`
        ).toBe(true);
      });
    });
  }
});

test.describe("CV links appear", () => {
  test("the links are the board's", () => {
    const board = read("docs/boards/range-light-desktop.dc.html");
    expect(board).toContain(DOWNLOAD);
    expect(read("docs/boards/range-profile-seth-desktop.dc.html")).toContain(
      HISTORY
    );
  });

  for (const route of [HOME_ROUTE, "/about"])
    for (const width of WIDTHS)
      test(`${route} panels at ${width}`, async ({ page }) => {
        await open(page, route, width);
        for (const id of PERSONS) {
          const panel = page.locator(`section#people article#${id}`);
          const link = panel.getByRole("link", { name: DOWNLOAD, exact: true });
          await expect(link).toBeVisible();
          await expect(link).toHaveAttribute("href", `/cv/${id}.pdf`);
          await expect(panel.locator('a[href^="/cv/"]')).toHaveCount(1);
        }
      });

  for (const id of PERSONS)
    for (const width of WIDTHS)
      test(`/${id} at ${width}`, async ({ page }) => {
        await open(page, `/${id}`, width);
        const download = page.getByRole("link", {
          name: DOWNLOAD,
          exact: true,
        });
        const history = page.getByRole("link", { name: HISTORY, exact: true });
        await expect(download).toBeVisible();
        await expect(download).toHaveAttribute("href", `/cv/${id}.pdf`);
        await expect(history).toBeVisible();
        await expect(history).toHaveAttribute("href", `/cv/${id}.pdf`);
        await expect(page.locator('a[href^="/cv/"]')).toHaveCount(2);
      });

  test("the people file marks both ready", () => {
    expect(PEOPLE.map((p) => [p.id, p.cv.ready])).toEqual([
      ["seth", true],
      ["christine", true],
    ]);
  });
});

test.describe("no street address", () => {
  let dir = "";
  test.beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), "prv19-list-"));
  });
  test.afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test("a clean document passes", async () => {
    const pdf = await makePdf(["Makati City, Philippines", "Lead engineer"]);
    expect(await preflight(pdf, ["Tower Road 99"])).toEqual([]);
  });

  test("a matching literal fails, and the report never prints it", async () => {
    const pdf = await makePdf(["Studio at 12 Zephyr Lane", "Lead engineer"]);
    const problems = await preflight(pdf, ["Tower Road 99", "zephyr   LANE"]);
    expect(problems).toEqual(["private list entry 2 matches"]);
    expect(problems.join(" ")).not.toContain("Zephyr");
  });

  test("a literal split across a line break still matches", async () => {
    const pdf = await makePdf(["12 Zephyr\nLane"]);
    expect(await preflight(pdf, ["Zephyr Lane"])).toEqual([
      "private list entry 1 matches",
    ]);
  });

  test("an empty list fails", () => {
    expect(() =>
      readPrivateList(listFile(dir, "\n   \n# only a comment\n"))
    ).toThrow("the private list has no literals");
  });

  test("a missing list fails", () => {
    expect(() => readPrivateList(undefined)).toThrow(
      "PREFLIGHT_PRIVATE_LIST is not set"
    );
    expect(() => readPrivateList(path.join(dir, "absent.txt"))).toThrow(
      "PREFLIGHT_PRIVATE_LIST cannot be read"
    );
  });

  test("preflight itself refuses an empty list", async () => {
    const pdf = await makePdf(["Lead engineer"]);
    expect(await preflight(pdf, ["", "   "])).toEqual([
      "the private list is empty",
    ]);
  });

  test("a page with no text fails", async () => {
    const pdf = await makePdf(["Lead engineer", "", "Skills"]);
    expect(await preflight(pdf, ["Tower Road 99"])).toEqual([
      "page 2 yields no text",
    ]);
  });

  test("a file that cannot be read fails", async () => {
    const junk = new Uint8Array(Buffer.from("not a pdf"));
    expect(await preflight(junk, ["Tower Road 99"])).toEqual([
      "text extraction failed",
    ]);
  });

  for (const id of PERSONS)
    test(`${id}.pdf passes the owner's private list`, async () => {
      test.skip(
        !LOCAL,
        "the owner's private list exists only on the owner's machine"
      );
      const literals = readPrivateList(process.env.PREFLIGHT_PRIVATE_LIST);
      expect(
        await preflight(new Uint8Array(readFileSync(pdfFile(id))), literals)
      ).toEqual([]);
    });
});

test.describe("no PDF metadata", () => {
  for (const id of PERSONS)
    test(`${id}.pdf has a Title and nothing else`, async () => {
      const found = await inspectPdf(new Uint8Array(readFileSync(pdfFile(id))));
      expect(found.infoKeys).toEqual(["Title"]);
      expect(found.orphanInfo).toBe(0);
      expect(found.metadataObjects).toBe(0);
      expect(found.xmpFound).toBe(false);
      expect(metadataProblems(found)).toEqual([]);
    });

  test("a PDF with an Author and a Producer is caught, and cleaned", async () => {
    const dirty = await makePdf(["Lead engineer"], {
      title: "A CV",
      author: "Someone",
      producer: "Some Tool",
    });
    const before = await inspectPdf(dirty);
    expect(before.infoKeys.sort()).toEqual(["Author", "Producer", "Title"]);
    expect(metadataProblems(before)).not.toEqual([]);
    const after = await inspectPdf(await cleanPdf(dirty));
    expect(after.infoKeys).toEqual(["Title"]);
    expect(metadataProblems(after)).toEqual([]);
  });

  test("an orphaned Info object is caught, and removed", async () => {
    const doc = await PDFDocument.create({ updateMetadata: false });
    doc.addPage([300, 200]);
    doc.setTitle("A CV");
    // A second, unreferenced copy of the old Info dictionary.
    doc.context.register(
      doc.context.obj({
        Author: PDFString.of("Someone"),
        Producer: PDFString.of("Some Tool"),
      })
    );
    const dirty = await doc.save({ useObjectStreams: false });
    const before = await inspectPdf(dirty);
    expect(before.orphanInfo).toBe(1);
    const after = await inspectPdf(await cleanPdf(dirty));
    expect(after.orphanInfo).toBe(0);
    expect(after.infoKeys).toEqual(["Title"]);
  });

  test("an XMP stream is caught, in a stream or as a Metadata object, and removed", async () => {
    const doc = await PDFDocument.create({ updateMetadata: false });
    doc.addPage([300, 200]);
    doc.setTitle("A CV");
    const xmp = "<x:xmpmeta xmlns:x='adobe:ns:meta/'></x:xmpmeta>";
    const stream = doc.context.flateStream(xmp, {
      Type: "Metadata",
      Subtype: "XML",
    });
    doc.catalog.set(PDFName.of("Metadata"), doc.context.register(stream));
    const dirty = await doc.save({ useObjectStreams: false });
    const before = await inspectPdf(dirty);
    expect(before.metadataObjects).toBe(1);
    expect(before.xmpFound).toBe(true);
    const after = await inspectPdf(await cleanPdf(dirty));
    expect(after.metadataObjects).toBe(0);
    expect(after.xmpFound).toBe(false);
    expect(metadataProblems(after)).toEqual([]);
  });

  test("XMP inside an object stream is caught", async () => {
    const doc = await PDFDocument.create({ updateMetadata: false });
    doc.addPage([300, 200]);
    // A plain object whose text holds the markup; with object streams on it is
    // stored compressed, so a raw scan of the file cannot see it.
    doc.context.register(
      doc.context.obj({ Note: PDFString.of("<x:xmpmeta></x:xmpmeta>") })
    );
    const pdf = await doc.save({ useObjectStreams: true });
    expect(Buffer.from(pdf).includes("<x:xmpmeta")).toBe(false);
    const found = await inspectPdf(pdf);
    expect(found.xmpFound).toBe(true);
    expect(found.metadataObjects).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// The scope: every path and line the diff may touch.

const SECTIONS = "docs/boards/sections.json";
const MERGED = "docs/boards/merged.json";
const URLS_FILE = "e2e/fixtures/urls.json";
const TICKET = "docs/tickets/PRV-19.md";
const PEOPLE_FILE = "content/people.ts";
const PROFILES = "e2e/profiles.spec.ts";
const DEPENDENCIES = ["pdf-lib", "pdfjs-dist"];

const showJson = <T>(sha: string, file: string): T =>
  JSON.parse(git(["show", `${sha}:${file}`])) as T;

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

/** Where a diff's changed lines (not the headers) are: [sign, text]. */
function changedLines(base: string, head: string, file: string) {
  return git(["diff", "-U0", "--no-renames", base, head, "--", file])
    .split("\n")
    .filter((l) => /^[+-]/.test(l) && !/^(\+\+\+|---) /.test(l))
    .map((l) => [l[0], l.slice(1)] as [string, string]);
}

/** Paths PRV-19 may add or change whole. */
const WHOLE = [
  "scripts/pdf-clean.ts",
  SPEC_FILE,
  TICKET,
  MERGED,
  PEOPLE_FILE,
  PROFILES,
  "package.json",
  "package-lock.json",
];
const CV_FILES = ["public/cv/seth.pdf", "public/cv/christine.pdf"];

/** What is outside the PRV-19 boundary, from `git diff --name-status`. */
function outsideScope(changes: [string, string][]): string[] {
  const problems: string[] = [];
  for (const [status, file] of changes) {
    if (CV_FILES.includes(file)) {
      if (status !== "A") problems.push(`${status} ${file}`);
    } else if (!WHOLE.includes(file)) problems.push(`${status} ${file}`);
  }
  return problems;
}

/** profiles.spec.ts with the two places the amendment allows blanked out. */
function withoutCvPlaces(source: string): string {
  const cut = (text: string, from: string, to: string) => {
    const a = text.indexOf(from);
    const b = text.indexOf(to, a);
    if (a < 0 || b < 0) return `(${from} not found)`;
    return text.slice(0, a) + text.slice(b);
  };
  const noFixture = cut(
    source,
    "/** A copy of the repo with the named CVs marked ready",
    "/** Every `/cv/` link in a page's HTML"
  );
  return cut(
    noFixture,
    'test("no stale CVs"',
    "// ---------------------------------------------------------------------------\n// The scope, the fidelity rows."
  );
}

interface Lock {
  packages: Record<
    string,
    {
      dependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    }
  >;
}

/** The lock keys that `names` need, with everything they pull in. */
function closure(lock: Lock, names: string[]): Set<string> {
  const found = new Set<string>();
  const resolve = (from: string, name: string): string | undefined => {
    let at = from;
    for (;;) {
      const key = `${at}${at ? "/" : ""}node_modules/${name}`;
      if (lock.packages[key]) return key;
      if (!at) return undefined;
      const i = at.lastIndexOf("/node_modules/");
      at = i < 0 ? "" : at.slice(0, i);
    }
  };
  const visit = (key: string) => {
    if (found.has(key)) return;
    found.add(key);
    const entry = lock.packages[key];
    for (const group of [
      entry.dependencies,
      entry.optionalDependencies,
      entry.peerDependencies,
    ])
      for (const name of Object.keys(group ?? {})) {
        const next = resolve(key, name);
        if (next) visit(next);
      }
  };
  for (const name of names) {
    const key = resolve("", name);
    if (key) visit(key);
  }
  return found;
}

function packageProblems(base: string, head: string): string[] {
  const problems: string[] = [];
  const pkgBefore = showJson<Record<string, unknown>>(base, "package.json");
  const pkgAfter = showJson<Record<string, unknown>>(head, "package.json");
  const devAfter = { ...(pkgAfter.devDependencies as Record<string, string>) };
  for (const name of DEPENDENCIES) {
    if (!devAfter[name]) problems.push(`package.json lacks ${name}`);
    delete devAfter[name];
  }
  if (
    JSON.stringify({ ...pkgAfter, devDependencies: devAfter }) !==
    JSON.stringify(pkgBefore)
  )
    problems.push("package.json changes more than the two devDependencies");

  const lockBefore = showJson<Lock>(base, "package-lock.json");
  const lockAfter = showJson<Lock>(head, "package-lock.json");
  const root = lockAfter.packages[""];
  const dev = { ...root.devDependencies };
  for (const name of DEPENDENCIES) delete dev[name];
  if (
    JSON.stringify({ ...root, devDependencies: dev }) !==
    JSON.stringify(lockBefore.packages[""])
  )
    problems.push(
      "the lockfile root changes more than the two devDependencies"
    );
  const needed = closure(lockAfter, DEPENDENCIES);
  for (const [key, entry] of Object.entries(lockBefore.packages)) {
    if (!key) continue;
    if (JSON.stringify(lockAfter.packages[key]) !== JSON.stringify(entry))
      problems.push(`the lockfile changes ${key}`);
  }
  for (const key of Object.keys(lockAfter.packages))
    if (key && !lockBefore.packages[key] && !needed.has(key))
      problems.push(`the lockfile adds ${key}, which they do not need`);
  return problems;
}

function linkOrCopyTree(src: string, dest: string): void {
  const linked = spawnSync("cp", ["-al", src, dest], { encoding: "utf8" });
  if (linked.status === 0) return;
  rmSync(dest, { recursive: true, force: true });
  const copied = spawnSync("cp", ["-a", src, dest], { encoding: "utf8" });
  if (copied.status !== 0) throw new Error(`cannot copy ${src}`);
}

/** The normal production build command, `npm run build`, in `dir`. */
function build(dir: string) {
  const result = spawnSync("npm", ["run", "build"], {
    cwd: dir,
    encoding: "utf8",
    env: {
      ...process.env,
      NEXT_TELEMETRY_DISABLED: "1",
      RESEND_API_KEY: process.env.RESEND_API_KEY ?? "dummy-key-for-build",
    },
    timeout: 540_000,
  });
  return {
    status: result.status,
    output: `${result.stdout}\n${result.stderr}`,
  };
}

/** Exports `sha` to a temp dir, builds it and serves it on a free port. */
async function serveCommit(
  sha: string
): Promise<{ url: string; stop: () => void }> {
  const dir = mkdtempSync(path.join(tmpdir(), "prv19-base-"));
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
  const built = build(dir);
  if (built.status !== 0)
    throw new Error(`base build failed:\n${built.output.slice(-3000)}`);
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
  const url = `http://localhost:${port}`;
  const until = Date.now() + 60_000;
  for (;;) {
    try {
      if ((await fetch(url)).status < 500) break;
    } catch {
      // not up yet
    }
    if (Date.now() > until) {
      server.kill();
      throw new Error("base server did not start");
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return {
    url,
    stop: () => {
      server.kill();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** The header's and footer's links, in order, at one width. */
async function chromeLinks(
  browser: Browser,
  origin: string,
  width: Width
): Promise<{ header: [string, string][]; footer: [string, string][] }> {
  const context = await browser.newContext({
    viewport: SIZES[width],
    baseURL: origin,
  });
  try {
    const page = await context.newPage();
    await stubVercelInsights(page);
    await page.goto("/work", { waitUntil: "load" });
    await page.locator("header a[href]").first().waitFor({ state: "visible" });
    await page.locator("footer a[href]").first().waitFor({ state: "attached" });
    await page.evaluate(() => document.fonts.ready);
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

const location = (r: Response) =>
  (r.headers.get("location") ?? "").replace(/^https?:\/\/localhost:\d+/, "");

test("changes stay within PRV-19 scope", async ({ browser, baseURL }) => {
  test.setTimeout(1_200_000);
  const own = ownPr();
  test.skip(
    "skip" in own,
    `${"skip" in own ? own.skip : ""}: PRV-19's scope is checked on its own PR.`
  );
  const { base, head } = (own as { range: PrRange }).range;
  const changes = git(["diff", "--name-status", "--no-renames", base, head])
    .split("\n")
    .filter(Boolean)
    .map((l) => l.split("\t") as [string, string]);
  expect(outsideScope(changes)).toEqual([]);
  // Under public/cv/ exactly the two PDFs are added.
  expect(
    changes
      .filter(([, f]) => f.startsWith("public/"))
      .map(([s, f]) => `${s} ${f}`)
      .sort()
  ).toEqual(CV_FILES.map((f) => `A ${f}`).sort());

  // Control: the boundary catches what it should, and lets through the rest.
  expect(
    outsideScope([
      ["A", "public/cv/other.pdf"],
      ["M", "public/cv/seth.pdf"],
      ["A", "public/cv/seth.pdf"],
      ["M", "components/people/TwoOfUs.tsx"],
      ["M", "e2e/people.spec.ts"],
      ["M", "next.config.ts"],
      ["M", "content/people.ts"],
    ])
  ).toEqual([
    "A public/cv/other.pdf",
    "M public/cv/seth.pdf",
    "M components/people/TwoOfUs.tsx",
    "M e2e/people.spec.ts",
    "M next.config.ts",
  ]);

  // content/people.ts: exactly the two ready flags, false to true.
  const lines = changedLines(base, head, PEOPLE_FILE);
  expect(lines).toEqual([
    ["-", '    cv: { path: "/cv/seth.pdf", ready: false },'],
    ["+", '    cv: { path: "/cv/seth.pdf", ready: true },'],
    ["-", '    cv: { path: "/cv/christine.pdf", ready: false },'],
    ["+", '    cv: { path: "/cv/christine.pdf", ready: true },'],
  ]);

  // The package files change for the two devDependencies and what they need.
  expect(packageProblems(base, head)).toEqual([]);

  // profiles.spec.ts: only the CV fixture and the no stale CVs test change.
  const profilesBefore = git(["show", `${base}:${PROFILES}`]);
  const profilesAfter = git(["show", `${head}:${PROFILES}`]);
  expect(profilesAfter).not.toBe(profilesBefore);
  expect(withoutCvPlaces(profilesAfter)).toBe(withoutCvPlaces(profilesBefore));
  expect(
    withoutCvPlaces(profilesAfter.replace('test("header"', 'test("headers"'))
  ).not.toBe(withoutCvPlaces(profilesBefore));

  // merged.json gains only PRV-19, last.
  const mergedBefore = showJson<string[]>(base, MERGED);
  expect(showJson<string[]>(head, MERGED)).toEqual([...mergedBefore, "PRV-19"]);

  // PRV-19 builds no board row of its own.
  const sections = JSON.parse(read(SECTIONS)) as Sections;
  expect(sections.rows.filter((r) => r.ticket === "PRV-19")).toEqual([]);
  expect(git(["diff", "--name-only", base, head, "--", SECTIONS])).toBe("");

  // Every base URL answers as it did, the shared navigation is unchanged, and
  // the two CV files now answer 200.
  const urlsBefore = showJson<{ urls: string[] }>(base, URLS_FILE);
  expect(git(["diff", "--name-only", base, head, "--", URLS_FILE])).toBe("");
  const served = await serveCommit(base);
  try {
    const headURL = String(baseURL);
    for (const route of urlsBefore.urls) {
      const [was, now] = await Promise.all([
        fetch(`${served.url}${route}`, { redirect: "manual" }),
        fetch(`${headURL}${route}`, { redirect: "manual" }),
      ]);
      expect(now.status, route).toBe(was.status);
      expect(location(now), route).toBe(location(was));
    }
    for (const file of ["/cv/seth.pdf", "/cv/christine.pdf"]) {
      const [was, now] = await Promise.all([
        fetch(`${served.url}${file}`, { redirect: "manual" }),
        fetch(`${headURL}${file}`, { redirect: "manual" }),
      ]);
      expect(was.status, file).toBe(404);
      expect(now.status, file).toBe(200);
    }
    for (const width of WIDTHS) {
      const was = await chromeLinks(browser, served.url, width);
      const now = await chromeLinks(browser, headURL, width);
      expect(now.header, `header at ${width}`).toEqual(was.header);
      expect(now.footer, `footer at ${width}`).toEqual(was.footer);
    }
  } finally {
    served.stop();
  }
});

// ---------------------------------------------------------------------------
// The fidelity rows that carry the CV links.

const CV_ROWS = [
  "home/people",
  "about/people",
  "seth/title",
  "christine/title",
];

test("PRV-19 fidelity rows", async ({ browser }, testInfo) => {
  test.setTimeout(900_000);
  const sections = JSON.parse(read(SECTIONS)) as Sections;
  const merged = JSON.parse(read(MERGED)) as string[];
  expect(merged[merged.length - 1]).toBe("PRV-19");
  // D5 expires with PRV-19, so the register lists no live hiding of the links.
  const register = read("docs/boards/deviations.md");
  const d5 = register.split("\n").find((l) => l.startsWith("| D5 |"))!;
  expect(d5).toContain("| PRV-19 |");
  for (const id of CV_ROWS)
    expect(sections.rows.find((r) => r.id === id)?.built, id).toBe(true);
  // Every comparison the harness owes these rows: each state the row draws at
  // a width, in both themes, with motion and with reduced motion.
  const owed = (state: string) => {
    const ticket = sections.states[state]?.ticket;
    return !ticket || merged.includes(ticket);
  };
  const wanted: string[] = [];
  for (const id of CV_ROWS) {
    const row = sections.rows.find((r) => r.id === id)!;
    for (const width of ["1440", "390"] as const) {
      expect(row.sources[width], `${id} is drawn at ${width}`).toBeDefined();
      const states = rowStates(sections, row, width).filter(owed);
      expect(states.length, `${id} at ${width}`).toBeGreaterThan(0);
      for (const theme of ["light", "dark"])
        for (const state of states)
          for (const rm of [false, true])
            wanted.push(`${id} ${stateName(state, { rm })} ${width} ${theme}`);
    }
  }
  const result = await checkSite({
    dir: path.join(ROOT, "docs/boards"),
    baseURL: String(testInfo.project.use.baseURL),
    browser,
    only: { rows: CV_ROWS },
  });
  expect([...result.checked].sort()).toEqual([...wanted].sort());
  expect(result.failures.map(describeFailure)).toEqual([]);
  // A width no board draws is skipped and listed for QA.
  for (const u of result.undrawn)
    testInfo.annotations.push({ type: "undrawn (QA)", description: u });
  expect(existsSync(pdfFile("seth")) && existsSync(pdfFile("christine"))).toBe(
    true
  );
});
