// The one precedence of automatic "For" tags, over whatever database handle it is given,
// so the boot migration and the app share it. Precedence:
//   1. a choice made by hand, including "unassigned" (never touched here);
//   2. the linked recurring item's tag;
//   3. the last tag chosen by hand for the same merchant;
//   4. the tag of the recurring item that other charges of the same merchant belong to
//      (a charge whose amount fell outside the item's range is not linked);
//   5. the category's default tag;
//   6. the one tag the category's name mentions ("Pocket money Anna");
//   7. the household's default tag.
import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import * as schema from "@/db/schema";
import { isInternalTransferExpr } from "@/lib/internal-transfers";
import { DEFAULT_SPEND_TAG_KEY } from "@/lib/spend-tags-sql";

const { appSettings, categories, recurringItems, spendTags, transactions, transactionSplits } = schema;

type Database = BetterSQLite3Database<typeof schema>;
/** A tag a stronger rule may still replace; null for a recurring, merchant or group tag. */
type TagSource = "default" | "category" | null;

const BACKFILL_KEY = "spend_tags_backfill_1_41_1";
const CHUNK = 500;

function chunks<T>(values: readonly T[]): T[][] {
  return Array.from({ length: Math.ceil(values.length / CHUNK) }, (_, i) => values.slice(i * CHUNK, (i + 1) * CHUNK));
}

export function readDefaultSpendTagId(database: Database): number | null {
  const row = database.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, DEFAULT_SPEND_TAG_KEY)).get();
  const id = Number(row?.value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

const words = (text: string) => ` ${text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(" ")} `;

/** Categories whose name mentions exactly one tag, as whole words. */
function tagsByCategoryName(database: Database): Map<number, number> {
  const tags = database.select({ id: spendTags.id, name: spendTags.name }).from(spendTags).all()
    .map((t) => ({ id: t.id, name: words(t.name) }))
    .filter((t) => t.name.trim().length >= 3);
  const result = new Map<number, number>();
  for (const category of database.select({ id: categories.id, name: categories.name }).from(categories).all()) {
    const name = words(category.name);
    const found = tags.filter((t) => name.includes(t.name));
    if (found.length === 1) result.set(category.id, found[0].id);
  }
  return result;
}

/** Merchants whose charges linked to recurring items all point to the same tag. */
function tagsByRecurringMerchant(database: Database, byRecurring: ReadonlyMap<number, number | null>): Map<number, number> {
  const seen = new Map<number, Set<number | null>>();
  const linked = database.select({ merchantId: transactions.merchantId, itemId: transactions.recurringItemId }).from(transactions)
    .where(and(isNotNull(transactions.merchantId), isNotNull(transactions.recurringItemId), eq(transactions.direction, "expense"), sql`NOT (${isInternalTransferExpr})`))
    .all();
  for (const row of linked) {
    const tags = seen.get(row.merchantId!) ?? new Set<number | null>();
    tags.add(byRecurring.get(row.itemId!) ?? null);
    seen.set(row.merchantId!, tags);
  }
  const result = new Map<number, number>();
  for (const [merchantId, tags] of seen) {
    const [only] = tags;
    if (tags.size === 1 && only != null) result.set(merchantId, only);
  }
  return result;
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
  const byItsMerchant = tagsByRecurringMerchant(database, byRecurring);
  const byName = tagsByCategoryName(database);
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
      const itsMerchant = row.merchantId != null ? byItsMerchant.get(row.merchantId) : undefined;
      const categoryId = row.categoryId != null && !split.has(row.id) ? row.categoryId : null;
      const category = categoryId != null ? byCategory.get(categoryId) : undefined;
      const named = categoryId != null ? byName.get(categoryId) : undefined;
      // "category" marks the three inferred rules: a stronger one may replace them later.
      if (merchant != null) tag = merchant;
      else if (itsMerchant != null) [tag, source] = [itsMerchant, "category"];
      else if (category != null) [tag, source] = [category, "category"];
      else if (named != null) [tag, source] = [named, "category"];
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
