import { and, eq, gte, inArray, isNotNull, lte } from "drizzle-orm";
import { db } from "@/db";
import { debtRecurring, debtPayments, debts, goals, paydayPlans, transactions } from "@/db/schema";
import { goalDeltaForTransaction } from "@/lib/goal-contributions";
import type { Movement } from "@/lib/money-flow";
import { computePlannedReservation, type PaydayItemStatus } from "@/lib/payday-plan-calc";
import { getTransactionSplitTotal, roundToCents } from "@/lib/transaction-splits";

// Storage and reservation-release tracking for confirmed payday plans (payday_plans).
// Kept separate from payday-plan.ts so free-money.ts reads it without a circular import.

export interface FreePlanState {
  cycleSince: string;
  cycleUntil: string;
  fundsMonth: string;
  cushionGoalId: number | null;
  cushionGoalName: string | null;
  cushionAmount: number;
  cushionDone: number;
  cushionReserved: number;
  cushionStatus: PaydayItemStatus;
  extraDebtId: number | null;
  extraDebtName: string | null;
  extraDebtAmount: number;
  extraDebtDone: number;
  extraDebtReserved: number;
  extraDebtStatus: PaydayItemStatus;
  totalReserved: number;
  confirmedAt: string;
  updatedAt: string;
}

/**
 * Loads the confirmed payday plan for `[since, cycleTo]` (keyed by `since`) and
 * measures how much of its cushion and extra-debt amounts have already happened via
 * matching movements/payments in the cycle. Returns null when no plan exists for this
 * cycle so Libre stays bit-for-bit identical to before.
 */
