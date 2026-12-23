// Importing a savings-account statement from its XLSX export. The review screen ran
// first (nothing was written), so this writes only what it showed as new, leaves
// matched rows untouched, and adds what the statement itself knows:
//  - money to/from an own account ("A NEQUI" or a card payment, when the household's
//    own account names/numbers match) is an internal transfer, never spending;
//  - "IMPTO GOBIERNO 4x1000" goes to the 4x1000 category when no rule chose one;
//  - savings interest ("ABONO INTERESES AHORROS") stays income (direction already
//    comes from the positive VALOR) and gets an income category when one matches.
// Everything is recomputed here, never trusted from the client.

import { eq, inArray, and, sql } from "drizzle-orm";
import { db } from "@/db";
import { banks, categories, transactions, vermogenAccounts } from "@/db/schema";
import type { StatementParsedRow } from "@/lib/card-statement";
import { classifyStatement, rememberSavingsAccount } from "@/lib/statement-preview";
import { importParsedRows, type ImportResult } from "@/lib/import-rows";
import { explainMatchedRows } from "@/lib/statement-own-money";
import { findOwnAccountTransfer, isHandKeptTransferTarget, normalizeAccountNumber } from "@/lib/internal-transfers";
import { BANK_CARD_TRANSFER_KIND, HAND_KEPT_TRANSFER_KIND } from "@/lib/account-names";
import { isValidISODate } from "@/lib/date-valid";
import { parseSavingsStatementFromXlsx, type SavingsStatement } from "@/lib/savings-statement";

export type SavingsImportResult = ImportResult;

/**
 * Import the savings statement under `bankId`'s account. Null when the account cannot
 * hold the rows; re-importing an already-imported statement writes nothing (rows match
 * by amount/date or exist by import hash).
 */
export async function importSavingsStatement(statement: SavingsStatement, bankId: number): Promise<SavingsImportResult | null> {
  const [bank] = await db.select({ accountNumber: banks.accountNumber }).from(banks).where(eq(banks.id, bankId));
  const accountNumber = normalizeAccountNumber(bank?.accountNumber ?? null);
  if (!accountNumber) return null;

  const classification = await classifyStatement(statement, bankId);
  const fresh = classification.rowsMeta.filter(
    (meta, index) =>
      isValidISODate(meta.parsed.date) &&
      !classification.matchMap.has(index) &&
      !classification.hashToId.has(meta.parsed.hash),
  );

  const result = await importParsedRows(fresh.map((meta) => meta.parsed), { source: "csv_import" });
  await patchInsertedRows(fresh, result.insertedIds);
  await explainMatchedRows(classification);
  await rememberSavingsAccount(statement.accountNumber, bankId);
  return { ...result, total: statement.rows.length, autoCategorised: await countCategorised(result.insertedIds) };
}

/** Parse XLSX bytes and import the savings statement they hold. */
export async function importSavingsStatementFromXlsx(bytes: Uint8Array, bankId: number): Promise<SavingsImportResult | null> {
  const statement = parseSavingsStatementFromXlsx(bytes);
  if (!statement) return null;
  return importSavingsStatement(statement, bankId);
}

type CategoryRow = { id: number; name: string; group: string; isGroup: boolean; configKey: string | null };

const fold = (value: string) =>
  value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();

