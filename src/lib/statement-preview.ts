// What a statement upload would do, without writing anything: which movements are
// already recorded on the chosen account (matched — one-to-one on amount and a date
// within 2 days), which are new, and which transactions that account has in the
// statement's period that the statement doesn't show. Shared by the preview route
// (which never writes) and the confirm import (which re-runs the classification
// server-side instead of trusting the client) — see src/lib/card-statement-import.ts
// and src/lib/savings-statement-import.ts.
//
// The parsing and matching itself is pure: src/lib/card-statement.ts and
// src/lib/savings-statement.ts.

import { and, eq, gte, inArray, isNotNull, isNull, lte, ne, or } from "drizzle-orm";
import { db } from "@/db";
import { appSettings, banks, billPayments, payslips, recurringItems, transactions, vermogenAccounts } from "@/db/schema";
import {
  buildStatementParsedRows,
  cardRowKind,
  matchStatementRows,
  parseCardStatement,
  type CardStatement,
  type StatementMatchCandidate,
  type StatementParsedRow,
  type StatementRow,
  type StatementRowKind,
} from "@/lib/card-statement";
import {
  deserializeSavingsStatement,
  isSavingsStatement,
  serializeSavingsStatement,
  type SavingsStatement,
  type SavingsStatementFormat,
  type SavingsWarning,
} from "@/lib/savings-statement";
import { cacheRawImport, peekRawStatementEntry, type RawImportSource } from "@/lib/import-raw-cache";
import type Database from "better-sqlite3";
import { loadHousehold } from "@/lib/household";
import { deniesOwnMoney, isWalletRechargeFromBank, ownMoneyKind } from "@/lib/own-money";
import { isNequiHolderTransfer } from "@/lib/nequi-statement";
import { findTransferPairs, loadBancolombiaAccounts, type PairRow } from "@/lib/transfer-pairs";
import { BILL_DAYS, billAnswers, type RecordedBill } from "@/lib/recorded-alerts";
import { loadRecurringMatchers, matchRecurringItem } from "@/lib/recurring-match";
import { findOwnAccountTransfer, isHandKeptTransferTarget, normalizeAccountNumber } from "@/lib/internal-transfers";
import { COUNTERPART_SOURCE } from "@/lib/manual-transfer-counterpart";
import { payslipIncomeWindow } from "@/lib/payslip-dates";

export type ParsedStatement = CardStatement | SavingsStatement;

import { extractPhoneFromMatchNames, normalizePhoneDigits, parseMatchNames } from "@/lib/account-names";

export interface StatementPreviewAccount {
  id: number;
  label: string;
  cardType: string | null;
  hasMatchNames?: boolean;
  /** True when the Nequi statement's number differs from the account's number or stored phone. */
  numberMismatch?: boolean;
}

export interface StatementPreviewRow {
  index: number;
  date: string;
  name: string;
  /** The row's import hash: the same movement repeated in another statement (a deferred
   *  purchase printed in every monthly statement) carries the same hash, so the batch
   *  review can count it once. */
  hash: string;
  /** Signed: negative = expense/money out, positive = income/money in (app convention). */
  amount: number;
  kind: StatementRowKind;
  /** "Cuota 2/24 · Interés 2,1234 % mensual · 30,4567 % anual", as on the statement. */
  notes: string | null;
  /** Savings statements: the bank's running balance after the movement. */
  balance: number | null;
  status: "matched" | "new";
  /** The transaction already recorded for this row, when one was found. */
  matchedId: number | null;
  /** Its date, so the review screen can show which one it matched. */
  matchedDate: string | null;
  /** True for a Nequi recharge or holder-named row with no matching opposite leg yet. */
  needsConfirmation?: boolean;
}

export interface StatementRecordedRow {
  id: number;
  date: string;
  description: string;
  amount: number;
}

