// Charges an alert reported that may still change or vanish. They count in the balance,
// as the bank counts them, until a statement, a final charge, a refund or the owner
// settles them.
import { and, between, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { banks, provisionalCharges, transactions } from "@/db/schema";
import { shiftDate } from "@/lib/date-range";
import { deleteTransactionsAtomic } from "@/lib/delete-transactions";
import { isDateMonthClosed } from "@/lib/month-lock";
import { transactionIdRef } from "@/lib/reimbursed-amount";
import { PROVISIONAL_TEXT, REVERSAL_TEXT, merchantWords, sameMerchant } from "@/lib/provisional-patterns";

/** A final charge or a statement line follows its hold within these days. */
const FINAL_DAYS = 3;
/** A bank can take this long to give money back. */
const REFUND_DAYS = 15;

/** Column for a transactions query: the row is still waiting to be confirmed. */
export const isProvisionalExpr = sql<number>`EXISTS (SELECT 1 FROM provisional_charges p WHERE p.transaction_id = ${transactionIdRef})`;

/** The same, for lists built from rows already loaded. */
export async function provisionalIds(): Promise<Set<number>> {
  const rows = await db.select({ id: provisionalCharges.transactionId }).from(provisionalCharges);
  return new Set(rows.map((row) => row.id));
}

export interface AlertRow {
  date: string;
  account: string | null;
  direction: string;
  amount: number;
  description: string;
  hash: string;
}

const sameAmount = (amount: number) => between(transactions.amount, amount - 0.005, amount + 0.005);

/** Charges of this account and amount still waiting, newest first. */
async function waiting(row: AlertRow, days: number) {
  if (!row.account) return [];
  return db
    .select({ id: transactions.id, description: transactions.description, fingerprint: transactions.alertFingerprint })
    .from(provisionalCharges)
    .innerJoin(transactions, eq(transactions.id, provisionalCharges.transactionId))
    .where(and(eq(transactions.account, row.account), sameAmount(row.amount), between(transactions.date, shiftDate(row.date, -days), row.date)))
    .orderBy(desc(transactions.id));
}

export async function settleProvisional(ids: readonly number[]): Promise<void> {
  if (ids.length > 0) await db.delete(provisionalCharges).where(inArray(provisionalCharges.transactionId, [...ids]));
}

/**
 * The final charge of a hold already recorded: same account, amount and merchant. The
 * hold stands for it and is settled, so the money is not counted twice.
 */
export async function claimsProvisional(row: AlertRow): Promise<boolean> {
  if (row.direction !== "expense" || PROVISIONAL_TEXT.test(row.description)) return false;
  const match = (await waiting(row, FINAL_DAYS)).find((hold) => !hold.fingerprint && sameMerchant(hold.description, row.description));
  if (!match) return false;
  await db.update(transactions).set({ alertFingerprint: row.hash }).where(eq(transactions.id, match.id));
  await settleProvisional([match.id]);
  return true;
}

/** The charge a refund undoes: same account and amount, and the same merchant. */
async function refundedCharge(row: AlertRow) {
  const charges = await db
    .select({ id: transactions.id, date: transactions.date, description: transactions.description })
    .from(transactions)
    .where(
      and(
        eq(transactions.account, row.account!),
        eq(transactions.direction, "expense"),
        eq(transactions.excludeFromReports, false),
        sameAmount(row.amount),
        between(transactions.date, shiftDate(row.date, -REFUND_DAYS), row.date),
      ),
    )
    .orderBy(desc(transactions.date), desc(transactions.id));
  const named = charges.find((charge) => sameMerchant(charge.description, row.description));
  if (named) return named;
  // "Reversal" with no merchant in it: only an unambiguous hold of that amount.
  if (merchantWords(row.description).length > 0) return undefined;
  const holds = await waiting(row, REFUND_DAYS);
  return holds.length === 1 ? charges.find((charge) => charge.id === holds[0].id) : undefined;
}

/** After a movement is stored: mark a hold, or match a refund with what it undoes. */
export async function afterStored(row: AlertRow, id: number, fromAlert: boolean): Promise<void> {
  if (row.direction === "expense") {
    if (fromAlert && PROVISIONAL_TEXT.test(row.description)) await db.insert(provisionalCharges).values({ transactionId: id }).onConflictDoNothing();
    return;
  }
  if (!row.account || !REVERSAL_TEXT.test(row.description)) return;
  const charge = await refundedCharge(row);
  if (!charge || (await isDateMonthClosed(charge.date)) || (await isDateMonthClosed(row.date))) return;
  // Both stay, so the balance is right; neither is spending or income.
  await db.update(transactions).set({ excludeFromReports: true }).where(inArray(transactions.id, [charge.id, id]));
  await settleProvisional([charge.id]);
}

export interface ProvisionalCharge {
  id: number;
  date: string;
  amount: number;
  description: string;
  account: string | null;
}

export async function listProvisional(): Promise<ProvisionalCharge[]> {
  return db
    .select({ id: transactions.id, date: transactions.date, amount: transactions.amount, description: transactions.description, account: banks.displayName })
    .from(provisionalCharges)
    .innerJoin(transactions, eq(transactions.id, provisionalCharges.transactionId))
    .leftJoin(banks, eq(banks.accountNumber, transactions.account))
    .where(isNull(transactions.transferPairId))
    .orderBy(desc(transactions.date), desc(transactions.id));
}

/** The owner's answer to "was it charged?"; false when the row is not waiting. */
export async function answerProvisional(id: number, charged: boolean): Promise<boolean> {
  const [row] = await db.select({ id: provisionalCharges.transactionId }).from(provisionalCharges).where(eq(provisionalCharges.transactionId, id));
  if (!row) return false;
  if (charged) await settleProvisional([id]);
  else deleteTransactionsAtomic([id]);
  return true;
}
