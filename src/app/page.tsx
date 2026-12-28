import { StatementGapNotice } from "@/components/statement-gap-notice";
import Link from "next/link";
import { redirect } from "next/navigation";
import { IconFileText, IconLock } from "@tabler/icons-react";
import { getLocale, getTranslations } from "next-intl/server";
import { getDateRange, financialMonthRange, currentFinancialMonth, offsetFinancialMonth, daysInclusive, todayStr } from "@/lib/date-range";
import { getFinancialMonthConfig, getBudgetRecurringMode, getDefaultCurrency, getSharedCostMode, getHomeGetStartedDismissed, getOverdraftMode } from "@/lib/app-settings";
import { getBillStatuses, UPCOMING_TYPES } from "@/lib/bill-status";
import { getBudgetOverview } from "@/lib/budget-overview";
import { budgetBills, budgetSpendByDay, safeToSpend } from "@/lib/safe-to-spend";
import { getFreeMoneyState } from "@/lib/free-money";
import { isBankCardType, totalOfAccounts } from "@/lib/account-names";
import { getBankBalances } from "@/lib/account-balances";
import { getNeedsReviewTransactions } from "@/lib/needs-review";
import { getActiveAnomalies } from "@/lib/anomalies";
import { billsDueTotal } from "@/lib/bill-amounts";
import { expectedFlowByDay } from "@/lib/expected-flow";
import { getCurrentUser, toClientUser } from "@/lib/auth";
import { accountNumberSuffix, formatEur, isInternalAccountNumber, setCurrentCurrency } from "@/lib/format";
import { DashboardReadySignal } from "@/components/dashboard-ready-signal";
import { getHomeData } from "@/app/_home/load-home";
import { HomeHero } from "@/app/_home/home-hero";
import {
  AccountsCard,
  ComingUpCard,
  IncomeSpendingCard,
  MoneyFlowCard,
  ReviewLink,
  ThisMonthCard,
  type ComingUpBill,
} from "@/app/_home/home-sections";
import { NetWorthCard } from "@/app/_home/home-net-worth";
import { loadNetWorth } from "@/app/net-worth/load-net-worth";
import { HomeRecentActivity } from "@/app/_home/home-recent-activity";
import { GetStartedCard } from "@/app/_home/get-started";
import { SetSalaryButton } from "@/app/_home/set-salary-button";
import { HomeTips } from "@/app/_home/home-tips";
import { HomeReviewCard, type HomeReviewItem } from "@/app/_home/home-review";
import { PaydayCard } from "@/app/_home/payday-card";
import { ProvisionalCard } from "@/app/_home/provisional-card";
import { APP_VERSION } from "@/lib/app-version";
import { getUpdateCheckState } from "@/lib/update-check";
import { getBuildInfo } from "@/lib/build-info";
import { countUnreadNotifications } from "@/lib/notifications";
import { NotificationsBell } from "@/app/_home/notifications-bell";
import { hasEstimate } from "@/lib/bill-groups";
import { ConceptCard } from "@/components/concept-card";
import { buildPayYourselfFirstConcept, compactConcepts } from "@/lib/money-concepts";
import { formatConceptItem } from "@/lib/money-concepts-copy";

export const dynamic = "force-dynamic";

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase() || "?";
}

/** The account's picture, or its initials. */
function Avatar({ user, size }: { user: { name: string; avatarUrl: string | null }; size: number }) {
  if (user.avatarUrl) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={user.avatarUrl} alt="" className="shrink-0 rounded-full object-cover" style={{ width: size, height: size }} />
    );
  }
  return (
    <span
      aria-hidden
      className="inline-flex shrink-0 items-center justify-center rounded-full bg-clear-peach font-clear font-extrabold text-clear-peach-ink"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.34) }}
    >
      {initials(user.name)}
    </span>
  );
}

/**
 * Home, on the Clear design. Desktop: the page heading, then Safe to spend, this
 * month's figures and income vs spending in one row, then money flow beside net worth,
 * then what is coming up and the accounts beside recent activity. Phones stack the same tree.
 * Before anything is imported it shows the get-started checklist instead.
 */
