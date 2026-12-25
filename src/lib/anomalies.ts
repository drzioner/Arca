import { and, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import { anomalyDismissals, banks, categories, merchants, notifications, recurringItems, transactions } from "@/db/schema";
import {
  ANOMALY_WINDOW_DAYS,
  detectAnomalies,
  isAnomalyKind,
  isValidAnomalyKey,
  type AnomalyFinding,
  type AnomalyKind,
  type AnomalyRecurringItem,
  type AnomalyTransaction,
} from "@/lib/anomaly-rules";
import { shiftDate, todayStr } from "@/lib/date-range";
import { isInternalTransferExpr, notInternalTransferCondition } from "@/lib/internal-transfers";
import { getTransactionSplitRows } from "@/lib/transaction-split-queries";
import { groupTransactionSplits } from "@/lib/transaction-splits";

// Database layer for the proactive review block on Home and the anomaly notification
// kinds. The pure rules live in src/lib/anomaly-rules.ts.

/** How far back to load history for merchant/category medians and yearly recurring items. */
const HISTORY_LOOKBACK_DAYS = 540;

const ANOMALY_NOTICE_KINDS = ["possibleDoubleCharge", "unusualAmount", "recurringPriceRise"] as const;

/** Loads eligible expenses, recurring metadata, and dismissed keys, then runs the pure rules. */
export async function getActiveAnomalies(opts: { today?: string; windowDays?: number } = {}): Promise<AnomalyFinding[]> {
  const today = opts.today ?? todayStr();
  const windowDays = opts.windowDays ?? ANOMALY_WINDOW_DAYS;
  const historyFrom = shiftDate(today, -Math.max(HISTORY_LOOKBACK_DAYS, windowDays + 2));

  const [rows, items, dismissedRows] = await Promise.all([
    db
      .select({
        id: transactions.id,
        date: transactions.date,
        direction: transactions.direction,
        amount: transactions.amount,
        correctedAmount: transactions.correctedAmount,
        description: transactions.description,
        customName: transactions.customName,
        account: transactions.account,
        accountName: banks.displayName,
        merchantId: transactions.merchantId,
        merchantName: merchants.name,
        categoryId: transactions.categoryId,
        categoryName: categories.name,
        recurringItemId: transactions.recurringItemId,
        recurringName: recurringItems.name,
        recurringFriendlyName: recurringItems.friendlyName,
        isInternalTransfer: isInternalTransferExpr,
        excludeFromReports: transactions.excludeFromReports,
        isReimbursement: transactions.isReimbursement,
      })
      .from(transactions)
      .leftJoin(banks, eq(transactions.account, banks.accountNumber))
      .leftJoin(merchants, eq(transactions.merchantId, merchants.id))
      .leftJoin(categories, eq(transactions.categoryId, categories.id))
      .leftJoin(recurringItems, eq(transactions.recurringItemId, recurringItems.id))
      .where(
        and(
          notInternalTransferCondition,
          eq(transactions.excludeFromReports, false),
          eq(transactions.direction, "expense"),
          eq(transactions.isReimbursement, false),
          gte(transactions.date, historyFrom),
          lte(transactions.date, today),
        ),
      ),
    db
      .select({
        id: recurringItems.id,
        name: recurringItems.name,
        friendlyName: recurringItems.friendlyName,
        type: recurringItems.type,
        frequency: recurringItems.frequency,
        amountMode: recurringItems.amountMode,
        active: recurringItems.active,
        paused: recurringItems.paused,
        dismissed: recurringItems.dismissed,
      })
      .from(recurringItems),
    db.select({ key: anomalyDismissals.key }).from(anomalyDismissals),
  ]);

  const splitMap = groupTransactionSplits(await getTransactionSplitRows(rows.map((r) => r.id)));
  const txInputs: AnomalyTransaction[] = rows.map((r) => ({
    ...r,
    isInternalTransfer: Boolean(r.isInternalTransfer),
    isSplit: (splitMap.get(r.id)?.length ?? 0) > 0,
  }));
  const recurringInputs: AnomalyRecurringItem[] = items;
  const dismissedKeys = new Set(dismissedRows.map((d) => d.key));

  return detectAnomalies({
    today,
    transactions: txInputs,
    recurringItems: recurringInputs,
    dismissedKeys,
    windowDays,
  });
}

/**
 * Persists a user's "It's fine" dismissal and hides any open notification for that same
 * finding so /notifications and the unread count agree immediately (without deleting
 * the row, so it can never be pushed a second time).
 */
export async function dismissAnomaly(key: string, kind: AnomalyKind, userId: number | null): Promise<boolean> {
  if (!isAnomalyKind(kind) || !isValidAnomalyKey(key, kind)) return false;
  await db
    .insert(anomalyDismissals)
    .values({ key, kind, dismissedBy: userId })
    .onConflictDoNothing();
  await db
    .update(notifications)
    .set({ clearedAt: sql`(datetime('now'))` })
    .where(and(inArray(notifications.kind, [...ANOMALY_NOTICE_KINDS]), eq(notifications.subject, key), isNull(notifications.clearedAt)));
  return true;
}
