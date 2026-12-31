// Dedicated slot for the official DIAN electronic invoice PDF, kept independently of
// the receipt photo (transactions.receipt_url) and its QR-extracted invoice metadata.

import { NextRequest, NextResponse } from "next/server";
import { writeFile } from "fs/promises";
import path from "path";
import { db } from "@/db";
import { transactions } from "@/db/schema";
import { eq } from "drizzle-orm";
import { requireAuth } from "@/lib/auth";
import { getReceiptsDir, migrateLegacyReceipts } from "@/lib/data-dir";
import { isPdfReceiptUrl, resolveReceiptAttachments } from "@/lib/receipt-attachments";
import { matchesMagicBytes, removeReceiptFile } from "@/lib/receipt-files";
import { RECEIPT_META_COLUMNS } from "@/lib/receipt-meta";

const MAX_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB

function parseTransactionId(raw: FormDataEntryValue | null): number | null {
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : null;
}

export async function POST(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;

  const formData = await req.formData();
  const file = formData.get("file") as File | null;
  const transactionId = parseTransactionId(formData.get("transactionId"));

  if (!file) return NextResponse.json({ error: "No file" }, { status: 400 });
  if (transactionId === null) {
    return NextResponse.json({ error: "Missing or invalid transactionId" }, { status: 400 });
  }
  if (file.type !== "application/pdf") {
    return NextResponse.json({ error: "Only PDF is allowed" }, { status: 400 });
  }
  if (file.size > MAX_SIZE_BYTES) {
    return NextResponse.json({ error: "File is too large (max 10 MB)" }, { status: 400 });
  }

  const [existing] = await db
    .select({ receiptUrl: transactions.receiptUrl, receiptPdfUrl: transactions.receiptPdfUrl })
    .from(transactions)
    .where(eq(transactions.id, transactionId));
  if (!existing) return NextResponse.json({ error: "Transaction not found" }, { status: 404 });

  const buffer = Buffer.from(await file.arrayBuffer());
  if (!matchesMagicBytes(buffer, "application/pdf")) {
    return NextResponse.json({ error: "File content does not match its type" }, { status: 400 });
  }

  migrateLegacyReceipts();
  const receiptsDir = getReceiptsDir();
  const filename = `${Date.now()}-${transactionId}-dian.pdf`;
  await writeFile(/*turbopackIgnore: true*/ path.join(receiptsDir, filename), buffer);

  // Replace the previous DIAN PDF, or migrate a legacy PDF stored in receipt_url. A
  // receipt photo in receipt_url is never touched (nor are its QR metadata fields).
  const legacyPdfUrl = !existing.receiptPdfUrl && isPdfReceiptUrl(existing.receiptUrl) ? existing.receiptUrl : null;
  const previousPdfUrl = existing.receiptPdfUrl ?? legacyPdfUrl;
  await removeReceiptFile(previousPdfUrl, receiptsDir);

  const receiptPdfUrl = `/uploads/receipts/${filename}`;
  await db
    .update(transactions)
    .set({
      receiptPdfUrl,
      ...(legacyPdfUrl ? { receiptUrl: null } : {}),
    })
    .where(eq(transactions.id, transactionId));

  return NextResponse.json({ receiptPdfUrl, ...(legacyPdfUrl ? { receiptUrl: null } : {}) }, { status: 201 });
}

export async function DELETE(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;

  const transactionId = Number(new URL(req.url).searchParams.get("transactionId"));
  if (!Number.isInteger(transactionId) || transactionId <= 0) {
    return NextResponse.json({ error: "Missing or invalid transactionId" }, { status: 400 });
  }

  const [existing] = await db
    .select({ receiptUrl: transactions.receiptUrl, receiptPdfUrl: transactions.receiptPdfUrl })
    .from(transactions)
    .where(eq(transactions.id, transactionId));
  if (!existing) return NextResponse.json({ error: "Transaction not found" }, { status: 404 });

  migrateLegacyReceipts();
  await removeReceiptFile(existing.receiptPdfUrl, getReceiptsDir());

  // Keep the photo and its metadata. Clear metadata only when no attachment remains.
  const { hasImage, hasPdf } = resolveReceiptAttachments(existing.receiptUrl, null);
  const metaPatch = hasImage || hasPdf ? {} : { receiptDeclaredTax: null, ...RECEIPT_META_COLUMNS };
  await db
    .update(transactions)
    .set({ receiptPdfUrl: null, ...metaPatch })
    .where(eq(transactions.id, transactionId));

  return NextResponse.json({ ok: true });
}
