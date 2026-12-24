// Database helpers for the closed-month lock. The SQL and triggers live in
// month-lock-sql.ts so the boot path can install them without importing the app's `db`.
import { and, eq, gte, inArray, lte } from "drizzle-orm";
import { db } from "@/db";
import { monthClosures, transactions } from "@/db/schema";
import { getFinancialMonthConfig } from "@/lib/app-settings";
import { financialMonthRangeByMonth } from "@/lib/date-range";

/** Whether `date` (YYYY-MM-DD) lies inside any closed financial month. */
export async function isDateMonthClosed(date: string): Promise<boolean> {
  const [row] = await db
    .select({ month: monthClosures.month })
    .from(monthClosures)
    .where(and(lte(monthClosures.periodFrom, date), gte(monthClosures.periodTo, date)))
    .limit(1);
  return row != null;
}

/** The closed month covering `date`, or null. */
export async function closedMonthForDate(date: string): Promise<string | null> {
  const [row] = await db
    .select({ month: monthClosures.month })
    .from(monthClosures)
    .where(and(lte(monthClosures.periodFrom, date), gte(monthClosures.periodTo, date)))
    .limit(1);
  return row?.month ?? null;
}

/** Whether the transaction's own date is in a closed month (or it does not exist). */
export async function isTransactionMonthClosed(id: number): Promise<boolean> {
  const [row] = await db
    .select({ id: transactions.id })
    .from(transactions)
    .innerJoin(
      monthClosures,
      and(lte(monthClosures.periodFrom, transactions.date), gte(monthClosures.periodTo, transactions.date)),
    )
    .where(eq(transactions.id, id))
    .limit(1);
  return row != null;
}

/** The subset of `ids` whose transactions are dated inside a closed month. */
export async function getLockedTransactionIds(ids: readonly number[]): Promise<number[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .select({ id: transactions.id })
    .from(transactions)
    .innerJoin(
      monthClosures,
      and(lte(monthClosures.periodFrom, transactions.date), gte(monthClosures.periodTo, transactions.date)),
    )
    .where(inArray(transactions.id, [...ids]));
  return [...new Set(rows.map((r) => r.id))];
}

/** All closed ranges as plain data (for pure filters in automatic passes). */
export async function listClosedRanges(): Promise<{ month: string; from: string; to: string }[]> {
  const rows = await db.select().from(monthClosures);
  return rows.map((r) => ({ month: r.month, from: r.periodFrom, to: r.periodTo }));
}

export function dateInRanges(date: string, ranges: readonly { from: string; to: string }[]): boolean {
  return ranges.some((r) => date >= r.from && date <= r.to);
}

/**
 * After the financial month settings change: widen every closed range to also cover what
 * the month now spans. Ranges only grow, so no day shown as closed stays editable.
 */
export async function extendClosedRanges(): Promise<void> {
  const config = await getFinancialMonthConfig();
  for (const closure of await db.select().from(monthClosures)) {
    const { from, to } = financialMonthRangeByMonth(closure.month, config);
    if (from >= closure.periodFrom && to <= closure.periodTo) continue;
    await db
      .update(monthClosures)
      .set({ periodFrom: from < closure.periodFrom ? from : closure.periodFrom, periodTo: to > closure.periodTo ? to : closure.periodTo })
      .where(eq(monthClosures.month, closure.month));
  }
}
