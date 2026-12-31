import { db } from "@/db";
import { categories, budgetTargets } from "@/db/schema";
import { eq, and, asc, inArray } from "drizzle-orm";
import { loadMovements, type Movement } from "@/lib/money-flow";
import { isSpendingKind, moneyTotals, moneyValue } from "@/lib/money-kind";
import { BUDGET_PARTS, type BudgetPart } from "@/lib/budget-parts";
import { currentFinancialMonth, financialMonthRangeByMonth, offsetFinancialMonth, type FinancialMonthConfig } from "@/lib/date-range";

function toDateStr(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Per-day spend for each budget bucket (BUDGET_PARTS), for the last N days within the
 * selected financial month — drives the small heatmap on the income card. */
export function getDailyBucketSplit(
  allocations: { date: string; direction: string; amount: number; outOfReports: boolean; categoryId: number | null }[],
  catBudgetTypeById: Map<number, string | null>,
  rangeStart: string,
  rangeEnd: string,
  days = 7,
) {
  const todayStr = toDateStr(new Date());
  const lastDay = rangeEnd < todayStr ? rangeEnd : todayStr;
  const columns: string[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(`${lastDay}T12:00:00`);
    d.setDate(d.getDate() - i);
    const ds = toDateStr(d);
    if (ds >= rangeStart && ds <= rangeEnd) columns.push(ds);
  }

  const perDay = new Map<string, Record<string, number>>(columns.map((d) => [d, {}]));
  for (const row of allocations) {
    if (row.direction !== "expense" || row.outOfReports) continue;
    if (!perDay.has(row.date) || row.categoryId == null) continue;
    const bucket = catBudgetTypeById.get(row.categoryId);
    if (!bucket) continue;
    const dayMap = perDay.get(row.date)!;
    dayMap[bucket] = (dayMap[bucket] ?? 0) + row.amount;
  }

  return columns.map((date) => ({ date, byBucket: perDay.get(date)! }));
}

export async function getBudgetData(
  month: string,
  financialMonth: FinancialMonthConfig | { defaultStartDay: number } = { defaultStartDay: 1 },
  rolloverEnabled = false,
) {
  const { from: start, to: end } = financialMonthRangeByMonth(month, financialMonth);

  const [{ movements }, allVariableCats, allExpenseCats] = await Promise.all([
    loadMovements({ from: start, to: end }),
    db.select().from(categories)
      .where(inArray(categories.budgetType, BUDGET_PARTS))
      .orderBy(asc(categories.name)),
    db.select().from(categories)
      .where(inArray(categories.budgetType, BUDGET_PARTS)),
  ]);

  // A sub-category's spend counts towards its parent, so the parent's row shows the sum
  // of itself plus all its children and only top-level categories get their own row.
  const catById = new Map(allExpenseCats.map((c) => [c.id, c]));
  const rollupId = (id: number) => catById.get(id)?.parentCategoryId ?? id;

  // Variable-only spending map — used for "Per category" table
  const variableCatIds = new Set(allVariableCats.map((c) => c.id));
  const actualByCategory = (list: Movement[]) => {
    const map = new Map<number, number>();
    for (const m of list) {
      if (m.categoryId == null || !variableCatIds.has(m.categoryId) || !(isSpendingKind(m.kind) || m.kind === "saved")) continue;
      const cid = rollupId(m.categoryId);
      map.set(cid, (map.get(cid) ?? 0) + moneyValue(m));
    }
    return map;
  };
  const spendingMap = actualByCategory(movements);

  // Budget targets for this month + defaults (year=0, month=0)
  const [y, m] = month.split("-").map(Number);
  const [monthTargetRows, defaultTargetRows] = await Promise.all([
    db.select().from(budgetTargets).where(and(eq(budgetTargets.year, y), eq(budgetTargets.month, m))),
    db.select().from(budgetTargets).where(and(eq(budgetTargets.year, 0), eq(budgetTargets.month, 0))),
  ]);
  const defaultMap = new Map(defaultTargetRows.map((t) => [t.categoryId, t.targetAmount]));
  const overrideMap = new Map(monthTargetRows.map((t) => [t.categoryId, t.targetAmount]));
  // Month-specific wins; default fills the rest
  const targetMap = new Map([...defaultMap, ...overrideMap]);

  // Rollover: unused budget from last month adds to this month's target, one month of
  // lookback only (no compounding chains across multiple months — a category that
  // underspends every month would otherwise accumulate an ever-growing rollover, which
  // gets confusing fast and masks whether the target itself is just set too high).
  const rolloverMap = new Map<number, number>();
  if (rolloverEnabled) {
    const prevMonth = offsetFinancialMonth(month, -1);
    const { from: prevStart, to: prevEnd } = financialMonthRangeByMonth(prevMonth, financialMonth);
    const [prevYear, prevMonthNum] = prevMonth.split("-").map(Number);

    const [prevMonthTargetRows, previous] = await Promise.all([
      db.select().from(budgetTargets).where(and(eq(budgetTargets.year, prevYear), eq(budgetTargets.month, prevMonthNum))),
      loadMovements({ from: prevStart, to: prevEnd }),
    ]);

    const prevOverrideMap = new Map(prevMonthTargetRows.map((t) => [t.categoryId, t.targetAmount]));
    const prevTargetMap = new Map([...defaultMap, ...prevOverrideMap]);

    const prevSpendingMap = actualByCategory(previous.movements);

    for (const [categoryId, prevTarget] of prevTargetMap) {
      if (categoryId == null || prevTarget == null || prevTarget <= 0) continue;
      const prevActual = prevSpendingMap.get(categoryId) ?? 0;
      const unused = Math.max(0, prevTarget - prevActual);
      if (unused > 0) rolloverMap.set(categoryId, unused);
    }
  }

  // Merge all variable categories with actual spending (for "Per category" table).
  // Only top-level categories get a row; children are already rolled into their parent.
  const catRows = allVariableCats.filter((cat) => cat.parentCategoryId === null).map((cat) => {
    const target = targetMap.get(cat.id) ?? null;
    const rollover = rolloverMap.get(cat.id) ?? 0;
    return {
      categoryId: cat.id,
      categoryName: cat.name,
      budgetType: cat.budgetType ?? null,
      color: cat.color ?? null,
      icon: cat.icon ?? null,
      actual: spendingMap.get(cat.id) ?? 0,
      target,
      rollover,
      effectiveTarget: target != null ? target + rollover : null,
      isOverridden: overrideMap.has(cat.id) && defaultMap.has(cat.id) && overrideMap.get(cat.id) !== defaultMap.get(cat.id),
      hasDefault: defaultMap.has(cat.id),
    };
  });

  // Needs, commitments and wants add up to what every other screen calls spent, and
  // savings to its saved: the same movements by the same rule (lib/money-kind.ts).
  const totals = moneyTotals(movements);
  const byBudgetType: Record<BudgetPart, number> = { nodig: totals.needs, schulden: totals.commitments, willen: totals.wants, sparen: totals.saved };

  const catBudgetTypeById = new Map(allExpenseCats.map((cat) => [cat.id, cat.budgetType]));
  const dailySplit = getDailyBucketSplit(movements.map((m) => ({ ...m, date: m.periodDate, outOfReports: !isSpendingKind(m.kind) && m.kind !== "saved" })), catBudgetTypeById, start, end);

  return { income: totals.income, byBudgetType, targetRows: catRows, dailySplit, month };
}

// Convenience for callers that only need "left to spend this month" (e.g. the goals
// page's budget-filter card) without the rest of getBudgetData's per-category detail.
export async function getLeftThisMonth(financialMonth: FinancialMonthConfig, rolloverEnabled = false) {
  const month = currentFinancialMonth(financialMonth);
  const data = await getBudgetData(month, financialMonth, rolloverEnabled);

  const targetedRows = data.targetRows.filter((r) => r.target != null && r.target > 0);
  const totalTarget = targetedRows.reduce((s, r) => s + (r.effectiveTarget ?? r.target!), 0);
  const totalSpentOnTargets = targetedRows.reduce((s, r) => s + r.actual, 0);
  const totalLeft = totalTarget - totalSpentOnTargets;
  const rawTotalPct = totalTarget > 0 ? (totalSpentOnTargets / totalTarget) * 100 : 0;
  const totalPct = Math.min(100, rawTotalPct);
  const totalOver = totalLeft < 0 && totalTarget > 0;

  return { totalTarget, totalSpentOnTargets, totalLeft, rawTotalPct, totalPct, totalOver };
}