export async function loadCyclePlanState(input: {
  since: string;
  cycleTo: string;
  cycleMovements: readonly Movement[];
}): Promise<FreePlanState | null> {
  const [plan] = await db
    .select()
    .from(paydayPlans)
    .where(eq(paydayPlans.cycleSince, input.since))
    .limit(1);
  if (!plan) return null;

  const [goalRow, debtRow, linkedTxRows, extraDebtRows, debtRecurringLinks] = await Promise.all([
    plan.cushionGoalId != null
      ? db.select({ id: goals.id, name: goals.name }).from(goals).where(eq(goals.id, plan.cushionGoalId)).limit(1)
      : Promise.resolve([]),
    plan.extraDebtId != null
      ? db.select({ id: debts.id, name: debts.name }).from(debts).where(eq(debts.id, plan.extraDebtId)).limit(1)
      : Promise.resolve([]),
    db
      .select({
        id: transactions.id,
        date: transactions.date,
        direction: transactions.direction,
        amount: transactions.amount,
        correctedAmount: transactions.correctedAmount,
        goalId: transactions.goalId,
        debtId: transactions.debtId,
        recurringItemId: transactions.recurringItemId,
      })
      .from(transactions)
      .where(and(gte(transactions.date, input.since), lte(transactions.date, input.cycleTo))),
    plan.extraDebtId != null
      ? db
          .select({ amount: debtPayments.amount })
          .from(debtPayments)
          .where(
            and(
              eq(debtPayments.debtId, plan.extraDebtId),
              eq(debtPayments.kind, "extra"),
              gte(debtPayments.date, input.since),
              lte(debtPayments.date, input.cycleTo),
            ),
          )
      : Promise.resolve([]),
    plan.extraDebtId != null
      ? db
          .select({ recurringItemId: debtRecurring.recurringItemId })
          .from(debtRecurring)
          .where(eq(debtRecurring.debtId, plan.extraDebtId))
      : Promise.resolve([]),
  ]);

  // Cushion matched: movements linked to the planned goal, plus savings transfers not
  // linked to a different goal. Each transaction counts at most once.
  let cushionTotal = 0;
  const goalMatchedIds = new Set<number>();
  const otherGoalIds = new Set<number>();
  if (plan.cushionAmount > 0) {
    for (const tx of linkedTxRows) {
      if (tx.goalId == null) continue;
      if (plan.cushionGoalId != null && tx.goalId === plan.cushionGoalId) {
        goalMatchedIds.add(tx.id);
        cushionTotal += goalDeltaForTransaction(tx.direction, getTransactionSplitTotal(tx.amount, tx.correctedAmount));
      } else {
        otherGoalIds.add(tx.id);
      }
    }
    for (const move of input.cycleMovements) {
      if (move.kind !== "saved") continue;
      if (goalMatchedIds.has(move.transactionId) || otherGoalIds.has(move.transactionId)) continue;
      if (move.date < input.since || move.date > input.cycleTo) continue;
      cushionTotal += goalDeltaForTransaction(move.direction, move.amount);
    }
  }
  const cushionDone = Math.max(0, roundToCents(cushionTotal));

  // Extra debt matched: manual extra payments logged on the debt (debt_payments.kind = 'extra')
  // OR tagged expense movements in the cycle that are beyond the regular instalment.
  // Takes max(logged, tagged) so logging AND importing/tagging the same payment never double-counts.
  let extraDebtDone = 0;
  if (plan.extraDebtAmount > 0 && plan.extraDebtId != null) {
    const loggedExtra = extraDebtRows.reduce((s, r) => s + Math.max(0, r.amount), 0);
    const hasLinkedBill = debtRecurringLinks.length > 0;
    const debtTx = linkedTxRows
      .filter((tx) => tx.debtId === plan.extraDebtId && tx.direction === "expense")
      .sort((a, b) => (a.date === b.date ? a.id - b.id : a.date.localeCompare(b.date)));

    let taggedExtra = 0;
    if (hasLinkedBill) {
      // Linked debts pay their regular instalment via the recurring item; any tagged
      // movement without a recurring link is an extra payment.
      for (const tx of debtTx) {
        if (tx.recurringItemId == null) {
          taggedExtra += getTransactionSplitTotal(tx.amount, tx.correctedAmount);
        }
      }
    } else {
      // Unlinked debts: the first tagged expense in a month settles the regular
      // instalment; subsequent ones in the same month count as extra.
      const seenMonth = new Set<string>();
      for (const tx of debtTx) {
        const month = tx.date.slice(0, 7);
        if (!seenMonth.has(month)) {
          seenMonth.add(month);
          continue;
        }
        taggedExtra += getTransactionSplitTotal(tx.amount, tx.correctedAmount);
      }
    }
    extraDebtDone = Math.max(0, roundToCents(Math.max(loggedExtra, taggedExtra)));
  }

  const reservation = computePlannedReservation({
    cushionAmount: plan.cushionAmount,
    cushionDone,
    extraDebtAmount: plan.extraDebtAmount,
    extraDebtDone,
  });

  return {
    cycleSince: plan.cycleSince,
    cycleUntil: plan.cycleUntil,
    fundsMonth: plan.fundsMonth,
    cushionGoalId: plan.cushionGoalId,
    cushionGoalName: goalRow[0]?.name ?? null,
    cushionAmount: roundToCents(plan.cushionAmount),
    cushionDone,
    cushionReserved: reservation.cushionReserved,
    cushionStatus: reservation.cushionStatus,
    extraDebtId: plan.extraDebtId,
    extraDebtName: debtRow[0]?.name ?? null,
    extraDebtAmount: roundToCents(plan.extraDebtAmount),
    extraDebtDone,
    extraDebtReserved: reservation.extraDebtReserved,
    extraDebtStatus: reservation.extraDebtStatus,
    totalReserved: reservation.totalReserved,
    confirmedAt: plan.confirmedAt,
    updatedAt: plan.updatedAt,
  };
}

/** Convenience lookup for tests or routes that need raw rows by goal/debt. */
export async function listAllPaydayPlans() {
  return db.select().from(paydayPlans).where(isNotNull(paydayPlans.cycleSince));
}

export async function getGoalIdsForIds(ids: number[]) {
  if (ids.length === 0) return [];
  return db.select({ id: goals.id, name: goals.name }).from(goals).where(inArray(goals.id, ids));
}
