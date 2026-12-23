import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { categories, debts, transactionSplits, transactions } from "@/db/schema";
import { breakTransferPair } from "@/lib/internal-transfers";
import { MOVEMENT_NOTE_MAX, choiceTakesDebt, isMoneyChoice, moneyChoicesFor, type MoneyChoice } from "@/lib/money-choices";

export interface MovementDecision {
  id: number;
  choice: MoneyChoice;
  /** The debt it belongs to (loan_received, debt_repayment). */
  debtId?: number | null;
  /** "What was it for?"; undefined leaves the movement's note alone. */
  note?: string | null;
}

export type MovementDecisionError = "invalid" | "notFound" | "wrongDirection" | "debtNotFound";

/** What a repayment is filed under: the Loans default (renamed or not), when there is one. */
async function repaymentCategoryId(): Promise<number | null> {
  const [loans] = await db.select({ id: categories.id }).from(categories).where(and(eq(categories.configKey, "Loans"), eq(categories.isGroup, false)));
  return loans?.id ?? null;
}

/**
 * Stores what the owner said a movement was. The first three are transfers: out of income
 * and spending for good. A repayment stays spending, under commitments: in the Loans
 * category when there is one, and as a commitment by itself when there isn't.
 */
export async function resolveMovement(input: MovementDecision): Promise<{ error?: MovementDecisionError }> {
  if (!Number.isInteger(input.id) || !isMoneyChoice(input.choice)) return { error: "invalid" };
  const note = input.note === undefined ? undefined : input.note?.trim().slice(0, MOVEMENT_NOTE_MAX) || null;
  const [row] = await db.select({ id: transactions.id, direction: transactions.direction }).from(transactions).where(eq(transactions.id, input.id));
  if (!row) return { error: "notFound" };
  if (!moneyChoicesFor(row.direction).includes(input.choice)) return { error: "wrongDirection" };

  const debtId = choiceTakesDebt(input.choice) ? (input.debtId ?? null) : null;
  if (debtId != null) {
    const [debt] = await db.select({ id: debts.id }).from(debts).where(and(eq(debts.id, debtId), eq(debts.direction, "owe")));
    if (!debt) return { error: "debtNotFound" };
  }

  const shared = { debtId, aiSuggestedCategoryId: null, isReimbursement: false, ...(note !== undefined ? { notes: note } : {}) };
  await db.delete(transactionSplits).where(eq(transactionSplits.transactionId, row.id));
  if (input.choice === "debt_repayment") {
    breakTransferPair(row.id);
    await db
      .update(transactions)
      .set({
        ...shared,
        isManualTransfer: false,
        notTransfer: true,
        transferType: null,
        categoryId: await repaymentCategoryId(),
        manuallyCategorized: true,
        budgetTypeOverride: "schulden",
      })
      .where(eq(transactions.id, row.id));
    return {};
  }
  await db
    .update(transactions)
    .set({
      ...shared,
      isManualTransfer: true,
      notTransfer: false,
      transferType: input.choice === "own_account" ? null : input.choice,
      categoryId: null,
      merchantId: null,
    })
    .where(eq(transactions.id, row.id));
  return {};
}
