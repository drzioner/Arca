// Which recurring income a bank row is, when the item has no pattern to say so: the only
// one whose amount and date it fits, on a due date nothing else arrived for. A salary is
// often set up like that, and unlinked it would be expected a second time.

import { and, between, eq } from "drizzle-orm";
import { db } from "@/db";
import { recurringItems, transactions } from "@/db/schema";
import { ARRIVAL_DAYS, looksLikeArrival } from "@/lib/bill-match";
import { shiftDate } from "@/lib/date-range";
import { occurrencesBetween } from "@/lib/recurring-occurrence";

export async function arrivedIncome(row: { date: string; amount: number; direction: string }) {
  const items = await db.select().from(recurringItems).where(and(eq(recurringItems.active, true), eq(recurringItems.type, "income")));
  const due = items.flatMap((item) =>
    looksLikeArrival({ ...row, recurringItemId: null }, item)
      ? occurrencesBetween(item, shiftDate(row.date, -ARRIVAL_DAYS), shiftDate(row.date, ARRIVAL_DAYS)).map((date) => ({ item, date }))
      : [],
  );
  if (due.length !== 1) return null;
  const [{ item, date }] = due;
  const [taken] = await db
    .select({ id: transactions.id })
    .from(transactions)
    .where(and(eq(transactions.recurringItemId, item.id), between(transactions.date, shiftDate(date, -ARRIVAL_DAYS), shiftDate(date, ARRIVAL_DAYS))))
    .limit(1);
  return taken ? null : item;
}
