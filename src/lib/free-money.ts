import { cache } from "react";
import { and, eq, or } from "drizzle-orm";
import { db } from "@/db";
import { accountReconciliations, banks, budgetTargets, categories } from "@/db/schema";
import { getBudgetRecurringMode, getFinancialMonthConfig, getIncomeFundingConfig } from "@/lib/app-settings";
import { getBillStatuses, UPCOMING_TYPES, type BillStatus } from "@/lib/bill-status";
import { getBudgetOverview } from "@/lib/budget-overview";
import { getCashFlowForecast } from "@/lib/cash-flow-forecast";
import { currentFinancialMonth, offsetFinancialMonth, shiftDate, todayStr, type FinancialMonthConfig } from "@/lib/date-range";
import { automaticFundsMonth, type FundingMode } from "@/lib/funding-month";
import { isSpendingKind } from "@/lib/money-kind";
import { loadMovements } from "@/lib/money-flow";
import { settleWindowDays } from "@/lib/recurring-occurrence";
import { roundToCents } from "@/lib/transaction-splits";
import { computeFreeBreakdown, type FreeBreakdown, type FreeCategoryInput } from "@/lib/free-money-calc";
import { findActivePaydayPlan, loadCyclePlanState, type FreePlanState } from "@/lib/payday-plan-store";

// The data behind the "Libre hasta el próximo pago" figure (docs/money-semantics.md).
// The cycle is [last payday, next payday), from the salary recurring item and the last
// salary that actually arrived. Money = what the accounts hold today as the forecast
// computes it, minus the forecast's bills before payday, minus what each category budget
// leaves in the cycle (lib/free-money-calc.ts has the calculation). No known next payday
// means no figure: Home stays as it was.

export interface FreeBillItem {
  key: string;
  source: "recurring" | "debt" | "card" | "transaction";
  recurringItemId: number | null;
  debtId: number | null;
  cardId: number | null;
  name: string;
  amount: number;
  estimated: boolean;
  dueDate: string | null;
  paid: boolean;
  unrecorded: boolean;
  categoryId: number | null;
  icon: string | null;
  iconColor: string | null;
  iconBackground: string | null;
}

export interface FreeMoneyState {
  /** Last payday (cycle start) and next payday (cycle end, excluded). */
  since: string;
  until: string;
  /** Financial month the cycle's last salary funds (YYYY-MM). */
  fundsMonth: string;
  /** True when a Salary movement arrived in the current cycle (or the previous scheduled salary is marked paid). */
  salaryArrived: boolean;
  nextPaydayName: string;
  accounts: number;
  bills: number;
  billsEstimated: boolean;
  /** Exact items summed into `bills`, shared with /payday Step 2 so lists and totals never diverge. */
  billItems: FreeBillItem[];
  hasOverall: boolean;
  recurringMode: Awaited<ReturnType<typeof getBudgetRecurringMode>>;
  /** Every budgetable category, with its cycle spend and limits (editor live preview too). */
  categories: FreeCategoryInput[];
  /** Confirmed payday plan for this cycle, or null when none is saved. */
  plan: FreePlanState | null;
  /** Cushion balance built through earlier payday plans that still sits in counted accounts. */
  carriedCushionReserved: number;
  breakdown: FreeBreakdown;
}

function flatten(statuses: BillStatus[][]) {
  return statuses.flat();
}

/** The next salary still to come: a salary-category income item first, any income when
 *  none is set up in Salary. Same rule Home's payday countdown and the Budget next-income
 *  tile use. */
function overdueSalaryFrom(statuses: readonly BillStatus[], salaryCategoryIds: ReadonlySet<number>, today: string): BillStatus | null {
  const earliest = shiftDate(today, -10);
  return (
    statuses
      .filter(
        (s) =>
          s.item.type === "income" &&
          s.item.categoryId != null &&
          salaryCategoryIds.has(s.item.categoryId) &&
          s.paid !== true &&
          !s.skipped &&
          s.dueDate != null &&
          s.dueDate < today &&
          s.dueDate >= earliest,
      )
      .sort((a, z) => z.dueDate!.localeCompare(a.dueDate!))[0] ?? null
  );
}

