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
    `UPDATE transactions AS t SET is_manual_transfer = 1, transfer_type = ?, merchant_id = NULL
      WHERE t.id = ? AND ${UNDECIDED} AND t.recurring_item_id IS NULL AND ${READING_NOT_UNDONE}`,
  );
  const file = sqlite.prepare(`UPDATE transactions SET account = ? WHERE id = ? AND account IS NULL AND NOT EXISTS (SELECT 1 FROM month_closures c WHERE transactions.date >= c.period_from AND transactions.date <= c.period_to)`);
  let marked = 0;
  for (const [index, id] of matchMap) {
    const { parsed } = rowsMeta[index];
    file.run(accountNumber, id);
    const kind = ownMoneyKind({ direction: parsed.direction, account: parsed.account, description: parsed.name }, household);
    if (kind) marked += mark.run(OWN_MONEY_TRANSFER_TYPE[kind], id).changes;
  }
  if (marked > 0) pairNewTransfers();
}
