/**
 * How a debt is repaid: when the first payment falls, whether its rate can move and what
 * each instalment is made of. Pure (no database), shared by the server and the forms.
 *
 * Everything here is opt-in. A debt without a first payment month, with a fixed rate and
 * fixed instalments (every debt from before these fields) keeps the maths in
 * debt-interest.ts and app/debts/debt-shared.ts exactly as they were.
 */
import type { Debt } from "@/db/schema";
import { amortizationSchedule, monthlyRate, type ScheduleEntry } from "@/lib/debt-interest";
import { addMonths, termMonthsFromEndMonth } from "@/lib/debt-rate";

/** "fixed": rarely or never changes. "variable": the lender moves it (DTF, IBR, UVR…). */
export const RATE_TYPES = ["fixed", "variable"] as const;
export type RateType = (typeof RATE_TYPES)[number];

/**
 * "fixed": the same amount every month. "constant_capital": the same principal every
 * month plus the interest on what is left, so the instalment decreases. "irregular": the
 * amount differs each month; what was really paid is recorded, and any projection uses
 * the minimum payment.
 */
export const INSTALMENT_TYPES = ["fixed", "constant_capital", "irregular"] as const;
export type InstalmentType = (typeof INSTALMENT_TYPES)[number];

/** A rate that applied up to and including `until` (YYYY-MM); see debts.rateHistory. */
export interface PastRate {
  until: string;
  rate: number;
}

export type DebtDates = { startMonth: string; startDate?: string | null; balanceDate?: string | null; firstPaymentMonth?: string | null };
export type DebtTerms = DebtDates &
  Pick<Debt, "startingBalance" | "minimumPayment" | "interestRate" | "endMonth" | "rateType" | "rateHistory" | "instalmentType">;

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
/** 100 years, like the payoff loop in debt-interest.ts. */
const MAX_MONTHS = 1200;

const round = (n: number) => Math.round(n * 100) / 100;

export function isMonth(value: unknown): value is string {
  return typeof value === "string" && MONTH.test(value);
}

/** The projections of this debt are estimates: its rate or its payments will differ. */
export function isEstimate(debt: Pick<Debt, "rateType" | "instalmentType">): boolean {
  return debt.rateType === "variable" || debt.instalmentType === "irregular";
}

// ── First payment ────────────────────────────────────────────────────────────

const balanceDateOf = (debt: DebtDates) => debt.balanceDate ?? debt.startDate ?? `${debt.startMonth}-01`;

/** The day of the month it is paid: the start date's day. */
function paymentDay(debt: DebtDates): number {
  return debt.startDate ? Number(debt.startDate.slice(8, 10)) || 1 : 1;
}

/** The payment date in a month (YYYY-MM-DD), the day clamped to the month's length. */
export function paymentDateIn(debt: DebtDates, month: string): string {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(y, m, 0).getDate();
  return `${month}-${String(Math.min(paymentDay(debt), last)).padStart(2, "0")}`;
}

/** The date of the very first instalment, or null for a debt without a first payment month. */
export function firstPaymentDate(debt: DebtDates): string | null {
  return debt.firstPaymentMonth ? paymentDateIn(debt, debt.firstPaymentMonth) : null;
}

/**
 * The first month with a payment the entered balance doesn't include yet: never before
 * the first payment month, and not one whose payment day was already past on the balance
 * date. Without a first payment month it is the month after the balance date.
 */
export function firstScheduledMonth(debt: DebtDates): string {
  const balanceDate = balanceDateOf(debt);
  const balanceMonth = balanceDate.slice(0, 7);
  const next = addMonths(balanceMonth, 1);
  if (!debt.firstPaymentMonth) return next;
  const earliest = paymentDateIn(debt, balanceMonth) >= balanceDate ? balanceMonth : next;
  return debt.firstPaymentMonth > earliest ? debt.firstPaymentMonth : earliest;
}

/** For a debt with a first payment month: the months whose payment date passed before `asOf`. */
export function pastPaymentMonths(debt: DebtDates, asOf: string): string[] {
  const months: string[] = [];
  let month = firstScheduledMonth(debt);
  for (let i = 0; i < MAX_MONTHS && paymentDateIn(debt, month) < asOf; i++) {
    months.push(month);
    month = addMonths(month, 1);
  }
  return months;
}

// ── Rate ─────────────────────────────────────────────────────────────────────

export function parseRateHistory(raw: string | null | undefined): PastRate[] {
  if (!raw) return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error("debts.rate_history: expected a JSON array");
  return (parsed as PastRate[])
    .filter((r) => isMonth(r?.until) && Number.isFinite(r?.rate) && r.rate >= 0)
    .sort((a, b) => (a.until < b.until ? -1 : 1));
}

/** The annual nominal rate that applied in a month: the current one unless an earlier one did. */
export function rateInMonth(history: readonly PastRate[], current: number | null | undefined, month: string): number {
  return history.find((r) => month <= r.until)?.rate ?? current ?? 0;
}

