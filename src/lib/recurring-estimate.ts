import { and, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { billPayments, recurringItems, transactions } from "@/db/schema";
import type { BillPayment, RecurringItem } from "@/db/schema";
import { getFinancialMonthConfig } from "@/lib/app-settings";
import { isVariableAmount } from "@/lib/amount-mode";
import { dueKey, hasNoDueDates, matchBillPayments, paidAmount, paymentFitsItem, paymentReachDays, type BillTx } from "@/lib/bill-match";
import { financialMonthForDate, financialMonthRangeByMonth, shiftDate, todayStr, type FinancialMonthConfig } from "@/lib/date-range";
import { occurrencesBetween } from "@/lib/recurring-occurrence";
import { recurringItemPatterns } from "@/lib/recurring-patterns";

// What a variable recurring item is expected to cost: the last value paid, or the middle
// of its range before the first payment. One loader for every surface that shows or adds
// up an amount nobody knows yet (bill statuses, forecast, plan, debts, lists). A fixed
// item never gets an entry, so its own amount stands.

export interface RecurringEstimate {
  /** The last paid value, else the middle of the range. */
  amount: number | null;
  /** What was really paid per financial month (YYYY-MM), for the months with a payment. */
  paidByMonth: Record<string, number>;
}

export type RecurringEstimates = Map<number, RecurringEstimate>;

type Payment = { date: string; month: string; amount: number };

/** The payments of one item: a transaction per due date, else that month's own mark (the
 *  bank's figure wins over the typed one), and charges too far from any due date. */
function paymentsOf(item: RecurringItem, txs: readonly BillTx[], marks: readonly BillPayment[], today: string, config: number | FinancialMonthConfig): Payment[] {
  const monthOf = (date: string) => financialMonthForDate(date, config);
  const fromTx = (tx: BillTx): Payment => ({ date: tx.date, month: monthOf(tx.date), amount: paidAmount(tx) });
  const typed = marks.filter((m) => m.amount != null);

  if (hasNoDueDates(item)) {
    const paid = txs.map(fromTx);
    const months = new Set(paid.map((p) => p.month));
    return [
      ...paid,
      ...typed
        .filter((m) => !months.has(m.month))
        .map((m) => ({ date: financialMonthRangeByMonth(m.month, config).to, month: m.month, amount: m.amount! })),
    ];
  }

  const payments: Payment[] = [];
  const used = new Set<number>();
  const paidDates = new Set<string>();
  if (txs.length > 0) {
    const first = txs.reduce((min, t) => (t.date < min ? t.date : min), today);
    const reach = paymentReachDays(item.frequency);
    const from = shiftDate(first, -reach);
    const to = shiftDate(today, reach);
    const matches = matchBillPayments([item], txs, from, to);
    for (const date of occurrencesBetween(item, from, to)) {
      const tx = matches.byDueDate.get(dueKey(item.id, date));
      if (!tx) continue;
      used.add(tx.id);
      paidDates.add(date);
      payments.push({ date, month: monthOf(date), amount: paidAmount(tx) });
    }
  }
  for (const mark of typed) {
    const { from, to } = financialMonthRangeByMonth(mark.month, config);
    const dates = occurrencesBetween(item, from, to);
    for (const date of dates.length > 0 ? dates : [to]) {
      if (!paidDates.has(date)) payments.push({ date, month: mark.month, amount: mark.amount! });
    }
  }
  // Charges no due date took: the history from before the item's start date, or a very
  // late payment. An extra charge next to a paid date is not the bill's value.
  const reach = paymentReachDays(item.frequency);
  const known = payments.map((p) => p.date);
  for (const tx of txs) {
    if (used.has(tx.id)) continue;
    if (known.some((date) => tx.date >= shiftDate(date, -reach) && tx.date <= shiftDate(date, reach))) continue;
    payments.push(fromTx(tx));
  }
  return payments;
}

/**
 * The estimate of every variable item. Reads only the transactions linked to one, or
 * linked to nothing and matching its pattern (a new import, a payee only the bank's full
 * text names); one that could be another item's payment too is left out.
 */
export async function loadRecurringEstimates(financialMonth?: number | FinancialMonthConfig): Promise<RecurringEstimates> {
  const estimates: RecurringEstimates = new Map();
  const items = await db.select().from(recurringItems).where(eq(recurringItems.amountMode, "variable"));
  if (items.length === 0) return estimates;

  const config = financialMonth ?? (await getFinancialMonthConfig());
  const today = todayStr();
  const ids = items.map((i) => i.id);
  // `_` stands for any one character: lower() in SQLite only knows ASCII, and the exact
  // rule runs below anyway.
  const likes = items.flatMap(recurringItemPatterns).map((pattern) => `%${pattern.replace(/[\\%_]/g, "\\$&").replace(/[^\x20-\x7e]/g, "_")}%`);
  const unlinked = likes.length
    ? and(
        isNull(transactions.recurringItemId),
        or(...likes.flatMap((like) => [
          sql`lower(${transactions.description}) like ${like} escape '\\'`,
          sql`lower(${transactions.rawDescription}) like ${like} escape '\\'`,
        ])),
      )
    : undefined;
  const [txs, marks, others] = await Promise.all([
    db
      .select({
        id: transactions.id,
        date: transactions.date,
        amount: transactions.amount,
        correctedAmount: transactions.correctedAmount,
        direction: transactions.direction,
        description: transactions.description,
        rawDescription: transactions.rawDescription,
        recurringItemId: transactions.recurringItemId,
      })
      .from(transactions)
      .where(and(lte(transactions.date, today), unlinked ? or(inArray(transactions.recurringItemId, ids), unlinked) : inArray(transactions.recurringItemId, ids))),
    db.select().from(billPayments).where(inArray(billPayments.recurringItemId, ids)),
    db.select().from(recurringItems).where(eq(recurringItems.active, true)),
  ]);

  for (const item of items) {
    const own = txs.filter(
      (tx) =>
        paymentFitsItem(tx, item) &&
        (tx.recurringItemId != null || !others.some((other) => other.id !== item.id && paymentFitsItem(tx, other))),
    );
    const payments = paymentsOf(item, own, marks.filter((m) => m.recurringItemId === item.id), today, config);
    const paidByMonth: Record<string, number> = {};
    let last: Payment | null = null;
    for (const p of payments) {
      paidByMonth[p.month] = Math.round(((paidByMonth[p.month] ?? 0) + p.amount) * 100) / 100;
      // A month that cost nothing says nothing about the next one.
      if (p.amount > 0 && (last == null || p.date > last.date)) last = p;
    }
    estimates.set(item.id, { amount: last?.amount ?? item.amount, paidByMonth });
  }
  return estimates;
}

/** The rows with a variable item's stored amount (the middle of its range) replaced by
 *  its estimate; every other row as it is. */
export function withEstimates<T extends { id: number; amount: number | null }>(rows: readonly T[], estimates: RecurringEstimates): T[] {
  return rows.map((row) => {
    const estimate = estimates.get(row.id);
    return estimate ? { ...row, amount: estimate.amount } : row;
  });
}

/**
 * What a monthly variable item really cost in a financial month; null while it is unpaid,
 * and for items that aren't monthly, whose plan figure is an average over the months.
 */
export function paidInMonth(item: { id: number; frequency: string; amountMode?: string | null }, month: string, estimates: RecurringEstimates): number | null {
  if (!isVariableAmount(item) || item.frequency !== "monthly") return null;
  return estimates.get(item.id)?.paidByMonth[month] ?? null;
}
