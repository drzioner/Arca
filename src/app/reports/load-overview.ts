import { cache } from "react";
import { db } from "@/db";
import { banks, categories } from "@/db/schema";
import { getBudgetOverview } from "@/lib/budget-overview";
import { getBudgetRecurringMode } from "@/lib/app-settings";
import { getBillStatuses, UPCOMING_TYPES } from "@/lib/bill-status";
import { getFreeMoneyState } from "@/lib/free-money";
import { libreNow } from "@/lib/libre-now";
import { currentFinancialMonth, daysInclusive, shiftDate, todayStr, type FinancialMonthConfig } from "@/lib/date-range";
import { loadMovements, type Movement } from "@/lib/money-flow";
import { isSpendingKind, moneyTotals } from "@/lib/money-kind";
import { averagePerDay, previousPeriod, runningTotalBudget, runningTotals } from "@/lib/period-facts";
import { budgetBills, reservedBills, safeToSpend } from "@/lib/safe-to-spend";
import { roundToCents } from "@/lib/transaction-splits";
import type { CategorySpendCard } from "@/components/category-spending-row";
import { MERCHANTS, change, type AccountRow, type CalendarDay, type FlowGrain, type MerchantRow, type SafeToSpendHint } from "./overview-cards";

// ── Small helpers ─────────────────────────────────────────────────────────────

function toDateStr(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Monday = 0 … Sunday = 6. */
function mondayIndex(date: string): number {
  return (new Date(`${date}T00:00:00`).getDay() + 6) % 7;
}

/** The largest purchase, its split parts together, under the category of its largest part. */
function largestPurchase(spending: readonly Movement[]): Movement | null {
  const byTransaction = new Map<number, Movement[]>();
  for (const m of spending) byTransaction.set(m.transactionId, [...(byTransaction.get(m.transactionId) ?? []), m]);
  let largest: Movement | null = null;
  for (const parts of byTransaction.values()) {
    const amount = roundToCents(parts.reduce((sum, m) => sum + m.amount, 0));
    if (!largest || amount > largest.amount) largest = { ...parts.reduce((max, m) => (m.amount > max.amount ? m : max)), amount };
  }
  return largest;
}

/** One request, one budget overview — the heading pills and the tab share it. */
export const loadBudgetOverview = cache((financialMonth: FinancialMonthConfig) => getBudgetOverview(financialMonth).catch(() => null));

/**
 * How the period splits into chart groups: a day each for a week or less, stretches of
 * seven days from the first day up to six weeks, then calendar months, then years.
 */
function chartRanges(from: string, to: string): { grain: FlowGrain; ranges: { from: string; to: string }[] } {
  const days = daysInclusive(from, to);
  if (days <= 7) return { grain: "day", ranges: Array.from({ length: days }, (_, i) => ({ from: shiftDate(from, i), to: shiftDate(from, i) })) };
  if (days <= 42) {
    const ranges = [];
    for (let start = from; start <= to; start = shiftDate(start, 7)) {
      const end = shiftDate(start, 6);
      ranges.push({ from: start, to: end < to ? end : to });
    }
    return { grain: "week", ranges };
  }
  const months: { from: string; to: string }[] = [];
  let cursor = new Date(`${from.slice(0, 7)}-01T00:00:00`);
  while (toDateStr(cursor) <= to) {
    const first = toDateStr(cursor);
    const last = toDateStr(new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0));
    months.push({ from: first < from ? from : first, to: last < to ? last : to });
    cursor = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1);
  }
  if (months.length <= 12) return { grain: "month", ranges: months };
  const years: { from: string; to: string }[] = [];
  for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) {
    years.push({ from: `${y}-01-01` < from ? from : `${y}-01-01`, to: `${y}-12-31` > to ? to : `${y}-12-31` });
  }
  return { grain: "year", ranges: years };
}

// ── Data ────────────────────────────────────────────────────────────────────

