// Debts with repayment terms of their own: the three instalment types, the first payment
// month and a rate that changes. Debts without any of these are covered by debts.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  constantPrincipal,
  debtTermsProblem,
  firstScheduledMonth,
  instalmentSchedule,
  isEstimate,
  remainingTerm,
  withNewRate,
} from "@/lib/debt-terms";
import { amortizationSchedule, applyPayments, monthlyRate } from "@/lib/debt-interest";
import { simulatePayoff } from "@/lib/debt-simulate";
import { computeDebt, computeDebtBillEndDate, computeDebtPayoffSchedule, debtBalance, debtBillPeriod, firstOutstandingMonth } from "@/app/debts/debt-shared";
import type { Debt } from "@/db/schema";

function debt(overrides: Partial<Debt> = {}): Debt {
  return {
    id: 1, name: "Loan", direction: "owe", startingBalance: 1200, originalAmount: null, minimumPayment: 100, interestRate: null,
    startMonth: "2026-12", startDate: "2026-12-15", balanceDate: "2026-12-22", endMonth: null,
    firstPaymentMonth: null, rateType: "fixed", rateHistory: null, instalmentType: "fixed",
    color: null, icon: null, notes: null, bankId: null, ...overrides,
  };
}
const months = (d: Debt) => computeDebtPayoffSchedule(d, d.startingBalance).map((e) => `${e.date.getFullYear()}-${String(e.date.getMonth() + 1).padStart(2, "0")}`);
const at = (date: string) => new Date(`${date}T12:00:00`);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(at("2026-12-22"));
});
afterEach(() => vi.useRealTimers());

describe("fixed instalments", () => {
  it("are the schedule they always were", () => {
    const d = debt({ interestRate: 12 });
    expect(instalmentSchedule(d, 1200)).toEqual(amortizationSchedule(1200, 100, monthlyRate(12)));
    expect(computeDebt(d, null)).toMatchObject({ currentBalance: 1200, instalment: 100, principal: null, startsIn: 0, estimated: false });
    expect(months(d)[0]).toBe("2027-01");
    expect(debtBillPeriod(d)).toEqual({ startDate: "2026-12-15", dueDay: 15, endDate: computeDebtBillEndDate("2026-12-15", 1200, 100, 12) });
  });
});

describe("constant capital", () => {
  const d = debt({ instalmentType: "constant_capital", endMonth: "2027-11", interestRate: 12, minimumPayment: 112 });

  it("repays the same principal every month, the instalment going down", () => {
    const schedule = instalmentSchedule(d, 1200);
    expect(schedule).toHaveLength(12);
    expect(schedule.every((e) => e.principal === 100)).toBe(true);
    expect(schedule.slice(0, 3).map((e) => e.amount)).toEqual([112, 111, 110]);
    expect(schedule.at(-1)).toEqual({ amount: 101, interest: 1, principal: 100, balanceAfter: 0 });
    expect(computeDebt(d, null)).toMatchObject({ monthsRemaining: 12, neverPaysOff: false, instalment: 112, remainingInterest: 78 });
  });

  it("ends within the term when the principal doesn't divide evenly", () => {
    const thirds = debt({ instalmentType: "constant_capital", startingBalance: 1000, endMonth: "2027-02" });
    expect(constantPrincipal(thirds)).toBe(333.34);
    expect(instalmentSchedule(thirds, 1000).map((e) => e.amount)).toEqual([333.34, 333.34, 333.32]);
  });

  it("goes down by its principal over time, also when the linked bill has another amount", () => {
    expect(debtBalance(d, null, at("2027-03-20")).currentBalance).toBe(900);
    const progress = { total: 336, byMonth: [{ month: "2027-01", amount: 112 }, { month: "2027-02", amount: 112 }, { month: "2027-03", amount: 112 }] };
    expect(debtBalance(d, progress, at("2027-03-20")).currentBalance).toBe(900);
  });

  it("needs a term", () => {
    expect(debtTermsProblem({ instalmentType: "constant_capital", endMonth: null })).not.toBeNull();
    expect(debtTermsProblem({ instalmentType: "constant_capital", endMonth: "2027-11" })).toBeNull();
    expect(debtTermsProblem({ firstPaymentMonth: "2027-13" })).not.toBeNull();
    expect(debtTermsProblem({ rateType: "floating" })).not.toBeNull();
    expect(debtTermsProblem({ name: "x" })).toBeNull();
  });

  it("is paid off in the simulator in the same month as its own schedule", () => {
    const sim = simulatePayoff([{ id: 1, balance: 1200, payment: 112, annualRate: 12, principal: 100 }]);
    expect(sim.months).toBe(12);
    expect(sim.interest).toBe(78);
    expect(sim.byDebt[0].payments.slice(1, 4)).toEqual([112, 111, 110]);
  });
});

