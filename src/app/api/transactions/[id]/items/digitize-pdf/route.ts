// Deterministic reader for DIAN "Solución Gratuita" electronic invoice PDFs. Reads the
// saved PDF with unpdf, using the issuer NIT as the PDF password when required. No GPU,
// no OCR and no AI call.

import { readFile } from "node:fs/promises";
import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { merchants, productCatalog, transactions } from "@/db/schema";
import { requireAuth } from "@/lib/auth";
import { getReceiptsDir } from "@/lib/data-dir";
import { resolveReceiptAttachments } from "@/lib/receipt-attachments";
import { receiptFilePath } from "@/lib/receipt-files";
import { dianNitToChain, knownDianNitForMerchant, normalizeNit } from "@/lib/dian-qr";
import { parseDianPdf, type DianPdfResult } from "@/lib/dian-pdf-parser";
import { buildReceiptMeta } from "@/lib/receipt-meta";
import { findDuplicateCufe } from "@/lib/receipt-meta-db";
import { catalogScopeForEan, checkReceiptMismatch } from "@/lib/receipt-items-parser";
import type { ParsedReceiptItem } from "@/lib/receipt-items-parser";

const MAX_PDF_BYTES = 10 * 1024 * 1024;
const PDF_MAGIC = "%PDF-";

