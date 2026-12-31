// Deterministic reader for DIAN "Solución Gratuita" electronic invoice PDFs. Reads the
// saved PDF with unpdf, using the issuer NIT as the PDF password when required. No GPU,
// no OCR and no AI call.

import { readFile } from "node:fs/promises";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { merchants, productCatalog, transactions } from "@/db/schema";
import { requireAuth } from "@/lib/auth";
import { getReceiptsDir, receiptFilenameFromUrl } from "@/lib/data-dir";
import { dianNitToChain, normalizeNit } from "@/lib/dian-qr";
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

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAuth();
  if (denied) return denied;

  const { id } = await params;
  const transactionId = parseId(id);
  if (transactionId === null) return NextResponse.json({ ok: false, error: "Invalid id" }, { status: 400 });

  const [tx] = await db
    .select({
      receiptUrl: transactions.receiptUrl,
      amount: transactions.amount,
      description: transactions.description,
      receiptIssuerNit: transactions.receiptIssuerNit,
      txMerchant: merchants.name,
    })
    .from(transactions)
    .leftJoin(merchants, eq(transactions.merchantId, merchants.id))
    .where(eq(transactions.id, transactionId))
    .limit(1);
  if (!tx || !tx.receiptUrl) return NextResponse.json({ ok: false, error: "receiptMissing" }, { status: 404 });
  if (!/\.pdf(\?|$)/i.test(tx.receiptUrl)) {
    return NextResponse.json({ ok: false, error: "notPdf" }, { status: 400 });
  }

  const filename = receiptFilenameFromUrl(tx.receiptUrl);
  if (!filename) return NextResponse.json({ ok: false, error: "receiptMissing" }, { status: 404 });
  const receiptsDir = path.resolve(getReceiptsDir());
  const filePath = path.resolve(receiptsDir, filename);
  if (!filePath.startsWith(`${receiptsDir}${path.sep}`)) {
    return NextResponse.json({ ok: false, error: "receiptMissing" }, { status: 404 });
  }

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
  const password = rawPassword ? normalizeNit(rawPassword) || rawPassword.slice(0, 64) : "";

  let result: DianPdfResult;
  if (password) {
    result = await parseDianPdf(bytes, password);
  } else if (tx.receiptIssuerNit) {
    result = await parseDianPdf(bytes, tx.receiptIssuerNit);
    // A stored NIT may belong to a QR from a different, unencrypted PDF.
    if (!result.ok && (result.error === "wrong_password" || result.error === "parse_error")) {
      const fallback = await parseDianPdf(bytes);
      if (fallback.ok) result = fallback;
    }
  } else {
    result = await parseDianPdf(bytes);
  }

  if (!result.ok) {
    if (result.error === "needs_password" || result.error === "wrong_password") {
      return NextResponse.json({ ok: false, error: result.error, message: errorMessage(result.error) }, { status: 422 });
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

  const mismatch = checkReceiptMismatch({
    chain: dianNitToChain(result.metadata.issuerNit ?? "") ?? "generic",
    declaredTotal: result.metadata.declaredTotal,
    expectedTotal: tx.amount,
    merchant: tx.txMerchant ?? null,
    description: tx.description ?? null,
  });
  const duplicateOfTransactionId = findDuplicateCufe(result.metadata.cufe, transactionId);

  return NextResponse.json({
    ok: true,
    items,
    metadata: result.metadata,
    declaredTax: result.metadata.declaredTax,
    declaredTotal: result.metadata.declaredTotal,
    mismatch,
    duplicateOfTransactionId,
    receiptMeta: buildReceiptMeta(
      {
        receiptCufe: result.metadata.cufe,
        receiptInvoiceNumber: result.metadata.invoiceNumber,
        receiptIssuerNit: result.metadata.issuerNit,
        receiptInvoiceDate: result.metadata.invoiceDate,
      },
      duplicateOfTransactionId,
    ),
  });
}
