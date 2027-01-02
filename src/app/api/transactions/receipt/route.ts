import { NextRequest, NextResponse } from "next/server";
import { writeFile } from "fs/promises";
import path from "path";
import { db } from "@/db";
import { transactions } from "@/db/schema";
import { eq } from "drizzle-orm";
import { requireAuth } from "@/lib/auth";
import { invalidateReceiptOcrJob } from "@/lib/receipt-ocr-jobs";
import { getReceiptsDir, migrateLegacyReceipts, receiptFilenameFromUrl } from "@/lib/data-dir";
import { isPdfReceiptUrl } from "@/lib/receipt-attachments";
import { matchesMagicBytes, removeReceiptFile } from "@/lib/receipt-files";
import { RECEIPT_META_COLUMNS } from "@/lib/receipt-meta";

export { matchesMagicBytes };

// Receipt photos live in the persisted data dir (see src/lib/data-dir.ts) and are served
// behind authentication by src/app/uploads/receipts/[filename]/route.ts at the same
// /uploads/receipts/<file> URL that transactions.receipt_url has always stored.
// PDFs are still accepted here for backwards compatibility with rows uploaded before
// the dedicated /api/transactions/receipt-pdf slot existed.
const ALLOWED_TYPES = ["image/png", "image/jpeg", "image/webp", "application/pdf"];
const MAX_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB
// The extension comes from the validated MIME type, never from the client's filename.
const EXTENSION_FOR_TYPE: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "application/pdf": "pdf",
};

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

  const [existing] = await db
    .select({ receiptUrl: transactions.receiptUrl, receiptPdfUrl: transactions.receiptPdfUrl })
    .from(transactions)
    .where(eq(transactions.id, transactionId));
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

  // A photo replacing a legacy PDF in receipt_url keeps that PDF as the dedicated DIAN
  // attachment instead of destroying it, so the owner can attach both to one transaction.
  const preservedPdfUrl =
    file.type !== "application/pdf" && isPdfReceiptUrl(existing.receiptUrl) && !existing.receiptPdfUrl
      ? existing.receiptUrl
      : null;

  // Replace: remove the old file once the new one is safely written, unless it was kept.
  const oldFilename = receiptFilenameFromUrl(existing.receiptUrl);
  if (oldFilename && oldFilename !== filename && !preservedPdfUrl) {
    await removeReceiptFile(existing.receiptUrl, receiptsDir);
  }

  const receiptUrl = `/uploads/receipts/${filename}`;
  // A new receipt invalidates the declared tax and every metadata field of the old one,
  // unless a legacy PDF in receipt_url was preserved: those values belong to the PDF,
  // which is still attached.
  await db
    .update(transactions)
    .set({
      receiptUrl,
      ...(preservedPdfUrl
        ? { receiptPdfUrl: preservedPdfUrl }
        : { receiptDeclaredTax: null, ...RECEIPT_META_COLUMNS }),
    })
    .where(eq(transactions.id, transactionId));

  // Replace/rotate: any tracked OCR job for the previous photo is stale now, running or
  // not; its outcome can never be shown for the new photo.
  invalidateReceiptOcrJob(transactionId);

  return NextResponse.json(
    { receiptUrl, ...(preservedPdfUrl ? { receiptPdfUrl: preservedPdfUrl } : {}) },
    { status: 201 },
  );
}

export async function DELETE(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;

  const { transactionId } = await req.json() as { transactionId: number };
  if (!Number.isInteger(transactionId) || transactionId <= 0) {
    return NextResponse.json({ error: "Missing or invalid transactionId" }, { status: 400 });
  }

  const [existing] = await db
    .select({ receiptUrl: transactions.receiptUrl, receiptPdfUrl: transactions.receiptPdfUrl })
    .from(transactions)
    .where(eq(transactions.id, transactionId));
  if (!existing) return NextResponse.json({ error: "Transaction not found" }, { status: 404 });

  migrateLegacyReceipts();
  await removeReceiptFile(existing.receiptUrl, getReceiptsDir());

  // Only clear the invoice metadata when neither the photo nor a dedicated DIAN PDF remains.
  const metaPatch = existing.receiptPdfUrl
    ? {}
    : { receiptDeclaredTax: null, ...RECEIPT_META_COLUMNS };
  await db
    .update(transactions)
    .set({ receiptUrl: null, ...metaPatch })
    .where(eq(transactions.id, transactionId));

  // The photo is gone: any tracked OCR job for it is stale, running or not.
  invalidateReceiptOcrJob(transactionId);
  return NextResponse.json({ ok: true });
}
