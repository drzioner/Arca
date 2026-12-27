import { afterEach, describe, expect, it } from "vitest";
import {
  SUPPORTED_CURRENCIES,
  currencySymbol,
  formatEur,
  formatEurSignFirst,
  formatEurWhole,
  formatSignedEur,
  accountNumberSuffix,
  isInternalAccountNumber,
  maskAccountNumber,
  getCurrentCurrency,
  isSupportedCurrency,
  setCurrentCurrency,
} from "@/lib/format";

afterEach(() => setCurrentCurrency("EUR"));

describe("formatEur", () => {
  it("keeps EUR, USD and GBP exactly as before", () => {
    setCurrentCurrency("EUR");
    expect(formatEur(1234.56)).toBe("€1.234,56");
    expect(formatEur(1234)).toBe("€1.234,00");
    expect(formatEurWhole(1234.56)).toBe("€1.235");

    setCurrentCurrency("USD");
    expect(formatEur(1234)).toBe("$1.234,00");
    expect(formatEurWhole(1234.56)).toBe("$1.235");

    setCurrentCurrency("GBP");
    expect(formatEur(1234)).toBe("£1.234,00");
    expect(formatEurWhole(1234.56)).toBe("£1.235");
  });

  it("formats COP in es-CO style without decimals", () => {
    setCurrentCurrency("COP");
    expect(getCurrentCurrency()).toBe("COP");
    expect(currencySymbol()).toBe("$");
    expect(formatEur(12500)).toBe("$12.500");
    expect(formatEur(1234567)).toBe("$1.234.567");
    // Fractions round away, so no screen mixes cents and whole pesos.
    expect(formatEur(12500.5)).toBe("$12.501");
    expect(formatEur(-1897121.51)).toBe("$-1.897.122");
    expect(formatEur(-0.2)).toBe("$0");
    expect(formatEurWhole(12500.6)).toBe("$12.501");
    expect(formatEur(-12500)).toBe("$-12.500");
    expect(formatEur(12500, true)).toBe("$+12.500");
    expect(formatEurSignFirst(-12500)).toBe("-$12.500");
  });
  it("formats a signed string with the sign before the symbol", () => {
    setCurrentCurrency("COP");
    expect(formatSignedEur(-4200000)).toBe("−$4.200.000");
    expect(formatSignedEur(4200000, { sign: "always" })).toBe("+$4.200.000");
    expect(formatSignedEur(-12500)).toBe("−$12.500");
    expect(formatSignedEur(-12500, { whole: true })).toBe("−$12.500");
    expect(formatSignedEur(500000)).toBe("$500.000");
    setCurrentCurrency("EUR");
    expect(formatSignedEur(-4200)).toBe("−€4.200,00");
  });

  it("hides the internal account code of hand-kept accounts", () => {
    expect(accountNumberSuffix("CUSTOM-1")).toBeNull();
    expect(isInternalAccountNumber("CUSTOM-1")).toBe(true);
    expect(maskAccountNumber("CUSTOM-1")).toBe("");
    expect(accountNumberSuffix("NL91 INGB 0001 2345 67")).toBe("4567");
    expect(maskAccountNumber("NL91INGB0001234567")).toBe("••4567");
  });
});

describe("supported currencies", () => {
  it("includes COP with the $ symbol", () => {
    expect(SUPPORTED_CURRENCIES).toContainEqual({ code: "COP", symbol: "$" });
    expect(isSupportedCurrency("COP")).toBe(true);
    expect(isSupportedCurrency("XYZ")).toBe(false);
    setCurrentCurrency("XYZ");
    expect(getCurrentCurrency()).toBe("EUR");
  });
});
