import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import {
  expect,
  type Browser,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { test } from "./support/test";
import { PDFDocument, PDFName, PDFString, StandardFonts } from "pdf-lib";
import { PEOPLE } from "../content/people";
import { checkSite } from "../scripts/boards/check";
import { describe as describeFailure } from "../scripts/boards/compare";
import { stateName, type Sections } from "../scripts/boards/model";
import { rowStates } from "../scripts/boards/plan";
import {
  cleanPdf,
  comparePdfs,
  inspectPdf,
  metadataProblems,
  preflight,
  readPdf,
  readPrivateList,
  runCli,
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

/** One stored object: its number and the text or bytes between `obj` and `endobj`. */
type RawObject = [number, string | Buffer];

/** A stream object's body. */
const streamBody = (extra: string, data: Buffer): Buffer =>
  Buffer.concat([
    Buffer.from(`<< ${extra} /Length ${data.length} >>\nstream\n`, "latin1"),
    data,
    Buffer.from("\nendstream"),
  ]);

/** A catalog, a page tree and one empty page: objects 1 to 3. */
const SKELETON = (catalogExtra = ""): RawObject[] => [
  [1, `<< /Type /Catalog /Pages 2 0 R ${catalogExtra} >>`],
  [2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
  [3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] >>"],
];

/**
 * A PDF written by hand, with a classic cross-reference table, so a case can
 * hold what pdf-lib never writes: an older revision, a custom orphan, an
 * object stream with a comment in it. With `base`, the objects are appended
 * as a new revision.
 */
function rawPdf(objects: RawObject[], trailer: string, base?: Buffer): Buffer {
  const parts: Buffer[] = [base ?? Buffer.from("%PDF-1.7\n", "latin1")];
  let offset = parts[0].length;
  const at = new Map<number, number>();
  for (const [num, body] of objects) {
    const chunk = Buffer.concat([
      Buffer.from(`${num} 0 obj\n`, "latin1"),
      typeof body === "string" ? Buffer.from(body, "latin1") : body,
      Buffer.from("\nendobj\n", "latin1"),
    ]);
    at.set(num, offset);
    parts.push(chunk);
    offset += chunk.length;
  }
  const size = Math.max(...at.keys()) + 1;
  let xref = "xref\n";
  if (!base) xref += "0 1\n0000000000 65535 f \n";
  for (const [num, where] of [...at].sort((a, b) => a[0] - b[0]))
    xref += `${num} 1\n${String(where).padStart(10, "0")} 00000 n \n`;
  const last = base
    ? [...base.toString("latin1").matchAll(/startxref\s+(\d+)/g)].pop()
    : undefined;
  const prev = last ? ` /Prev ${last[1]}` : "";
  parts.push(
    Buffer.from(
      `${xref}trailer\n<< /Size ${size} ${trailer}${prev} >>\nstartxref\n${offset}\n%%EOF\n`,
      "latin1"
    )
  );
  return Buffer.concat(parts);
}

const XMP_PACKET = "<x:xmpmeta xmlns:x='adobe:ns:meta/'></x:xmpmeta>";

/** An object stream holding the given inner objects, as an `[number, body]`. */
function objectStream(num: number, inner: [number, string][]): RawObject {
  const header =
    inner
      .map(
        ([n], i) =>
          `${n} ${i === 0 ? 0 : inner.slice(0, i).reduce((a, [, t]) => a + t.length, 0)}`
      )
      .join(" ") + "\n";
  const data = Buffer.from(header + inner.map(([, t]) => t).join(""), "latin1");
  return [
    num,
    streamBody(
      `/Type /ObjStm /N ${inner.length} /First ${header.length} /Filter /FlateDecode`,
      deflateSync(data)
    ),
  ];
}

/** A page whose text is readable, with an XObject PDF.js cannot read. */
function pdfWithUnreadableObject(): Buffer {
  const content = "BT /F1 12 Tf 20 150 Td (Lead engineer) Tj ET /Fm1 Do";
  return rawPdf(
    [
      [1, "<< /Type /Catalog /Pages 2 0 R >>"],
      [2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
      [
        3,
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> /XObject << /Fm1 6 0 R >> >> >>",
      ],
      [4, streamBody("", Buffer.from(content, "latin1"))],
      [5, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"],
      // Not a stream: PDF.js skips the `Do` and keeps the text unless strict.
      [6, "42"],
      [7, "<< /Title (A CV) >>"],
    ],
    "/Root 1 0 R /Info 7 0 R"
  );
}

/** A made-up source file name that nothing may print. */
const MADE_UP_DIR = "/nonexistent-prv19-source-dir";
const MADE_UP_SOURCE = `${MADE_UP_DIR}/Zebra Title Q.pdf`;

// ---------------------------------------------------------------------------

/** The media type of a Content-Type header, without its parameters. */
const mediaType = (header: string | undefined) =>
  (header ?? "").split(";")[0].trim().toLowerCase();

/** An owner-supplied input, read so a failure names no path. */
function readSource(file: string | undefined): Uint8Array {
  if (!file) throw new Error("the input is not set");
  try {
    return new Uint8Array(readFileSync(file));
  } catch {
    throw new Error("the input cannot be read");
  }
}

/**
 * Parses a PDF for a comparison. PDF.js error messages can carry text from the
 * file (a bad filter name, say), so a failure reports the file's label only.
 */
async function parseQuietly(label: string, data: Uint8Array) {
  try {
    return await readPdf(data);
  } catch {
    throw new Error(`${label} cannot be parsed`);
  }
}

test.describe("CVs served", () => {
  for (const id of PERSONS) {
    test(`/cv/${id}.pdf is a PDF`, async ({ request, baseURL }) => {
      // No redirect is followed: the URL itself answers with the file.
      const res = await request.get(`${baseURL}/cv/${id}.pdf`, {
        maxRedirects: 0,
      });
      expect(res.status()).toBe(200);
      expect(mediaType(res.headers()["content-type"])).toBe("application/pdf");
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
      const input = await parseQuietly(
        `${id}.pdf input`,
        readSource(process.env[`CV_SOURCE_${id.toUpperCase()}`])
      );
      const res = await request.get(`${baseURL}/cv/${id}.pdf`, {
        maxRedirects: 0,
      });
      expect(res.status()).toBe(200);
      const served = await parseQuietly(
        `${id}.pdf`,
        new Uint8Array(await res.body())
      );
      // Labels only: a difference names its page and prints no text.
      expect(comparePdfs(served, input), `${id}.pdf against its input`).toEqual(
        []
      );
    });
  }

  for (const [header, want] of [
    ["application/pdf", true],
    ["Application/PDF; charset=binary", true],
    ["application/pdf-x", false],
    ["application/pdfx", false],
    ["text/html; note=application/pdf", false],
    ["application/x-pdf", false],
    ["", false],
  ] as const)
    test(`the media type "${header}" is ${want ? "" : "not "}a PDF`, () => {
      expect(mediaType(header) === "application/pdf").toBe(want);
    });

  // The comparison the local scenario runs on the owner's inputs, here on
  // synthetic ones.
  const INPUT = { title: "A CV", pages: ["Lead engineer", "Skills list"] };
  for (const [name, served, want] of [
    ["the same file", INPUT, []],
    ["another title", { ...INPUT, title: "Another CV" }, ["the title differs"]],
    [
      "a missing page",
      { ...INPUT, pages: ["Lead engineer"] },
      ["the page count differs", "page 2 text differs"],
    ],
    [
      "an extra page",
      { ...INPUT, pages: [...INPUT.pages, "Extra"] },
      ["the page count differs"],
    ],
    [
      "another text on page 2",
      { ...INPUT, pages: ["Lead engineer", "Skills lists"] },
      ["page 2 text differs"],
    ],
  ] as const)
    test(`the input comparison catches ${name}`, () => {
      const problems = comparePdfs(served, INPUT);
      expect(problems).toEqual(want);
      // Labels only, never a title or a line of text.
      expect(problems.join(" ")).not.toMatch(/engineer|Skills|CV/i);
    });

  test("the input comparison works on parsed synthetic PDFs", async () => {
    const input = await readPdf(
      await makePdf(["Lead engineer", "Skills list"], { title: "A CV" })
    );
    const served = await readPdf(
      await makePdf(["Lead engineer", "Skills lists"], { title: "A CV" })
    );
    expect(comparePdfs(served, input)).toEqual(["page 2 text differs"]);
  });

  test("a source PDF.js rejects is reported without its content", async () => {
    // A filter array holding a string: PDF.js names the string in its error.
    const hostile = rawPdf(
      [
        [1, "<< /Type /Catalog /Pages 2 0 R >>"],
        [2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
        [
          3,
          "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R >>",
        ],
        [
          4,
          streamBody(
            "/Filter [ /FlateDecode (SecretMarkerQ) ]",
            Buffer.from("x")
          ),
        ],
      ],
      "/Root 1 0 R"
    );
    // The control: the library's own message does hold the marker.
    let raw = "";
    try {
      await readPdf(new Uint8Array(hostile));
    } catch (error) {
      raw = (error as Error).message;
    }
    expect(raw.includes("SecretMarkerQ")).toBe(true);
    let message = "";
    try {
      await parseQuietly("seth.pdf input", new Uint8Array(hostile));
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toBe("seth.pdf input cannot be parsed");
  });

  test("an unreadable input is reported without its path", () => {
    const message = (file: string | undefined) => {
      try {
        readSource(file);
      } catch (error) {
        return (error as Error).message;
      }
      return "read";
    };
    expect(message(MADE_UP_SOURCE)).toBe("the input cannot be read");
    expect(message(undefined)).toBe("the input is not set");
  });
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

  test("a page that yields text but holds an unreadable object fails", async () => {
    // PDF.js skips the broken form XObject and still returns the page's text;
    // preflight reads strictly, so the file fails instead of passing partly.
    const pdf = new Uint8Array(pdfWithUnreadableObject());
    expect(await preflight(pdf, ["Tower Road 99"])).toEqual([
      "text extraction failed",
    ]);
  });

  // The title and annotations stay in the file, so the list covers them too.
  const withFields = async (
    kind: "title" | "contents" | "link" | "clean"
  ): Promise<Uint8Array> => {
    const doc = await PDFDocument.create({ updateMetadata: false });
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([300, 200]);
    page.drawText("Lead engineer", { x: 20, y: 150, size: 12, font });
    doc.setTitle(kind === "title" ? "Studio at 12 Zephyr Lane" : "A CV");
    const annotation = doc.context.obj({
      Type: "Annot",
      Subtype: "Link",
      Rect: [10, 10, 100, 30],
      Border: [0, 0, 0],
      ...(kind === "contents"
        ? { Contents: PDFString.of("Studio at 12 Zephyr Lane") }
        : {}),
      A: {
        S: "URI",
        URI: PDFString.of(
          kind === "link"
            ? "https://example.test/12%20Zephyr%20Lane"
            : "https://example.test/"
        ),
      },
    });
    page.node.set(
      PDFName.of("Annots"),
      doc.context.obj([doc.context.register(annotation)])
    );
    return doc.save({ useObjectStreams: false });
  };
  for (const [kind, want] of [
    ["clean", []],
    ["title", ["private list entry 1 matches a stored field"]],
    ["contents", ["private list entry 1 matches a stored field"]],
    ["link", ["private list entry 1 matches a stored field"]],
  ] as const)
    test(`a literal in the ${kind === "clean" ? "title and annotations (none)" : kind} is ${want.length ? "caught" : "not there"}`, async () => {
      const problems = await preflight(await withFields(kind), ["zephyr LANE"]);
      expect(problems).toEqual(want);
      expect(problems.join(" ")).not.toMatch(/zephyr/i);
    });

  // A list in another encoding would match nothing, so it is refused.
  const UTF16LE = Buffer.from("Zephyr Lane\nTower Road 99\n", "utf16le");
  for (const [name, bytes] of [
    ["UTF-16LE without a byte-order mark", UTF16LE],
    [
      "UTF-16LE with a byte-order mark",
      Buffer.concat([Buffer.from([0xff, 0xfe]), UTF16LE]),
    ],
    [
      "UTF-16BE with a byte-order mark",
      Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from("\0Z\0e\0p\0h\n")]),
    ],
    [
      "UTF-8 with a byte-order mark",
      Buffer.concat([
        Buffer.from([0xef, 0xbb, 0xbf]),
        Buffer.from("Zephyr Lane\n"),
      ]),
    ],
    ["a NUL byte inside UTF-8 text", Buffer.from("Zephyr\0Lane\n")],
    ["bytes that are not UTF-8", Buffer.from([0x5a, 0xff, 0xfe, 0x0a, 0x4c])],
  ] as const)
    test(`a list in ${name} is refused`, () => {
      const file = listFile(dir, "");
      writeFileSync(file, bytes);
      expect(() => readPrivateList(file)).toThrow(
        "the private list must be plain UTF-8 text"
      );
    });

  // Text drawn by an annotation's appearance stream is not page text, so a
  // file that has one cannot be fully checked.
  const withAppearance = async (hold: "appearance" | "none") => {
    const doc = await PDFDocument.create({ updateMetadata: false });
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([300, 200]);
    page.drawText("Lead engineer", { x: 20, y: 150, size: 12, font });
    doc.setTitle("A CV");
    const drawn = doc.context.register(
      doc.context.stream(
        "BT /F1 10 Tf 0 0 Td (Studio at 12 Zephyr Lane) Tj ET",
        {
          Type: "XObject",
          Subtype: "Form",
          BBox: [0, 0, 200, 40],
          Resources: { Font: { F1: font.ref } },
        }
      )
    );
    const annotation = doc.context.obj({
      Type: "Annot",
      Subtype: "FreeText",
      Rect: [10, 10, 210, 50],
      ...(hold === "appearance" ? { AP: { N: drawn } } : {}),
    });
    page.node.set(
      PDFName.of("Annots"),
      doc.context.obj([doc.context.register(annotation)])
    );
    return doc.save({ useObjectStreams: false });
  };
  for (const [hold, want] of [
    ["none", []],
    ["appearance", ["page 1 has an annotation with an appearance stream"]],
  ] as const)
    test(`an annotation ${hold === "none" ? "without" : "with"} an appearance stream ${want.length ? "fails" : "passes"}`, async () => {
      const problems = await preflight(await withAppearance(hold), [
        "Tower Road 99",
      ]);
      expect(problems).toEqual(want);
    });

  test("a plain UTF-8 list with accents and CRLF lines is read", () => {
    const file = listFile(dir, "Café Rue 9\r\n# note\r\nZephyr Lane\r\n");
    expect(readPrivateList(file)).toEqual(["Café Rue 9", "Zephyr Lane"]);
  });

  for (const id of PERSONS)
    test(`${id}.pdf passes the owner's private list`, async () => {
      test.skip(
        !LOCAL,
        "the owner's private list exists only on the owner's machine"
      );
      const literals = readPrivateList(process.env.PREFLIGHT_PRIVATE_LIST);
      const problems = await preflight(
        new Uint8Array(readFileSync(pdfFile(id))),
        literals
      );
      expect(problems).toEqual([]);
    });
});

test.describe("pdf-clean prints no source path or title", () => {
  let dir = "";
  let list = "";
  test.beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), "prv19-cli-"));
    list = path.join(dir, "list.txt");
    writeFileSync(list, "zephyr lane\n");
  });
  test.afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const CASES: [
    string,
    (out: string) => Promise<{ args: string[]; env: string | undefined }>,
    string[],
  ][] = [
    [
      "a source that does not exist",
      async (out) => ({ args: [MADE_UP_SOURCE, out], env: list }),
      ["cv.pdf: the source cannot be read"],
    ],
    [
      "a source that is not a PDF but names a title",
      async (out) => {
        const bad = path.join(dir, "Zebra Title Q.pdf");
        writeFileSync(bad, "%PDF-1.7\n1 0 obj\n<< /Title (Zebra Title Q) >>\n");
        return { args: [bad, out], env: list };
      },
      ["cv.pdf: the file could not be cleaned and checked"],
    ],
    [
      "a source whose text matches the list and whose title is private",
      async (out) => {
        const good = path.join(dir, "Zebra Title Q matched.pdf");
        writeFileSync(
          good,
          await makePdf(["Studio at 12 Zephyr Lane"], {
            title: "Zebra Title Q",
          })
        );
        return { args: [good, out], env: list };
      },
      ["cv.pdf: private list entry 1 matches"],
    ],
    [
      "a list that cannot be read",
      async (out) => ({
        args: [MADE_UP_SOURCE, out],
        env: path.join(dir, "absent-list.txt"),
      }),
      ["preflight: PREFLIGHT_PRIVATE_LIST cannot be read"],
    ],
    [
      "an output that cannot be written",
      async () => {
        const good = path.join(dir, "Zebra Title Q clean.pdf");
        writeFileSync(
          good,
          await makePdf(["Lead engineer"], { title: "Zebra Title Q" })
        );
        return {
          args: [good, path.join(dir, "no-such-dir", "cv.pdf")],
          env: list,
        };
      },
      ["cv.pdf: the output cannot be written"],
    ],
  ];
  for (const [name, setup, want] of CASES)
    test(`${name}: fixed messages only`, async () => {
      const out = path.join(dir, "cv.pdf");
      const { args, env } = await setup(out);
      const result = await runCli(args, { PREFLIGHT_PRIVATE_LIST: env });
      expect(result.code).toBe(1);
      expect(result.err).toEqual(want);
      // No file is reported as passing when nothing was written.
      const passed = result.out.filter((line) => line.endsWith(": pass"));
      expect(passed, "pass lines").toEqual([]);
      const text = [...result.out, ...result.err].join("\n");
      for (const secret of [dir, MADE_UP_DIR, "Zebra", "Zephyr", "nonexistent"])
        expect(text.includes(secret), `the output names "${secret}"`).toBe(
          false
        );
      expect(existsSync(out)).toBe(false);
    });

  test("an output that cannot be written is reported as failed, not passed", async () => {
    const good = path.join(dir, "ok-unwritable.pdf");
    writeFileSync(good, await makePdf(["Lead engineer"], { title: "A CV" }));
    const to = path.join(dir, "no-such-dir", "cv.pdf");
    const result = await runCli([good, to], { PREFLIGHT_PRIVATE_LIST: list });
    expect(result).toEqual({
      code: 1,
      out: ["cv.pdf: fail"],
      err: ["cv.pdf: the output cannot be written"],
    });
  });

  test("when one file fails, a good one is reported as not written", async () => {
    const good = path.join(dir, "ok-second.pdf");
    writeFileSync(good, await makePdf(["Lead engineer"], { title: "A CV" }));
    const outGood = path.join(dir, "second-good.pdf");
    const outBad = path.join(dir, "second-bad.pdf");
    const result = await runCli([good, outGood, MADE_UP_SOURCE, outBad], {
      PREFLIGHT_PRIVATE_LIST: list,
    });
    expect(result.code).toBe(1);
    expect(result.out).toEqual([
      "second-good.pdf: not written",
      "second-bad.pdf: fail",
    ]);
    expect(existsSync(outGood)).toBe(false);
  });

  test("the command itself prints no path or title either", () => {
    const run = spawnSync(
      "npx",
      ["tsx", "scripts/pdf-clean.ts", MADE_UP_SOURCE, path.join(dir, "cv.pdf")],
      {
        cwd: ROOT,
        encoding: "utf8",
        env: { ...process.env, PREFLIGHT_PRIVATE_LIST: list },
        timeout: 120_000,
      }
    );
    expect(run.status).toBe(1);
    expect(run.stdout).toBe("cv.pdf: fail\n");
    expect(run.stderr).toBe("cv.pdf: the source cannot be read\n");
  });

  test("a clean file passes and is written", async () => {
    const good = path.join(dir, "ok.pdf");
    writeFileSync(
      good,
      await makePdf(["Lead engineer"], { title: "A CV", author: "Someone" })
    );
    const out = path.join(dir, "ok-out.pdf");
    const result = await runCli([good, out], { PREFLIGHT_PRIVATE_LIST: list });
    expect(result).toEqual({ code: 0, out: ["ok-out.pdf: pass"], err: [] });
    const found = await inspectPdf(new Uint8Array(readFileSync(out)));
    expect(metadataProblems(found)).toEqual([]);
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

  // Hand-written files: what pdf-lib never writes, and a scanner that trusts
  // the parser's latest view cannot see.
  const REVISION_INFO = "/Root 1 0 R /Info 9 0 R";
  const xmpStream = (num: number): RawObject => [
    num,
    streamBody(
      "/Type /Metadata /Subtype /XML /Filter /FlateDecode",
      deflateSync(Buffer.from(XMP_PACKET))
    ),
  ];

  test("compressed XMP in an older revision is caught, and gone after cleaning", async () => {
    // Revision 1 holds the XMP as object 8; revision 2 reuses number 8 for
    // something else and rewrites the catalog, so a parser sees no XMP at all.
    const first = rawPdf(
      [
        ...SKELETON("/Metadata 8 0 R"),
        xmpStream(8),
        [9, "<< /Title (A CV) >>"],
      ],
      REVISION_INFO
    );
    const dirty = rawPdf(
      [...SKELETON(), [8, "42"], [9, "<< /Title (A CV) >>"]],
      REVISION_INFO,
      first
    );
    const before = await inspectPdf(dirty);
    expect(before.xmpFound).toBe(true);
    expect(before.metadataObjects).toBe(1);
    expect(metadataProblems(before)).not.toEqual([]);
    const cleaned = await cleanPdf(dirty);
    expect(metadataProblems(await inspectPdf(cleaned))).toEqual([]);
    expect(Buffer.from(cleaned).includes("xmpmeta")).toBe(false);
  });

  test("XMP in the decoded bytes of an object stream is caught, and gone after cleaning", async () => {
    // The markup sits in a comment: the parser drops it, the bytes keep it.
    const dirty = rawPdf(
      [
        ...SKELETON(),
        objectStream(8, [
          [10, `<< /Note (x) >> % ${XMP_PACKET}\n`],
          [11, "<< /Other 1 >>"],
        ]),
        [9, "<< /Title (A CV) >>"],
      ],
      REVISION_INFO
    );
    const before = await inspectPdf(dirty);
    expect(before.xmpFound).toBe(true);
    expect(metadataProblems(before)).not.toEqual([]);
    const cleaned = await cleanPdf(dirty);
    expect(metadataProblems(await inspectPdf(cleaned))).toEqual([]);
  });

  test("a custom orphaned Info dictionary and the values it points to are caught, and gone after cleaning", async () => {
    const dirty = rawPdf(
      [
        ...SKELETON(),
        [8, "<< /Custom (Alice Secret) /Holder 10 0 R >>"],
        [9, "<< /Title (A CV) /Subject 11 0 R >>"],
        [10, "(Hidden Holder Value)"],
        [11, "(Hidden Subject Value)"],
      ],
      REVISION_INFO
    );
    const before = await inspectPdf(dirty);
    expect(before.unreferenced).toBeGreaterThanOrEqual(2);
    expect(metadataProblems(before)).not.toEqual([]);
    const cleaned = await cleanPdf(dirty);
    expect(metadataProblems(await inspectPdf(cleaned))).toEqual([]);
    for (const secret of ["Alice Secret", "Hidden Holder", "Hidden Subject"])
      expect(Buffer.from(cleaned).includes(secret), `keeps "${secret}"`).toBe(
        false
      );
    // The title survives, as the one key.
    expect((await inspectPdf(cleaned)).infoKeys).toEqual(["Title"]);
    expect((await readPdf(cleaned)).title).toBe("A CV");
  });

  test("an indirect Title survives cleaning", async () => {
    const dirty = rawPdf(
      [
        ...SKELETON(),
        [9, "<< /Title 10 0 R /Author (Someone) >>"],
        [10, "(A CV)"],
      ],
      REVISION_INFO
    );
    const cleaned = await cleanPdf(dirty);
    expect((await readPdf(cleaned)).title).toBe("A CV");
    expect(metadataProblems(await inspectPdf(cleaned))).toEqual([]);
  });

  test("a stream the inspector cannot decode is reported, not assumed clean", async () => {
    const hidden = rawPdf(
      [
        [1, "<< /Type /Catalog /Pages 2 0 R >>"],
        [2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
        [
          3,
          "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 8 0 R >>",
        ],
        [8, streamBody("/Filter /LZWDecode", Buffer.from("not readable here"))],
        [9, "<< /Title (A CV) >>"],
      ],
      REVISION_INFO
    );
    const found = await inspectPdf(hidden);
    expect(found.undecodable).toBe(1);
    expect(metadataProblems(found)).toEqual([
      "a stream cannot be decoded to inspect",
    ]);
  });

  test("a name written with # escapes does not hide /Type /Metadata", async () => {
    const dirty = rawPdf(
      [
        ...SKELETON("/Metadata 8 0 R"),
        [
          8,
          streamBody(
            "/Type /Meta#64ata /Subtype /XML",
            Buffer.from("plain bytes")
          ),
        ],
        [9, "<< /Title (A CV) >>"],
      ],
      REVISION_INFO
    );
    expect((await inspectPdf(dirty)).metadataObjects).toBe(1);
  });

  // Graph checks: what nothing reaches fails, whatever it holds.
  test("a number nothing refers to is caught, and gone after cleaning", async () => {
    const dirty = rawPdf(
      [...SKELETON(), [9, "<< /Title (A CV) >>"], [11, "123456789"]],
      REVISION_INFO
    );
    expect((await inspectPdf(dirty)).unreferenced).toBe(1);
    const cleaned = await inspectPdf(await cleanPdf(dirty));
    expect(cleaned.unreferenced).toBe(0);
  });

  test("reference-shaped text in a title is not a reference", async () => {
    const dirty = rawPdf(
      [
        ...SKELETON(),
        [9, "<< /Title (see 8 0 R and 11 0 R) >>"],
        [8, "<< /Custom (Hidden Orphan Value) >>"],
        [11, "424242"],
      ],
      REVISION_INFO
    );
    expect((await inspectPdf(dirty)).unreferenced).toBe(2);
    const cleaned = await cleanPdf(dirty);
    expect(Buffer.from(cleaned).includes("Hidden Orphan")).toBe(false);
    expect((await inspectPdf(cleaned)).unreferenced).toBe(0);
  });

  test("a source with indirect stream lengths comes out with no orphaned length", async () => {
    // Each stream's /Length is an indirect object. The writer gives every
    // stream a direct length, which would leave these objects with nothing
    // pointing at them.
    const content = Buffer.from("BT /F1 12 Tf 20 150 Td (Lead engineer) Tj ET");
    const source = rawPdf(
      [
        [1, "<< /Type /Catalog /Pages 2 0 R >>"],
        [2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
        [
          3,
          "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
        ],
        [
          4,
          Buffer.concat([
            Buffer.from("<< /Length 10 0 R >>\nstream\n"),
            content,
            Buffer.from("\nendstream"),
          ]),
        ],
        [5, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"],
        [9, "<< /Title (A CV) >>"],
        [10, String(content.length)],
      ],
      REVISION_INFO
    );
    expect((await inspectPdf(source)).unreferenced).toBe(0);
    const cleaned = await cleanPdf(source);
    const found = await inspectPdf(cleaned);
    expect(found.unreferenced).toBe(0);
    expect(metadataProblems(found)).toEqual([]);
    // The page still reads the same.
    const page = await readPdf(cleaned);
    expect(page.pages).toEqual(["Lead engineer"]);
    expect(page.title).toBe("A CV");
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
const FIDELITY_HARNESS = "e2e/fidelity-harness.spec.ts";
const DEPENDENCIES = ["pdf-lib", "pdfjs-dist"];
/** The approved pdfjs-dist (Node 20 CI), exact in the manifest and the lock root. */
const PDFJS_PIN = "4.10.38";

const lockEnvelope = (lock: Lock) =>
  Object.fromEntries(Object.entries(lock).filter(([k]) => k !== "packages"));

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
  FIDELITY_HARNESS,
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

/**
 * The edits to e2e/profiles.spec.ts the amendment allows, each as the base
 * text with a line of context on either side and what it becomes. Applied to
 * the base file they must give the PR's file exactly: the same text in
 * another place, or any other change, does not.
 */
const PROFILE_HUNKS: [string, string][] = [
  [
    '  for (const id of PERSONS) {\n    const was = `cv: { path: "/cv/${id}.pdf", ready: false }`;\n    expect(source, id).toContain(was);\n    if (ready[id]) {\n      source = source.replace(\n        was,\n        `cv: { path: "/cv/${id}.pdf", ready: true }`\n      );\n      mkdirSync(path.join(dir, "public/cv"), { recursive: true });\n',
    '  for (const id of PERSONS) {\n    // The shipped state is ready (PRV-19); an unready fixture turns it off.\n    const was = `cv: { path: "/cv/${id}.pdf", ready: true }`;\n    expect(source, id).toContain(was);\n    if (!ready[id]) {\n      source = source.replace(\n        was,\n        `cv: { path: "/cv/${id}.pdf", ready: false }`\n      );\n    } else {\n      mkdirSync(path.join(dir, "public/cv"), { recursive: true });\n',
  ],
  [
    "\n  // Both CVs unready (the build under test): no Download CV, and the one\n  // /cv/ link on each profile is the Highlights line, to its own route.\n  const context = await browser.newContext();\n",
    "\n  // Both CVs ready (the build under test, PRV-19): each profile shows\n  // Download CV in its header and the Highlights line, both to its own PDF.\n  const context = await browser.newContext();\n",
  ],
  [
    "        expect(links, `/${id} at ${width}`).toEqual([\n          { text: HISTORY, href: personOf(id).cv.path, inHighlights: true },\n        ]);\n        await expect(page.getByText(DOWNLOAD)).toHaveCount(0);\n      }\n",
    "        expect(links, `/${id} at ${width}`).toEqual([\n          { text: DOWNLOAD, href: personOf(id).cv.path, inHighlights: false },\n          { text: HISTORY, href: personOf(id).cv.path, inHighlights: true },\n        ]);\n      }\n",
  ],
  [
    "\n  // Fixtures: Seth alone ready, Christine alone ready, both ready.\n  const cases: Record<Person, boolean>[] = [\n    { seth: true, christine: false },\n",
    "\n  // Fixtures: neither ready, Seth alone ready, Christine alone ready, both ready.\n  const cases: Record<Person, boolean>[] = [\n    { seth: false, christine: false },\n    { seth: true, christine: false },\n",
  ],
];

/** The base profiles.spec.ts with the approved edits, or null if one does not apply once. */
function withProfileEdits(base: string): string | null {
  let text = base;
  for (const [from, to] of PROFILE_HUNKS) {
    if (text.split(from).length !== 2) return null;
    text = text.replace(from, () => to);
  }
  return text;
}

interface Lock {
  [key: string]: unknown;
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
  const pinned = devAfter["pdfjs-dist"];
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
  // Everything outside `packages` (name, version, lockfileVersion, ...) stays.
  if (
    JSON.stringify(lockEnvelope(lockAfter)) !==
    JSON.stringify(lockEnvelope(lockBefore))
  )
    problems.push("the lockfile changes outside its packages");
  if (pinned !== PDFJS_PIN)
    problems.push(`package.json does not pin pdfjs-dist to ${PDFJS_PIN}`);
  const root = lockAfter.packages[""];
  const dev = { ...root.devDependencies };
  if (dev["pdfjs-dist"] !== PDFJS_PIN)
    problems.push(`the lockfile root does not pin pdfjs-dist to ${PDFJS_PIN}`);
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

type Links = { header: [string, string][]; footer: [string, string][] };

/** The header's and footer's links, in order, on each route at one width. */
async function chromeLinks(
  browser: Browser,
  origin: string,
  width: Width,
  routes: string[]
): Promise<Record<string, Links>> {
  const context = await browser.newContext({
    viewport: SIZES[width],
    baseURL: origin,
  });
  const found: Record<string, Links> = {};
  try {
    const page = await context.newPage();
    await stubVercelInsights(page);
    for (const route of routes) {
      await page.goto(route, { waitUntil: "load" });
      // A page without a header or footer is read as having none.
      await page
        .locator("header a[href]")
        .first()
        .waitFor({ state: "visible", timeout: 5_000 })
        .catch(() => undefined);
      await page.evaluate(() => document.fonts.ready);
      found[route] = await page.evaluate(() => {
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
    }
    return found;
  } finally {
    await context.close();
  }
}

const location = (r: Response) =>
  (r.headers.get("location") ?? "").replace(/^https?:\/\/localhost:\d+/, "");

/** Where a route first lands, and where its redirects end. */
interface Landing {
  first: number;
  location: string;
  last: number;
  type: string;
}

/**
 * Fetches a route without following redirects, then follows them by hand,
 * each `Location` resolved against the URL that sent it.
 */
async function landing(origin: string, route: string): Promise<Landing> {
  let url = `${origin}${route}`;
  let res = await fetch(url, { redirect: "manual" });
  const first = res.status;
  const firstLocation = location(res);
  for (
    let hops = 0;
    res.status >= 300 && res.status < 400 && hops < 5;
    hops++
  ) {
    const next = res.headers.get("location");
    if (!next) break;
    url = new URL(next, url).href;
    res = await fetch(url, { redirect: "manual" });
  }
  return {
    first,
    location: firstLocation,
    last: res.status,
    type: mediaType(res.headers.get("content-type") ?? undefined),
  };
}

test("a relative redirect is resolved against the URL that sent it", async () => {
  const server = createHttpServer((req, res) => {
    const answers: Record<string, [number, Record<string, string>]> = {
      "/a/start": [308, { location: "/nested/topic/middle" }],
      "/nested/topic/middle": [308, { location: "answer" }],
      "/nested/topic/answer": [200, { "content-type": "text/html" }],
    };
    const [status, headers] = answers[req.url ?? ""] ?? [404, {}];
    res.writeHead(status, headers);
    res.end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    const { port } = server.address() as AddressInfo;
    const got = await landing(`http://127.0.0.1:${port}`, "/a/start");
    expect(got).toEqual({
      first: 308,
      location: "/nested/topic/middle",
      last: 200,
      type: "text/html",
    });
  } finally {
    server.close();
  }
});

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
  expect.soft(outsideScope(changes)).toEqual([]);
  // Under public/cv/ exactly the two PDFs are added.
  const publicChanges = changes
    .filter(([, f]) => f.startsWith("public/"))
    .map(([s, f]) => `${s} ${f}`)
    .sort();
  expect.soft(publicChanges).toEqual(CV_FILES.map((f) => `A ${f}`).sort());

  // Control: the boundary catches what it should, and lets through the rest.
  const controlled = outsideScope([
    ["A", "public/cv/other.pdf"],
    ["M", "public/cv/seth.pdf"],
    ["A", "public/cv/seth.pdf"],
    ["M", "components/people/TwoOfUs.tsx"],
    ["M", "e2e/people.spec.ts"],
    ["M", "next.config.ts"],
    ["M", "content/people.ts"],
  ]);
  const refused = [
    "A public/cv/other.pdf",
    "M public/cv/seth.pdf",
    "M components/people/TwoOfUs.tsx",
    "M e2e/people.spec.ts",
    "M next.config.ts",
  ];
  expect.soft(controlled).toEqual(refused);

  // content/people.ts: exactly the two ready flags, false to true.
  const lines = changedLines(base, head, PEOPLE_FILE);
  expect.soft(lines).toEqual([
    ["-", '    cv: { path: "/cv/seth.pdf", ready: false },'],
    ["+", '    cv: { path: "/cv/seth.pdf", ready: true },'],
    ["-", '    cv: { path: "/cv/christine.pdf", ready: false },'],
    ["+", '    cv: { path: "/cv/christine.pdf", ready: true },'],
  ]);

  // The package files change for the two devDependencies and what they need.
  expect.soft(packageProblems(base, head)).toEqual([]);

  // profiles.spec.ts: only the amended lines change, and nothing else.
  const profilesBase = git(["show", `${base}:${PROFILES}`]);
  const profilesHead = git(["show", `${head}:${PROFILES}`]);
  const approved = withProfileEdits(profilesBase);
  expect.soft(approved === profilesHead, "profiles.spec.ts edits").toBe(true);
  // Control: the approved `} else {` moved one line down is not the approved file.
  const mkdir = 'mkdirSync(path.join(dir, "public/cv"), { recursive: true });';
  const moved = profilesHead.replace(
    `    } else {\n      ${mkdir}\n`,
    `      ${mkdir}\n    } else {\n`
  );
  expect.soft(moved !== profilesHead, "the control moves a line").toBe(true);
  expect.soft(moved === approved, "a moved branch is refused").toBe(false);

  // merged.json gains only PRV-19, last.
  const mergedBefore = showJson<string[]>(base, MERGED);
  const mergedAfter = showJson<string[]>(head, MERGED);
  expect.soft(mergedAfter).toEqual([...mergedBefore, "PRV-19"]);

  // PRV-19 builds no board row of its own.
  const sections = JSON.parse(read(SECTIONS)) as Sections;
  expect.soft(sections.rows.filter((r) => r.ticket === "PRV-19")).toEqual([]);
  const sectionsDiff = git(["diff", "--name-only", base, head, "--", SECTIONS]);
  expect.soft(sectionsDiff).toBe("");

  // Every base URL answers as it did, the shared navigation is unchanged, and
  // the two CV files now answer 200.
  const urlsBefore = showJson<{ urls: string[] }>(base, URLS_FILE);
  const urlsDiff = git(["diff", "--name-only", base, head, "--", URLS_FILE]);
  expect.soft(urlsDiff).toBe("");
  const served = await serveCommit(base);
  try {
    const headURL = String(baseURL);
    const pages: string[] = [];
    for (const route of urlsBefore.urls) {
      const [was, now] = await Promise.all([
        landing(served.url, route),
        landing(headURL, route),
      ]);
      expect.soft(now.first, route).toBe(was.first);
      expect.soft(now.location, route).toBe(was.location);
      expect.soft(now.last, `${route} ends`).toBe(was.last);
      // A permanent redirect still leads to a page that answers 200.
      if (was.first === 308) expect.soft(now.last, `${route} leads`).toBe(200);
      if (was.last === 200 && was.type === "text/html") pages.push(route);
    }
    for (const file of ["/cv/seth.pdf", "/cv/christine.pdf"]) {
      const [was, now] = await Promise.all([
        fetch(`${served.url}${file}`, { redirect: "manual" }),
        fetch(`${headURL}${file}`, { redirect: "manual" }),
      ]);
      expect.soft(was.status, file).toBe(404);
      expect.soft(now.status, file).toBe(200);
    }
    // The shared navigation on every page the fixture lists, not on one.
    expect.soft(pages.length, "pages to compare").toBeGreaterThan(0);
    for (const width of WIDTHS) {
      const was = await chromeLinks(browser, served.url, width, pages);
      const now = await chromeLinks(browser, headURL, width, pages);
      for (const route of pages) {
        const [header, footer] = [now[route].header, now[route].footer];
        const label = `${route} at ${width}`;
        expect.soft(header, `header of ${label}`).toEqual(was[route].header);
        expect.soft(footer, `footer of ${label}`).toEqual(was[route].footer);
      }
    }
  } finally {
    served.stop();
  }
});

test("pdfjs-dist is pinned to the approved version", () => {
  const pkg = JSON.parse(read("package.json")) as {
    devDependencies: Record<string, string>;
  };
  const lock = JSON.parse(read("package-lock.json")) as Lock;
  expect(pkg.devDependencies["pdfjs-dist"]).toBe(PDFJS_PIN);
  const root = lock.packages[""] as unknown as {
    devDependencies: Record<string, string>;
  };
  expect(root.devDependencies["pdfjs-dist"]).toBe(PDFJS_PIN);
  const entry = lock.packages["node_modules/pdfjs-dist"] as unknown as {
    version: string;
  };
  expect(entry.version).toBe(PDFJS_PIN);
});

// ---------------------------------------------------------------------------
// The fidelity rows that carry the CV links.

const CV_ROWS = [
  "home/people",
  "about/people",
  "seth/title",
  "christine/title",
];

const FIDELITY_WIDTHS = ["1440", "390"] as const;

/**
 * Every comparison the harness owes the given rows: each state the row draws
 * at a width, in both themes, with motion and with reduced motion. A state
 * that belongs to a ticket is owed once that ticket is in `merged`, whichever
 * tickets follow it. A width a row has no board for owes nothing and is
 * listed as undrawn, as the harness lists it. `bare` names a drawn width with
 * no state owed.
 */
function fidelityPlan(sections: Sections, merged: string[], ids: string[]) {
  const owed = (state: string) => {
    const ticket = sections.states[state]?.ticket;
    return !ticket || merged.includes(ticket);
  };
  const wanted: string[] = [];
  const undrawn: string[] = [];
  const bare: string[] = [];
  for (const id of ids) {
    const row = sections.rows.find((r) => r.id === id)!;
    for (const width of FIDELITY_WIDTHS) {
      if (!row.sources[width]) {
        undrawn.push(`${id} at ${width}`);
        continue;
      }
      const states = rowStates(sections, row, width).filter(owed);
      if (!states.length) bare.push(`${id} at ${width}`);
      for (const theme of ["light", "dark"])
        for (const state of states)
          for (const rm of [false, true])
            wanted.push(`${id} ${stateName(state, { rm })} ${width} ${theme}`);
    }
  }
  return { wanted, undrawn, bare };
}

/** What a width no board draws leaves in the run: a note for QA. */
const qaAnnotations = (undrawn: string[]) =>
  undrawn.map((description) => ({ type: "undrawn (QA)", description }));

test.describe("the fidelity plan", () => {
  // A row drawn at 1440 only, with a state that a later ticket adds.
  const fixture = {
    states: { default: {}, "later-menu": { ticket: "PRV-20" } },
    rows: [
      {
        id: "x/people",
        built: true,
        sources: { 1440: { light: {}, dark: {} }, 390: null },
        states: ["default", "later-menu"],
      },
    ],
  } as unknown as Sections;
  const ID = ["x/people"];
  const names = (states: string[]) =>
    states.flatMap((state) =>
      ["light", "dark"].flatMap((theme) =>
        [false, true].map(
          (rm) => `x/people ${stateName(state, { rm })} 1440 ${theme}`
        )
      )
    );

  test("a ticket merged after PRV-19 adds its states and takes none away", () => {
    const before = fidelityPlan(fixture, ["PRV-10", "PRV-19"], ID);
    expect(before.wanted.sort()).toEqual(names(["default"]).sort());
    const after = fidelityPlan(fixture, ["PRV-10", "PRV-19", "PRV-20"], ID);
    expect(after.wanted.sort()).toEqual(
      names(["default", "later-menu"]).sort()
    );
  });

  test("a width no board draws is skipped, listed, and given a QA note", () => {
    const plan = fidelityPlan(fixture, ["PRV-19", "PRV-20"], ID);
    expect(plan.undrawn).toEqual(["x/people at 390"]);
    expect(plan.bare).toEqual([]);
    expect(plan.wanted.some((w) => w.includes(" 390 "))).toBe(false);
    expect(plan.wanted.length).toBeGreaterThan(0);
    expect(qaAnnotations(plan.undrawn)).toEqual([
      { type: "undrawn (QA)", description: "x/people at 390" },
    ]);
  });

  test("a drawn width with no state owed is reported", () => {
    const only = {
      ...fixture,
      rows: [{ ...(fixture.rows[0] as object), states: ["later-menu"] }],
    } as unknown as Sections;
    expect(fidelityPlan(only, ["PRV-19"], ID).bare).toEqual([
      "x/people at 1440",
    ]);
  });
});

test("PRV-19 fidelity rows", async ({ browser }, testInfo) => {
  test.setTimeout(900_000);
  const sections = JSON.parse(read(SECTIONS)) as Sections;
  const merged = JSON.parse(read(MERGED)) as string[];
  // Later tickets are appended after PRV-19; the scope test pins the order.
  expect(merged.includes("PRV-19")).toBe(true);
  // D5 expires with PRV-19, so the register lists no live hiding of the links.
  const register = read("docs/boards/deviations.md");
  const d5 = register.split("\n").find((l) => l.startsWith("| D5 |"))!;
  expect(d5).toContain("| PRV-19 |");
  for (const id of CV_ROWS)
    expect(sections.rows.find((r) => r.id === id)?.built, id).toBe(true);
  const plan = fidelityPlan(sections, merged, CV_ROWS);
  expect(plan.bare, "drawn widths with no state owed").toEqual([]);
  const result = await checkSite({
    dir: path.join(ROOT, "docs/boards"),
    baseURL: String(testInfo.project.use.baseURL),
    browser,
    only: { rows: CV_ROWS },
  });
  expect([...result.checked].sort()).toEqual([...plan.wanted].sort());
  expect(result.failures.map(describeFailure)).toEqual([]);
  // A width no board draws is skipped and listed for QA.
  expect([...result.undrawn].sort()).toEqual([...plan.undrawn].sort());
  testInfo.annotations.push(...qaAnnotations(result.undrawn));
  expect(existsSync(pdfFile("seth")) && existsSync(pdfFile("christine"))).toBe(
    true
  );
});
