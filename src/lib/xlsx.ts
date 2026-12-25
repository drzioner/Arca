// Minimal, dependency-free XLSX reader: a ZIP central-directory walk plus a small XML
// scanner for the workbook, shared strings and worksheet cells. It is deliberately
// limited to the text layer an export needs — no styles, formulas or drawings — and
// guards against zip bombs and oversized uploads before inflating anything.
//
// Pure JavaScript on purpose (Node's built-in zlib only), so it runs in the server
// bundle and in tests without a native module. Callers pass the XLSX bytes; the result
// is every worksheet's non-empty rows in workbook order, each row an array indexed by
// column (0 = A), cells as text.

import zlib from "node:zlib";

export const MAX_XLSX_BYTES = 10 * 1024 * 1024;
const MAX_UNCOMPRESSED_TOTAL = 64 * 1024 * 1024;
const MAX_UNCOMPRESSED_ENTRY = 32 * 1024 * 1024;
const MAX_ENTRIES = 2048;
const MAX_COMPRESSION_RATIO = 250;
const MAX_CELLS = 300_000;
const MAX_ROWS = 50_000;

export type XlsxErrorCode = "tooLarge" | "invalid" | "unsupported";

export class XlsxError extends Error {
  constructor(
    readonly code: XlsxErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "XlsxError";
  }
}

export interface XlsxSheet {
  name: string;
  /** Rows with at least one cell, in row order; missing cells are "". */
  rows: string[][];
}

export interface XlsxWorkbook {
  sheets: XlsxSheet[];
}

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
}

interface ZipArchive {
  buffer: Buffer;
  entries: Map<string, ZipEntry>;
}

function readZip(bytes: Uint8Array): ZipArchive {
  if (bytes.byteLength > MAX_XLSX_BYTES) throw new XlsxError("tooLarge", "XLSX file is too large");
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (buffer.length < 22 || buffer.readUInt32LE(0) !== 0x04034b50) {
    throw new XlsxError("invalid", "Not a ZIP/XLSX file");
  }

  // End of central directory: scan back from the end, tolerating a ZIP comment.
  const minPos = Math.max(0, buffer.length - 0xffff - 22);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= minPos; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50 && i + 22 + buffer.readUInt16LE(i + 20) === buffer.length) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new XlsxError("invalid", "Missing ZIP central directory");

  const diskNumber = buffer.readUInt16LE(eocd + 4);
  const cdDisk = buffer.readUInt16LE(eocd + 6);
  const entriesOnDisk = buffer.readUInt16LE(eocd + 8);
  const totalEntries = buffer.readUInt16LE(eocd + 10);
  if (diskNumber !== 0 || cdDisk !== 0 || entriesOnDisk !== totalEntries) {
    throw new XlsxError("unsupported", "Multi-disk ZIP files are not supported");
  }
  if (entriesOnDisk === 0xffff || totalEntries === 0xffff) {
    throw new XlsxError("unsupported", "ZIP64 files are not supported");
  }
  if (totalEntries > MAX_ENTRIES) throw new XlsxError("tooLarge", "Too many ZIP entries");
  const cdSize = buffer.readUInt32LE(eocd + 12);
  const cdOffset = buffer.readUInt32LE(eocd + 16);
  if (cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new XlsxError("unsupported", "ZIP64 files are not supported");
  }
  if (cdOffset + cdSize > eocd) throw new XlsxError("invalid", "Invalid ZIP central directory");

  const entries = new Map<string, ZipEntry>();
  let pos = cdOffset;
  let totalUncompressed = 0;
  for (let i = 0; i < totalEntries; i++) {
    if (pos + 46 > buffer.length || buffer.readUInt32LE(pos) !== 0x02014b50) {
      throw new XlsxError("invalid", "Invalid ZIP central directory entry");
    }
    const flags = buffer.readUInt16LE(pos + 8);
    const method = buffer.readUInt16LE(pos + 10);
    const compressedSize = buffer.readUInt32LE(pos + 20);
    const uncompressedSize = buffer.readUInt32LE(pos + 24);
    const nameLength = buffer.readUInt16LE(pos + 28);
    const extraLength = buffer.readUInt16LE(pos + 30);
    const commentLength = buffer.readUInt16LE(pos + 32);
    const localOffset = buffer.readUInt32LE(pos + 42);
    const next = pos + 46 + nameLength + extraLength + commentLength;
    if (next > buffer.length) throw new XlsxError("invalid", "Truncated ZIP central directory");
    if (flags & 0x1) throw new XlsxError("invalid", "Encrypted ZIP entries are not supported");
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) {
      throw new XlsxError("unsupported", "ZIP64 entries are not supported");
    }
    const name = buffer.subarray(pos + 46, pos + 46 + nameLength).toString("utf8");
    if (uncompressedSize > MAX_UNCOMPRESSED_ENTRY) {
      throw new XlsxError("tooLarge", "A ZIP entry expands beyond the size limit");
    }
    if (compressedSize > buffer.length) throw new XlsxError("invalid", "Invalid ZIP entry size");
    if (uncompressedSize > 0 && (compressedSize === 0 || uncompressedSize / compressedSize > MAX_COMPRESSION_RATIO)) {
      throw new XlsxError("tooLarge", "Suspicious ZIP compression ratio");
    }
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_UNCOMPRESSED_TOTAL) {
      throw new XlsxError("tooLarge", "The ZIP expands beyond the size limit");
    }
    entries.set(name, { name, method, compressedSize, uncompressedSize, localOffset });
    pos = next;
  }
  return { buffer, entries };
}

