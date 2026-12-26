import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { recurringItems, spendTags, transactions, type SpendTag } from "@/db/schema";
import { isInternalTransferExpr } from "@/lib/internal-transfers";
import { normalizeSpendTagColor, SPEND_TAG_COLOR_PRESETS, type SpendTagLite } from "@/lib/spend-tag-shared";

export { normalizeSpendTagColor, SPEND_TAG_COLOR_PRESETS, type SpendTagLite };

export async function listSpendTags(): Promise<SpendTag[]> {
  return db.select().from(spendTags).orderBy(asc(spendTags.position), asc(spendTags.id));
}

export async function spendTagExists(id: number): Promise<boolean> {
  const [row] = await db.select({ id: spendTags.id }).from(spendTags).where(eq(spendTags.id, id)).limit(1);
  return !!row;
}

/**
 * Automatically assigns a "For" tag to newly created/imported expenses that don't
 * already have a tag or a manual decision (including an explicit clear by hand).
 *
 * Precedence:
 *   1. The linked recurring item's `spendTagId`.
 *   2. The last tag the user manually chose for the same merchant.
 *
 * Returns how many rows were tagged. Never sets `spendTagManual` and never overwrites
 * a row where `spendTagManual` is true or `spendTagId` is already populated.
 */
export async function autoTagSpendFor(ids: readonly number[]): Promise<number> {
  if (ids.length === 0) return 0;

  const uniqueIds = [...new Set(ids)];
  const candidates: Array<{
    id: number;
    recurringItemId: number | null;
    merchantId: number | null;
  }> = [];

  for (let i = 0; i < uniqueIds.length; i += 500) {
    const slice = uniqueIds.slice(i, i + 500);
    const rows = await db
      .select({
        id: transactions.id,
        recurringItemId: transactions.recurringItemId,
        merchantId: transactions.merchantId,
      })
      .from(transactions)
      .where(
        and(
          inArray(transactions.id, slice),
          eq(transactions.direction, "expense"),
          eq(transactions.isReimbursement, false),
          eq(transactions.spendTagManual, false),
          isNull(transactions.spendTagId),
          sql`NOT (${isInternalTransferExpr})`,
        ),
      );
    candidates.push(...rows);
  }

  if (candidates.length === 0) return 0;

  // Load recurring item tags once for all referenced recurring items.
  const recurringIds = [...new Set(candidates.map((c) => c.recurringItemId).filter((v): v is number => v != null))];
  const recurringTagById = new Map<number, number>();
  for (let i = 0; i < recurringIds.length; i += 500) {
    const slice = recurringIds.slice(i, i + 500);
    const recs = await db
      .select({ id: recurringItems.id, spendTagId: recurringItems.spendTagId })
      .from(recurringItems)
      .where(and(inArray(recurringItems.id, slice), isNotNull(recurringItems.spendTagId)));
    for (const r of recs) {
      if (r.spendTagId != null) recurringTagById.set(r.id, r.spendTagId);
    }
  }

  // Load last manual tag per referenced merchant (excluding the candidate rows themselves
  // is unnecessary because they all have spendTagManual = false).
  const merchantIds = [...new Set(candidates.map((c) => c.merchantId).filter((v): v is number => v != null))];
  const merchantTagById = new Map<number, number>();
  for (const merchantId of merchantIds) {
    const [latest] = await db
      .select({ spendTagId: transactions.spendTagId })
      .from(transactions)
      .where(
        and(
          eq(transactions.merchantId, merchantId),
          eq(transactions.direction, "expense"),
          eq(transactions.isReimbursement, false),
          sql`NOT (${isInternalTransferExpr})`,
          eq(transactions.spendTagManual, true),
          isNotNull(transactions.spendTagId),
        ),
      )
      .orderBy(
        desc(sql`COALESCE(${transactions.spendTagSetAt}, ${transactions.createdAt})`),
        desc(transactions.date),
        desc(transactions.id),
      )
      .limit(1);
    if (latest?.spendTagId != null) merchantTagById.set(merchantId, latest.spendTagId);
  }

  let tagged = 0;
  for (const row of candidates) {
    const fromRecurring = row.recurringItemId != null ? recurringTagById.get(row.recurringItemId) ?? null : null;
    const fromMerchant = row.merchantId != null ? merchantTagById.get(row.merchantId) ?? null : null;
    const chosen = fromRecurring ?? fromMerchant;
    if (chosen == null) continue;
    const updated = await db
      .update(transactions)
      .set({ spendTagId: chosen })
      .where(
        and(
          eq(transactions.id, row.id),
          eq(transactions.spendTagManual, false),
          isNull(transactions.spendTagId),
        ),
      )
      .returning({ id: transactions.id });
    if (updated.length > 0) tagged++;
  }

  return tagged;
}
