import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { budgetTargets, categories, categoryRules, recurringItems, transactions, transactionSplits } from "@/db/schema";
import { asc, eq, inArray } from "drizzle-orm";
import { requireAuth } from "@/lib/auth";
import { toBudgetPart } from "@/lib/budget-parts";
import { findNameConflict, type NameConflict, type NameConflictResponse } from "@/lib/category-name-conflict";
import { recordActivity, snapshotDelete, type ReferencingEdge } from "@/lib/activity-log";
import { categoryDeletedEntry } from "@/lib/activity-log-entries";
import { recalculateAllIncomeFundsMonths } from "@/lib/funding-month";
import { isMonthClosedError } from "@/lib/month-closed";
import { monthClosedResponse } from "@/lib/month-closed-response";
import { setCategorySpendTag } from "@/lib/spend-tag-assign";
import { reapplySpendTags, spendTagExists } from "@/lib/spend-tags";

// What DELETE removes or clears by hand (older databases may lack the cascading keys),
// so the change log's snapshot matches it whatever the database's foreign keys say.
// Transactions and recurring items are money that happened or will happen: they stay,
// without a category, even though the foreign key on them cascades.
const CATEGORY_DELETE_EDGES: ReferencingEdge[] = [
  { table: "category_rules", column: "category_id", onDelete: "CASCADE" },
  { table: "budget_targets", column: "category_id", onDelete: "CASCADE" },
  { table: "recurring_items", column: "category_id", onDelete: "SET NULL" },
  { table: "transactions", column: "category_id", onDelete: "SET NULL" },
  { table: "transaction_splits", column: "category_id", onDelete: "SET NULL" },
];

export async function GET() {
  const denied = await requireAuth();
  if (denied) return denied;

  const rows = await db.select().from(categories).orderBy(asc(categories.name));
  return NextResponse.json(rows);
}

// Two levels (src/lib/category-groups-migration.ts): groups are top level and hold
// categories; every category sits in a group. A category's colour and kind (spending,
// income, savings) come from its group.

const KINDS = new Set(["", "income", "savings"]);

async function findGroup(groupId: unknown) {
  if (typeof groupId !== "number") return null;
  const [group] = await db.select().from(categories).where(eq(categories.id, groupId));
  return group?.isGroup ? group : null;
}

/** A 409 when a name is already taken in that kind (see findNameConflict), checked
 *  before the insert/update so the unique index never turns it into a 500. */
async function nameTaken(name: string, kind: string, excludeIds: number[] = []): Promise<NextResponse | null> {
  const rows = (await db.select().from(categories)).filter((r) => !excludeIds.includes(r.id));
  return conflictResponse(findNameConflict(rows, { name, kind }));
}

function conflictResponse(conflict: NameConflict | null) {
  if (!conflict) return null;
  const body: NameConflictResponse = { error: "exists", ...conflict };
  return NextResponse.json(body, { status: 409 });
}

/** Only the fields a caller may set; isDefault and isGroup are never taken from a body. */
function editable(body: Record<string, unknown>) {
  const out: Partial<typeof categories.$inferInsert> = {};
  if (typeof body.name === "string") out.name = body.name.trim();
  if ("budgetType" in body) out.budgetType = toBudgetPart(body.budgetType) ?? null;
  if ("icon" in body) out.icon = (body.icon as string | null) ?? null;
  if ("color" in body) out.color = (body.color as string | null) ?? null;
  if (typeof body.group === "string" && KINDS.has(body.group)) out.group = body.group;
  if (typeof body.excludeFromSpendingRow === "boolean") out.excludeFromSpendingRow = body.excludeFromSpendingRow;
  return out;
}

/** A 400 when the body names a budget part that doesn't exist. */
function badBudgetType(body: Record<string, unknown>) {
  if (toBudgetPart(body.budgetType) !== undefined) return null;
  return NextResponse.json({ error: "Unknown budget type" }, { status: 400 });
}

export async function POST(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;

  const body = await req.json();
  const bad = badBudgetType(body);
  if (bad) return bad;
  const data = editable(body);
  if (!data.name) return NextResponse.json({ error: "A name is required" }, { status: 400 });

  // A new group.
  if (body.isGroup === true) {
    const taken = await nameTaken(data.name, data.group ?? "");
    if (taken) return taken;
    const [row] = await db.insert(categories).values({ ...data, name: data.name, group: data.group ?? "", isGroup: true, parentCategoryId: null, isDefault: false }).returning();
    return NextResponse.json(row, { status: 201 });
  }

  // A new category, always inside a group: it takes the group's colour and, unless
  // given one, its kind.
  const group = await findGroup(body.parentCategoryId);
  if (!group) return NextResponse.json({ error: "Pick the group this category belongs to" }, { status: 400 });
  const taken = await nameTaken(data.name, data.group ?? group.group);
  if (taken) return taken;
  const [row] = await db
    .insert(categories)
    .values({ ...data, name: data.name, group: data.group ?? group.group, color: group.color, parentCategoryId: group.id, isGroup: false, isDefault: false })
    .returning();
  return NextResponse.json(row, { status: 201 });
}