export interface StatementPreview {
  /** Card PDF statements set this; savings XLSX/PDF (including Nequi) set savingsStatement. */
  cardStatement?: true;
  savingsStatement?: true;
  /** Optional bank format for savings statements ("bancolombia" | "nequi"). */
  statementFormat?: SavingsStatementFormat;
  rawId: string;
  cardDigits: string | null;
  /** Savings statements: the account number printed in the header block. */
  accountNumber: string | null;
  accounts: StatementPreviewAccount[];
  /** The remembered account for this card/account, else the single matching account. */
  suggestedBankId: number | null;
  /** Matching only runs once an account is chosen. */
  matching: "pending" | "done";
  from: string | null;
  to: string | null;
  /** Billed period start and cut date (card) or statement period start and end (savings). */
  periodFrom: string | null;
  cutDate: string | null;
  rows: StatementPreviewRow[];
  /** Recorded on the account in this period but not in the statement. */
  otherRecorded: StatementRecordedRow[];
  /** Savings reconciliation warnings (summary totals or running balance off). */
  warnings: SavingsWarning[];
  total: number;
  newCount: number;
  matchedCount: number;
}

/** appSettings keeps the last account a card's statements were filed under. */
const REMEMBER_KEY_PREFIX = "card_statement_account:";
/** And the last account a savings account number's statements were filed under. */
const SAVINGS_REMEMBER_PREFIX = "savings_statement_account:";

async function rememberedBankId(marker: string | null, prefix: string): Promise<number | null> {
  if (!marker) return null;
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, prefix + marker)).limit(1);
  const id = Number(row?.value);
  if (!Number.isInteger(id)) return null;
  const [bank] = await db.select({ id: banks.id }).from(banks).where(eq(banks.id, id)).limit(1);
  return bank?.id ?? null;
}

async function rememberAccount(marker: string | null, prefix: string, bankId: number): Promise<void> {
  if (!marker) return;
  await db
    .insert(appSettings)
    .values({ key: prefix + marker, value: String(bankId) })
    .onConflictDoUpdate({ target: appSettings.key, set: { value: String(bankId) } });
}

/** Save the account a card's statements go to, so next month needs no picking. */
export async function rememberCardAccount(cardDigits: string | null, bankId: number): Promise<void> {
  await rememberAccount(cardDigits, REMEMBER_KEY_PREFIX, bankId);
}

/** Save the account a savings statement's account number was filed under. */
export async function rememberSavingsAccount(accountNumber: string | null, bankId: number): Promise<void> {
  await rememberAccount(normalizeAccountNumber(accountNumber), SAVINGS_REMEMBER_PREFIX, bankId);
}

async function listAccounts(nequiStatementNumber?: string | null): Promise<StatementPreviewAccount[]> {
  const rows = await db.select().from(banks).orderBy(banks.displayName);
  const statementDigits = normalizePhoneDigits(nequiStatementNumber);
  return rows.map((b) => {
    const aliases = parseMatchNames(b.matchNames);
    const storedPhone = extractPhoneFromMatchNames(aliases);
    const bankNum = normalizeAccountNumber(b.accountNumber);
    const realBankDigits = bankNum && !/^CUSTOM-\d+$/.test(bankNum) ? normalizePhoneDigits(bankNum) : "";
    const numberMismatch =
      statementDigits.length >= 4 &&
      ((storedPhone.length >= 4 && storedPhone !== statementDigits) ||
        (realBankDigits.length >= 4 && realBankDigits !== statementDigits));
    return {
      id: b.id,
      label: b.displayName?.trim() || b.accountNumber || String(b.id),
      cardType: b.cardType,
      hasMatchNames: aliases.length > 0,
      ...(numberMismatch ? { numberMismatch: true } : { numberMismatch: false }),
    };
  });
}

async function suggestedSavingsBankId(accountNumber: string | null, accounts: StatementPreviewAccount[]): Promise<number | null> {
  const normalized = normalizeAccountNumber(accountNumber);
  if (normalized) {
    const rows = await db.select({ id: banks.id, accountNumber: banks.accountNumber }).from(banks);
    const matched = rows.find((b) => normalizeAccountNumber(b.accountNumber) === normalized);
    if (matched) return matched.id;
    const remembered = await rememberedBankId(normalized, SAVINGS_REMEMBER_PREFIX);
    if (remembered != null) return remembered;
  }
  const candidates = accounts.filter((a) => a.cardType !== "creditcard");
  return candidates.length === 1 ? candidates[0].id : null;
}

