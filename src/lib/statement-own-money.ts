import type Database from "better-sqlite3";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { transactions } from "@/db/schema";
import { loadHousehold, ownMoneyPatch } from "@/lib/household";
import { pairNewTransfers } from "@/lib/internal-transfers";
import { ownMoneyKind } from "@/lib/own-money";
import { getTransactionSplitRows } from "@/lib/transaction-split-queries";
import type { StatementClassification } from "@/lib/statement-preview";

/**
 * A row the statement matched was recorded by an alert, whose text may say less ("PAGO
 * BANCOLOMBIA") than the statement's ("ABONO SUCURSAL VIRTUAL"). When the statement says it
 * is own money and nobody filed the row yet, it is marked as that. Nothing else on a
 * matched row is touched.
 */
export async function explainMatchedRows({ rowsMeta, matchMap }: StatementClassification): Promise<void> {
  const household = loadHousehold((db as unknown as { $client: Database.Database }).$client);
  const split = new Set((await getTransactionSplitRows([...matchMap.values()])).map((s) => s.transactionId));
  let marked = 0;
  for (const [index, id] of matchMap) {
    const { parsed } = rowsMeta[index];
    const kind = ownMoneyKind({ direction: parsed.direction, account: parsed.account, description: parsed.name }, household);
    if (!kind || split.has(id)) continue;
    const changed = await db
      .update(transactions)
      .set(ownMoneyPatch(kind))
      .where(
        and(
          eq(transactions.id, id),
          isNull(transactions.categoryId),
          eq(transactions.manuallyCategorized, false),
          eq(transactions.isManualTransfer, false),
          eq(transactions.notTransfer, false),
          eq(transactions.isReimbursement, false),
        ),
      )
      .returning({ id: transactions.id });
    marked += changed.length;
  }
  if (marked > 0) pairNewTransfers();
}
