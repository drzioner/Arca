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
import { effectiveAnnualToNominal } from "@/lib/debt-rate";
import { simulatePayoff } from "@/lib/debt-simulate";
import { computeDebt, computeDebtBillEndDate, computeDebtPayoffSchedule, debtBalance, debtBillPeriod, firstOutstandingMonth } from "@/app/debts/debt-shared";
import type { Debt } from "@/db/schema";

function debt(overrides: Partial<Debt> = {}): Debt {
  return {
    id: 1, name: "Loan", direction: "owe", startingBalance: 1200, originalAmount: null, minimumPayment: 100, interestRate: null,
    startMonth: "2026-12", startDate: "2026-12-15", balanceDate: "2026-12-22", endMonth: null,
    termMonths: null, monthlyCharges: 0, reportedPayment: null,
    firstPaymentMonth: null, rateType: "fixed", rateHistory: null, instalmentType: "fixed",
    color: null, icon: null, notes: null, bankId: null, fromMovements: false, ...overrides,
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

describe("contracted term with insurance and other charges", () => {
  // Hand-computed example: 50,000,000 at 19.27% E.A., 60 months, 200,000 a month of
  // insurance and other charges. Monthly rate = (1 + 0.1927)^(1/12) - 1 = 1.4793324%;
  // capital-and-interest instalment 1,262,935.15; total payment 1,462,935.15.
  const ea = effectiveAnnualToNominal(19.27);
  const base = debt({
    startingBalance: 50_000_000,
    minimumPayment: 1_462_935.15,
    interestRate: ea,
    startDate: "2026-12-15",
    startMonth: "2026-12",
    balanceDate: "2026-12-22",
    firstPaymentMonth: "2027-01",
    endMonth: "2031-12",
    termMonths: 60,
    monthlyCharges: 200_000,
  });

  it("uses the contracted term and splits only payment minus charges", () => {
    const schedule = instalmentSchedule(base, 50_000_000);
    expect(schedule).toHaveLength(60);
    expect(schedule[0]).toEqual({ amount: 1_462_935.15, interest: 739_666.22, principal: 523_268.93, balanceAfter: 49_476_731.07, charges: 200_000 });
    expect(schedule[58]).toEqual({ amount: 1_462_935.15, interest: 36_552.93, principal: 1_226_382.22, balanceAfter: 1_244_524.86, charges: 200_000 });
    // The last instalment absorbs the rounding remainder; charges never touch the balance.
    expect(schedule[59]).toEqual({ amount: 1_462_935.52, interest: 18_410.66, principal: 1_244_524.86, balanceAfter: 0, charges: 200_000 });
    const totalInterest = Math.round(schedule.reduce((s, e) => s + e.interest, 0) * 100) / 100;
    expect(totalInterest).toBe(25_776_109.37);
  });

  it("keeps months remaining, payoff date and interest on the term, not on the full payment", () => {
    const c = computeDebt(base, null);
    expect(c.currentBalance).toBe(50_000_000);
    expect(c.monthsRemaining).toBe(60);
    expect(c.instalment).toBe(1_462_935.15);
    expect(c.remainingInterest).toBe(25_776_109.37);
    expect(c.neverPaysOff).toBe(false);
    expect(`${c.lastPaymentDate!.getFullYear()}-${c.lastPaymentDate!.getMonth() + 1}-${c.lastPaymentDate!.getDate()}`).toBe("2031-12-15");
    expect(c.estimatedBalanceToday).toBe(50_000_000);
  });

  it("simulates the same term, charges and interest", () => {
    const sim = simulatePayoff([{
      id: 1,
      balance: 50_000_000,
      payment: 1_462_935.15,
      annualRate: ea,
      charges: 200_000,
      monthsLeft: 60,
    }]);
    expect(sim.months).toBe(60);
    expect(sim.interest).toBe(25_776_109.37);
    expect(sim.byDebt[0].payments[1]).toBe(1_462_935.15);
    expect(sim.byDebt[0].payments[60]).toBe(1_462_935.52);
  });

  it("charges never lower the balance even without interest", () => {
    const d = debt({ startingBalance: 1000, minimumPayment: 100, monthlyCharges: 20, balanceDate: "2026-04-15", startDate: "2026-01-15" });
    // One scheduled month (May): only 100 - 20 = 80 goes to the balance.
    expect(debtBalance(d, null, at("2026-05-20")).currentBalance).toBe(920);
  });

  it("estimates today's balance with daily interest since the last payment date", () => {
    // 15 days after the balance date: 50,000,000 × ((1.1927)^(1/365) − 1) × 15 = 362,182.58.
    vi.setSystemTime(at("2027-01-06"));
    const c = computeDebt(base, null);
    expect(c.currentBalance).toBe(50_000_000);
    expect(c.accrualDate).toBe("2026-12-22");
    expect(c.accruedDays).toBe(15);
    expect(c.accruedInterest).toBe(362_182.58);
    expect(c.estimatedBalanceToday).toBe(50_362_182.58);
    // With a payment recorded, accrual starts from that payment's date.
    const paid = { total: 1_462_935.15, byMonth: [{ month: "2026-12", amount: 1_462_935.15 }], lastPaidDate: "2027-01-02" };
    const after = computeDebt(base, paid);
    expect(after.accrualDate).toBe("2027-01-02");
    expect(after.accruedDays).toBe(4);
  });

  it("never writes off a term whose payment does not cover the interest", async () => {
    const ea = effectiveAnnualToNominal(19.27);
    const d = debt({
      startingBalance: 10_000_000,
      minimumPayment: 150_000,
      interestRate: ea,
      startDate: "2026-12-15",
      startMonth: "2026-12",
      balanceDate: "2026-12-22",
      firstPaymentMonth: "2027-01",
      endMonth: "2028-12",
      termMonths: 24,
      monthlyCharges: 100_000,
    });
    expect(instalmentSchedule(d, 10_000_000)).toEqual([]);
    expect(computeDebt(d, null)).toMatchObject({
      currentBalance: 10_000_000,
      monthsRemaining: null,
      neverPaysOff: true,
      lastPaymentDate: null,
      remainingInterest: 0,
    });
    expect(computeDebtPayoffSchedule(d, 10_000_000)).toEqual([]);

    const sim = simulatePayoff([{ id: 1, balance: 10_000_000, payment: 150_000, annualRate: ea, charges: 100_000, monthsLeft: 24 }]);
    expect(sim.months).toBeNull();
    expect(sim.byDebt[0].months).toBeNull();
    expect(sim.byDebt[0].balances.at(-1)!).toBeGreaterThan(10_000_000);

    const { projectNetWorth } = await import("@/lib/net-worth-forecast");
    const values = projectNetWorth({
      start: 0,
      months: 24,
      cashChange: () => 0,
      owe: [{ balance: 10_000_000, payment: 150_000, interestRate: ea, charges: 100_000, termMonths: 24 }],
      owedInIncome: [],
    });
    // The last term month does not erase the balance as a fake gain.
    expect(values.at(-1)! - values.at(-2)!).toBe(0);
  });

  it("falls back to normal amortisation once the contracted term has elapsed with a balance left", () => {
    vi.setSystemTime(at("2026-05-20"));
    const elapsed = debt({
      startingBalance: 1000,
      minimumPayment: 100,
      interestRate: 12,
      startDate: "2025-12-15",
      startMonth: "2025-12",
      balanceDate: "2025-12-15",
      firstPaymentMonth: "2026-01",
      endMonth: "2026-02",
      termMonths: 2,
    });
    const computed = computeDebt(elapsed, null);
    expect(computed.currentBalance).toBeGreaterThan(0);
    expect(computed.monthsRemaining).not.toBeNull();
    expect(computed.monthsRemaining!).toBeGreaterThan(0);
    expect(computed.neverPaysOff).toBe(false);
    expect(computed.lastPaymentDate).not.toBeNull();
    expect(computeDebtPayoffSchedule(elapsed, computed.currentBalance).length).toBe(computed.monthsRemaining);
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
