import { db } from "@/db";
import { transactions, categories, banks } from "@/db/schema";
import { getLocale, getTranslations } from "next-intl/server";
import type { FinancialMonthConfig } from "@/lib/date-range";
import { PageTour } from "@/components/page-tour";
import { isAiFeatureOn } from "@/lib/ai-provider";
import { getDefaultCurrency } from "@/lib/app-settings";
import { getCachedSummary } from "@/lib/ai-features";
import { setCurrentCurrency } from "@/lib/format";
import { loadMonthlyReviewPreview } from "@/lib/monthly-review-data";
import { libreKey } from "@/lib/libre-now";
import { currentFinancialMonth, financialMonthForDate } from "@/lib/date-range";
import { buildSummaryFacts, isWholeFinancialMonth, monthOfPeriod } from "@/lib/period-facts";
import { getOverviewData, loadBudgetOverview } from "./load-overview";
import { SummaryCard } from "./summary-card";
import { MonthlyReviewCard } from "./monthly-review-card";
import { OverviewHero, type PeriodName } from "./overview-hero";
import { RunningTotalCard } from "./running-total-card";
import { CategoryBreakdownCard } from "./category-breakdown-card";
import { PeriodSelector } from "./period-selector";
import { AnalyticsFilterBar } from "./analytics-filter-bar";
import { TrendsPeriodSlot } from "@/app/trends/trends-tab";
import {
  CalendarCard,
  EmptyOverview,
  FlowCard,
  MerchantsCard,
  type FlowBucket,
} from "./overview-cards";

// ── Heading filters ──────────────────────────────────────────────────────────

/** The heading pills of Overview (the period, then the Categories and Accounts filters)
 *  and Trends (the filters only; its period sits in the tab row). */
export async function InsightsFilters({
  from,
  to,
  financialMonth,
  tab,
  trendsSp,
}: {
  from: string;
  to: string;
  financialMonth: FinancialMonthConfig;
  tab: "rapporten" | "trends";
  /** Trends' own period (the URL's range or from/to). */
  trendsSp?: { range?: string; from?: string; to?: string };
}) {
  const [allCategories, allBanks, budgetOverview] = await Promise.all([
    db.select().from(categories),
    db.select().from(banks),
    tab === "rapporten" ? loadBudgetOverview(financialMonth) : null,
  ]);
  return (
    <AnalyticsFilterBar
      categories={allCategories}
      banks={allBanks}
      period={
        tab === "rapporten" ? (
          <PeriodSelector
            from={from}
            to={to}
            financialMonth={financialMonth}
            budgetPeriod={budgetOverview?.budget ? { from: budgetOverview.from, to: budgetOverview.to } : null}
            tab={tab}
          />
        ) : (
          <TrendsPeriodSlot sp={trendsSp ?? {}} financialMonth={financialMonth} />
        )
      }
    />
  );
}

// ── Tab ───────────────────────────────────────────────────────────────────────

/**
 * Insights · Overview: what is spent so far against the previous period and the budget
 * (the hero), a summary, the running total against the previous period, where it went
 * by merchant, account and group, money in and out week by week and a calendar of
 * spending per day.
 */
