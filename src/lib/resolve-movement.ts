import { and, asc, eq, inArray } from "drizzle-orm";
import { autoTagSpendFor } from "@/lib/spend-tags";
import { db } from "@/db";
import { banks, categories, debts, merchants, transactionSplits, transactions } from "@/db/schema";
import { breakTransferPair, normalizeAccountNumber } from "@/lib/internal-transfers";
import { COUNTERPART_SOURCE, linkManualTransferCounterpart, removeCounterpartForOriginal } from "@/lib/manual-transfer-counterpart";
import {
  MOVEMENT_NOTE_MAX,
  debtDirectionForChoice,
  isLoanChoice,
  isMoneyChoice,
  moneyChoicesFor,
  type MoneyChoice,
  type PeopleChoice,
} from "@/lib/money-choices";
import { recalculateFundsMonths } from "@/lib/funding-month";
import { isTransactionMonthClosed } from "@/lib/month-lock";
import { pruneEmptyPersonDebts } from "@/lib/personal-loans";

export interface MovementDecision {
  id: number;
  choice: MoneyChoice;
  /** The debt it belongs to (loan_received, loan_given, loan_repayment_received, loan_repayment_paid, debt_repayment). */
  debtId?: number | null;
  /** Create a new person debt in one step instead of picking an existing one. */
  newDebtName?: string | null;
  /** "What was it for?"; undefined leaves the movement's note alone. */
  note?: string | null;
  /** The other account (account number), for an own-account transfer or card payment. */
  account?: string | null;
}

export type MovementDecisionError =
  | "invalid"
  | "notFound"
  | "wrongDirection"
  | "debtNotFound"
  | "accountNotFound"
  | "sameAccount"
  | "categoryNotFound"
  | "month_closed";

/** What a repayment is filed under: the Loans default (renamed or not), when there is one. */
async function repaymentCategoryId(): Promise<number | null> {
  const [loans] = await db.select({ id: categories.id }).from(categories).where(and(eq(categories.configKey, "Loans"), eq(categories.isGroup, false)));
  return loans?.id ?? null;
}

const personKey = (name: string) => name.normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/\s+/g, " ").trim().toLowerCase();

/** The person's entry on that side of Debts, by name; a new one, kept from its movements, if none. */
async function personDebtId(name: string, direction: "owe" | "owed", date: string): Promise<number> {
  const rows = await db.select({ id: debts.id, name: debts.name }).from(debts).where(eq(debts.direction, direction));
  const known = rows.find((d) => personKey(d.name) === personKey(name));
  if (known) return known.id;
  const [created] = await db
    .insert(debts)
    .values({
      name: name.trim().slice(0, 120),
      direction,
      startingBalance: 0,
      startMonth: date.slice(0, 7),
      startDate: date,
      balanceDate: date,
      instalmentType: "irregular",
      fromMovements: true,
    })
    .returning({ id: debts.id });
  return created.id;
}

/** The debt each of these movements is linked to now, read before re-filing them. */
async function linkedDebtIds(ids: number[]): Promise<(number | null)[]> {
  const rows = await db.select({ debtId: transactions.debtId }).from(transactions).where(inArray(transactions.id, ids));
  return rows.map((r) => r.debtId);
}

/**
 * Stores what the owner said a movement was.
 * - own_account / credit_card_payment / loan_received / loan_given /
 *   loan_repayment_received / loan_repayment_paid: out of income and spending.
 * - debt_repayment: formal debt instalment (stays spending under commitments).
 */
