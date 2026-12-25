import { describe, expect, it } from "vitest";
import {
  EMPTY_CARD_COSTS,
  cardCost,
  eaToMonthly,
  instalmentPlan,
  isValidCostInput,
  monthlyToEa,
  parseCardCosts,
  paymentDates,
  type CardCosts,
  type CostInput,
  type CostResult,
} from "@/lib/card-cost";

// Invented amounts and rates throughout, except the published pair in "rates".
const card = (over: Partial<CardCosts["rates"]> = {}, rest: Partial<CardCosts> = {}): CardCosts => ({
  ...EMPTY_CARD_COSTS,
  ...rest,
  rates: { ...EMPTY_CARD_COSTS.rates, single: 0, deferred: 26.824179, advance: 26.824179, transfer: 12.682503, ...over },
});
const input = (over: Partial<CostInput> = {}): CostInput => ({ kind: "purchase", amount: 1_200_000, instalments: 12, channel: "app", ...over });
function cost(i: CostInput, c: CardCosts): CostResult {
  const result = cardCost(i, c);
  if ("missingRate" in result) throw new Error(`missing ${result.missingRate}`);
  return result;
}

describe("rates", () => {
  it("converts E.A. to monthly like the banks do, and back", () => {
    // Published by Bancolombia for December 2026: 29.2231% E.A., 2.1594% M.V.
    expect(eaToMonthly(29.2231)).toBeCloseTo(2.1594, 4);
    expect(monthlyToEa(2.1594)).toBeCloseTo(29.2231, 2);
    expect(eaToMonthly(26.824179)).toBeCloseTo(2, 5);
    expect([eaToMonthly(0), monthlyToEa(0)]).toEqual([0, 0]);
  });
});

describe("instalmentPlan", () => {
  it("follows the annuity formula with a fixed instalment", () => {
    const plan = instalmentPlan(1_200_000, 12, 26.824179, "fixed");
    // 1,200,000 × 0.02 / (1 − 1.02^−12) = 113,471.52
    expect(plan[0]).toEqual({ amount: 113_472, interest: 24_000, principal: 89_472, balanceAfter: 1_110_528 });
    expect(new Set(plan.slice(0, -1).map((p) => p.amount)).size).toBe(1);
    expect(Math.abs(plan[11].amount - plan[0].amount)).toBeLessThan(12);
  });

  it("repays the same principal every month with constant capital", () => {
    const plan = instalmentPlan(1_200_000, 12, 26.824179, "constant_capital");
    expect(plan.map((p) => p.principal)).toEqual(Array(12).fill(100_000));
    expect([plan[0].amount, plan[11].amount]).toEqual([124_000, 102_000]);
    // 0.02 × 100,000 × (12 + 11 + … + 1)
    expect(plan.reduce((s, p) => s + p.interest, 0)).toBe(156_000);
  });

  it.each(["fixed", "constant_capital"] as const)("always repays exactly the amount (%s)", (method) => {
    for (const amount of [1, 10, 99_999, 1_234_567, 1_000_000_000]) {
      for (const count of [1, 2, 7, 36, 60]) {
        for (const rate of [0, 0.5, 26.8, 200]) {
          const plan = instalmentPlan(amount, count, rate, method);
          expect(plan).toHaveLength(count);
          expect(plan.reduce((s, p) => s + p.principal, 0)).toBe(amount);
          expect(plan.at(-1)!.balanceAfter).toBe(0);
          expect(plan.every((p) => p.principal >= 0 && p.interest >= 0 && Number.isInteger(p.amount))).toBe(true);
        }
      }
    }
  });
});