export async function AnalyticsTab({
  from,
  to,
  financialMonth,
  categoryIds,
  accounts,
}: {
  from: string;
  to: string;
  financialMonth: FinancialMonthConfig;
  categoryIds?: number[];
  accounts?: string[];
}) {
  const [anyTransaction] = await db.select({ id: transactions.id }).from(transactions).limit(1);
  if (!anyTransaction) return <EmptyOverview />;

  const data = await getOverviewData(from, to, financialMonth, categoryIds, accounts);
  const t = await getTranslations("insights.overview");
  const locale = await getLocale();
  const dayMonth = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" });
  const date = (d: string) => new Date(`${d}T00:00:00`);
  const rangeLabel = dayMonth.formatRange(date(from), date(to));
  const savedPct = data.income > 0 && data.saved >= 0 ? Math.round((data.saved / data.income) * 100) : null;
  const popularDay =
    data.popularDayIdx != null ? new Intl.DateTimeFormat(locale, { weekday: "long" }).format(new Date(2024, 0, 1 + data.popularDayIdx)) : null;

  // Chart labels: "Week 1" … with the dates under them, the running stretch called out.
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "short" });
  const monthName = new Intl.DateTimeFormat(locale, { month: "short" });
  const buckets: FlowBucket[] = data.flow.map((b, i) => {
    const label =
      data.grain === "day"
        ? b.current
          ? t("flow.today")
          : weekday.format(date(b.from))
        : data.grain === "week"
          ? b.current
            ? t("flow.thisWeek")
            : t("flow.weekN", { n: i + 1 })
          : data.grain === "month"
            ? monthName.format(date(b.from))
            : b.from.slice(0, 4);
    const sub = data.grain === "day" ? dayMonth.format(date(b.from)) : data.grain === "week" ? dayMonth.formatRange(date(b.from), date(b.to)) : null;
    return { key: b.from, label, sub, income: b.income, spent: b.spent, bills: b.bills, billsEstimated: b.billsEstimated, current: b.current, future: b.future };
  });


  // The summary: computed facts, which the AI provider (Settings › AI) writes up when
  // its feature switch is on. "v4": the figures and the prompt changed; summaries from
  // before are never shown.
  setCurrentCurrency(await getDefaultCurrency());
  const [aiSummaryReady, aiMonthlyReviewReady] = await Promise.all([
    isAiFeatureOn("summary"),
    isAiFeatureOn("monthlyReview"),
  ]);
  const signedPct = (c: { pct: number; up: boolean } | null) => (c ? (c.up ? c.pct : -c.pct) : null);
  const summaryFacts = buildSummaryFacts({
    from,
    to,
    ongoing: data.ongoing,
    income: data.income,
    expense: data.expense,
    saved: data.saved,
    incomeChangePct: signedPct(data.incomeChange),
    expenseChangePct: signedPct(data.expenseChange),
    daysElapsed: data.daysElapsed,
    prevExpense: data.prevExpense,
    prevDays: data.prevDays,
    left: data.hint,
    groups: data.groupSpendingVisible.map((g) => ({ name: g.categoryName, spent: g.spent })),
    categories: data.spendingAll.map((c) => ({ name: c.categoryName, spent: c.spent, budget: c.budget })),
    // The five the card shows at every width, so the summary doesn't change with the layout.
    merchants: data.topMerchants.slice(0, 5).map((m) => ({ name: m.name, total: m.total, visits: m.visits })),
    largest: data.largest ? { name: data.largest.name, amount: data.largest.amount, category: data.largest.categoryName } : null,
    uncategorised: data.uncategorised.count,
  });
  const reviewMonth = isWholeFinancialMonth(from, to, financialMonth)
    ? financialMonthForDate(from, financialMonth)
    : (monthOfPeriod(from, to) ?? currentFinancialMonth(financialMonth));
  const monthlyReviewPreview = await loadMonthlyReviewPreview(reviewMonth, locale);
  // A running period's advice was written for today's "Libre": once that says something
  // else (short instead of free, a new pay cycle), it is not shown again.
  const situation = data.ongoing ? libreKey(monthlyReviewPreview.localMeta.libre) : "over";
  const summaryKey = ["v4", locale, from, to, (categoryIds ?? []).join(","), (accounts ?? []).join(","), situation, data.ongoing ? (monthlyReviewPreview.localMeta.libre?.amount ?? "") : ""].join("|");
  const cachedSummary = aiSummaryReady ? await getCachedSummary(summaryKey) : null;
  const summarySubtitle =
    data.ongoing && data.periodDaysLeft != null ? t("rangeDaysLeft", { range: rangeLabel, count: data.periodDaysLeft }) : rangeLabel;

  // Months by name in sentences ("€210 less than September"), for month-long periods.
  const nameOfMonth = (start: string, end: string): PeriodName | null => {
    const month = monthOfPeriod(start, end);
    if (!month) return null;
    const first = date(`${month}-01`);
    return {
      long: new Intl.DateTimeFormat(locale, { month: "long" }).format(first),
      short: new Intl.DateTimeFormat(locale, { month: "short" }).format(first).replace(/\.$/, ""),
    };
  };
  const month = nameOfMonth(from, to);
  const previousMonth = nameOfMonth(data.prevFrom, data.prevTo);

  // One grid, so the columns line up from row to row (xl, three columns): the hero (two
  // columns) beside the summary; the running total (two) beside the merchants, which
  // span two rows; where it went (two) under the running total; then week by week and
  // the calendar side by side over the full width. At lg (two columns) every card takes
  // the full width except that last pair, which stays 50/50.
  return (
    <div className="grid gap-5 lg:grid-cols-2 xl:grid-cols-3">
      <OverviewHero
        ongoing={data.ongoing}
        month={month}
        previousMonth={previousMonth}
        spent={data.expense}
        totals={data.totals}
        budget={data.budgetTarget}
        income={data.income}
        incomeChange={data.incomeChange}
        saved={data.saved}
        savedPct={savedPct}
        left={data.hint}
        avgPerDay={data.avgExpensePerDay}
        largest={data.largest ? { amount: data.largest.amount, name: data.largest.name, date: dayMonth.format(date(data.largest.date)) } : null}
        className="lg:col-span-2"
      />
      <SummaryCard
        facts={summaryFacts}
        aiReady={aiSummaryReady}
        cacheKey={summaryKey}
        initial={cachedSummary}
        subtitle={summarySubtitle}
        className="lg:col-span-2 xl:col-span-1"
      />

      <MonthlyReviewCard
        preview={monthlyReviewPreview}
        aiFeatureReady={aiMonthlyReviewReady}
        className="lg:col-span-2 xl:col-span-3"
      />

      <RunningTotalCard
        totals={data.totals}
        budget={data.chartBudget}
        ongoing={data.ongoing}
        monthly={data.ongoing && month != null}
        startLabel={dayMonth.format(date(from))}
        endLabel={dayMonth.format(date(to))}
        className="lg:col-span-2"
      />
      <MerchantsCard
        merchants={data.topMerchants}
        accounts={data.accountsSpend}
        spendingTotal={data.expense}
        allHref={`/transactions?from=${from}&to=${to}&direction=expense`}
        className="lg:col-span-2 xl:col-span-1 xl:row-span-2"
      />
      <CategoryBreakdownCard
        spendingVisible={data.spendingVisible}
        spendingAll={data.spendingAll}
        spendingTotal={data.expense}
        groups={{ spendingVisible: data.groupSpendingVisible, spendingAll: data.groupSpendingAll }}
        previousGroups={data.previousGroups}
        previousMonth={previousMonth?.short ?? "none"}
        uncategorised={data.uncategorised}
        ongoing={data.ongoing}
        financialMonth={financialMonth}
        budgetPeriod={data.budgetPeriod}
        className="lg:col-span-2"
      />

      <div className="grid gap-5 lg:col-span-2 lg:grid-cols-2 xl:col-span-3">
        <FlowCard buckets={buckets} grain={data.grain} hint={data.hint} />
        <CalendarCard
          days={data.calendar}
          avgPerDay={data.avgExpensePerDay}
          prevAvgPerDay={data.prevAvgExpensePerDay}
          previousMonth={previousMonth?.long ?? "none"}
          popularDay={popularDay}
          popularDayAvg={data.popularDayAvg}
        />
      </div>

      {/* Insights' tour runs on Overview, the tab it opens on, once the period has spending to show. */}
      <PageTour id="insights" ready={data.totals.elapsed > 0} />
    </div>
  );
}