function parseId(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function hasPdfMagic(bytes: Uint8Array): boolean {
  if (bytes.length < PDF_MAGIC.length) return false;
  for (let i = 0; i < PDF_MAGIC.length; i++) {
    if (bytes[i] !== PDF_MAGIC.charCodeAt(i)) return false;
  }
  return true;
}

async function loadCatalogNames(
  items: ParsedReceiptItem[],
  ctx: { merchant?: string | null; description?: string | null },
): Promise<Map<string, string>> {
  const eans = [...new Set(items.map((item) => item.eanCode).filter((ean): ean is string => !!ean))];
  if (eans.length === 0) return new Map();
  const rows = await db
    .select({ scope: productCatalog.scope, eanCode: productCatalog.eanCode, productName: productCatalog.productName })
    .from(productCatalog)
    .where(inArray(productCatalog.eanCode, eans));
  const byPair = new Map(rows.map((row) => [`${row.scope}|${row.eanCode}`, row.productName]));
  const result = new Map<string, string>();
  for (const ean of eans) {
    const name = byPair.get(`${catalogScopeForEan(ean, ctx)}|${ean}`);
    if (name) result.set(ean, name);
  }
  return result;
}

function errorMessage(error: Extract<DianPdfResult, { ok: false }>["error"]): string {
  if (error === "needs_password") return "El PDF está cifrado. Ingresa el NIT del emisor sin puntos ni dígito de verificación.";
  if (error === "wrong_password") return "El NIT del emisor no abre este PDF. Revísalo e inténtalo de nuevo.";
  if (error === "not_dian_pdf") return "El archivo no parece una factura electrónica de la DIAN.";
  return "No se pudo leer el PDF de la DIAN.";
}

/**
 * The issuer NIT another transaction of the same store already unlocked, so encrypted
 * DIAN PDFs from the same merchant open without asking again. Falls back to the exact
 * same description when the transaction has no merchant assigned.
 */
async function rememberedIssuerNit(
  tx: { merchantId: number | null; description: string | null },
  transactionId: number,
): Promise<string | null> {
  const withNit = and(isNotNull(transactions.receiptIssuerNit), ne(transactions.id, transactionId));
  if (tx.merchantId != null) {
    const [byMerchant] = await db
      .select({ nit: transactions.receiptIssuerNit })
      .from(transactions)
      .where(and(eq(transactions.merchantId, tx.merchantId), withNit))
      .orderBy(desc(transactions.id))
      .limit(1);
    if (byMerchant?.nit) return byMerchant.nit;
  }
  const description = tx.description?.trim();
  if (!description) return null;
  const [byDescription] = await db
    .select({ nit: transactions.receiptIssuerNit })
    .from(transactions)
    .where(and(sql`lower(trim(${transactions.description})) = lower(trim(${tx.description}))`, withNit))
    .orderBy(desc(transactions.id))
    .limit(1);
  return byDescription?.nit ?? null;
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAuth();
  if (denied) return denied;

  const { id } = await params;
  const transactionId = parseId(id);
  if (transactionId === null) return NextResponse.json({ ok: false, error: "Invalid id" }, { status: 400 });

  const [tx] = await db
    .select({
      merchantId: transactions.merchantId,
      receiptUrl: transactions.receiptUrl,
      receiptPdfUrl: transactions.receiptPdfUrl,
      amount: transactions.amount,
      description: transactions.description,
      receiptCufe: transactions.receiptCufe,
      receiptInvoiceNumber: transactions.receiptInvoiceNumber,
      receiptIssuerNit: transactions.receiptIssuerNit,
      receiptInvoiceDate: transactions.receiptInvoiceDate,
      txMerchant: merchants.name,
    })
    .from(transactions)
    .leftJoin(merchants, eq(transactions.merchantId, merchants.id))
    .where(eq(transactions.id, transactionId))
    .limit(1);
  const activePdfUrl = tx
    ? resolveReceiptAttachments(tx.receiptUrl, tx.receiptPdfUrl).activePdfUrl
    : null;
  if (!activePdfUrl) return NextResponse.json({ ok: false, error: "receiptMissing" }, { status: 404 });

  const filePath = receiptFilePath(activePdfUrl, getReceiptsDir());
  if (!filePath) return NextResponse.json({ ok: false, error: "receiptMissing" }, { status: 404 });

  let bytes: Uint8Array;
  try {
    bytes = await readFile(filePath);
  } catch {
    return NextResponse.json({ ok: false, error: "receiptMissing" }, { status: 404 });
  }
  if (bytes.length > MAX_PDF_BYTES) {
    return NextResponse.json({ ok: false, error: "tooLarge" }, { status: 400 });
  }
  if (!hasPdfMagic(bytes)) {
    return NextResponse.json({ ok: false, error: "not_dian_pdf", message: errorMessage("not_dian_pdf") }, { status: 400 });
  }

  const body = await req.json().catch(() => null);
  const rawPassword =
    body && typeof body === "object" && typeof (body as { password?: unknown }).password === "string"
      ? (body as { password: string }).password.trim()
      : "";
  const explicitPassword = rawPassword ? normalizeNit(rawPassword) || rawPassword.slice(0, 64) : "";

  // Ordered, deduplicated password candidates: what the user typed first, then what
  // this transaction, its store's history or the known chains remember. The empty
  // candidate last keeps unencrypted PDFs working without a password.
  const candidates: string[] = [];
  const addCandidate = (nit: string | null | undefined) => {
    const normalized = nit ? normalizeNit(nit) : "";
    if (normalized && !candidates.includes(normalized)) candidates.push(normalized);
  };
  // The user's own value first, already normalized (or the raw fallback when it has
  // no digits); the rest come from memory and are normalized here.
  if (explicitPassword) candidates.push(explicitPassword);
  addCandidate(tx.receiptIssuerNit);
  addCandidate(await rememberedIssuerNit(tx, transactionId));
  addCandidate(knownDianNitForMerchant(tx.txMerchant, tx.description));
  candidates.push("");

  let result: DianPdfResult | null = null;
  let sawWrongPassword = false;
  for (const candidate of candidates) {
    // parseDianPdf slices its own copy of the bytes, so retrying candidates is safe.
    result = candidate ? await parseDianPdf(bytes, candidate) : await parseDianPdf(bytes);
    if (result.ok || result.error === "not_dian_pdf") break;
    if (result.error === "wrong_password") sawWrongPassword = true;
  }
  if (!result) return NextResponse.json({ ok: false, error: "needs_password", message: errorMessage("needs_password") }, { status: 422 });

  if (!result.ok) {
    if (result.error === "needs_password" || result.error === "wrong_password") {
      // When the user typed a NIT and some candidate rejected it, say so; otherwise ask
      // for the issuer NIT as usual.
      const error = explicitPassword && sawWrongPassword ? "wrong_password" : "needs_password";
      return NextResponse.json({ ok: false, error, message: errorMessage(error) }, { status: 422 });
    }
    return NextResponse.json({ ok: false, error: result.error, message: errorMessage(result.error) }, { status: 400 });
  }

  const items = result.items.map((item) => ({ ...item }));
  const catalog = await loadCatalogNames(items, {
    merchant: tx.txMerchant,
    description: tx.description,
  });
  for (const item of items) {
    if (!item.eanCode) continue;
    const known = catalog.get(item.eanCode);
    if (known) item.productName = known;
  }

  // Persist what the PDF revealed right away: the NIT must be remembered before the
  // next unlock of this same store, and the metadata survives without a later PUT /items.
  const updatedMeta = {
    receiptCufe: result.metadata.cufe ?? tx.receiptCufe,
    receiptInvoiceNumber: result.metadata.invoiceNumber ?? tx.receiptInvoiceNumber,
    receiptIssuerNit: result.metadata.issuerNit ?? tx.receiptIssuerNit,
    receiptInvoiceDate: result.metadata.invoiceDate ?? tx.receiptInvoiceDate,
  };
  await db.update(transactions).set(updatedMeta).where(eq(transactions.id, transactionId));

  const mismatch = checkReceiptMismatch({
    chain: dianNitToChain(result.metadata.issuerNit ?? "") ?? "generic",
    declaredTotal: result.metadata.declaredTotal,
    expectedTotal: tx.amount,
    merchant: tx.txMerchant ?? null,
    description: tx.description ?? null,
  });
  // Excludes this transaction itself; the receipt_cufe index is non-unique.
  const duplicateOfTransactionId = findDuplicateCufe(result.metadata.cufe, transactionId);

  return NextResponse.json({
    ok: true,
    items,
    metadata: result.metadata,
    declaredTax: result.metadata.declaredTax,
    declaredTotal: result.metadata.declaredTotal,
    mismatch,
    duplicateOfTransactionId,
    receiptMeta: buildReceiptMeta(updatedMeta, duplicateOfTransactionId),
  });
}
