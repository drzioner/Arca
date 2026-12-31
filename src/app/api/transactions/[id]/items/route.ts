import { NextRequest, NextResponse } from "next/server";
import { asc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { merchants, productCatalog, receiptItems, transactions } from "@/db/schema";
import { requireAuth } from "@/lib/auth";
import { catalogScopeForEan, normalizeEan } from "@/lib/receipt-items-parser";
import { buildReceiptMeta, validateReceiptMetaInput, type ReceiptMetaColumns } from "@/lib/receipt-meta";
import { findDuplicateCufe } from "@/lib/receipt-meta-db";

const MAX_ITEMS = 300;

function parseId(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

type StoredItem = typeof receiptItems.$inferSelect;

function serializeItem(row: StoredItem) {
  return {
    id: row.id,
    transactionId: row.transactionId,
    position: row.position,
    eanCode: row.eanCode,
    rawName: row.rawName,
    productName: row.productName,
    quantity: row.quantity,
    unit: row.unit,
    unitPrice: row.unitPrice,
    discount: row.discount,
    total: row.total,
    taxRate: row.taxRate,
    needsReview: !!row.needsReview,
    reviewReason: row.reviewReason,
    createdAt: row.createdAt,
  };
}

function buildSummary(items: { total: number; needsReview: boolean }[], expectedTotal: number | null) {
  const itemsSum = round2(items.reduce((sum, item) => sum + item.total, 0));
  const diff = expectedTotal != null ? round2(itemsSum - expectedTotal) : null;
  const sumMatches = expectedTotal != null && diff != null ? Math.abs(diff) <= 1 : null;
  const needsReviewCount = items.filter((item) => item.needsReview).length;
  return { itemsSum, expectedTotal, diff, sumMatches, needsReviewCount };
}

function asNonNegativeNumber(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return value;
}

interface ValidatedItem {
  eanCode: string | null;
  rawName: string;
  productName: string;
  quantity: number;
  unit: string | null;
  unitPrice: number | null;
  discount: number;
  total: number;
  taxRate: number | null;
  needsReview: boolean;
  reviewReason: string | null;
}

function validateInputItem(raw: unknown): ValidatedItem | string {
  if (typeof raw !== "object" || raw === null) return "Invalid item";
  const item = raw as Record<string, unknown>;

  const productName = typeof item.productName === "string" ? item.productName.trim() : "";
  if (!productName || productName.length > 120) return "Invalid productName";
  const rawName = typeof item.rawName === "string" && item.rawName.trim() ? item.rawName.trim() : productName;
  if (rawName.length > 200) return "Invalid rawName";

  const quantity = asNonNegativeNumber(item.quantity);
  if (quantity === null) return "Invalid quantity";
  const discount = item.discount === undefined ? 0 : asNonNegativeNumber(item.discount);
  if (discount === null) return "Invalid discount";
  const total = asNonNegativeNumber(item.total);
  if (total === null) return "Invalid total";

  let unitPrice: number | null = null;
  if (item.unitPrice !== null && item.unitPrice !== undefined) {
    unitPrice = asNonNegativeNumber(item.unitPrice);
    if (unitPrice === null) return "Invalid unitPrice";
  }
  let taxRate: number | null = null;
  if (item.taxRate !== null && item.taxRate !== undefined) {
    taxRate = asNonNegativeNumber(item.taxRate);
    if (taxRate === null) return "Invalid taxRate";
  }

  let eanCode: string | null = null;
  if (item.eanCode !== null && item.eanCode !== undefined && item.eanCode !== "") {
    if (typeof item.eanCode !== "string") return "Invalid eanCode";
    eanCode = normalizeEan(item.eanCode);
    if (!eanCode) return "Invalid eanCode";
  }

  let unit: string | null = null;
  if (item.unit !== null && item.unit !== undefined && item.unit !== "") {
    if (typeof item.unit !== "string") return "Invalid unit";
    unit = item.unit.trim().slice(0, 16) || null;
  }

  const needsReview = item.needsReview === true || item.needsReview === 1;
  const reviewReason =
    typeof item.reviewReason === "string" && item.reviewReason.trim()
      ? item.reviewReason.trim().slice(0, 64)
      : null;

  return {
    eanCode,
    rawName,
    productName,
    quantity,
    unit,
    unitPrice,
    discount,
    total,
    taxRate,
    needsReview,
    reviewReason,
  };
}

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAuth();
  if (denied) return denied;

  const { id } = await params;
  const transactionId = parseId(id);
  if (transactionId === null) return NextResponse.json({ error: "Invalid id" }, { status: 400 });

  const [tx] = await db
    .select({
      id: transactions.id,
      amount: transactions.amount,
      receiptDeclaredTax: transactions.receiptDeclaredTax,
      receiptCufe: transactions.receiptCufe,
      receiptInvoiceNumber: transactions.receiptInvoiceNumber,
      receiptIssuerNit: transactions.receiptIssuerNit,
      receiptInvoiceDate: transactions.receiptInvoiceDate,
    })
    .from(transactions)
    .where(eq(transactions.id, transactionId))
    .limit(1);
  if (!tx) return NextResponse.json({ error: "Transaction not found" }, { status: 404 });

  const rows = await db
    .select()
    .from(receiptItems)
    .where(eq(receiptItems.transactionId, transactionId))
    .orderBy(asc(receiptItems.position), asc(receiptItems.id));
  const items = rows.map(serializeItem);
  return NextResponse.json({
    items,
    declaredTax: tx.receiptDeclaredTax ?? null,
    receiptMeta: buildReceiptMeta(tx, findDuplicateCufe(tx.receiptCufe, transactionId)),
    summary: buildSummary(items, tx.amount),
  });
}

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAuth();
  if (denied) return denied;

  const { id } = await params;
  const transactionId = parseId(id);
  if (transactionId === null) return NextResponse.json({ error: "Invalid id" }, { status: 400 });

  const [tx] = await db
    .select({
      id: transactions.id,
      amount: transactions.amount,
      description: transactions.description,
      merchant: merchants.name,
    })
    .from(transactions)
    .leftJoin(merchants, eq(transactions.merchantId, merchants.id))
    .where(eq(transactions.id, transactionId))
    .limit(1);
  if (!tx) return NextResponse.json({ error: "Transaction not found" }, { status: 404 });

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object" || !Array.isArray((body as { items?: unknown }).items)) {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }
  const rawItems = (body as { items: unknown[] }).items;
  if (rawItems.length > MAX_ITEMS) return NextResponse.json({ error: "Too many items" }, { status: 400 });

  // Optional "IVA incluido" the receipt declared: a non-negative finite number or null.
  // Omitted keeps the stored value; saving an empty item list clears it.
  let declaredTax: number | null | undefined;
  if ((body as { declaredTax?: unknown }).declaredTax !== undefined) {
    const raw = (body as { declaredTax?: unknown }).declaredTax;
    if (raw === null) declaredTax = null;
    else if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) declaredTax = round2(raw);
    else return NextResponse.json({ error: "Invalid declaredTax" }, { status: 400 });
  }
  if (rawItems.length === 0) declaredTax = null;

  // Optional DIAN invoice metadata: validated strictly and persisted with the items.
  // Omitting it keeps the stored metadata (including when items are emptied while the
  // receipt photo is still attached); explicit null clears it.
  let metaColumns: ReceiptMetaColumns | null = null;
  if ((body as { receiptMeta?: unknown }).receiptMeta !== undefined) {
    const validatedMeta = validateReceiptMetaInput((body as { receiptMeta?: unknown }).receiptMeta);
    if (!validatedMeta.ok) return NextResponse.json({ error: validatedMeta.error }, { status: 400 });
    metaColumns = validatedMeta.columns;
  }

  const validated: ValidatedItem[] = [];
  for (const raw of rawItems) {
    const item = validateInputItem(raw);
    if (typeof item === "string") return NextResponse.json({ error: item }, { status: 400 });
    validated.push(item);
  }

  db.transaction((txDb) => {
    txDb.delete(receiptItems).where(eq(receiptItems.transactionId, transactionId)).run();
    const txPatch: Partial<typeof transactions.$inferInsert> = {};
    if (declaredTax !== undefined) {
      // Informational only: it changes no money figure, so a closed month stays open to it.
      txPatch.receiptDeclaredTax = declaredTax;
    }
    if (metaColumns !== null) Object.assign(txPatch, metaColumns);
    if (Object.keys(txPatch).length > 0) {
      txDb.update(transactions).set(txPatch).where(eq(transactions.id, transactionId)).run();
    }
    for (let position = 0; position < validated.length; position++) {
      const item = validated[position];
      txDb
        .insert(receiptItems)
        .values({
          transactionId,
          position,
          eanCode: item.eanCode,
          rawName: item.rawName,
          productName: item.productName,
          quantity: item.quantity,
          unit: item.unit,
          unitPrice: item.unitPrice,
          discount: item.discount,
          total: item.total,
          taxRate: item.taxRate,
          needsReview: item.needsReview,
          reviewReason: item.reviewReason,
        })
        .run();
      if (item.eanCode && item.productName) {
        const scope = catalogScopeForEan(item.eanCode, { merchant: tx.merchant, description: tx.description });
        txDb
          .insert(productCatalog)
          .values({ scope, eanCode: item.eanCode, productName: item.productName, unit: item.unit })
          .onConflictDoUpdate({
            target: [productCatalog.scope, productCatalog.eanCode],
            set: { productName: item.productName, updatedAt: sql`(datetime('now'))` },
          })
          .run();
      }
    }
  });

  const rows = await db
    .select()
    .from(receiptItems)
    .where(eq(receiptItems.transactionId, transactionId))
    .orderBy(asc(receiptItems.position), asc(receiptItems.id));
  const items = rows.map(serializeItem);
  const [updated] = await db
    .select({
      receiptDeclaredTax: transactions.receiptDeclaredTax,
      receiptCufe: transactions.receiptCufe,
      receiptInvoiceNumber: transactions.receiptInvoiceNumber,
      receiptIssuerNit: transactions.receiptIssuerNit,
      receiptInvoiceDate: transactions.receiptInvoiceDate,
    })
    .from(transactions)
    .where(eq(transactions.id, transactionId))
    .limit(1);
  return NextResponse.json({
    items,
    declaredTax: updated?.receiptDeclaredTax ?? null,
    receiptMeta: buildReceiptMeta(updated, findDuplicateCufe(updated?.receiptCufe ?? null, transactionId)),
    summary: buildSummary(items, tx.amount),
  });
}
