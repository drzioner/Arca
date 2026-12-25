import { describe, expect, it } from "vitest";
import {
  buildBudgetPacingConcept,
  buildCardFullVsMinConcept,
  buildDebtCostConcept,
  buildEffectiveRateConcept,
  buildEmergencyCushionConcept,
  buildFixedCommitmentsConcept,
  buildPayYourselfFirstConcept,
  compactConcepts,
} from "@/lib/money-concepts";
import type { SafeToSpend } from "@/lib/safe-to-spend";

function makeSafeToSpend(overrides: Partial<SafeToSpend> = {}): SafeToSpend {
  return {
    target: 1000,
    spent: 600,
    reserved: 100,
    reservedEstimated: false,
    amount: 300,
    perDay: 20,
    resetsOn: "2026-02-01",
    elapsed: 0.3,
    even: 350,
    billsSpent: 100,
    totalDays: 30,
    pace: "fast",
    ...overrides,
  };
}

describe("buildEmergencyCushionConcept", () => {
  it("uses essential spending when available", () => {
    const result = buildEmergencyCushionConcept({
      liquidSavings: 3000,
      avgEssentialMonthly: 1000,
      avgAllMonthly: 1500,
      targetMonths: 6,
    });
    expect(result).toEqual({
      id: "learnEmergencyCushion",
      liquidSavings: 3000,
      monthlySpending: 1000,
      monthsCovered: 3,
      targetMonths: 6,
      targetAmount: 6000,
      gapAmount: 3000,
      basis: "essential",
    });
  });

  it("falls back to total monthly spending when essential is missing or zero", () => {
    const result = buildEmergencyCushionConcept({
      liquidSavings: 4500,
      avgEssentialMonthly: 0,
      avgAllMonthly: 1500,
    });
    expect(result?.basis).toBe("all");
    expect(result?.monthsCovered).toBe(3);
    expect(result?.gapAmount).toBe(4500);
  });

  it("returns zero gap when savings meet or exceed the target", () => {
    const result = buildEmergencyCushionConcept({
      liquidSavings: 10000,
      avgEssentialMonthly: 1200,
      avgAllMonthly: 2000,
    });
    expect(result?.gapAmount).toBe(0);
    expect(result?.monthsCovered).toBe(8.3);
  });

  it("handles zero liquid savings honestly without dividing by zero", () => {
    const result = buildEmergencyCushionConcept({
      liquidSavings: 0,
      avgEssentialMonthly: 1000,
      avgAllMonthly: 1500,
    });
    expect(result?.monthsCovered).toBe(0);
    expect(result?.gapAmount).toBe(6000);
  });

  it("returns null on missing, negative, zero spending or NaN inputs", () => {
    expect(buildEmergencyCushionConcept({ liquidSavings: null, avgEssentialMonthly: 1000, avgAllMonthly: 1000 })).toBeNull();
    expect(buildEmergencyCushionConcept({ liquidSavings: -10, avgEssentialMonthly: 1000, avgAllMonthly: 1000 })).toBeNull();
    expect(buildEmergencyCushionConcept({ liquidSavings: 1000, avgEssentialMonthly: 0, avgAllMonthly: 0 })).toBeNull();
    expect(buildEmergencyCushionConcept({ liquidSavings: 1000, avgEssentialMonthly: Number.NaN, avgAllMonthly: null })).toBeNull();
    expect(buildEmergencyCushionConcept({ liquidSavings: Number.POSITIVE_INFINITY, avgEssentialMonthly: 1000, avgAllMonthly: 1000 })).toBeNull();
  });
});