/**
 * The full statement classification against one account: the one-to-one amount/date
 * matches (row index → id), the rows a previous import of this same file already
 * wrote (import hash → id), and the transactions recorded on the account in the
 * statement's period that nothing in it claims.
 */
export interface StatementClassification {
  statement: ParsedStatement;
  /** Normalized account number of the chosen account; null for a custom bank. */
  accountNumber: string | null;
  /** Import rows aligned with statement.rows (their hashes decide re-imports). */
  rowsMeta: StatementParsedRow[];
  /** Row index → matched transaction id. */
  matchMap: Map<number, number>;
  /** Row import hash → transaction id already carrying it. */
  hashToId: Map<string, number>;
  /** Every candidate transaction the statement could match onto. */
  candidates: (StatementMatchCandidate & { description: string })[];
  /** Candidate ids claimed by a match or an already-imported hash. */
  claimed: Set<number>;
}

/**
 * Savings rows: money sent to another own account ("A NEQUI" or a card payment) is an
 * internal transfer, but only when the household's own account names/numbers match the
 * row's text. Same rule as import-rows.ts, so an unknown "A NEQUI" stays a normal
 * movement until the owner adds that account, and so does one that names somebody else.
 */
async function savingsRowKinds(statement: SavingsStatement, accountNumber: string | null): Promise<StatementRowKind[]> {
  const ownBanks = await db
    .select({ accountNumber: banks.accountNumber, displayName: banks.displayName, matchNames: banks.matchNames })
    .from(banks);
  const handKeptRows = await db
    .select({ accountNumber: vermogenAccounts.accountNumber, matchNames: vermogenAccounts.matchNames, type: vermogenAccounts.type })
    .from(vermogenAccounts)
    .where(eq(vermogenAccounts.active, true));
  const handKept = handKeptRows.filter((account) => isHandKeptTransferTarget(account.type));
  const household = loadHousehold((db as unknown as { $client: Database.Database }).$client);
  return statement.rows.map((row) => {
    if (row.kind === "interest" || row.kind === "tax" || row.kind === "transfer") return row.kind;
    const leg = { direction: row.amount < 0 ? "expense" : "income", account: accountNumber, description: row.name };
    if (ownMoneyKind(leg, household)) return "transfer";
    if (deniesOwnMoney(leg, household)) return row.kind;
    const matched = findOwnAccountTransfer(
      { account: accountNumber, counterAccount: "", name: row.name, description: row.name },
      ownBanks,
      handKept,
    );
    return matched ? "transfer" : row.kind;
  });
}

