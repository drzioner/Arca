import { shiftDate } from "@/lib/date-range";
import { firstScheduledMonth, paymentDateIn } from "@/lib/debt-terms";
import { addMonths } from "@/lib/debt-rate";
import type { Debt } from "@/db/schema";

// Whether this month's instalment of a debt without a linked bill is paid. One rule for
// the obligations list and Plan › Debts. Pure (no database).

export type DebtPaymentRow = { debtId: number; kind: string; date: string; amount: number };
export type DebtTxRow = { debtId: number | null; direction: string; date: string; amount: number };

export type DebtMonthPaid = {
  /** "manual": logged on the debt; "match": only a movement tagged with it. */
  source: "manual" | "match";
  date: string;
  amount: number;
  /** Marked or logged, but no movement shows the money leaving. */
  unrecorded: boolean;
};

const sum = (rows: readonly { amount: number }[]) => Math.round(rows.reduce((s, r) => s + Math.abs(r.amount), 0) * 100) / 100;
const latest = (rows: readonly { date: string }[]) => rows.reduce((d, r) => (r.date > d ? r.date : d), "");

/** A movement this many days before a due date already pays that instalment. */
export const EARLY_PAYMENT_DAYS = 20;

export type ScheduledDebt = Pick<Debt, "id" | "instalmentType" | "startDate" | "startMonth" | "firstPaymentMonth" | "balanceDate">;

/**
 * The due date a movement on `date` pays early: the next one, when it falls within
 * EARLY_PAYMENT_DAYS. Null outside that window, for an irregular debt, or when that date is
 * not an instalment (before the first month, or after `lastMonth`).
 */
export function upcomingDueDate(debt: ScheduledDebt, date: string, lastMonth: string | null = null): string | null {
  if (debt.instalmentType === "irregular") return null;
  let month = date.slice(0, 7);
  if (paymentDateIn(debt, month) < date) month = addMonths(month, 1);
  const due = paymentDateIn(debt, month);
  if (due > shiftDate(date, EARLY_PAYMENT_DAYS)) return null;
  if (month < (debt.firstPaymentMonth ?? firstScheduledMonth(debt))) return null;
  return lastMonth != null && month > lastMonth ? null : due;
}

/** The date a tagged movement counts on: the due date it pays early, else its own. */
export function settlingDate(debt: ScheduledDebt, date: string, lastMonth: string | null = null): string {
  return upcomingDueDate(debt, date, lastMonth) ?? date;
}

/**
 * Paid by a "minimum" mark in [from, to] or by an expense tagged with the debt whose
 * settling date falls there (`txs` must reach EARLY_PAYMENT_DAYS before `from`). An extra
 * payment on top doesn't pay the instalment, except on an irregular debt, where whatever
 * was logged that month is its payment.
 */
export function debtMonthPaid(
  debt: ScheduledDebt,
  payments: readonly DebtPaymentRow[],
  txs: readonly DebtTxRow[],
  from: string,
  to: string,
  lastMonth: string | null = null,
): DebtMonthPaid | null {
  const inMonth = (r: { date: string }) => r.date >= from && r.date <= to;
  const logged = payments.filter(
    (p) => p.debtId === debt.id && inMonth(p) && (p.kind === "minimum" || debt.instalmentType === "irregular"),
  );
  const moved = txs.filter(
    (t) => t.debtId === debt.id && t.direction === "expense" && inMonth({ date: settlingDate(debt, t.date, lastMonth) }),
  );
  if (logged.length > 0) return { source: "manual", date: latest(logged), amount: sum(logged), unrecorded: moved.length === 0 };
  if (moved.length > 0) return { source: "match", date: latest(moved), amount: sum(moved), unrecorded: false };
  return null;
}
