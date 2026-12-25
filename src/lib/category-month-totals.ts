import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { budgetTargets } from "@/db/schema";
import { loadMovements } from "@/lib/money-flow";
import { isSpendingKind, moneyValue } from "@/lib/money-kind";
import { getFinancialMonthConfig } from "@/lib/app-settings";
import { financialMonthRange } from "@/lib/date-range";
import { roundToCents } from "@/lib/transaction-splits";

/**
 * What each category counted this financial month, for the Categories settings list:
 * money spent for spending categories, money received for income ones and money put
 * aside, net, for savings ones, as every screen counts them (lib/money-flow.ts). Also the
 * standing budget of every category and group that has one.
 */
export async function getCategoryMonthTotals() {
  const { movements } = await loadMovements(financialMonthRange(await getFinancialMonthConfig()));

  const totals: Record<number, number> = {};
  for (const m of movements) {
    if (m.categoryId == null) continue;
    const counts = m.categoryGroup === "income" ? m.kind === "income" : m.categoryGroup === "savings" ? m.kind === "saved" : isSpendingKind(m.kind);
    if (counts) totals[m.categoryId] = roundToCents((totals[m.categoryId] ?? 0) + moneyValue(m));
  }

  const budgets: Record<number, number> = {};
  for (const t of await db.select().from(budgetTargets).where(and(eq(budgetTargets.year, 0), eq(budgetTargets.month, 0)))) {
    if (t.categoryId != null && t.targetAmount > 0) budgets[t.categoryId] = t.targetAmount;
  }
  return { totals, budgets };
}