export async function classifyStatement(statement: ParsedStatement, bankId: number): Promise<StatementClassification> {
  const [bank] = await db.select().from(banks).where(eq(banks.id, bankId)).limit(1);
  const accountNumber = normalizeAccountNumber(bank?.accountNumber ?? null);

  // Built once, aligned with statement.rows: the hash of the row at index i is
  // rowsMeta[i].parsed.hash everywhere (preview and confirm must agree).
  let rowsMeta = buildStatementParsedRows(statement.rows, accountNumber ?? "");

  if (isSavingsStatement(statement)) {
    const kinds = await savingsRowKinds(statement, accountNumber ?? null);
    rowsMeta = rowsMeta.map((meta, index) =>
      kinds[index] !== meta.kind ? { ...meta, kind: kinds[index] } : meta,
    );
  } else {
    // Now that the account is known, a payment can name the household's own bank.
    const household = loadHousehold((db as unknown as { $client: Database.Database }).$client);
    rowsMeta = rowsMeta.map((meta, index) =>
      meta.kind === "interest" ? meta : { ...meta, kind: cardRowKind(meta.parsed.name, statement.rows[index].amount, accountNumber ?? undefined, household) },
    );
  }

  const hashes = [...new Set(rowsMeta.map((r) => r.parsed.hash))];
  const hashToId = new Map<string, number>();
  for (let i = 0; i < hashes.length; i += 500) {
    const found = await db
      .select({ id: transactions.id, hash: transactions.importHash })
      .from(transactions)
      .where(inArray(transactions.importHash, hashes.slice(i, i + 500)));
    for (const f of found) if (f.hash) hashToId.set(f.hash, f.id);
  }

  // Transactions whose payslip registered them (salary created from a payslip) keep
  // their payslip's period window and 1-unit tolerance; a payslip-created movement
  // without an account still has to answer for the statement's row.
  const linkedPayslips = await db
    .select({ transactionId: payslips.incomeTransactionId, periodTo: payslips.periodTo })
    .from(payslips)
    .where(isNotNull(payslips.incomeTransactionId));
  const payslipPeriodTo = new Map<number, string | null>();
  for (const row of linkedPayslips) {
    if (row.transactionId != null) payslipPeriodTo.set(row.transactionId, row.periodTo);
  }

  // A payslip window reaches 10 days before the period end; load a little wider than
  // the statement bounds around both ends so those candidates are seen. Normal rows
  // are still matched by the ±2-day rule.
  let candidates: (StatementMatchCandidate & { description: string })[] = [];
  if (accountNumber && statement.from && statement.to) {
    const found = await db
      .select({
        id: transactions.id,
        date: transactions.date,
        direction: transactions.direction,
        amount: transactions.amount,
        description: transactions.description,
        originalCurrency: transactions.originalCurrency,
        originalAmount: transactions.originalAmount,
      })
      .from(transactions)
      .where(
        and(
          or(
            eq(transactions.account, accountNumber),
            and(isNull(transactions.account), eq(transactions.source, "payslip")),
          ),
          // A generated counterpart is not a real bank movement: the statement's row must
          // import and replace it, not match against it as already recorded.
          ne(transactions.source, COUNTERPART_SOURCE),
          gte(transactions.date, shiftDays(statement.from, -12)),
          lte(transactions.date, shiftDays(statement.to, 12)),
        ),
      );
    candidates = found.map((f) => {
      const periodTo = payslipPeriodTo.get(f.id);
      const window = periodTo != null ? payslipIncomeWindow(periodTo) : null;
      return {
        id: f.id,
        date: f.date,
        direction: (f.direction === "income" ? "income" : "expense") as StatementMatchCandidate["direction"],
        amount: f.amount,
        description: f.description,
        name: f.description,
        ...(f.originalCurrency ? { originalCurrency: f.originalCurrency, originalAmount: f.originalAmount } : {}),
        ...(window ? { dateFrom: window.from, dateTo: window.to, amountTolerance: 1 } : {}),
      };
    });
  }

  const matchMap = matchStatementRows(statement.rows, candidates);

  const claimed = new Set<number>();
  for (const id of matchMap.values()) claimed.add(id);
  rowsMeta.forEach((meta) => {
    const existing = hashToId.get(meta.parsed.hash);
    if (existing != null) claimed.add(existing);
  });
  const open = rowsMeta.flatMap((meta, index) => (matchMap.has(index) || hashToId.has(meta.parsed.hash) ? [] : [{ index, meta }]));
  if (accountNumber && statement.from && statement.to && open.length > 0) {
    const range = { from: shiftDays(statement.from, -BILL_DAYS), to: shiftDays(statement.to, BILL_DAYS) };
    for (const { index, bill } of await matchRecordedBills(open, accountNumber, range, claimed)) {
      matchMap.set(index, bill.id);
      claimed.add(bill.id);
      if (!candidates.some((c) => c.id === bill.id)) candidates.push({ id: bill.id, date: bill.date, direction: "expense", amount: bill.amount, description: bill.description });
    }
  }

  return { statement, accountNumber, rowsMeta, matchMap, hashToId, candidates, claimed };
}

/**
 * The statement's rows that are a bill marked paid and recorded by hand, on this account or
 * on none ("which account?" wasn't known). One to one, the rows that name their bill first.
 */
