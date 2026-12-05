import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRawStream,
  PDFRef,
  PDFStream,
  PDFString,
  decodePDFRawStream,
} from "pdf-lib";
import { foldCase } from "./privacy-scan";

/**
 * PRV-19: prepares a CV for publication. `cleanPdf` keeps the Title and drops
 * every other Info field and the XMP stream, and deletes the objects that
 * held them so they are not written back. `preflight` extracts the text of
 * every page of a publication file and checks it against the owner's private
 * list. Neither prints extracted text or private literals: the output is a
 * file name and pass or fail.
 *
 *   PREFLIGHT_PRIVATE_LIST=<file> tsx scripts/pdf-clean.ts <in.pdf> <out.pdf> [<in.pdf> <out.pdf> ...]
 *
 * Nothing is written unless every cleaned file passes the preflight.
 */

/** Info keys other than Title: none may survive anywhere in a CV. */
export const OTHER_INFO_KEYS = [
  "Author",
  "Creator",
  "Producer",
  "CreationDate",
  "ModDate",
  "Subject",
  "Keywords",
  "Trapped",
] as const;

const bytes = (data: Uint8Array | Buffer) => new Uint8Array(data);

function titleOf(info: PDFDict | undefined): string | undefined {
  const title = info?.get(PDFName.of("Title"));
  if (title instanceof PDFString || title instanceof PDFHexString)
    return title.decodeText();
  return undefined;
}

function isMetadataStream(obj: unknown): boolean {
  return (
    obj instanceof PDFStream &&
    obj.dict.get(PDFName.of("Type")) === PDFName.of("Metadata")
  );
}

/**
 * The PDF with a one-key Info dictionary (Title, when it had one), no
 * `/Metadata` stream anywhere, and none of the old Info or XMP objects left
 * in the file.
 */
export async function cleanPdf(input: Uint8Array): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes(input), { updateMetadata: false });
  const context = doc.context;

  const infoRef = context.trailerInfo.Info;
  const oldInfo =
    infoRef instanceof PDFRef
      ? context.lookupMaybe(infoRef, PDFDict)
      : undefined;
  const title = titleOf(oldInfo);
  if (infoRef instanceof PDFRef) context.delete(infoRef);
  delete context.trailerInfo.Info;
  if (title !== undefined) {
    context.trailerInfo.Info = context.register(
      context.obj({ Title: PDFHexString.fromText(title) })
    );
  }

  // Every XMP stream, and every reference to one.
  const metadata = new Set<PDFRef>();
  for (const [ref, obj] of context.enumerateIndirectObjects())
    if (isMetadataStream(obj)) metadata.add(ref);
  for (const [, obj] of context.enumerateIndirectObjects()) {
    const dict =
      obj instanceof PDFDict
        ? obj
        : obj instanceof PDFStream
          ? obj.dict
          : undefined;
    const meta = dict?.get(PDFName.of("Metadata"));
    if (dict && meta instanceof PDFRef) {
      metadata.add(meta);
      dict.delete(PDFName.of("Metadata"));
    }
  }
  for (const ref of metadata) context.delete(ref);

  // Any other object that still carries an Info field is an orphan of the old
  // Info dictionary (some writers keep a second copy).
  const keys = OTHER_INFO_KEYS.map((k) => PDFName.of(k));
  for (const [ref, obj] of context.enumerateIndirectObjects()) {
    if (ref === context.trailerInfo.Info) continue;
    if (obj instanceof PDFDict && keys.some((k) => obj.has(k)))
      context.delete(ref);
  }

  return doc.save({ useObjectStreams: false });
}

export interface PdfInspection {
  /** The keys of the dictionary the trailer's Info entry names. */
  infoKeys: string[];
  /** Objects other than that Info dictionary that carry an Info field. */
  orphanInfo: number;
  /** Stored objects with `/Type /Metadata`. */
  metadataObjects: number;
  /** Whether `<x:xmpmeta` is in the raw file or in any decoded stream. */
  xmpFound: boolean;
}

const XMP = "<x:xmpmeta";

/**
 * Reads a PDF the way an auditor would: every stored object, including the
 * ones nothing refers to and the ones inside object streams, and the decoded
 * contents of every stream.
 */
