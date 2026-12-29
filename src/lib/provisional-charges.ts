// Charges an alert reported that may still change or vanish. They count in the balance,
// as the bank counts them, until a statement, a final charge, a refund or the owner
// settles them.
import { and, between, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { banks, provisionalCharges, transactions } from "@/db/schema";
import { shiftDate } from "@/lib/date-range";
import { deleteTransactionsAtomic } from "@/lib/delete-transactions";
import { isInternalTransferExpr } from "@/lib/internal-transfers";
import { isDateMonthClosed } from "@/lib/month-lock";
import { transactionIdRef } from "@/lib/reimbursed-amount";
import { recordAlertClaim } from "@/lib/recorded-alerts";
import { PROVISIONAL_TEXT, REVERSAL_TEXT, isUnnamedReversal, merchantWords, sameMerchant } from "@/lib/provisional-patterns";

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
  occurredAt?: string | null;
  account: string | null;
  counterAccount?: string | null;
  direction: string;
  amount: number;
  description: string;
  hash: string;
}

const sameAmount = (amount: number) => between(transactions.amount, amount - 0.005, amount + 0.005);
const merchantKey = (text: string) => [...new Set(merchantWords(text))].sort().join(" ");

/** Charges of this account and amount still waiting, newest first. */
async function waiting(row: AlertRow, days: number) {
  if (!row.account) return [];
  return db
    .select({ id: transactions.id, description: transactions.description })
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
  const match = (await waiting(row, FINAL_DAYS)).find((hold) => sameMerchant(hold.description, row.description));
  if (!match) return false;
  await recordAlertClaim({
    fingerprint: row.hash,
    transactionId: match.id,
    account: row.account,
    direction: row.direction,
    amount: row.amount,
    occurredAt: row.occurredAt ?? null,
    description: row.description,
    counterAccount: row.counterAccount ?? null,
  });
  await settleProvisional([match.id]);
  return true;
}

/** The named charge a refund undoes; ambiguous ones stay unpaired, a lone waiting one wins. */
async function namedRefundedCharge(charges: { id: number; date: string; description: string }[], description: string) {
  const matches = charges.filter((charge) => sameMerchant(charge.description, description));
  if (matches.length === 0) return undefined;
  const key = merchantKey(description);
  const exactMatches = matches.filter((charge) => key.length > 0 && merchantKey(charge.description) === key);
  if (exactMatches.length === 1) return exactMatches[0];
  if (matches.length === 1) return matches[0];
  const pool = exactMatches.length > 1 ? exactMatches : matches;
  const waitingRows = await db
    .select({ transactionId: provisionalCharges.transactionId })
    .from(provisionalCharges)
    .where(inArray(provisionalCharges.transactionId, pool.map((charge) => charge.id)));
  const waitingIds = new Set(waitingRows.map((row) => row.transactionId));
  const pending = pool.filter((charge) => waitingIds.has(charge.id));
  return pending.length === 1 ? pending[0] : undefined;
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
        eq(transactions.isManualTransfer, false),
        isNull(transactions.transferPairId),
        sameAmount(row.amount),
        between(transactions.date, shiftDate(row.date, -REFUND_DAYS), row.date),
      ),
    )
    .orderBy(desc(transactions.date), desc(transactions.id));
  const named = await namedRefundedCharge(charges, row.description);
  if (named) return named;
  // "Reversal" with no merchant in it: only an unambiguous hold of that amount.
  if (!isUnnamedReversal(row.description)) return undefined;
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

/** The owner's manual switch: mark an unpaired expense as waiting, or confirm it. */
export async function setProvisional(id: number, provisional: boolean): Promise<"ok" | "notFound" | "invalid" | "month_closed"> {
  const [row] = await db
    .select({ id: transactions.id, date: transactions.date, direction: transactions.direction, isInternalTransfer: isInternalTransferExpr })
    .from(transactions)
    .where(eq(transactions.id, id));
  if (!row) return "notFound";
  if (await isDateMonthClosed(row.date)) return "month_closed";
  if (provisional) {
    if (row.direction !== "expense" || row.isInternalTransfer) return "invalid";
    await db.insert(provisionalCharges).values({ transactionId: id }).onConflictDoNothing();
  } else {
    await db.delete(provisionalCharges).where(eq(provisionalCharges.transactionId, id));
  }
  return "ok";
}
