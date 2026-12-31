// Validation and serialization of DIAN invoice metadata attached to a transaction.
// Pure TypeScript, safe to import from client components.

import { buildDianLookupUrl, normalizeNit } from "@/lib/dian-qr";

export interface ReceiptMeta {
  cufe: string | null;
  invoiceNumber: string | null;
  issuerNit: string | null;
  invoiceDate: string | null;
  dianUrl: string | null;
  duplicateOfTransactionId: number | null;
}

export interface ReceiptMetaColumns {
  receiptCufe: string | null;
  receiptInvoiceNumber: string | null;
  receiptIssuerNit: string | null;
  receiptInvoiceDate: string | null;
}

export const RECEIPT_META_COLUMNS: ReceiptMetaColumns = {
  receiptCufe: null,
  receiptInvoiceNumber: null,
  receiptIssuerNit: null,
  receiptInvoiceDate: null,
};

const CUFE_RE = /^[a-f0-9]{32,128}$/i;
const NIT_RE = /^\d{6,15}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export type ReceiptMetaValidation =
  | { ok: true; columns: ReceiptMetaColumns; cufe: string | null }
  | { ok: false; error: string };

/**
 * Strictly validates client-supplied metadata. Buyer identifiers (docAdq / numAdq) are
 * never accepted; every field is optional on input so partial QR updates work.
 */
export function validateReceiptMetaInput(raw: unknown): ReceiptMetaValidation {
  if (raw === null || raw === undefined) return { ok: true, columns: { ...RECEIPT_META_COLUMNS }, cufe: null };
  if (typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "Invalid receiptMeta" };
  const input = raw as Record<string, unknown>;
  for (const key of Object.keys(input)) {
    if (/^(docadq|numadq)/i.test(key)) return { ok: false, error: "Buyer identifiers are not stored" };
  }

  let cufe: string | null = null;
  if (input.cufe !== undefined && input.cufe !== null && input.cufe !== "") {
    if (typeof input.cufe !== "string" || !CUFE_RE.test(input.cufe.trim())) {
      return { ok: false, error: "Invalid cufe" };
    }
    cufe = input.cufe.trim().toLowerCase();
  }

  let invoiceNumber: string | null = null;
  if (input.invoiceNumber !== undefined && input.invoiceNumber !== null) {
    if (typeof input.invoiceNumber !== "string") return { ok: false, error: "Invalid invoiceNumber" };
    const trimmed = input.invoiceNumber.trim();
    if (trimmed.length > 64) return { ok: false, error: "Invalid invoiceNumber" };
    invoiceNumber = trimmed || null;
  }

  let issuerNit: string | null = null;
  if (input.issuerNit !== undefined && input.issuerNit !== null && input.issuerNit !== "") {
    if (typeof input.issuerNit !== "string") return { ok: false, error: "Invalid issuerNit" };
    const nit = normalizeNit(input.issuerNit);
    if (!NIT_RE.test(nit)) return { ok: false, error: "Invalid issuerNit" };
    issuerNit = nit;
  }

  let invoiceDate: string | null = null;
  if (input.invoiceDate !== undefined && input.invoiceDate !== null && input.invoiceDate !== "") {
    if (typeof input.invoiceDate !== "string" || !DATE_RE.test(input.invoiceDate.trim())) {
      return { ok: false, error: "Invalid invoiceDate" };
    }
    const date = input.invoiceDate.trim();
    const month = Number(date.slice(5, 7));
    const day = Number(date.slice(8, 10));
    if (month < 1 || month > 12 || day < 1 || day > 31) return { ok: false, error: "Invalid invoiceDate" };
    invoiceDate = date;
  }

  return {
    ok: true,
    cufe,
    columns: { receiptCufe: cufe, receiptInvoiceNumber: invoiceNumber, receiptIssuerNit: issuerNit, receiptInvoiceDate: invoiceDate },
  };
}

export function buildReceiptMeta(
  columns: Partial<ReceiptMetaColumns> | null | undefined,
  duplicateOfTransactionId: number | null = null,
): ReceiptMeta {
  const cufe = columns?.receiptCufe ?? null;
  return {
    cufe,
    invoiceNumber: columns?.receiptInvoiceNumber ?? null,
    issuerNit: columns?.receiptIssuerNit ?? null,
    invoiceDate: columns?.receiptInvoiceDate ?? null,
    // Only a validated hex CUFE ever becomes an official DIAN lookup link.
    dianUrl: cufe && CUFE_RE.test(cufe) ? buildDianLookupUrl(cufe) : null,
    duplicateOfTransactionId,
  };
}
