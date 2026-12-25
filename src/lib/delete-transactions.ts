import { and, eq, inArray, notInArray, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { goals, transactions } from "@/db/schema";
import { goalDeltaForTransaction } from "@/lib/goal-contributions";
import { COUNTERPART_SOURCE } from "@/lib/manual-transfer-counterpart";
import { getTransactionSplitTotal } from "@/lib/transaction-splits";

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Deletes movements and all their coupled side effects inside an active SQLite
 * transaction: generated manual counterparts, surviving transfer-pair links,
 * goal balance reversals, and (via foreign keys) splits, reimbursements and
 * bill/payslip links. Any month-close trigger or database error aborts the
 * entire transaction so nothing is left partially updated.
 */
export function deleteTransactionsInTx(tx: DbTx, ids: readonly number[]): number {
  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length === 0) return 0;

  const counterparts = tx
    .select({ id: transactions.id })
    .from(transactions)
    .where(
      and(
        eq(transactions.source, COUNTERPART_SOURCE),
        or(inArray(transactions.id, uniqueIds), inArray(transactions.transferPairId, uniqueIds)),
      ),
    )
    .all();

  const allIds = [...new Set([...uniqueIds, ...counterparts.map((row) => row.id)])];
  const doomed = tx
    .select({
      id: transactions.id,
      goalId: transactions.goalId,
      amount: transactions.amount,
      correctedAmount: transactions.correctedAmount,
      direction: transactions.direction,
    })
    .from(transactions)
    .where(inArray(transactions.id, allIds))
    .all();

  if (doomed.length === 0) return 0;
  const doomedIds = doomed.map((row) => row.id);

  // Break pair links on surviving movements explicitly (in case an older database
  // lacks ON DELETE SET NULL on transfer_pair_id). transfer_pair_id is not locked
  // by closed-month triggers, and rolls back if the delete below aborts.
  tx.update(transactions)
    .set({ transferPairId: null })
    .where(and(inArray(transactions.transferPairId, doomedIds), notInArray(transactions.id, doomedIds)))
    .run();

  // Month-close triggers on transactions (and cascading transaction_splits) run
  // here; any failure rolls back the whole transaction.
  tx.delete(transactions).where(inArray(transactions.id, doomedIds)).run();

  for (const row of doomed) {
    if (!row.goalId) continue;
    const delta = -goalDeltaForTransaction(row.direction, getTransactionSplitTotal(row.amount, row.correctedAmount));
    if (!delta) continue;
    tx.update(goals)
      .set({ currentAmount: sql`${goals.currentAmount} + ${delta}` })
      .where(eq(goals.id, row.goalId))
      .run();
  }

  return doomed.length;
}

/** Atomically deletes the given movement ids and all coupled state in one transaction. */
export function deleteTransactionsAtomic(ids: readonly number[]): number {
  return db.transaction((tx) => deleteTransactionsInTx(tx, ids));
}
