"use server";

import { revalidatePath } from "next/cache";
import { and, eq, inArray, notInArray } from "drizzle-orm";
import { db } from "@/db";
import { budgetTargets, categories, debts, goals, paydayPlans } from "@/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { BUDGET_PARTS } from "@/lib/budget-parts";
import { saveAllCategoryBudgetsAction } from "@/app/actions/budget-settings";

// Server actions for the Payday assistant (/payday). Nothing moves money, nothing
// creates transactions, and no goal is ever created without an explicit user tap.

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const YEAR_MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export interface SavePaydayPlanInput {
  cycleSince: string;
  cycleUntil: string;
  fundsMonth: string;
  budgetScope: "cycle" | "default";
  categoryTargets: { categoryId: number; amount: number }[];
  cushionGoalId: number | null;
  cushionAmount: number;
  extraDebtId: number | null;
  extraDebtAmount: number;
}

export async function savePaydayPlanAction(
  input: SavePaydayPlanInput,
): Promise<{ error?: "signedOut" | "invalid" | "month_closed" }> {
  const user = await getCurrentUser();
  if (!user) return { error: "signedOut" };
  if (!input || typeof input !== "object") return { error: "invalid" };
  if (!ISO_DATE.test(input.cycleSince) || !ISO_DATE.test(input.cycleUntil) || !YEAR_MONTH.test(input.fundsMonth)) {
    return { error: "invalid" };
  }
  if (input.budgetScope !== "cycle" && input.budgetScope !== "default") return { error: "invalid" };
  if (!Number.isFinite(input.cushionAmount) || input.cushionAmount < 0) return { error: "invalid" };
  if (!Number.isFinite(input.extraDebtAmount) || input.extraDebtAmount < 0) return { error: "invalid" };
  if (input.cushionGoalId != null && !Number.isInteger(input.cushionGoalId)) return { error: "invalid" };
  if (input.extraDebtId != null && !Number.isInteger(input.extraDebtId)) return { error: "invalid" };
  if (!Array.isArray(input.categoryTargets)) return { error: "invalid" };

  // Validate referenced goal / debt exist if supplied.
  if (input.cushionGoalId != null) {
    const [goal] = await db.select({ id: goals.id }).from(goals).where(eq(goals.id, input.cushionGoalId)).limit(1);
    if (!goal) return { error: "invalid" };
  }
  if (input.extraDebtId != null) {
    const [debt] = await db.select({ id: debts.id }).from(debts).where(eq(debts.id, input.extraDebtId)).limit(1);
    if (!debt) return { error: "invalid" };
  }

  // Save changed category budgets first.
  const cleanTargets = new Map<number, number>();
  for (const target of input.categoryTargets) {
    if (!target || typeof target.categoryId !== "number" || !Number.isInteger(target.categoryId)) return { error: "invalid" };
    if (typeof target.amount !== "number" || !Number.isFinite(target.amount) || target.amount < 0) return { error: "invalid" };
    cleanTargets.set(target.categoryId, target.amount);
  }

  if (cleanTargets.size > 0) {
    if (input.budgetScope === "default") {
      const res = await saveAllCategoryBudgetsAction(
        [...cleanTargets].map(([categoryId, amount]) => ({ categoryId, amount })),
      );
      if (res.error) return res;
    } else {
      const ids = [...cleanTargets.keys()];
      const allowed = await db
        .select({ id: categories.id })
        .from(categories)
        .where(and(inArray(categories.id, ids), inArray(categories.budgetType, BUDGET_PARTS), notInArray(categories.group, ["savings", "income"])));
      if (allowed.length !== ids.length) return { error: "invalid" };
      const [year, month] = input.fundsMonth.split("-").map(Number);
      db.transaction((tx) => {
        for (const [categoryId, amount] of cleanTargets) {
          tx.delete(budgetTargets)
            .where(and(eq(budgetTargets.year, year), eq(budgetTargets.month, month), eq(budgetTargets.categoryId, categoryId)))
            .run();
          if (amount > 0) {
            tx.insert(budgetTargets)
              .values({ year, month, categoryId, targetAmount: amount })
              .run();
          }
        }
      });
    }
  }

  await db
    .insert(paydayPlans)
    .values({
      cycleSince: input.cycleSince,
      cycleUntil: input.cycleUntil,
      fundsMonth: input.fundsMonth,
      cushionGoalId: input.cushionAmount > 0 ? input.cushionGoalId : null,
      cushionAmount: input.cushionAmount,
      extraDebtId: input.extraDebtAmount > 0 ? input.extraDebtId : null,
      extraDebtAmount: input.extraDebtAmount,
      confirmedBy: user.id,
      confirmedAt: new Date().toISOString().replace("T", " ").slice(0, 19),
      updatedAt: new Date().toISOString().replace("T", " ").slice(0, 19),
    })
    .onConflictDoUpdate({
      target: paydayPlans.cycleSince,
      set: {
        cycleUntil: input.cycleUntil,
        fundsMonth: input.fundsMonth,
        cushionGoalId: input.cushionAmount > 0 ? input.cushionGoalId : null,
        cushionAmount: input.cushionAmount,
        extraDebtId: input.extraDebtAmount > 0 ? input.extraDebtId : null,
        extraDebtAmount: input.extraDebtAmount,
        confirmedBy: user.id,
        updatedAt: new Date().toISOString().replace("T", " ").slice(0, 19),
      },
    });

  revalidatePath("/", "layout");
  return {};
}

export async function deletePaydayPlanAction(cycleSince: string): Promise<{ error?: "signedOut" | "invalid" }> {
  const user = await getCurrentUser();
  if (!user) return { error: "signedOut" };
  if (!ISO_DATE.test(cycleSince)) return { error: "invalid" };
  await db.delete(paydayPlans).where(eq(paydayPlans.cycleSince, cycleSince));
  revalidatePath("/", "layout");
  return {};
}

export async function createEmergencyFundGoalAction(input: {
  name: string;
  targetAmount: number;
}): Promise<{ error?: "signedOut" | "invalid"; goal?: { id: number; name: string; targetAmount: number; currentAmount: number } }> {
  const user = await getCurrentUser();
  if (!user) return { error: "signedOut" };
  const name = typeof input?.name === "string" ? input.name.trim() : "";
  const targetAmount = Number(input?.targetAmount);
  if (!name || name.length > 80) return { error: "invalid" };
  if (!Number.isFinite(targetAmount) || targetAmount < 0) return { error: "invalid" };

  const [created] = await db
    .insert(goals)
    .values({
      goalType: "savings",
      name,
      targetAmount,
      currentAmount: 0,
      monthlyContribution: null,
      recurrence: "monthly",
      color: "#14b8a6",
      icon: "shield-check",
      active: true,
    })
    .returning();

  revalidatePath("/", "layout");
  return {
    goal: {
      id: created.id,
      name: created.name,
      targetAmount: created.targetAmount,
      currentAmount: created.currentAmount,
    },
  };
}