async function matchRecordedBills(open: { index: number; meta: StatementParsedRow }[], accountNumber: string, range: { from: string; to: string }, claimed: Set<number>) {
  const found = await db
    .select({
      id: transactions.id,
      date: transactions.date,
      amount: transactions.amount,
      description: transactions.description,
      account: transactions.account,
      itemId: billPayments.recurringItemId,
      itemName: recurringItems.name,
    })
    .from(billPayments)
    .innerJoin(transactions, eq(transactions.id, billPayments.transactionId))
    .innerJoin(recurringItems, eq(recurringItems.id, billPayments.recurringItemId))
    .where(
      and(
        eq(transactions.source, "manual"),
        eq(transactions.direction, "expense"),
        or(isNull(transactions.account), eq(transactions.account, accountNumber)),
        gte(transactions.date, range.from),
        lte(transactions.date, range.to),
      ),
    )
    .orderBy(transactions.date, transactions.id);
  const bills: (RecordedBill & (typeof found)[number])[] = found.filter((b) => !claimed.has(b.id));
  if (bills.length === 0) return [];

  const matchers = await loadRecurringMatchers();
  const household = loadHousehold((db as unknown as { $client: Database.Database }).$client);
  const rows = open
    .filter(({ meta }) => meta.parsed.direction === "expense")
    .map(({ index, meta: { parsed, kind } }) => ({
      index,
      amount: parsed.amount,
      date: parsed.date,
      account: accountNumber,
      text: parsed.name,
      recurringItemId: matchRecurringItem(parsed.name, parsed.amount, matchers)?.id ?? null,
      ownMoney: kind === "transfer" || ownMoneyKind({ direction: parsed.direction, account: accountNumber, description: parsed.name }, household) != null,
    }));
  const matches = new Map<number, (typeof bills)[number]>();
  for (const wanted of ["named", "near"] as const) {
    for (const row of rows) {
      if (matches.has(row.index)) continue;
      const taken = new Set([...matches.values()].map((b) => b.id));
      const bill = bills.find((b) => !taken.has(b.id) && Math.abs(b.amount - row.amount) <= 0.005 && billAnswers(b, row) === wanted);
      if (bill) matches.set(row.index, bill);
    }
  }
  return [...matches].map(([index, bill]) => ({ index, bill }));
}

