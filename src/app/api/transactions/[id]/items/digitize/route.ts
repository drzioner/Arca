import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { merchants, transactions } from "@/db/schema";
import { requireAuth } from "@/lib/auth";
import { digitizeReceipt } from "@/lib/receipt-digitize";
import {
  beginSyncReceiptOcrJob,
  clearReceiptOcrJob,
  finishSyncReceiptOcrJob,
  getActiveReceiptOcrTransactionId,
  getReceiptOcrJob,
  ReceiptOcrControlledError,
  startReceiptOcrJob,
  type ReceiptOcrJob,
} from "@/lib/receipt-ocr-jobs";

const CLIENT_ERRORS = new Set(["notConfigured", "pdfNotSupportedYet", "badType"]);

function parseId(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function jobPayload(job: ReceiptOcrJob) {
  const elapsedMs = (job.finishedAt ?? Date.now()) - job.startedAt;
  return {
    status: job.state,
    startedAt: job.startedAt,
    elapsedMs,
    finishedAt: job.finishedAt,
    ...(job.result !== undefined ? { result: job.result } : {}),
    ...(job.error ? { error: job.error } : {}),
    ...(job.model ? { model: job.model } : {}),
  };
}

async function loadTransaction(transactionId: number) {
  const [tx] = await db
    .select({
      receiptUrl: transactions.receiptUrl,
      amount: transactions.amount,
      description: transactions.description,
      txMerchant: merchants.name,
    })
    .from(transactions)
    .leftJoin(merchants, eq(transactions.merchantId, merchants.id))
    .where(eq(transactions.id, transactionId))
    .limit(1);
  return tx ?? null;
}

function digitizePayload(result: Awaited<ReturnType<typeof digitizeReceipt>> & { ok: true }) {
  return {
    chain: result.chain,
    declaredTotal: result.declaredTotal,
    declaredTax: result.declaredTax,
    expectedTotal: result.expectedTotal,
    itemsSum: result.itemsSum,
    diff: result.diff,
    sumMatches: result.sumMatches,
    ocrModel: result.ocrModel,
    cleanupUsed: result.cleanupUsed,
    cleanupSource: result.cleanupSource,
    mismatch: result.mismatch,
    items: result.items,
  };
}

/** Poll endpoint: the state of this transaction's background OCR job. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAuth();
  if (denied) return denied;

  const { id } = await params;
  const transactionId = parseId(id);
  if (transactionId === null) return NextResponse.json({ error: "Invalid id" }, { status: 400 });

  const tx = await loadTransaction(transactionId);
  const job = getReceiptOcrJob(transactionId, tx?.receiptUrl ?? null);
  if (!job) {
    const busy = getActiveReceiptOcrTransactionId();
    return NextResponse.json({
      status: "idle",
      ...(busy != null ? { busyTransactionId: busy } : {}),
    });
  }
  // A running job whose photo was replaced, rotated or removed is abandoned: the new
  // photo has no job, though the GPU stays busy until the old run settles.
  if (job.invalidated) {
    return NextResponse.json({
      status: "idle",
      busyTransactionId: job.transactionId,
    });
  }
  return NextResponse.json(jobPayload(job));
}

/** Forget a finished job (its draft was saved or discarded). Running jobs stay. */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAuth();
  if (denied) return denied;

  const { id } = await params;
  const transactionId = parseId(id);
  if (transactionId === null) return NextResponse.json({ error: "Invalid id" }, { status: 400 });

  if (!clearReceiptOcrJob(transactionId)) {
    return NextResponse.json({ error: "ocrRunning" }, { status: 409 });
  }
  return NextResponse.json({ ok: true });
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAuth();
  if (denied) return denied;

  const { id } = await params;
  const transactionId = parseId(id);
  if (transactionId === null) return NextResponse.json({ error: "Invalid id" }, { status: 400 });

  const tx = await loadTransaction(transactionId);
  if (!tx || !tx.receiptUrl) return NextResponse.json({ error: "Transaction not found" }, { status: 404 });
  if (/\.pdf(\?|$)/i.test(tx.receiptUrl)) {
    return NextResponse.json({ error: "pdfNotSupportedYet" }, { status: 400 });
  }

  // One local vision model at a time (a 4 GB GPU runs OLLAMA_NUM_PARALLEL=1): a second
  // transaction is refused while one job is running.
  const activeId = getActiveReceiptOcrTransactionId();
  if (activeId != null && activeId !== transactionId) {
    return NextResponse.json({ error: "ocrBusy", activeTransactionId: activeId }, { status: 409 });
  }

  const input = {
    receiptUrl: tx.receiptUrl,
    txAmount: tx.amount,
    txMerchant: tx.txMerchant ?? null,
    txDescription: tx.description ?? null,
  };
  const isAsync = new URL(req.url).searchParams.get("async") === "1";

  if (isAsync) {
    const existing = getReceiptOcrJob(transactionId, tx.receiptUrl);
    if (existing?.state === "running" && !existing.invalidated) {
      return NextResponse.json(
        {
          status: "running",
          startedAt: existing.startedAt,
          elapsedMs: Date.now() - existing.startedAt,
        },
        { status: 202 },
      );
    }
    const started = startReceiptOcrJob(transactionId, tx.receiptUrl, async () => {
      const result = await digitizeReceipt(input);
      if (!result.ok) throw new ReceiptOcrControlledError(result.error, result.model);
      return digitizePayload(result);
    });
    if (!started.started) {
      return NextResponse.json({ error: "ocrBusy", activeTransactionId: started.busyTransactionId }, { status: 409 });
    }
    return NextResponse.json({ status: "running", startedAt: started.job.startedAt }, { status: 202 });
  }

  // One local vision model at a time (a 4 GB GPU runs OLLAMA_NUM_PARALLEL=1): a second
  // transaction is refused while one job is running, and the sync flavor holds the same
  // slot so it can never double-run with another sync or async POST.
  const syncStarted = beginSyncReceiptOcrJob(transactionId, tx.receiptUrl);
  if (!syncStarted.started) {
    return NextResponse.json(
      { error: "ocrBusy", activeTransactionId: syncStarted.busyTransactionId },
      { status: 409 },
    );
  }
  try {
    const result = await digitizeReceipt(input);
    if (!result.ok) {
      finishSyncReceiptOcrJob(syncStarted.job, { error: result.error, model: result.model });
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

    const payload = digitizePayload(result);
    finishSyncReceiptOcrJob(syncStarted.job, { result: payload, model: result.ocrModel });
    return NextResponse.json(payload);
  } catch (err) {
    // digitizeReceipt is not expected to throw, but the GPU slot must not leak if it does.
    finishSyncReceiptOcrJob(syncStarted.job, { error: "ocrFailed" });
    throw err;
  }
}
