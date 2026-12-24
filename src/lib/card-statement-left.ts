// What is still unpaid of a printed card statement. The recorded payments are not enough:
// money paid before the app knew the card only shows in the card's balance, and what the
// card owes today also holds the purchases made after the cut, which belong to the next
// statement.
import { and, eq, gt, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import { transactions } from "@/db/schema";

const cents = (n: number) => Math.round(n * 100) / 100;

/** Purchases (and advances) on the card after `cutDate`, up to `today`. */
export async function cardSpentSince(account: string, cutDate: string, today: string): Promise<number> {
  const [row] = await db
    .select({ total: sql<number>`COALESCE(SUM(${transactions.amount}), 0)` })
    .from(transactions)
    .where(and(eq(transactions.account, account), eq(transactions.direction, "expense"), gt(transactions.date, cutDate), lte(transactions.date, today)));
  return Number(row?.total ?? 0);
}

/**
 * `due` (the statement total less the recorded payments) capped by the part of today's
 * debt that is not newer spending. `owedNow` null: no balance to check against.
 */
export function unpaidOfStatement(due: number, owedNow: number | null, spentSince: number): number {
  return owedNow == null ? due : cents(Math.min(due, Math.max(0, owedNow - spentSince)));
}

/** The coming instalments that fit in what is left: a prepaid balance leaves none. */
export function instalmentsStillDue<T extends { amount: number }>(future: readonly T[], left: number): T[] {
  const kept: T[] = [];
  let rest = left;
  for (const month of future) {
    if (rest < 0.01) break;
    const amount = cents(Math.min(month.amount, rest));
    kept.push({ ...month, amount });
    rest = cents(rest - amount);
  }
  return kept;
}