export async function resolveMovement(input: MovementDecision): Promise<{ error?: MovementDecisionError; debtId?: number | null }> {
  if (!Number.isInteger(input.id) || !isMoneyChoice(input.choice)) return { error: "invalid" };
  const note = input.note === undefined ? undefined : input.note?.trim().slice(0, MOVEMENT_NOTE_MAX) || null;
  const [row] = await db
    .select({ id: transactions.id, date: transactions.date, direction: transactions.direction, account: transactions.account, debtId: transactions.debtId })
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

  const requiredDir = debtDirectionForChoice(input.choice);
  let debtId: number | null = requiredDir ? (input.debtId ?? null) : null;
  const newDebtName = requiredDir && input.newDebtName ? input.newDebtName.trim() : "";
  if (debtId != null && requiredDir) {
    const [debt] = await db.select({ id: debts.id }).from(debts).where(and(eq(debts.id, debtId), eq(debts.direction, requiredDir)));
    if (!debt) return { error: "debtNotFound" };
  } else if (newDebtName && requiredDir) {
    debtId = await personDebtId(newDebtName, requiredDir, row.date);
  }

  const shared = { debtId, aiSuggestedCategoryId: null, isReimbursement: false, ...(note !== undefined ? { notes: note } : {}) };
  await db.delete(transactionSplits).where(eq(transactionSplits.transactionId, row.id));
  // Re-resolving the movement to any choice drops a generated counterpart it used to
  // have; a non-transfer or loan choice also breaks a real pair.
  await removeCounterpartForOriginal(row.id);
  if (input.choice === "debt_repayment" || isLoanChoice(input.choice)) breakTransferPair(row.id);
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
    await pruneEmptyPersonDebts([row.debtId]);
    return newDebtName ? { debtId } : {};
  }
  const transferType = input.choice === "own_account" ? null : input.choice;
  await db
    .update(transactions)
    .set({
      ...shared,
      isManualTransfer: true,
      notTransfer: false,
      transferType,
      categoryId: null,
      budgetTypeOverride: null,
      manuallyCategorized: true,
      spendTagId: null,
      spendTagSource: null,
    })
    .where(eq(transactions.id, row.id));
  if (linkAccount) {
    const linked = await linkManualTransferCounterpart({ transactionId: row.id, account: linkAccount, transferType });
    if (linked.error) return { error: linked.error };
  }
  // A loan or own money is not income any more, so its automatic funds month goes.
  await recalculateFundsMonths([row.id]);
  await pruneEmptyPersonDebts([row.debtId]);
  return newDebtName ? { debtId } : {};
}

/**
 * Finds the household's first cash account, or creates one in one tap with
 * startingBalance = 0 and startingDate = null so Libre/forecast stay active and every
 * moved withdrawal and cash expense counts accurately.
 */
export async function ensureCashAccount(defaultName = "Efectivo"): Promise<{ id: number; accountNumber: string }> {
  const existing = await db
    .select({ id: banks.id, accountNumber: banks.accountNumber })
    .from(banks)
    .where(eq(banks.cardType, "cash"))
    .orderBy(asc(banks.id))
    .limit(1);
  if (existing[0]?.accountNumber) {
    return { id: existing[0].id, accountNumber: existing[0].accountNumber };
  }
  const [created] = await db
    .insert(banks)
    .values({
      accountNumber: null,
      displayName: defaultName.trim() || "Efectivo",
      icon: "IconCash",
      color: "#22c55e",
      cardType: "cash",
      startingBalance: 0,
      startingDate: null,
      transferKind: "cash_withdrawal",
      includeInNetWorth: true,
      netWorthExcluded: false,
    })
    .returning({ id: banks.id });
  const accountNumber = `CUSTOM-${created.id}`;
  await db.update(banks).set({ accountNumber }).where(eq(banks.id, created.id));
  return { id: created.id, accountNumber };
}

/**
 * Moves a cash withdrawal into a cash account (creating one in one tap if missing).
 * Leaves spending and income unchanged; the cash account balance rises and spending
 * from that cash account is recorded normally afterwards.
 */
export async function resolveCashToWallet(input: {
  id: number;
  account?: string | null;
  defaultCashName?: string;
  note?: string | null;
}): Promise<{ error?: MovementDecisionError; account?: string }> {
  if (!Number.isInteger(input.id) || input.id <= 0) return { error: "invalid" };
  const [row] = await db
    .select({ id: transactions.id, direction: transactions.direction, account: transactions.account, debtId: transactions.debtId })
    .from(transactions)
    .where(eq(transactions.id, input.id));
  if (!row) return { error: "notFound" };
  if (await isTransactionMonthClosed(row.id)) return { error: "month_closed" };
  if (row.direction !== "expense") return { error: "wrongDirection" };

  let cashAccount: string;
  if (input.account) {
    const normalized = normalizeAccountNumber(input.account);
    if (!normalized) return { error: "invalid" };
    if (normalized === normalizeAccountNumber(row.account)) return { error: "sameAccount" };
    const cashRows = await db.select({ accountNumber: banks.accountNumber }).from(banks).where(eq(banks.cardType, "cash"));
    if (!cashRows.some((b) => normalizeAccountNumber(b.accountNumber) === normalized)) return { error: "accountNotFound" };
    cashAccount = normalized;
  } else {
    cashAccount = (await ensureCashAccount(input.defaultCashName)).accountNumber;
    if (cashAccount === normalizeAccountNumber(row.account)) return { error: "sameAccount" };
  }

  const note = input.note === undefined ? undefined : input.note?.trim().slice(0, MOVEMENT_NOTE_MAX) || null;
  await db.delete(transactionSplits).where(eq(transactionSplits.transactionId, row.id));
  await removeCounterpartForOriginal(row.id);
  breakTransferPair(row.id);
  await db
    .update(transactions)
    .set({
      isManualTransfer: true,
      notTransfer: false,
      transferType: "cash_withdrawal",
      categoryId: null,
      debtId: null,
      isReimbursement: false,
      budgetTypeOverride: null,
      manuallyCategorized: true,
      aiSuggestedCategoryId: null,
      spendTagId: null,
      spendTagSource: null,
      ...(note !== undefined ? { notes: note } : {}),
    })
    .where(eq(transactions.id, row.id));
  const linked = await linkManualTransferCounterpart({
    transactionId: row.id,
    account: cashAccount,
    transferType: "cash_withdrawal",
  });
  if (linked.error) return { error: linked.error };
  await pruneEmptyPersonDebts([row.debtId]);
  return { account: cashAccount };
}

