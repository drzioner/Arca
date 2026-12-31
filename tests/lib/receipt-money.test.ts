import { afterEach, describe, expect, it } from "vitest";
import { setCurrentCurrency } from "@/lib/format";
import {
  effectiveReviewReason,
  formatMoneyDisplay,
  parseReceiptMoney,
  toApiItem,
  toRow,
  type EditableRow,
} from "@/lib/receipt-money";

afterEach(() => setCurrentCurrency("EUR"));

const BASE_ROW: Omit<EditableRow, "unitPrice" | "total" | "discount"> = {
  key: 1,
  eanCode: "7599999000001",
  rawName: "LECHE ENTERA",
  productName: "Leche entera",
  quantity: "1",
  unit: "UN",
  taxRate: "",
  needsReview: false,
  reviewReason: null,
};

function rowWith(fields: Partial<EditableRow>): EditableRow {
  return { ...BASE_ROW, unitPrice: "", total: "", discount: "0", ...fields };
}

describe("parseReceiptMoney", () => {
  it.each([
    ["$3.000", 3000],
    ["3000", 3000],
    ["3.500", 3500],
    ["1.234,56", 1234.56],
    ["0", 0],
  ])("keeps the raw editable string %s as %i", (raw, expected) => {
    expect(parseReceiptMoney(raw)).toBe(expected);
  });

  it("returns null for empty, blank or non-numeric strings", () => {
    expect(parseReceiptMoney("")).toBeNull();
    expect(parseReceiptMoney("  ")).toBeNull();
    expect(parseReceiptMoney("abc")).toBeNull();
  });
});

describe("formatMoneyDisplay", () => {
  it("in COP keeps the decimals the receipt carries instead of rounding them away", () => {
    setCurrentCurrency("COP");
    expect(formatMoneyDisplay("3000")).toBe("$3.000");
    expect(formatMoneyDisplay("3.500")).toBe("$3.500");
    expect(formatMoneyDisplay("1.234,56")).toBe("$1.234,56");
    expect(formatMoneyDisplay("$3.000")).toBe("$3.000");
    expect(formatMoneyDisplay("0")).toBe("$0");
    expect(formatMoneyDisplay("")).toBe("");
  });

  it("in EUR shows the usual symbol and grouping while the row keeps the raw string", () => {
    setCurrentCurrency("EUR");
    expect(formatMoneyDisplay("3000")).toBe("€3.000,00");
    expect(formatMoneyDisplay("$3.000")).toBe("€3.000,00");
    expect(formatMoneyDisplay("1.234,56")).toBe("€1.234,56");
    expect(formatMoneyDisplay("0")).toBe("€0,00");
    expect(formatMoneyDisplay("")).toBe("");
  });

  it("shows an unparseable value verbatim", () => {
    setCurrentCurrency("COP");
    expect(formatMoneyDisplay("abc")).toBe("abc");
  });
});

describe("display / edit / save roundtrip", () => {
  // What the dialog does: the row holds the raw string at all times, the unfocused
  // field shows the formatted display, and saving parses the raw string — so a
  // displayed "$1.234,56" or "€3.000,00" never corrupts what gets saved.
  function roundtrip(raw: string, currency: "COP" | "EUR") {
    setCurrentCurrency(currency);
    const row = rowWith({ total: raw, unitPrice: raw });
    const shown = formatMoneyDisplay(row.total);
    // Focusing shows the raw string again and nothing rewrote the row.
    expect(row.total).toBe(raw);
    return { shown, saved: toApiItem(row, null) };
  }

  it.each([
    "$3.000",
    "3000",
    "3.500",
    "1.234,56",
    "",
    "0",
  ])("survives %s under COP", (raw) => {
    const { shown, saved } = roundtrip(raw, "COP");
    if (raw === "") {
      expect(shown).toBe("");
      expect(saved.total).toBe(0);
      expect(saved.unitPrice).toBeNull();
      return;
    }
    const value = parseReceiptMoney(raw);
    expect(saved.total).toBe(value);
    expect(saved.unitPrice).toBe(value);
    // The display is cosmetic only: the raw string is what gets parsed and saved,
    // so the formatted "€3.000,00" / "$1.234,56" never has to re-parse.
  });

  it.each([
    "$3.000",
    "3000",
    "3.500",
    "1.234,56",
    "",
    "0",
  ])("survives %s under EUR", (raw) => {
    const { shown, saved } = roundtrip(raw, "EUR");
    if (raw === "") {
      expect(shown).toBe("");
      expect(saved.total).toBe(0);
      expect(saved.unitPrice).toBeNull();
      return;
    }
    const value = parseReceiptMoney(raw);
    expect(saved.total).toBe(value);
    expect(saved.unitPrice).toBe(value);
    // The display is cosmetic only: the raw string is what gets parsed and saved.
  });

  it("loads a saved item with decimals into a raw editable row", () => {
    setCurrentCurrency("COP");
    const row = toRow(
      {
        eanCode: null,
        rawName: "PRODUCTO DEMO",
        productName: "Producto demo",
        quantity: 1,
        unit: "UN",
        unitPrice: 1234.56,
        discount: 0,
        total: 1234.56,
        taxRate: null,
        needsReview: false,
        reviewReason: null,
      },
      1,
    );
    expect(row.total).toBe("1234.56");
    expect(formatMoneyDisplay(row.total)).toBe("$1.234,56");
    expect(effectiveReviewReason(row)).toBeNull();
    expect(toApiItem(row, null).total).toBe(1234.56);
  });

  it("flags the line math from the raw strings, not from the display", () => {
    setCurrentCurrency("COP");
    const row = rowWith({ quantity: "2", unitPrice: "4.050", total: "7.100", discount: "1.000" });
    expect(effectiveReviewReason(row)).toBeNull();
    const wrong = rowWith({ quantity: "2", unitPrice: "4.050", total: "9.100", discount: "0" });
    expect(effectiveReviewReason(wrong)).toBe("line_math_mismatch");
  });
});
