import { db } from "@/db";
import { categories, transactions } from "@/db/schema";
import { getBudgetStrategy, getIncomeFundingConfig } from "@/lib/app-settings";
import { loadMovements } from "@/lib/money-flow";
import { isSpendingKind, spendingKind, type SpendingKind } from "@/lib/money-kind";
import { getBillStatuses } from "@/lib/bill-status";
import { computeFundsMonth, fundsPeriodDate, SALARY_CONFIG_KEYS } from "@/lib/funding-month";
import { currentFinancialMonth, financialMonthForDate, financialMonthRangeByMonth, todayStr, type FinancialMonthConfig } from "@/lib/date-range";
import {
  biggestMovers,
  categoryMonthly,
  categoryTrend,
  dominantMerchant,
  fromFirstData,
  hasData,
  incomeStandsOut,
  keptSummary,
  monthFlows,
  monthsBefore,
  planSplit,
  trendsMonths,
  type CategoryTrend,
  type TrendsRange,
  type TrendsRow,
} from "@/lib/trends";
import { monthsWithSalaryIncome } from "@/lib/income-basis";

export interface TrendsCategory {
  id: number;
  name: string;
  color: string | null;
  icon: string | null;
  group: SpendingKind;
  trend: CategoryTrend;
  /** Share of all spending in the period, whole percent. */
  share: number;
  /** The one or two merchants most of it went to. */
  merchants: string[];
  /** A bill in this category still due in the running month (its date), when nothing was spent yet. */
  dueDate: string | null;
}

export interface MonthStats {
  income: number;
  expense: number;
  topCats: { id: number; name: string; color: string | null; icon: string | null; total: number }[];
}

/**
 * Everything Insights › Trends draws, per budget month: the months in the period and
 * the ones before it, money in and out, the key figures, the categories with their
 * trend and the biggest movers, and the two months the comparison dialog shows.
 */
