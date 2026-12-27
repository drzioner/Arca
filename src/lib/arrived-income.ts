// Which recurring income a bank row is, when the item has no pattern to say so: a salary is
// often set up like that, and unlinked it would be expected a second time. Run once a whole
// import is in, so two movements that could be the same salary are both seen: one is linked
// only when it fits one due date and no other movement fits that date.

import type Database from "better-sqlite3";
import { and, between, eq, gte, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { debtRecurring, debts, recurringItems, transactions } from "@/db/schema";
import { ARRIVAL_DAYS, looksLikeArrival } from "@/lib/bill-match";
import { shiftDate } from "@/lib/date-range";
import { notInternalTransferCondition } from "@/lib/internal-transfers";
import { isPendingOwnMoneyRow } from "@/lib/nequi-statement";
import { occurrencesBetween, settleWindowDays } from "@/lib/recurring-occurrence";
import { loadNequiHolderNames } from "@/lib/transfer-pairs";

const MAX_SETTLE_DAYS = 45;

/** Links the incomes among the rows from `firstId` on (the ones an import just inserted). */
export async function linkArrivedIncome(firstId: number): Promise<void> {
  const [{ from, to }] = await db
    .select({ from: sql<string | null>`MIN(${transactions.date})`, to: sql<string | null>`MAX(${transactions.date})` })
    .from(transactions)
    .where(gte(transactions.id, firstId));
  if (!from || !to) return;
  const [items, owed] = await Promise.all([
    db.select().from(recurringItems).where(and(eq(recurringItems.active, true), eq(recurringItems.type, "income"))),
    db.select({ itemId: debtRecurring.recurringItemId }).from(debtRecurring).innerJoin(debts, eq(debtRecurring.debtId, debts.id)).where(eq(debts.direction, "owed")),
  ]);
  // Somebody paying the household back is no income to link. It still competes below, so a
  // movement that could be either stays unlinked.
  const paybacks = new Set([...owed.map((o) => o.itemId), ...items.filter((i) => i.isReimbursement).map((i) => i.id)]);
  const holderNames = loadNequiHolderNames((db as unknown as { $client: Database.Database }).$client);
  // Every movement that could claim the same due date as a new one.
  // Wallet recharges from a bank and holder-named rows never link as recurring income.
  const open = (
    await db
      .select({
        id: transactions.id,
        date: transactions.date,
        amount: transactions.amount,
        direction: transactions.direction,
        account: transactions.account,
        description: transactions.description,
        rawDescription: transactions.rawDescription,
      })
      .from(transactions)
      .where(
        and(
          eq(transactions.direction, "income"),
          isNull(transactions.recurringItemId),
          eq(transactions.isReimbursement, false),
          eq(transactions.excludeFromReports, false),
          notInternalTransferCondition,
          between(transactions.date, shiftDate(from, -2 * MAX_SETTLE_DAYS), shiftDate(to, 2 * MAX_SETTLE_DAYS)),
        ),
      )
  ).filter((row) => !isPendingOwnMoneyRow(row, holderNames));
  const fits = (row: (typeof open)[number], item: (typeof items)[number]) => looksLikeArrival({ ...row, recurringItemId: null }, item);

  for (const row of open) {
    if (row.id < firstId) continue;
    const due = items.flatMap((item) => {
      const reach = Math.max(ARRIVAL_DAYS, settleWindowDays(item.frequency));
      return fits(row, item)
        ? occurrencesBetween(item, shiftDate(row.date, -reach), shiftDate(row.date, reach)).map((date) => ({ item, date }))
        : [];
    });
    if (due.length !== 1 || paybacks.has(due[0].item.id)) continue;
    const [{ item, date }] = due;
    const reach = Math.max(ARRIVAL_DAYS, settleWindowDays(item.frequency));
    const [first, last] = [shiftDate(date, -reach), shiftDate(date, reach)];
    if (open.filter((o) => o.date >= first && o.date <= last && fits(o, item)).length !== 1) continue;
    const [taken] = await db
      .select({ id: transactions.id })
      .from(transactions)
      .where(and(eq(transactions.recurringItemId, item.id), between(transactions.date, first, last)))
      .limit(1);
    if (taken) continue;
    await db
      .update(transactions)
      .set({ recurringItemId: item.id, ...(item.categoryId != null ? { categoryId: item.categoryId } : {}) })
      .where(eq(transactions.id, row.id));
  }
}