function shiftDays(iso: string, days: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Build the review-screen payload for an uploaded card statement's text. `bankId` is
 * the account chosen for this card — matching stays pending until one is picked; the
 * client then re-asks by rawId (see the preview route) without re-uploading.
 */
export async function buildStatementPreview(text: string, bankId: number | null, existingRawId?: string, source?: RawImportSource): Promise<StatementPreview | null> {
  const statement = parseCardStatement(text);
  if (!statement) return null;

  const accounts = await listAccounts();
  const remembered = await rememberedBankId(statement.cardDigits, REMEMBER_KEY_PREFIX);
  const creditCards = accounts.filter((a) => a.cardType === "creditcard");
  const suggestedBankId = remembered ?? (creditCards.length === 1 ? creditCards[0].id : null);

  const rawId = existingRawId ?? cacheRawImport(text, "cardStatement", source);

  const base: StatementPreview = {
    cardStatement: true,
    rawId,
    cardDigits: statement.cardDigits,
    accountNumber: null,
    accounts,
    suggestedBankId,
    matching: "pending",
    from: statement.from,
    to: statement.to,
    periodFrom: statement.summary?.periodFrom ?? statement.from,
    cutDate: statement.summary?.cutDate ?? statement.to,
    rows: [],
    otherRecorded: [],
    warnings: [],
    total: statement.rows.length,
    newCount: statement.rows.length,
    matchedCount: 0,
  };
  if (bankId == null) {
    const hashes = buildStatementParsedRows(statement.rows, "").map((meta) => meta.parsed.hash);
    base.rows = statement.rows.map((row, index) =>
      previewRow(row, index, { matchedId: null, matchedDate: null, status: "new", hash: hashes[index] }),
    );
    return base;
  }
  return fillMatching(base, await classifyStatement(statement, bankId));
}

/**
 * Build the review-screen payload for a parsed savings statement. The parsed statement
 * is cached as JSON under its rawId (server-side only) so picking an account and
 * confirming re-run the classification without trusting anything from the client.
 */
export async function buildSavingsStatementPreview(
  statement: SavingsStatement,
  bankId: number | null,
  existingRawId?: string,
  source?: RawImportSource,
): Promise<StatementPreview> {
  const accounts = await listAccounts(statement.statementFormat === "nequi" ? statement.accountNumber : null);
  const suggestedBankId = await suggestedSavingsBankId(statement.accountNumber, accounts);
  const rawId = existingRawId ?? cacheRawImport(serializeSavingsStatement(statement), "savingsStatement", source);

  const base: StatementPreview = {
    savingsStatement: true,
    ...(statement.statementFormat ? { statementFormat: statement.statementFormat } : {}),
    rawId,
    cardDigits: null,
    accountNumber: statement.accountNumber,
    accounts,
    suggestedBankId,
    matching: "pending",
    from: statement.from,
    to: statement.to,
    periodFrom: statement.from,
    cutDate: statement.to,
    rows: [],
    otherRecorded: [],
    warnings: statement.warnings,
    total: statement.rows.length,
    newCount: statement.rows.length,
    matchedCount: 0,
  };
  if (bankId == null) {
    const kinds = await savingsRowKinds(statement, statement.accountNumber);
    const hashes = buildStatementParsedRows(statement.rows, statement.accountNumber ?? "").map((meta) => meta.parsed.hash);
    base.rows = statement.rows.map((row, index) =>
      previewRow(row, index, { matchedId: null, matchedDate: null, status: "new", kind: kinds[index], hash: hashes[index] }),
    );
    return base;
  }
  return fillMatching(base, await classifyStatement(statement, bankId));
}

function previewRow(
  row: StatementRow,
  index: number,
  extra: {
    matchedId: number | null;
    matchedDate: string | null;
    status: "matched" | "new";
    kind?: StatementRowKind;
    hash: string;
    needsConfirmation?: boolean;
  },
): StatementPreviewRow {
  return {
    index,
    date: row.date,
    name: row.name,
    hash: extra.hash,
    amount: row.amount,
    kind: extra.kind ?? row.kind,
    notes: row.notes,
    balance: row.balance ?? null,
    status: extra.status,
    matchedId: extra.matchedId,
    matchedDate: extra.matchedDate,
    ...(extra.needsConfirmation ? { needsConfirmation: true } : {}),
  };
}

/**
 * For a Nequi statement preview, check which recharge / holder-named rows match an
 * unpaired opposite-direction movement on another household account (±1 day, 1-to-1).
 * Returns row indices that match (confirmed transfer) vs remain unmatched (to confirm).
 */
async function nequiConfirmationState(
  classification: StatementClassification,
): Promise<{ paired: Set<number>; pending: Set<number> }> {
  const paired = new Set<number>();
  const pending = new Set<number>();
  const statement = classification.statement;
  if (!isSavingsStatement(statement) || statement.statementFormat !== "nequi" || !classification.accountNumber) {
    return { paired, pending };
  }
  const holderName = statement.holderName ?? null;
  const candidateRows: PairRow[] = [];
  const rowIndexByFakeId = new Map<number, number>();
  let nextFakeId = -1;
  statement.rows.forEach((row, index) => {
    const leg = { direction: row.amount < 0 ? "expense" : "income", account: classification.accountNumber, description: row.name };
    const isRecharge = isWalletRechargeFromBank(leg);
    const isHolder = isNequiHolderTransfer(row.name, holderName);
    if (!isRecharge && !isHolder) return;
    if (classification.matchMap.has(index) || classification.hashToId.has(classification.rowsMeta[index].parsed.hash)) return;
    const fakeId = nextFakeId--;
    rowIndexByFakeId.set(fakeId, index);
    candidateRows.push({
      id: fakeId,
      date: row.date,
      direction: leg.direction,
      amount: Math.abs(row.amount),
      account: classification.accountNumber,
      counterAccount: null,
      description: row.name,
      rawDescription: row.name,
    });
  });
  if (candidateRows.length === 0 || !statement.from || !statement.to) return { paired, pending };

  const otherRows = await db
    .select({
      id: transactions.id,
      date: transactions.date,
      occurredAt: transactions.occurredAt,
      direction: transactions.direction,
      amount: transactions.amount,
      account: transactions.account,
      counterAccount: transactions.counterAccount,
      description: transactions.description,
      rawDescription: transactions.rawDescription,
      isManualTransfer: transactions.isManualTransfer,
      transferType: transactions.transferType,
    })
    .from(transactions)
    .where(
      and(
        isNull(transactions.transferPairId),
        ne(transactions.account, classification.accountNumber),
        eq(transactions.notTransfer, false),
        eq(transactions.isReimbursement, false),
        eq(transactions.excludeFromReports, false),
        isNull(transactions.goalId),
        isNull(transactions.debtId),
        or(eq(transactions.manuallyCategorized, false), eq(transactions.isManualTransfer, true)),
        gte(transactions.date, shiftDays(statement.from, -2)),
        lte(transactions.date, shiftDays(statement.to, 2)),
      ),
    );
  const bankRows = await db
    .select({ accountNumber: banks.accountNumber, displayName: banks.displayName, matchNames: banks.matchNames, cardType: banks.cardType })
    .from(banks);
  const sqlite = (db as unknown as { $client: Database.Database }).$client;
  const household = loadHousehold(sqlite);
  const holderNames = holderName ? new Map([[classification.accountNumber, holderName]]) : new Map<string, string>();
  const pairs = findTransferPairs([...candidateRows, ...otherRows], bankRows, household, holderNames, {
    bancolombiaAccounts: loadBancolombiaAccounts(sqlite),
  });
  for (const [outId, inId] of pairs) {
    if (rowIndexByFakeId.has(outId)) paired.add(rowIndexByFakeId.get(outId)!);
    if (rowIndexByFakeId.has(inId)) paired.add(rowIndexByFakeId.get(inId)!);
  }
  for (const [, index] of rowIndexByFakeId) {
    if (!paired.has(index)) pending.add(index);
  }
  return { paired, pending };
}

/** Fill an already-built preview with one account's matching results. */
async function fillMatching(base: StatementPreview, classification: StatementClassification): Promise<StatementPreview> {
  const dateById = new Map(classification.candidates.map((c) => [c.id, c.date]));
  const confirmation = await nequiConfirmationState(classification);
  let newCount = 0;
  const rows = classification.statement.rows.map((row, index) => {
    const knownId = classification.hashToId.get(classification.rowsMeta[index].parsed.hash) ?? null;
    const matchedId = classification.matchMap.get(index) ?? knownId;
    const status: "matched" | "new" = matchedId != null ? "matched" : "new";
    if (status === "new") newCount++;
    const kind = confirmation.paired.has(index) ? "transfer" : classification.rowsMeta[index].kind;
    return previewRow(row, index, {
      matchedId,
      matchedDate: matchedId != null ? dateById.get(matchedId) ?? null : null,
      status,
      kind,
      hash: classification.rowsMeta[index].parsed.hash,
      needsConfirmation: confirmation.pending.has(index),
    });
  });

  // Recorded on this account inside the statement's period, claimed by nothing.
  const from = classification.statement.from;
  const to = classification.statement.to;
  const otherRecorded = from && to
    ? classification.candidates
        .filter((c) => c.date >= from && c.date <= to && !classification.claimed.has(c.id))
        .map((c) => ({ id: c.id, date: c.date, description: c.description, amount: c.amount }))
    : [];

  return {
    ...base,
    matching: "done",
    rows,
    otherRecorded,
    newCount,
    matchedCount: rows.length - newCount,
  };
}

/** The preview refreshed after the user picked an account (rawId still cached). */
export async function buildStatementPreviewForRawId(rawId: string, bankId: number): Promise<StatementPreview | null> {
  const entry = peekRawStatementEntry(rawId);
  if (!entry) return null;
  if (entry.kind === "cardStatement") {
    return buildStatementPreview(entry.text, bankId, rawId);
  }
  if (entry.kind === "savingsStatement") {
    const statement = deserializeSavingsStatement(entry.text);
    if (!statement) return null;
    return buildSavingsStatementPreview(statement, bankId, rawId);
  }
  return null;
}
