import { and, desc, eq, isNotNull } from "drizzle-orm";
import { db } from "@/db";
import { banks, billPayments, debtRecurring, debts, transactions } from "@/db/schema";
import { isSetAside } from "@/lib/account-names";
import { getFinancialMonthConfig } from "@/lib/app-settings";
import { getBillStatuses, UPCOMING_TYPES, type BillStatus } from "@/lib/bill-status";
import { financialMonthRangeByMonth, todayStr } from "@/lib/date-range";

/** A bill somebody marked paid that no movement shows: its money is nowhere yet. */
export interface UnrecordedBill {
  recurringItemId: number;
  month: string;
  name: string;
  amount: number;
  /** The day it would be recorded on: today, or the due date of a month that ended. */
  date: string;
  /** The account that usually pays it; null when that isn't known (cash). */
  account: { number: string; label: string } | null;
}

/** The account the item's last movement was on, else the household's only one that isn't a card. */
async function payingAccount(recurringItemId: number): Promise<UnrecordedBill["account"]> {
  const accounts = await db.select({ number: banks.accountNumber, name: banks.displayName, cardType: banks.cardType, transferKind: banks.transferKind }).from(banks).where(isNotNull(banks.accountNumber));
  const [last] = await db
    .select({ account: transactions.account })
    .from(transactions)
    .where(and(eq(transactions.recurringItemId, recurringItemId), isNotNull(transactions.account)))
    .orderBy(desc(transactions.date), desc(transactions.id))
    .limit(1);
  const everyday = accounts.filter((a) => a.cardType !== "creditcard" && !isSetAside(a));
  const found = accounts.find((a) => a.number === last?.account) ?? (everyday.length === 1 ? everyday[0] : undefined);
  return found?.number ? { number: found.number, label: found.name ?? found.number } : null;
}

async function describe(status: BillStatus, month: string): Promise<UnrecordedBill> {
  const { to } = financialMonthRangeByMonth(month, await getFinancialMonthConfig());
  const today = todayStr();
  return {
    recurringItemId: status.item.id,
    month,
    name: status.item.friendlyName ?? status.item.name,
    amount: Math.abs(status.amount ?? 0),
    date: today <= to ? today : (status.dueDate ?? to),
    account: await payingAccount(status.item.id),
  };
}

/** The bills marked paid in `month` without a movement, income left out. */
export async function getUnrecordedBills(month: string): Promise<UnrecordedBill[]> {
  const statuses = await getBillStatuses(month, await getFinancialMonthConfig(), UPCOMING_TYPES);
  const seen = new Set<number>();
  const missing = statuses.filter((s) => s.unrecorded && s.recurringItemId != null && s.item.type !== "income" && !seen.has(s.item.id) && seen.add(s.item.id));
  return Promise.all(missing.map((s) => describe(s, month)));
}

/**
 * Records the movement of a bill marked paid without one, linked to the mark, so its money
 * moves from "still reserved" to spent. When the bank's own alert or statement comes in
 * later it is matched to this row instead of adding a second one (recorded-alerts.ts,
 * statement-preview.ts). Null when there is nothing to record.
 */
export async function recordBillPayment(recurringItemId: number, month: string): Promise<{ transactionId: number } | null> {
  const bill = (await getUnrecordedBills(month)).find((b) => b.recurringItemId === recurringItemId);
  if (!bill || bill.amount <= 0) return null;
  const [status] = (await getBillStatuses(month, await getFinancialMonthConfig(), UPCOMING_TYPES)).filter((s) => s.item.id === recurringItemId);
  const [debt] = await db
    .select({ id: debts.id })
    .from(debtRecurring)
    .innerJoin(debts, eq(debts.id, debtRecurring.debtId))
    .where(and(eq(debtRecurring.recurringItemId, recurringItemId), eq(debts.direction, "owe")));
  const [row] = await db
    .insert(transactions)
    .values({
      date: bill.date,
      direction: "expense",
      type: "variabel",
      amount: bill.amount,
      description: bill.name,
      source: "manual",
      account: bill.account?.number ?? null,
      categoryId: status.item.categoryId,
      recurringItemId,
      debtId: debt?.id ?? null,
      spendTagId: status.item.isReimbursement ? null : (status.item.spendTagId ?? null),
    })
    .returning({ id: transactions.id });
  await db
    .update(billPayments)
    .set({ transactionId: row.id })
    .where(and(eq(billPayments.recurringItemId, recurringItemId), eq(billPayments.month, month)));
  return { transactionId: row.id };
}
