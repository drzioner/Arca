import { describe, expect, it } from "vitest";
import { computeFreeBreakdown, type FreeCategoryInput } from "@/lib/free-money-calc";
import {
  buildShortfallLevers,
  classifyPlanProgress,
  computePlannedReservation,
  cycleDaysCount,
  groupPaydayBills,
  isLongCycle,
  perDayAmount,
  roundForCurrency,
  suggestPaydayAllocations,
  type PaydayBillEntry,
} from "@/lib/payday-plan-calc";

const bill = (over: Partial<PaydayBillEntry> = {}): PaydayBillEntry => ({
  key: "recurring:1",
  source: "recurring",
  itemType: "bill",
  recurringItemId: 1,
  debtId: null,
  cardId: null,
  name: "Bill",
  amount: 100_000,
  estimated: false,
  dueDate: "2027-01-10",
  paid: false,
  unrecorded: false,
  categoryId: null,
  categoryName: null,
  categoryConfigKey: null,
  icon: null,
  iconColor: null,
  iconBackground: null,
  ...over,
});

describe("payday-plan-calc", () => {
  it("rounds whole pesos for COP and cents for EUR", () => {
    expect(roundForCurrency(123_456.6, "COP")).toBe(123_457);
    expect(roundForCurrency(123_456.4, "COP")).toBe(123_456);
    expect(roundForCurrency(123.456, "EUR")).toBe(123.46);
    expect(perDayAmount(1_000_000, 30, "COP")).toBe(33_333);
    expect(perDayAmount(100, 3, "EUR")).toBe(33.33);
  });

  it("detects long cycles (> 31 days)", () => {
    expect(cycleDaysCount("2026-12-30", "2027-01-30")).toBe(31);
    expect(isLongCycle(31)).toBe(false);
    expect(cycleDaysCount("2026-12-23", "2027-01-29")).toBe(37);
    expect(isLongCycle(37)).toBe(true);
    expect(cycleDaysCount("2027-01-15", "2027-01-15")).toBe(1);
  });

  it("computes reservation, partial release and full release without going negative", () => {
    expect(
      computePlannedReservation({
        cushionAmount: 300_000,
        cushionDone: 0,
        extraDebtAmount: 200_000,
        extraDebtDone: 0,
      }),
    ).toEqual({
      cushionReserved: 300_000,
      extraDebtReserved: 200_000,
      totalReserved: 500_000,
      cushionStatus: "pending",
      extraDebtStatus: "pending",
    });

    expect(
      computePlannedReservation({
        cushionAmount: 300_000,
        cushionDone: 150_000,
        extraDebtAmount: 200_000,
        extraDebtDone: 250_000,
      }),
    ).toEqual({
      cushionReserved: 150_000,
      extraDebtReserved: 0,
      totalReserved: 150_000,
      cushionStatus: "partial",
      extraDebtStatus: "done",
    });

    expect(
      computePlannedReservation({
        cushionAmount: 0,
        cushionDone: 0,
        extraDebtAmount: 0,
        extraDebtDone: 0,
      }),
    ).toEqual({
      cushionReserved: 0,
      extraDebtReserved: 0,
      totalReserved: 0,
      cushionStatus: "none",
      extraDebtStatus: "none",
    });
  });

  it("suggests zero cushion and extra when the cycle is short", () => {
    expect(
      suggestPaydayAllocations({
        baseFree: -250_000,
        currency: "COP",
        cushionGap: 5_000_000,
        hasHighestRateDebt: true,
        highestDebtBalance: 3_000_000,
      }),
    ).toEqual({ cushion: 0, extraDebt: 0 });
  });

  it("suggests stepped COP whole-peso amounts capped at gap and balance", () => {
    const out = suggestPaydayAllocations({
      baseFree: 1_550_000,
      currency: "COP",
      cushionGap: 100_000,
      hasHighestRateDebt: true,
      highestDebtBalance: 80_000,
    });
    expect(Number.isInteger(out.cushion)).toBe(true);
    expect(Number.isInteger(out.extraDebt)).toBe(true);
    expect(out.cushion).toBe(100_000);
    expect(out.extraDebt).toBe(80_000);
  });

  it("groups bills into home, family, subscriptions, debts and other", () => {
    const groups = groupPaydayBills([
      bill({ key: "r1", name: "Arriendo", amount: 1_200_000, categoryConfigKey: "Housing" }),
      bill({ key: "r2", name: "Apoyo padres", amount: 500_000 }),
      bill({ key: "r3", itemType: "subscription", name: "Streaming", amount: 35_000 }),
      bill({ key: "d1", source: "debt", itemType: "debt", name: "Préstamo carro", amount: 600_000 }),
      bill({ key: "r4", name: "Seguro mascota", amount: 70_000 }),
    ]);
    expect(groups.map((g) => g.key)).toEqual(["home", "family", "subscriptions", "debts", "other"]);
    expect(groups[0].total).toBe(1_200_000);
    expect(groups[1].total).toBe(500_000);
    expect(groups[2].total).toBe(35_000);
    expect(groups[3].total).toBe(600_000);
    expect(groups[4].total).toBe(70_000);
  });

  it("builds concrete shortfall levers from subscriptions and budgets above average", () => {
    const levers = buildShortfallLevers({
      bills: [
        bill({ key: "s1", recurringItemId: 10, itemType: "subscription", name: "Gym", amount: 120_000 }),
        bill({ key: "s2", recurringItemId: 11, itemType: "subscription", name: "Music", amount: 25_000 }),
        bill({ key: "b1", recurringItemId: 12, itemType: "bill", name: "Arriendo", amount: 1_000_000 }),
      ],
      categories: [
        { categoryId: 1, categoryName: "Salidas", limit: 400_000, avg3: 250_000 },
        { categoryId: 2, categoryName: "Mercado", limit: 500_000, avg3: 550_000 },
        { categoryId: 3, categoryName: "Transporte", limit: 300_000, avg3: 200_000 },
      ],
    });
    expect(levers.subscriptions.map((s) => s.name)).toEqual(["Gym", "Music"]);
    expect(levers.budgetsAboveAverage).toEqual([
      { categoryId: 1, categoryName: "Salidas", limit: 400_000, avg3: 250_000, saving: 150_000 },
      { categoryId: 3, categoryName: "Transporte", limit: 300_000, avg3: 200_000, saving: 100_000 },
    ]);
  });

  it("counts done and pending plan items for Home summary", () => {
    expect(
      classifyPlanProgress({
        cushionAmount: 200_000,
        cushionStatus: "done",
        extraDebtAmount: 100_000,
        extraDebtStatus: "pending",
      }),
    ).toEqual({ doneCount: 1, pendingCount: 1, totalCount: 2 });
  });

  it("keeps computeFreeBreakdown parity when planReservation is omitted and previews monthLimits", () => {
    const cat: FreeCategoryInput = {
      categoryId: 1,
      categoryName: "Mercado",
      parentCategoryId: null,
      icon: null,
      color: null,
      nonRecurring: 100_000,
      recurring: 0,
      pendingBills: 0,
      defaultBudget: 500_000,
      monthBudget: null,
      avg3: 450_000,
    };
    const withoutPlan = computeFreeBreakdown({
      categories: [cat],
      accounts: 2_000_000,
      bills: 300_000,
      hasOverall: false,
      recurringMode: "always",
    });
    expect(withoutPlan.planReservation).toBe(0);
    // 2.000.000 - 300.000 - 400.000 left = 1.300.000
    expect(withoutPlan.amount).toBe(1_300_000);

    const withPlan = computeFreeBreakdown({
      categories: [cat],
      monthLimits: { 1: 600_000 },
      accounts: 2_000_000,
      bills: 300_000,
      planReservation: 200_000,
      hasOverall: false,
      recurringMode: "always",
    });
    // 2.000.000 - 300.000 - 500.000 left - 200.000 plan = 1.000.000
    expect(withPlan.planReservation).toBe(200_000);
    expect(withPlan.amount).toBe(1_000_000);
  });
});
