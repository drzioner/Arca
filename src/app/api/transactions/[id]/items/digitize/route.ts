import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { transactions } from "@/db/schema";
import { requireAuth } from "@/lib/auth";
import { digitizeReceipt } from "@/lib/receipt-digitize";

const CLIENT_ERRORS = new Set(["notConfigured", "pdfNotSupportedYet", "badType"]);

function parseId(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAuth();
  if (denied) return denied;

  const { id } = await params;
  const transactionId = parseId(id);
  if (transactionId === null) return NextResponse.json({ error: "Invalid id" }, { status: 400 });

  const [tx] = await db
    .select({ receiptUrl: transactions.receiptUrl, amount: transactions.amount })
    .from(transactions)
    .where(eq(transactions.id, transactionId))
    .limit(1);
  if (!tx || !tx.receiptUrl) return NextResponse.json({ error: "Transaction not found" }, { status: 404 });
  if (/\.pdf(\?|$)/i.test(tx.receiptUrl)) {
    return NextResponse.json({ error: "pdfNotSupportedYet" }, { status: 400 });
  }

  const result = await digitizeReceipt({ receiptUrl: tx.receiptUrl, txAmount: tx.amount });
  if (!result.ok) {
    if (CLIENT_ERRORS.has(result.error)) {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }
    if (result.error === "receiptMissing") {
      return NextResponse.json({ error: result.error }, { status: 404 });
    }
    return NextResponse.json(
      { error: result.error, ...(result.model ? { model: result.model } : {}) },
      { status: 502 },
    );
  }

  return NextResponse.json({
    chain: result.chain,
    declaredTotal: result.declaredTotal,
    expectedTotal: result.expectedTotal,
    itemsSum: result.itemsSum,
    diff: result.diff,
    sumMatches: result.sumMatches,
    ocrModel: result.ocrModel,
    cleanupUsed: result.cleanupUsed,
    items: result.items,
  });
}
