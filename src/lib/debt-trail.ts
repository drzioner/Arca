import { eq, isNotNull, or, inArray } from "drizzle-orm";
import { db } from "@/db";
import { banks, debtPayments, debtRecurring, debts, recurringItems, transactions } from "@/db/schema";
import { resolveDisplayName } from "@/lib/friendly-names";
import { BORROWED_TRANSFER_TYPES } from "@/lib/transfer-types";

/** One thing that happened to a debt's money. */
export interface DebtTrailEntry {
  /** Unique in the debt's list. */
  key: string;
  /** received: the money came in · payment: a movement paid it · logged: typed on the debt, with no movement. */
  kind: "received" | "payment" | "logged";
  date: string;
  amount: number;
  /** The movement's name; null for a logged payment. */
  name: string | null;
  account: string | null;
  note: string | null;
}

/**
 * Every debt's money trail, oldest first: the movements linked to it, the ones that paid
 * its recurring bills, and the payments logged on it by hand, each with its note. A
 * record to read back later; the balance is computed elsewhere and doesn't change with it.
 */
export async function getDebtTrails(): Promise<Map<number, DebtTrailEntry[]>> {
  const [debtRows, links, logged] = await Promise.all([
    db.select({ id: debts.id, direction: debts.direction }).from(debts),
    db.select().from(debtRecurring),
    db.select().from(debtPayments).where(eq(debtPayments.kind, "extra")),
  ]);
  const debtsByItem = new Map<number, number[]>();
  for (const l of links) debtsByItem.set(l.recurringItemId, [...(debtsByItem.get(l.recurringItemId) ?? []), l.debtId]);
  const directionOf = new Map(debtRows.map((d) => [d.id, d.direction]));

  const itemIds = [...debtsByItem.keys()];
  const rows = await db
    .select({
      id: transactions.id,
      date: transactions.date,
      direction: transactions.direction,
      amount: transactions.amount,
      correctedAmount: transactions.correctedAmount,
      description: transactions.description,
      rawDescription: transactions.rawDescription,
      customName: transactions.customName,
      recurringFriendlyName: recurringItems.friendlyName,
      recurringItemId: transactions.recurringItemId,
      debtId: transactions.debtId,
      notes: transactions.notes,
      transferType: transactions.transferType,
      account: banks.displayName,
    })
    .from(transactions)
    .leftJoin(recurringItems, eq(transactions.recurringItemId, recurringItems.id))
    .leftJoin(banks, eq(transactions.account, banks.accountNumber))
    .where(or(isNotNull(transactions.debtId), itemIds.length > 0 ? inArray(transactions.recurringItemId, itemIds) : undefined));

  const trails = new Map<number, DebtTrailEntry[]>();
  const add = (debtId: number, entry: DebtTrailEntry) => trails.set(debtId, [...(trails.get(debtId) ?? []), entry]);

  for (const r of rows) {
    // A movement's own link wins over the bill it matched.
    const targets = r.debtId != null ? [r.debtId] : (debtsByItem.get(r.recurringItemId ?? -1) ?? []);
    for (const debtId of targets) {
      const owed = directionOf.get(debtId) === "owed";
      // Personal loans carry their exact leg meaning in transfer_type. For older links:
      // money I owe comes in and is paid out; money owed to me goes out and is paid back in.
      // A balance transfer is borrowed on the card, where it reads as money out.
      const received =
        r.transferType === "loan_given" || r.transferType === "loan_received"
          ? true
          : r.transferType === "loan_repayment_received" || r.transferType === "loan_repayment_paid"
            ? false
            : (r.direction === "income") !== owed || BORROWED_TRANSFER_TYPES.some((t) => t === r.transferType);
      if (r.debtId == null && received) continue;
      add(debtId, {
        key: `tx-${r.id}`,
        kind: received ? "received" : "payment",
        date: r.date,
        amount: Math.abs(r.correctedAmount ?? r.amount),
        name: resolveDisplayName(r),
        account: r.account,
        note: r.notes,
      });
    }
  }
  for (const p of logged) add(p.debtId, { key: `log-${p.id}`, kind: "logged", date: p.date, amount: p.amount, name: null, account: null, note: p.note });
  for (const list of trails.values()) list.sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
  return trails;
}
