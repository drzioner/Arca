import { getFreeMoneyState } from "@/lib/free-money";
import { todayStr } from "@/lib/date-range";
import { daysBetween } from "@/lib/notification-rules";
import { getTransactionSplitRows } from "@/lib/transaction-split-queries";
import { roundToCents } from "@/lib/transaction-splits";
import type { FreeCategoryRow } from "@/lib/free-money-calc";

// What Arca says right after an expense is recorded (the add-transaction flow) or a
// category is assigned in Needs review: what the category's budget still leaves in the
// current payday cycle, and how many days the cycle has left. The figures come from the
// one computation behind Home's "Libre hasta el próximo pago" (lib/free-money.ts, built
// on getBudgetOverview's effective-amount rule), never a second one, so the message
// always agrees with Home and the budget editor's live preview. Income, transfers and
// movements without a category show nothing.

/** The most budgeted categories a split's message lists before it only says that it is
 *  a split — a short message cannot carry a row per category. */
export const MAX_SPLIT_FEEDBACK = 2;

export interface BudgetFeedbackCategory {
  categoryId: number;
  name: string;
  /** What the cycle's budget still leaves; 0 when the category is over it. */
  left: number;
  /** How far over the cycle's budget the category is; 0 with room left. */
  over: number;
}

export interface BudgetFeedback {
  /** When the cycle ends (the next payday, YYYY-MM-DD; that day starts the next one). */
  until: string;
  /** Whole days left in the cycle. */
  days: number;
  categories: BudgetFeedbackCategory[];
  /** A split across more budgeted categories than the message lists: say only that. */
  splitSkipped: boolean;
}

/**
 * Pure: the feedback rows for the categories a just-recorded expense belongs to, from
 * the free-money breakdown's per-category rows (limit > 0 only). Null when none of the
 * categories has a budget for the cycle — there is nothing to say. More than
 * MAX_SPLIT_FEEDBACK budgeted categories (only a split can get there) comes back as
 * `splitSkipped`.
 */
export function pickBudgetFeedback(
  rows: readonly Pick<FreeCategoryRow, "categoryId" | "categoryName" | "limit" | "spent">[],
  opts: { categoryIds: readonly number[]; until: string; today: string },
): BudgetFeedback | null {
  const wanted = new Set(opts.categoryIds);
  const budgeted = rows.filter((r) => wanted.has(r.categoryId) && r.limit > 0);
  if (budgeted.length === 0) return null;
  const days = Math.max(0, daysBetween(opts.today, opts.until));
  if (budgeted.length > MAX_SPLIT_FEEDBACK) {
    return { until: opts.until, days, categories: [], splitSkipped: true };
  }
  return {
    until: opts.until,
    days,
    splitSkipped: false,
    categories: budgeted.map((r) => ({
      categoryId: r.categoryId,
      name: r.categoryName,
      left: Math.max(0, roundToCents(r.limit - r.spent)),
      over: Math.max(0, roundToCents(r.spent - r.limit)),
    })),
  };
}

/**
 * The feedback for a recorded expense: the category (or, when the transaction carries
 * splits, every category the splits name) against the current payday cycle. Null when
 * the household has no payday cycle to speak of (no starting balance, no salary to
 * come) or none of the categories has a budget for it.
 */
export async function loadBudgetFeedback(categoryIds: readonly number[], transactionId?: number): Promise<BudgetFeedback | null> {
  let ids = categoryIds;
  if (transactionId != null) {
    const splits = await getTransactionSplitRows([transactionId]);
    const splitCategories = [...new Set(splits.map((s) => s.categoryId).filter((id): id is number => id != null))];
    if (splitCategories.length > 0) ids = splitCategories;
  }
  if (ids.length === 0) return null;
  const state = await getFreeMoneyState().catch(() => null);
  if (!state) return null;
  return pickBudgetFeedback(state.breakdown.categories, { categoryIds: ids, until: state.until, today: todayStr() });
}