describe("buildDebtCostConcept", () => {
  it("splits the next payment into interest and principal and simulates a small extra", () => {
    const result = buildDebtCostConcept({
      debts: [
        { id: 1, name: "Personal loan", balance: 5000, payment: 200, annualRate: 18 },
        { id: 2, name: "Interest-free", balance: 1000, payment: 100, annualRate: 0 },
      ],
      currency: "EUR",
    });
    expect(result).not.toBeNull();
    expect(result?.debtId).toBe(1);
    expect(result?.monthlyInterest).toBe(75);
    expect(result?.principalPart).toBe(125);
    expect(result?.interestSharePct).toBe(38);
    expect(result?.coversInterest).toBe(true);
    expect(result?.smallExtra).toBe(50);
    expect((result?.monthsSaved ?? 0) > 0).toBe(true);
    expect((result?.interestSaved ?? 0) > 0).toBe(true);
  });

  it("scales the small extra payment for COP", () => {
    const result = buildDebtCostConcept({
      debts: [{ id: 1, name: "Loan", balance: 10_000_000, payment: 400_000, annualRate: 24 }],
      currency: "COP",
    });
    expect(result?.smallExtra).toBe(50_000);
    expect((result?.interestSaved ?? 0) > 0).toBe(true);
  });

  it("handles a payment that does not cover interest without showing fake savings", () => {
    const result = buildDebtCostConcept({
      debts: [{ id: 1, name: "Card", balance: 5000, payment: 50, annualRate: 24 }],
      currency: "EUR",
    });
    expect(result?.coversInterest).toBe(false);
    expect(result?.smallExtra).toBeNull();
    expect(result?.monthsSaved).toBeNull();
    expect(result?.interestSaved).toBeNull();
  });

  it("caps payment at balance + interest and skips savings when a simulation does not finish", () => {
    const payoffThisMonth = buildDebtCostConcept({
      debts: [{ id: 1, name: "Almost paid", balance: 100, payment: 500, annualRate: 12 }],
      currency: "EUR",
    });
    expect(payoffThisMonth).not.toBeNull();
    expect(payoffThisMonth?.monthlyInterest).toBe(1);
    expect(payoffThisMonth?.payment).toBe(101);
    expect(payoffThisMonth?.principalPart).toBe(100);
    expect(payoffThisMonth?.interestSharePct).toBe(1);

    // Extremely slow payoff that exceeds the 600-month simulation cap: no fake savings.
    const exceedsCap = buildDebtCostConcept({
      debts: [{ id: 1, name: "Perpetual", balance: 100_000, payment: 1000.5, annualRate: 12 }],
      currency: "EUR",
    });
    expect(exceedsCap?.coversInterest).toBe(true);
    expect(exceedsCap?.smallExtra).toBeNull();
    expect(exceedsCap?.monthsSaved).toBeNull();
    expect(exceedsCap?.interestSaved).toBeNull();
  });

  it("returns null when no debt carries interest, balance, or payment", () => {
    expect(buildDebtCostConcept({ debts: [], currency: "EUR" })).toBeNull();
    expect(buildDebtCostConcept({ debts: [{ id: 1, balance: 1000, payment: 100, annualRate: 0 }], currency: "EUR" })).toBeNull();
    expect(buildDebtCostConcept({ debts: [{ id: 1, balance: 0, payment: 100, annualRate: 12 }], currency: "EUR" })).toBeNull();
    expect(buildDebtCostConcept({ debts: [{ id: 1, balance: 1000, payment: 0, annualRate: 12 }], currency: "EUR" })).toBeNull();
    expect(buildDebtCostConcept({ debts: [{ id: 1, balance: Number.NaN, payment: 100, annualRate: 12 }], currency: "EUR" })).toBeNull();
  });
});

describe("buildEffectiveRateConcept", () => {
  it("converts E.A. to monthly and shows compounding difference", () => {
    const result = buildEffectiveRateConcept({ effectiveAnnualPercent: 29.22, label: "Card A" });
    expect(result).not.toBeNull();
    expect(result?.label).toBe("Card A");
    expect(result?.effectiveAnnualPct).toBe(29.22);
    expect(result?.monthlyPct).toBe(2.16);
    expect(result?.compoundingDiffPct).toBeGreaterThan(3);
  });

  it("converts annual nominal percent to E.A. and monthly", () => {
    const result = buildEffectiveRateConcept({ annualNominalPercent: 24 });
    expect(result).not.toBeNull();
    expect(result?.monthlyPct).toBe(2);
    expect(result?.simpleAnnualPct).toBe(24);
    expect(result?.effectiveAnnualPct).toBe(26.82);
    expect(result?.compoundingDiffPct).toBe(2.82);
  });

  it("returns null for missing, zero, negative, or NaN rates", () => {
    expect(buildEffectiveRateConcept({})).toBeNull();
    expect(buildEffectiveRateConcept({ effectiveAnnualPercent: 0 })).toBeNull();
    expect(buildEffectiveRateConcept({ annualNominalPercent: -5 })).toBeNull();
    expect(buildEffectiveRateConcept({ effectiveAnnualPercent: Number.NaN })).toBeNull();
  });
});

