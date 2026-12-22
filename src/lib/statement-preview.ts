// What a card statement upload would do, without writing anything: which movements
// are already recorded on the chosen account (matched — one-to-one on amount and a
// date within 2 days), which are new, and which transactions that account has in the
// statement's period that the statement doesn't show. Shared by the preview route
// (which never writes) and the confirm import (which re-runs the classification
// server-side instead of trusting the client) — see src/lib/card-statement-import.ts.
//
// The parsing and matching itself is pure: src/lib/card-statement.ts.

import { and, eq, gte, inArray, lte } from "drizzle-orm";
import { db } from "@/db";
import { appSettings, banks, transactions } from "@/db/schema";
import {
  buildStatementParsedRows,
  matchStatementRows,
  parseCardStatement,
  type CardStatement,
  type StatementMatchCandidate,
  type StatementParsedRow,
  type StatementRow,
  type StatementRowKind,
} from "@/lib/card-statement";
import { cacheRawImport, peekRawStatement } from "@/lib/import-raw-cache";
import { normalizeAccountNumber } from "@/lib/internal-transfers";

export interface StatementPreviewAccount {
  id: number;
  label: string;
  cardType: string | null;
}

export interface StatementPreviewRow {
  index: number;
  date: string;
  name: string;
  /** Signed: negative = abono (money in), positive = cargo. */
  amount: number;
  kind: StatementRowKind;
  /** "Cuota 2/24 · Interés 2,1234 % mensual · 30,4567 % anual", as on the statement. */
  notes: string | null;
  status: "matched" | "new";
  /** The transaction already recorded for this row, when one was found. */
  matchedId: number | null;
  /** Its date, so the review screen can show which one it matched. */
  matchedDate: string | null;
}

export interface StatementRecordedRow {
  id: number;
  date: string;
  description: string;
  amount: number;
}

export interface StatementPreview {
  cardStatement: true;
  rawId: string;
  cardDigits: string | null;
  accounts: StatementPreviewAccount[];
  /** The remembered account for this card, else the single credit card, else null. */
  suggestedBankId: number | null;
  /** Matching only runs once an account is chosen. */
  matching: "pending" | "done";
  from: string | null;
  to: string | null;
  rows: StatementPreviewRow[];
  /** Recorded on the account in this period but not in the statement. */
  otherRecorded: StatementRecordedRow[];
  total: number;
  newCount: number;
  matchedCount: number;
}

/** appSettings keeps the last account a card's statements were filed under. */
const REMEMBER_KEY_PREFIX = "card_statement_account:";

async function rememberedBankId(cardDigits: string | null): Promise<number | null> {
  if (!cardDigits) return null;
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, REMEMBER_KEY_PREFIX + cardDigits)).limit(1);
  const id = Number(row?.value);
  if (!Number.isInteger(id)) return null;
  const [bank] = await db.select({ id: banks.id }).from(banks).where(eq(banks.id, id)).limit(1);
  return bank?.id ?? null;
}

/** Save the account a card's statements go to, so next month needs no picking. */
export async function rememberCardAccount(cardDigits: string | null, bankId: number): Promise<void> {
  if (!cardDigits) return;
  await db
    .insert(appSettings)
    .values({ key: REMEMBER_KEY_PREFIX + cardDigits, value: String(bankId) })
    .onConflictDoUpdate({ target: appSettings.key, set: { value: String(bankId) } });
}

async function listAccounts(): Promise<StatementPreviewAccount[]> {
  const rows = await db.select().from(banks).orderBy(banks.displayName);
  return rows.map((b) => ({
    id: b.id,
    label: b.displayName?.trim() || b.accountNumber || String(b.id),
    cardType: b.cardType,
  }));
}

/**
 * The full statement classification against one account: the one-to-one amount/date
 * matches (row index → id), the rows a previous import of this same file already
 * wrote (import hash → id), and the transactions recorded on the account in the
 * statement's period that nothing in it claims.
 */
