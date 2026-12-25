import { unlink } from "fs/promises";
import path from "path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { debtDocuments } from "@/db/schema";
import { getDebtDocumentsDir, isSafeUploadFilename } from "@/lib/data-dir";

/** The document types a debt accepts (contracts and statements are PDFs; the rest images). */
export const DEBT_DOCUMENT_TYPES: Record<string, { ext: string; mime: string }> = {
  "application/pdf": { ext: "pdf", mime: "application/pdf" },
  "image/png": { ext: "png", mime: "image/png" },
  "image/jpeg": { ext: "jpg", mime: "image/jpeg" },
  "image/webp": { ext: "webp", mime: "image/webp" },
};

export const MAX_DEBT_DOCUMENT_BYTES = 10 * 1024 * 1024;

/** The authenticated URL that serves one document (and ?download=1 to save it). */
export function debtDocumentUrl(id: number): string {
  return `/api/debts/documents/${id}`;
}

/** Content type from the stored file extension (never from client input). */
export function debtDocumentContentType(filename: string): string | null {
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  return Object.values(DEBT_DOCUMENT_TYPES).find((t) => t.ext === ext)?.mime ?? null;
}

/** A display name that is safe in headers and logs: no path, no control characters. */
export function sanitizeDocumentName(name: string | null | undefined): string {
  const base = (name ?? "").split(/[\\/]/).pop() ?? "";
  const clean = base.replace(/[\u0000-\u001f\u007f]+/g, "").trim().slice(0, 200);
  return clean || "documento";
}

/** Absolute path of a stored document, or null when the filename is unsafe. */
export function debtDocumentPath(filename: string): string | null {
  if (!isSafeUploadFilename(filename)) return null;
  const dir = getDebtDocumentsDir();
  const full = path.resolve(dir, filename);
  return full.startsWith(path.resolve(dir) + path.sep) ? full : null;
}

/** Removes every file attached to a debt (the metadata rows go with the debt's cascade). */
export async function removeDebtDocumentFiles(debtId: number): Promise<void> {
  const rows = await db.select({ filename: debtDocuments.filename }).from(debtDocuments).where(eq(debtDocuments.debtId, debtId));
  for (const row of rows) {
    const full = debtDocumentPath(row.filename);
    if (!full) continue;
    try {
      await unlink(full);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        console.error("debt document: could not remove file", { debtId, filename: row.filename, error });
      }
    }
  }
}
