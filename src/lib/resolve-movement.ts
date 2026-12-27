import { and, eq } from "drizzle-orm";
import { autoTagSpendFor } from "@/lib/spend-tags";
import { db } from "@/db";
import { banks, categories, debts, transactionSplits, transactions } from "@/db/schema";
import { breakTransferPair, normalizeAccountNumber } from "@/lib/internal-transfers";
import { linkManualTransferCounterpart, removeCounterpartForOriginal } from "@/lib/manual-transfer-counterpart";
import { MOVEMENT_NOTE_MAX, choiceTakesDebt, isMoneyChoice, moneyChoicesFor, type MoneyChoice } from "@/lib/money-choices";
import { isTransactionMonthClosed } from "@/lib/month-lock";

export interface MovementDecision {
  id: number;
  choice: MoneyChoice;
  /** The debt it belongs to (loan_received, debt_repayment). */
  debtId?: number | null;
  /** "What was it for?"; undefined leaves the movement's note alone. */
  note?: string | null;
  /** The other account (account number), for an own-account transfer or card payment. */
  account?: string | null;
}

export type MovementDecisionError = "invalid" | "notFound" | "wrongDirection" | "debtNotFound" | "accountNotFound" | "sameAccount" | "month_closed";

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
  const [row] = await db
    .select({ id: transactions.id, direction: transactions.direction, account: transactions.account })
    .from(transactions)
    .where(eq(transactions.id, input.id));
  if (!row) return { error: "notFound" };
  if (await isTransactionMonthClosed(row.id)) return { error: "month_closed" };
  if (!moneyChoicesFor(row.direction).includes(input.choice)) return { error: "wrongDirection" };
  const rawLinkAccount = (input.choice === "own_account" || input.choice === "credit_card_payment") && input.account ? input.account : null;
  const linkAccount = rawLinkAccount ? normalizeAccountNumber(rawLinkAccount) : null;
  if (linkAccount) {
    if (linkAccount === normalizeAccountNumber(row.account)) return { error: "sameAccount" };
    const bankRows = await db.select({ accountNumber: banks.accountNumber }).from(banks);
    if (!bankRows.some((b) => normalizeAccountNumber(b.accountNumber) === linkAccount)) return { error: "accountNotFound" };
  }

  const debtId = choiceTakesDebt(input.choice) ? (input.debtId ?? null) : null;
  if (debtId != null) {
    const [debt] = await db.select({ id: debts.id }).from(debts).where(and(eq(debts.id, debtId), eq(debts.direction, "owe")));
    if (!debt) return { error: "debtNotFound" };
  }

  const shared = { debtId, aiSuggestedCategoryId: null, isReimbursement: false, ...(note !== undefined ? { notes: note } : {}) };
  await db.delete(transactionSplits).where(eq(transactionSplits.transactionId, row.id));
  // Re-resolving the movement to any choice drops a generated counterpart it used to
  // have; a non-transfer choice also breaks a real pair.
  await removeCounterpartForOriginal(row.id);
  if (input.choice === "debt_repayment" || input.choice === "loan_received") breakTransferPair(row.id);
  if (input.choice === "debt_repayment") {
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
    // Filed as a repayment: its category may have its own "For" tag.
    await autoTagSpendFor([row.id]);
    return {};
  }
  const transferType = input.choice === "own_account" ? null : input.choice;
  await db
    .update(transactions)
    .set({
      ...shared,
      isManualTransfer: true,
      notTransfer: false,
      transferType,
    })
    .where(eq(transactions.id, row.id));
  if (linkAccount) {
    const linked = await linkManualTransferCounterpart({ transactionId: row.id, account: linkAccount, transferType });
    if (linked.error) return { error: linked.error };
  }
  return {};
}

export type PendingRechargeDecision = "own_bancolombia" | "other_person" | "reimbursement" | "loan_received";