export async function PATCH(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;

  const body = await req.json();
  const bad = badBudgetType(body);
  if (bad) return bad;
  // Bulk update: { ids: number[], ...data } — plain fields only (e.g. hiding categories
  // from the spending row); moving between groups goes one at a time.
  if (Array.isArray(body.ids)) {
    const data = editable(body);
    delete data.color;
    delete data.group;
    await db.update(categories).set(data).where(inArray(categories.id, body.ids));
    return NextResponse.json({ updated: body.ids.length });
  }

  const [current] = await db.select().from(categories).where(eq(categories.id, body.id));
  if (!current) return NextResponse.json({ error: "Category not found" }, { status: 404 });
  const data = editable(body);

  // The category's default "For" tag (groups have none).
  if ("spendTagId" in body && !current.isGroup) {
    const tagId = body.spendTagId;
    if (tagId !== null && !(Number.isInteger(tagId) && (await spendTagExists(tagId)))) {
      return NextResponse.json({ error: "Unknown spend tag" }, { status: 400 });
    }
    data.spendTagId = tagId;
  }

  if (data.name === "") return NextResponse.json({ error: "A name is required" }, { status: 400 });

  if (current.isGroup) {
    // The group's name, and its categories' names when its kind changes, must be free
    // in the (new) kind.
    const kind = data.group ?? current.group;
    if (data.name !== undefined || kind !== current.group) {
      const all = await db.select().from(categories);
      const children = all.filter((r) => r.parentCategoryId === current.id);
      const others = all.filter((r) => r.id !== current.id && r.parentCategoryId !== current.id);
      const conflict =
        findNameConflict(others, { name: data.name ?? current.name, kind }) ??
        (kind !== current.group ? children.map((c) => findNameConflict(others, { name: c.name, kind })).find(Boolean) ?? null : null);
      const taken = conflictResponse(conflict);
      if (taken) return taken;
    }
    // A group's colour and kind are its categories' too.
    const row = db.transaction((tx) => {
      const [updated] = tx.update(categories).set(data).where(eq(categories.id, current.id)).returning().all();
      const forChildren: Partial<typeof categories.$inferInsert> = {};
      if ("color" in data) forChildren.color = data.color;
      if ("group" in data) forChildren.group = data.group;
      if (Object.keys(forChildren).length > 0) tx.update(categories).set(forChildren).where(eq(categories.parentCategoryId, current.id)).run();
      return updated;
    });
    return NextResponse.json(row);
  }

  // A category: its colour always follows its group; moving it adopts the new group's.
  delete data.color;
  const groupId = "parentCategoryId" in body ? body.parentCategoryId : current.parentCategoryId;
  const group = await findGroup(groupId);
  if (!group) return NextResponse.json({ error: "Pick the group this category belongs to" }, { status: 400 });
  const moved = group.id !== current.parentCategoryId;
  const kind = data.group ?? (moved ? group.group : current.group);
  if (data.name !== undefined || kind !== current.group) {
    const taken = await nameTaken(data.name ?? current.name, kind, [current.id]);
    if (taken) return taken;
  }
  const [row] = await db
    .update(categories)
    .set({ ...data, parentCategoryId: group.id, color: group.color, ...(moved && !("group" in data) ? { group: group.group } : {}) })
    .where(eq(categories.id, current.id))
    .returning();
  if (data.spendTagId !== undefined) await setCategorySpendTag(current.id, data.spendTagId);
  return NextResponse.json(row);
}

export async function DELETE(req: NextRequest) {
  try {
    return await handleDelete(req);
  } catch (error) {
    if (isMonthClosedError(error)) return monthClosedResponse();
    throw error;
  }
}

async function handleDelete(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;

  const { id } = await req.json();

  // A group can only go once it's empty: its categories move or go first.
  const [child] = await db.select({ id: categories.id }).from(categories).where(eq(categories.parentCategoryId, id));
  if (child) return NextResponse.json({ error: "Move or delete this group's categories first" }, { status: 400 });

  // Default categories are user-owned once seeded (src/lib/config-sync.ts), so they
  // can be deleted like any other. Removing one does not resurrect it unless
  // src/config/categories.ts itself changes (which re-runs the seed).

  // Existing databases may not have cascading foreign keys on every
  // category reference yet, so remove dependent rows explicitly first.
  // Everything the delete removes or clears, so the change log can put it back.
  const snapshot = db.transaction((tx) => {
    const taken = snapshotDelete("categories", [id], CATEGORY_DELETE_EDGES);
    tx.delete(categoryRules).where(eq(categoryRules.categoryId, id)).run();
    tx.delete(budgetTargets).where(eq(budgetTargets.categoryId, id)).run();
    tx.update(recurringItems).set({ categoryId: null }).where(eq(recurringItems.categoryId, id)).run();
    tx.update(transactionSplits).set({ categoryId: null }).where(eq(transactionSplits.categoryId, id)).run();
    tx.update(transactions).set({ categoryId: null }).where(eq(transactions.categoryId, id)).run();
    tx.delete(categories).where(eq(categories.id, id)).run();
    return taken;
  });
  await recordActivity(categoryDeletedEntry(snapshot));
  // Income rows that lost the category count by their real date again
  // (lib/funding-month.ts): the one recalculation runs after the delete.
  await recalculateAllIncomeFundsMonths();
  // Expenses that had this category's default tag fall back to the next rule.
  await reapplySpendTags();

  return NextResponse.json({ ok: true });
}
