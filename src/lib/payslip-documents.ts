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

/** Removes every file attached to a payslip (the metadata rows go with its cascade). */
export async function removePayslipFiles(payslipId: number): Promise<void> {
  const rows = await db.select({ filename: payslipFiles.filename }).from(payslipFiles).where(eq(payslipFiles.payslipId, payslipId));
  for (const row of rows) {
    const full = payslipFilePath(row.filename);
    if (!full) continue;
    try {
      await unlink(full);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        console.error("payslip file: could not remove file", { payslipId, filename: row.filename, error });
      }
    }
  }
}
