// Saves the original of a confirmed import (lib/statement-files.ts) from what the upload
// left in the raw cache: the file's account, the period its rows cover, and how many
// movements the import just added. Called only after a successful confirmation, so a
// preview that was never imported writes nothing.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { banks } from "@/db/schema";
import { parseCardStatement } from "@/lib/card-statement";
import { deserializeSavingsStatement } from "@/lib/savings-statement";
import { peekRawSource, peekRawStatementEntry } from "@/lib/import-raw-cache";
import { normalizeAccountNumber } from "@/lib/internal-transfers";
import { periodOfRows, singleAccountOfRows, saveStatementOriginal } from "@/lib/statement-files";
import type { ParsedRow } from "@/lib/bank-parsers";

async function bankIdForAccount(account: string | null): Promise<number | null> {
  if (!account) return null;
  const rows = await db.select({ id: banks.id, accountNumber: banks.accountNumber }).from(banks);
  return rows.find((row) => normalizeAccountNumber(row.accountNumber) === account)?.id ?? null;
}

/** Account and period of a parsed CSV-shaped import, resolved against known banks. */
export async function originMetadataForRows(rows: Pick<ParsedRow, "date" | "account">[]): Promise<{
  account: string | null;
  bankId: number | null;
  periodFrom: string | null;
  periodTo: string | null;
}> {
  const account = singleAccountOfRows(rows);
  const period = periodOfRows(rows);
  return { account, bankId: await bankIdForAccount(account), periodFrom: period.from, periodTo: period.to };
}

/** Saves the original of a confirmed CSV/mapped import from its cached upload. */
export async function saveRowsOriginal(input: {
  userId: number | null;
  rawId: string;
  rows: Pick<ParsedRow, "date" | "account">[];
  addedCount: number;
}): Promise<number | null> {
  const source = peekRawSource(input.rawId);
  if (!source) return null;
  const meta = await originMetadataForRows(input.rows);
  const saved = await saveStatementOriginal({
    userId: input.userId,
    bytes: source.bytes,
    originalName: source.name,
    mimeType: source.mimeType,
    bankId: meta.bankId,
    account: meta.account,
    periodFrom: meta.periodFrom,
    periodTo: meta.periodTo,
    addedCount: input.addedCount,
  });
  return saved?.id ?? null;
}

/** The period a cached card or savings statement covers. */
export function statementEntryPeriod(entry: { kind: "cardStatement" | "savingsStatement"; text: string }): {
  from: string | null;
  to: string | null;
} {
  try {
    if (entry.kind === "cardStatement") {
      const statement = parseCardStatement(entry.text);
      if (!statement) return { from: null, to: null };
      return { from: statement.summary?.periodFrom ?? statement.from ?? null, to: statement.summary?.cutDate ?? statement.to ?? null };
    }
    const statement = deserializeSavingsStatement(entry.text);
    return { from: statement?.from ?? null, to: statement?.to ?? null };
  } catch {
    return { from: null, to: null };
  }
}

/** Saves the original of a confirmed card/savings statement under the chosen account. */
export async function saveStatementOriginalForRaw(input: {
  userId: number | null;
  rawId: string;
  bankId: number;
  addedCount: number;
}): Promise<number | null> {
  const source = peekRawSource(input.rawId);
  const entry = peekRawStatementEntry(input.rawId);
  if (!source || !entry) return null;
  const [bank] = await db.select({ accountNumber: banks.accountNumber }).from(banks).where(eq(banks.id, input.bankId));
  const period = statementEntryPeriod(entry);
  const saved = await saveStatementOriginal({
    userId: input.userId,
    bytes: source.bytes,
    originalName: source.name,
    mimeType: source.mimeType,
    bankId: input.bankId,
    account: normalizeAccountNumber(bank?.accountNumber ?? null),
    periodFrom: period.from,
    periodTo: period.to,
    addedCount: input.addedCount,
  });
  return saved?.id ?? null;
}

/** Saves the original of a one-shot import (/api/import), which carries the file itself. */
export async function saveFileOriginal(input: {
  userId: number | null;
  bytes: Uint8Array;
  originalName: string;
  mimeType: string;
  rows: Pick<ParsedRow, "date" | "account">[];
  addedCount: number;
}): Promise<number | null> {
  const meta = await originMetadataForRows(input.rows);
  const saved = await saveStatementOriginal({
    userId: input.userId,
    bytes: input.bytes,
    originalName: input.originalName,
    mimeType: input.mimeType,
    bankId: meta.bankId,
    account: meta.account,
    periodFrom: meta.periodFrom,
    periodTo: meta.periodTo,
    addedCount: input.addedCount,
  });
  return saved?.id ?? null;
}
