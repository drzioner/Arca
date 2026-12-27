// What the money lent to, borrowed from and paid back between people does to their debts.
// Derived from the linked movements every time, never written onto the debt row, so that
// reverting or re-filing a movement undoes its effect. See docs/money-semantics.md.
import { shiftDate } from "@/lib/date-range";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { db } from "@/db";
import { debtDocuments, debtPayments, debtRecurring, debts, transactions } from "@/db/schema";
import type { Debt } from "@/db/schema";
import { PERSONAL_LOAN_TRANSFER_TYPES } from "@/lib/transfer-types";
import { debtBalanceDate, type DebtExtraPayment } from "@/app/debts/debt-shared";

type LoanDebt = Pick<
  Debt,
  "id" | "direction" | "startingBalance" | "originalAmount" | "balanceDate" | "startDate" | "startMonth" | "fromMovements" | "termMonths"
>;

export interface PersonalLoans {
  /**
   * The debt with what was lent or borrowed through its movements added (up to `asOf`).
   * A debt kept from movements counts all of them. A balance typed by hand already holds
   * whatever was lent up to its own date, so only later movements add to it.
   */
  debtFor: <T extends LoanDebt>(debt: T, asOf?: string) => T;
  /** The repayments linked to a debt, as extra payments for computeDebt / debtBalance. */
  repaymentsFor: (debtId: number) => DebtExtraPayment[];
}

/** How long after signing a loan's money still arrives. */
const DISBURSEMENT_DAYS = 30;

const cents = (n: number) => Math.round(n * 100) / 100;

export async function getPersonalLoans(): Promise<PersonalLoans> {
  const rows = await db
    .select({ debtId: transactions.debtId, date: transactions.date, amount: transactions.amount, type: transactions.transferType })
    .from(transactions)
    .where(
      and(
        isNotNull(transactions.debtId),
        eq(transactions.isManualTransfer, true),
        inArray(transactions.transferType, [...PERSONAL_LOAN_TRANSFER_TYPES]),
      ),
    )
    .orderBy(transactions.date);
  const byDebt = new Map<number, typeof rows>();
  for (const row of rows) byDebt.set(row.debtId!, [...(byDebt.get(row.debtId!) ?? []), row]);

  const isPrincipal = (type: string | null) => type === "loan_given" || type === "loan_received";
  const belongs = (direction: string, type: string | null) =>
    direction === "owed"
      ? type === "loan_given" || type === "loan_repayment_received"
      : type === "loan_received" || type === "loan_repayment_paid";
  // Every movement of one debt has a type of its direction; repayments need no more.
  const repaymentsFor = (debtId: number) =>
    (byDebt.get(debtId) ?? []).filter((r) => !isPrincipal(r.type)).map((r) => ({ date: r.date, amount: Math.abs(r.amount) }));

  function debtFor<T extends LoanDebt>(debt: T, asOf?: string): T {
    const all = (byDebt.get(debt.id) ?? []).filter((r) => belongs(debt.direction, r.type));
    if (all.length === 0) return debt;
    const balanceDate = debtBalanceDate(debt);
    const until = all.filter((r) => !asOf || r.date <= asOf);
    const sum = (list: typeof all) => cents(list.reduce((s, r) => s + Math.abs(r.amount), 0));
    // The disbursement of an instalment loan typed by hand (or the card it paid off) is
    // the principal already typed. Money borrowed later, or lent out, still adds.
    const signed = shiftDate(balanceDate, DISBURSEMENT_DAYS);
    const isDisbursement = (r: (typeof all)[number]) =>
      !debt.fromMovements && debt.termMonths != null && debt.direction === "owe" && r.date <= signed && Math.abs(r.amount) <= debt.startingBalance;
    const lent = sum(until.filter((r) => isPrincipal(r.type) && (debt.fromMovements || r.date > balanceDate) && !isDisbursement(r)));
    const startingBalance = cents(debt.startingBalance + lent);
    const total = cents((debt.originalAmount ?? debt.startingBalance) + lent);
    if (!debt.fromMovements) return lent > 0 ? { ...debt, startingBalance, originalAmount: total } : debt;
    // Kept from movements: it starts with the first of them, whatever order they were
    // filed in, and money paid back before the loan was filed still reads as returned.
    const repaid = sum(until.filter((r) => !isPrincipal(r.type)));
    const first = all[0].date < balanceDate ? all[0].date : balanceDate;
    return { ...debt, startingBalance, originalAmount: Math.max(total, repaid), balanceDate: first };
  }

  return { debtFor, repaymentsFor };
}

/**
 * Removes the person entries that were created from a movement and hold nothing any more
 * (their movements were reverted or filed as something else).
 */
export async function pruneEmptyPersonDebts(ids: readonly (number | null)[]): Promise<void> {
  for (const id of new Set(ids)) {
    if (id == null) continue;
    const [debt] = await db.select().from(debts).where(eq(debts.id, id));
    if (!debt?.fromMovements || debt.startingBalance !== 0) continue;
    const used = await Promise.all([
      db.select({ id: transactions.id }).from(transactions).where(eq(transactions.debtId, id)).limit(1),
      db.select({ id: debtPayments.debtId }).from(debtPayments).where(eq(debtPayments.debtId, id)).limit(1),
      db.select({ id: debtRecurring.debtId }).from(debtRecurring).where(eq(debtRecurring.debtId, id)).limit(1),
      db.select({ id: debtDocuments.debtId }).from(debtDocuments).where(eq(debtDocuments.debtId, id)).limit(1),
    ]);
    if (used.every((rows) => rows.length === 0)) await db.delete(debts).where(eq(debts.id, id));
  }
}