/**
 * The columns to write when a variable rate changes from `month` on. The months before it
 * keep the rate they had, so a change never rewrites what was already paid off.
 */
export function withNewRate(
  debt: DebtDates & Pick<Debt, "interestRate" | "rateHistory">,
  rate: number | null,
  month: string,
): Pick<Debt, "interestRate" | "rateHistory"> {
  const until = addMonths(month, -1);
  const history = parseRateHistory(debt.rateHistory).filter((r) => r.until <= until);
  const covered = history.at(-1)?.until ?? balanceDateOf(debt).slice(0, 7);
  // Nothing was charged between the last change (or the balance date) and this month.
  if (until > covered) history.push({ until, rate: debt.interestRate ?? 0 });
  return { interestRate: rate, rateHistory: history.length > 0 ? JSON.stringify(history) : null };
}

// ── Instalments ──────────────────────────────────────────────────────────────

/**
 * How many payments are left on the entered balance, from its term. With a first payment
 * month the term counts from there, and payments already in the balance don't count.
 */
export function remainingTerm(debt: DebtDates & Pick<Debt, "endMonth">): number | null {
  if (!debt.endMonth) return null;
  if (!debt.firstPaymentMonth) return termMonthsFromEndMonth(debt.startDate ?? `${debt.startMonth}-01`, debt.endMonth);
  return termMonthsFromEndMonth(firstScheduledMonth(debt), debt.endMonth);
}

/**
 * The principal every constant-capital instalment repays: the balance over the payments
 * left, rounded up to the cent so the last one is the smaller one. Null for the other
 * types, and without a term.
 */
export function constantPrincipal(debt: DebtTerms): number | null {
  if (debt.instalmentType !== "constant_capital" || debt.startingBalance <= 0) return null;
  const term = remainingTerm(debt);
  return term == null ? null : Math.ceil(round((debt.startingBalance / term) * 10_000) / 100) / 100;
}

/** This month's instalment on a balance: principal plus interest, or the monthly payment. */
export function instalmentOn(debt: DebtTerms, balance: number): number {
  const principal = constantPrincipal(debt);
  if (principal == null) return debt.minimumPayment;
  return round(Math.min(principal, balance) + round(balance * monthlyRate(debt.interestRate)));
}

/** The payments still to come on a balance, month by month; empty when they never clear it. */
export function instalmentSchedule(debt: DebtTerms, balance: number): ScheduleEntry[] {
  const rate = monthlyRate(debt.interestRate);
  const principal = constantPrincipal(debt);
  if (principal == null) return amortizationSchedule(balance, debt.minimumPayment, rate);
  const entries: ScheduleEntry[] = [];
  for (let left = balance; left > 0.005 && entries.length < MAX_MONTHS; ) {
    const interest = round(left * rate);
    const part = Math.min(principal, left);
    left = round(left - part);
    entries.push({ amount: round(part + interest), interest, principal: part, balanceAfter: left });
  }
  return entries;
}

/** One month of a debt's history. */
export interface HistoryMonth {
  month: string;
  /** Money paid, on top of any constant-capital instalments. */
  cash: number;
  /** Constant-capital instalments paid that month. */
  instalments: number;
}

/**
 * The balance left after replaying a history with the rate each month had. Interest
 * accrues every month, paid or not; a constant-capital instalment pays that interest and
 * its fixed principal.
 */
export function replayHistory(debt: DebtTerms, startingBalance: number, months: readonly HistoryMonth[]): number {
  const history = parseRateHistory(debt.rateHistory);
  const principal = constantPrincipal(debt) ?? 0;
  let balance = startingBalance;
  for (const m of months) {
    if (balance <= 0) return 0;
    const interest = round(balance * monthlyRate(rateInMonth(history, debt.interestRate, m.month)));
    const instalment = m.instalments > 0 ? interest + m.instalments * principal : 0;
    balance = Math.max(0, round(balance + interest - instalment - m.cash));
  }
  return balance;
}

// ── Input ────────────────────────────────────────────────────────────────────

const oneOf = <T extends string>(values: readonly T[], value: unknown): value is T => (values as readonly unknown[]).includes(value);

/** Why a debt's repayment fields can't be saved, or null when they can. Absent fields are fine. */
export function debtTermsProblem(data: Record<string, unknown>): string | null {
  if (data.rateType !== undefined && !oneOf(RATE_TYPES, data.rateType)) return "Unknown rate type";
  if (data.instalmentType !== undefined && !oneOf(INSTALMENT_TYPES, data.instalmentType)) return "Unknown instalment type";
  if (data.firstPaymentMonth != null && !isMonth(data.firstPaymentMonth)) return "Invalid first payment month";
  if (data.instalmentType === "constant_capital" && !isMonth(data.endMonth)) return "Constant capital needs a term";
  return null;
}