export async function loadTrends({
  range,
  cmpA,
  cmpB,
  categoryIds,
  accounts,
  financialMonth,
}: {
  range: TrendsRange;
  cmpA?: string;
  cmpB?: string;
  categoryIds?: number[];
  accounts?: string[];
  financialMonth: FinancialMonthConfig;
}) {
  const current = currentFinancialMonth(financialMonth);
  // The period's months and as many before it; both are trimmed to the months that
  // have data once the rows are in (see fromFirstData).
  const window = trendsMonths(range, current, financialMonth);
  const windowBefore = monthsBefore(window);
  const running = window.at(-1) === current ? current : null;
  const startDate = financialMonthRangeByMonth(windowBefore[0], financialMonth).from;
  const endDate = financialMonthRangeByMonth(window.at(-1)!, financialMonth).to;
  const today = todayStr();

  const [allCats, strategy, [anyTransaction]] = await Promise.all([
    db.select().from(categories),
    getBudgetStrategy(),
    db.select({ id: transactions.id }).from(transactions).limit(1),
  ]);
  const catById = new Map(allCats.map((c) => [c.id, c]));

  // The heading's Categories / Accounts filters (same convention as Overview).
  const { rowById: txById, movements } = await loadMovements({ from: startDate, to: endDate, categoryIds, accounts });

  // Which budget month a date belongs to (many rows share a date).
  const monthByDate = new Map<string, string>();
  const monthOf = (date: string) => {
    let m = monthByDate.get(date);
    if (m === undefined) {
      m = financialMonthForDate(date, financialMonth);
      monthByDate.set(date, m);
    }
    return m;
  };

  const rows: (TrendsRow & { transactionId: number })[] = movements.map((m) => ({
    transactionId: m.transactionId,
    // Income counts in the month its money is available in; a spending expense counts in
    // its hand-picked budget month; everything else in the month of its real date.
    month: monthOf(m.periodDate),
    direction: m.direction,
    amount: m.amount,
    categoryId: m.categoryId,
    kind: m.kind,
    salaryLike: m.salaryLike,
  }));

  const flows = fromFirstData(monthFlows(rows, window));
  const months = flows.map((f) => f.month);
  // Only the months before that have data count, so a short history isn't diluted.
  const beforeFlows = monthFlows(rows, windowBefore).filter(hasData);
  const before = beforeFlows.map((f) => f.month);
  const hasBefore = beforeFlows.some((f) => f.expense > 0);
  const summary = keptSummary(flows, running);
  // Ratios of income only use months with salary-like income (lib/income-basis.ts):
  // a month with almost no income (no salary in it) is not enough data.
  const salaryMonths = new Set(rows.filter((r) => r.salaryLike).map((r) => r.month));
  const split = planSplit(monthsWithSalaryIncome(summary.basis, salaryMonths), strategy);
  const finishedMonths = new Set(summary.basis.map((f) => f.month));
  // What was kept and the average income only mean something over months with a salary.
  const incomeBasis = monthsWithSalaryIncome(summary.basis, salaryMonths).length > 0;
  const paid = incomeBasis ? keptSummary(flows.filter((f) => f.month === running || salaryMonths.has(f.month)), running) : summary;

  // What made the highest income month stand out: its largest one-off payment.
  let incomeNote: { month: string; name: string } | null = null;
  if (summary.peakIncome && incomeStandsOut(summary.basis, summary.peakIncome)) {
    const peakMonth = summary.peakIncome.month;
    const top = rows
      .filter((r) => r.month === peakMonth && r.kind === "income" && txById.get(r.transactionId)?.recurringItemId == null)
      .sort((a, b) => b.amount - a.amount)[0];
    const tx = top ? txById.get(top.transactionId) : null;
    const name = tx ? (tx.customName ?? tx.merchantName ?? tx.description) : null;
    if (name) incomeNote = { month: peakMonth, name };
  }

  // The running month: income still expected and bills still due (bills carry no
  // account, so an account filter leaves them out).
  const filtered = !!categoryIds?.length || !!accounts?.length;
  const [incomeStatuses, billStatuses, fundingConfig] = running && !filtered
    ? await Promise.all([
        getBillStatuses(running, financialMonth, ["income"]),
        getBillStatuses(running, financialMonth),
        getIncomeFundingConfig(),
      ])
    : [[], [], null];
  // Known unpaid, or not matched yet with its date still to come (the Budget page's rule).
  const stillDue = (s: (typeof incomeStatuses)[number]) => s.dueDate != null && (s.paid === false || (s.paid === null && s.dueDate >= today));
  // Only pending income that funds the running month belongs in expectedIncome; an
  // end-of-month salary that funds next month must not be added to this month again.
  const fundsRunningMonth = (s: (typeof incomeStatuses)[number]) => {
    if (!running || !fundingConfig || !s.dueDate) return true;
    const categoryKey = s.item.categoryId != null ? (catById.get(s.item.categoryId)?.configKey ?? null) : null;
    const salaryLike = categoryKey != null && SALARY_CONFIG_KEYS.includes(categoryKey);
    const fundsMonth = computeFundsMonth({
      date: s.dueDate,
      salaryLike,
      fundingMode: s.item.fundingMode ?? null,
      days: fundingConfig.days,
      weekendRollback: fundingConfig.weekendRollback,
      since: fundingConfig.since,
    });
    return monthOf(fundsPeriodDate(s.dueDate, fundsMonth, financialMonth)) === running;
  };
  const pendingIncome = incomeStatuses
    .filter((s) => stillDue(s) && fundsRunningMonth(s))
    .sort((a, b) => a.dueDate!.localeCompare(b.dueDate!))
    .map((s) => ({ name: s.item.name, amount: s.amount ?? 0, dueDate: s.dueDate! }));
  const dueByCategory = new Map<number, string>();
  for (const s of billStatuses) {
    if (s.item.type === "savings" || s.item.categoryId == null || !stillDue(s)) continue;
    const known = dueByCategory.get(s.item.categoryId);
    if (!known || s.dueDate! < known) dueByCategory.set(s.item.categoryId, s.dueDate!);
  }

  // Categories, each on its own (a sub-category is not merged into its group).
  const monthly = categoryMonthly(rows, months);
  const beforeMonthly = categoryMonthly(rows, before);
  const totalExpense = flows.reduce((s, f) => s + f.expense, 0);
  const merchantSpend = new Map<number, Map<string, number>>();
  const afterEntries = new Map<number, { merchant: string | null; amount: number }[]>();
  for (const r of rows) {
    if (r.categoryId == null || !monthly.has(r.categoryId)) continue;
    if (!isSpendingKind(r.kind)) continue;
    const merchant = txById.get(r.transactionId)?.merchantName ?? null;
    if (months.includes(r.month) && merchant) {
      const m = merchantSpend.get(r.categoryId) ?? new Map<string, number>();
      m.set(merchant, (m.get(merchant) ?? 0) + r.amount);
      merchantSpend.set(r.categoryId, m);
    }
    if (finishedMonths.has(r.month)) afterEntries.set(r.categoryId, [...(afterEntries.get(r.categoryId) ?? []), { merchant, amount: r.amount }]);
  }

  const cats: TrendsCategory[] = [...monthly.entries()]
    .map(([id, values]) => {
      const c = catById.get(id);
      const beforeTotal = Object.values(beforeMonthly.get(id) ?? {}).reduce((s, v) => s + v, 0);
      const trend = categoryTrend(values, months, running, beforeTotal, before.length);
      const topMerchants = [...(merchantSpend.get(id)?.entries() ?? [])].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([name]) => name);
      return {
        id,
        name: c?.name ?? "",
        color: c?.color ?? null,
        icon: c?.icon ?? null,
        group: spendingKind(c?.budgetType),
        trend,
        share: totalExpense > 0 ? Math.min(100, Math.round((trend.total / totalExpense) * 100)) : 0,
        merchants: topMerchants,
        dueDate: trend.current === 0 ? (dueByCategory.get(id) ?? null) : null,
      };
    })
    .filter((c) => c.trend.total > 0)
    .sort((a, b) => b.trend.total - a.trend.total);

  // Categories that only had spending before the period moved down to nothing.
  const gone = [...beforeMonthly.entries()]
    .filter(([id]) => !monthly.has(id))
    .map(([id, values]) => ({ id, name: catById.get(id)?.name ?? "", after: 0, before: Object.values(values).reduce((s, v) => s + v, 0) / before.length }));
  const movers = hasBefore
    ? biggestMovers([...cats.map((c) => ({ id: c.id, name: c.name, after: c.trend.avg, before: c.trend.avg - c.trend.vsBefore })), ...gone])
    : null;
  const moverReason = (id: number) => dominantMerchant(afterEntries.get(id) ?? []);

  // The comparison dialog: any two started months that are loaded, top-level categories.
  const pickable = [...windowBefore, ...window].filter((m) => m <= current);
  const latest = months.at(-1)!;
  const resolvedA = cmpA && pickable.includes(cmpA) ? cmpA : latest;
  const resolvedB = cmpB && pickable.includes(cmpB) && cmpB !== resolvedA ? cmpB : (pickable[pickable.indexOf(resolvedA) - 1] ?? windowBefore.at(-1)!);
  const rollupId = (id: number) => catById.get(id)?.parentCategoryId ?? id;
  const statsFor = (ym: string): MonthStats => {
    let income = 0;
    let expense = 0;
    const byCat = new Map<number, MonthStats["topCats"][number]>();
    for (const r of rows) {
      if (r.month !== ym) continue;
      if (r.kind === "income") income += r.amount;
      if (!isSpendingKind(r.kind)) continue;
      expense += r.amount;
      if (r.categoryId == null) continue;
      const rid = rollupId(r.categoryId);
      const c = catById.get(rid);
      const entry = byCat.get(rid) ?? { id: rid, name: c?.name ?? "", color: c?.color ?? null, icon: c?.icon ?? null, total: 0 };
      entry.total += r.amount;
      byCat.set(rid, entry);
    }
    return { income, expense, topCats: [...byCat.values()].sort((a, b) => b.total - a.total).slice(0, 8) };
  };

  return {
    hasAnyTransaction: !!anyTransaction,
    months,
    before,
    current,
    running,
    flows,
    summary: { ...summary, kept: paid.kept, avgIncome: paid.avgIncome, positive: paid.positive, finished: paid.finished },
    incomeBasis,
    split,
    strategy,
    incomeNote,
    pendingIncome,
    totalExpense,
    uncategorised: flows.reduce((s, f) => s + f.expense, 0) - cats.reduce((s, c) => s + c.trend.total, 0),
    categories: cats,
    movers: movers && {
      up: movers.up.map((m) => ({ ...m, reason: moverReason(m.id) })),
      down: movers.down.map((m) => ({ ...m, reason: moverReason(m.id) })),
      net: movers.net,
    },
    comparison: {
      cmpA: resolvedA,
      cmpB: resolvedB,
      pickable,
      statsA: statsFor(resolvedA),
      statsB: statsFor(resolvedB),
      runningBills: running && (resolvedA === running || resolvedB === running)
        ? billStatuses.filter((s) => s.item.type !== "savings" && stillDue(s)).sort((a, b) => a.dueDate!.localeCompare(b.dueDate!)).map((s) => ({ name: s.item.name, amount: s.amount ?? 0, estimated: s.estimated }))
        : null,
    },
  };
}

export type TrendsData = Awaited<ReturnType<typeof loadTrends>>;
