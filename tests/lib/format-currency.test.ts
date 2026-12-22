import { afterEach, describe, expect, it } from "vitest";
import {
  SUPPORTED_CURRENCIES,
  currencySymbol,
  formatEur,
  formatEurSignFirst,
  formatEurWhole,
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

  it("formats COP in es-CO style without decimals on whole amounts", () => {
    setCurrentCurrency("COP");
    expect(getCurrentCurrency()).toBe("COP");
    expect(currencySymbol()).toBe("$");
    expect(formatEur(12500)).toBe("$12.500");
    expect(formatEur(1234567)).toBe("$1.234.567");
    expect(formatEur(12500.5)).toBe("$12.500,50");
    expect(formatEur(12500.75)).toBe("$12.500,75");
    expect(formatEurWhole(12500.6)).toBe("$12.501");
    expect(formatEur(-12500)).toBe("$-12.500");
    expect(formatEur(12500, true)).toBe("$+12.500");
    expect(formatEurSignFirst(-12500)).toBe("-$12.500");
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
