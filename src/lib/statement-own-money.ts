import type Database from "better-sqlite3";
import { db } from "@/db";
import { loadHousehold } from "@/lib/household";
import { pairNewTransfers } from "@/lib/internal-transfers";
import { OWN_MONEY_TRANSFER_TYPE, ownMoneyKind } from "@/lib/own-money";
import { READING_NOT_UNDONE, UNDECIDED } from "@/lib/undecided-rows";
import type { StatementClassification } from "@/lib/statement-preview";

/**
 * A row the statement matched was recorded by an alert, whose text may say less ("PAGO
 * BANCOLOMBIA") than the statement's ("ABONO SUCURSAL VIRTUAL"). When the statement says it
 * is own money and nobody decided about the row yet (undecided-rows.ts), nor is it a
 * recurring item's, it is marked as that, and its other leg follows by the pairing.
 * A bill recorded without an account gets the statement's. Nothing else on a matched row
 * is touched.
 */
export async function explainMatchedRows({ rowsMeta, matchMap, accountNumber }: StatementClassification): Promise<void> {
  const sqlite = (db as unknown as { $client: Database.Database }).$client;
  const household = loadHousehold(sqlite);
  const mark = sqlite.prepare(
    `UPDATE transactions AS t SET is_manual_transfer = 1, transfer_type = ?, merchant_id = NULL, spend_tag_id = NULL
      WHERE t.id = ? AND ${UNDECIDED} AND t.recurring_item_id IS NULL AND ${READING_NOT_UNDONE}`,
  );
  const file = sqlite.prepare(`UPDATE transactions SET account = ? WHERE id = ? AND account IS NULL AND NOT EXISTS (SELECT 1 FROM month_closures c WHERE transactions.date >= c.period_from AND transactions.date <= c.period_to)`);
  let marked = 0;
  // A matched row recorded from a foreign-currency alert carries an estimated COP
  // amount (that day's TRM); the statement's COP amount is the bank's own, so it
  // replaces the estimate. Only within the same 5 % the matcher allowed, or when the
  // original-currency amount is the same, and never
  // inside a closed month (the lock subquery keeps the estimate there).
  const adoptStatementAmount = sqlite.prepare(
    `UPDATE transactions SET amount = ? WHERE id = ? AND original_currency IS NOT NULL
       AND (ABS(amount - ?) <= 0.05 * MAX(amount, ?, 1) OR (original_currency = ? AND ABS(original_amount - ?) < 0.005))
       AND NOT EXISTS (SELECT 1 FROM month_closures c WHERE transactions.date >= c.period_from AND transactions.date <= c.period_to)`,
  );
  for (const [index, id] of matchMap) {
    const { parsed } = rowsMeta[index];
    file.run(accountNumber, id);
    const statementAmount = Math.abs(parsed.amount);
    adoptStatementAmount.run(statementAmount, id, statementAmount, statementAmount, parsed.originalCurrency ?? null, parsed.originalAmount ?? null);
    const kind = ownMoneyKind({ direction: parsed.direction, account: parsed.account, description: parsed.name }, household);
    if (kind) marked += mark.run(OWN_MONEY_TRANSFER_TYPE[kind], id).changes;
  }
  if (marked > 0) pairNewTransfers();
}
