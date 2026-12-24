// The real balances of every account, stated at once as of one date (Settings › Accounts,
// "Set today's balances"). A bank account keeps it as its starting balance; an account
// kept by hand as its value, with the history of the values it had.

import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { banks, vermogenAccounts } from "@/db/schema";
import { balanceAnchor, getBankBalances } from "@/lib/account-balances";
import { ledgerBalance } from "@/lib/account-names";
import { recordAssetValue } from "@/lib/asset-values";
import { isValidISODate } from "@/lib/date-valid";
import { todayStr } from "@/lib/date-range";

export interface BalanceAccount {
  kind: "bank" | "asset";
  id: number;
  name: string;
  /** banks.cardType for a bank, vermogen_accounts.type for an account kept by hand. */
  type: string | null;
  /** A credit card: its figure is what is owed. */
  card: boolean;
  /** What Arca has now (for a card, what is owed); null while nobody set it. */
  balance: number | null;
}

export interface BalanceEntry {
  kind: "bank" | "asset";
  id: number;
  /** For a card, what is owed. */
  amount: number;
}

/** Every account a balance can be set for: the bank accounts and those kept by hand. */
export async function listBalanceAccounts(): Promise<BalanceAccount[]> {
  const [bankRows, assets] = await Promise.all([
    getBankBalances(),
    db.select().from(vermogenAccounts).where(eq(vermogenAccounts.active, true)).orderBy(asc(vermogenAccounts.name)),
  ]);
  return [
    ...bankRows.map((b) => ({
      kind: "bank" as const,
      id: b.id,
      name: b.displayName ?? b.accountNumber ?? "",
      type: b.cardType,
      card: b.cardType === "creditcard",
      balance: b.startingBalance == null ? null : ledgerBalance(b.balance, b.cardType),
    })),
    ...assets.map((a) => ({ kind: "asset" as const, id: a.id, name: a.name, type: a.type, card: false, balance: a.value === 0 && !a.lastUpdated ? null : a.value })),
  ];
}

export interface SetBalancesInput {
  date: string;
  /** Whether the movements of `date` are already in these balances. */
  includesDay: boolean;
  entries: BalanceEntry[];
}

/** The request as it must be, or null when anything in it is not. */
export function parseSetBalances(body: unknown): SetBalancesInput | null {
  if (typeof body !== "object" || body === null) return null;
  const { date, includesDay, entries } = body as Record<string, unknown>;
  if (typeof date !== "string" || !isValidISODate(date) || date > todayStr()) return null;
  if (typeof includesDay !== "boolean" || !Array.isArray(entries)) return null;
  const valid = entries.every(
    (e) => typeof e === "object" && e !== null && (e.kind === "bank" || e.kind === "asset") && Number.isInteger(e.id) && typeof e.amount === "number" && Number.isFinite(e.amount),
  );
  return valid ? { date, includesDay, entries: entries as BalanceEntry[] } : null;
}

export async function setBalances({ date, includesDay, entries }: SetBalancesInput): Promise<number> {
  let saved = 0;
  const anchor = await balanceAnchor(date, includesDay);
  for (const entry of entries) {
    const amount = Math.round(entry.amount * 100) / 100;
    if (entry.kind === "bank") {
      const [bank] = await db.select().from(banks).where(eq(banks.id, entry.id));
      if (!bank) continue;
      await db.update(banks).set({ startingBalance: ledgerBalance(amount, bank.cardType), ...anchor }).where(eq(banks.id, bank.id));
    } else {
      const [asset] = await db.select().from(vermogenAccounts).where(and(eq(vermogenAccounts.id, entry.id), eq(vermogenAccounts.active, true)));
      if (!asset) continue;
      await recordAssetValue(asset, amount, date);
    }
    saved++;
  }
  return saved;
}
