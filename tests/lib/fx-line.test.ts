import { describe, expect, it } from "vitest";
import { fxLine } from "@/lib/fx-line";

const ROW = { amount: 172284.5, originalAmount: 50, originalCurrency: "USD", fxRate: 3445.69, fxRateDate: "2026-12-20" };

describe("fxLine", () => {
  it("formats the original amount and the rate date for the UI locale", () => {
    expect(fxLine(ROW, "en")).toEqual({ original: "US$ 50.00", date: "20 Dec 2026", estimated: true });
    expect(fxLine(ROW, "es")?.original).toBe("US$ 50,00");
    expect(fxLine(ROW, "es")?.date).toMatch(/^20 de dic/);
  });

  it("is no longer an estimate once a statement amount replaced the conversion", () => {
    expect(fxLine({ ...ROW, amount: 173900 }, "en")?.estimated).toBe(false);
  });

  it("is absent on a domestic row", () => {
    expect(fxLine({ ...ROW, originalCurrency: null }, "en")).toBeNull();
  });
});
