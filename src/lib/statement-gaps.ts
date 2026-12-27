// An account with months of almost nothing between months full of movements was not
// imported for them: every average and balance built on it is off. Pure part first.

import { sql } from "drizzle-orm";
import { db } from "@/db";
import { banks, transactions } from "@/db/schema";
import { offsetFinancialMonth } from "@/lib/date-range";

/** An account this quiet as a rule has no gap to speak of. */
const BUSY_MEDIAN = 10;
/** A month with this share of a usual month, or less, has no statement. */
const MISSING_SHARE = 0.1;

/** The months (YYYY-MM) between the first and last that hold almost nothing. */
export function gapMonths(counts: ReadonlyMap<string, number>): string[] {
  const months = [...counts.keys()].sort();
  if (months.length < 3) return [];
  const all: string[] = [];
  for (let m = months[0]; m <= months[months.length - 1]; m = offsetFinancialMonth(m, 1)) all.push(m);
  const full = [...counts.values()].filter((n) => n >= BUSY_MEDIAN).sort((a, b) => a - b);
  if (full.length < 2) return [];
  const median = full[Math.floor(full.length / 2)];
  // The first and last months are part months: never called missing.
  return all.slice(1, -1).filter((m) => (counts.get(m) ?? 0) <= median * MISSING_SHARE);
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
  return [...byAccount].map(([account, counts]) => ({ account, months: gapMonths(counts) })).filter((g) => g.account && g.months.length > 0);
}
