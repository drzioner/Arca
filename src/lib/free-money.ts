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
import { roundToCents } from "@/lib/transaction-splits";
import { computeFreeBreakdown, type FreeBreakdown, type FreeCategoryInput } from "@/lib/free-money-calc";
import { loadCyclePlanState, type FreePlanState } from "@/lib/payday-plan-store";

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
  /** Financial month the cycle's last salary funds (YYYY-MM). */
  fundsMonth: string;
  /** True when the cycle started from an actual Salary movement (not just a schedule). */
  salaryArrived: boolean;
  nextPaydayName: string;
  accounts: number;
  bills: number;
  billsEstimated: boolean;
  hasOverall: boolean;
  recurringMode: Awaited<ReturnType<typeof getBudgetRecurringMode>>;
  /** Every budgetable category, with its cycle spend and limits (editor live preview too). */
  categories: FreeCategoryInput[];
  /** Confirmed payday plan for this cycle, or null when none is saved. */
  plan: FreePlanState | null;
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
  // One financial month behind covers a salary/bill due just before the cycle start.
  const monthKeys = [-1, 0, 1, 2, 3].map((ahead) => offsetFinancialMonth(current, ahead));
  const [salaryCategoryIds, cashFlow] = await Promise.all([salaryCategoryIdSet(), getCashFlowForecast(financialMonth)]);
  // Without a real starting balance the forecast judges nothing; Home has no Libre figure.
  if (!cashFlow.hasStartingBalance) return null;
  const statusMonths = await Promise.all(monthKeys.map((m) => getBillStatuses(m, financialMonth, UPCOMING_TYPES)));
  const allStatuses = flatten(statusMonths);
  const overdueSalary = overdueSalaryFrom(allStatuses, salaryCategoryIds, today);
  const next = overdueSalary ? { ...overdueSalary, dueDate: shiftDate(today, 1) } : nextPaydayFrom(allStatuses, salaryCategoryIds, today);
  if (!next?.dueDate) return null;
  const nextPayday = next.dueDate;
  const nextOccurrenceDue = overdueSalary ? overdueSalary.dueDate! : next.dueDate;

  // The last salary that arrived: only Salary-category income (not every recurring
  // income or benefit). Without one, the latest salary occurrence due before the next
  // payday still gives the cycle a start.
  const recent = await loadMovements({ from: shiftDate(today, -366), to: today, includeFundingElsewhere: true });
  const lastSalary = recent.movements
    .filter((m) => m.kind === "income" && m.categoryId != null && salaryCategoryIds.has(m.categoryId) && m.date <= today)
    .sort((a, z) => (a.date === z.date ? z.transactionId - a.transactionId : a.date < z.date ? 1 : -1))[0];
  let lastPayday: string;
  let fundsMonth: string;
  if (lastSalary) {
    lastPayday = lastSalary.date;
    fundsMonth = lastSalary.fundsMonth ?? lastSalary.date.slice(0, 7);
  } else {
    const salaries = allStatuses.filter(
      (s) =>
        s.item.type === "income" &&
        s.item.categoryId != null &&
        salaryCategoryIds.has(s.item.categoryId) &&
        s.dueDate != null &&
        s.dueDate < nextOccurrenceDue &&
        s.key !== overdueSalary?.key,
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
  // The forecast starts tomorrow, so add what it cannot list: bills due today or
  // overdue in this cycle, and bills marked paid with no movement. An unrecorded bill
  // is reserved only when its due date is on/after the latest balance set/reconciled
  // date — if the balance was entered later, the money already left and reserving it
  // would subtract it twice. Home's breakdown keeps these all in its one "bills" line.
  const extraBills: { amount: number; categoryId: number | null; estimated: boolean }[] = [];
  for (const s of allStatuses) {
    if (s.source === "card" || s.skipped || s.item.type === "income") continue;
    if (s.dueDate == null || s.amount == null || s.amount <= 0) continue;
    if (s.dueDate < lastPayday) continue;
    if (s.paid !== true) {
      if (s.dueDate <= today && s.dueDate <= cycleTo) extraBills.push({ amount: s.amount, categoryId: s.item.categoryId ?? null, estimated: s.estimated });
    } else if (s.unrecorded && s.dueDate < nextPayday && (latestBalanceDate == null || s.dueDate >= latestBalanceDate)) {
      extraBills.push({ amount: s.amount, categoryId: s.item.categoryId ?? null, estimated: s.estimated });
    }
  }
  const bills = roundToCents(
    beforePayday.reduce((s, e) => s + -e.amount, 0) + extraBills.reduce((s, b) => s + b.amount, 0),
  );
  const pending = new Map<number, number>();
  for (const event of beforePayday) {
    if (event.categoryId == null) continue;
    pending.set(event.categoryId, (pending.get(event.categoryId) ?? 0) + -event.amount);
  }
  for (const bill of extraBills) {
    if (bill.categoryId == null) continue;
    pending.set(bill.categoryId, (pending.get(bill.categoryId) ?? 0) + bill.amount);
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
  const plan = await loadCyclePlanState({
    since: lastPayday,
    cycleTo,
    cycleMovements: cycle.movements,
  });
  const breakdown = computeFreeBreakdown({
    categories: categoriesInput,
    accounts: cashFlow.current,
    bills,
    planReservation: plan?.totalReserved ?? 0,
    hasOverall,
    recurringMode,
  });

  return {
    since: lastPayday,
    until: nextPayday,
    fundsMonth,
    salaryArrived: lastSalary != null,
    nextPaydayName: next.item.friendlyName ?? next.item.name,
    accounts: cashFlow.current,
    bills,
    billsEstimated: beforePayday.some((e) => e.estimated) || extraBills.some((b) => b.estimated),
    hasOverall,
    recurringMode,
    categories: categoriesInput,
    plan,
    breakdown,
  };
}

/** The budget editor's averages without needing a payday cycle. */
export async function getCategoryAverages(financialMonth: FinancialMonthConfig): Promise<Record<number, number>> {
  const map = await categoryAverages(financialMonth);
  return Object.fromEntries(map);
}
