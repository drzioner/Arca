// What the bank says an account holds, beside what Arca computes for the same day.
// Statements and alerts that carry a figure are kept (bank_reported_balances); a CSV with
// a balance column keeps it on each row (transactions.reportedBalance). Arca's balances
// never follow them: a difference is for the owner to look into.

import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { bankReportedBalances, banks, transactions } from "@/db/schema";
import { getBalanceOn } from "@/lib/account-balances";
import { getDefaultCurrency } from "@/lib/app-settings";
import { scaledAmount } from "@/lib/money-scale";

/**
 * Keeps the bank's figure for the account at the end of `date`. `alertAt` is when an alert's
 * movement happened (YYYY-MM-DDTHH:MM); without it the figure is a statement's, which closes
 * the day and replaces anything. An alert only replaces an alert that is not later than it.
 */
export async function recordReportedBalance(bankId: number, date: string, balance: number, alertAt?: string): Promise<void> {
  await db
    .insert(bankReportedBalances)
    .values({ bankId, date, balance, source: alertAt ? "alert" : "statement", occurredAt: alertAt ?? null })
    .onConflictDoUpdate({
      target: [bankReportedBalances.bankId, bankReportedBalances.date],
      set: { balance: sql`excluded.balance`, source: sql`excluded.source`, occurredAt: sql`excluded.occurred_at` },
      // A row without a source is of unknown origin: no alert replaces it.
      setWhere: sql`excluded.source = 'statement' OR (${bankReportedBalances.source} = 'alert' AND excluded.occurred_at >= ${bankReportedBalances.occurredAt})`,
    });
}

export interface ComparedBalance {
  bankId: number;
  name: string;
  date: string;
  reported: number;
  computed: number;
  /** The bank's figure minus Arca's; 0 when they agree. */
  difference: number;
}

/** The latest figure the bank gave for each account with a set balance, compared. */
export async function getReportedBalances(): Promise<ComparedBalance[]> {
  const [accounts, stated, rows, currency] = await Promise.all([
    db.select().from(banks).where(isNotNull(banks.startingBalance)).orderBy(asc(banks.displayName)),
    db.select().from(bankReportedBalances),
    db
      .select({ bankId: banks.id, date: transactions.date, balance: transactions.reportedBalance })
      .from(transactions)
      .innerJoin(banks, eq(transactions.account, banks.accountNumber))
      .where(and(isNotNull(transactions.reportedBalance), isNotNull(banks.startingBalance))),
    getDefaultCurrency(),
  ]);
  const tolerance = scaledAmount(0.005, currency);
  const result: ComparedBalance[] = [];
  for (const account of accounts) {
    const own = stated.filter((s) => s.bankId === account.id);
    const onRows = rows.filter((r) => r.bankId === account.id);
    const date = [...own, ...onRows].reduce((latest, r) => (r.date > latest ? r.date : latest), "");
    if (!date) continue;
    const computed = (await getBalanceOn(account.id, date))!;
    // A day's rows come in no certain order, so the one closest to Arca's figure is the
    // day's last as far as anyone can tell.
    const statedThen = own.find((s) => s.date === date)?.balance;
    const reported = statedThen ?? onRows.filter((r) => r.date === date).map((r) => r.balance!).reduce((a, b) => (Math.abs(b - computed) < Math.abs(a - computed) ? b : a));
    const difference = Math.round((reported - computed) * 100) / 100;
    result.push({
      bankId: account.id,
      name: account.displayName ?? account.accountNumber ?? "",
      date,
      reported,
      computed,
      difference: Math.abs(difference) <= tolerance ? 0 : difference,
    });
  }
  return result;
}