export default async function HomePage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string }>;
}) {
  const sp = await searchParams;
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const financialMonth = await getFinancialMonthConfig();
  // Home shows the current financial month unless the URL asks for another range — it
  // never inherits the shared date cookie other pages' pickers write.
  const { from, to } = getDateRange(sp, financialMonth);
  const billMonth = currentFinancialMonth(financialMonth);
  const currentMonth = financialMonthRange(financialMonth, 0);

  const [sharedCostMode, budgetRecurringMode, getStartedDismissed, overdraftMode, updates, unreadNotifications, defaultCurrency] = await Promise.all([getSharedCostMode(), getBudgetRecurringMode(), getHomeGetStartedDismissed(), getOverdraftMode(), getUpdateCheckState(), countUnreadNotifications(user.id), getDefaultCurrency()]);
  setCurrentCurrency(defaultCurrency);
  const [data, billStatuses, needsReview, anomalies, budgetOverview, bankBalances, netWorth, freeState] = await Promise.all([
    getHomeData(from, to, financialMonth),
    getBillStatuses(billMonth, financialMonth, UPCOMING_TYPES),
    getNeedsReviewTransactions(),
    getActiveAnomalies().catch(() => []),
    getBudgetOverview(financialMonth),
    getBankBalances(),
    // The same figures Insights › Net worth draws, over the last six months.
    loadNetWorth("6m", financialMonth),
    // "Libre hasta el próximo pago": null while no next payday is known (Home unchanged).
    getFreeMoneyState(financialMonth),
  ]);

  const locale = await getLocale();
  const [t, tConcepts] = await Promise.all([getTranslations("home"), getTranslations("concepts")]);
  const tForms = await getTranslations("accountForms");
  const bankTypeLabel = (v: string | null) => (isBankCardType(v) ? tForms(`bankTypes.${v}`) : tForms("bankTypes.untyped"));
  const tNav = await getTranslations("nav");
  const tSettings = await getTranslations("settings");
  const today = todayStr();
  const shortDate = (date: string) => new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).format(new Date(`${date}T12:00:00`));

  const reviewItems: HomeReviewItem[] = anomalies.map((item) => {
    if (item.kind === "doubleCharge") {
      const sameDay = !item.previousDate || item.previousDate === item.date;
      return {
        key: item.key,
        kind: item.kind,
        sentence: sameDay
          ? t("anomalies.doubleCharge.sentenceSameDay", {
              name: item.name,
              amount: formatEur(item.amount),
              date: shortDate(item.date),
            })
          : t("anomalies.doubleCharge.sentence", {
              name: item.name,
              amount: formatEur(item.amount),
              previousDate: shortDate(item.previousDate!),
              date: shortDate(item.date),
            }),
        why: t("anomalies.doubleCharge.why"),
        href: item.href,
        actionLabel: t("anomalies.viewMovements"),
      };
    }
    if (item.kind === "unusualAmount") {
      return {
        key: item.key,
        kind: item.kind,
        sentence: item.basis === "category"
          ? t("anomalies.unusualAmount.sentenceCategory", {
              name: item.name,
              category: item.categoryName ?? "",
              amount: formatEur(item.amount),
              typical: formatEur(item.referenceAmount),
            })
          : t("anomalies.unusualAmount.sentenceMerchant", {
              name: item.name,
              amount: formatEur(item.amount),
              typical: formatEur(item.referenceAmount),
            }),
        why: t("anomalies.unusualAmount.why"),
        href: item.href,
        actionLabel: t("anomalies.viewMovement"),
      };
    }
    return {
      key: item.key,
      kind: item.kind,
      sentence: t("anomalies.recurringPriceRise.sentence", {
        name: item.name,
        previous: formatEur(item.referenceAmount),
        amount: formatEur(item.amount),
        pct: item.pct ?? 0,
      }),
      why: t("anomalies.recurringPriceRise.why"),
      href: item.href,
      actionLabel: t("anomalies.viewMovement"),
    };
  });

  // Bills with a due date this financial month that aren't paid yet, soonest first.
  // Income stays on the list but out of the total — see billsDueTotal.
  const upcoming = billStatuses
    .filter((s) => s.dueDate != null && s.paid !== true)
    .sort((a, z) => (a.dueDate! < z.dueDate! ? -1 : 1));
  const comingUp: ComingUpBill[] = upcoming.map((s) => ({
    id: s.item.id,
    name: s.item.friendlyName ?? s.item.name,
    amount: s.amount ?? 0,
    estimated: s.estimated,
    minimumPayment: s.minimumPayment,
    dueDate: s.dueDate!,
    overdue: s.overdue,
    isIncome: s.item.type === "income",
    icon: s.icon,
    iconColor: s.iconColor,
    iconBackground: s.iconBackground,
  }));
  const billsDue = billsDueTotal(comingUp);
  const billsDueEstimated = hasEstimate(comingUp);
  const billsDueCount = comingUp.filter((b) => !b.isIncome).length;
  const laterBills = billsDueCount === 0 && freeState && freeState.bills > 0 ? { amount: formatEur(freeState.bills), date: shortDate(freeState.until) } : null;

  const savingsCategoryIds = new Set(data.allCategories.filter((c) => c.group === "savings").map((c) => c.id));
  const expectedFlow = expectedFlowByDay(upcoming, today, to, savingsCategoryIds);

  const hero = safeToSpend(
    budgetOverview,
    budgetBills(billStatuses),
    budgetRecurringMode,
    today,
  );
  // Spending in a category that is no part of a budget counts like uncategorised spending,
  // as in getBudgetOverview.
  const budgetCategoryIds = new Set(budgetOverview.categories.map((c) => c.categoryId));
  const budgetEntries = data.expenses.map((e) => (e.categoryId != null && !budgetCategoryIds.has(e.categoryId) ? { ...e, categoryId: null } : e));
  const spendByDay = hero ? budgetSpendByDay(budgetEntries, budgetOverview, budgetRecurringMode, today) : [];

  const accounts = bankBalances.map((b) => ({
    key: `bank-${b.id}`,
    name: b.displayName ?? (isInternalAccountNumber(b.accountNumber) ? null : b.accountNumber) ?? "—",
    type: bankTypeLabel(b.cardType),
    suffix: accountNumberSuffix(b.accountNumber),
    balance: Number(b.balance) || 0,
    overdraftLimit: b.overdraftLimit ?? 0,
  }));
  const accountsTotal = totalOfAccounts(accounts);

  const hasTransactions = data.recent.length > 0;
  // Payday is the next expected salary: an income item in the Salary category still to
  // come (not a share of a bill paid back or a small repayment), any income item when
  // none is in Salary; with no income set up yet the heading asks for it instead of
  // guessing from the month's end.
  const salaryCategoryIds = new Set(data.allCategories.filter((c) => c.configKey === "Salary").map((c) => c.id));
  const incomeStatuses = billStatuses.filter((s) => s.item.type === "income");
  const salaryStatuses = incomeStatuses.filter((s) => s.item.categoryId != null && salaryCategoryIds.has(s.item.categoryId));
  const firstOpen = (statuses: typeof incomeStatuses) =>
    statuses
      .filter((s) => s.paid !== true && s.dueDate != null && s.dueDate >= today)
      .sort((a, z) => a.dueDate!.localeCompare(z.dueDate!))[0];
  let nextSalary = firstOpen(salaryStatuses.length > 0 ? salaryStatuses : incomeStatuses);
  // This month's salary already arrived: the next payday is next month's.
  if (!nextSalary && incomeStatuses.length > 0) {
    const following = await getBillStatuses(offsetFinancialMonth(billMonth, 1), financialMonth, UPCOMING_TYPES);
    const income = following.filter((s) => s.item.type === "income");
    const salary = income.filter((s) => s.item.categoryId != null && salaryCategoryIds.has(s.item.categoryId));
    nextSalary = firstOpen(salary.length > 0 ? salary : income);
  }
  const hasSalary = billStatuses.some((s) => s.item.type === "income");
  const daysToPayday = nextSalary
    ? Math.max(0, daysInclusive(today, nextSalary.dueDate!) - 1)
    : Math.max(1, daysInclusive(today < currentMonth.from ? currentMonth.from : today, currentMonth.to));
  const daysSincePayday = freeState ? Math.max(0, daysInclusive(freeState.since, today) - 1) : null;
  const plannedMonthlySaving = data.savingsGoals.reduce((s, g) => s + (g.monthlyContribution ?? 0), 0);
  const homeConcepts = compactConcepts([
    buildPayYourselfFirstConcept({
      income: data.income > 0 ? data.income : null,
      daysToPayday: nextSalary ? daysToPayday : null,
      daysSincePayday,
      plannedMonthlySaving: plannedMonthlySaving > 0 ? plannedMonthlySaving : null,
      savedThisPeriod: data.saved,
      hasGoals: data.savingsGoals.length > 0,
    }),
  ]).map((c) => formatConceptItem(c, (key, values) => tConcepts(key, values), locale, { linkHref: "/goals" }));
  const hour = new Date().getHours();
  const greetingKey = hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening";
  const firstName = user.firstName ?? user.name.split(" ")[0];
  const longToday = new Intl.DateTimeFormat(locale, { weekday: "long", day: "numeric", month: "long" }).format(new Date());

  return (
    <div className="flex flex-col gap-5 px-4 pt-[calc(var(--sat)+16px)] font-clear text-clear-ink lg:gap-7 lg:px-8 lg:pt-7 lg:pb-12">
      <DashboardReadySignal />
      <HomeTips whatsNew={APP_VERSION} updateAvailable={updates.available && updates.latest ? updates.latest.version : null} hasContent={hasTransactions} />

      {/* Phone header — the avatar opens Settings; the bell (Notifications) sits on the right. */}
      <div className="flex items-center justify-between gap-3 lg:hidden">
        <div className="flex min-w-0 items-center gap-2.5">
          {/* A link: the settings page loads only the panel that is opened. */}
          <Link
            href="/settings"
            aria-label={tSettings("open")}
            className="inline-flex size-11 shrink-0 items-center justify-center rounded-full bg-clear-card outline-none transition-transform focus-visible:ring-3 focus-visible:ring-clear-ember/50 active:scale-[0.97]"
          >
            <Avatar user={toClientUser(user)} size={44} />
          </Link>
          <span className="flex min-w-0 flex-col leading-tight">
            <span className="text-[13px] text-clear-ink-2">{t(`greetingShort.${greetingKey}`)}</span>
            <span className="truncate text-lg font-extrabold tracking-[-0.02em]">{firstName}</span>
          </span>
        </div>
        <NotificationsBell unread={unreadNotifications} />
      </div>

      {/* Phone and tablet: the destinations the tab bar has no room for, in plain sight
          (the desktop sidebar lists them). The search overlay reaches them too. */}
      <nav aria-label={tNav("payroll")} className="flex flex-wrap gap-2.5 lg:hidden">
        <Link href="/payslips" className="inline-flex h-11 items-center gap-2 rounded-full bg-clear-card px-4 text-sm font-bold">
          <IconFileText size={20} stroke={1.9} aria-hidden />
          {tNav("payroll")}
        </Link>
        <Link href="/month-close" className="inline-flex h-11 items-center gap-2 rounded-full bg-clear-card px-4 text-sm font-bold">
          <IconLock size={20} stroke={1.9} aria-hidden />
          {tNav("monthClose")}
        </Link>
      </nav>

      {/* Heading — desktop title row; on phones only the review strip shows. */}
      <div className="flex flex-col gap-4 lg:flex-row lg:flex-wrap lg:items-end lg:justify-between">
        <div className="hidden flex-col gap-1.5 lg:flex">
          <h1 className="m-0 text-[40px] font-extrabold tracking-[-0.03em]">{t(`greeting.${greetingKey}`, { name: firstName })}</h1>
          <span className="text-base text-clear-ink-2">
            {hasSalary ? (
              t("subtitle", { date: longToday, count: daysToPayday })
            ) : (
              <>
                {longToday} ·{" "}
                <SetSalaryButton label={t("setSalary")} salaryName={t("salaryName")} />
              </>
            )}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 empty:hidden">
          <ReviewLink count={needsReview.length} />
        </div>
      </div>

      <StatementGapNotice />

      <div className="grid gap-5 lg:grid-cols-2 xl:grid-cols-3">
        <HomeHero
          figures={hero}
          resetsOn={hero ? shortDate(hero.resetsOn) : ""}
          periodRange={`${shortDate(budgetOverview.from)} – ${shortDate(budgetOverview.to)}`}
          spendByDay={spendByDay}
          free={freeState ? {
            until: shortDate(freeState.until),
            accounts: freeState.accounts,
            bills: freeState.bills,
            billsEstimated: freeState.billsEstimated,
            planReserved: freeState.breakdown.planReservation,
            amount: freeState.breakdown.amount,
            shortfall: freeState.breakdown.shortfall,
            categories: freeState.breakdown.categories,
          } : null}
        />
        <ProvisionalCard className="col-span-full lg:order-2" />
        {freeState && (
          <PaydayCard
            until={shortDate(freeState.until)}
            salaryArrived={freeState.salaryArrived}
            plan={freeState.plan}
            className="col-span-full lg:order-2"
          />
        )}
        <HomeReviewCard items={reviewItems} className="col-span-full lg:order-2" />
        {hasTransactions ? (
          <>
            <ThisMonthCard
              figures={{
                income: data.income,
                incomeChange: data.previousIncome > 0 ? (data.income - data.previousIncome) / data.previousIncome : null,
                spent: data.spent,
                fixed: data.fixed,
                commitments: data.commitments,
                unresolved: data.unresolved,
                saved: data.saved,
                billsDue,
                billsDueEstimated,
                billsDueCount,
                billsBy: shortDate(currentMonth.to),
                later: laterBills,
              }}
            />
            <div className="min-w-0 lg:col-span-2 xl:col-span-1 [&>*]:h-full">
              <IncomeSpendingCard months={data.chartMonths} />
            </div>

            {/* Money flow and net worth share a row, so they're the same height; both
                charts stretch to fill it. */}
            <div className="flex min-w-0 lg:order-3 xl:col-span-2 [&>*]:flex-1">
              <MoneyFlowCard days={data.flowDays} expected={expectedFlow} today={today} />
            </div>
            <div className="flex min-w-0 lg:order-3 [&>*]:flex-1">
              <NetWorthCard data={netWorth} />
            </div>
            {/* Coming up and the accounts share the height of recent activity equally; the
                account tiles grow to fill their card. */}
            <div className="flex min-w-0 flex-col gap-5 lg:order-3">
              <div className="flex flex-1 flex-col [&>*]:flex-1">
                <ComingUpCard bills={comingUp.slice(0, 4)} totalDue={billsDue} totalEstimated={billsDueEstimated} today={today} later={laterBills} />
              </div>
              <div className="flex flex-1 flex-col empty:hidden [&>*]:flex-1">
                <AccountsCard accounts={accounts} total={accountsTotal} overdraftMode={overdraftMode} />
              </div>
            </div>
            <div className="min-w-0 lg:order-3 xl:col-span-2">
              <HomeRecentActivity recent={data.recent} categories={data.allCategories} savingsGoals={data.savingsGoals} />
            </div>
          </>
        ) : getStartedDismissed ? null : (
          <div className="min-w-0 xl:col-span-2 [&>*]:h-full">
            <GetStartedCard
              steps={{
                imported: false,
                budget: hero != null,
                bills: data.hasRecurring,
                goal: data.savingsGoals.length > 0,
              }}
            />
          </div>
        )}
      </div>

      {hasTransactions && homeConcepts.length > 0 && <ConceptCard items={homeConcepts} />}
    </div>
  );
}
