import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { transactions } from "@/db/schema";
import { requireAuth } from "@/lib/auth";
import { buildReceiptMeta, validateReceiptMetaInput } from "@/lib/receipt-meta";
import { findDuplicateCufe } from "@/lib/receipt-meta-db";

function parseId(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** Persists DIAN QR metadata found client-side right after uploading or opening a photo. */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAuth();
  if (denied) return denied;

  const { id } = await params;
  const transactionId = parseId(id);
  if (transactionId === null) return NextResponse.json({ error: "Invalid id" }, { status: 400 });

  const [tx] = await db.select({ id: transactions.id }).from(transactions).where(eq(transactions.id, transactionId)).limit(1);
  if (!tx) return NextResponse.json({ error: "Transaction not found" }, { status: 404 });

  const body = await req.json().catch(() => null);
  const validated = validateReceiptMetaInput(body);
  if (!validated.ok) return NextResponse.json({ error: validated.error }, { status: 400 });
  if (!validated.cufe) return NextResponse.json({ error: "Invalid cufe" }, { status: 400 });

  await db.update(transactions).set(validated.columns).where(eq(transactions.id, transactionId));

  const duplicateOfTransactionId = findDuplicateCufe(validated.cufe, transactionId);
  return NextResponse.json({
    receiptMeta: buildReceiptMeta(validated.columns, duplicateOfTransactionId),
    duplicateOfTransactionId,
  });
}
