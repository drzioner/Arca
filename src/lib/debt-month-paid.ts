import { shiftDate } from "@/lib/date-range";
import { firstScheduledMonth, paymentDateIn } from "@/lib/debt-terms";
import { addMonths } from "@/lib/debt-rate";
import type { Debt } from "@/db/schema";

// Whether this month's instalment of a debt without a linked bill is paid. One rule for
// the obligations list and Plan › Debts. Pure (no database).

export type DebtPaymentRow = { debtId: number; kind: string; date: string; amount: number };
export type DebtTxRow = { debtId: number | null; direction: string; date: string; amount: number };
export type DebtTxWithId = DebtTxRow & { id?: number };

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
const monthOf = (date: string) => date.slice(0, 7);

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
 * Classifies every tagged expense of a debt using the exact same chronological rule as
 * `debtSettlements` (oldest unpaid instalment first, within EARLY_PAYMENT_DAYS).
 * Returns the settled instalments map plus the expenses that settled no instalment (extras).
 * `txs` and `payments` must hold the whole history of the debt since tracking began.
 */
export function classifyDebtSettlements<T extends DebtTxWithId>(
  debt: ScheduledDebt,
  payments: readonly DebtPaymentRow[],
  txs: readonly T[],
  lastMonth: string | null = null,
): { settlements: Map<string, DebtMonthPaid>; extras: T[] } {
  const result = new Map<string, DebtMonthPaid>();
  const extras: T[] = [];
  const own = payments.filter((p) => p.debtId === debt.id);
  const ownTx = txs.filter((t) => t.debtId === debt.id && t.direction === "expense");
  if (debt.instalmentType === "irregular") {
    const months = new Set([...own.map((p) => monthOf(p.date)), ...ownTx.map((t) => monthOf(t.date))]);
    for (const m of months) {
      const logged = own.filter((p) => monthOf(p.date) === m);
      const moved = ownTx.filter((t) => monthOf(t.date) === m);
      if (logged.length > 0) result.set(m, { source: "manual", date: latest(logged), amount: sum(logged), unrecorded: moved.length === 0 });
      else if (moved.length > 0) result.set(m, { source: "match", date: latest(moved), amount: sum(moved), unrecorded: false });
    }
    return { settlements: result, extras };
  }

  // Tracking starts at the first payment month. Without one, the balance already
  // assumed every earlier month was paid, so tracking starts at the earliest record.
  let firstMonth = debt.firstPaymentMonth ?? null;
  if (firstMonth == null) {
    const seen = [
      ...own.filter((p) => p.kind === "minimum").map((p) => monthOf(p.date)),
      ...ownTx.map((t) => monthOf(settlingDate(debt, t.date, lastMonth))),
    ];
    if (seen.length === 0) return { settlements: result, extras };
    firstMonth = seen.reduce((a, b) => (a < b ? a : b));
  }
  const inRange = (m: string) => m >= firstMonth && (lastMonth == null || m <= lastMonth);
  const manualByMonth = new Map<string, DebtPaymentRow[]>();
  for (const p of own) {
    if (p.kind !== "minimum") continue;
    const m = monthOf(p.date);
    if (!inRange(m)) continue;
    const list = manualByMonth.get(m) ?? [];
    list.push(p);
    manualByMonth.set(m, list);
  }
  const settled = new Set(manualByMonth.keys());
  const movedByMonth = new Map<string, T[]>();
  const ordered = [...ownTx].sort((a, b) => {
    if (a.date < b.date) return -1;
    if (a.date > b.date) return 1;
    return (a.id ?? 0) - (b.id ?? 0);
  });
  for (const t of ordered) {
    const candidate = monthOf(settlingDate(debt, t.date, lastMonth));
    if (!inRange(candidate)) {
      if (lastMonth != null && candidate > lastMonth) extras.push(t);
      continue;
    }
    let target: string | null = null;
    for (let m = firstMonth; m <= candidate; m = addMonths(m, 1)) {
      if (!settled.has(m)) {
        target = m;
        break;
      }
    }
    // A movement in a manually marked month is its evidence; anything else is an extra.
    if (target == null && !manualByMonth.has(candidate)) {
      extras.push(t);
      continue;
    }
    if (target == null && manualByMonth.has(candidate) && (movedByMonth.get(candidate)?.length ?? 0) > 0) {
      extras.push(t);
      continue;
    }
    const month = target ?? candidate;
    settled.add(month);
    const list = movedByMonth.get(month) ?? [];
    list.push(t);
    movedByMonth.set(month, list);
  }
  for (const m of new Set([...manualByMonth.keys(), ...movedByMonth.keys()])) {
    const manual = manualByMonth.get(m) ?? [];
    const moved = movedByMonth.get(m) ?? [];
    if (manual.length > 0) {
      result.set(m, { source: "manual", date: latest(manual), amount: sum(manual), unrecorded: moved.length === 0 });
    } else if (moved.length > 0) {
      result.set(m, { source: "match", date: latest(moved), amount: sum(moved), unrecorded: false });
    }
  }
  return { settlements: result, extras };
}

/**
 * Every settled instalment of a debt, by its calendar month (YYYY-MM).
 * A "minimum" mark (or anything logged, on an irregular debt) settles its own month.
 * A movement tagged with the debt settles, in date order, the oldest unpaid instalment
 * up to the one its date points to (the next due date within EARLY_PAYMENT_DAYS, else
 * its own month); an earlier overdue instalment is always paid before the next one.
 * Extra payments once everything up to that month is settled pay nothing new.
 * `txs` and `payments` must hold the whole history of the debt since tracking began.
 */
export function debtSettlements(
  debt: ScheduledDebt,
  payments: readonly DebtPaymentRow[],
  txs: readonly DebtTxRow[],
  lastMonth: string | null = null,
): Map<string, DebtMonthPaid> {
  return classifyDebtSettlements(debt, payments, txs, lastMonth).settlements;
}

/**
 * Paid by a "minimum" mark in [from, to] or by an expense tagged with the debt whose
 * instalment month falls there (`txs` and `payments` must reach back to when tracking
 * began; see `debtSettlements`). An extra payment on top doesn't pay the instalment,
 * except on an irregular debt, where whatever was logged that month is its payment.
 */
export function debtMonthPaid(
  debt: ScheduledDebt,
  payments: readonly DebtPaymentRow[],
  txs: readonly DebtTxRow[],
  from: string,
  to: string,
  lastMonth: string | null = null,
): DebtMonthPaid | null {
  if (debt.instalmentType === "irregular") {
    const inMonth = (r: { date: string }) => r.date >= from && r.date <= to;
    const logged = payments.filter((p) => p.debtId === debt.id && inMonth(p));
    const moved = txs.filter(
      (t) => t.debtId === debt.id && t.direction === "expense" && inMonth({ date: settlingDate(debt, t.date, lastMonth) }),
    );
    if (logged.length > 0) return { source: "manual", date: latest(logged), amount: sum(logged), unrecorded: moved.length === 0 };
    if (moved.length > 0) return { source: "match", date: latest(moved), amount: sum(moved), unrecorded: false };
    return null;
  }
  for (const [month, settlement] of debtSettlements(debt, payments, txs, lastMonth)) {
    const due = paymentDateIn(debt, month);
    if (due >= from && due <= to) return settlement;
  }
  return null;
}
