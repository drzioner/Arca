// The original PDF of a payslip ("Mi nómina"), and anything attached to it later
// (1.22.0). Same rules as the debt documents (lib/debt-documents.ts): the file lives
// under the data dir (backing up /data backs it up), the name on disk is generated so
// nothing on the upload can reach outside the folder, and metadata only goes in
// payslip_files. Served behind authentication (GET /api/payslips/files/[id]) to the
// payslip's owner — or to the household when its owner shares the payslip. The screen
// warns that the file carries the employee's ID number (a Colombian desprendible prints
// the cédula beside the name); the app itself never reads it (src/lib/payslip-parser.ts).
import { unlink } from "fs/promises";
import path from "path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { payslipFiles } from "@/db/schema";
import { getPayslipDocumentsDir, isSafeUploadFilename } from "@/lib/data-dir";

/** The file types a payslip accepts (the PDF and its screenshots). */
export const PAYSLIP_FILE_TYPES: Record<string, { ext: string; mime: string }> = {
  "application/pdf": { ext: "pdf", mime: "application/pdf" },
  "image/png": { ext: "png", mime: "image/png" },
  "image/jpeg": { ext: "jpg", mime: "image/jpeg" },
  "image/webp": { ext: "webp", mime: "image/webp" },
};

export const MAX_PAYSLIP_FILE_BYTES = 10 * 1024 * 1024;

/** Checks the uploaded bytes start with the declared file type's magic header. */
export function matchesPayslipFileMagic(bytes: Uint8Array, mime: string): boolean {
  const starts = (signature: readonly number[], offset = 0) =>
    bytes.length >= offset + signature.length && signature.every((value, index) => bytes[offset + index] === value);
  switch (mime) {
    case "application/pdf":
      return starts([0x25, 0x50, 0x44, 0x46, 0x2d]); // %PDF-
    case "image/png":
      return starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case "image/jpeg":
      return starts([0xff, 0xd8, 0xff]);
    case "image/webp":
      return starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8); // RIFF....WEBP
    default:
      return false;
  }
}

/** True when the bytes are a PDF (the header is checked before pdf.js is invoked). */
export function isPdfFileMagic(bytes: Uint8Array): boolean {
  return matchesPayslipFileMagic(bytes, "application/pdf");
}

/** The authenticated URL that serves one file (and ?download=1 to save it). */
export function payslipFileUrl(id: number): string {
  return `/api/payslips/files/${id}`;
}

/** Content type from the stored file extension (never from client input). */
export function payslipFileContentType(filename: string): string | null {
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  return Object.values(PAYSLIP_FILE_TYPES).find((t) => t.ext === ext)?.mime ?? null;
}

/** A display name that is safe in headers and logs: no path, no control characters. */
export function sanitizePayslipFileName(name: string | null | undefined): string {
  const base = (name ?? "").split(/[\\/]/).pop() ?? "";
  const clean = base.replace(/[\u0000-\u001f\u007f]+/g, "").trim().slice(0, 200);
  return clean || "desprendible.pdf";
}

/** Absolute path of a stored file, or null when the filename is unsafe. */
export function payslipFilePath(filename: string): string | null {
  if (!isSafeUploadFilename(filename)) return null;
  const dir = getPayslipDocumentsDir();
  const full = path.resolve(dir, filename);
  return full.startsWith(path.resolve(dir) + path.sep) ? full : null;
}

/**
 * Removes every file attached to a payslip (the metadata rows go with its cascade).
 * Throws when a real unlink failure happens, so the caller keeps the payslip row
 * instead of dropping its metadata and orphaning the file.
 */
export async function removePayslipFiles(payslipId: number): Promise<void> {
  const rows = await db.select({ filename: payslipFiles.filename }).from(payslipFiles).where(eq(payslipFiles.payslipId, payslipId));
  let failures = 0;
  for (const row of rows) {
    const full = payslipFilePath(row.filename);
    if (!full) continue;
    try {
      await unlink(full);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        failures++;
        console.error("payslip file: could not remove file", { payslipId, filename: row.filename, error });
      }
    }
  }
  if (failures > 0) throw new Error("Could not remove every payslip file");
}
