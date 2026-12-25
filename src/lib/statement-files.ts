// The original file of every imported statement (bank CSV/TXT, savings XLSX/PDF, card
// PDF, and each file of a multi-file import), kept exactly as uploaded (1.33.0). Same
// rules as the payslip originals (lib/payslip-documents.ts): the file lives under the
// data dir (backing up /data backs it up), the name on disk is generated so nothing on
// the upload can reach outside the folder, and metadata only goes in statement_files.
// Served behind authentication (GET /api/import/files/[id]) with a safe download name;
// deleting a file never touches the movements it added. Deduplicated by content hash
// (sha256): importing the same file twice keeps one original.
import { createHash, randomBytes } from "crypto";
import { unlink, writeFile } from "fs/promises";
import path from "path";
import { desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { banks, statementFiles } from "@/db/schema";
import { getStatementDocumentsDir, isSafeUploadFilename } from "@/lib/data-dir";
import { isValidISODate } from "@/lib/date-valid";
import { normalizeAccountNumber } from "@/lib/internal-transfers";
import type { ParsedRow } from "@/lib/bank-parsers";

/** The file types a statement original accepts (CSV/TXT export, PDF or XLSX statement). */
export const STATEMENT_FILE_TYPES: Record<string, { ext: string; mime: string }> = {
  pdf: { ext: "pdf", mime: "application/pdf" },
  xlsx: { ext: "xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
  csv: { ext: "csv", mime: "text/csv" },
  txt: { ext: "txt", mime: "text/plain" },
};

/** Same 10 MB ceiling as payslip originals and XLSX parsing. */
export const MAX_STATEMENT_FILE_BYTES = 10 * 1024 * 1024;

/** The allowed type for an uploaded file name by its extension, or null when unsupported. */
export function statementFileTypeForName(name: string | null | undefined): { ext: string; mime: string } | null {
  const ext = (name ?? "").split(".").pop()?.toLowerCase() ?? "";
  return STATEMENT_FILE_TYPES[ext] ?? null;
}

/** Checks the uploaded bytes start with the declared file type's magic header. */
export function matchesStatementFileMagic(bytes: Uint8Array, mime: string): boolean {
  const starts = (signature: readonly number[], offset = 0) =>
    bytes.length >= offset + signature.length && signature.every((value, index) => bytes[offset + index] === value);
  switch (mime) {
    case "application/pdf":
      return starts([0x25, 0x50, 0x44, 0x46, 0x2d]); // %PDF-
    case "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":
      return starts([0x50, 0x4b, 0x03, 0x04]); // ZIP
    case "text/csv":
    case "text/plain":
      return bytes.length > 0;
    default:
      return false;
  }
}

/** The authenticated URL that serves one original (?download=1 saves it). */
export function statementFileUrl(id: number): string {
  return `/api/import/files/${id}`;
}

/** Content type from the stored file extension (never from client input). */
export function statementFileContentType(filename: string): string | null {
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  return STATEMENT_FILE_TYPES[ext]?.mime ?? null;
}

/** A display name that is safe in headers and logs: no path, no control characters. */
export function sanitizeStatementFileName(name: string | null | undefined): string {
  const base = (name ?? "").split(/[\\/]/).pop() ?? "";
  const clean = base.replace(/[\u0000-\u001f\u007f]+/g, "").trim().slice(0, 200);
  return clean || "extracto.csv";
}

/** Absolute path of a stored file, or null when the filename is unsafe. */
export function statementFilePath(filename: string): string | null {
  if (!isSafeUploadFilename(filename)) return null;
  const dir = getStatementDocumentsDir();
  const full = path.resolve(dir, filename);
  return full.startsWith(path.resolve(dir) + path.sep) ? full : null;
}

export function statementContentHash(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Date range of the readable rows of a parsed import, null ends when none. */
export function periodOfRows(rows: Pick<ParsedRow, "date">[]): { from: string | null; to: string | null } {
  let from: string | null = null;
  let to: string | null = null;
  for (const row of rows) {
    if (!isValidISODate(row.date)) continue;
    if (!from || row.date < from) from = row.date;
    if (!to || row.date > to) to = row.date;
  }
  return { from, to };
}

/** The single account number a file's rows name, when there is exactly one. */
export function singleAccountOfRows(rows: Pick<ParsedRow, "account">[]): string | null {
  const accounts = [...new Set(rows.map((row) => normalizeAccountNumber(row.account)).filter((a): a is string => a != null))];
  return accounts.length === 1 ? accounts[0] : null;
}

export interface StatementFileInput {
  userId: number | null;
  /** The uploaded bytes, exactly as received. */
  bytes: Uint8Array;
  originalName: string;
  mimeType: string;
  bankId: number | null;
  /** Normalized account number the file belongs to, when known. */
  account: string | null;
  periodFrom: string | null;
  periodTo: string | null;
  /** How many movements this import added. */
  addedCount: number;
}

export interface StatementFileView {
  id: number;
  url: string;
  originalName: string;
  mimeType: string;
  size: number;
  /** Account display name (the bank's name) or its masked number; null when unknown. */
  account: string | null;
  periodFrom: string | null;
  periodTo: string | null;
  addedCount: number;
  /** When it was imported (UTC, SQLite datetime('now') format). */
  uploadedAt: string;
}

/**
 * Stores the original of a confirmed import. Size, type and magic header are checked
 * here too (never trusting an earlier step). The same content already stored (same
 * sha256) reuses its row: the movements it just added sum onto `added_count`, and the
 * account/period fill any gap — no second copy on disk. Returns null when the upload
 * is unusable (empty, too large, unsupported, bytes do not match the type).
 */
export async function saveStatementOriginal(input: StatementFileInput): Promise<{ id: number; duplicate: boolean } | null> {
  const bytes = input.bytes;
  if (bytes.length === 0 || bytes.length > MAX_STATEMENT_FILE_BYTES) return null;
  const originalName = sanitizeStatementFileName(input.originalName);
  const type = statementFileTypeForName(originalName) ?? statementFileTypeForName(input.originalName);
  if (!type) return null;
  if (!matchesStatementFileMagic(bytes, input.mimeType) && !matchesStatementFileMagic(bytes, type.mime)) return null;

  const sha256 = statementContentHash(bytes);
  const existing = await findByHash(sha256);
  if (existing) return { id: await mergeIntoExisting(existing, input), duplicate: true };

  // The name on disk is generated, never taken from the upload: no traversal is possible.
  const filename = `${Date.now()}-${randomBytes(8).toString("hex")}.${type.ext}`;
  const full = statementFilePath(filename);
  if (!full) return null;
  await writeFile(/*turbopackIgnore: true*/ full, bytes);

  try {
    const [row] = await db
      .insert(statementFiles)
      .values({
        userId: input.userId,
        bankId: input.bankId,
        account: input.account,
        filename,
        originalName,
        mimeType: type.mime,
        size: bytes.length,
        sha256,
        periodFrom: input.periodFrom,
        periodTo: input.periodTo,
        addedCount: input.addedCount,
      })
      .returning({ id: statementFiles.id });
    return { id: row.id, duplicate: false };
  } catch (error) {
    // The DB row is the source of truth: without it, the uploaded file must not remain.
    try {
      await unlink(full);
    } catch (cleanupError) {
      console.error("statement file: could not remove file after failed save", { filename, cleanupError });
    }
    // Another request stored the same content between the check and the insert.
    const raced = await findByHash(sha256);
    if (raced) return { id: await mergeIntoExisting(raced, input), duplicate: true };
    console.error("statement file: could not save row", { filename, error });
    return null;
  }
}

async function findByHash(sha256: string): Promise<{ id: number; bankId: number | null; account: string | null; periodFrom: string | null; periodTo: string | null } | null> {
  const rows = await db
    .select({
      id: statementFiles.id,
      bankId: statementFiles.bankId,
      account: statementFiles.account,
      periodFrom: statementFiles.periodFrom,
      periodTo: statementFiles.periodTo,
    })
    .from(statementFiles)
    .where(eq(statementFiles.sha256, sha256))
    .limit(1);
  return rows[0] ?? null;
}

async function mergeIntoExisting(
  existing: { id: number; bankId: number | null; account: string | null; periodFrom: string | null; periodTo: string | null },
  input: StatementFileInput,
): Promise<number> {
  await db
    .update(statementFiles)
    .set({
      addedCount: sql`${statementFiles.addedCount} + ${input.addedCount}`,
      bankId: existing.bankId ?? input.bankId,
      account: existing.account ?? input.account,
      periodFrom: existing.periodFrom ?? input.periodFrom,
      periodTo: existing.periodTo ?? input.periodTo,
    })
    .where(eq(statementFiles.id, existing.id));
  return existing.id;
}

/** Every kept original, newest first, with its account's display name resolved. */
export async function listStatementFiles(): Promise<StatementFileView[]> {
  const rows = await db
    .select({
      id: statementFiles.id,
      bankId: statementFiles.bankId,
      account: statementFiles.account,
      originalName: statementFiles.originalName,
      mimeType: statementFiles.mimeType,
      size: statementFiles.size,
      periodFrom: statementFiles.periodFrom,
      periodTo: statementFiles.periodTo,
      addedCount: statementFiles.addedCount,
      createdAt: statementFiles.createdAt,
    })
    .from(statementFiles)
    .orderBy(desc(statementFiles.createdAt), desc(statementFiles.id));
  const bankRows = await db.select({ id: banks.id, accountNumber: banks.accountNumber, displayName: banks.displayName }).from(banks);
  const byId = new Map(bankRows.map((b) => [b.id, b]));
  const byNumber = new Map(bankRows.filter((b) => b.accountNumber).map((b) => [b.accountNumber!, b]));
  return rows.map((row) => {
    const bank = (row.bankId != null ? byId.get(row.bankId) : undefined) ?? (row.account ? byNumber.get(row.account) : undefined);
    const name = bank?.displayName?.trim() || null;
    const number = row.account ?? bank?.accountNumber ?? null;
    const account = name ?? (number ? number : null);
    return {
      id: row.id,
      url: statementFileUrl(row.id),
      originalName: row.originalName,
      mimeType: row.mimeType,
      size: row.size,
      account,
      periodFrom: row.periodFrom,
      periodTo: row.periodTo,
      addedCount: row.addedCount,
      uploadedAt: row.createdAt,
    };
  });
}

/** One file's metadata plus its on-disk name, for serving. */
export async function getStatementFile(id: number): Promise<{ id: number; filename: string; originalName: string; mimeType: string } | null> {
  const rows = await db
    .select({ id: statementFiles.id, filename: statementFiles.filename, originalName: statementFiles.originalName, mimeType: statementFiles.mimeType })
    .from(statementFiles)
    .where(eq(statementFiles.id, id))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Removes one kept original: its bytes and its row only (the movements it added stay).
 * Owner only (the uploader), like the payslip originals. A failed unlink keeps the row
 * so the metadata is never orphaned. `"failed"` is a real unlink error.
 */
export async function deleteStatementFile(id: number, userId: number): Promise<"ok" | "notFound" | "failed"> {
  const rows = await db
    .select({ id: statementFiles.id, filename: statementFiles.filename })
    .from(statementFiles)
    .where(eq(statementFiles.id, id))
    .limit(1);
  const row = rows[0];
  if (!row) return "notFound";
  const owners = await db.select({ userId: statementFiles.userId }).from(statementFiles).where(eq(statementFiles.id, id)).limit(1);
  if (owners[0]?.userId != null && owners[0].userId !== userId) return "notFound";

  const full = statementFilePath(row.filename);
  if (full) {
    try {
      await unlink(full);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        console.error("statement file: delete failed", { id, error });
        return "failed";
      }
    }
  }
  await db.delete(statementFiles).where(eq(statementFiles.id, id));
  return "ok";
}
