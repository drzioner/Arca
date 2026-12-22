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
