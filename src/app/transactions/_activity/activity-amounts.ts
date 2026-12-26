// Pure helpers for Activity list row amounts and day subtotals.
//
// A corrected amount ("Your share") is shown on the row and counted in the daily
// subtotal unless the row has a linked reimbursement, in which case the raw bank
// amount is used so a shared expense plus its linked reimbursement on the same day
// never discounts the reimbursement twice.

export type ActivityAmountRow = {
  direction: string;
  amount: number;
  correctedAmount: number | null;
  isReimbursement: boolean;
  hasLinkedReimbursement?: boolean | number;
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

/** Daily subtotal matching row values, using bank amounts only for rows with a linked reimbursement. */
export function dailySubtotal(rows: readonly ActivityAmountRow[]): number {
  return rows.reduce((sum, r) => sum + (r.hasLinkedReimbursement ? signedCashValue(r) : signedRowValue(r)), 0);
}
