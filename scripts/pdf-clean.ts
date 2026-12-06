import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { constants, inflateSync } from "node:zlib";
import {
  PDFArray,
  PDFContext,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFObject,
  PDFRef,
  PDFStream,
  PDFString,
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
  // `lookup` follows an indirect Title.
  const title = info?.lookup(PDFName.of("Title"));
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

/** The tags of every object the given roots reach, following references. */
function reachableFrom(
  context: PDFContext,
  roots: (PDFObject | undefined)[]
): Set<string> {
  const seen = new Set<string>();
  const stack: (PDFObject | undefined)[] = [...roots];
  while (stack.length) {
    const obj = stack.pop();
    if (obj instanceof PDFRef) {
      if (seen.has(obj.tag)) continue;
      seen.add(obj.tag);
      stack.push(context.lookup(obj));
    } else if (obj instanceof PDFDict) stack.push(...obj.values());
    else if (obj instanceof PDFArray) stack.push(...obj.asArray());
    else if (obj instanceof PDFStream) stack.push(obj.dict);
  }
  return seen;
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

  // A source may give a stream its length as an indirect object. The writer
  // always writes a direct one, which would leave the old length object
  // behind with nothing pointing at it, so make every length direct first.
  for (const [, obj] of context.enumerateIndirectObjects())
    if (obj instanceof PDFStream)
      obj.dict.set(PDFName.of("Length"), PDFNumber.of(obj.getContentsSize()));

  // Whatever the catalog and the new Info no longer reach goes too: custom
  // orphaned Info dictionaries, values the old Info pointed to, old object
  // streams.
  const reachable = reachableFrom(context, [
    context.trailerInfo.Root,
    context.trailerInfo.Info,
  ]);
  for (const [ref] of context.enumerateIndirectObjects())
    if (!reachable.has(ref.tag)) context.delete(ref);

  return doc.save({ useObjectStreams: false });
}

export interface PdfInspection {
  /** The keys of the dictionary the trailer's Info entry names. */
  infoKeys: string[];
  /** Stored objects, in any revision, other than the live Info dictionary that carry an Info field. */
  orphanInfo: number;
  /** Stored objects with `/Type /Metadata`. */
  metadataObjects: number;
  /** Whether `<x:xmpmeta` is in the raw file or in any decoded stream. */
  xmpFound: boolean;
  /** Stored objects that a later revision supersedes or that nothing reaches from the catalog or the Info. */
  unreferenced: number;
  /** Streams whose stored bytes could not be decoded, so could not be read. */
  undecodable: number;
}

const XMP = "<x:xmpmeta";
const NAME_END = "(?![^\\s/\\[\\]<>(){}%])";
const NAME = "[^\\s/\\[\\]<>(){}%]+";
const INFO_KEY = new RegExp(`/(?:${OTHER_INFO_KEYS.join("|")})${NAME_END}`);
const METADATA_TYPE = new RegExp(`/Type\\s*/Metadata${NAME_END}`);
const FILTER = new RegExp(`/(?:Filter|F)\\s*(\\[[^\\]]*\\]|/${NAME})`);
/** Image filters: their data is not text and is not decoded. */
const IMAGE_FILTERS = new Set([
  "DCTDecode",
  "DCT",
  "JPXDecode",
  "CCITTFaxDecode",
  "CCF",
  "JBIG2Decode",
  "RunLengthDecode",
  "RL",
]);

interface Stored {
  num: number;
  /** The dictionary (or the whole non-stream object) as text, with `#xx` escapes in names resolved. */
  text: string;
  /** An object stream or an xref stream: storage, not content. */
  container: boolean;
}

const unescapeNames = (s: string) =>
  s.replace(/#([0-9a-fA-F]{2})/g, (_, h: string) =>
    String.fromCharCode(parseInt(h, 16))
  );

/**
 * The decoded bytes of a stream. `null` means they cannot be read: a filter
 * this reader does not decode, or data that does not inflate. Image data is
 * returned as stored.
 */
function decodeStream(dict: string, body: Buffer): Buffer | null {
  const found = FILTER.exec(dict);
  const names = found
    ? [...found[1].matchAll(new RegExp(`/(${NAME})`, "g"))].map((m) => m[1])
    : [];
  let data = body;
  let i = 0;
  for (; i < names.length; i++) {
    if (names[i] !== "FlateDecode" && names[i] !== "Fl") break;
    try {
      data = inflateSync(data, { finishFlush: constants.Z_SYNC_FLUSH });
    } catch {
      return null;
    }
  }
  if (!names.slice(i).every((n) => IMAGE_FILTERS.has(n))) return null;
  return data;
}

function scanStored(raw: Buffer): {
  stored: Stored[];
  undecodable: number;
  xmp: boolean;
} {
  const text = raw.toString("latin1");
  const stored: Stored[] = [];
  let undecodable = 0;
  let xmp = false;
  const start = /(?:^|[\s>\]])(\d+)\s+(\d+)\s+obj\b/g;
  for (let m = start.exec(text); m; m = start.exec(text)) {
    const from = m.index + m[0].length;
    const end = text.indexOf("endobj", from);
    const marker = /stream(?:\r\n|\n|\r)/g;
    marker.lastIndex = from;
    const s = marker.exec(text);
    const num = Number(m[1]);
    if (!s || (end >= 0 && s.index > end)) {
      start.lastIndex = end < 0 ? text.length : end;
      stored.push({
        num,
        text: unescapeNames(text.slice(from, end < 0 ? text.length : end)),
        container: false,
      });
      continue;
    }
    const dict = unescapeNames(text.slice(from, s.index));
    const dataStart = s.index + s[0].length;
    const dataEnd = text.indexOf("endstream", dataStart);
    start.lastIndex = dataEnd < 0 ? text.length : dataEnd;
    const body = raw.subarray(dataStart, dataEnd < 0 ? raw.length : dataEnd);
    const isObjStm = /\/Type\s*\/ObjStm/.test(dict);
    stored.push({
      num,
      text: dict,
      container: isObjStm || /\/Type\s*\/XRef/.test(dict),
    });
    const decoded = decodeStream(dict, body);
    if (!decoded) {
      undecodable++;
      continue;
    }
    if (decoded.includes(XMP)) xmp = true;
    if (!isObjStm) continue;
    // The objects inside an object stream are stored objects too.
    const n = Number(/\/N\s+(\d+)/.exec(dict)?.[1]);
    const first = Number(/\/First\s+(\d+)/.exec(dict)?.[1]);
    if (/\/Predictor\s+([2-9]|\d\d)/.test(dict) || !(n >= 0 && first > 0)) {
      undecodable++;
      continue;
    }
    const inner = decoded.toString("latin1");
    const head = inner.slice(0, first).split(/\s+/).filter(Boolean).map(Number);
    for (let k = 0; k < n; k++) {
      const objNum = head[2 * k];
      const offset = head[2 * k + 1];
      const next = k + 1 < n ? head[2 * k + 3] : inner.length - first;
      if (!Number.isFinite(objNum) || !Number.isFinite(offset)) {
        undecodable++;
        break;
      }
      stored.push({
        num: objNum,
        text: unescapeNames(inner.slice(first + offset, first + next)),
        container: false,
      });
    }
  }
  return { stored, undecodable, xmp };
}

