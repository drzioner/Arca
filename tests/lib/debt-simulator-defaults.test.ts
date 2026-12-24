// The extra-payment simulator starts at zero and scales its steps to the household currency.
import { describe, expect, it } from "vitest";
import { debtExtraMax, debtExtraStep, DEFAULT_DEBT_EXTRA } from "@/lib/debt-simulate";

describe("debt simulator defaults", () => {
  it("starts at zero instead of a euro-era amount", () => {
    expect(DEFAULT_DEBT_EXTRA).toBe(0);
  });

  it("uses a currency-scale step and ceiling", () => {
    expect(debtExtraStep("EUR")).toBe(10);
    expect(debtExtraStep("COP")).toBe(10_000);
    expect(debtExtraMax(100, "EUR")).toBe(500);
    expect(debtExtraMax(1_600_000, "COP")).toBe(1_600_000);
    expect(debtExtraMax(1_605_000, "COP")).toBe(1_610_000);
    expect(debtExtraMax(100, "USD")).toBe(500);
  });
});
