import { afterEach, describe, expect, it } from "vitest";
import { setCurrentCurrency } from "@/lib/format";
import { formatMoneyInput, formatMoneyInputWithCaret, hasMoneyExpression, parseMoneyInput } from "@/lib/money-input";

afterEach(() => setCurrentCurrency("EUR"));

describe("formatMoneyInput in COP", () => {
  it("groups thousands with dots and keeps comma decimals while typing", () => {
    setCurrentCurrency("COP");
    expect(formatMoneyInput("1400000")).toBe("1.400.000");
    expect(formatMoneyInput("1400000,5")).toBe("1.400.000,5");
    expect(formatMoneyInput("1400000,50")).toBe("1.400.000,50");
    expect(formatMoneyInput("1400000.50")).toBe("1.400.000,50");
    expect(formatMoneyInput("123456789")).toBe("123.456.789");
    expect(formatMoneyInput("1.400.000")).toBe("1.400.000");
    expect(formatMoneyInput("1250.5")).toBe("1.250,5");
    expect(formatMoneyInput("0,75")).toBe("0,75");
  });

  it("formats each number in a typed expression", () => {
    setCurrentCurrency("COP");
    expect(formatMoneyInput("12+3×1000")).toBe("12+3×1.000");
    expect(formatMoneyInput("1400000+50000")).toBe("1.400.000+50.000");
    expect(hasMoneyExpression("1.400.000+50.000")).toBe(true);
  });

  it("keeps grouping dots while editing a grouped value", () => {
    setCurrentCurrency("COP");
    expect(formatMoneyInputWithCaret("1.40", 4, { currency: "COP", previous: "1.400" })).toEqual({ value: "140", caret: 3 });
    expect(formatMoneyInputWithCaret("1.4000", 6, { currency: "COP", previous: "1.400" })).toEqual({ value: "14.000", caret: 6 });
    expect(formatMoneyInputWithCaret("1.400.0005", 10, { currency: "COP", previous: "1.400.000" })).toEqual({ value: "14.000.005", caret: 10 });
    expect(formatMoneyInputWithCaret("1.400.000,5", 11, { currency: "COP", previous: "1.400.000" })).toEqual({
      value: "1.400.000,5",
      caret: 11,
    });
  });

  it("keeps the caret after the typed digit when grouping inserts separators", () => {
    setCurrentCurrency("COP");
    expect(formatMoneyInputWithCaret("1234", 1, { currency: "COP" })).toEqual({ value: "1.234", caret: 1 });
    expect(formatMoneyInputWithCaret("1234", 4, { currency: "COP" })).toEqual({ value: "1.234", caret: 5 });
    expect(formatMoneyInputWithCaret("12.", 3, { currency: "COP" })).toEqual({ value: "12,", caret: 3 });
    expect(formatMoneyInputWithCaret("12.5", 4, { currency: "COP" })).toEqual({ value: "12,5", caret: 4 });
  });
});

describe("parseMoneyInput", () => {
  it("never reads a grouped amount as 1.4", () => {
    expect(parseMoneyInput("1.400.000", { currency: "COP" })).toBe(1_400_000);
    expect(parseMoneyInput("1.400.000", { currency: "COP" })).not.toBe(1.4);
    // Even outside COP, a full grouping pattern is thousands, not 1.4.
    expect(parseMoneyInput("1.400.000", { currency: "EUR" })).toBe(1_400_000);
  });

  it("parses COP grouping and comma decimals", () => {
    expect(parseMoneyInput("1.400.000,50", { currency: "COP" })).toBe(1_400_000.5);
    expect(parseMoneyInput("1.400.000,00", { currency: "COP" })).toBe(1_400_000);
    expect(parseMoneyInput("1.250,5", { currency: "COP" })).toBe(1250.5);
    expect(parseMoneyInput("1.400", { currency: "COP" })).toBe(1400);
    expect(parseMoneyInput("1250.5", { currency: "COP" })).toBe(1250.5);
    expect(parseMoneyInput("123456789,89", { currency: "COP" })).toBe(123_456_789.89);
  });

  it("keeps expressions working with grouped numbers", () => {
    expect(parseMoneyInput("100+25", { currency: "COP" })).toBe(125);
    expect(parseMoneyInput("1.400.000+50.000", { currency: "COP" })).toBe(1_450_000);
    expect(parseMoneyInput("1.000+2×500,50", { currency: "COP" })).toBe(2001);
    expect(parseMoneyInput("3×75", { currency: "COP" })).toBe(225);
  });

  it("handles negatives and rejects invalid text", () => {
    expect(parseMoneyInput("-1.400.000", { currency: "COP" })).toBe(-1_400_000);
    expect(parseMoneyInput("", { currency: "COP" })).toBeNull();
    expect(parseMoneyInput("abc", { currency: "COP" })).toBeNull();
    expect(parseMoneyInput("1,2,3", { currency: "COP" })).toBeNull();
    expect(parseMoneyInput("1.2.3", { currency: "COP" })).toBeNull();
  });

  it("keeps EUR/USD/GBP input behaviour without grouping", () => {
    setCurrentCurrency("EUR");
    expect(formatMoneyInput("1400000")).toBe("1400000");
    expect(formatMoneyInput("12.5")).toBe("12.5");
    expect(parseMoneyInput("12.5")).toBe(12.5);
    expect(parseMoneyInput("1.234,56")).toBe(1234.56);
    expect(formatMoneyInput("12-5", { canonicalOperators: true })).toBe("12−5");
    expect(formatMoneyInput("12.5", { decimalCommaOnly: true })).toBe("12,5");
  });
});

describe("format/parse round trips", () => {
  const values = [0, 1, 12, 123, 1234, 1250.5, 99999.99, 1_400_000, 123_456_789, 1_234_567.89, 999_999_999.99];

  it("round-trips COP amounts of every size", () => {
    setCurrentCurrency("COP");
    for (const value of values) {
      const raw = String(value).replace(".", ",");
      const formatted = formatMoneyInput(raw);
      expect(parseMoneyInput(formatted, { currency: "COP" })).toBeCloseTo(value, 2);
      // Formatting is idempotent.
      expect(formatMoneyInput(formatted)).toBe(formatted);
    }
  });

  it("round-trips a pasted 1.400.000", () => {
    setCurrentCurrency("COP");
    const formatted = formatMoneyInput("1.400.000");
    expect(formatted).toBe("1.400.000");
    expect(parseMoneyInput(formatted, { currency: "COP" })).toBe(1_400_000);
  });
});
