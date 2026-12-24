import { describe, expect, it } from "vitest";
import { monthlyRate, payoffMonths } from "@/lib/debt-interest";
import {
  accruedInterestEstimate,
  amortizedInstalment,
  dailyRateFromNominal,
  effectiveAnnualToNominal,
  endMonthFromTerm,
  monthlyPercentToNominal,
  nominalToEffectiveAnnual,
  nominalToMonthlyPercent,
  quoteToStoredNominal,
  storedNominalToQuote,
  termMonthsFromEndMonth,
} from "@/lib/debt-rate";

describe("debt rate quotes", () => {
  it("converts 19.27% E.A. to 1.4793% monthly and 17.75% nominal", () => {
    const monthly = nominalToMonthlyPercent(effectiveAnnualToNominal(19.27));
    const nominal = effectiveAnnualToNominal(19.27);
    expect(monthly).toBeCloseTo(1.4793324, 6);
    expect(Number(monthly.toFixed(4))).toBe(1.4793);
    expect(Number(nominal.toFixed(2))).toBe(17.75);
    expect(nominal).toBeCloseTo(17.751989, 5);
  });

  it("converts monthly 1.4793% to 17.7516% nominal", () => {
    const nominal = monthlyPercentToNominal(1.4793);
    expect(nominal).toBeCloseTo(17.7516, 6);
    expect(Number(quoteToStoredNominal(19.27, "ea").toFixed(2))).toBe(17.75);
  });

  it("round trips E.A. and monthly through the stored nominal rate", () => {
    for (const ea of [0, 5, 12.5, 19.27, 24.99, 45]) {
      const stored = quoteToStoredNominal(ea, "ea");
      expect(storedNominalToQuote(stored, "ea")).toBeCloseTo(ea, 9);
    }
    for (const monthly of [0, 0.5, 1.4793, 2.25, 3]) {
      const stored = quoteToStoredNominal(monthly, "monthly");
      expect(stored).toBeCloseTo(monthly * 12, 10);
      expect(storedNominalToQuote(stored, "monthly")).toBeCloseTo(monthly, 10);
    }
    const stored = 17.75198916334615;
    expect(nominalToEffectiveAnnual(stored)).toBeCloseTo(19.27, 8);
    expect(nominalToMonthlyPercent(stored)).toBeCloseTo(1.4793324, 6);
  });

  it("treats blank, zero and nonsense rates as 0", () => {
    expect(effectiveAnnualToNominal(0)).toBe(0);
    expect(effectiveAnnualToNominal(-4)).toBe(0);
    expect(effectiveAnnualToNominal(Number.NaN)).toBe(0);
    expect(nominalToEffectiveAnnual(0)).toBe(0);
    expect(nominalToMonthlyPercent(-1)).toBe(0);
    expect(monthlyPercentToNominal(0)).toBe(0);
  });
});

describe("debt term to end_month", () => {
  it("stores end_month as start month + term − 1", () => {
    expect(endMonthFromTerm("2026-03-15", 1)).toBe("2026-03");
    expect(endMonthFromTerm("2026-03-15", 12)).toBe("2027-02");
    expect(endMonthFromTerm("2026-11-20", 3)).toBe("2027-01");
    expect(endMonthFromTerm("2026-12", 1)).toBe("2026-12");
    expect(endMonthFromTerm("2026-12-01", 13)).toBe("2027-12");
    expect(endMonthFromTerm("2026-01-31", 24)).toBe("2027-12");
    expect(endMonthFromTerm("2026-06-01", 0)).toBeNull();
  });

  it("recovers the term from an end month across year ends", () => {
    expect(termMonthsFromEndMonth("2026-11-20", "2027-01")).toBe(3);
    expect(termMonthsFromEndMonth("2026-03-15", "2027-02")).toBe(12);
    expect(termMonthsFromEndMonth("2026-12-01", "2026-12")).toBe(1);
    expect(termMonthsFromEndMonth("2026-12-01", "2026-11")).toBeNull();
    expect(termMonthsFromEndMonth("2026-12-01", null)).toBeNull();
  });
});

describe("daily accrual estimate", () => {
  it("derives the daily rate from the effective annual rate", () => {
    // 19.27% E.A.: (1.1927)^(1/365) - 1 = 0.0004829101104.
    const nominal = effectiveAnnualToNominal(19.27);
    expect(dailyRateFromNominal(nominal)).toBeCloseTo(0.0004829101104184552, 12);
    expect(dailyRateFromNominal(null)).toBe(0);
    expect(accruedInterestEstimate(50_000_000, nominal, 15)).toBe(362_182.58);
    expect(accruedInterestEstimate(50_000_000, nominal, 0)).toBe(0);
    expect(accruedInterestEstimate(0, nominal, 30)).toBe(0);
    expect(accruedInterestEstimate(50_000_000, null, 30)).toBe(0);
  });
});

describe("amortizedInstalment", () => {
  it("computes the instalment with rate 0 as balance / months", () => {
    expect(amortizedInstalment(1200, 12, 0)).toBe(100);
    expect(amortizedInstalment(1200, 12, null)).toBe(100);
    expect(amortizedInstalment(1000, 3, 0)).toBe(333.34);
    expect(amortizedInstalment(0, 12, 0)).toBeNull();
    expect(amortizedInstalment(1200, 0, 0)).toBeNull();
  });

  it("computes the instalment with interest and clears the term", () => {
    const nominal = effectiveAnnualToNominal(19.27);
    const payment = amortizedInstalment(1_000_000, 24, nominal);
    expect(payment).toBe(49804.36);
    expect(payoffMonths(1_000_000, payment!, monthlyRate(nominal))).toBe(24);
    expect(amortizedInstalment(10_000, 12, 12)).toBeCloseTo(888.49, 2);
    expect(payoffMonths(10_000, amortizedInstalment(10_000, 12, 12)!, monthlyRate(12))).toBe(12);
  });
});
