// Pure helpers for Activity list row amounts and day subtotals.
//
// A corrected amount ("Your share") counts in reports and budgets only: what left the
// account is the bank's own `amount`, and a reimbursement arrives as its own movement.
// Day subtotals therefore sum raw bank amounts so a corrected expense plus its linked
// reimbursement on the same day never discounts the reimbursement twice.

export type ActivityAmountRow = {
  direction: string;
  amount: number;
  correctedAmount: number | null;
  isReimbursement: boolean;
};

/** Display value for a single row: shows correctedAmount when set (except on reimbursements). */
export function signedRowValue(row: ActivityAmountRow): number {
  const value = Math.abs(row.isReimbursement ? row.amount : row.correctedAmount ?? row.amount);
  return row.direction === "expense" && !row.isReimbursement ? -value : value;
}

/** Bank cash-flow value for a single row (ignores correctedAmount). */
export function signedCashValue(row: Pick<ActivityAmountRow, "direction" | "amount" | "isReimbursement">): number {
  const value = Math.abs(row.amount);
  return row.direction === "expense" && !row.isReimbursement ? -value : value;
}

/** Daily subtotal using real bank amounts so reimbursements are never discounted twice. */
export function dailySubtotal(rows: readonly Pick<ActivityAmountRow, "direction" | "amount" | "isReimbursement">[]): number {
  return rows.reduce((sum, r) => sum + signedCashValue(r), 0);
}
