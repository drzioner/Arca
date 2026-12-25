"use server";

import { revalidatePath } from "next/cache";
import { and, eq, inArray, notInArray } from "drizzle-orm";
import { db } from "@/db";
import { appSettings, budgetTargets, categories } from "@/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { recordActivity } from "@/lib/activity-log";
import { budgetTargetsEditedEntry, type DbRow } from "@/lib/activity-log-entries";
import { BUDGET_PARTS } from "@/lib/budget-parts";
import type { BudgetRecurringMode, OverdraftMode, SharedCostMode } from "@/lib/app-settings";

// Saves the "how recurring bills count toward budgets" setting. Uses a server action
// (not the generic /api/settings + router.refresh path) so it can revalidatePath the
// server-side cache — router.refresh() only clears the client cache, which left the
// dashboard's "Spending by category" row showing stale numbers until a full reload.
export async function setBudgetRecurringModeAction(
  mode: BudgetRecurringMode,
): Promise<{ error?: string }> {
  const user = await getCurrentUser();
  if (!user) return { error: "Not signed in." };

  await db
    .insert(appSettings)
    .values({ key: "budget_recurring_mode", value: mode })
    .onConflictDoUpdate({ target: appSettings.key, set: { value: mode } });

  revalidatePath("/", "layout");
  return {};
}

// Saves the "show shared bills gross or as my share" setting. Same server-action reason
// as above: every spend surface reads it server-side, so the cache must be revalidated.
export async function setSharedCostModeAction(
  mode: SharedCostMode,
): Promise<{ error?: string }> {
  const user = await getCurrentUser();
  if (!user) return { error: "Not signed in." };

  await db
    .insert(appSettings)
    .values({ key: "shared_cost_mode", value: mode })
    .onConflictDoUpdate({ target: appSettings.key, set: { value: mode } });

  revalidatePath("/", "layout");
  return {};
}

// Saves whether unused overdraft room counts as spendable money (see getOverdraftMode).
// The forecast and Home's accounts card read it server-side, hence revalidatePath.
export async function setOverdraftModeAction(
  mode: OverdraftMode,
): Promise<{ error?: string }> {
  const user = await getCurrentUser();
  if (!user) return { error: "Not signed in." };

  await db
    .insert(appSettings)
    .values({ key: "overdraft_mode", value: mode })
    .onConflictDoUpdate({ target: appSettings.key, set: { value: mode } });

  revalidatePath("/", "layout");
  return {};
}

/**
 * Save every default category budget at once (Plan › Budget's edit-all dialog). Uses the
 * same budget_targets storage (year 0, month 0) as the single-category editor, requires a
 * signed-in user, and records the change in the activity log so Settings can undo it.
 * Closed months lock movements, not budget defaults; a month lock error is still returned
 * as month_closed in case a trigger ever covers the table.
 */
export async function saveAllCategoryBudgetsAction(
  targets: { categoryId: number; amount: number }[],
): Promise<{ error?: "signedOut" | "invalid" | "month_closed" }> {
  const user = await getCurrentUser();
  if (!user) return { error: "signedOut" };
  if (!Array.isArray(targets)) return { error: "invalid" };
  const clean = new Map<number, number>();
  for (const target of targets) {
    if (target == null || typeof target !== "object") return { error: "invalid" };
    if (typeof target.categoryId !== "number" || !Number.isInteger(target.categoryId)) return { error: "invalid" };
    if (typeof target.amount !== "number" || !Number.isFinite(target.amount) || target.amount < 0) return { error: "invalid" };
    clean.set(target.categoryId, target.amount);
  }
  if (clean.size === 0) return {};
  const ids = [...clean.keys()];
  const allowed = await db
    .select({ id: categories.id })
    .from(categories)
    .where(and(inArray(categories.id, ids), inArray(categories.budgetType, BUDGET_PARTS), notInArray(categories.group, ["savings", "income"])));
  if (allowed.length !== ids.length) return { error: "invalid" };

  try {
    const { before, after } = db.transaction((tx) => {
      const beforeRows = tx
        .select()
        .from(budgetTargets)
        .where(and(eq(budgetTargets.year, 0), eq(budgetTargets.month, 0), inArray(budgetTargets.categoryId, ids)))
        .all();
      const byCategory = new Map(beforeRows.map((r) => [r.categoryId, r]));
      for (const [categoryId, amount] of clean) {
        const existing = byCategory.get(categoryId);
        if (amount > 0) {
          if (existing) {
            // Unchanged values (including stored decimals) are left exactly as they are.
            if (existing.targetAmount !== amount) {
              tx.update(budgetTargets).set({ targetAmount: amount }).where(eq(budgetTargets.id, existing.id)).run();
            }
          } else {
            tx.insert(budgetTargets).values({ year: 0, month: 0, categoryId, targetAmount: amount }).run();
          }
        } else if (existing) {
          tx.delete(budgetTargets).where(eq(budgetTargets.id, existing.id)).run();
        }
      }
      const afterRows = tx
        .select()
        .from(budgetTargets)
        .where(and(eq(budgetTargets.year, 0), eq(budgetTargets.month, 0), inArray(budgetTargets.categoryId, ids)))
        .all();
      return { before: beforeRows, after: afterRows };
    });
    // The change log reads raw SQL rows (snake_case columns), not Drizzle objects.
    const raw = (rows: typeof before): DbRow[] =>
      rows.map((r) => ({ id: r.id, year: r.year, month: r.month, category_id: r.categoryId, target_amount: r.targetAmount }));
    const entry = budgetTargetsEditedEntry(raw(before), raw(after));
    if (entry) await recordActivity(entry, user.id);
  } catch (error) {
    const { isMonthClosedError } = await import("@/lib/month-closed");
    if (isMonthClosedError(error)) return { error: "month_closed" };
    throw error;
  }
  revalidatePath("/", "layout");
  return {};
}
