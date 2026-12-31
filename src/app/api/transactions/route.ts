import { pruneEmptyPersonDebts } from "@/lib/personal-loans";
import { isPersonalLoanTransferType } from "@/lib/transfer-types";
import { autoTagDebtPayments } from "@/lib/debt-auto-tag";
import { autoTagSpendFor, spendTagExists } from "@/lib/spend-tags";
import { isTaggableExpense } from "@/lib/spend-tag-shared";
import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { transactions, categories, transactionSplits, idempotencyKeys, banks } from "@/db/schema";
import { eq, desc, and, gte, lte, inArray, like, lt, sql } from "drizzle-orm";
import { amountsMatch, getTransactionSplitTotal, roundToCents } from "@/lib/transaction-splits";
import { requireAuth, getCurrentUser } from "@/lib/auth";
import { toBudgetPart } from "@/lib/budget-parts";
import { adjustGoalAmount, goalDeltaForTransaction } from "@/lib/goal-contributions";
import { resolveMerchantIdFor } from "@/lib/merchants";
import { recordActivity, selectRowsByIds } from "@/lib/activity-log";
import { bulkCategoryMoveEntry, fundsMonthChangedEntry, type ActivityEntryInput } from "@/lib/activity-log-entries";
import { isValidISODate } from "@/lib/date-valid";
import { breakTransferPair, isInternalTransferExpr } from "@/lib/internal-transfers";
import { removeCounterpartForOriginal, syncManualCounterpart } from "@/lib/manual-transfer-counterpart";
import { deleteTransactionsAtomic } from "@/lib/delete-transactions";
import { isValidFundsMonth, recalculateFundsMonths, resolveFundsMonthForWrite } from "@/lib/funding-month";
import { isMonthClosedError } from "@/lib/month-closed";
import { isSavingsCategory } from "@/lib/money-kind";
import { afterStored } from "@/lib/provisional-charges";
import { monthClosedResponse } from "@/lib/month-closed-response";
import { getLockedTransactionIds, isDateMonthClosed, isTransactionMonthClosed } from "@/lib/month-lock";
import { scheduleNotificationChecks } from "@/lib/notifications";

// The columns a client may set. Everything else in a request body is dropped, so a body
// can never touch `id`, `importHash`, `reportedBalance` or `createdAt`.
const WRITABLE_FIELDS = [
  "date",
  "direction",
  "type",
  "amount",
  "correctedAmount",
  "description",
  "rawDescription",
  "categoryId",
  "merchantId",
  "manuallyCategorized",
  "source",
  "account",
  "counterAccount",
  "brandIcon",
  "brandIconColor",
  "brandIconBgColor",
  "notes",
  "customName",
  "budgetTypeOverride",
  "isManualTransfer",
  "notTransfer",
  "isReimbursement",
  "excludeFromReports",
  "expectedReimbursement",
  "sharedWithCount",
  "receiptUrl",
  "goalId",
  "debtId",
  "recurringItemId",
  "transferType",
  "spendTagId",
  // The month the money is available in (income) or counts in the budget (a spending
  // expense; lib/funding-month.ts), with the flag saying the owner picked it by hand.
  "fundsMonth",
  "fundsMonthManual",
] as const;

type WritableField = (typeof WRITABLE_FIELDS)[number];
type TransactionPatch = Partial<Pick<typeof transactions.$inferInsert, WritableField>>;
// Changes after which an automatic "For" tag may come out differently.
const RETAG_TRIGGERS = ["categoryId", "recurringItemId", "merchantId", "isReimbursement", "notTransfer", "isManualTransfer", "direction"] as const;
const retags = (data: object) => RETAG_TRIGGERS.some((key) => (data as Record<string, unknown>)[key] !== undefined);

// Server-only fields derived when the caller sets or clears `spendTagId`.
type TransactionWrite = TransactionPatch & { spendTagManual?: boolean; spendTagSetAt?: string | null; spendTagSource?: null };

/** Fields whose change recalculates an income row's automatic funds month. */
const FUNDS_TRIGGERS = ["date", "categoryId", "recurringItemId", "direction", "fundsMonth", "fundsMonthManual"] as const;

/** Fields whose change can create or resolve a budget, bill, payday or anomaly notice. */
const NOTICE_TRIGGERS = [
  "amount",
  "correctedAmount",
  "date",
  "direction",
  "categoryId",
  "isManualTransfer",
  "notTransfer",
  "excludeFromReports",
  "isReimbursement",
  "expectedReimbursement",
  "sharedWithCount",
  "recurringItemId",
  "merchantId",
  "description",
  "customName",
  "account",
  "fundsMonth",
  "fundsMonthManual",
] as const;