/**
 * Reverts any movement marked internal (or generated counterpart) so it can be
 * categorised again. Removes a generated counterpart and breaks any transfer pair.
 */
export async function revertInternalTransfer(id: number): Promise<{ error?: MovementDecisionError; deletedCounterpart?: boolean; originalId?: number | null }> {
  if (!Number.isInteger(id) || id <= 0) return { error: "invalid" };
  const [row] = await db
    .select({ id: transactions.id, source: transactions.source, transferPairId: transactions.transferPairId, debtId: transactions.debtId })
    .from(transactions)
    .where(eq(transactions.id, id));
  if (!row) return { error: "notFound" };
  if (await isTransactionMonthClosed(row.id)) return { error: "month_closed" };

  if (row.source === COUNTERPART_SOURCE) {
    const originalId = row.transferPairId ?? null;
    if (originalId != null) {
      if (await isTransactionMonthClosed(originalId)) return { error: "month_closed" };
      await db
        .update(transactions)
        .set({
          transferPairId: null,
          isManualTransfer: false,
          notTransfer: true,
          transferType: null,
          debtId: null,
          manuallyCategorized: false,
        })
        .where(eq(transactions.id, originalId));
    }
    await db.delete(transactions).where(eq(transactions.id, row.id));
    return { deletedCounterpart: true, originalId };
  }

  await removeCounterpartForOriginal(row.id);
  breakTransferPair(row.id);
  await db
    .update(transactions)
    .set({
      isManualTransfer: false,
      notTransfer: true,
      transferType: null,
      debtId: null,
      budgetTypeOverride: null,
      manuallyCategorized: false,
    })
    .where(eq(transactions.id, row.id));
  await pruneEmptyPersonDebts([row.debtId]);
  return { deletedCounterpart: false, originalId: row.id };
}

/**
 * Files one or more movements as a gift or support sent (spending) or received (income
 * separate from salary). Only gifts/support may remember the choice per recipient via
 * merchants.defaultCategoryId — loans never do.
 */
export async function resolveGiftMovement(input: {
  ids: number[];
  categoryId: number;
  note?: string | null;
  rememberRecipient?: boolean;
}): Promise<{ updated: number; skippedLocked: number; error?: MovementDecisionError }> {
  const validIds = [...new Set(input.ids.filter((id) => Number.isInteger(id) && id > 0))];
  if (validIds.length === 0 || !Number.isInteger(input.categoryId) || input.categoryId <= 0) {
    return { updated: 0, skippedLocked: 0, error: "invalid" };
  }
  const [cat] = await db.select({ id: categories.id, isGroup: categories.isGroup }).from(categories).where(eq(categories.id, input.categoryId));
  if (!cat || cat.isGroup) return { updated: 0, skippedLocked: 0, error: "categoryNotFound" };

  const note = input.note === undefined ? undefined : input.note?.trim().slice(0, MOVEMENT_NOTE_MAX) || null;
  let updated = 0;
  let skippedLocked = 0;
  const touchedIds: number[] = [];
  const merchantIds = new Set<number>();
  const before = await linkedDebtIds(validIds);

  for (const id of validIds) {
    const [row] = await db
      .select({ id: transactions.id, merchantId: transactions.merchantId })
      .from(transactions)
      .where(eq(transactions.id, id));
    if (!row) continue;
    if (await isTransactionMonthClosed(id)) {
      skippedLocked++;
      continue;
    }
    await db.delete(transactionSplits).where(eq(transactionSplits.transactionId, id));
    await removeCounterpartForOriginal(id);
    breakTransferPair(id);
    await db
      .update(transactions)
      .set({
        isManualTransfer: false,
        notTransfer: true,
        transferType: null,
        isReimbursement: false,
        debtId: null,
        budgetTypeOverride: null,
        categoryId: cat.id,
        manuallyCategorized: true,
        aiSuggestedCategoryId: null,
        ...(note !== undefined ? { notes: note } : {}),
      })
      .where(eq(transactions.id, id));
    touchedIds.push(id);
    if (row.merchantId != null) merchantIds.add(row.merchantId);
    updated++;
  }

  if (touchedIds.length > 0) {
    await recalculateFundsMonths(touchedIds);
    await autoTagSpendFor(touchedIds);
    await pruneEmptyPersonDebts(before);
  }
  if (input.rememberRecipient && merchantIds.size > 0) {
    await db
      .update(merchants)
      .set({ defaultCategoryId: cat.id })
      .where(inArray(merchants.id, [...merchantIds]));
  }
  return { updated, skippedLocked };
}