/** The household's default "Other Income" category (renamed or not), else any income category. */
async function otherIncomeCategoryId(): Promise<number | null> {
  const rows = await db.select({ id: categories.id, group: categories.group, isGroup: categories.isGroup, configKey: categories.configKey }).from(categories);
  const byKey = rows.find((row) => !row.isGroup && row.configKey === "Other Income");
  if (byKey) return byKey.id;
  return rows.find((row) => !row.isGroup && row.group === "income")?.id ?? null;
}

/**
 * Bulk decision for unmatched incoming recharges (e.g. "Recarga desde Bancolombia"):
 *   - "own_bancolombia": own-money transfer (never income/spending; may still pair later);
 *   - "other_person": income from somebody else (`notTransfer = true`, never paired later);
 *   - "reimbursement": paid back (`isReimbursement = true, notTransfer = true`, never income, never paired);
 *   - "loan_received": borrowed (`isManualTransfer = true, transferType = 'loan_received'`, never income, never paired).
 */
export async function resolvePendingRechargesBulk(input: {
  ids: number[];
  decision: PendingRechargeDecision;
  categoryId?: number | null;
  note?: string | null;
}): Promise<{ updated: number; skippedLocked: number; error?: MovementDecisionError }> {
  const validIds = [...new Set(input.ids.filter((id) => Number.isInteger(id) && id > 0))];
  if (validIds.length === 0) return { updated: 0, skippedLocked: 0, error: "invalid" };
  const note = input.note === undefined ? undefined : input.note?.trim().slice(0, MOVEMENT_NOTE_MAX) || null;
  const incomeCategory =
    input.decision === "other_person"
      ? (input.categoryId ?? (await otherIncomeCategoryId()))
      : null;

  let updated = 0;
  let skippedLocked = 0;
  for (const id of validIds) {
    const [row] = await db
      .select({ id: transactions.id, direction: transactions.direction })
      .from(transactions)
      .where(eq(transactions.id, id));
    if (!row) continue;
    if (await isTransactionMonthClosed(id)) {
      skippedLocked++;
      continue;
    }

    if (input.decision === "own_bancolombia") {
      const res = await resolveMovement({ id, choice: "own_account", ...(note !== undefined ? { note } : {}) });
      if (!res.error) updated++;
    } else if (input.decision === "other_person" && row.direction === "expense") {
      // Outgoing holder-named move sent to someone else: counts as spending without
      // assigning an income category.
      await removeCounterpartForOriginal(id);
      breakTransferPair(id);
      await db
        .update(transactions)
        .set({
          isManualTransfer: false,
          notTransfer: true,
          transferType: null,
          isReimbursement: false,
          categoryId: input.categoryId ?? null,
          manuallyCategorized: true,
          aiSuggestedCategoryId: null,
          ...(note !== undefined ? { notes: note } : {}),
        })
        .where(eq(transactions.id, id));
      updated++;
    } else if (row.direction !== "income") {
      continue;
    } else if (input.decision === "loan_received") {
      const res = await resolveMovement({ id, choice: "loan_received", ...(note !== undefined ? { note } : {}) });
      if (!res.error) updated++;
    } else if (input.decision === "reimbursement") {
      await removeCounterpartForOriginal(id);
      breakTransferPair(id);
      await db
        .update(transactions)
        .set({
          isManualTransfer: false,
          notTransfer: true,
          transferType: null,
          isReimbursement: true,
          categoryId: null,
          manuallyCategorized: true,
          aiSuggestedCategoryId: null,
          ...(note !== undefined ? { notes: note } : {}),
        })
        .where(eq(transactions.id, id));
      updated++;
    } else if (input.decision === "other_person") {
      await removeCounterpartForOriginal(id);
      breakTransferPair(id);
      await db
        .update(transactions)
        .set({
          isManualTransfer: false,
          notTransfer: true,
          transferType: null,
          isReimbursement: false,
          categoryId: incomeCategory,
          manuallyCategorized: true,
          aiSuggestedCategoryId: null,
          ...(note !== undefined ? { notes: note } : {}),
        })
        .where(eq(transactions.id, id));
      updated++;
    }
  }
  return { updated, skippedLocked };
}
