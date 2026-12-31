import { unlink } from "node:fs/promises";
import path from "node:path";
import { receiptFilenameFromUrl } from "@/lib/data-dir";

/** Checks the uploaded bytes start with the declared file type's magic header. */
export function matchesMagicBytes(bytes: Uint8Array, mimeType: string): boolean {
  const starts = (signature: readonly number[], offset = 0) =>
    bytes.length >= offset + signature.length && signature.every((value, index) => bytes[offset + index] === value);
  switch (mimeType) {
    case "image/png":
      return starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case "image/jpeg":
      return starts([0xff, 0xd8, 0xff]);
    case "image/webp":
      return starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8);
    case "application/pdf":
      return starts([0x25, 0x50, 0x44, 0x46, 0x2d]); // %PDF-
    default:
      return false;
  }
}

/** Resolves a stored "/uploads/receipts/<file>" URL to a path inside receiptsDir. */
export function receiptFilePath(url: string | null | undefined, receiptsDir: string): string | null {
  const filename = receiptFilenameFromUrl(url);
  if (!filename) return null;
  const dir = path.resolve(receiptsDir);
  const filePath = path.resolve(dir, filename);
  return filePath.startsWith(`${dir}${path.sep}`) ? filePath : null;
}

/** Deletes a receipt file only when it is a bare filename inside receiptsDir; ENOENT is fine. */
export async function removeReceiptFile(url: string | null | undefined, receiptsDir: string): Promise<void> {
  const filePath = receiptFilePath(url, receiptsDir);
  if (!filePath) return;
  try {
    await unlink(/*turbopackIgnore: true*/ filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}
