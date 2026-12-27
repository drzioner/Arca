import type { BudgetRecurringMode } from "@/lib/app-settings";
import { recurringCountsToward } from "@/lib/safe-to-spend";
import { roundToCents } from "@/lib/transaction-splits";

// "Libre hasta el próximo pago": the one calculation, shared by Home and the budget
// editor's live total. The cycle is [last payday, next payday); its money is what every
// account holds today, minus the bills the forecast lists before payday, minus what each
// category budget still has left in the cycle. A category with pending bills reserves
// max(left, pending bills), never the sum: the bills are already subtracted once, and
// the category only adds the room left beyond them. Pure, so the server loader and the
// client preview of the edit dialog cannot disagree.

export interface FreeCategoryInput {
  categoryId: number;
  categoryName: string;
  parentCategoryId: number | null;
  icon: string | null;
  color: string | null;
  /** Day-to-day spending in the cycle (effective amounts, same rule as the budget screen). */
  nonRecurring: number;
  /** Spending matched to a recurring bill in the cycle. */
  recurring: number;
  /** Bills still pending in the category before payday (the category's own, no rollup). */
  pendingBills: number;
  /** Default category budget (year 0, month 0). */
  defaultBudget: number;
  /** Budget set for the financial month the last salary funds, when it differs. */
  monthBudget: number | null;
  /** Average monthly spending over the last three months (editor hint). */
  avg3: number;
}

export interface FreeCategoryRow {
  categoryId: number;
  categoryName: string;
  icon: string | null;
  color: string | null;
  parentCategoryId: number | null;
  limit: number;
  spent: number;
  left: number;
  pendingBills: number;
  /** max(left, pendingBills), the money this category reserves. */
  reserve: number;
  /** What it takes from Libre on top of the bills, which are subtracted on their own. */
  extra: number;
}

export interface FreeBreakdown {
  /** Category budgets with a limit above zero. */
  categories: FreeCategoryRow[];
  /** Σ max(0, left − pendingBills): the part added on top of the forecast's bills. */
  categoryExtra: number;
  /** Unreleased cushion + extra debt amounts reserved by the cycle's confirmed payday plan. */
  planReservation: number;
  amount: number;
  shortfall: number;
}

export interface FreeBreakdownInput {
  categories: readonly FreeCategoryInput[];
  /** Default-budget values being previewed (categoryId → amount). Absent: use defaultBudget. */
  limits?: Record<number, number>;
  /** Optional cycle-only overrides being previewed (categoryId → amount | null).
   *  When present, overrides `cat.monthBudget` without altering defaultBudget. */
  monthLimits?: Record<number, number | null>;
  accounts: number;
  bills: number;
  /** Unreleased cushion + extra debt amounts reserved by the cycle's confirmed payday plan. */
  planReservation?: number;
  hasOverall: boolean;
  recurringMode: BudgetRecurringMode;
}

/** The limit a category effectively has for the cycle: the funds month's target when one
 *  is set, else the default (or the draft value in the editor's preview). */
export function effectiveLimit(
  cat: Pick<FreeCategoryInput, "categoryId" | "defaultBudget" | "monthBudget">,
  limits?: Record<number, number>,
  monthLimits?: Record<number, number | null>,
): number {
  if (monthLimits && cat.categoryId in monthLimits) {
    const override = monthLimits[cat.categoryId];
    if (override != null) return override;
    if (limits && cat.categoryId in limits) return limits[cat.categoryId] ?? 0;
    return cat.defaultBudget;
  }
  if (cat.monthBudget != null) return cat.monthBudget;
  if (limits && cat.categoryId in limits) return limits[cat.categoryId] ?? 0;
  return cat.defaultBudget;
}

export function computeFreeBreakdown({ categories, limits, monthLimits, accounts, bills, planReservation = 0, hasOverall, recurringMode }: FreeBreakdownInput): FreeBreakdown {
  const byId = new Map(categories.map((c) => [c.categoryId, c]));
  const childrenOf = new Map<number, FreeCategoryInput[]>();
  for (const c of categories) {
    if (c.parentCategoryId == null) continue;
    childrenOf.set(c.parentCategoryId, [...(childrenOf.get(c.parentCategoryId) ?? []), c]);
  }
  const limitOf = (c: FreeCategoryInput) => effectiveLimit(c, limits, monthLimits);
  const hasOwnBudget = (c: FreeCategoryInput) => limitOf(c) > 0;
  const parent = (c: FreeCategoryInput) => (c.parentCategoryId != null ? byId.get(c.parentCategoryId) : undefined);
  const budgeted = (c: FreeCategoryInput) => hasOwnBudget(c) || (parent(c) != null && hasOwnBudget(parent(c)!));
  // A category's spend by the same rule as the budget screen: recurring bills count
  // where recurringCountsToward says so (an overall budget, or a budget on it or its group).
  const countsRecurring = (c: FreeCategoryInput) => recurringCountsToward(recurringMode, hasOverall, budgeted(c));
  const resolveSpend = (c: FreeCategoryInput) => c.nonRecurring + (countsRecurring(c) ? c.recurring : 0);

  const rows: FreeCategoryRow[] = [];
  let categoryExtra = 0;
  for (const cat of categories) {
    const limit = limitOf(cat);
    if (limit <= 0) continue;
    const children = childrenOf.get(cat.categoryId) ?? [];
    const rolled = cat.parentCategoryId == null ? children.filter((c) => !hasOwnBudget(c)) : [];
    const spent = resolveSpend(cat) + rolled.reduce((s, c) => s + resolveSpend(c), 0);
    const pending = cat.pendingBills + rolled.reduce((s, c) => s + c.pendingBills, 0);
    const left = Math.max(0, roundToCents(limit - spent));
    // When recurring bills do not count toward the category, its pending bills are
    // already subtracted once through `bills` and the category still reserves its whole
    // left amount on top (left + pending). When they do count, the category only adds
    // what remains above its pending bills (max(left, pending)).
    const recurringCounts = countsRecurring(cat);
    const reserve = recurringCounts ? Math.max(left, pending) : roundToCents(left + pending);
    const extra = recurringCounts ? Math.max(0, roundToCents(left - pending)) : left;
    categoryExtra += extra;
    rows.push({
      categoryId: cat.categoryId,
      categoryName: cat.categoryName,
      icon: cat.icon,
      color: cat.color,
      parentCategoryId: cat.parentCategoryId,
      limit,
      spent: roundToCents(spent),
      left,
      pendingBills: roundToCents(pending),
      reserve: roundToCents(reserve),
      extra,
    });
  }
  const reservedPlan = Math.max(0, roundToCents(planReservation));
  const amount = roundToCents(accounts - bills - categoryExtra - reservedPlan);
  return { categories: rows, categoryExtra: roundToCents(categoryExtra), planReservation: reservedPlan, amount, shortfall: Math.max(0, -amount) };
}