/**
 * Applies a plain-language decision to a group of movements (e.g. grouped by recipient
 * in Needs review). Remembers per recipient ONLY for gift_sent / gift_received; loans
 * create at most one shared debt row when newDebtName is given and never save any rule
 * or merchant default.
 */
export async function resolveGroupDecision(input: {
  ids: number[];
  choice: PeopleChoice | "cash_to_wallet";
  categoryId?: number | null;
  debtId?: number | null;
  newDebtName?: string | null;
  note?: string | null;
  account?: string | null;
  defaultCashName?: string;
  rememberRecipient?: boolean;
}): Promise<{ updated: number; skippedLocked: number; debtId?: number | null; error?: MovementDecisionError }> {
  const validIds = [...new Set(input.ids.filter((id) => Number.isInteger(id) && id > 0))];
  if (validIds.length === 0) return { updated: 0, skippedLocked: 0, error: "invalid" };

  if (input.choice === "gift_sent" || input.choice === "gift_received") {
    if (input.categoryId == null) return { updated: 0, skippedLocked: 0, error: "categoryNotFound" };
    return resolveGiftMovement({
      ids: validIds,
      categoryId: input.categoryId,
      note: input.note,
      rememberRecipient: input.rememberRecipient ?? false,
    });
  }

  if (input.choice === "expense" || input.choice === "income") {
    if (input.categoryId == null) return { updated: 0, skippedLocked: 0, error: "categoryNotFound" };
    return resolveGiftMovement({
      ids: validIds,
      categoryId: input.categoryId,
      note: input.note,
      rememberRecipient: false,
    });
  }

  const note = input.note === undefined ? undefined : input.note?.trim().slice(0, MOVEMENT_NOTE_MAX) || null;
  if (input.choice === "reimbursement") {
    const before = await linkedDebtIds(validIds);
    let updated = 0;
    let skippedLocked = 0;
    for (const id of validIds) {
      const [row] = await db.select({ id: transactions.id, direction: transactions.direction }).from(transactions).where(eq(transactions.id, id));
      if (!row || row.direction !== "income") continue;
      if (await isTransactionMonthClosed(id)) {
        skippedLocked++;
        continue;
      }
      await db.delete(transactionSplits).where(eq(transactionSplits.transactionId, id));
      await removeCounterpartForOriginal(id);
      breakTransferPair(id);
      await db
        .update(transactions)
        .set({
          isManualTransfer: false,
          notTransfer: true,
          transferType: null,
          isReimbursement: true,
          debtId: null,
          budgetTypeOverride: null,
          categoryId: null,
          manuallyCategorized: true,
          aiSuggestedCategoryId: null,
          spendTagId: null,
          spendTagSource: null,
          ...(note !== undefined ? { notes: note } : {}),
        })
        .where(eq(transactions.id, id));
      updated++;
    }
    await pruneEmptyPersonDebts(before);
    return { updated, skippedLocked };
  }

  if (input.choice === "cash_to_wallet") {
    let updated = 0;
    let skippedLocked = 0;
    for (const id of validIds) {
      const res = await resolveCashToWallet({ id, account: input.account, defaultCashName: input.defaultCashName, note: input.note });
      if (res.error === "month_closed") skippedLocked++;
      else if (res.error) return { updated, skippedLocked, error: res.error };
      else updated++;
    }
    return { updated, skippedLocked };
  }

  // Loan choices and own_account: NEVER remember per recipient!
  let sharedDebtId = input.debtId ?? null;
  let updated = 0;
  let skippedLocked = 0;
  for (const id of validIds) {
    const res = await resolveMovement({
      id,
      choice: input.choice,
      debtId: sharedDebtId,
      // Only create the debt once; subsequent rows in the group link to the created debt.
      newDebtName: sharedDebtId == null ? input.newDebtName : null,
      note: input.note,
      account: input.account,
    });
    if (res.error === "month_closed") {
      skippedLocked++;
      continue;
    }
    if (res.error) return { updated, skippedLocked, error: res.error };
    if (sharedDebtId == null && res.debtId != null) sharedDebtId = res.debtId;
    updated++;
  }
  return { updated, skippedLocked, debtId: sharedDebtId };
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
