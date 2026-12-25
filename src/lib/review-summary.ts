import { asc, gte } from "drizzle-orm";
import { db } from "@/db";
import { banks, billPayments, categories, recurringItems, transactions } from "@/db/schema";

// What a reviewer needs to check categorisation and double entries, and nothing else: no
// balances, no account numbers, no users, no payslips.

/** Two movements this far apart, with the same amount on one account, may be one. */
const DUPLICATE_DAYS = 3;

const dayNumber = (date: string) => Math.floor(Date.parse(`${date}T12:00:00Z`) / 86_400_000);

interface Movement {
  id: number;
  date: string;
  amount: number;
  direction: string;
  description: string;
  source: string | null;
  account: string | null;
  category: string | null;
  recurring: string | null;
}

export async function reviewSummary(since: string) {
  const accountNames = new Map((await db.select().from(banks)).map((b) => [b.accountNumber, b.displayName]));
  const categoryNames = new Map((await db.select().from(categories)).map((c) => [c.id, c.name]));
  const items = await db.select().from(recurringItems).orderBy(asc(recurringItems.name));
  const itemNames = new Map(items.map((i) => [i.id, i.name]));

  const rows = await db.select().from(transactions).where(gte(transactions.date, since)).orderBy(asc(transactions.date));
  const movements: Movement[] = rows.map((r) => ({
    id: r.id,
    date: r.date,
    amount: r.amount,
    direction: r.direction,
    description: r.description,
    source: r.source,
    account: accountNames.get(r.account ?? "") ?? null,
    category: r.categoryId == null ? null : (categoryNames.get(r.categoryId) ?? null),
    recurring: r.recurringItemId == null ? null : (itemNames.get(r.recurringItemId) ?? null),
  }));

  const groups = new Map<string, Movement[]>();
  for (const m of movements) {
    const key = `${m.account}|${m.direction}|${Math.round(Math.abs(m.amount) * 100)}`;
    groups.set(key, [...(groups.get(key) ?? []), m]);
  }
  const possibleDuplicates: [Movement, Movement][] = [];
  for (const group of groups.values()) {
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length && dayNumber(group[j].date) - dayNumber(group[i].date) <= DUPLICATE_DAYS; j++) {
        // Two rows of the same statement are two real charges.
        if (group[i].source !== group[j].source) possibleDuplicates.push([group[i], group[j]]);
      }
    }
  }

  const uncategorized = new Map<string, { description: string; account: string | null; direction: string; count: number; total: number }>();
  for (const m of movements) {
    if (m.category !== null) continue;
    const key = `${m.account}|${m.direction}|${m.description}`;
    const entry = uncategorized.get(key) ?? { description: m.description, account: m.account, direction: m.direction, count: 0, total: 0 };
    entry.count += 1;
    entry.total += Math.abs(m.amount);
    uncategorized.set(key, entry);
  }

  const payments = await db
    .select({ item: billPayments.recurringItemId, month: billPayments.month, transaction: billPayments.transactionId, amount: billPayments.amount })
    .from(billPayments)
    .where(gte(billPayments.month, since.slice(0, 7)));

  return {
    since,
    movements: movements.length,
    recurring: items.map((i) => ({
      name: i.name,
      type: i.type,
      frequency: i.frequency,
      amount: i.amount,
      pattern: i.matchPattern,
      category: i.categoryId == null ? null : (categoryNames.get(i.categoryId) ?? null),
      active: i.active,
      linked: movements.filter((m) => m.recurring === i.name).map((m) => ({ date: m.date, amount: m.amount, source: m.source })),
    })),
    markedPaid: payments.map((p) => ({ item: itemNames.get(p.item) ?? null, month: p.month, hasMovement: p.transaction !== null, amount: p.amount })),
    possibleDuplicates,
    uncategorized: [...uncategorized.values()].sort((a, b) => b.total - a.total),
  };
}
