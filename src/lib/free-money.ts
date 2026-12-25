import { and, eq, or } from "drizzle-orm";
import { db } from "@/db";
import { budgetTargets, categories } from "@/db/schema";
import { getBudgetRecurringMode, getFinancialMonthConfig, getIncomeFundingConfig } from "@/lib/app-settings";
import { getBillStatuses, UPCOMING_TYPES, type BillStatus } from "@/lib/bill-status";
import { getBudgetOverview } from "@/lib/budget-overview";
import { getCashFlowForecast } from "@/lib/cash-flow-forecast";
import { currentFinancialMonth, offsetFinancialMonth, shiftDate, todayStr, type FinancialMonthConfig } from "@/lib/date-range";
import { automaticFundsMonth, type FundingMode } from "@/lib/funding-month";
import { isSpendingKind } from "@/lib/money-kind";
import { loadMovements } from "@/lib/money-flow";
import { roundToCents } from "@/lib/transaction-splits";
import { computeFreeBreakdown, type FreeBreakdown, type FreeCategoryInput } from "@/lib/free-money-calc";

// The data behind the "Libre hasta el próximo pago" figure (docs/money-semantics.md).
// The cycle is [last payday, next payday), from the salary recurring item and the last
// salary that actually arrived. Money = what the accounts hold today as the forecast
// computes it, minus the forecast's bills before payday, minus what each category budget
// leaves in the cycle (lib/free-money-calc.ts has the calculation). No known next payday
// means no figure: Home stays as it was.

export interface FreeMoneyState {
  /** Last payday (cycle start) and next payday (cycle end, excluded). */
  since: string;
  until: string;
  nextPaydayName: string;
  accounts: number;
  bills: number;
  billsEstimated: boolean;
  hasOverall: boolean;
  recurringMode: Awaited<ReturnType<typeof getBudgetRecurringMode>>;
  /** Every budgetable category, with its cycle spend and limits (editor live preview too). */
  categories: FreeCategoryInput[];
  breakdown: FreeBreakdown;
}

function flatten(statuses: BillStatus[][]) {
  return statuses.flat();
}

/** The next salary still to come: a salary-category income item first, any income when
 *  none is set up in Salary. Same rule Home's payday countdown and the Budget next-income
 *  tile use. */
export function nextPaydayFrom(
  statuses: readonly BillStatus[],
  salaryCategoryIds: ReadonlySet<number>,
  today: string,
): BillStatus | null {
  const incomes = statuses.filter((s) => s.item.type === "income");
  const salary = incomes.filter((s) => s.item.categoryId != null && salaryCategoryIds.has(s.item.categoryId));
  const pool = salary.length > 0 ? salary : incomes;
  return (
    pool
      .filter((s) => s.paid !== true && !s.skipped && s.dueDate != null && s.dueDate >= today)
      .sort((a, z) => a.dueDate!.localeCompare(z.dueDate!))[0] ?? null
  );
}

export async function salaryCategoryIdSet(): Promise<Set<number>> {
  const rows = await db.select({ id: categories.id }).from(categories).where(eq(categories.configKey, "Salary"));
  return new Set(rows.map((r) => r.id));
}

/** The three completed financial months' average spend per category, by the budget
 *  screen's own spend rule (getBudgetOverview). */
export async function categoryAverages(financialMonth: FinancialMonthConfig, months = 3): Promise<Map<number, number>> {
  const current = currentFinancialMonth(financialMonth);
  const overviews = await Promise.all(
    Array.from({ length: months }, (_, i) => getBudgetOverview(financialMonth, { month: offsetFinancialMonth(current, -(i + 1)) })),
  );
  const sums = new Map<number, number>();
  for (const o of overviews) {
    for (const row of o.categories) sums.set(row.categoryId, (sums.get(row.categoryId) ?? 0) + row.spent);
  }
  return new Map([...sums].map(([id, sum]) => [id, roundToCents(sum / months)]));
}