export interface StatementClassification {
  statement: CardStatement;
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

export async function classifyStatement(statement: CardStatement, bankId: number): Promise<StatementClassification> {
  const [bank] = await db.select().from(banks).where(eq(banks.id, bankId)).limit(1);
  const accountNumber = normalizeAccountNumber(bank?.accountNumber ?? null);

  // Built once, aligned with statement.rows: the hash of the row at index i is
  // rowsMeta[i].parsed.hash everywhere (preview and confirm must agree).
  const rowsMeta = buildStatementParsedRows(statement.rows, accountNumber ?? "");
  const hashes = [...new Set(rowsMeta.map((r) => r.parsed.hash))];
  const hashToId = new Map<string, number>();
  for (let i = 0; i < hashes.length; i += 500) {
    const found = await db
      .select({ id: transactions.id, hash: transactions.importHash })
      .from(transactions)
      .where(inArray(transactions.importHash, hashes.slice(i, i + 500)));
    for (const f of found) if (f.hash) hashToId.set(f.hash, f.id);
  }

  // A statement's rows spread over at most a few weeks; ±2 days around both ends
  // covers every date the matcher will look at.
  let candidates: (StatementMatchCandidate & { description: string })[] = [];
  if (accountNumber && statement.from && statement.to) {
    const found = await db
      .select({
        id: transactions.id,
        date: transactions.date,
        direction: transactions.direction,
        amount: transactions.amount,
        description: transactions.description,
      })
      .from(transactions)
      .where(
        and(
          eq(transactions.account, accountNumber),
          gte(transactions.date, shiftDays(statement.from, -2)),
          lte(transactions.date, shiftDays(statement.to, 2)),
        ),
      );
    candidates = found.map((f) => ({
      id: f.id,
      date: f.date,
      direction: (f.direction === "income" ? "income" : "expense") as StatementMatchCandidate["direction"],
      amount: f.amount,
      description: f.description,
    }));
  }

  const matchMap = matchStatementRows(statement.rows, candidates);

  const claimed = new Set<number>();
  for (const id of matchMap.values()) claimed.add(id);
  rowsMeta.forEach((meta) => {
    const existing = hashToId.get(meta.parsed.hash);
    if (existing != null) claimed.add(existing);
  });

  return { statement, accountNumber, rowsMeta, matchMap, hashToId, candidates, claimed };
}

function shiftDays(iso: string, days: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Build the review-screen payload for an uploaded statement's text. `bankId` is the
 * account chosen for this card — matching stays pending until one is picked; the
 * client then re-asks by rawId (see the preview route) without re-uploading.
 */
export async function buildStatementPreview(text: string, bankId: number | null, existingRawId?: string): Promise<StatementPreview | null> {
  const statement = parseCardStatement(text);
  if (!statement) return null;

  const accounts = await listAccounts();
  const remembered = await rememberedBankId(statement.cardDigits);
  const creditCards = accounts.filter((a) => a.cardType === "creditcard");
  const suggestedBankId = remembered ?? (creditCards.length === 1 ? creditCards[0].id : null);

  const rawId = existingRawId ?? cacheRawImport(text, "cardStatement");

  const base: StatementPreview = {
    cardStatement: true,
    rawId,
    cardDigits: statement.cardDigits,
    accounts,
    suggestedBankId,
    matching: "pending",
    from: statement.from,
    to: statement.to,
    rows: [],
    otherRecorded: [],
    total: statement.rows.length,
    newCount: statement.rows.length,
    matchedCount: 0,
  };
  if (bankId == null) {
    base.rows = statement.rows.map((row, index) =>
      previewRow(row, index, { matchedId: null, matchedDate: null, status: "new" }),
    );
    return base;
  }
  return fillMatching(base, await classifyStatement(statement, bankId));
}

function previewRow(
  row: StatementRow,
  index: number,
  extra: { matchedId: number | null; matchedDate: string | null; status: "matched" | "new" },
): StatementPreviewRow {
  return {
    index,
    date: row.date,
    name: row.name,
    amount: row.amount,
    kind: row.kind,
    notes: row.notes,
    status: extra.status,
    matchedId: extra.matchedId,
    matchedDate: extra.matchedDate,
  };
}

/** Fill an already-built preview with one account's matching results. */
async function fillMatching(base: StatementPreview, classification: StatementClassification): Promise<StatementPreview> {
  const dateById = new Map(classification.candidates.map((c) => [c.id, c.date]));
  let newCount = 0;
  const rows = classification.statement.rows.map((row, index) => {
    const knownId = classification.hashToId.get(classification.rowsMeta[index].parsed.hash) ?? null;
    const matchedId = classification.matchMap.get(index) ?? knownId;
    const status: "matched" | "new" = matchedId != null ? "matched" : "new";
    if (status === "new") newCount++;
    return previewRow(row, index, {
      matchedId,
      matchedDate: matchedId != null ? dateById.get(matchedId) ?? null : null,
      status,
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
  const text = peekRawStatement(rawId);
  if (!text) return null;
  return buildStatementPreview(text, bankId, rawId);
}