/** Keeps only the writable columns of a request body; `null` means "unknown body". */
function pickWritable(body: unknown): TransactionPatch | null {
  if (!body || typeof body !== "object") return null;
  const source = body as Record<string, unknown>;
  const data: Record<string, unknown> = {};
  for (const field of WRITABLE_FIELDS) {
    if (source[field] !== undefined) data[field] = source[field];
  }
  if (data.date !== undefined && !isValidISODate(typeof data.date === "string" ? data.date : null)) {
    throw new Error("Invalid date.");
  }
  // "Internal transfer" (Needs a category, the detail panel): a real boolean, nothing else.
  if (data.isManualTransfer !== undefined && typeof data.isManualTransfer !== "boolean") {
    throw new Error("isManualTransfer must be true or false.");
  }
  if (data.notTransfer !== undefined && typeof data.notTransfer !== "boolean") {
    throw new Error("notTransfer must be true or false.");
  }
  if (data.debtId !== undefined && data.debtId !== null && parseId(data.debtId) === null) throw new Error("Invalid debt.");
  if (data.spendTagId !== undefined && data.spendTagId !== null && parseId(data.spendTagId) === null) throw new Error("Invalid spend tag.");
  if (data.budgetTypeOverride !== undefined) {
    data.budgetTypeOverride = toBudgetPart(data.budgetTypeOverride);
    if (data.budgetTypeOverride === undefined) throw new Error("Unknown budget type.");
  }
  // "Disponible en" / "Cuenta en" (income or a spending expense): a whole month, or null to go back to automatic.
  if (data.fundsMonth !== undefined && data.fundsMonth !== null && !isValidFundsMonth(data.fundsMonth)) {
    throw new Error("Invalid funds month.");
  }
  if (data.fundsMonthManual !== undefined && typeof data.fundsMonthManual !== "boolean") {
    throw new Error("fundsMonthManual must be true or false.");
  }
  // The pair goes together: a month is a hand-picked one, and a hand-pick names a month.
  if (data.fundsMonth != null && data.fundsMonthManual !== true) {
    throw new Error("A funds month needs fundsMonthManual true.");
  }
  if (data.fundsMonthManual === true && data.fundsMonth == null) {
    throw new Error("fundsMonthManual true needs a funds month.");
  }
  return data as TransactionPatch;
}

/**
 * An account written on a movement must be an existing account number: the balances match
 * transactions.account = banks.accountNumber, so a display name (or a typo) silently left
 * the balance untouched. Null/absent means no account and stays allowed.
 */
async function accountProblem(data: TransactionPatch): Promise<string | null> {
  if (data.account === undefined || data.account === null) return null;
  if (typeof data.account !== "string" || !data.account) return "Unknown account.";
  const [bank] = await db.select({ id: banks.id }).from(banks).where(eq(banks.accountNumber, data.account)).limit(1);
  return bank ? null : "Unknown account.";
}

type ProtectedRow = { date: string; amount: number; direction: string; account: string | null; categoryId: number | null };

/** The group of a category: "income", "savings" or "" (spending). */
async function categoryGroupOf(categoryId: number | null): Promise<string | null> {
  if (categoryId == null) return null;
  const [row] = await db.select({ group: categories.group }).from(categories).where(eq(categories.id, categoryId)).limit(1);
  return row?.group ?? null;
}

function changesProtected(row: ProtectedRow, data: TransactionPatch): boolean {
  if (data.date !== undefined && data.date !== row.date) return true;
  if (data.amount !== undefined && data.amount !== row.amount) return true;
  if (data.direction !== undefined && data.direction !== row.direction) return true;
  if (data.account !== undefined && data.account !== row.account) return true;
  if (data.categoryId !== undefined && data.categoryId !== row.categoryId) return true;
  return false;
}

async function anyProtectedChange(ids: number[], data: TransactionPatch): Promise<boolean> {
  const rows = await db.select().from(transactions).where(inArray(transactions.id, ids));
  return rows.some((row) => changesProtected(row, data));
}

/** A row that gets a category no longer needs the AI pick Needs a category kept for it. */
const clearAiPick = (categoryId: unknown) => (categoryId != null ? { aiSuggestedCategoryId: null } : {});

// Offline outbox support (src/lib/offline-outbox.ts): the client sends a UUID it
// generated before submitting as the Idempotency-Key header. A resend with the same
// key returns the stored response instead of creating the transaction again.
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

