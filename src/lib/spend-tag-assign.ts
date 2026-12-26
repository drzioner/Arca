// "Assign what is missing" (Insights › By person): the expenses nobody gave a person yet,
// grouped by shop or by category, tagged a whole group at a time.
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { categories, transactions, transactionSplits } from "@/db/schema";
import { loadMovements, type Movement } from "@/lib/money-flow";
import { isSpendingKind } from "@/lib/money-kind";
import { autoTagSpendFor } from "@/lib/spend-tags";
import { roundToCents } from "@/lib/transaction-splits";

export type AssignBy = "merchant" | "category";

export interface AssignGroup {
  key: string;
  /** Shop or description, or category name (null: no category). */
  name: string | null;
  icon: string | null;
  color: string | null;
  count: number;
  total: number;
  /** How many of them carry the default tag; the rest are unassigned. */
  byDefault: number;
  /** Category groups: the category's own default tag, and whether it can have one. */
  categoryId: number | null;
  categoryTagId: number | null;
}

interface Member {
  key: string;
  movement: Movement;
  name: string | null;
}

async function loadMembers(by: AssignBy): Promise<Member[]> {
  const { movements, rowById } = await loadMovements({});
  return movements
    .filter((m) => isSpendingKind(m.kind) && m.assignable)
    .map((movement) => {
      if (by === "category") {
        return { key: movement.categoryId == null ? "none" : String(movement.categoryId), movement, name: movement.categoryName };
      }
      const row = rowById.get(movement.transactionId)!;
      const name = row.merchantName ?? row.customName ?? row.description;
      return { key: row.merchantId != null ? `m:${row.merchantId}` : `d:${name.trim().toLowerCase()}`, movement, name };
    });
}

/** Every group still to assign, over all months, largest first. */
export async function loadAssignGroups(by: AssignBy): Promise<AssignGroup[]> {
  const members = await loadMembers(by);
  const categoryRows = await db.select({ id: categories.id, spendTagId: categories.spendTagId }).from(categories);
  const categoryTag = new Map(categoryRows.map((c) => [c.id, c.spendTagId]));
  const groups = new Map<string, AssignGroup>();
  for (const { key, movement, name } of members) {
    const categoryId = by === "category" ? movement.categoryId : null;
    const group = groups.get(key) ?? {
      key,
      name,
      icon: by === "category" ? movement.categoryIcon : null,
      color: by === "category" ? movement.categoryColor : null,
      count: 0,
      total: 0,
      byDefault: 0,
      categoryId,
      categoryTagId: categoryId != null ? (categoryTag.get(categoryId) ?? null) : null,
    };
    group.count += 1;
    group.total = roundToCents(group.total + movement.amount);
    if (movement.spendTagId != null) group.byDefault += 1;
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => b.total - a.total);
}

interface PreviousTag {
  id: number;
  tagId: number | null;
  source: string | null;
  manual: boolean;
  setAt: string | null;
}

export interface AssignUndo {
  tagId: number;
  transactions: PreviousTag[];
  splits: number[];
  category: { id: number; previousTagId: number | null } | null;
}

/**
 * Tags one group. A shop choice counts as made by hand, so later expenses of that shop
 * take it too. A category choice is not remembered per shop; with `remember` it becomes
 * the category's default tag.
 */
export async function assignSpendGroup(input: { by: AssignBy; key: string; tagId: number; remember: boolean }): Promise<{ count: number; undo: AssignUndo }> {
  const members = (await loadMembers(input.by)).filter((m) => m.key === input.key);
  const rowIds = [...new Set(members.filter((m) => m.movement.splitId == null).map((m) => m.movement.transactionId))];
  const splitIds = members.flatMap((m) => (m.movement.splitId == null ? [] : [m.movement.splitId]));
  const manual = input.by === "merchant";
  const setAt = new Date().toISOString();

  const undo: AssignUndo = { tagId: input.tagId, transactions: [], splits: splitIds, category: null };
  db.transaction((tx) => {
    for (const id of rowIds) {
      const previous = tx
        .select({
          id: transactions.id,
          tagId: transactions.spendTagId,
          source: transactions.spendTagSource,
          manual: transactions.spendTagManual,
          setAt: transactions.spendTagSetAt,
        })
        .from(transactions)
        .where(eq(transactions.id, id))
        .get();
      if (!previous) continue;
      undo.transactions.push(previous);
      tx.update(transactions)
        .set({ spendTagId: input.tagId, spendTagSource: null, spendTagManual: manual, spendTagSetAt: manual ? setAt : null })
        .where(eq(transactions.id, id))
        .run();
    }
    if (splitIds.length > 0) tx.update(transactionSplits).set({ spendTagId: input.tagId }).where(inArray(transactionSplits.id, splitIds)).run();
  });

  const categoryId = input.by === "category" && input.remember && input.key !== "none" ? Number(input.key) : null;
  if (categoryId != null) {
    const [category] = await db.select({ spendTagId: categories.spendTagId }).from(categories).where(eq(categories.id, categoryId));
    if (category) {
      undo.category = { id: categoryId, previousTagId: category.spendTagId };
      await setCategorySpendTag(categoryId, input.tagId);
    }
  }
  return { count: members.length, undo };
}

/** Sets a category's default tag and applies the precedence to its expenses. */
export async function setCategorySpendTag(categoryId: number, tagId: number | null): Promise<void> {
  await db.update(categories).set({ spendTagId: tagId }).where(eq(categories.id, categoryId));
  const filed = await db.select({ id: transactions.id }).from(transactions).where(eq(transactions.categoryId, categoryId));
  await autoTagSpendFor(filed.map((r) => r.id));
}

/** Restores what assignSpendGroup changed, leaving alone anything retagged since. */
export async function undoSpendAssignment(undo: AssignUndo): Promise<void> {
  db.transaction((tx) => {
    for (const p of undo.transactions) {
      tx.update(transactions)
        .set({ spendTagId: p.tagId, spendTagSource: p.source, spendTagManual: p.manual, spendTagSetAt: p.setAt })
        .where(and(eq(transactions.id, p.id), eq(transactions.spendTagId, undo.tagId)))
        .run();
    }
    if (undo.splits.length > 0) {
      tx.update(transactionSplits)
        .set({ spendTagId: null })
        .where(and(inArray(transactionSplits.id, undo.splits), eq(transactionSplits.spendTagId, undo.tagId)))
        .run();
    }
  });
  if (undo.category) await setCategorySpendTag(undo.category.id, undo.category.previousTagId);
}

const isId = (value: unknown): value is number => Number.isInteger(value) && (value as number) > 0;
const isIdOrNull = (value: unknown): value is number | null => value === null || isId(value);
const isTextOrNull = (value: unknown): value is string | null => value === null || typeof value === "string";

/** The undo a client sends back, or null when it isn't one. */
export function parseAssignUndo(value: unknown): AssignUndo | null {
  const undo = value as AssignUndo | null | undefined;
  if (!undo || !isId(undo.tagId) || !Array.isArray(undo.transactions) || !Array.isArray(undo.splits) || !undo.splits.every(isId)) return null;
  const rowsOk = undo.transactions.every(
    (p) => isId(p?.id) && isIdOrNull(p.tagId) && isTextOrNull(p.source) && typeof p.manual === "boolean" && isTextOrNull(p.setAt),
  );
  const categoryOk = undo.category === null || (isId(undo.category?.id) && isIdOrNull(undo.category.previousTagId));
  return rowsOk && categoryOk ? undo : null;
}