describe("buildFixedCommitmentsConcept", () => {
  it("computes share of income and classifies comfortable, moderate, heavy", () => {
    expect(buildFixedCommitmentsConcept({ income: 2000, fixedMonthly: 600 })).toEqual({
      id: "learnFixedCommitments",
      income: 2000,
      fixedMonthly: 600,
      sharePct: 30,
      leftForVariable: 1400,
      status: "comfortable",
    });
    expect(buildFixedCommitmentsConcept({ income: 2000, fixedMonthly: 1000 })?.status).toBe("moderate");
    expect(buildFixedCommitmentsConcept({ income: 2000, fixedMonthly: 1300 })?.status).toBe("heavy");
  });

  it("handles fixed commitments exceeding income without NaN", () => {
    const result = buildFixedCommitmentsConcept({ income: 1000, fixedMonthly: 1200 });
    expect(result?.sharePct).toBe(120);
    expect(result?.leftForVariable).toBe(-200);
    expect(result?.status).toBe("heavy");
  });

  it("returns null when income or fixed commitments are missing or zero", () => {
    expect(buildFixedCommitmentsConcept({ income: 0, fixedMonthly: 500 })).toBeNull();
    expect(buildFixedCommitmentsConcept({ income: 2000, fixedMonthly: 0 })).toBeNull();
    expect(buildFixedCommitmentsConcept({ income: null, fixedMonthly: 500 })).toBeNull();
    expect(buildFixedCommitmentsConcept({ income: 2000, fixedMonthly: Number.NaN })).toBeNull();
  });
});

describe("buildBudgetPacingConcept", () => {
  it("reports fast day-to-day pacing without counting fixed bills as overspending", () => {
    const result = buildBudgetPacingConcept({
      figures: makeSafeToSpend(),
      daysLeft: 15,
    });
    expect(result).toEqual({
      id: "learnBudgetPacing",
      isOver: false,
      overCommitted: false,
      committedAmount: 700,
      committedPct: 70,
      overAmount: 0,
      spentPct: 63,
      elapsedPct: 30,
      aheadAmount: 250,
      perDay: 20,
      daysLeft: 15,
    });
  });

  it("reports over-budget state even on day 0 and flags over-committed bills distinctly", () => {
    const result = buildBudgetPacingConcept({
      figures: makeSafeToSpend({ pace: "over", spent: 1100, elapsed: 0, even: 100, amount: -100, perDay: 0 }),
      daysLeft: 20,
    });
    expect(result?.isOver).toBe(true);
    expect(result?.overCommitted).toBe(false);
    expect(result?.aheadAmount).toBe(1000);
    expect(result?.perDay).toBe(0);

    const billsOver = buildBudgetPacingConcept({
      figures: makeSafeToSpend({
        target: 1000,
        spent: 0,
        billsSpent: 0,
        reserved: 1200,
        even: 0,
        amount: -200,
        elapsed: 0,
        perDay: 0,
        pace: "over",
      }),
      daysLeft: 30,
    });
    expect(billsOver?.isOver).toBe(true);
    expect(billsOver?.overCommitted).toBe(true);
    expect(billsOver?.committedAmount).toBe(1200);
    expect(billsOver?.committedPct).toBe(120);
    expect(billsOver?.overAmount).toBe(200);
  });

  it("shows fast pacing on day 1 (elapsed === 0) when spending exceeds even pace", () => {
    const dayOne = buildBudgetPacingConcept({
      figures: makeSafeToSpend({ elapsed: 0, spent: 200, even: 50, pace: "fast" }),
      daysLeft: 30,
    });
    expect(dayOne).not.toBeNull();
    expect(dayOne?.isOver).toBe(false);
    expect(dayOne?.aheadAmount).toBe(150);
  });

  it("returns null when on pace, ended, missing, or not ahead of even pace", () => {
    expect(buildBudgetPacingConcept({ figures: makeSafeToSpend({ pace: "onPace" }), daysLeft: 15 })).toBeNull();
    expect(buildBudgetPacingConcept({ figures: makeSafeToSpend(), daysLeft: 15, ended: true })).toBeNull();
    expect(buildBudgetPacingConcept({ figures: null, daysLeft: 15 })).toBeNull();
    expect(buildBudgetPacingConcept({ figures: makeSafeToSpend({ elapsed: -0.1 }), daysLeft: 30 })).toBeNull();
    expect(buildBudgetPacingConcept({ figures: makeSafeToSpend({ spent: 300, even: 350 }), daysLeft: 15 })).toBeNull();
    expect(buildBudgetPacingConcept({ figures: makeSafeToSpend({ target: 0 }), daysLeft: 15 })).toBeNull();
  });
});