describe("cardCost", () => {
  it("costs nothing at rate 0", () => {
    expect(cost(input({ amount: 1_000_000, instalments: 3 }), card({ deferred: 0 }))).toMatchObject({
      firstInstalment: 333_333, lastInstalment: 333_334, interest: 0, total: 1_000_000, extraPercent: 0, single: { interest: 0, total: 1_000_000 },
    });
  });

  it("uses the 1-instalment rate for a purchase in one, and says when it was assumed", () => {
    expect(cost(input({ instalments: 1 }), card())).toMatchObject({ firstInstalment: 1_200_000, interest: 0, total: 1_200_000, singleRateAssumed: false });
    expect(cost(input({ instalments: 1 }), card({ single: null }))).toMatchObject({ interest: 0, singleRateAssumed: true });
    expect(cost(input({ instalments: 1 }), card({ single: 26.824179 }))).toMatchObject({ interest: 24_000, total: 1_224_000 });
  });

  it("adds up 36 instalments and compares them with paying in one", () => {
    const result = cost(input({ instalments: 36 }), card({}, { method: "fixed" }));
    // 1,200,000 × 0.02 / (1 − 1.02^−36) = 47,079.43 a month
    expect(result.firstInstalment).toBe(47_079);
    // Whole pesos: less than one of rounding per instalment.
    expect(Math.abs(result.interest - (47_079.43 * 36 - 1_200_000))).toBeLessThan(36);
    expect(result.total).toBe(1_200_000 + result.interest);
    expect(result.extraPercent).toBeCloseTo(41.24, 1);
    expect(result.single).toEqual({ interest: 0, total: 1_200_000 });
  });

  it("never shows less with a fixed instalment than with constant capital", () => {
    for (const instalments of [2, 6, 36, 60]) {
      const fixed = cost(input({ instalments }), card({}, { method: "fixed" }));
      const capital = cost(input({ instalments }), card({}, { method: "constant_capital" }));
      expect(fixed.interest).toBeGreaterThan(capital.interest);
    }
  });

  it("charges an advance its channel's fee and interest from one instalment on", () => {
    const costs = card({}, { advanceFees: { app: 5_000, branch: 0 } });
    expect(cost(input({ kind: "advance", amount: 500_000, instalments: 1 }), costs)).toMatchObject({ interest: 10_000, fee: 5_000, total: 515_000, extraPercent: 3, feeUnknown: false });
    expect(cost(input({ kind: "advance", channel: "branch" }), costs)).toMatchObject({ fee: 0, feeUnknown: false });
    expect(cost(input({ kind: "advance", channel: "ownAtm" }), costs)).toMatchObject({ fee: 0, feeUnknown: true });
    // The fee is only an advance's.
    expect(cost(input({ kind: "transfer" }), costs)).toMatchObject({ fee: 0, feeUnknown: false });
  });

  it("uses the balance transfer rate, also for paying it back in one", () => {
    const result = cost(input({ kind: "transfer", instalments: 6 }), card());
    expect(result.rate).toBe(12.682503);
    expect(result.single.interest).toBe(12_000);
  });

  it("says which rate is missing instead of guessing one", () => {
    expect(cardCost(input(), EMPTY_CARD_COSTS)).toEqual({ missingRate: "deferred" });
    expect(cardCost(input({ kind: "advance", instalments: 1 }), EMPTY_CARD_COSTS)).toEqual({ missingRate: "advance" });
    expect(cardCost(input({ kind: "transfer" }), EMPTY_CARD_COSTS)).toEqual({ missingRate: "transfer" });
  });

  it("refuses input it can't calculate", () => {
    for (const bad of [{ amount: 0 }, { amount: -5 }, { amount: NaN }, { amount: 1.5 }, { amount: 2e9 }, { instalments: 0 }, { instalments: 61 }, { instalments: 2.5 }]) {
      expect(isValidCostInput(input(bad)), JSON.stringify(bad)).toBe(false);
      expect(() => cardCost(input(bad), card())).toThrow(RangeError);
    }
  });
});

describe("paymentDates", () => {
  it("takes the next statement and its due day", () => {
    expect(paymentDates("2026-12-10", 1, 15, 5)).toEqual({ first: "2027-01-05", last: "2027-01-05" });
    expect(paymentDates("2026-12-15", 3, 15, 5)).toEqual({ first: "2027-01-05", last: "2027-03-05" });
    expect(paymentDates("2026-12-16", 3, 15, 5)).toEqual({ first: "2027-02-05", last: "2027-04-05" });
    expect(paymentDates("2026-12-10", 2, 12, 28)).toEqual({ first: "2026-12-28", last: "2027-01-28" });
  });

  it("clamps to short months and needs both days", () => {
    expect(paymentDates("2027-01-31", 2, 31, 30)).toEqual({ first: "2027-02-28", last: "2027-03-30" });
    expect(paymentDates("2027-01-31", 2, null, 30)).toBeNull();
  });
});

describe("parseCardCosts", () => {
  const good = { rates: { single: 0, deferred: 25.5, advance: null }, advanceFees: { app: 7000.4, abroad: null }, monthlyFee: 20_000, method: "constant_capital" };

  it("keeps null apart from 0 and drops what it doesn't know", () => {
    expect(parseCardCosts({ ...good, balance: 5, rates: { ...good.rates, other: 1 } })).toEqual({
      rates: { single: 0, deferred: 25.5, advance: null, transfer: null, late: null },
      advanceFees: { app: 7000 },
      monthlyFee: 20_000,
      method: "constant_capital",
    });
  });

  it("refuses anything out of range or of another type", () => {
    for (const bad of [null, [], "x", { ...good, rates: { deferred: 292 } }, { ...good, rates: { deferred: -1 } }, { ...good, rates: { deferred: "25" } }, { ...good, advanceFees: { app: -1 } }, { ...good, monthlyFee: Infinity }, { ...good, method: "other" }]) {
      expect(parseCardCosts(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});