export function nextPaydayFrom(
  statuses: readonly BillStatus[],
  salaryCategoryIds: ReadonlySet<number>,
  today: string,
): BillStatus | null {
  // A salary overdue by up to 10 days and still not arrived is this cycle's payday; its
  // effective date is tomorrow, instead of skipping to the following month's occurrence.
  const overdue = overdueSalaryFrom(statuses, salaryCategoryIds, today);
  if (overdue) return { ...overdue, dueDate: shiftDate(today, 1) };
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

/** The completed financial months' average spend per category, by the budget screen's
 *  own spend rule (getBudgetOverview). Divides only by months that actually have data. */
export async function categoryAverages(financialMonth: FinancialMonthConfig, months = 3): Promise<Map<number, number>> {
  const current = currentFinancialMonth(financialMonth);
  const overviews = await Promise.all(
    Array.from({ length: months }, (_, i) => getBudgetOverview(financialMonth, { month: offsetFinancialMonth(current, -(i + 1)) })),
  );
  const withData = overviews.filter(
    (o) => o.totalSpent > 0 || o.categories.some((c) => c.spent > 0),
  );
  if (withData.length === 0) return new Map();
  const sums = new Map<number, number>();
  for (const o of withData) {
    for (const row of o.categories) sums.set(row.categoryId, (sums.get(row.categoryId) ?? 0) + row.spent);
  }
  return new Map([...sums].map(([id, sum]) => [id, roundToCents(sum / withData.length)]));
}

/** Home, its notices and the screens beside it ask for this in one render: computed once. */
const freeMoneyOnce = cache((args: string) => {
  const [config, opts] = JSON.parse(args) as [FinancialMonthConfig, { averages?: boolean }];
  return computeFreeMoneyState(config, opts);
});

export async function getFreeMoneyState(
  financialMonthConfig?: FinancialMonthConfig,
  opts: { averages?: boolean } = {},
): Promise<FreeMoneyState | null> {
  return freeMoneyOnce(JSON.stringify([financialMonthConfig ?? (await getFinancialMonthConfig()), opts]));
}

async function computeFreeMoneyState(
  financialMonthConfig?: FinancialMonthConfig,
  opts: { averages?: boolean } = {},
): Promise<FreeMoneyState | null> {
  const financialMonth = financialMonthConfig ?? (await getFinancialMonthConfig());
  const today = todayStr();
  const current = currentFinancialMonth(financialMonth);
  // Two financial months behind covers an overdue current salary plus the previous one.
  const monthKeys = [-2, -1, 0, 1, 2, 3].map((ahead) => offsetFinancialMonth(current, ahead));
  const [salaryCategoryIds, cashFlow, activePlan] = await Promise.all([
    salaryCategoryIdSet(),
    getCashFlowForecast(financialMonth),
    findActivePaydayPlan(today),
  ]);
  // Without a real starting balance the forecast judges nothing; Home has no Libre figure.
  if (!cashFlow.hasStartingBalance) return null;
  const statusMonths = await Promise.all(monthKeys.map((m) => getBillStatuses(m, financialMonth, UPCOMING_TYPES)));
  const allStatuses = flatten(statusMonths);
  const overdueSalary = overdueSalaryFrom(allStatuses, salaryCategoryIds, today);
  const next = overdueSalary ? { ...overdueSalary, dueDate: shiftDate(today, 1) } : nextPaydayFrom(allStatuses, salaryCategoryIds, today);
  if (!next?.dueDate) return null;
  const nextPayday = next.dueDate;
  const nextOccurrenceDue = overdueSalary ? overdueSalary.dueDate! : next.dueDate;

  // Previous scheduled salary occurrence before the next payday.
  const previousScheduledSalary =
    allStatuses
      .filter(
        (s) =>
          s.item.type === "income" &&
          s.item.categoryId != null &&
          salaryCategoryIds.has(s.item.categoryId) &&
          s.dueDate != null &&
          s.dueDate < nextOccurrenceDue &&
          s.key !== overdueSalary?.key,
      )
      .sort((a, z) => (a.dueDate! < z.dueDate! ? 1 : -1))[0] ?? null;

  // Only a salary arriving inside the current cycle window counts as "salary arrived"
  // for the invitation, so a stale salary from months ago never triggers a false prompt.
  const settleReach = previousScheduledSalary ? Math.max(5, settleWindowDays(previousScheduledSalary.item.frequency)) : 15;
  const cycleWindowStart = previousScheduledSalary?.dueDate
    ? shiftDate(previousScheduledSalary.dueDate, -settleReach)
    : shiftDate(today, -45);

  const recent = await loadMovements({ from: shiftDate(today, -366), to: today, includeFundingElsewhere: true });
  const salaryMoves = recent.movements
    .filter((m) => m.kind === "income" && m.categoryId != null && salaryCategoryIds.has(m.categoryId) && m.date <= today)
    .sort((a, z) => (a.date === z.date ? a.transactionId - z.transactionId : a.date < z.date ? -1 : 1));
  const currentCycleSalaries = salaryMoves.filter((m) => m.date >= cycleWindowStart && m.date <= today);
  const matchedCycleSalary =
    currentCycleSalaries.find((m) => {
      if (previousScheduledSalary?.recurringItemId == null) return false;
      const raw = recent.rowById.get(m.transactionId);
      return raw?.recurringItemId === previousScheduledSalary.recurringItemId;
    }) ??
    currentCycleSalaries[0] ??
    null;
  const salaryArrived = previousScheduledSalary?.paid === true || matchedCycleSalary != null;

  let lastPayday: string;
  let fundsMonth: string;
  if (activePlan) {
    // Anchor on the confirmed plan whose [cycleSince, cycleUntil) contains today so a
    // second salary or mid-cycle bonus never moves the cycle start or hides the plan.
    lastPayday = activePlan.cycleSince;
    fundsMonth = activePlan.fundsMonth;
  } else if (matchedCycleSalary) {
    lastPayday = matchedCycleSalary.date;
    fundsMonth = matchedCycleSalary.fundsMonth ?? matchedCycleSalary.date.slice(0, 7);
  } else if (previousScheduledSalary?.dueDate) {
    lastPayday = previousScheduledSalary.dueDate;
    const funding = await getIncomeFundingConfig();
    const automatic = automaticFundsMonth({
      direction: "income",
      date: lastPayday,
      categoryConfigKey: salaryCategoryIds.has(previousScheduledSalary.item.categoryId ?? -1) ? "Salary" : null,
      item: {
        type: "income",
        categoryId: previousScheduledSalary.item.categoryId,
        categoryConfigKey: "Salary",
        fundingMode: (previousScheduledSalary.item.fundingMode ?? null) as FundingMode | null,
      },
      days: funding.days,
      weekendRollback: funding.weekendRollback,
      since: funding.since,
    });
    fundsMonth = automatic ?? lastPayday.slice(0, 7);
  } else {
    return null;
  }

  const [y, m] = fundsMonth.split("-").map(Number);
  // Today's spending counts in the cycle even when today is the payday date and the
  // salary has not arrived yet.
  const cycleTo = today <= nextPayday ? today : shiftDate(nextPayday, -1);
  const [overview, cycle, targetRows, recurringMode, averages, bankRows, reconciliations] = await Promise.all([
    getBudgetOverview(financialMonth, { month: fundsMonth }),
    loadMovements({ from: lastPayday, to: cycleTo, includeFundingElsewhere: true }),
    db
      .select()
      .from(budgetTargets)
      .where(or(and(eq(budgetTargets.year, 0), eq(budgetTargets.month, 0)), and(eq(budgetTargets.year, y), eq(budgetTargets.month, m)))),
    getBudgetRecurringMode(),
    opts.averages ? categoryAverages(financialMonth) : Promise.resolve(new Map<number, number>()),
    db.select({ date: banks.startingDate }).from(banks),
    db.select({ date: accountReconciliations.date }).from(accountReconciliations),
  ]);
  const latestBalanceDate =
    [...bankRows.map((r) => r.date), ...reconciliations.map((r) => r.date)].filter((d): d is string => d != null).sort().at(-1) ?? null;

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
  const billItems: FreeBillItem[] = beforePayday.map((e) => ({
    key: e.key,
    source:
      e.source === "debt"
        ? "debt"
        : e.source === "card"
          ? "card"
          : e.kind === "transaction"
            ? "transaction"
            : "recurring",
    recurringItemId: e.recurringItemId ?? null,
    debtId: e.debtId ?? null,
    cardId: e.cardId ?? null,
    name: e.name,
    amount: roundToCents(-e.amount),
    estimated: Boolean(e.estimated),
    dueDate: e.date,
    paid: false,
    unrecorded: false,
    categoryId: e.categoryId ?? null,
    icon: e.icon ?? null,
    iconColor: e.iconColor ?? null,
    iconBackground: e.iconBackground ?? null,
  }));
  // The forecast starts tomorrow, so add what it cannot list: bills due today or
  // overdue in this cycle, and bills marked paid with no movement. An unrecorded bill
  // is reserved only when its due date is on/after the latest balance set/reconciled
  // date — if the balance was entered later, the money already left and reserving it
  // would subtract it twice. Home's breakdown keeps these all in its one "bills" line.
  for (const s of allStatuses) {
    if (s.source === "card" || s.skipped || s.item.type === "income") continue;
    if (s.dueDate == null || s.amount == null || s.amount <= 0) continue;
    if (s.dueDate < lastPayday) continue;
    const includeUnpaid = s.paid !== true && s.dueDate <= today && s.dueDate <= cycleTo;
    const includeUnrecorded =
      s.paid === true &&
      s.unrecorded &&
      s.dueDate < nextPayday &&
      (latestBalanceDate == null || s.dueDate >= latestBalanceDate);
    if (!includeUnpaid && !includeUnrecorded) continue;
    billItems.push({
      key: `${s.key}:${s.dueDate}:${includeUnrecorded ? "unrecorded" : "due"}`,
      source: s.source,
      recurringItemId: s.recurringItemId,
      debtId: s.debtId,
      cardId: s.cardId,
      name: s.item.friendlyName ?? s.item.name,
      amount: roundToCents(s.amount),
      estimated: s.estimated,
      dueDate: s.dueDate,
      paid: s.paid === true,
      unrecorded: s.unrecorded,
      categoryId: s.item.categoryId ?? null,
      icon: s.icon,
      iconColor: s.iconColor,
      iconBackground: s.iconBackground,
    });
  }
  const bills = roundToCents(billItems.reduce((s, b) => s + b.amount, 0));
  const pending = new Map<number, number>();
  for (const item of billItems) {
    if (item.categoryId == null) continue;
    pending.set(item.categoryId, (pending.get(item.categoryId) ?? 0) + item.amount);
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
  const { plan, carriedCushionReserved } = await loadCyclePlanState({
    since: lastPayday,
    cycleTo,
    today,
    cycleMovements: cycle.movements,
  });
  const planReservation = plan?.totalReserved ?? carriedCushionReserved;
  const breakdown = computeFreeBreakdown({
    categories: categoriesInput,
    accounts: cashFlow.current,
    bills,
    planReservation,
    hasOverall,
    recurringMode,
  });

  return {
    since: lastPayday,
    until: nextPayday,
    fundsMonth,
    salaryArrived,
    nextPaydayName: next.item.friendlyName ?? next.item.name,
    accounts: cashFlow.current,
    bills,
    billsEstimated: billItems.some((b) => b.estimated),
    billItems,
    hasOverall,
    recurringMode,
    categories: categoriesInput,
    plan,
    carriedCushionReserved,
    breakdown,
  };
}

/** The budget editor's averages without needing a payday cycle. */
export async function getCategoryAverages(financialMonth: FinancialMonthConfig): Promise<Record<number, number>> {
  const map = await categoryAverages(financialMonth);
  return Object.fromEntries(map);
}
