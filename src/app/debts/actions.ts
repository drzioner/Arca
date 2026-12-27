"use server";

import { revalidatePath } from "next/cache";
import { and, eq, gte, lte } from "drizzle-orm";
import { db } from "@/db";
import { appSettings, debtBankValues, debtPayments, debts } from "@/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { getFinancialMonthConfig } from "@/lib/app-settings";
import { currentFinancialMonth, financialMonthRangeByMonth, todayStr } from "@/lib/date-range";
import { withNewRate } from "@/lib/debt-terms";
import { syncLinkedBillsPeriod } from "@/lib/debt-bill-sync";
import { parseDebtSort, type DebtSort } from "./debt-shared";

// Plan › Debts' writes. Server actions with revalidatePath (not fetch + router.refresh):
// the balances they change are read server-side by Home, Insights and the forecast too.

/** Saves the simulator's Order switch (quickest win first · highest interest first · spread over all debts). */
export async function setDebtPayoffOrderAction(order: DebtSort): Promise<{ error?: string }> {
  const user = await getCurrentUser();
  if (!user) return { error: "signedOut" };
  const value = parseDebtSort(order);
  await db
    .insert(appSettings)
    .values({ key: "debt_payoff_order", value })
    .onConflictDoUpdate({ target: appSettings.key, set: { value } });
  revalidatePath("/debts");
  return {};
}

/**
 * "Log a payment": an extra or lump-sum payment on a debt you owe. It comes off the
 * balance on its date (see debtBalance), so the payoff dates move with it.
 */
export async function logDebtPaymentAction(input: {
  debtId: number;
  amount: number;
  date: string;
  note?: string | null;
}): Promise<{ error?: "signedOut" | "invalid" | "notFound" | "fromMovements" }> {
  const user = await getCurrentUser();
  if (!user) return { error: "signedOut" };

  const amount = Math.round(Number(input.amount) * 100) / 100;
  const date = String(input.date ?? "");
  if (!Number.isInteger(input.debtId) || !Number.isFinite(amount) || amount <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date > todayStr()) {
    return { error: "invalid" };
  }
  const [debt] = await db.select({ id: debts.id, fromMovements: debts.fromMovements }).from(debts).where(eq(debts.id, input.debtId));
  if (!debt) return { error: "notFound" };
  // Its repayments are the categorised movements; a logged one would count them twice.
  if (debt.fromMovements) return { error: "fromMovements" };

  const note = input.note?.trim() || null;
  await db.insert(debtPayments).values({ debtId: debt.id, kind: "extra", date, amount, note });
  revalidatePath("/", "layout");
  return {};
}

/**
 * "Saldo según el banco": the payoff figure the bank showed on a date (today or earlier).
 * One per debt and day, so typing the day again corrects it.
 */
export async function setDebtBankValueAction(input: {
  debtId: number;
  amount: number;
  date: string;
}): Promise<{ error?: "signedOut" | "invalid" | "notFound" }> {
  const user = await getCurrentUser();
  if (!user) return { error: "signedOut" };

  const amount = Math.round(Number(input.amount) * 100) / 100;
  const date = String(input.date ?? "");
  if (!Number.isInteger(input.debtId) || !Number.isFinite(amount) || amount <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date > todayStr()) {
    return { error: "invalid" };
  }
  const [debt] = await db.select({ id: debts.id, direction: debts.direction }).from(debts).where(eq(debts.id, input.debtId));
  if (!debt || debt.direction === "owed") return { error: "notFound" };

  await db
    .insert(debtBankValues)
    .values({ debtId: debt.id, date, amount })
    .onConflictDoUpdate({ target: [debtBankValues.debtId, debtBankValues.date], set: { amount } });
  revalidatePath("/", "layout");
  return {};
}

/** Takes a bank value back (a typo); the one before it, if any, counts again. */
export async function deleteDebtBankValueAction(id: number): Promise<{ error?: "signedOut" | "invalid" }> {
  const user = await getCurrentUser();
  if (!user) return { error: "signedOut" };
  if (!Number.isInteger(id)) return { error: "invalid" };
  await db.delete(debtBankValues).where(eq(debtBankValues.id, id));
  revalidatePath("/", "layout");
  return {};
}

/**
 * The new annual nominal rate of a debt with a variable rate, from this month on. The
 * months before it keep the rate they had (withNewRate), and its linked bills get the new
 * projected end date.
 */
export async function updateDebtRateAction(debtId: number, rate: number | null): Promise<{ error?: string }> {
  const user = await getCurrentUser();
  if (!user) return { error: "signedOut" };
  if (!Number.isInteger(debtId) || (rate != null && (!Number.isFinite(rate) || rate < 0 || rate > 1000))) return { error: "invalid" };

  const [debt] = await db.select().from(debts).where(eq(debts.id, debtId));
  if (!debt) return { error: "notFound" };
  if (debt.rateType !== "variable") return { error: "invalid" };

  const [row] = await db.update(debts).set(withNewRate(debt, rate || null, todayStr().slice(0, 7))).where(eq(debts.id, debtId)).returning();
  await syncLinkedBillsPeriod(row);
  revalidatePath("/", "layout");
  return {};
}

/**
 * "This month's payments" for a debt no recurring bill pays: mark this financial
 * month's minimum as paid, or take the mark off again. A status only; the unlinked
 * payoff model already counts every scheduled minimum.
 */
export async function setDebtMinimumPaidAction(debtId: number, paid: boolean): Promise<{ error?: string }> {
  const user = await getCurrentUser();
  if (!user) return { error: "signedOut" };
  const config = await getFinancialMonthConfig();
  return setDebtMinimumPaidForMonthAction(debtId, paid, currentFinancialMonth(config));
}

/**
 * Mark an unlinked debt's instalment paid (or unpaid) for one financial month. The
 * shared obligation list reads the same debt_payments row.
 */
export async function setDebtMinimumPaidForMonthAction(debtId: number, paid: boolean, month: string): Promise<{ error?: string }> {
  const user = await getCurrentUser();
  if (!user) return { error: "signedOut" };
  if (!Number.isInteger(debtId) || !/^\d{4}-\d{2}$/.test(month)) return { error: "invalid" };

  const [debt] = await db.select().from(debts).where(eq(debts.id, debtId));
  if (!debt) return { error: "notFound" };

  const config = await getFinancialMonthConfig();
  const { from, to } = financialMonthRangeByMonth(month, config);
  const today = todayStr();
  const inMonth = and(eq(debtPayments.debtId, debtId), eq(debtPayments.kind, "minimum"), gte(debtPayments.date, from), lte(debtPayments.date, to));
  await db.delete(debtPayments).where(inMonth);
  if (paid) {
    const date = today >= from && today <= to ? today : to;
    await db.insert(debtPayments).values({ debtId, kind: "minimum", date, amount: debt.minimumPayment });
  }
  revalidatePath("/debts");
  revalidatePath("/", "layout");
  return {};
}
