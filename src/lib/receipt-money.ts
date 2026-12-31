// Pure row helpers for the receipt items dialog: parsing and displaying the money
// fields of an editable line, with no React or database imports, so the
// display → edit → save roundtrip is unit-testable (tests/lib/receipt-money.test.ts).
//
// An EditableRow always holds the RAW numeric string ("3000", "1.234,56") in its money
// fields, never a formatted display value: the formatted form is only what an unfocused
// field shows. That is what keeps COP decimals alive ("1234.56" must not become 1235)
// and keeps EUR/GBP saveable after their symbol+grouping display ("€3.000,00" must not
// end up parsed back through the field).

import { formatEur, getCurrentCurrency } from "@/lib/format";
import { formatMoneyInput } from "@/lib/money-input";
import { parseCopAmount } from "@/lib/receipt-items-parser";

export interface ApiItem {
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

export interface EditableRow {
  key: number;
  eanCode: string;
  rawName: string;
  productName: string;
  quantity: string;
  unit: string;
  unitPrice: string;
  discount: string;
  total: string;
  taxRate: string;
  needsReview: boolean;
  reviewReason: string | null;
}

export type MoneyField = "unitPrice" | "total" | "discount";

const LINE_TOLERANCE_FLOOR = 50;
const LINE_TOLERANCE_RATIO = 0.02;

/** Parses an editable money string; null (or negative) is not an amount. */
export function parseReceiptMoney(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = parseCopAmount(trimmed);
  if (parsed == null || !Number.isFinite(parsed) || parsed < 0) return null;
  return parsed;
}

/**
 * What an unfocused money field shows: the currency's usual formatting, without ever
 * rounding away decimals the receipt carries (COP keeps "1234.56" as $1.234,56) and
 * without the formatted value ever being written back into the row.
 */
export function formatMoneyDisplay(value: string): string {
  const parsed = parseReceiptMoney(value);
  if (parsed == null) return value;
  if (getCurrentCurrency() === "COP") {
    // formatMoneyInput regroups in es-CO style and keeps the typed decimals, unlike
    // formatEur, which shows pesos whole.
    return `$${formatMoneyInput(value.trim(), { allowExpressions: false })}`;
  }
  return formatEur(parsed);
}

export function toRow(item: ApiItem, key: number): EditableRow {
  return {
    key,
    eanCode: item.eanCode ?? "",
    rawName: item.rawName ?? item.productName,
    productName: item.productName ?? item.rawName,
    quantity: String(item.quantity ?? 1),
    unit: item.unit ?? "",
    unitPrice: item.unitPrice == null ? "" : String(item.unitPrice),
    discount: String(item.discount ?? 0),
    total: String(item.total ?? 0),
    taxRate: item.taxRate == null ? "" : String(item.taxRate),
    needsReview: !!item.needsReview,
    reviewReason: item.reviewReason ?? null,
  };
}

export function toApiItem(row: EditableRow, reason: string | null) {
  const quantity = parseReceiptMoney(row.quantity);
  const unitPrice = row.unitPrice.trim() ? parseReceiptMoney(row.unitPrice) : null;
  const discount = row.discount.trim() ? parseReceiptMoney(row.discount) : 0;
  const total = parseReceiptMoney(row.total);
  const taxRate = row.taxRate.trim() ? parseReceiptMoney(row.taxRate) : null;
  const productName = row.productName.trim();
  return {
    eanCode: row.eanCode.trim() || null,
    rawName: row.rawName.trim() || productName,
    productName,
    quantity: quantity ?? 0,
    unit: row.unit.trim() || null,
    unitPrice,
    discount: discount ?? 0,
    total: total ?? 0,
    taxRate,
    needsReview: reason != null,
    reviewReason: reason,
  };
}

export function effectiveReviewReason(row: EditableRow): string | null {
  const quantity = parseReceiptMoney(row.quantity);
  const unitPrice = row.unitPrice.trim() ? parseReceiptMoney(row.unitPrice) : null;
  const discount = row.discount.trim() ? parseReceiptMoney(row.discount) : 0;
  const total = parseReceiptMoney(row.total);

  if (row.unitPrice.trim() && unitPrice == null) return "line_math_mismatch";
  if (total != null && quantity != null && unitPrice != null && quantity > 0) {
    const tolerance = Math.max(LINE_TOLERANCE_FLOOR, Math.abs(total) * LINE_TOLERANCE_RATIO);
    const gross = quantity * unitPrice;
    const matches =
      Math.abs(gross - (discount ?? 0) - total) <= tolerance ||
      Math.abs(gross - total) <= tolerance;
    if (!matches) return "line_math_mismatch";
  }
  if (row.reviewReason === "duplicate_row") return "duplicate_row";
  if (row.needsReview && row.reviewReason && row.reviewReason !== "line_math_mismatch" && row.reviewReason !== "missing_price") {
    return row.reviewReason;
  }
  if (total != null && unitPrice == null) return "missing_price";
  return null;
}
