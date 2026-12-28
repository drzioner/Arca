// Importing a card statement, from its extracted PDF text: the review screen ran first
// (nothing was written), so this writes only what it showed as new, matched rows stay
// untouched, and each written row keeps what the statement knew about it — instalment
// and rates on the notes, interest and fees as their own movements with a sensible
// category when the user's rules didn't pick one, and a card payment or the principal of
// a cash advance as an internal transfer, never an expense. Everything is recomputed
// here, never trusted from the client.

import { settleProvisional } from "@/lib/provisional-charges";
import { eq, inArray, isNotNull, and, sql } from "drizzle-orm";
import { db } from "@/db";
import { banks, cardStatements, categories, transactions } from "@/db/schema";
import { parseCardStatement, type CardStatement, type StatementParsedRow } from "@/lib/card-statement";
import { deferredPurchases } from "@/lib/card-obligation";
import { classifyStatement, rememberCardAccount } from "@/lib/statement-preview";
import { importParsedRows, type ImportResult } from "@/lib/import-rows";
import { ownMoneyPatch } from "@/lib/household";
import { explainMatchedRows } from "@/lib/statement-own-money";
import { normalizeAccountNumber } from "@/lib/internal-transfers";
import { isValidISODate } from "@/lib/date-valid";
import { recordReportedBalance } from "@/lib/reported-balances";
import { ledgerBalance } from "@/lib/account-names";

// Full ImportResult (with insertedIds) so the confirm route can record the import in
// the activity log; the route strips insertedIds before answering the client.
export type StatementImportResult = ImportResult;

/**
 * Import the statement under `bankId`'s account. Null when the text is not a statement
 * or the account cannot hold the rows; re-importing an already-imported statement
 * writes nothing (its rows match by amount/date or exist by import hash).
 */
export async function importCardStatement(text: string, bankId: number): Promise<StatementImportResult | null> {
  const statement = parseCardStatement(text);
  if (!statement) return null;

  const [bank] = await db.select({ accountNumber: banks.accountNumber }).from(banks).where(eq(banks.id, bankId));
  const accountNumber = normalizeAccountNumber(bank?.accountNumber ?? null);
  // A custom account without a number has nowhere to file the rows under.
  if (!accountNumber) return null;

  const classification = await classifyStatement(statement, bankId);
  const fresh = classification.rowsMeta.filter(
    (meta, index) =>
      isValidISODate(meta.parsed.date) &&
      !classification.matchMap.has(index) &&
      !classification.hashToId.has(meta.parsed.hash),
  );

  const result = await importParsedRows(
    fresh.map((meta) => meta.parsed),
    { source: "csv_import" },
  );
  await patchInsertedRows(fresh, result.insertedIds);
  await explainMatchedRows(classification);
  // What the statement also lists did happen.
  await settleProvisional([...classification.matchMap.values()]);
  if (statement.totalToPay != null && statement.to) await recordReportedBalance(bankId, statement.to, ledgerBalance(statement.totalToPay, "creditcard"));
  await storeSummary(statement, bankId);
  // The flow repeats monthly: next statement of this card starts on this account.
  await rememberCardAccount(statement.cardDigits, bankId);
  // "Total" is what the CSV flow reports too — the rows in the file, not the ones written.
  return { ...result, total: statement.rows.length, autoCategorised: await countCategorised(result.insertedIds) };
}

/** The statement's figures, one per card and cut date; importing it again replaces them. */
async function storeSummary({ summary, rows }: CardStatement, bankId: number): Promise<void> {
  if (!summary) return;
  const values = { ...summary, bankId, instalments: JSON.stringify(deferredPurchases(rows)) };
  await db
    .insert(cardStatements)
    .values(values)
    .onConflictDoUpdate({ target: [cardStatements.bankId, cardStatements.cutDate], set: values });
}

/**
 * What only the statement knows, onto the rows this import just inserted (found back
 * by their import hash; a matched row has no hash here, so it is never touched):
 *  - payment (ABONO, money in): an internal transfer — the money moved between the
 *    owner's own accounts, it is never spending or income;
 *  - advance (AVANCE): the principal is borrowed money, neither spending here nor income
 *    where it lands; its fee and its interest are rows of their own;
 *  - interest / fee: no merchant; a category only fills a gap left open after the user's
 *    rules and recurrings had their say;
 *  - purchase: instalment number and the printed rates on the notes.
 */
async function patchInsertedRows(fresh: StatementParsedRow[], insertedIds: number[]): Promise<void> {
  if (fresh.length === 0 || insertedIds.length === 0) return;

  const hashes = fresh.map((meta) => meta.parsed.hash);
  const inserted = await db
    .select({ id: transactions.id, hash: transactions.importHash, categoryId: transactions.categoryId })
    .from(transactions)
    .where(inArray(transactions.importHash, hashes));
  const freshIds = new Set(insertedIds);
  const byHash = new Map(inserted.map((r) => [r.hash ?? "", r]));

  const sensible = await sensibleCategoryIds();

  for (const meta of fresh) {
    const row = byHash.get(meta.parsed.hash);
    if (!row || !freshIds.has(row.id)) continue;

    const patch: Partial<{ notes: string; isManualTransfer: boolean; transferType: string | null; categoryId: number | null; merchantId: number | null }> = {};
    if (meta.notes) patch.notes = meta.notes;

    switch (meta.kind) {
      case "payment":
        Object.assign(patch, ownMoneyPatch("credit_card_payment"));
        break;
      case "advance":
        Object.assign(patch, ownMoneyPatch("cash_advance"));
        break;
      case "transfer":
        // Another lender paid it off, or a balance was moved here.
        Object.assign(patch, ownMoneyPatch("loan_received"));
        break;
      case "interest":
      case "fee":
        // Charged by the bank itself, not spent at a shop.
        patch.merchantId = null;
        if (row.categoryId == null && sensible[meta.kind] != null) patch.categoryId = sensible[meta.kind];
        break;
      case "purchase":
        break;
    }

    if (Object.keys(patch).length > 0) {
      await db.update(transactions).set({ ...patch }).where(eq(transactions.id, row.id));
    }
  }
}

/**
 * The user's own categories are the sensible default for the bank's charges, matched
 * by keyword on the category name. Nothing is ever created: no match leaves the row
 * uncategorised, for Needs review.
 */
const SENSIBLE_KEYWORDS: Record<"interest" | "fee", string[]> = {
  interest: ["interes", "interest"],
  fee: ["cuota de manejo", "comision", "fee"],
};

async function sensibleCategoryIds(): Promise<Record<"interest" | "fee", number | null>> {
  const rows = await db.select({ id: categories.id, name: categories.name, isGroup: categories.isGroup }).from(categories);
  const result: Record<"interest" | "fee", number | null> = { interest: null, fee: null };
  for (const kind of ["interest", "fee"] as const) {
    const match = rows.find(
      (row) => !row.isGroup && SENSIBLE_KEYWORDS[kind].some((keyword) => row.name.toLowerCase().includes(keyword)),
    );
    result[kind] = match?.id ?? null;
  }
  return result;
}

/** The categorised count after the patches above, for the flow's Done card. */
async function countCategorised(insertedIds: number[]): Promise<number> {
  let count = 0;
  for (let i = 0; i < insertedIds.length; i += 500) {
    const [row] = await db
      .select({ n: sql<number>`count(*)` })
      .from(transactions)
      .where(and(inArray(transactions.id, insertedIds.slice(i, i + 500)), isNotNull(transactions.categoryId)));
    count += Number(row?.n ?? 0);
  }
  return count;
}
