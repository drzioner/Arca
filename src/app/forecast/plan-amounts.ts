import type { PlanItem } from "./load-forecast";

// Shared by the server (the plan totals) and the client (Recurring items, the
// override dialog), so both read a month the same way.

/** The usual amount for a month (category budgets can differ per month). */
export function usualFor(item: PlanItem, month: string) {
  return item.defaults?.[month] ?? item.defaultAmount;
}

/** Whether a month's figure is an estimate: a variable item with no payment that month,
 *  no amount set for it and something to pay. */
export function isEstimateFor(item: PlanItem, month: string) {
  return !!item.variable && item.overrides[month] == null && !item.variable.paidMonths.includes(month) && amountFor(item, month) !== 0;
}

/** What the plan uses for a month: the override when there is one. */
export function amountFor(item: PlanItem, month: string) {
  return item.overrides[month] ?? usualFor(item, month);
}

/**
 * What Recurring items shows for a month: a future-start item is shown at its usual
 * price with a "from <date>" note (the same amount Settings › Recurring includes in its
 * total), while the plan itself still costs 0 this month (`amountFor`).
 */
export function displayAmountFor(item: PlanItem, month: string, monthEnd: string): { amount: number; notStarted: boolean; startsOn: string | null } {
  const amount = amountFor(item, month);
  const startsOn = item.startsOn ?? null;
  const notStarted = startsOn != null && startsOn > monthEnd && amount === 0 && item.defaultAmount > 0;
  return { amount: notStarted ? item.defaultAmount : amount, notStarted, startsOn };
}
