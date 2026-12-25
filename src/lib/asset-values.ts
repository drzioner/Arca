// A new value for an account kept by hand, with the history the net worth chart draws.

import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { vermogenAccounts, vermogenAccountValues, type VermogenAccount } from "@/db/schema";

/**
 * Stores `value` as of `date` and records it in the account's value history; the first
 * time, the value it replaces is recorded too (on its own date). The same value again only
 * confirms it: the date moves on. A value older than the one stored only joins the history.
 */
export async function recordAssetValue(row: VermogenAccount, value: number, date: string): Promise<void> {
  const older = row.lastUpdated != null && date < row.lastUpdated;
  if (row.value === value && !older) {
    await db.update(vermogenAccounts).set({ lastUpdated: date }).where(eq(vermogenAccounts.id, row.id));
    return;
  }
  const [known] = await db.select({ id: vermogenAccountValues.id }).from(vermogenAccountValues).where(eq(vermogenAccountValues.accountId, row.id)).limit(1);
  if (!known && row.lastUpdated && row.lastUpdated !== date) {
    await db.insert(vermogenAccountValues).values({ accountId: row.id, date: row.lastUpdated, value: row.value });
  }
  // One value per day: a second save for the same day replaces the first.
  await db.delete(vermogenAccountValues).where(and(eq(vermogenAccountValues.accountId, row.id), eq(vermogenAccountValues.date, date)));
  await db.insert(vermogenAccountValues).values({ accountId: row.id, date, value });
  if (!older) await db.update(vermogenAccounts).set({ value, lastUpdated: date }).where(eq(vermogenAccounts.id, row.id));
}
