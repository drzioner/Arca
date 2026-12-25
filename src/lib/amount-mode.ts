// Fixed or variable: how a recurring item's amount is known. Pure, so the editor, the
// API and the server loaders share one rule.
//
//   "fixed"    one amount (recurring_items.amount), the estimate and the charge alike. The
//              match amount is a separate, optional filter.
//   "variable" a range (match_amount_min/max) that both matches the payment and stands in
//              for an amount nobody knows yet. An unpaid month is estimated from the last
//              payment (lib/recurring-estimate.ts), or from the middle of the range before
//              the first one, which is also what `amount` stores.

export type AmountMode = "fixed" | "variable";

export function isVariableAmount(item: { amountMode?: string | null }): boolean {
  return item.amountMode === "variable";
}

/** What a new item starts as: a bill's value usually changes, everything else has a price. */
export function defaultAmountMode(type: string): AmountMode {
  return type === "bill" ? "variable" : "fixed";
}

/** The middle of the range, in cents. */
export function rangeMiddle(min: number, max: number): number {
  return Math.round(((min + max) / 2) * 100) / 100;
}

/** Whether min and max make a range a variable item can use. */
export function isValidRange(min: number | null | undefined, max: number | null | undefined): boolean {
  return min != null && max != null && Number.isFinite(min) && Number.isFinite(max) && min >= 0 && max > 0 && min <= max;
}

/** An amount as shown when it is an estimate: "≈€45,00". */
export function approx(formatted: string, estimated: boolean | undefined): string {
  return estimated ? `≈${formatted}` : formatted;
}

const AMOUNT_FIELDS = ["amountMode", "type", "amount", "matchAmount", "matchAmountMin", "matchAmountMax"] as const;

/**
 * The amount fields of an API write, made consistent: a variable item needs a full range,
 * stores its middle as the amount and has no exact match amount. `current` is the row
 * being edited. Null when the result would be invalid; a write that touches none of
 * these fields, or a fixed item, passes through as it came.
 */
export function withConsistentAmount<T extends Record<string, unknown>>(data: T, current?: Record<string, unknown> | null): T | null {
  if (!AMOUNT_FIELDS.some((field) => field in data)) return data;
  const merged: Record<string, unknown> = { ...current, ...data };
  const mode = merged.amountMode ?? "fixed";
  if (mode === "fixed") return "amountMode" in data ? { ...data, amountMode: "fixed" } : data;
  if (mode !== "variable" || merged.type === "plan") return null;
  const min = merged.matchAmountMin as number | null | undefined;
  const max = merged.matchAmountMax as number | null | undefined;
  if (typeof min !== "number" || typeof max !== "number" || !isValidRange(min, max)) return null;
  return { ...data, amountMode: "variable", amount: rangeMiddle(min, max), matchAmount: null };
}
