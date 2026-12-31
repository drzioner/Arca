import { NextRequest, NextResponse } from "next/server";
import { writeFile, unlink } from "fs/promises";
import path from "path";
import { db } from "@/db";
import { transactions } from "@/db/schema";
import { eq } from "drizzle-orm";
import { requireAuth } from "@/lib/auth";
import { invalidateReceiptOcrJob } from "@/lib/receipt-ocr-jobs";
import { getReceiptsDir, migrateLegacyReceipts, receiptFilenameFromUrl } from "@/lib/data-dir";
import { RECEIPT_META_COLUMNS } from "@/lib/receipt-meta";

// Receipt photos live in the persisted data dir (see src/lib/data-dir.ts) and are served
// behind authentication by src/app/uploads/receipts/[filename]/route.ts at the same
// /uploads/receipts/<file> URL that transactions.receipt_url has always stored.
const ALLOWED_TYPES = ["image/png", "image/jpeg", "image/webp", "application/pdf"];
const MAX_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB
// The extension comes from the validated MIME type, never from the client's filename.
const EXTENSION_FOR_TYPE: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "application/pdf": "pdf",
};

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

export async function POST(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;

  const formData = await req.formData();
  const file = formData.get("file") as File | null;
  const transactionId = Number(formData.get("transactionId"));

  if (!file) return NextResponse.json({ error: "No file" }, { status: 400 });
  if (!Number.isInteger(transactionId) || transactionId <= 0) {
    return NextResponse.json({ error: "Missing or invalid transactionId" }, { status: 400 });
  }
  if (!ALLOWED_TYPES.includes(file.type)) {
    return NextResponse.json({ error: "Only PNG, JPG, WEBP, and PDF are allowed" }, { status: 400 });
  }
  if (file.size > MAX_SIZE_BYTES) {
    return NextResponse.json({ error: "File is too large (max 10 MB)" }, { status: 400 });
  }

  const [existing] = await db.select({ receiptUrl: transactions.receiptUrl }).from(transactions).where(eq(transactions.id, transactionId));
  if (!existing) return NextResponse.json({ error: "Transaction not found" }, { status: 404 });

  migrateLegacyReceipts();
  const receiptsDir = getReceiptsDir();

  const ext = EXTENSION_FOR_TYPE[file.type] ?? "jpg";
  const filename = `${Date.now()}-${transactionId}.${ext}`;
  const filepath = path.join(receiptsDir, filename);
  const buffer = Buffer.from(await file.arrayBuffer());
  if (!matchesMagicBytes(buffer, file.type)) {
    return NextResponse.json({ error: "File content does not match its type" }, { status: 400 });
  }
  await writeFile(/*turbopackIgnore: true*/ filepath, buffer);

  // Replace: remove the old file once the new one is safely written.
  const oldFilename = receiptFilenameFromUrl(existing.receiptUrl);
  if (oldFilename && oldFilename !== filename) {
    try { await unlink(/*turbopackIgnore: true*/ path.join(receiptsDir, oldFilename)); } catch { /* already gone */ }
  }

  const receiptUrl = `/uploads/receipts/${filename}`;
  // A new receipt invalidates the declared tax and every metadata field of the old one.
  await db
    .update(transactions)
    .set({ receiptUrl, receiptDeclaredTax: null, ...RECEIPT_META_COLUMNS })
    .where(eq(transactions.id, transactionId));

  // Replace/rotate: any tracked OCR job for the previous photo is stale now, running or
  // not; its outcome can never be shown for the new photo.
  invalidateReceiptOcrJob(transactionId);

  return NextResponse.json({ receiptUrl }, { status: 201 });
}

export async function DELETE(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;

  const { transactionId } = await req.json() as { transactionId: number };
  if (!Number.isInteger(transactionId) || transactionId <= 0) {
    return NextResponse.json({ error: "Missing or invalid transactionId" }, { status: 400 });
  }

  const [existing] = await db.select({ receiptUrl: transactions.receiptUrl }).from(transactions).where(eq(transactions.id, transactionId));
  if (!existing) return NextResponse.json({ error: "Transaction not found" }, { status: 404 });

  migrateLegacyReceipts();
  const filename = receiptFilenameFromUrl(existing.receiptUrl);
  if (filename) {
    try { await unlink(/*turbopackIgnore: true*/ path.join(getReceiptsDir(), filename)); } catch { /* already gone */ }
  }

  // The photo is gone, and with it the declared tax and invoice metadata.
  await db
    .update(transactions)
    .set({ receiptUrl: null, receiptDeclaredTax: null, ...RECEIPT_META_COLUMNS })
    .where(eq(transactions.id, transactionId));

  // The photo is gone: any tracked OCR job for it is stale, running or not.
  invalidateReceiptOcrJob(transactionId);
  return NextResponse.json({ ok: true });
}
