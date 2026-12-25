// The four parts of the budget strategy, in the order they are shown: needs, commitments
// (debt repayments), wants and savings. The keys are stored values (categories.budget_type,
// recurring_items.budget_type, transactions.budget_type_override and the budget_strategy
// setting) — never rename one. Free of the database, so client components can use it.

import { normalizeBudgetType } from "@/lib/format";

export const BUDGET_PARTS = ["nodig", "schulden", "willen", "sparen"] as const;
export type BudgetPart = (typeof BUDGET_PARTS)[number];

/** The share of each part, in whole percentages that add up to 100. */
export type BudgetStrategy = Record<BudgetPart, number>;

/** What applies until a strategy is saved. No commitments: it was this split before they existed. */
export const DEFAULT_BUDGET_STRATEGY: BudgetStrategy = { nodig: 60, schulden: 0, willen: 25, sparen: 15 };

export function isBudgetPart(value: unknown): value is BudgetPart {
  return (BUDGET_PARTS as readonly unknown[]).includes(value);
}

/**
 * A budget part from outside (a request body, the environment) in its stored form: the
 * English names are accepted too, nothing set is null and anything else undefined.
 */
export function toBudgetPart(value: unknown): BudgetPart | null | undefined {
  if (value === null || value === undefined || value === "") return null;
  const part = typeof value === "string" ? normalizeBudgetType(value.trim()) : value;
  return isBudgetPart(part) ? part : undefined;
}

export function strategyTotal(s: BudgetStrategy): number {
  return BUDGET_PARTS.reduce((sum, part) => sum + s[part], 0);
}

/** What is planned to be spent: every part but the savings. */
export function strategySpendingShare(s: BudgetStrategy): number {
  return s.nodig + s.schulden + s.willen;
}

/**
 * The saved budget_strategy setting, or null when there is none or it can't be read. A
 * strategy saved before commitments existed has three parts: it keeps its percentages and
 * gets commitments at 0%. The stored value isn't touched — it takes the four-part form
 * the next time the strategy is saved.
 */
export function parseBudgetStrategy(raw: string | null | undefined): BudgetStrategy | null {
  if (!raw) return null;
  let saved: Partial<Record<BudgetPart, unknown>> | null;
  try {
    saved = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof saved !== "object" || saved === null) return null;
  const { nodig, schulden = 0, willen, sparen } = saved;
  const strategy = { nodig, schulden, willen, sparen };
  return BUDGET_PARTS.every((part) => Number.isFinite(strategy[part])) ? (strategy as BudgetStrategy) : null;
}

/** Whether a strategy may be saved: whole percentages from 0 to 100, 100 together. */
export function isCompleteStrategy(s: BudgetStrategy): boolean {
  return BUDGET_PARTS.every((part) => Number.isInteger(s[part]) && s[part] >= 0) && strategyTotal(s) === 100;
}

/**
 * Whether a part went over its share. Saving more than planned is never "over", and
 * commitments aren't judged while they have no share yet (a strategy from before they
 * existed). Judged on the whole percentage every page shows, so a part that reads "50%"
 * of 50 is never marked over on one page and fine on another.
 */
export function isOverShare(part: BudgetPart, actualPct: number, targetPct: number): boolean {
  if (part === "sparen" || (part === "schulden" && targetPct === 0)) return false;
  return Math.round(actualPct) > targetPct;
}

/** The part a recurring item starts in: a debt is a commitment, anything else its own part, else a need. */
export function defaultRecurringPart(type: string, own?: string | null): string {
  return type === "debt" ? "schulden" : own || "nodig";
}

/** A recurring cost in a month's plan; `budgetId` is the category budget it is paid from, if any. */
export interface PlannedCost {
  part: string | null;
  amount: number;
  budgetId: number | null;
}

/** A category (or group) budget in a month's plan. */
export interface PlannedBudget {
  id: number;
  part: string | null;
  amount: number;
}

/**
 * What a month's plan comes to per budget part, every euro once. A recurring cost counts
 * in its own part; a category budget adds only what it leaves after the costs paid from
 * it. The minimums of debts no bill pays are commitments, paid from what the commitment
 * budgets leave as far as that goes.
 */
export function plannedByPart(costs: readonly PlannedCost[], budgets: readonly PlannedBudget[], unlinkedDebts: number): Record<BudgetPart, number> {
  const total = (list: readonly { part: string | null; amount: number }[], part: BudgetPart) => list.filter((x) => x.part === part).reduce((s, x) => s + x.amount, 0);
  const left = budgets.map((b) => ({
    part: b.part,
    amount: Math.max(0, b.amount - costs.filter((c) => c.budgetId === b.id).reduce((s, c) => s + c.amount, 0)),
  }));
  return {
    nodig: total(costs, "nodig") + total(left, "nodig"),
    schulden: total(costs, "schulden") + Math.max(total(left, "schulden"), unlinkedDebts),
    willen: total(costs, "willen") + total(left, "willen"),
    sparen: total(costs, "sparen") + total(left, "sparen"),
  };
}
