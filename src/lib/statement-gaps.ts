// An account with months of almost nothing between months full of movements was not
// imported for them: every average and balance built on it is off. Pure part first.

import { sql } from "drizzle-orm";
import { db } from "@/db";
import { banks, transactions } from "@/db/schema";
import { offsetFinancialMonth, todayStr } from "@/lib/date-range";

/** An account this quiet as a rule has no gap to speak of. */
const BUSY_MEDIAN = 10;
/** A month with this share of a usual month, or less, has no statement. */
const MISSING_SHARE = 0.1;

/** The months (YYYY-MM) after the first that hold almost nothing, up to `lastClosed` (or
 *  the month before the newest one). */
export function gapMonths(counts: ReadonlyMap<string, number>, lastClosed?: string): string[] {
  const months = [...counts.keys()].sort();
  if (months.length < 2) return [];
  const newest = months[months.length - 1];
  const end = lastClosed && lastClosed >= newest ? lastClosed : offsetFinancialMonth(newest, -1);
  const all: string[] = [];
  for (let m = offsetFinancialMonth(months[0], 1); m <= end; m = offsetFinancialMonth(m, 1)) all.push(m);
  const full = [...counts.values()].filter((n) => n >= BUSY_MEDIAN).sort((a, b) => a - b);
  if (full.length < 2) return [];
  const median = full[Math.floor(full.length / 2)];
  // The first month is a part month: never called missing.
  return all.filter((m) => (counts.get(m) ?? 0) <= median * MISSING_SHARE);
}

export async function getStatementGaps(): Promise<{ account: string; months: string[] }[]> {
  const rows = await db
    .select({ account: banks.displayName, month: sql<string>`substr(${transactions.date}, 1, 7)`, count: sql<number>`count(*)` })
    .from(transactions)
    .innerJoin(banks, sql`${transactions.account} = ${banks.accountNumber}`)
    .groupBy(banks.id, sql`substr(${transactions.date}, 1, 7)`);
  const byAccount = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const name = r.account ?? "";
    byAccount.set(name, (byAccount.get(name) ?? new Map()).set(r.month, r.count));
  }
  return [...byAccount].map(([account, counts]) => ({ account, months: gapMonths(counts, offsetFinancialMonth(todayStr().slice(0, 7), -1)) })).filter((g) => g.account && g.months.length > 0);
}
