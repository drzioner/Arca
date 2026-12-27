import { and, between, desc, eq, isNotNull } from "drizzle-orm";
import { autoTagSpendFor } from "@/lib/spend-tags";
import { db } from "@/db";
import { banks, billPayments, debtRecurring, debts, transactions } from "@/db/schema";
import { isSetAside } from "@/lib/account-names";
import { getFinancialMonthConfig } from "@/lib/app-settings";
import { getBillStatuses, UPCOMING_TYPES, type BillStatus } from "@/lib/bill-status";
import { financialMonthRangeByMonth, offsetFinancialMonth, shiftDate, todayStr } from "@/lib/date-range";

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
  /** Movements already in Arca that look like this payment, the closest first. */
  candidates: BillCandidate[];
}

export interface BillCandidate {
  id: number;
  date: string;
  amount: number;
  name: string;
  account: string | null;
}

/** The same amount, give or take rounding, is enough on its own. */
const SAME_AMOUNT = 0.002;
/** With the merchant's name agreeing, the charge may differ this much (exchange rate). */
const NAMED_TOLERANCE = 0.15;
/** Words in bill names that say nothing about who is paid. */
const COMMON_WORDS = new Set(["HOGAR", "PADRES", "DATOS", "PLAN", "PAGO", "INTERNET", "PAQUETE", "CELULAR", "SALUD", "PARA", "FAMILIAR", "MENSUALIDAD"]);
/** Paid a little before its month started still pays it. */
const EARLY_DAYS = 10;
const CANDIDATES = 3;

const words = (text: string) => new Set(text.toUpperCase().normalize("NFD").replace(/\p{M}/gu, "").split(/[^A-Z0-9]+/).filter((w) => w.length > 3 && !COMMON_WORDS.has(w)));

/** Expenses that could be this bill's payment: close in amount, in its month or just
 *  before, and not already the payment of another mark or bill. */
/** What a month's candidates are picked from, loaded once for all its bills. */
async function candidatePool(month: string) {
  const config = await getFinancialMonthConfig();
  const { from, to } = financialMonthRangeByMonth(month, config);
  // What a neighbouring month (or another bill of this one) already counts as its payment.
  const around = await Promise.all([-1, 0, 1].map((n) => getBillStatuses(offsetFinancialMonth(month, n), config, UPCOMING_TYPES)));
  const taken = new Set(around.flat().flatMap((s) => (s.paymentId != null ? [s.paymentId] : [])));
  const used = new Set((await db.select({ id: billPayments.transactionId }).from(billPayments).where(isNotNull(billPayments.transactionId))).map((r) => r.id));
  const rows = await db
    .select({
      id: transactions.id,
      date: transactions.date,
      amount: transactions.amount,
      description: transactions.description,
      customName: transactions.customName,
      recurringItemId: transactions.recurringItemId,
      transferType: transactions.transferType,
      account: banks.displayName,
    })
    .from(transactions)
    .leftJoin(banks, eq(transactions.account, banks.accountNumber))
    .where(
      and(
        eq(transactions.direction, "expense"),
        between(transactions.date, shiftDate(from, -EARLY_DAYS), to),
      ),
    );
  return rows.filter((r) => !used.has(r.id) && !taken.has(r.id) && r.transferType == null);
}

function candidatesFor(pool: Awaited<ReturnType<typeof candidatePool>>, recurringItemId: number, name: string, amount: number): BillCandidate[] {
  const wanted = words(name);
  const likeness = (text: string) => [...words(text)].filter((w) => wanted.has(w)).length;
  return pool
    .filter((r) => r.recurringItemId == null || r.recurringItemId === recurringItemId)
    .filter((r) => r.amount >= amount * (1 - NAMED_TOLERANCE) && r.amount <= amount * (1 + NAMED_TOLERANCE))
    .filter((r) => Math.abs(r.amount - amount) <= amount * SAME_AMOUNT || likeness(r.description) > 0)
    .sort((a, b) => likeness(b.description) - likeness(a.description) || Math.abs(a.amount - amount) - Math.abs(b.amount - amount) || b.date.localeCompare(a.date))
    .slice(0, CANDIDATES)
    .map((r) => ({ id: r.id, date: r.date, amount: r.amount, name: r.customName ?? r.description, account: r.account }));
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

async function describe(status: BillStatus, month: string, pool: Awaited<ReturnType<typeof candidatePool>>): Promise<UnrecordedBill> {
  const { to } = financialMonthRangeByMonth(month, await getFinancialMonthConfig());
  const today = todayStr();
  return {
    recurringItemId: status.item.id,
    month,
    name: status.item.friendlyName ?? status.item.name,
    amount: Math.abs(status.amount ?? 0),
    date: today <= to ? today : (status.dueDate ?? to),
    account: await payingAccount(status.item.id),
    candidates: candidatesFor(pool, status.item.id, `${status.item.friendlyName ?? ""} ${status.item.name}`, Math.abs(status.amount ?? 0)),
  };
}

/** The bills marked paid in `month` without a movement, income left out. */
export async function getUnrecordedBills(month: string): Promise<UnrecordedBill[]> {
  const statuses = await getBillStatuses(month, await getFinancialMonthConfig(), UPCOMING_TYPES);
  const seen = new Set<number>();
  const missing = statuses.filter((s) => s.unrecorded && s.recurringItemId != null && s.item.type !== "income" && !seen.has(s.item.id) && seen.add(s.item.id));
  if (missing.length === 0) return [];
  const pool = await candidatePool(month);
  return Promise.all(missing.map((s) => describe(s, month, pool)));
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
    })
    .returning({ id: transactions.id });
  await autoTagSpendFor([row.id]);
  await db
    .update(billPayments)
    .set({ transactionId: row.id })
    .where(and(eq(billPayments.recurringItemId, recurringItemId), eq(billPayments.month, month)));
  return { transactionId: row.id };
}

/** Ties a bill marked paid to the movement that paid it, one of the candidates offered. */
export async function linkBillPayment(recurringItemId: number, month: string, transactionId: number): Promise<boolean> {
  const bill = (await getUnrecordedBills(month)).find((b) => b.recurringItemId === recurringItemId);
  if (!bill?.candidates.some((c) => c.id === transactionId)) return false;
  const [status] = (await getBillStatuses(month, await getFinancialMonthConfig(), UPCOMING_TYPES)).filter((s) => s.item.id === recurringItemId);
  const [debt] = await db
    .select({ id: debts.id })
    .from(debtRecurring)
    .innerJoin(debts, eq(debts.id, debtRecurring.debtId))
    .where(and(eq(debtRecurring.recurringItemId, recurringItemId), eq(debts.direction, "owe")));
  await db
    .update(transactions)
    .set({ recurringItemId, ...(status.item.categoryId != null ? { categoryId: status.item.categoryId } : {}), ...(debt ? { debtId: debt.id } : {}) })
    .where(eq(transactions.id, transactionId));
  await db
    .update(billPayments)
    .set({ transactionId })
    .where(and(eq(billPayments.recurringItemId, recurringItemId), eq(billPayments.month, month)));
  return true;
}