function readZipEntry(archive: ZipArchive, name: string): string | null {
  const entry = archive.entries.get(name);
  if (!entry) return null;
  const { buffer } = archive;
  const offset = entry.localOffset;
  if (offset + 30 > buffer.length || buffer.readUInt32LE(offset) !== 0x04034b50) {
    throw new XlsxError("invalid", "Invalid ZIP local header");
  }
  if (entry.method !== 0 && entry.method !== 8) {
    throw new XlsxError("unsupported", "Unsupported ZIP compression method");
  }
  const nameLength = buffer.readUInt16LE(offset + 26);
  const extraLength = buffer.readUInt16LE(offset + 28);
  const start = offset + 30 + nameLength + extraLength;
  const end = start + entry.compressedSize;
  if (end > buffer.length) throw new XlsxError("invalid", "Truncated ZIP entry");
  const data = buffer.subarray(start, end);

  let output: Buffer;
  if (entry.method === 0) {
    output = data;
  } else {
    try {
      output = zlib.inflateRawSync(data, { maxOutputLength: Math.max(1, entry.uncompressedSize) });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE") {
        throw new XlsxError("tooLarge", "ZIP entry expands beyond its declared size");
      }
      throw new XlsxError("invalid", "Could not inflate ZIP entry");
    }
  }
  if (output.length !== entry.uncompressedSize) {
    throw new XlsxError("invalid", "ZIP entry size mismatch");
  }
  // Some writers (Bancolombia's export among them) prefix every element: <x:row>. The
  // reader works on local names, so the prefix is dropped from tags (never from text).
  return new TextDecoder("utf-8")
    .decode(output)
    .replace(/^\uFEFF/, "")
    .replace(/<(\/?)[A-Za-z_][\w.-]*:(?=[A-Za-z_])/g, "<$1");
}

function decodeXmlEntities(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (full, entity: string) => {
    switch (entity) {
      case "amp":
        return "&";
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "quot":
        return '"';
      case "apos":
        return "'";
      default:
        break;
    }
    const code = entity.startsWith("#x") || entity.startsWith("#X")
      ? Number.parseInt(entity.slice(2), 16)
      : Number.parseInt(entity.slice(1), 10);
    if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return full;
    try {
      return String.fromCodePoint(code);
    } catch {
      return full;
    }
  });
}

function parseAttrs(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(tag))) {
    attrs[match[1]] = decodeXmlEntities(match[2] ?? match[3] ?? "");
  }
  return attrs;
}

/** Text inside an <si>/<is> fragment: all <t> runs, ignoring phonetic <rPh>. */
function textOf(fragment: string): string {
  const cleaned = fragment.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "");
  let text = "";
  const re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(cleaned))) text += decodeXmlEntities(match[1]);
  return text;
}

function parseSharedStrings(xml: string | null): string[] {
  if (!xml) return [];
  const strings: string[] = [];
  const re = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(xml))) strings.push(textOf(match[1]));
  return strings;
}