/**
 * Reads a PDF the way an auditor would: every object stored in the file, in
 * every revision, including the ones nothing refers to and the ones inside
 * object streams, and the decoded contents of every stream. The scan reads
 * the file's bytes, not the parser's latest view, so a superseded or
 * discarded object cannot hide. A stream it cannot decode is reported, never
 * assumed clean.
 */
export async function inspectPdf(input: Uint8Array): Promise<PdfInspection> {
  const doc = await PDFDocument.load(bytes(input), {
    updateMetadata: false,
    // Keep the parse faithful to the file: no repair of what is stored.
    throwOnInvalidObject: true,
  });
  const context = doc.context;
  const infoRef = context.trailerInfo.Info;
  const rootRef = context.trailerInfo.Root;
  const info =
    infoRef instanceof PDFRef
      ? context.lookupMaybe(infoRef, PDFDict)
      : undefined;
  const infoKeys = info
    ? [...info.keys()].map((k) => k.asString().replace(/^\//, ""))
    : [];

  const raw = Buffer.from(input);
  const scan = scanStored(raw);
  const latest = new Map<number, Stored>();
  for (const entry of scan.stored) latest.set(entry.num, entry);
  const liveInfo =
    infoRef instanceof PDFRef ? latest.get(infoRef.objectNumber) : undefined;

  // What the catalog and the Info reach, walked as the parser's object graph
  // (references with their generations), not as text. Every other stored
  // object counts, whatever it holds: a lone number too.
  const reached = reachableFrom(context, [rootRef, infoRef]);
  let unreferenced = 0;
  for (const [ref, obj] of context.enumerateIndirectObjects()) {
    const dict =
      obj instanceof PDFStream ? obj.dict : obj instanceof PDFDict ? obj : null;
    const kind = dict?.get(PDFName.of("Type"));
    if (kind === PDFName.of("ObjStm") || kind === PDFName.of("XRef")) continue;
    if (!reached.has(ref.tag)) unreferenced++;
  }

  let orphanInfo = 0;
  let metadataObjects = 0;
  for (const entry of scan.stored) {
    if (entry.container) continue;
    if (entry !== liveInfo && INFO_KEY.test(entry.text)) orphanInfo++;
    if (METADATA_TYPE.test(entry.text)) metadataObjects++;
    // An older copy of an object number is stored but no longer in use.
    if (latest.get(entry.num) !== entry) unreferenced++;
  }
  return {
    infoKeys,
    orphanInfo,
    metadataObjects,
    xmpFound: scan.xmp || raw.includes(XMP),
    unreferenced,
    undecodable: scan.undecodable,
  };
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
  if (found.unreferenced)
    problems.push("the file stores objects nothing refers to");
  if (found.undecodable) problems.push("a stream cannot be decoded to inspect");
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
    // An object PDF.js cannot read is an error, not a gap in the text.
    stopAtErrors: true,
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
 * What differs between two readings of a PDF, as labels only: the title, the
 * page count, and each page's text. Never the values, so a failure cannot
 * print a title or a page of a source file.
 */
export function comparePdfs(
  served: { title: string; pages: readonly string[] },
  input: { title: string; pages: readonly string[] }
): string[] {
  const problems: string[] = [];
  if (served.title !== input.title) problems.push("the title differs");
  if (served.pages.length !== input.pages.length)
    problems.push("the page count differs");
  input.pages.forEach((text, i) => {
    if (served.pages[i] !== text) problems.push(`page ${i + 1} text differs`);
  });
  return problems;
}

/**
 * The private list's literals, read as scripts/privacy-scan.ts reads the same
 * file: plain UTF-8, one literal per line, blank lines and `#` lines skipped.
 */
export function readPrivateList(file: string | undefined): string[] {
  if (!file) throw new Error("PREFLIGHT_PRIVATE_LIST is not set");
  let data: Buffer;
  try {
    data = readFileSync(file);
  } catch {
    throw new Error("PREFLIGHT_PRIVATE_LIST cannot be read");
  }
  // A list in another encoding would match nothing, so it fails closed: no
  // byte-order mark and no NUL byte (which a BOM-less UTF-16 file is full of).
  const bom = [
    [0xef, 0xbb, 0xbf],
    [0xff, 0xfe],
    [0xfe, 0xff],
  ].some((mark) => mark.every((byte, i) => data[i] === byte));
  if (bom || data.includes(0))
    throw new Error("the private list must be plain UTF-8 text");
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    throw new Error("the private list must be plain UTF-8 text");
  }
  const literals = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  if (!literals.length) throw new Error("the private list has no literals");
  return literals;
}

const compact = (s: string) => foldCase(s).replace(/\s+/g, "");

/** Every string and name stored in the file: the title, annotation text, link targets, form values. */
export async function storedStrings(input: Uint8Array): Promise<string[]> {
  const doc = await PDFDocument.load(bytes(input), { updateMetadata: false });
  const found: string[] = [];
  const stack: PDFObject[] = [];
  for (const [, obj] of doc.context.enumerateIndirectObjects()) stack.push(obj);
  while (stack.length) {
    const obj = stack.pop()!;
    if (obj instanceof PDFString || obj instanceof PDFHexString)
      found.push(obj.decodeText());
    else if (obj instanceof PDFName) found.push(obj.decodeText());
    else if (obj instanceof PDFDict) {
      for (const [, value] of obj.entries()) stack.push(value);
    } else if (obj instanceof PDFArray) stack.push(...obj.asArray());
    else if (obj instanceof PDFStream) stack.push(obj.dict);
  }
  // A link target may carry the literal percent-encoded.
  for (const text of [...found]) {
    try {
      const decoded = decodeURIComponent(text);
      if (decoded !== text) found.push(decoded);
    } catch {
      // not percent-encoded
    }
  }
  return found;
}

/**
 * The pages that have an annotation with an appearance stream. Its drawn text
 * is not page text and is not read here, so a file that has one cannot be
 * fully checked and fails.
 */
export async function annotationAppearances(
  input: Uint8Array
): Promise<number[]> {
  const doc = await PDFDocument.load(bytes(input), { updateMetadata: false });
  const found: number[] = [];
  doc.getPages().forEach((page, i) => {
    const annots = page.node.Annots();
    for (let k = 0; annots && k < annots.size(); k++) {
      const annot = annots.lookupMaybe(k, PDFDict);
      if (annot?.has(PDFName.of("AP")) && !found.includes(i + 1))
        found.push(i + 1);
    }
  });
  return found;
}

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
  let strings: string[];
  try {
    strings = await storedStrings(input);
    for (const page of await annotationAppearances(input))
      problems.push(`page ${page} has an annotation with an appearance stream`);
  } catch {
    return [...problems, "stored fields could not be read"];
  }
  const haystack = pages.map(compact);
  const fields = strings.map(compact);
  literals.forEach((literal, i) => {
    const needle = compact(literal);
    if (!needle) return;
    if (haystack.some((page) => page.includes(needle)))
      problems.push(`private list entry ${i + 1} matches`);
    else if (fields.some((field) => field.includes(needle)))
      problems.push(`private list entry ${i + 1} matches a stored field`);
  });
  return problems;
}

export interface CliResult {
  code: number;
  out: string[];
  err: string[];
}

/**
 * The command. Messages are fixed text and the output file's name: they never
 * carry a source path, a title, extracted text or a library's error message.
 */
export async function runCli(
  args: string[],
  env: Record<string, string | undefined>
): Promise<CliResult> {
  const out: string[] = [];
  const err: string[] = [];
  if (!args.length || args.length % 2) {
    err.push("usage: pdf-clean <in.pdf> <out.pdf> [<in.pdf> <out.pdf> ...]");
    return { code: 2, out, err };
  }
  let literals: string[];
  try {
    literals = readPrivateList(env.PREFLIGHT_PRIVATE_LIST);
  } catch (error) {
    err.push(`preflight: ${(error as Error).message}`);
    return { code: 1, out, err };
  }
  const files: {
    label: string;
    to: string;
    problems: string[];
    cleaned?: Uint8Array;
    written?: boolean;
  }[] = [];
  for (let i = 0; i < args.length; i += 2) {
    const [from, to] = [args[i], args[i + 1]];
    const problems: string[] = [];
    let source: Buffer | undefined;
    try {
      source = readFileSync(from);
    } catch {
      problems.push("the source cannot be read");
    }
    let cleaned: Uint8Array | undefined;
    if (source) {
      try {
        cleaned = await cleanPdf(source);
        problems.push(
          ...metadataProblems(await inspectPdf(cleaned)),
          ...(await preflight(cleaned, literals))
        );
      } catch {
        cleaned = undefined;
        problems.push("the file could not be cleaned and checked");
      }
    }
    files.push({ label: path.basename(to), to, problems, cleaned });
  }
  // Nothing is written unless every file passed; a file is reported as
  // passing only once it has been written.
  if (files.every((f) => !f.problems.length && f.cleaned))
    for (const file of files) {
      try {
        writeFileSync(file.to, file.cleaned as Uint8Array);
        file.written = true;
      } catch {
        file.problems.push("the output cannot be written");
        break;
      }
    }
  for (const file of files) {
    for (const problem of file.problems) err.push(`${file.label}: ${problem}`);
    const status = file.written
      ? "pass"
      : file.problems.length
        ? "fail"
        : "not written";
    out.push(`${file.label}: ${status}`);
  }
  if (!files.every((f) => f.written)) return { code: 1, out, err };
  return { code: 0, out, err };
}

if (require.main === module) {
  runCli(process.argv.slice(2), process.env).then(
    ({ code, out, err }) => {
      out.forEach((line) => console.log(line));
      err.forEach((line) => console.error(line));
      process.exit(code);
    },
    () => {
      console.error("pdf-clean failed");
      process.exit(1);
    }
  );
}
