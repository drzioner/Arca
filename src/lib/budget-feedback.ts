import { eq } from "drizzle-orm";
import { db } from "@/db";
import { transactions } from "@/db/schema";
import { getFinancialMonthConfig } from "@/lib/app-settings";
import { getBudgetOverview, type BudgetCategoryRow } from "@/lib/budget-overview";
import { roundToCents } from "@/lib/transaction-splits";

// What Arca says right after an expense is recorded (the add-transaction flow) or a
// category is assigned in Needs review: what the category's budget still leaves in the
// current budget period, and how many days that period has left. The figures come from
// the one computation behind the Budget page and the hint under the amount on
// /transactions/add (getBudgetOverview, lib/budget-overview.ts: the financial month, or
// the Monday–Sunday week for a weekly budget), never a second one, so all three places
// always show the same numbers. Income, transfers and movements without a category show
// nothing.

/** The budget-row fields the pure picker needs. */
type FeedbackRow = Pick<BudgetCategoryRow, "categoryId" | "categoryName" | "parentCategoryId" | "budget" | "spent">;

export interface BudgetFeedback {
  /** The category the budget belongs to: the one asked about, or its parent when only
   *  the parent carries a budget (getBudgetOverview rolls the child's spend into it). */
  categoryId: number;
  name: string;
  /** What the period's budget still leaves; 0 when the category is over it. */
  left: number;
  /** How far over the period's budget the category is; 0 with room left. */
  over: number;
  /** The period's last day (YYYY-MM-DD). */
  until: string;
  /** Whole days left in the period, as the Budget page counts them. */
  days: number;
}

/**
 * Pure: the budget figures for one category, from getBudgetOverview's category rows. A
 * subcategory without its own budget reports its parent's (whose `spent` already rolls
 * the child's spend in). Null when neither carries a budget.
 */
export function pickBudgetFeedback(rows: readonly FeedbackRow[], categoryId: number): Pick<BudgetFeedback, "categoryId" | "name" | "left" | "over"> | null {
  const own = rows.find((r) => r.categoryId === categoryId);
  if (!own) return null;
  // A subcategory without its own budget counts against its parent's (the same rollup
  // rule the Budget page shows).
  const row = (own.budget ?? 0) > 0
    ? own
    : own.parentCategoryId != null
      ? rows.find((r) => r.categoryId === own.parentCategoryId) ?? null
      : null;
  if (!row || !(row.budget! > 0)) return null;
  return {
    categoryId: row.categoryId,
    name: row.categoryName,
    left: Math.max(0, roundToCents(row.budget! - row.spent)),
    over: Math.max(0, roundToCents(row.spent - row.budget!)),
  };
}

/** What the server action accepts: the recorded expense by its id (Needs review), or by
 *  its category and date (the add flow, which has no id to hand over). */
export interface BudgetFeedbackInput {
  categoryId?: number;
  transactionId?: number;
  date?: string;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Pure: the action's input, or null when it is not what the flows send — not an object,
 * an id that is not a finite positive integer, a malformed date. The action answers
 * null for anything else, so a bad payload never reaches a query.
 */
export function parseBudgetFeedbackInput(input: unknown): BudgetFeedbackInput | null {
  if (input == null || typeof input !== "object" || Array.isArray(input)) return null;
  const { categoryId, transactionId, date } = input as Record<string, unknown>;
  const id = (v: unknown): number | null | undefined =>
    v == null ? undefined : Number.isInteger(v) && (v as number) > 0 ? (v as number) : null;
  const cat = id(categoryId);
  const tx = id(transactionId);
  if (cat === null || tx === null) return null;
  let day: string | undefined;
  if (date != null) {
    if (typeof date !== "string" || !DATE_RE.test(date)) return null;
    day = date;
  }
  if (cat == null && tx == null) return null;
  return { categoryId: cat, transactionId: tx, date: day };
}

/**
 * The feedback for a recorded expense: the category's figures for the current budget
 * period. Null when the category carries no budget, the expense falls outside the
 * period (a past or future date), it is excluded from reports, or it is a reimbursement
 * — none of those changed the budget.
 */
export async function loadBudgetFeedback(
  categoryId: number,
  expense?: { date: string; excluded?: boolean; reimbursement?: boolean },
): Promise<BudgetFeedback | null> {
  const financialMonth = await getFinancialMonthConfig();
  const overview = await getBudgetOverview(financialMonth);
  if (expense) {
    if (expense.excluded || expense.reimbursement) return null;
    if (expense.date < overview.from || expense.date > overview.to) return null;
  }
  const picked = pickBudgetFeedback(overview.categories, categoryId);
  if (!picked) return null;
  return { ...picked, until: overview.to, days: overview.daysLeft };
}

/**
 * The feedback for a recorded expense by its id: the row's own (just-assigned) category,
 * with the row's date and flags. Null without a category.
 */
export async function loadBudgetFeedbackForTransaction(transactionId: number): Promise<BudgetFeedback | null> {
  const [row] = await db
    .select({
      categoryId: transactions.categoryId,
      date: transactions.date,
      excludeFromReports: transactions.excludeFromReports,
      isReimbursement: transactions.isReimbursement,
    })
    .from(transactions)
    .where(eq(transactions.id, transactionId))
    .limit(1);
  if (!row?.categoryId) return null;
  return loadBudgetFeedback(row.categoryId, {
    date: row.date,
    excluded: row.excludeFromReports,
    reimbursement: row.isReimbursement,
  });
}