describe("buildCardFullVsMinConcept", () => {
  it("computes carried balance and estimated first-month interest when rate is known", () => {
    const result = buildCardFullVsMinConcept({
      cardName: "Blue Card",
      totalPayment: 1000,
      minimumPayment: 200,
      payByDate: "2026-01-15",
      deferredEaPercent: 26.8242,
    });
    expect(result).toEqual({
      id: "learnCardFullVsMin",
      cardName: "Blue Card",
      totalPayment: 1000,
      minimumPayment: 200,
      carriedBalance: 800,
      payByDate: "2026-01-15",
      effectiveAnnualPct: 26.82,
      monthlyInterestEstimate: 16,
    });
  });

  it("works without a stored rate without inventing one", () => {
    const result = buildCardFullVsMinConcept({
      cardName: "Card",
      totalPayment: 500,
      minimumPayment: 50,
    });
    expect(result?.carriedBalance).toBe(450);
    expect(result?.monthlyInterestEstimate).toBeNull();
    expect(result?.effectiveAnnualPct).toBeNull();
  });

  it("returns null when minimum equals/exceeds total or data is missing", () => {
    expect(buildCardFullVsMinConcept({ cardName: "Card", totalPayment: 500, minimumPayment: 500 })).toBeNull();
    expect(buildCardFullVsMinConcept({ cardName: "Card", totalPayment: 500, minimumPayment: 600 })).toBeNull();
    expect(buildCardFullVsMinConcept({ cardName: "Card", totalPayment: 500, minimumPayment: null })).toBeNull();
    expect(buildCardFullVsMinConcept({ cardName: "Card", totalPayment: 0, minimumPayment: 0 })).toBeNull();
    expect(buildCardFullVsMinConcept({ cardName: "Card", totalPayment: Number.NaN, minimumPayment: 50 })).toBeNull();
  });
});

describe("buildPayYourselfFirstConcept", () => {
  it("triggers shortly before and shortly after payday", () => {
    expect(buildPayYourselfFirstConcept({
      income: 2500,
      daysToPayday: 2,
      daysSincePayday: null,
      plannedMonthlySaving: 300,
      savedThisPeriod: 100,
      hasGoals: true,
    })).toEqual({
      id: "learnPayYourselfFirst",
      income: 2500,
      timing: "before",
      days: 2,
      suggestedTenPct: 250,
      plannedMonthlySaving: 300,
      savedThisPeriod: 100,
      hasGoals: true,
    });

    const after = buildPayYourselfFirstConcept({
      income: 2000,
      daysToPayday: 25,
      daysSincePayday: 3,
    });
    expect(after?.timing).toBe("after");
    expect(after?.days).toBe(3);
    expect(after?.suggestedTenPct).toBe(200);
    expect(after?.plannedMonthlySaving).toBeNull();
  });

  it("returns null outside the payday window or without income", () => {
    expect(buildPayYourselfFirstConcept({ income: 2000, daysToPayday: 10, daysSincePayday: 15 })).toBeNull();
    expect(buildPayYourselfFirstConcept({ income: 0, daysToPayday: 1, daysSincePayday: null })).toBeNull();
    expect(buildPayYourselfFirstConcept({ income: null, daysToPayday: 1, daysSincePayday: null })).toBeNull();
    expect(buildPayYourselfFirstConcept({ income: Number.NaN, daysToPayday: 1, daysSincePayday: 0 })).toBeNull();
  });
});

describe("compactConcepts", () => {
  it("drops null entries while preserving priority order", () => {
    const first = buildFixedCommitmentsConcept({ income: 2000, fixedMonthly: 800 });
    const second = buildEffectiveRateConcept({ annualNominalPercent: 24 });
    expect(compactConcepts([null, first, undefined, second]).map((c) => c.id)).toEqual([
      "learnFixedCommitments",
      "learnEffectiveRate",
    ]);
  });
});
