// The one precedence of automatic "For" tags, over whatever database handle it is given,
// so the boot migration and the app share it. Precedence:
//   1. a choice made by hand, including "unassigned" (never touched here);
//   2. the linked recurring item's tag;
//   3. the last tag chosen by hand for the same merchant;
//   4. the category's default tag;
//   5. the household's default tag.
import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import * as schema from "@/db/schema";
import { isInternalTransferExpr } from "@/lib/internal-transfers";
import { DEFAULT_SPEND_TAG_KEY } from "@/lib/spend-tags-sql";

const { appSettings, categories, recurringItems, transactions, transactionSplits } = schema;

type Database = BetterSQLite3Database<typeof schema>;
/** A tag a stronger rule may still replace; null for a recurring, merchant or group tag. */
type TagSource = "default" | "category" | null;

const BACKFILL_KEY = "spend_tags_backfill_1_40_1";
const CHUNK = 500;

function chunks<T>(values: readonly T[]): T[][] {
  return Array.from({ length: Math.ceil(values.length / CHUNK) }, (_, i) => values.slice(i * CHUNK, (i + 1) * CHUNK));
}

export function readDefaultSpendTagId(database: Database): number | null {
  const row = database.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, DEFAULT_SPEND_TAG_KEY)).get();
  const id = Number(row?.value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

/** Applies the precedence to these transactions, or to all of them. Returns how many changed. */
export function applySpendTagRules(database: Database, ids: readonly number[] | null): number {
  if (ids && ids.length === 0) return 0;
  const taggable = and(
    eq(transactions.direction, "expense"),
    eq(transactions.isReimbursement, false),
    eq(transactions.spendTagManual, false),
    sql`NOT (${isInternalTransferExpr})`,
  );
  const columns = {
    id: transactions.id,
    recurringItemId: transactions.recurringItemId,
    merchantId: transactions.merchantId,
    categoryId: transactions.categoryId,
    spendTagId: transactions.spendTagId,
    spendTagSource: transactions.spendTagSource,
  };
  const rows = ids
    ? chunks([...new Set(ids)]).flatMap((part) => database.select(columns).from(transactions).where(and(inArray(transactions.id, part), taggable)).all())
    : database.select(columns).from(transactions).where(taggable).all();
  if (rows.length === 0) return 0;

  const byRecurring = new Map(
    database.select({ id: recurringItems.id, tag: recurringItems.spendTagId }).from(recurringItems).where(isNotNull(recurringItems.spendTagId)).all().map((r) => [r.id, r.tag]),
  );
  const byCategory = new Map(
    database.select({ id: categories.id, tag: categories.spendTagId }).from(categories).where(isNotNull(categories.spendTagId)).all().map((r) => [r.id, r.tag]),
  );
  // Oldest first, so the latest choice wins.
  const byMerchant = new Map(
    database
      .select({ merchantId: transactions.merchantId, tag: transactions.spendTagId })
      .from(transactions)
      .where(
        and(
          isNotNull(transactions.merchantId),
          isNotNull(transactions.spendTagId),
          eq(transactions.spendTagManual, true),
          eq(transactions.direction, "expense"),
          eq(transactions.isReimbursement, false),
          sql`NOT (${isInternalTransferExpr})`,
        ),
      )
      .orderBy(asc(sql`COALESCE(${transactions.spendTagSetAt}, ${transactions.createdAt})`), asc(transactions.date), asc(transactions.id))
      .all()
      .map((r) => [r.merchantId, r.tag]),
  );
  // A split's parts have their own categories, so the whole row's says nothing about them.
  const split = new Set(database.select({ id: transactionSplits.transactionId }).from(transactionSplits).all().map((r) => r.id));
  const fallback = readDefaultSpendTagId(database);

  const writes = new Map<string, { tag: number | null; source: TagSource; ids: number[] }>();
  for (const row of rows) {
    let tag: number | null = null;
    let source: TagSource = null;
    const recurring = row.recurringItemId != null ? byRecurring.get(row.recurringItemId) : undefined;
    if (recurring != null) tag = recurring;
    else if (row.spendTagId != null && row.spendTagSource == null) continue;
    else {
      const merchant = row.merchantId != null ? byMerchant.get(row.merchantId) : undefined;
      const category = row.categoryId != null && !split.has(row.id) ? byCategory.get(row.categoryId) : undefined;
      if (merchant != null) tag = merchant;
      else if (category != null) [tag, source] = [category, "category"];
      else if (fallback != null) [tag, source] = [fallback, "default"];
    }
    if (tag === row.spendTagId && (tag == null || source === row.spendTagSource)) continue;
    const key = `${tag}:${source}`;
    const write = writes.get(key) ?? { tag, source, ids: [] };
    write.ids.push(row.id);
    writes.set(key, write);
  }

  let changed = 0;
  database.transaction((tx) => {
    for (const write of writes.values()) {
      for (const part of chunks(write.ids)) {
        tx.update(transactions)
          .set({ spendTagId: write.tag, spendTagSource: write.source })
          .where(and(inArray(transactions.id, part), eq(transactions.spendTagManual, false)))
          .run();
        changed += part.length;
      }
    }
  });
  return changed;
}

/** One time, at boot: applies the precedence to everything recorded before it existed. */
export function runSpendTagBackfill(database: Database): void {
  if (database.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, BACKFILL_KEY)).get()) return;
  applySpendTagRules(database, null);
  database.insert(appSettings).values({ key: BACKFILL_KEY, value: "1" }).onConflictDoNothing().run();
}