function parseId(value: unknown): number | null {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function parseIds(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null;
  const ids = value.map(parseId);
  return ids.every((id): id is number => id !== null) ? ids : null;
}

function parseSplitPayload(input: unknown, expectedTotal: number) {
  if (!Array.isArray(input)) {
    return { error: "Invalid split payload." };
  }

  if (input.length === 0) {
    return { splits: [] as Array<{ amount: number; categoryId: number; spendTagId: number | null; position: number }> };
  }

  if (input.length < 2) {
    return { error: "A split must consist of at least 2 shares." };
  }

  const splits = input.map((entry, index) => {
    const amount = roundToCents(Number((entry as { amount?: unknown }).amount));
    const categoryId = Number((entry as { categoryId?: unknown }).categoryId);
    const rawTag = (entry as { spendTagId?: unknown }).spendTagId;
    const spendTagId = rawTag === undefined || rawTag === null || rawTag === "" ? null : parseId(rawTag);

    if (!Number.isFinite(amount) || amount <= 0) {
      throw new Error(`Split ${index + 1} has an invalid amount.`);
    }

    if (!Number.isInteger(categoryId) || categoryId <= 0) {
      throw new Error(`Split ${index + 1} has no category.`);
    }

    if (rawTag !== undefined && rawTag !== null && rawTag !== "" && spendTagId === null) {
      throw new Error(`Split ${index + 1} has an invalid spend tag.`);
    }

    return { amount, categoryId, spendTagId, position: index };
  });

  const splitTotal = roundToCents(splits.reduce((sum, split) => sum + split.amount, 0));
  if (!amountsMatch(splitTotal, expectedTotal)) {
    return { error: "The sum of all splits must equal the transaction total." };
  }

  return { splits };
}

export async function PATCH(req: NextRequest) {
  try {
    return await handlePatch(req);
  } catch (error) {
    if (isMonthClosedError(error)) return monthClosedResponse();
    throw error;
  }
}

async function handlePatch(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;

  const body = await req.json();
  if (!body || typeof body !== "object") return NextResponse.json({ error: "Invalid body." }, { status: 400 });

  let data: TransactionWrite;
  try {
    data = pickWritable(body) ?? {};
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Invalid body." }, { status: 400 });
  }
  const badAccount = await accountProblem(data);
  if (badAccount) return NextResponse.json({ error: badAccount }, { status: 400 });
  if (typeof data.spendTagId === "number" && !(await spendTagExists(data.spendTagId))) {
    return NextResponse.json({ error: "Unknown spend tag." }, { status: 400 });
  }
  // Whenever a caller explicitly sets or clears spendTagId, record it as manual so
  // auto-tagging never overwrites it (clearing by hand sticks).
  if (data.spendTagId !== undefined) {
    data.spendTagManual = true;
    data.spendTagSetAt = new Date().toISOString();
    data.spendTagSource = null;
  }

  if (body.id !== undefined && body.splits !== undefined) {
    const id = parseId(body.id);
    if (id === null) return NextResponse.json({ error: "Invalid id." }, { status: 400 });
    const [transaction] = await db
      .select({
        id: transactions.id,
        amount: transactions.amount,
        correctedAmount: transactions.correctedAmount,
        direction: transactions.direction,
        isReimbursement: transactions.isReimbursement,
        isInternalTransfer: isInternalTransferExpr,
      })
      .from(transactions)
      .where(eq(transactions.id, id))
      .limit(1);

    if (!transaction) {
      return NextResponse.json({ error: "Transaction not found." }, { status: 404 });
    }
    if (await isTransactionMonthClosed(id)) return monthClosedResponse();

    let parsed;
    try {
      parsed = parseSplitPayload(body.splits, getTransactionSplitTotal(transaction.amount, transaction.correctedAmount));
    } catch (error) {
      return NextResponse.json({ error: error instanceof Error ? error.message : "Invalid split." }, { status: 400 });
    }

    if ("error" in parsed) {
      return NextResponse.json({ error: parsed.error }, { status: 400 });
    }
    if (parsed.splits.some((split) => split.spendTagId != null) && !isTaggableExpense(transaction)) {
      return NextResponse.json({ error: "Only expenses can have a spend tag." }, { status: 400 });
    }
    for (const split of parsed.splits) {
      if (split.spendTagId != null && !(await spendTagExists(split.spendTagId))) {
        return NextResponse.json({ error: "Unknown spend tag." }, { status: 400 });
      }
    }

    await db.delete(transactionSplits).where(eq(transactionSplits.transactionId, id));
    if (parsed.splits.length > 0) {
      await db.insert(transactionSplits).values(
        parsed.splits.map((split) => ({
          transactionId: id,
          amount: split.amount,
          categoryId: split.categoryId,
          spendTagId: split.spendTagId,
          position: split.position,
        })),
      );
    }

    // The split dialog saves its shared-cost section in the same request.
    const shared =
      data.sharedWithCount !== undefined
        ? { sharedWithCount: data.sharedWithCount ?? null, expectedReimbursement: data.expectedReimbursement ?? null }
        : {};
    const [row] = await db
      .update(transactions)
      .set({ manuallyCategorized: parsed.splits.length > 0, ...shared, ...(parsed.splits.length > 0 ? { aiSuggestedCategoryId: null } : {}) })
      .where(eq(transactions.id, id))
      .returning();

    scheduleNotificationChecks();
    return NextResponse.json(row);
  }

  // Bulk update by ids array: { ids: number[], ...data }
  if (Array.isArray(body.ids)) {
    const ids = parseIds(body.ids);
    if (ids === null) return NextResponse.json({ error: "Invalid ids." }, { status: 400 });
    const byRule = body.byRule;
    if (ids.length === 0) return NextResponse.json({ updated: 0 });
    if (Object.keys(data).length === 0) return NextResponse.json({ error: "Nothing to update." }, { status: 400 });
    // A closed row may still take automatic/derived updates (notes, merchant, recurring
    // link, flags), but a category move deletes its splits and changes the category; a
    // changed protected field is refused with the clear 409 before any other write.
    const lockedIds = await getLockedTransactionIds(ids);
    if (lockedIds.length > 0) {
      if (data.categoryId !== undefined) return monthClosedResponse();
      const protectedChange = await anyProtectedChange(lockedIds, data);
      if (protectedChange) return monthClosedResponse();
    }
    if (typeof data.spendTagId === "number") {
      const targetRows = await db
        .select({
          id: transactions.id,
          direction: transactions.direction,
          isReimbursement: transactions.isReimbursement,
          isInternalTransfer: isInternalTransferExpr,
        })
        .from(transactions)
        .where(inArray(transactions.id, ids));
      const anyIneligible = targetRows.some((r) => {
        const effectiveDirection = data.direction ?? r.direction;
        const effectiveReimbursement = data.isReimbursement ?? r.isReimbursement;
        const effectiveTransfer =
          data.isManualTransfer === true ? true : data.notTransfer === true ? false : !!r.isInternalTransfer;
        return !isTaggableExpense({
          direction: effectiveDirection,
          isReimbursement: effectiveReimbursement,
          isInternalTransfer: effectiveTransfer,
        });
      });
      if (anyIneligible) {
        return NextResponse.json({ error: "Only expenses can have a spend tag." }, { status: 400 });
      }
    } else if (
      data.spendTagId === undefined &&
      (data.direction === "income" || data.isReimbursement === true || data.isManualTransfer === true)
    ) {
      // Becoming a non-expense clears any tag without recording a manual clear decision.
      data.spendTagId = null;
      data.spendTagSource = null;
    }
    // A funds month is one row at a time: the UI never sets it in bulk, and the
    // per-row rules (transfers, reimbursements, savings) can't be checked for a
    // whole selection at once.
    if (data.fundsMonth !== undefined || data.fundsMonthManual !== undefined) {
      return NextResponse.json({ error: "Funds month must be updated one transaction at a time." }, { status: 400 });
    }
    const nonBudgetDirection = data.direction !== undefined && data.direction !== "income" && data.direction !== "expense";
    const becameInternal = data.isReimbursement === true || data.isManualTransfer === true;
    if (nonBudgetDirection || becameInternal) {
      data.fundsMonth = null;
      data.fundsMonthManual = false;
    }
    // The rows whose direction this bulk update changes: their funds month goes, like
    // in a single update, because their money counts by its own date again.
    const directionChangedIds =
      typeof data.direction === "string"
        ? (await db
            .select({ id: transactions.id, direction: transactions.direction })
            .from(transactions)
            .where(inArray(transactions.id, ids)))
            .filter((r) => r.direction !== data.direction)
            .map((r) => r.id)
        : [];
    // A category move goes in the change log: each row's previous category and manual
    // flag, and the splits the move removes.
    let moveEntry: ActivityEntryInput | null = null;
    if (data.categoryId !== undefined) {
      const before = selectRowsByIds("transactions", ids).map((r) => ({ id: Number(r.id), category_id: r.category_id, manually_categorized: r.manually_categorized }));
      const splitIds = (await db.select({ id: transactionSplits.id }).from(transactionSplits).where(inArray(transactionSplits.transactionId, ids))).map((s) => s.id);
      const [category] = typeof data.categoryId === "number" ? await db.select({ name: categories.name }).from(categories).where(eq(categories.id, data.categoryId)) : [];
      moveEntry = bulkCategoryMoveEntry(before, data.categoryId ?? null, category?.name ?? null, selectRowsByIds("transaction_splits", splitIds));
      // A category set by hand is manual; one a rule just filed (byRule) is not, so the
      // rules pass may move it again and deleting the rule can offer to revert it.
      data.manuallyCategorized = byRule !== true;
      await db.delete(transactionSplits).where(inArray(transactionSplits.transactionId, ids));
    }
    const result = await db
      .update(transactions)
      .set({ ...data, ...clearAiPick(data.categoryId) })
      .where(inArray(transactions.id, ids))
      .returning({ id: transactions.id });
    // The rows that changed direction lose their funds month (and its manual flag).
    if (directionChangedIds.length > 0) {
      await db
        .update(transactions)
        .set({ fundsMonth: null, fundsMonthManual: false })
        .where(inArray(transactions.id, directionChangedIds));
    }
    // A date, category or recurring link change recalculates the automatic funds months.
    if (FUNDS_TRIGGERS.some((key) => data[key] !== undefined)) await recalculateFundsMonths(ids);
    if (retags(data)) await autoTagSpendFor(ids);
    const activityId = await recordActivity(moveEntry);
    if (result.length > 0 && NOTICE_TRIGGERS.some((key) => data[key] !== undefined)) scheduleNotificationChecks();
    return NextResponse.json({ updated: result.length, activityId });
  }

  // Bulk update by description: { description, categoryId, matchType? }
  if (body.description !== undefined && body.id === undefined) {
    const { description, categoryId } = data;
    const matchType = body.matchType ?? "exact";
    if (typeof description !== "string" || (categoryId !== null && parseId(categoryId) === null)) {
      return NextResponse.json({ error: "Invalid body." }, { status: 400 });
    }
    const whereClause = matchType === "contains"
      ? like(transactions.description, `%${description}%`)
      : eq(transactions.description, description);
    const matchingRows = await db
      .select({ id: transactions.id })
      .from(transactions)
      .where(whereClause);
    const ids = matchingRows.map((row) => row.id);
    if (ids.length > 0) {
      if ((await getLockedTransactionIds(ids)).length > 0) return monthClosedResponse();
      await db.delete(transactionSplits).where(inArray(transactionSplits.transactionId, ids));
    }
    const result = await db
      .update(transactions)
      .set({ categoryId, manuallyCategorized: true, ...clearAiPick(categoryId) })
      .where(whereClause)
      .returning({ id: transactions.id });
    // Filing by description is a category change: the automatic funds months follow.
    if (result.length > 0) {
      await recalculateFundsMonths(result.map((row) => row.id));
      await autoTagSpendFor(result.map((row) => row.id));
      scheduleNotificationChecks();
    }
    return NextResponse.json({ updated: result.length });
  }

  // Single update by id — mark as manually categorized when categoryId is being set
  const id = parseId(body.id);
  if (id === null) return NextResponse.json({ error: "Invalid id." }, { status: 400 });
  if (Object.keys(data).length === 0) return NextResponse.json({ error: "Nothing to update." }, { status: 400 });
  const [lockedRow] = await getLockedTransactionIds([id]);
  if (lockedRow != null) {
    const [current] = await db.select().from(transactions).where(eq(transactions.id, id)).limit(1);
    if (data.categoryId !== undefined) {
      if (!current || current.categoryId !== data.categoryId) return monthClosedResponse();
      const [split] = await db.select({ id: transactionSplits.id }).from(transactionSplits).where(eq(transactionSplits.transactionId, id)).limit(1);
      if (split) return monthClosedResponse();
    }
    if (current && changesProtected(current, data)) return monthClosedResponse();
  }
  if (data.categoryId !== undefined) {
    data.manuallyCategorized = true;
    await db.delete(transactionSplits).where(eq(transactionSplits.transactionId, id));
  }

  // If this transaction is (or was) linked to a savings goal, reverse its old
  // contribution before the update and re-apply against the post-update values —
  // covers goalId changing, amount/correctedAmount changing, or direction changing.
  const [existing] = await db
    .select({
      goalId: transactions.goalId,
      debtId: transactions.debtId,
      transferType: transactions.transferType,
      amount: transactions.amount,
      correctedAmount: transactions.correctedAmount,
      direction: transactions.direction,
      isReimbursement: transactions.isReimbursement,
      isInternalTransfer: isInternalTransferExpr,
      categoryId: transactions.categoryId,
      categoryGroup: categories.group,
      fundsMonth: transactions.fundsMonth,
      fundsMonthManual: transactions.fundsMonthManual,
    })
    .from(transactions)
    .leftJoin(categories, eq(transactions.categoryId, categories.id))
    .where(eq(transactions.id, id))
    .limit(1);

  // A funds month belongs to income and to spending expenses picked by hand; never to
  // an internal transfer, a reimbursement or another kind of movement.
  const effectiveDirection = data.direction ?? existing?.direction;
  const effectiveReimbursement = data.isReimbursement ?? existing?.isReimbursement;
  const effectiveTransfer =
    data.isManualTransfer === true ? true : data.notTransfer === true ? false : !!existing?.isInternalTransfer;
  // The category the row ends up under: the new one when the caller sets it, else the
  // stored one. A savings category (money set aside) never has a budget month.
  const effectiveCategoryGroup =
    data.categoryId !== undefined
      ? await categoryGroupOf(typeof data.categoryId === "number" ? data.categoryId : null)
      : (existing?.categoryGroup ?? null);
  const effectiveSavings = isSavingsCategory(effectiveCategoryGroup);
  if ((data.fundsMonth !== undefined || data.fundsMonthManual !== undefined) && effectiveSavings) {
    return NextResponse.json({ error: "A savings expense has no budget month: money set aside is saved, not spent." }, { status: 400 });
  }
  if (
    (data.fundsMonth !== undefined || data.fundsMonthManual !== undefined) &&
    ((effectiveDirection !== "income" && effectiveDirection !== "expense") ||
      effectiveReimbursement === true ||
      effectiveTransfer)
  ) {
    return NextResponse.json({ error: "A funds month is only allowed on income and spending, not on transfers or reimbursements." }, { status: 400 });
  }
  if (typeof data.spendTagId === "number" && existing) {
    if (
      !isTaggableExpense({
        direction: effectiveDirection ?? existing.direction,
        isReimbursement: effectiveReimbursement,
        isInternalTransfer: effectiveTransfer,
      })
    ) {
      return NextResponse.json({ error: "Only expenses can have a spend tag." }, { status: 400 });
    }
  } else if (
    data.spendTagId === undefined &&
    (data.direction === "income" || data.isReimbursement === true || data.isManualTransfer === true)
  ) {
    // Becoming a non-expense clears any tag without recording a manual clear decision.
    data.spendTagId = null;
    data.spendTagSource = null;
  }
  const directionChanged = data.direction !== undefined && existing != null && data.direction !== existing.direction;
  const nonBudgetDirection = data.direction !== undefined && data.direction !== "income" && data.direction !== "expense";
  const becameInternal = data.isReimbursement === true || data.isManualTransfer === true;
  if (nonBudgetDirection || (directionChanged && data.fundsMonth === undefined) || becameInternal) {
    data.fundsMonth = null;
    data.fundsMonthManual = false;
  }
  // An expense that moves into a savings category is money set aside, not spent: both
  // fields go, and the change goes in the log like any other funds-month change.
  if (data.categoryId !== undefined && effectiveSavings && effectiveDirection === "expense") {
    data.fundsMonth = null;
    data.fundsMonthManual = false;
  }
  // A change to the stored funds month goes in the change log, so the undo can put the
  // previous month (and its manual flag) back (lib/activity-log.ts).
  let fundsEntry: ActivityEntryInput | null = null;
  if (existing && (data.fundsMonth !== undefined || data.fundsMonthManual !== undefined)) {
    const after = {
      funds_month: data.fundsMonth !== undefined ? data.fundsMonth : existing.fundsMonth,
      funds_month_manual: data.fundsMonthManual !== undefined ? (data.fundsMonthManual ? 1 : 0) : existing.fundsMonthManual ? 1 : 0,
    };
    const before = { funds_month: existing.fundsMonth, funds_month_manual: existing.fundsMonthManual ? 1 : 0 };
    if (after.funds_month !== before.funds_month || after.funds_month_manual !== before.funds_month_manual) {
      fundsEntry = fundsMonthChangedEntry([{ id, before, after }]);
    }
  }

  if (data.notTransfer === true && data.isManualTransfer === false) {
    if (data.transferType === undefined) data.transferType = null;
    if (data.debtId === undefined) data.debtId = null;
  }
  // A loan given another transfer type no longer belongs to the person's debt.
  if (data.transferType !== undefined && data.debtId === undefined && isPersonalLoanTransferType(existing?.transferType)) data.debtId = null;
  // If reverting a generated counterpart row directly, unlink the original and delete the counterpart.
  if (data.notTransfer === true) {
    const [target] = await db.select({ id: transactions.id, source: transactions.source, transferPairId: transactions.transferPairId }).from(transactions).where(eq(transactions.id, id)).limit(1);
    if (target?.source === "manual_counterpart") {
      if (target.transferPairId != null) {
        await db.update(transactions).set({ transferPairId: null, isManualTransfer: false, notTransfer: true, transferType: null, debtId: null }).where(eq(transactions.id, target.transferPairId));
      }
      await db.delete(transactions).where(eq(transactions.id, id));
      scheduleNotificationChecks();
      return NextResponse.json({ id, deleted: true, revertedOriginalId: target.transferPairId ?? null });
    }
  }
  const [row] = await db.update(transactions).set({ ...data, ...clearAiPick(data.categoryId) }).where(eq(transactions.id, id)).returning();
  if (!row) return NextResponse.json({ error: "Transaction not found" }, { status: 404 });
  if (retags(data)) await autoTagSpendFor([id]);
  if (data.debtId !== undefined) await pruneEmptyPersonDebts([existing?.debtId ?? null]);
  // A date, category or recurring link change recalculates the automatic funds month;
  // a manual "Disponible en" pick is stored as-is and never touched again.
  if (FUNDS_TRIGGERS.some((key) => data[key] !== undefined)) await recalculateFundsMonths([id]);
  if (fundsEntry) await recordActivity(fundsEntry);
  // "Not a transfer" breaks the pair it was in, so the other leg counts again too; a
  // generated counterpart must not stay behind as a lone movement on the other account.
  if (data.notTransfer === true) {
    await removeCounterpartForOriginal(id);
    breakTransferPair(id);
  } else {
    await syncManualCounterpart(row);
  }

  if (existing?.goalId) {
    await adjustGoalAmount(existing.goalId, -goalDeltaForTransaction(existing.direction, getTransactionSplitTotal(existing.amount, existing.correctedAmount)));
  }
  if (row.goalId) {
    await adjustGoalAmount(row.goalId, goalDeltaForTransaction(row.direction, getTransactionSplitTotal(row.amount, row.correctedAmount)));
  }
  if (NOTICE_TRIGGERS.some((key) => data[key] !== undefined)) scheduleNotificationChecks();

  // The stored, recalculated row: a date or category change may have moved the funds
  // month after the update above, and the client shows what the server keeps.
  const [stored] = await db.select().from(transactions).where(eq(transactions.id, id)).limit(1);
  return NextResponse.json(stored ?? row);
}

export async function GET(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;

  const { searchParams } = req.nextUrl;
  const month = searchParams.get("month"); // YYYY-MM
  const direction = searchParams.get("direction"); // income | expense
  const limit = parseInt(searchParams.get("limit") ?? "200");

  const conditions = [];
  if (month) {
    conditions.push(gte(transactions.date, `${month}-01`));
    conditions.push(lte(transactions.date, `${month}-31`));
  }
  if (direction) {
    conditions.push(eq(transactions.direction, direction));
  }

  const rows = await db
    .select({
      id: transactions.id,
      date: transactions.date,
      direction: transactions.direction,
      type: transactions.type,
      amount: transactions.amount,
      correctedAmount: transactions.correctedAmount,
      description: transactions.description,
      categoryId: transactions.categoryId,
      categoryName: categories.name,
      categoryGroup: categories.group,
      source: transactions.source,
      notes: transactions.notes,
    })
    .from(transactions)
    .leftJoin(categories, eq(transactions.categoryId, categories.id))
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(desc(transactions.date))
    .limit(limit);

  return NextResponse.json(rows);
}

export async function POST(req: NextRequest) {
  try {
    return await handlePost(req);
  } catch (error) {
    if (isMonthClosedError(error)) return monthClosedResponse();
    throw error;
  }
}

async function handlePost(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const idempotencyKey = req.headers.get("idempotency-key");
  if (idempotencyKey !== null && !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
    return NextResponse.json({ error: "Invalid Idempotency-Key." }, { status: 400 });
  }
  if (idempotencyKey) {
    // Prune keys older than 30 days: the outbox flushes within minutes of the
    // connection returning, so a month of replays is more than enough.
    await db.delete(idempotencyKeys).where(lt(idempotencyKeys.createdAt, sql`datetime('now', '-30 days')`));
    const [seen] = await db
      .select({ status: idempotencyKeys.status, responseBody: idempotencyKeys.responseBody })
      .from(idempotencyKeys)
      .where(and(eq(idempotencyKeys.userId, user.id), eq(idempotencyKeys.key, idempotencyKey)))
      .limit(1);
    if (seen) {
      // Already seen for this user: replay the stored response, insert nothing.
      return new NextResponse(seen.responseBody, {
        status: seen.status,
        headers: { "content-type": "application/json" },
      });
    }
  }

  let data: TransactionWrite | null;
  try {
    data = pickWritable(await req.json());
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Invalid body." }, { status: 400 });
  }
  if (!data || !isValidISODate(data.date) || typeof data.description !== "string" || typeof data.amount !== "number" || !Number.isFinite(data.amount)) {
    return NextResponse.json({ error: "date, description and amount are required." }, { status: 400 });
  }
  const badAccount = await accountProblem(data);
  if (badAccount) return NextResponse.json({ error: badAccount }, { status: 400 });
  if (typeof data.spendTagId === "number") {
    if (data.direction !== "expense" || data.isReimbursement === true || data.isManualTransfer === true) {
      return NextResponse.json({ error: "Only expenses can have a spend tag." }, { status: 400 });
    }
    if (!(await spendTagExists(data.spendTagId))) {
      return NextResponse.json({ error: "Unknown spend tag." }, { status: 400 });
    }
  }
  if (data.spendTagId !== undefined) {
    data.spendTagManual = true;
    data.spendTagSetAt = new Date().toISOString();
    data.spendTagSource = null;
  }
  if (await isDateMonthClosed(data.date)) return monthClosedResponse();
  if (data.direction !== "expense" && data.direction !== "income") {
    return NextResponse.json({ error: "direction must be expense or income." }, { status: 400 });
  }
  if (typeof data.type !== "string" || !data.type) {
    return NextResponse.json({ error: "type is required." }, { status: 400 });
  }
  // A funds month belongs to income and to spending expenses picked by hand; never to
  // an internal transfer or a reimbursement.
  if (
    (data.direction !== "income" && data.direction !== "expense") ||
    data.isReimbursement === true ||
    data.isManualTransfer === true
  ) {
    if (data.fundsMonth !== undefined || data.fundsMonthManual !== undefined) {
      return NextResponse.json({ error: "A funds month is only allowed on income and spending, not on transfers or reimbursements." }, { status: 400 });
    }
  }
  // A savings category is money set aside, not spent: it never has a budget month.
  if (data.direction === "expense" && isSavingsCategory(await categoryGroupOf(data.categoryId ?? null))) {
    if (data.fundsMonth !== undefined || data.fundsMonthManual !== undefined) {
      return NextResponse.json({ error: "A savings expense has no budget month: money set aside is saved, not spent." }, { status: 400 });
    }
  }
  // Derive the merchant unless the caller already picked one explicitly.
  if (data.merchantId === undefined) {
    data.merchantId = await resolveMerchantIdFor({ description: data.description, rawDescription: data.rawDescription });
  }
  // The month the money is available in: the "Disponible en" pick when the form sent one,
  // otherwise the automatic rule (a salary in the last days of the month funds the next).
  const manual = data.fundsMonthManual === true ? { fundsMonth: data.fundsMonth ?? null } : null;
  const funds = await resolveFundsMonthForWrite({
    direction: data.direction,
    date: data.date,
    categoryId: data.categoryId ?? null,
    recurringItemId: data.recurringItemId ?? null,
    manual,
  });
  data.fundsMonth = funds.fundsMonth;
  data.fundsMonthManual = funds.fundsMonthManual;
  let [row] = await db
    .insert(transactions)
    .values({ ...data, date: data.date, description: data.description, amount: data.amount, direction: data.direction, type: data.type })
    .returning();
  // Typed in by hand, a pending charge or a refund counts like one an alert reported.
  if (row.source === "manual") {
    await afterStored({ date: row.date, account: row.account, direction: row.direction, amount: row.amount, description: row.description, hash: "" }, row.id, true);
    [row] = await db.select().from(transactions).where(eq(transactions.id, row.id));
  }
  // A link the form sent (even "no debt") is the owner's say.
  if (data.debtId === undefined && (await autoTagDebtPayments([row.id])) > 0) {
    [row] = await db.select().from(transactions).where(eq(transactions.id, row.id));
  }
  // Auto-tag "For" only when the user didn't pick or clear one explicitly.
  if (data.spendTagId === undefined && (await autoTagSpendFor([row.id])) > 0) {
    [row] = await db.select().from(transactions).where(eq(transactions.id, row.id));
  }
  if (row.goalId) {
    await adjustGoalAmount(row.goalId, goalDeltaForTransaction(row.direction, getTransactionSplitTotal(row.amount, row.correctedAmount)));
  }
  // The sidebar's account balances (root layout) include this row now.
  revalidatePath("/", "layout");
  if (!row.isManualTransfer) scheduleNotificationChecks();
  if (idempotencyKey) {
    // Stored only after everything above succeeded, so a crash in between (documented
    // limitation) may duplicate on resend instead of losing the expense.
    await db.insert(idempotencyKeys).values({ key: idempotencyKey, userId: user.id, status: 201, responseBody: JSON.stringify(row) });
    return new NextResponse(JSON.stringify(row), { status: 201, headers: { "content-type": "application/json" } });
  }
  return NextResponse.json(row, { status: 201 });
}

async function deleteAndPrune(ids: number[]) {
  const linked = await db.select({ debtId: transactions.debtId }).from(transactions).where(inArray(transactions.id, ids));
  deleteTransactionsAtomic(ids);
  await pruneEmptyPersonDebts(linked.map((row) => row.debtId));
}

export async function DELETE(req: NextRequest) {
  try {
    return await handleDelete(req);
  } catch (error) {
    if (isMonthClosedError(error)) return monthClosedResponse();
    throw error;
  }
}

async function handleDelete(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;

  const body = await req.json();

  if (Array.isArray(body.ids)) {
    const ids = parseIds(body.ids);
    if (ids === null) return NextResponse.json({ error: "Invalid ids." }, { status: 400 });
    if (ids.length === 0) return NextResponse.json({ ok: true });
    await deleteAndPrune(ids);
    revalidatePath("/", "layout");
    scheduleNotificationChecks();
    return NextResponse.json({ ok: true });
  }
  const id = parseId(body.id);
  if (id === null) return NextResponse.json({ error: "Invalid id." }, { status: 400 });
  await deleteAndPrune([id]);
  revalidatePath("/", "layout");
  scheduleNotificationChecks();
  return NextResponse.json({ ok: true });
}