export async function getOverviewData(from: string, to: string, financialMonth: FinancialMonthConfig, categoryIds?: number[], accounts?: string[]) {
  // A budget month is compared with the budget month before it, not just as many days back.
  const { from: prevFrom, to: prevTo } = previousPeriod(from, to, financialMonth);
  const prevDays = daysInclusive(prevFrom, prevTo);
  const today = todayStr();
  const ongoing = from <= today && today <= to;

  const [current, previous, allBanks, allCategories, budgetOverview, recurringMode, billStatuses] = await Promise.all([
    // The Categories / Accounts filters apply to both periods, so the changes against the
    // previous period stay meaningful for whatever subset is selected.
    loadMovements({ from, to, categoryIds, accounts }),
    loadMovements({ from: prevFrom, to: prevTo, categoryIds, accounts }),
    db.select().from(banks),
    db.select().from(categories),
    loadBudgetOverview(financialMonth),
    getBudgetRecurringMode(),
    // Bills still due only matter while the period is running.
    ongoing ? getBillStatuses(currentFinancialMonth(financialMonth), financialMonth, UPCOMING_TYPES) : Promise.resolve([]),
  ]);
  const excludedCategoryIds = new Set(allCategories.filter((c) => c.excludeFromSpendingRow).map((c) => c.id));

  // What counts as income and as spent (lib/money-kind.ts); the rest only changed places,
  // was saved or is waiting for its meaning.
  const counts = (m: Movement) => m.kind === "income" || isSpendingKind(m.kind);
  const relevant = current.movements.filter(counts);
  const prevRelevant = previous.movements.filter(counts);
  const { income, spent: expense, commitments, saved, unresolved } = moneyTotals(current.movements);
  const prevExpense = moneyTotals(previous.movements).spent;

  const dailyExpense = new Map<string, number>();
  const dailyIncome = new Map<string, number>();
  for (const r of relevant) {
    // The daily income curve is cash (docs/money-semantics.md): income lands on the day
    // it really arrived, even when its money counts in another month. Spending stays in
    // the period it counts in, so a hand-filed expense lines up with its month's totals.
    const day = isSpendingKind(r.kind) ? r.periodDate : r.date;
    const map = isSpendingKind(r.kind) ? dailyExpense : dailyIncome;
    map.set(day, (map.get(day) ?? 0) + r.amount);
  }
  const prevDailyExpense = new Map<string, number>();
  for (const r of prevRelevant) if (r.direction === "expense") prevDailyExpense.set(r.periodDate, (prevDailyExpense.get(r.periodDate) ?? 0) + r.amount);

  // Bills still due, by due date — expenses only, and only when they can belong to the
  // selection (no account is known for a bill, so an account filter leaves them out).
  const unpaid = billStatuses.filter((s) => s.dueDate != null && s.paid !== true && s.dueDate >= today);
  const dailyBills = new Map<string, number>();
  const estimatedDays = new Set<string>();
  if (!accounts?.length) {
    for (const s of unpaid) {
      const due = s.dueDate!;
      if (s.source === "card" || s.item.type === "income" || s.item.type === "savings" || due < from || due > to) continue;
      if (categoryIds?.length && (s.item.categoryId == null || !categoryIds.includes(s.item.categoryId))) continue;
      dailyBills.set(due, (dailyBills.get(due) ?? 0) + (s.amount ?? 0));
      if (s.estimated) estimatedDays.add(due);
    }
  }

  const billsDue = [...dailyBills.values()].reduce((s, v) => s + v, 0);
  // Safe to spend for the rest of the budget period, while the period on screen runs. The
  // hero's "spoken for" reserves the same bills, including ones marked paid with no movement.
  const billsForBudget = ongoing && budgetOverview ? budgetBills(billStatuses) : [];
  const figures = ongoing && budgetOverview ? safeToSpend(budgetOverview, billsForBudget, recurringMode, today) : null;
  const comparingBudget =
    figures != null && budgetOverview != null && from === budgetOverview.from && to === budgetOverview.to && !categoryIds?.length && !accounts?.length;
  const countedBills = figures && budgetOverview ? reservedBills(budgetOverview, billsForBudget, recurringMode, today) : [];
  const reservedUnrecorded = countedBills.filter((b) => b.unrecorded).reduce((s, b) => s + b.amount, 0);
  // The running-total card's lines: this period and the previous one added up day by day.
  const totals = runningTotals({
    from,
    to,
    today,
    daily: dailyExpense,
    previousDaily: prevDailyExpense,
    previousRange: { from: prevFrom, to: prevTo },
    billsDue: comparingBudget ? figures!.reserved : billsDue,
  });
  // While the period runs, the changes compare with the previous period by the same day,
  // like the spending chip, not a few days of this one with the whole of the last.
  const prevSameDayEnd = ongoing ? shiftDate(prevFrom, Math.min(totals.elapsed, prevDays) - 1) : prevTo;
  const prevIncomeSoFar = prevRelevant.filter((r) => r.direction === "income" && r.periodDate <= prevSameDayEnd).reduce((s, r) => s + r.amount, 0);
  const prevExpenseSoFar = prevRelevant.filter((r) => r.direction === "expense" && r.periodDate <= prevSameDayEnd).reduce((s, r) => s + r.amount, 0);

  const { grain, ranges } = chartRanges(from, to);
  const sumRange = (map: Map<string, number>, r: { from: string; to: string }) => {
    let total = 0;
    for (const [date, v] of map) if (date >= r.from && date <= r.to) total += v;
    return total;
  };
  const flow = ranges.map((r) => ({
    ...r,
    income: sumRange(dailyIncome, r),
    spent: sumRange(dailyExpense, r),
    bills: sumRange(dailyBills, r),
    billsEstimated: [...estimatedDays].some((date) => date >= r.from && date <= r.to),
    current: r.from <= today && today <= r.to,
    future: r.from > today,
  }));

  let hint: SafeToSpendHint | null = null;
  // The budget the hero and the running total compare the projection with: only for the budget period
  // itself and the whole of the spending, or the two figures don't measure the same.
  let budgetTarget: number | null = null;
  if (figures && budgetOverview) {
    if (comparingBudget) budgetTarget = figures.target;
    hint = {
      perDay: figures.perDay,
      amount: figures.amount,
      daysLeft: Math.max(1, daysInclusive(today < budgetOverview.from ? budgetOverview.from : today, budgetOverview.to)),
      reserved: figures.reserved,
      reservedUnrecorded,
    };
  }

  // Days left of the period on screen, for its subtitle: "hint" may run to payday instead.
  const periodDaysLeft = hint?.daysLeft ?? null;
  // While the period runs, "what is left" is Home's Libre, so the two never disagree.
  const libre = ongoing ? libreNow(await getFreeMoneyState(), today) : null;
  if (libre) {
    const short = libre.status === "short";
    const daysLeft = Math.max(1, libre.daysLeft);
    hint = {
      perDay: short ? 0 : roundToCents(libre.amount / daysLeft),
      amount: short ? -libre.amount : libre.amount,
      daysLeft,
      until: libre.until,
      reserved: hint?.reserved ?? 0,
      reservedUnrecorded: hint?.reservedUnrecorded ?? 0,
    };
  }

  // Spending by category — the actual tagged category, no parent/child roll-up.
  function byCategory(list = relevant) {
    const map = new Map<number, { categoryId: number; name: string; color: string | null; icon: string | null; total: number }>();
    for (const r of list) {
      if (r.direction !== "expense" || r.categoryId == null) continue;
      const entry = map.get(r.categoryId) ?? { categoryId: r.categoryId, name: r.categoryName ?? "", color: r.categoryColor, icon: r.categoryIcon, total: 0 };
      entry.total += r.amount;
      map.set(r.categoryId, entry);
    }
    return [...map.values()].sort((a, b) => b.total - a.total);
  }
  // The category cards reuse the dashboard's list and detail portals, so each row gets
  // the same shape, with the category budget merged in from the budget overview.
  const budgetByCategoryId = new Map((budgetOverview?.categories ?? []).map((c) => [c.categoryId, c.budget]));
  const spendingAll: CategorySpendCard[] = byCategory().map((c) => {
    const budget = budgetByCategoryId.get(c.categoryId) ?? null;
    return {
      categoryId: c.categoryId,
      categoryName: c.name,
      color: c.color,
      icon: c.icon,
      spent: c.total,
      budget,
      pct: budget != null && budget > 0 ? c.total / budget : null,
      excluded: excludedCategoryIds.has(c.categoryId),
    };
  });

  // The same, added up per group (Housing = Rent + Energy + …) — the card's Groups view.
  const categoryById = new Map(allCategories.map((c) => [c.id, c]));
  const groupOf = (categoryId: number) => {
    const cat = categoryById.get(categoryId);
    return cat?.parentCategoryId != null ? categoryById.get(cat.parentCategoryId) : cat;
  };
  function byGroup(rows: CategorySpendCard[]): CategorySpendCard[] {
    const map = new Map<number, CategorySpendCard>();
    for (const r of rows) {
      const group = groupOf(r.categoryId);
      if (!group) continue;
      const entry = map.get(group.id) ?? { categoryId: group.id, categoryName: group.name, color: group.color, icon: group.icon, spent: 0, budget: null, pct: null, excluded: false };
      entry.spent += r.spent;
      map.set(group.id, entry);
    }
    return [...map.values()]
      .map((g) => {
        const budget = budgetByCategoryId.get(g.categoryId) ?? null;
        return { ...g, budget, pct: budget != null && budget > 0 ? g.spent / budget : null };
      })
      .sort((a, b) => b.spent - a.spent);
  }

  // What each group came to in the previous period, for the block map's changes —
  // spending without the categories hidden from spending rows, as on the card.
  function previousByGroup() {
    const out: Record<number, number> = {};
    for (const c of byCategory(prevRelevant)) {
      if (excludedCategoryIds.has(c.categoryId)) continue;
      const group = groupOf(c.categoryId);
      if (group) out[group.id] = (out[group.id] ?? 0) + c.total;
    }
    return out;
  }

  // Largest single expense, with where and when.
  const { rowById } = current;
  const expenseRows = relevant.filter((r) => r.direction === "expense");
  const largest = largestPurchase(expenseRows);
  const largestRow = largest ? rowById.get(largest.transactionId) : undefined;
  const prevLargest = largestPurchase(prevRelevant.filter((r) => r.direction === "expense"))?.amount ?? 0;

  // Top merchants: expense allocations by the transaction's merchant, with the visits.
  const merchantMap = new Map<string, { name: string; total: number; visits: Set<number>; icon: string | null; color: string | null }>();
  for (const r of expenseRows) {
    const row = rowById.get(r.transactionId);
    if (!row?.merchantName) continue;
    const entry = merchantMap.get(row.merchantName) ?? {
      name: row.merchantName,
      total: 0,
      visits: new Set<number>(),
      icon: row.merchantIcon ?? r.categoryIcon,
      color: row.merchantColor ?? r.categoryColor,
    };
    entry.total += r.amount;
    entry.visits.add(r.transactionId);
    merchantMap.set(row.merchantName, entry);
  }
  const topMerchants: MerchantRow[] = [...merchantMap.values()]
    .sort((a, b) => b.total - a.total)
    .slice(0, MERCHANTS)
    .map((m) => ({ name: m.name, total: m.total, visits: m.visits.size, icon: m.icon, color: m.color }));

  // By account, the same movements: they add up to the spending above.
  const bankByAccount = new Map(allBanks.filter((b) => b.accountNumber).map((b) => [b.accountNumber!, b]));
  const accountMap = new Map<string, AccountRow>();
  for (const row of expenseRows) {
    const key = row.account ?? "unknown";
    const bank = row.account ? bankByAccount.get(row.account) : undefined;
    const entry = accountMap.get(key) ?? { key, name: bank?.displayName ?? row.account ?? null, color: bank?.color ?? null, total: 0 };
    entry.total += row.amount;
    accountMap.set(key, entry);
  }
  const accountsSpend = [...accountMap.values()].sort((a, b) => b.total - a.total);

  // The calendar: spending per day; days after today are still to come.
  const calendar: CalendarDay[] = [];
  for (let d = from; d <= to; d = shiftDate(d, 1)) {
    calendar.push({ date: d, day: Number(d.slice(8)), spent: dailyExpense.get(d) ?? 0, today: d === today, future: d > today });
  }
  const daysElapsed = Math.max(1, daysInclusive(from, today < from ? from : today > to ? to : today));

  // Spending without a category (Needs review): the transactions and their total.
  const uncategorisedIds = new Set<number>();
  let uncategorisedAmount = 0;
  for (const r of relevant) {
    if (r.categoryId != null || r.direction === "income") continue;
    uncategorisedIds.add(r.transactionId);
    uncategorisedAmount += r.amount;
  }

  // Most active weekday, by number of transactions, and what it saw spent on average
  // over its days so far in the period.
  const weekdayCounts = new Array<number>(7).fill(0);
  for (const [, date] of new Map(relevant.map((r) => [r.transactionId, r.date]))) weekdayCounts[mondayIndex(date)]++;
  const popularDayIdx = relevant.length > 0 ? weekdayCounts.reduce((best, v, i) => (v > weekdayCounts[best] ? i : best), 0) : null;
  const popularDays = popularDayIdx != null ? calendar.filter((d) => !d.future && mondayIndex(d.date) === popularDayIdx) : [];
  const popularDayAvg = popularDays.length > 0 ? averagePerDay(popularDays.reduce((sum, d) => sum + d.spent, 0), popularDays.length) : null;

  return {
    ongoing,
    income,
    expense,
    commitments,
    saved,
    unresolved,
    prevExpense,
    prevDays,
    prevFrom,
    prevTo,
    daysElapsed,
    totals,
    budgetTarget,
    chartBudget: runningTotalBudget({ from, to, today, financialMonth, overview: budgetOverview, filtered: !!categoryIds?.length || !!accounts?.length }),
    incomeChange: change(income, prevIncomeSoFar),
    expenseChange: change(expense, prevExpenseSoFar),
    largest: largest
      ? {
          amount: largest.amount,
          name: largestRow ? largestRow.merchantName ?? largestRow.customName ?? largestRow.description : null,
          date: largest.date,
          categoryName: largest.categoryName ?? null,
          categoryIcon: largest.categoryIcon ?? null,
          categoryColor: largest.categoryColor ?? null,
          change: change(largest.amount, prevLargest),
        }
      : null,
    grain,
    flow,
    hint,
    periodDaysLeft,
    spendingAll,
    spendingVisible: spendingAll.filter((c) => !c.excluded),
    groupSpendingAll: byGroup(spendingAll),
    groupSpendingVisible: byGroup(spendingAll.filter((c) => !c.excluded)),
    previousGroups: previousByGroup(),
    budgetPeriod: budgetOverview ? { from: budgetOverview.from, to: budgetOverview.to } : { from, to },
    topMerchants,
    accountsSpend,
    calendar,
    avgExpensePerDay: averagePerDay(expense, daysElapsed),
    prevAvgExpensePerDay: prevExpense > 0 ? averagePerDay(prevExpense, prevDays) : null,
    uncategorised: { count: uncategorisedIds.size, amount: uncategorisedAmount },
    popularDayIdx,
    popularDayAvg,
  };
}
