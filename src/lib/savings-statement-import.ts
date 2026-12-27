// Importing a savings-account statement from its XLSX export. The review screen ran
// first (nothing was written), so this writes only what it showed as new, leaves
// matched rows untouched, and adds what the statement itself knows:
//  - money to/from an own account ("A NEQUI" or a card payment, when the household's
//    own account names/numbers match) is an internal transfer, never spending;
//  - "IMPTO GOBIERNO 4x1000" goes to the 4x1000 category when no rule chose one;
//  - savings interest ("ABONO INTERESES AHORROS") stays income (direction already
//    comes from the positive VALOR) and gets an income category when one matches.
// Everything is recomputed here, never trusted from the client.

import type Database from "better-sqlite3";
import { eq, inArray, and, between, isNull, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { appSettings, banks, categories, recurringItems, transactions, vermogenAccounts } from "@/db/schema";
import type { StatementParsedRow } from "@/lib/card-statement";
import { classifyStatement, rememberSavingsAccount } from "@/lib/statement-preview";
import { importParsedRows, type ImportResult } from "@/lib/import-rows";
import { interestIncomeCategoryId } from "@/lib/known-income";
import { explainMatchedRows } from "@/lib/statement-own-money";
import {
  findOwnAccountTransfer,
  isHandKeptTransferTarget,
  normalizeAccountNumber,
  notInternalTransferCondition,
  pairNewTransfers,
} from "@/lib/internal-transfers";
import { BANK_CARD_TRANSFER_KIND, HAND_KEPT_TRANSFER_KIND } from "@/lib/account-names";
import { isValidISODate } from "@/lib/date-valid";
import { shiftDate } from "@/lib/date-range";
import { hasNoDueDates } from "@/lib/bill-match";
import { occurrencesBetween } from "@/lib/recurring-occurrence";
import { recurringItemPatterns } from "@/lib/recurring-patterns";
import { amountSatisfiesRecurringItem } from "@/lib/recurring-match";
import { BILL_DAYS } from "@/lib/recorded-alerts";
import { autoTagSpendFor } from "@/lib/spend-tags";
import { recordReportedBalance } from "@/lib/reported-balances";
import { isPendingOwnMoneyRow, NEQUI_HOLDER_SETTING_PREFIX } from "@/lib/nequi-statement";
import { parseSavingsStatementFromXlsx, type SavingsStatement } from "@/lib/savings-statement";
import { loadNequiHolderNames, SAVINGS_FORMAT_SETTING_PREFIX } from "@/lib/transfer-pairs";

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

  if (statement.statementFormat === "nequi" && statement.holderName) {
    await db
      .insert(appSettings)
      .values({ key: NEQUI_HOLDER_SETTING_PREFIX + accountNumber, value: statement.holderName.trim() })
      .onConflictDoUpdate({ target: appSettings.key, set: { value: statement.holderName.trim() } });
  }
  await db
    .insert(appSettings)
    .values({ key: SAVINGS_FORMAT_SETTING_PREFIX + bankId, value: statement.statementFormat ?? "bancolombia" })
    .onConflictDoUpdate({ target: appSettings.key, set: { value: statement.statementFormat ?? "bancolombia" } });
  const result = await importParsedRows(fresh.map((meta) => meta.parsed), { source: "csv_import" });
  const markedTransfer = await patchInsertedRows(fresh, result.insertedIds);
  if (markedTransfer || statement.statementFormat === "nequi") pairNewTransfers();
  if (statement.statementFormat === "nequi" && result.insertedIds.length > 0) {
    await linkNequiRecurringBills(result.insertedIds);
  }
  await explainMatchedRows(classification);
  if (statement.summary.closingBalance != null && statement.to) await recordReportedBalance(bankId, statement.to, statement.summary.closingBalance);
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

async function patchInsertedRows(fresh: StatementParsedRow[], insertedIds: number[]): Promise<boolean> {
  if (fresh.length === 0 || insertedIds.length === 0) return false;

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

  let markedTransfer = false;
  for (const meta of fresh) {
    const row = byHash.get(meta.parsed.hash);
    if (!row || !freshIds.has(row.id)) continue;

    const patch: Partial<{
      notes: string;
      isManualTransfer: boolean;
      transferType: string;
      categoryId: number | null;
      merchantId: number | null;
      spendTagId: number | null;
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
        patch.spendTagId = null;
        markedTransfer = true;
        // What the text itself said (a card payment, an advance, a loan) stays.
        if (matched && row.transferType == null) {
          const transferType =
            matched.kind === "bank"
              ? matched.account.transferKind ??
                (matched.account.cardType ? BANK_CARD_TRANSFER_KIND[matched.account.cardType] ?? null : null)
              : HAND_KEPT_TRANSFER_KIND[matched.account.type as keyof typeof HAND_KEPT_TRANSFER_KIND] ?? null;
          if (transferType) patch.transferType = transferType;
        } else if (!matched && row.transferType == null && meta.statementTransfer) {
          // A statement-verified own-money transfer (e.g. Nequi recharge or holder name)
          // stores "other" so transfer-pairs.ts can pair it without tripping the
          // third-person name guard on the holder's printed name.
          patch.transferType = "other";
        }
        break;
      }
      case "interest":
        patch.merchantId = null;
        if (row.categoryId == null) {
          const categoryId =
            meta.parsed.direction === "income"
              ? interestIncomeCategoryId(categoriesRows)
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
  return markedTransfer;
}

/**
 * Links newly inserted Nequi expense rows (sends and bills) to active unpatterned
 * recurring bills when amount and date (±5 days of a due date) match unambiguously.
 */
async function linkNequiRecurringBills(insertedIds: number[]): Promise<void> {
  const holderNames = loadNequiHolderNames((db as unknown as { $client: Database.Database }).$client);
  const newRows = (
    await db
      .select({
        id: transactions.id,
        date: transactions.date,
        amount: transactions.amount,
        direction: transactions.direction,
        account: transactions.account,
        description: transactions.description,
        rawDescription: transactions.rawDescription,
        categoryId: transactions.categoryId,
        manuallyCategorized: transactions.manuallyCategorized,
        isManualTransfer: transactions.isManualTransfer,
        isReimbursement: transactions.isReimbursement,
        recurringItemId: transactions.recurringItemId,
      })
      .from(transactions)
      .where(
        and(
          inArray(transactions.id, insertedIds),
          eq(transactions.direction, "expense"),
          notInternalTransferCondition,
          eq(transactions.isReimbursement, false),
          isNull(transactions.recurringItemId),
        ),
      )
  ).filter((row) => !isPendingOwnMoneyRow(row, holderNames));
  if (newRows.length === 0) return;

  const items = (
    await db
      .select()
      .from(recurringItems)
      .where(and(eq(recurringItems.active, true), ne(recurringItems.type, "income")))
  ).filter((item) => recurringItemPatterns(item).length === 0 && !hasNoDueDates(item));
  if (items.length === 0) return;

  const fitsAmount = (row: (typeof newRows)[number], item: (typeof items)[number]) => {
    if (item.matchAmount != null || item.matchAmountMin != null || item.matchAmountMax != null) {
      return amountSatisfiesRecurringItem(row.amount, item);
    }
    return item.amount != null && Math.abs(Math.abs(row.amount) - Math.abs(item.amount)) <= 0.01;
  };

  const candidates = newRows.map((row) => ({
    row,
    due: items.flatMap((item) =>
      fitsAmount(row, item)
        ? occurrencesBetween(item, shiftDate(row.date, -BILL_DAYS), shiftDate(row.date, BILL_DAYS)).map((date) => ({ item, date }))
        : [],
    ),
  }));

  const linkedIds: number[] = [];
  for (const { row, due } of candidates) {
    if (due.length !== 1) continue;
    const [{ item, date }] = due;
    const sameDueCount = candidates.filter((other) =>
      other.due.some((d) => d.item.id === item.id && d.date === date),
    ).length;
    if (sameDueCount !== 1) continue;
    const [already] = await db
      .select({ id: transactions.id })
      .from(transactions)
      .where(
        and(
          eq(transactions.recurringItemId, item.id),
          between(transactions.date, shiftDate(date, -BILL_DAYS), shiftDate(date, BILL_DAYS)),
        ),
      )
      .limit(1);
    if (already) continue;
    const setCategory = item.categoryId != null && !row.manuallyCategorized;
    await db
      .update(transactions)
      .set({
        recurringItemId: item.id,
        ...(setCategory ? { categoryId: item.categoryId } : {}),
      })
      .where(eq(transactions.id, row.id));
    linkedIds.push(row.id);
  }
  if (linkedIds.length > 0) await autoTagSpendFor(linkedIds);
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