export async function getFreeMoneyState(
  financialMonthConfig?: FinancialMonthConfig,
  opts: { averages?: boolean } = {},
): Promise<FreeMoneyState | null> {
  const financialMonth = financialMonthConfig ?? (await getFinancialMonthConfig());
  const today = todayStr();
  const current = currentFinancialMonth(financialMonth);
  const monthKeys = [0, 1, 2, 3].map((ahead) => offsetFinancialMonth(current, ahead));
  const salaryCategoryIds = await salaryCategoryIdSet();
  const statusMonths = await Promise.all(monthKeys.map((m) => getBillStatuses(m, financialMonth, UPCOMING_TYPES)));
  const allStatuses = flatten(statusMonths);
  const next = nextPaydayFrom(allStatuses, salaryCategoryIds, today);
  if (!next?.dueDate) return null;
  const nextPayday = next.dueDate;

  // The last salary that arrived: a salary-like income movement up to today. Without one,
  // the latest salary occurrence due before the next payday still gives the cycle a start.
  const recent = await loadMovements({ from: shiftDate(today, -366), to: today });
  const lastSalary = recent.movements
    .filter((m) => m.kind === "income" && m.salaryLike && m.date <= today)
    .sort((a, z) => (a.date === z.date ? z.transactionId - a.transactionId : a.date < z.date ? 1 : -1))[0];
  let lastPayday: string;
  let fundsMonth: string;
  if (lastSalary) {
    lastPayday = lastSalary.date;
    fundsMonth = lastSalary.fundsMonth ?? lastSalary.date.slice(0, 7);
  } else {
    const salaries = allStatuses.filter(
      (s) => s.item.type === "income" && s.item.categoryId != null && salaryCategoryIds.has(s.item.categoryId) && s.dueDate != null && s.dueDate < nextPayday,
    );
    const previous = salaries.sort((a, z) => (a.dueDate! < z.dueDate! ? 1 : -1))[0];
    if (!previous?.dueDate) return null;
    lastPayday = previous.dueDate;
    const funding = await getIncomeFundingConfig();
    const automatic = automaticFundsMonth({
      direction: "income",
      date: lastPayday,
      categoryConfigKey: salaryCategoryIds.has(previous.item.categoryId ?? -1) ? "Salary" : null,
      item: { type: "income", categoryId: previous.item.categoryId, categoryConfigKey: "Salary", fundingMode: (previous.item.fundingMode ?? null) as FundingMode | null },
      days: funding.days,
      weekendRollback: funding.weekendRollback,
      since: funding.since,
    });
    fundsMonth = automatic ?? lastPayday.slice(0, 7);
  }

  const [y, m] = fundsMonth.split("-").map(Number);
  const cycleTo = today < nextPayday ? today : shiftDate(nextPayday, -1);
  const [cashFlow, overview, cycle, targetRows, recurringMode, averages] = await Promise.all([
    getCashFlowForecast(financialMonth),
    getBudgetOverview(financialMonth, { month: fundsMonth }),
    loadMovements({ from: lastPayday, to: cycleTo }),
    db
      .select()
      .from(budgetTargets)
      .where(or(and(eq(budgetTargets.year, 0), eq(budgetTargets.month, 0)), and(eq(budgetTargets.year, y), eq(budgetTargets.month, m)))),
    getBudgetRecurringMode(),
    opts.averages ? categoryAverages(financialMonth) : Promise.resolve(new Map<number, number>()),
  ]);

  const defaultTargets = new Map<number, number>();
  const monthTargets = new Map<number, number>();
  for (const row of targetRows) {
    if (row.categoryId == null) continue;
    if (row.year === 0 && row.month === 0) defaultTargets.set(row.categoryId, row.targetAmount);
    else monthTargets.set(row.categoryId, row.targetAmount);
  }

  const variableIds = new Set(overview.categories.map((c) => c.categoryId));
  const spend = new Map<number, { nonRecurring: number; recurring: number }>();
  for (const move of cycle.movements) {
    if (!isSpendingKind(move.kind) || move.categoryId == null || !variableIds.has(move.categoryId)) continue;
    const entry = spend.get(move.categoryId) ?? { nonRecurring: 0, recurring: 0 };
    entry[move.recurring ? "recurring" : "nonRecurring"] += move.amount;
    spend.set(move.categoryId, entry);
  }

  // The forecast's own list of what leaves before payday (same rule as Forecast's Coming
  // up): its events that are money out, before the next salary, moving the balance.
  const beforePayday = cashFlow.events.filter((e) => e.amount < 0 && e.date < nextPayday && e.affectsBalance !== false);
  const bills = roundToCents(beforePayday.reduce((s, e) => s + -e.amount, 0));
  const pending = new Map<number, number>();
  for (const event of beforePayday) {
    if (event.categoryId == null) continue;
    pending.set(event.categoryId, (pending.get(event.categoryId) ?? 0) + -event.amount);
  }

  const categoriesInput: FreeCategoryInput[] = overview.categories.map((c) => ({
    categoryId: c.categoryId,
    categoryName: c.categoryName,
    parentCategoryId: c.parentCategoryId,
    icon: c.icon,
    color: c.color,
    nonRecurring: spend.get(c.categoryId)?.nonRecurring ?? 0,
    recurring: spend.get(c.categoryId)?.recurring ?? 0,
    pendingBills: roundToCents(pending.get(c.categoryId) ?? 0),
    defaultBudget: defaultTargets.get(c.categoryId) ?? c.budget ?? 0,
    monthBudget: monthTargets.has(c.categoryId) ? monthTargets.get(c.categoryId)! : null,
    avg3: averages.get(c.categoryId) ?? 0,
  }));

  const hasOverall = (overview.budget?.amount ?? 0) > 0;
  const breakdown = computeFreeBreakdown({
    categories: categoriesInput,
    accounts: cashFlow.current,
    bills,
    hasOverall,
    recurringMode,
  });

  return {
    since: lastPayday,
    until: nextPayday,
    nextPaydayName: next.item.friendlyName ?? next.item.name,
    accounts: cashFlow.current,
    bills,
    billsEstimated: beforePayday.some((e) => e.estimated),
    hasOverall,
    recurringMode,
    categories: categoriesInput,
    breakdown,
  };
}

/** The budget editor's averages without needing a payday cycle. */
export async function getCategoryAverages(financialMonth: FinancialMonthConfig): Promise<Record<number, number>> {
  const map = await categoryAverages(financialMonth);
  return Object.fromEntries(map);
}
