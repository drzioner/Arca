import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { appSettings, spendTags, transactions, type SpendTag } from "@/db/schema";
import { applySpendTagRules, readDefaultSpendTagId } from "@/lib/spend-tag-rules";
import { DEFAULT_SPEND_TAG_KEY } from "@/lib/spend-tags-sql";
import { normalizeSpendTagColor, SPEND_TAG_COLOR_PRESETS, type SpendTagLite } from "@/lib/spend-tag-shared";

export { normalizeSpendTagColor, SPEND_TAG_COLOR_PRESETS, type SpendTagLite };

export async function listSpendTags(): Promise<SpendTag[]> {
  return db.select().from(spendTags).orderBy(asc(spendTags.position), asc(spendTags.id));
}

export async function spendTagExists(id: number): Promise<boolean> {
  const [row] = await db.select({ id: spendTags.id }).from(spendTags).where(eq(spendTags.id, id)).limit(1);
  return !!row;
}

/** Applies the automatic tag precedence (lib/spend-tag-rules.ts) to these transactions. */
export async function autoTagSpendFor(ids: readonly number[]): Promise<number> {
  return applySpendTagRules(db, ids);
}

/** Re-applies the precedence everywhere, after a tag or a default changed. */
export async function reapplySpendTags(): Promise<number> {
  return applySpendTagRules(db, null);
}

export async function getDefaultSpendTagId(): Promise<number | null> {
  return readDefaultSpendTagId(db);
}

export async function setDefaultSpendTagId(id: number | null): Promise<void> {
  const value = id == null ? "" : String(id);
  await db.insert(appSettings).values({ key: DEFAULT_SPEND_TAG_KEY, value }).onConflictDoUpdate({ target: appSettings.key, set: { value } });
  await reapplySpendTags();
}

/**
 * A recurring item's tag changed: its linked expenses take it, unless tagged by hand.
 * Removing it sends the ones it had tagged back to the next rule.
 */
export async function applyRecurringSpendTag(itemId: number, previousTagId: number | null): Promise<void> {
  if (previousTagId != null) {
    await db
      .update(transactions)
      .set({ spendTagId: null, spendTagSource: null })
      .where(and(eq(transactions.recurringItemId, itemId), eq(transactions.spendTagManual, false), eq(transactions.spendTagId, previousTagId)));
  }
  const linked = await db.select({ id: transactions.id }).from(transactions).where(eq(transactions.recurringItemId, itemId));
  await autoTagSpendFor(linked.map((r) => r.id));
}