export async function inspectPdf(input: Uint8Array): Promise<PdfInspection> {
  const doc = await PDFDocument.load(bytes(input), {
    updateMetadata: false,
    // Keep the parse faithful to the file: no repair of what is stored.
    throwOnInvalidObject: true,
  });
  const context = doc.context;
  const infoRef = context.trailerInfo.Info;
  const info =
    infoRef instanceof PDFRef
      ? context.lookupMaybe(infoRef, PDFDict)
      : undefined;
  const infoKeys = info
    ? [...info.keys()].map((k) => k.asString().replace(/^\//, ""))
    : [];

  const otherKeys = OTHER_INFO_KEYS.map((k) => PDFName.of(k));
  let orphanInfo = 0;
  let metadataObjects = 0;
  let xmpFound = Buffer.from(input).includes(XMP);
  for (const [ref, obj] of context.enumerateIndirectObjects()) {
    if (
      obj instanceof PDFDict &&
      ref !== infoRef &&
      otherKeys.some((k) => obj.has(k))
    )
      orphanInfo++;
    const dict = obj instanceof PDFStream ? obj.dict : obj;
    if (
      dict instanceof PDFDict &&
      dict.get(PDFName.of("Type")) === PDFName.of("Metadata")
    )
      metadataObjects++;
    // Objects that sat inside an object stream are decoded by the parser, so
    // read their text form too.
    if (!(obj instanceof PDFStream) && obj.toString().includes(XMP))
      xmpFound = true;
    if (obj instanceof PDFRawStream) {
      let decoded: Uint8Array | undefined;
      try {
        decoded = decodePDFRawStream(obj).decode();
      } catch {
        decoded = undefined;
      }
      if (decoded && Buffer.from(decoded).includes(XMP)) xmpFound = true;
    }
  }
  return { infoKeys, orphanInfo, metadataObjects, xmpFound };
}

/** Whether a PDF has the one-key Info and nothing else that identifies a tool. */
export function metadataProblems(found: PdfInspection): string[] {
  const problems: string[] = [];
  if (found.infoKeys.length !== 1 || found.infoKeys[0] !== "Title")
    problems.push(`Info keys are [${found.infoKeys.join(", ")}], not [Title]`);
  if (found.orphanInfo) problems.push("an Info object survives as an orphan");
  if (found.metadataObjects)
    problems.push("a /Type /Metadata object is stored");
  if (found.xmpFound) problems.push("XMP markup is in the file");
  return problems;
}

type PdfJs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
let pdfjs: Promise<PdfJs> | undefined;
const loadPdfJs = () => (pdfjs ??= import("pdfjs-dist/legacy/build/pdf.mjs"));

const FONT_DATA = `${path.join(
  path.dirname(require.resolve("pdfjs-dist/package.json")),
  "standard_fonts"
)}${path.sep}`;

/** The document's title (from Info) and the text of each page. */
export async function readPdf(
  input: Uint8Array
): Promise<{ title: string; pages: string[] }> {
  const lib = await loadPdfJs();
  const task = lib.getDocument({
    data: bytes(input),
    standardFontDataUrl: FONT_DATA,
    isEvalSupported: false,
    useSystemFonts: false,
    verbosity: 0,
  });
  const doc = await task.promise;
  try {
    const meta = await doc.getMetadata();
    const info = meta.info as Record<string, unknown>;
    const title = typeof info.Title === "string" ? info.Title : "";
    const pages: string[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      pages.push(
        content.items
          .map((item) => ("str" in item ? item.str : ""))
          .join(" ")
          .replace(/\s+/g, " ")
          .trim()
      );
    }
    return { title, pages };
  } finally {
    await doc.destroy();
  }
}

/**
 * The private list's literals, read as scripts/privacy-scan.ts reads the same
 * file: plain UTF-8, one literal per line, blank lines and `#` lines skipped.
 */
export function readPrivateList(file: string | undefined): string[] {
  if (!file) throw new Error("PREFLIGHT_PRIVATE_LIST is not set");
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(file));
  } catch {
    throw new Error("PREFLIGHT_PRIVATE_LIST cannot be read");
  }
  const literals = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  if (!literals.length) throw new Error("the private list has no literals");
  return literals;
}

const compact = (s: string) => foldCase(s).replace(/\s+/g, "");

/**
 * Checks one publication file: every page must yield text, and no literal of
 * the private list may match (case and spacing ignored, so a line break inside
 * a literal does not hide it). Problems name the page or the literal's number
 * in the list, never its text.
 */
export async function preflight(
  input: Uint8Array,
  literals: readonly string[]
): Promise<string[]> {
  if (!literals.some((l) => l.trim())) return ["the private list is empty"];
  let pages: string[];
  try {
    pages = (await readPdf(input)).pages;
  } catch {
    return ["text extraction failed"];
  }
  if (!pages.length) return ["the document has no pages"];
  const problems: string[] = [];
  pages.forEach((text, i) => {
    if (!text) problems.push(`page ${i + 1} yields no text`);
  });
  const haystack = pages.map(compact);
  literals.forEach((literal, i) => {
    const needle = compact(literal);
    if (needle && haystack.some((page) => page.includes(needle)))
      problems.push(`private list entry ${i + 1} matches`);
  });
  return problems;
}

async function main(args: string[]): Promise<number> {
  if (!args.length || args.length % 2) {
    console.error(
      "usage: pdf-clean <in.pdf> <out.pdf> [<in.pdf> <out.pdf> ...]"
    );
    return 2;
  }
  let literals: string[];
  try {
    literals = readPrivateList(process.env.PREFLIGHT_PRIVATE_LIST);
  } catch (error) {
    console.error(`preflight: ${(error as Error).message}`);
    return 1;
  }
  const outputs: [string, Uint8Array][] = [];
  let failed = false;
  for (let i = 0; i < args.length; i += 2) {
    const [from, to] = [args[i], args[i + 1]];
    const label = path.basename(to);
    try {
      const cleaned = await cleanPdf(readFileSync(from));
      const problems = [
        ...metadataProblems(await inspectPdf(cleaned)),
        ...(await preflight(cleaned, literals)),
      ];
      for (const problem of problems) console.error(`${label}: ${problem}`);
      console.log(`${label}: ${problems.length ? "fail" : "pass"}`);
      if (problems.length) failed = true;
      else outputs.push([to, cleaned]);
    } catch (error) {
      console.error(`${label}: ${(error as Error).message}`);
      console.log(`${label}: fail`);
      failed = true;
    }
  }
  if (failed) return 1;
  for (const [to, data] of outputs) writeFileSync(to, data);
  return 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: Error) => {
      console.error(error.message);
      process.exit(1);
    }
  );
}