describe("irregular payments", () => {
  const d = debt({ instalmentType: "irregular" });

  it("projects from the minimum payment, marked as an estimate", () => {
    expect(isEstimate(d)).toBe(true);
    expect(computeDebt(d, null)).toMatchObject({ monthsRemaining: 12, estimated: true });
    expect(debtBillPeriod(d).endDate).toBeNull();
  });

  it("only goes down by what was really paid", () => {
    expect(debtBalance(d, null, at("2027-03-20")).currentBalance).toBe(1200);
    const paid = [{ date: "2027-01-10", amount: 70 }, { date: "2027-03-02", amount: 230.5 }];
    expect(debtBalance(d, null, at("2027-03-20"), paid).currentBalance).toBe(899.5);
  });

  it("accrues interest in the months without a payment", () => {
    const withRate = { ...d, interestRate: 12 };
    expect(debtBalance(withRate, null, at("2027-03-20"), [{ date: "2027-02-10", amount: 200 }]).currentBalance).toBe(applyPayments(1200, 0.01, [0, 200, 0]));
  });
});

describe("first payment month", () => {
  const later = debt({ firstPaymentMonth: "2027-04", interestRate: 12 });

  it("starts the schedule, the payoff date and the linked bills", () => {
    const n = instalmentSchedule(later, 1200).length;
    expect(months(later)[0]).toBe("2027-04");
    expect(months(later)).toHaveLength(n);
    const c = computeDebt(later, null);
    expect(c.startsIn).toBe(3);
    expect(`${c.lastPaymentDate!.getFullYear()}-${c.lastPaymentDate!.getMonth() + 1}-${c.lastPaymentDate!.getDate()}`).toBe("2028-4-15");
    expect(debtBillPeriod(later)).toEqual({ startDate: "2027-04-15", dueDay: 15, endDate: "2028-04-15" });
  });

  it("changes nothing before that month, and counts each payment once its day passed", () => {
    expect(debtBalance(later, null, at("2027-03-31")).currentBalance).toBe(1200);
    expect(debtBalance(later, null, at("2027-04-15")).currentBalance).toBe(1200);
    expect(debtBalance(later, null, at("2027-04-16")).currentBalance).toBe(1112);
    expect(firstOutstandingMonth(later, null, at("2027-04-16"))).toBe("2027-05");
    // The same with a linked bill: the empty months before it add no interest.
    const progress = { total: 100, byMonth: [{ month: "2027-01", amount: 0 }, { month: "2027-02", amount: 0 }, { month: "2027-03", amount: 0 }, { month: "2027-04", amount: 100 }] };
    expect(debtBalance(later, progress, at("2027-04-16")).currentBalance).toBe(1112);
  });

  it("never counts a payment the balance already includes", () => {
    // Paid on the 15th; the balance is from the 22nd.
    expect(firstScheduledMonth(debt({ firstPaymentMonth: "2026-06", startDate: "2026-05-15" }))).toBe("2027-01");
    // Paid on the 28th: this month's payment is still to come.
    expect(firstScheduledMonth(debt({ firstPaymentMonth: "2026-06", startDate: "2026-05-28" }))).toBe("2026-12");
  });

  it("counts the term from it, less the payments already made", () => {
    expect(remainingTerm(debt({ firstPaymentMonth: "2027-04", endMonth: "2028-03" }))).toBe(12);
    const halfway = debt({ firstPaymentMonth: "2026-01", startDate: "2025-12-15", endMonth: "2027-12", instalmentType: "constant_capital" });
    expect(remainingTerm(halfway)).toBe(12);
    expect(constantPrincipal(halfway)).toBe(100);
  });

  it("holds the payments back in the simulator too", () => {
    const sim = simulatePayoff([{ id: 1, balance: 300, payment: 100, annualRate: 12, startsIn: 2 }]);
    expect(sim.byDebt[0].payments.slice(0, 4)).toEqual([0, 0, 0, 100]);
    expect(sim.byDebt[0].interestByMonth.slice(1, 4)).toEqual([0, 0, 3]);
  });
});

describe("a variable rate", () => {
  it("applies from its month on and leaves the months before alone", () => {
    const before = debt({ rateType: "variable", interestRate: 12, instalmentType: "irregular" });
    const after = { ...before, ...withNewRate(before, 24, "2027-03") };
    expect(after.interestRate).toBe(24);
    expect(JSON.parse(after.rateHistory!)).toEqual([{ until: "2027-02", rate: 12 }]);
    // January and February at 1%, March at 2%.
    expect(debtBalance(before, null, at("2027-02-20")).currentBalance).toBe(1224.12);
    expect(debtBalance(after, null, at("2027-02-20")).currentBalance).toBe(1224.12);
    expect(debtBalance(after, null, at("2027-03-20")).currentBalance).toBe(1248.6);
  });

  it("keeps one entry per stretch and none for a change before any month was charged", () => {
    const fresh = debt({ rateType: "variable", interestRate: 12 });
    expect(withNewRate(fresh, 15, "2026-12")).toEqual({ interestRate: 15, rateHistory: null });
    const march = { ...fresh, ...withNewRate(fresh, 15, "2027-03") };
    // Corrected in the same month: March still has one rate, the last one typed.
    const corrected = { ...march, ...withNewRate(march, 16, "2027-03") };
    expect(JSON.parse(corrected.rateHistory!)).toEqual([{ until: "2027-02", rate: 12 }]);
    const may = withNewRate(corrected, 18, "2027-05");
    expect(JSON.parse(may.rateHistory!)).toEqual([{ until: "2027-02", rate: 12 }, { until: "2027-04", rate: 16 }]);
  });
});