async function patchInsertedRows(fresh: StatementParsedRow[], insertedIds: number[]): Promise<void> {
  if (fresh.length === 0 || insertedIds.length === 0) return;

  const hashes = fresh.map((meta) => meta.parsed.hash);
  const inserted = await db
    .select({ id: transactions.id, hash: transactions.importHash, categoryId: transactions.categoryId, transferType: transactions.transferType })
    .from(transactions)
    .where(inArray(transactions.importHash, hashes));
  const freshIds = new Set(insertedIds);
  const byHash = new Map(inserted.map((row) => [row.hash ?? "", row]));

  const categoriesRows = await db
    .select({
      id: categories.id,
      name: categories.name,
      group: categories.group,
      isGroup: categories.isGroup,
      configKey: categories.configKey,
    })
    .from(categories);
  const ownBanks = await db
    .select({
      accountNumber: banks.accountNumber,
      displayName: banks.displayName,
      matchNames: banks.matchNames,
      cardType: banks.cardType,
      transferKind: banks.transferKind,
    })
    .from(banks);
  const handKeptRows = await db
    .select({ accountNumber: vermogenAccounts.accountNumber, matchNames: vermogenAccounts.matchNames, type: vermogenAccounts.type })
    .from(vermogenAccounts)
    .where(eq(vermogenAccounts.active, true));
  const handKept = handKeptRows.filter((account) => isHandKeptTransferTarget(account.type));

  for (const meta of fresh) {
    const row = byHash.get(meta.parsed.hash);
    if (!row || !freshIds.has(row.id)) continue;

    const patch: Partial<{
      notes: string;
      isManualTransfer: boolean;
      transferType: string;
      categoryId: number | null;
      merchantId: number | null;
    }> = {};
    if (meta.notes) patch.notes = meta.notes;

    switch (meta.kind) {
      case "transfer": {
        const matched = findOwnAccountTransfer(
          {
            account: meta.parsed.account,
            counterAccount: meta.parsed.counterAccount,
            name: meta.parsed.name,
            description: meta.parsed.description,
          },
          ownBanks,
          handKept,
        );
        patch.isManualTransfer = true;
        patch.categoryId = null;
        patch.merchantId = null;
        // What the text itself said (a card payment, an advance, a loan) stays.
        if (matched && row.transferType == null) {
          const transferType =
            matched.kind === "bank"
              ? matched.account.transferKind ??
                (matched.account.cardType ? BANK_CARD_TRANSFER_KIND[matched.account.cardType] ?? null : null)
              : HAND_KEPT_TRANSFER_KIND[matched.account.type as keyof typeof HAND_KEPT_TRANSFER_KIND] ?? null;
          if (transferType) patch.transferType = transferType;
        }
        break;
      }
      case "interest":
        patch.merchantId = null;
        if (row.categoryId == null) {
          const categoryId =
            meta.parsed.direction === "income"
              ? findInterestIncomeCategory(categoriesRows)
              : findInterestExpenseCategory(categoriesRows);
          if (categoryId != null) patch.categoryId = categoryId;
        }
        break;
      case "tax":
        patch.merchantId = null;
        if (row.categoryId == null) {
          const categoryId = findFourByThousandCategory(categoriesRows);
          if (categoryId != null) patch.categoryId = categoryId;
        }
        break;
      default:
        break;
    }

    if (Object.keys(patch).length > 0) {
      await db.update(transactions).set({ ...patch }).where(eq(transactions.id, row.id));
    }
  }
}

function findInterestIncomeCategory(rows: CategoryRow[]): number | null {
  const match = rows.find((row) => !row.isGroup && row.group === "income" && /interes|interest|rendimiento/.test(fold(row.name)))
    // Without one it still is income, and the bank says so.
    ?? rows.find((row) => !row.isGroup && row.configKey === "Other Income");
  return match?.id ?? null;
}

function findInterestExpenseCategory(rows: CategoryRow[]): number | null {
  const match = rows.find((row) => !row.isGroup && row.group !== "income" && /interes|interest/.test(fold(row.name)));
  return match?.id ?? null;
}

function findFourByThousandCategory(rows: CategoryRow[]): number | null {
  const byKey = rows.find((row) => !row.isGroup && row.configKey === "4x1000 tax");
  if (byKey) return byKey.id;
  const match = rows.find((row) => !row.isGroup && /(?:4\s*x\s*1000|gravamen)/.test(fold(row.name)));
  return match?.id ?? null;
}

async function countCategorised(insertedIds: number[]): Promise<number> {
  let count = 0;
  for (let i = 0; i < insertedIds.length; i += 500) {
    const [row] = await db
      .select({ n: sql<number>`count(*)` })
      .from(transactions)
      .where(and(inArray(transactions.id, insertedIds.slice(i, i + 500)), sql`${transactions.categoryId} is not null`));
    count += Number(row?.n ?? 0);
  }
  return count;
}
