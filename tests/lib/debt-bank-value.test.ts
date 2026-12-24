// Invented figures: the bank's payoff of 71.000.000 on day D, growing 33.500 a day.
import { describe, expect, it } from "vitest";
import { estimatePayoff, uniqueDebtPayments } from "@/lib/debt-bank-value";

const value = (id: number, date: string, amount: number) => ({ id, date, amount });
const base = { values: [value(1, "2026-12-10", 71_000_000)], payments: [], capital: 70_000_000, annualNominal: null, today: "2026-12-14" };

describe("estimatePayoff", () => {
  it("is null without a value on or before today", () => {
    expect(estimatePayoff({ ...base, values: [] })).toBeNull();
    expect(estimatePayoff({ ...base, today: "2026-12-09" })).toBeNull();
  });

  it("accrues the effective annual rate on the capital with a single value", () => {
    const e = estimatePayoff({ ...base, annualNominal: 18 })!;
    const daily = 70_000_000 * (Math.pow(1 + 0.015, 12 / 365) - 1);
    expect(e.accrualSource).toBe("rate");
    expect(e.amount).toBeCloseTo(71_000_000 + daily * 4, 0);
  });

  it("uses the slope of the two last values when nothing was paid between them", () => {
    const e = estimatePayoff({ ...base, values: [value(1, "2026-12-01", 70_698_500), ...base.values], annualNominal: 18 })!;
    expect(e).toMatchObject({ accrualSource: "history", dailyAccrual: 33_500, amount: 71_134_000 });
  });

  it("falls back to the rate after a payment between the values, or on a wild slope", () => {
    const values = [value(1, "2026-12-01", 70_698_500), ...base.values];
    expect(estimatePayoff({ ...base, values, annualNominal: 18, payments: [{ date: "2026-12-05", amount: 1 }] })!.accrualSource).toBe("rate");
    expect(estimatePayoff({ ...base, values: [value(1, "2026-12-09", 60_000_000), ...base.values], annualNominal: 18 })!.accrualSource).toBe("rate");
  });

  it("subtracts payments from the value's own day on, and says which share its day", () => {
    const payments = [
      { date: "2026-12-09", amount: 5_000_000 },
      { date: "2026-12-10", amount: 1_000_000 },
      { date: "2026-12-12", amount: 2_000_000 },
      { date: "2026-12-20", amount: 3_000_000 },
    ];
    const e = estimatePayoff({ ...base, payments })!;
    expect(e).toMatchObject({ amount: 68_000_000, paid: 3_000_000, sameDayPayments: 1 });
  });
});

describe("uniqueDebtPayments", () => {
  const pay = (date: string, amount: number) => ({ date, amount });
  it("counts a payment once, however it was recorded", () => {
    const movements = [pay("2026-12-05", 2_000_000)];
    expect(uniqueDebtPayments(movements, [pay("2026-12-06", 2_000_000), pay("2026-12-06", 2_000_000)], [])).toHaveLength(2);
    expect(uniqueDebtPayments(movements, [], [pay("2026-12-15", 1_900_000)])).toEqual(movements);
    expect(uniqueDebtPayments([], [], [pay("2026-12-15", 1_900_000)])).toHaveLength(1);
  });
});