function normalizeZipPath(baseDir: string, target: string): string {
  const raw = target.replace(/\\/g, "/");
  const joined = raw.startsWith("/") ? raw.slice(1) : `${baseDir}/${raw}`;
  const parts: string[] = [];
  for (const part of joined.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
}

function columnIndex(letters: string): number {
  let value = 0;
  for (const ch of letters.toUpperCase()) {
    const code = ch.charCodeAt(0);
    if (code < 65 || code > 90) continue;
    value = value * 26 + (code - 64);
  }
  return value - 1;
}

function cellValue(inner: string, type: string | undefined, shared: string[]): string {
  const inline = /<is\b[^>]*>([\s\S]*?)<\/is>/i.exec(inner);
  if (type === "inlineStr" || (type == null && inline)) return textOf(inline ? inline[1] : inner);
  const value = /<v\b[^>]*>([\s\S]*?)<\/v>/i.exec(inner)?.[1];
  if (value == null) return "";
  const decoded = decodeXmlEntities(value);
  if (type === "s") {
    const index = Number.parseInt(decoded.trim(), 10);
    return Number.isInteger(index) ? shared[index] ?? "" : "";
  }
  if (type === "b") return decoded.trim() === "1" ? "TRUE" : "FALSE";
  return decoded;
}

function parseSheetXml(xml: string, shared: string[]): string[][] {
  const rowsByNumber = new Map<number, string[]>();
  const rowRe = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
  let rowMatch: RegExpExecArray | null;
  let nextRow = 1;
  let cellCount = 0;
  let lastRow = 0;
  while ((rowMatch = rowRe.exec(xml))) {
    const attrs = parseAttrs(rowMatch[1]);
    const parsedRow = attrs.r ? Number.parseInt(attrs.r, 10) : nextRow;
    const rowNumber = Number.isInteger(parsedRow) && parsedRow >= 1 && parsedRow <= MAX_ROWS ? parsedRow : nextRow;
    if (rowNumber > MAX_ROWS) throw new XlsxError("tooLarge", "Worksheet has too many rows");
    nextRow = rowNumber + 1;
    if (rowNumber <= lastRow) continue;
    lastRow = rowNumber;
    const inner = rowMatch[2] ?? "";
    const cells: string[] = [];
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cellMatch: RegExpExecArray | null;
    let nextColumn = 0;
    while ((cellMatch = cellRe.exec(inner))) {
      const cellAttrs = parseAttrs(cellMatch[1]);
      const letters = cellAttrs.r?.match(/^([A-Za-z]+)/)?.[1];
      const column = letters != null ? columnIndex(letters) : nextColumn;
      nextColumn = column + 1;
      cellCount++;
      if (cellCount > MAX_CELLS) throw new XlsxError("tooLarge", "Worksheet has too many cells");
      const value = cellValue(cellMatch[2] ?? "", cellAttrs.t, shared);
      if (value !== "") {
        while (cells.length < column) cells.push("");
        cells[column] = value;
      }
    }
    if (cells.length > 0) rowsByNumber.set(rowNumber, cells);
  }
  return [...rowsByNumber.keys()].sort((a, b) => a - b).map((row) => rowsByNumber.get(row)!);
}

/** Read every worksheet of an XLSX file, in workbook order. */
export function readXlsxWorkbook(bytes: Uint8Array): XlsxWorkbook {
  const archive = readZip(bytes);
  const workbookXml = readZipEntry(archive, "xl/workbook.xml");
  if (!workbookXml) throw new XlsxError("invalid", "Missing xl/workbook.xml");

  const relsXml = readZipEntry(archive, "xl/_rels/workbook.xml.rels");
  const rels = new Map<string, { target: string; type: string }>();
  if (relsXml) {
    const re = /<Relationship\b[^>]*>/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(relsXml))) {
      const attrs = parseAttrs(match[0]);
      if (attrs.Id && attrs.Target) rels.set(attrs.Id, { target: attrs.Target, type: attrs.Type ?? "" });
    }
  }

  const sheetDefs: { name: string; path: string }[] = [];
  const sheetRe = /<sheet\b[^>]*>/g;
  let sheetMatch: RegExpExecArray | null;
  while ((sheetMatch = sheetRe.exec(workbookXml))) {
    const attrs = parseAttrs(sheetMatch[0]);
    if (!attrs.name) continue;
    const relId = attrs["r:id"] ?? attrs.id;
    const rel = relId ? rels.get(relId) : undefined;
    const fallback = attrs.sheetId ? `xl/worksheets/sheet${attrs.sheetId}.xml` : null;
    const path = rel ? normalizeZipPath("xl", rel.target) : fallback;
    if (path && archive.entries.has(path)) sheetDefs.push({ name: attrs.name, path });
  }
  if (sheetDefs.length === 0) {
    const fallbackPaths = [...archive.entries.keys()]
      .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name))
      .sort((a, b) => Number(a.match(/(\d+)\.xml$/)![1]) - Number(b.match(/(\d+)\.xml$/)![1]));
    for (const path of fallbackPaths) {
      const name = path.match(/sheet(\d+)\.xml$/)![1];
      sheetDefs.push({ name: `Sheet${name}`, path });
    }
  }
  if (sheetDefs.length === 0) throw new XlsxError("invalid", "Workbook has no worksheets");

  const sharedRel = [...rels.values()].find((rel) => rel.type.endsWith("/sharedStrings"));
  const sharedPath = sharedRel ? normalizeZipPath("xl", sharedRel.target) : "xl/sharedStrings.xml";
  const shared = parseSharedStrings(readZipEntry(archive, sharedPath));

  const sheets: XlsxSheet[] = [];
  for (const def of sheetDefs) {
    const xml = readZipEntry(archive, def.path);
    if (xml == null) continue;
    sheets.push({ name: def.name, rows: parseSheetXml(xml, shared) });
  }
  if (sheets.length === 0) throw new XlsxError("invalid", "Workbook has no readable worksheets");
  return { sheets };
}
