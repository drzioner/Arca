"use client";

import type { LibreNow } from "@/lib/libre-now";
import { useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { IconAlertTriangle, IconCheck, IconChevronDown, IconChevronLeft, IconChevronRight, IconCoin, IconDots, IconPencil, IconPlus, IconSparkles, IconTag, IconWallet } from "@tabler/icons-react";
import { cn } from "@/lib/utils";
import { formatEur, formatEurWhole } from "@/lib/format";
import { Icon } from "@/components/icon";
import { Amount } from "@/components/clear/amount";
import { TileAmount } from "@/components/clear/tile-amount";
import { ClearCard, ClearCardHeader, ClearCardLink } from "@/components/clear/card";
import { ClearChip } from "@/components/clear/chip";
import { ClearProgress } from "@/components/clear/progress";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { setDebtMinimumPaidForMonthAction } from "@/app/debts/actions";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLinkItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { PlanSwitch } from "@/components/shell/plan-switch";
import { PageTour } from "@/components/page-tour";
import { ConceptCard } from "@/components/concept-card";
import type { MoneyConcept } from "@/lib/money-concepts";
import { formatConceptItem } from "@/lib/money-concepts-copy";
import { BillStatusControl } from "@/components/bill-status-control";
import { CategoryDetailPortal } from "@/components/category-detail-portal";
import type { FinancialMonthConfig } from "@/lib/date-range";
import type { BudgetPeriod } from "@/lib/budget-overview";
import { BUDGET_PARTS, isOverShare, type BudgetPart, type BudgetStrategy } from "@/lib/budget-parts";
import type { StrategyBase } from "@/lib/budget-strategy-base";
import type { SafeToSpend } from "@/lib/safe-to-spend";
import type { NeedsReviewSummary } from "@/lib/needs-review-summary";
import type { RecurringItem } from "@/db/schema";
import { billControl, billsTotal, foldSummary, groupBudgetBills, hasEstimate } from "@/lib/bill-groups";
import { approx } from "@/lib/amount-mode";
import { useBudgetEditor } from "./budget-editor";
import { MoneyText } from "@/components/clear/money";

export interface BudgetSuggestion {
  categoryId: number;
  name: string;
  budget: number;
  spent: number;
  pct: number;
  /** How far over budget it already is (0 when not over yet). */
  over: number;
  daysLeft: number;
  move: { fromId: number; fromName: string; fromBudget: number; fromSpent: number; amount: number } | null;
}

export interface BudgetBill {
  id: number;
  source: "recurring" | "debt" | "card";
  recurringItemId: number | null;
  debtId: number | null;
  cardId: number | null;
  name: string;
  amount: number | null;
  /** `amount` is an estimate: a variable bill not paid yet. */
  estimated: boolean;
  /** The amount changes every time: marking it paid asks what it was. */
  variable: boolean;
  icon: string | null;
  iconColor: string | null;
  iconBackground: string | null;
  /** YYYY-MM-DD; null only for a hand-made item without a due day ("This month"). */
  dueDate: string | null;
  frequency: string;
  paid: boolean;
  /** "match": a transaction matched it; "manual": marked paid by hand. */
  paidSource: "match" | "manual" | null;
  /** Has a match pattern, so Arca ticks it off itself. */
  hasPattern: boolean;
  /** The item, for "Teach Arca the pattern"; only set when it has no pattern. */
  item: RecurringItem | null;
  overdue: boolean;
  isIncome: boolean;
}

export interface BudgetViewData {
  hasBudget: boolean;
  period: BudgetPeriod;
  hasOverall: boolean;
  /** Home's safe-to-spend figures; null without a budget. */
  figures: SafeToSpend | null;
  /** Home's "Libre" while the period runs: the only figure shown as money to spend. */
  libre: LibreNow | null;
  from: string;
  to: string;
  /** Today is day `day` of `totalDays` in the budget period. */
  day: number;
  totalDays: number;
  daysLeft: number;
  /** How far through the period today is, 0–1 (the pace marker). */
  elapsed: number;
  allocated: number;
  unbudgeted: number;
  strategy: BudgetStrategy;
  /** What the split divides each month: the overall budget, else the income (strategyBase). */
  strategyBase: StrategyBase;
  actuals: BudgetStrategy;
  rows: {
    categoryId: number;
    name: string;
    icon: string | null;
    color: string | null;
    budget: number;
    spent: number;
    child: boolean;
  }[];
  suggestion: BudgetSuggestion | null;
  bills: BudgetBill[];
  billsMonth: string;
  budgetMonthName: string;
  billsMonthName: string;
  today: string;
  /** An earlier budget month, looked back at: no pace, no suggestion, nothing still to pay. */
  ended: boolean;
  /** The next expected income, also when it lands in the next financial month. */
  nextIncome: { name: string; amount: number | null; estimated: boolean; date: string } | null;
  /** Transactions without a category, for the "Needs a category" card. */
  needsReview: NeedsReviewSummary;
  /** Earlier / later budget month (?month=); "" is the current month, null is none. Null for weekly budgets. */
  periodNav: { prev: string | null; next: string | null } | null;
  /** For the category detail's period picker. */
  financialMonth: FinancialMonthConfig;
  /** Contextual money concepts ordered by priority (at most one shown). */
  concepts: MoneyConcept[];
}

const KIND_FILL: Record<BudgetPart, string> = {
  nodig: "bg-clear-primary",
  schulden: "bg-clear-rose-ink",
  willen: "bg-clear-ember",
  sparen: "bg-clear-info",
};

/** "25 Oct" in the user's locale. */
function useShortDate() {
  const locale = useLocale();
  const fmt = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" });
  return (date: string) => fmt.format(new Date(`${date}T12:00:00`));
}

function dayAfter(date: string) {
  const d = new Date(`${date}T12:00:00`);
  d.setDate(d.getDate() + 1);
  return d;
}

// ── Page ──────────────────────────────────────────────────────────────────────

/**
 * Plan · Budget. One grid: the budget (black hero), the strategy and a suggestion on
 * top; the category budgets (two columns wide) beside a stack of this month's bills and
 * "Needs a category", each at its own height. At lg (two columns) the stack sits under
 * the suggestion and the category list fills the column beside them. Phones: budget,
 * suggestion, bills, categories, then the strategy.
 */
export function BudgetView({ data }: { data: BudgetViewData }) {
  const tConcepts = useTranslations("concepts");
  const locale = useLocale();
  const conceptItems = data.concepts.map((c) =>
    formatConceptItem(c, (key, values) => tConcepts(key, values), locale, {
      linkHref: c.id === "learnFixedCommitments" ? "/settings?panel=recurring" : undefined,
    }),
  );

  return (
    <div className="flex flex-col gap-5 px-4 pt-[calc(var(--sat)+16px)] font-clear text-clear-ink lg:gap-7 lg:px-8 lg:pt-7 lg:pb-12">
      <BudgetHeader data={data} />

      <div className="grid gap-5 lg:grid-cols-2 xl:grid-cols-3">
        {data.figures ? <HeroCard data={data} figures={data.figures} /> : <EmptyHeroCard />}
        <StrategyCard strategy={data.strategy} base={data.strategyBase} actuals={data.actuals} />
        <SuggestionCard data={data} />
        {conceptItems.length > 0 && <ConceptCard items={conceptItems} className="order-2 col-span-full lg:order-none" />}
        <CategoryBudgetsCard data={data} />
        <div className="order-1 flex min-w-0 flex-col gap-5 self-start lg:order-none lg:col-start-1 xl:col-start-auto">
          <BillsCard data={data} />
          <NeedsCategoryCard summary={data.needsReview} />
        </div>
      </div>

      <PageTour id="budget" ready={data.hasBudget} />
    </div>
  );
}

// ── Header ────────────────────────────────────────────────────────────────────

function BudgetHeader({ data }: { data: BudgetViewData }) {
  const t = useTranslations("plan.budget");
  const tPlan = useTranslations("plan");
  const editor = useBudgetEditor();
  const resetDay = dayAfter(data.to).getDate();

  return (
    <div className="flex flex-col gap-4 lg:gap-[18px]">
      <div className="flex flex-wrap items-center justify-between gap-3 lg:items-end lg:gap-4">
        <div className="flex min-w-0 flex-col gap-1.5">
          <h1 className="m-0 text-[26px] font-extrabold tracking-[-0.03em] lg:text-[40px]">{tPlan("title")}</h1>
          <span className="hidden text-base text-clear-ink-2 lg:inline">
            {data.hasBudget ? t("subtitle", { period: data.period, day: resetDay }) : t("subtitleNone")}
          </span>
        </div>
        <div className="flex items-center gap-2.5">
          <Link
            href="/payday"
            className={cn(clearButtonVariants({ variant: "surface", size: "sm" }), "whitespace-nowrap")}
          >
            <IconCoin size={16} stroke={2} aria-hidden />
            {t("paydayAssistant")}
          </Link>
          {/* With a budget, Edit sits in ⋯; without one, Create budget is the action. */}
          {data.hasBudget ? (
            <MoreMenu />
          ) : (
            <>
              <button
                type="button"
                onClick={editor.openEdit}
                aria-label={t("createBudget")}
                className={cn(clearButtonVariants({ size: "icon" }), "size-12 lg:hidden")}
              >
                <IconPlus aria-hidden />
              </button>
              <button type="button" onClick={editor.openEdit} className={cn(clearButtonVariants(), "hidden lg:inline-flex")}>
                <IconPlus aria-hidden />
                {t("createBudget")}
              </button>
            </>
          )}
        </div>
      </div>

      {/* The tabs and the period on one row; the hero below says how far into it we are. */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <PlanSwitch size="sm" />
        {data.hasBudget && <PeriodStepper data={data} label={data.ended ? data.budgetMonthName : t("periodCurrent")} />}
      </div>
    </div>
  );
}

/** "‹ Currently ›" / "‹ September ›": steps through earlier budget months (?month=). */
function PeriodStepper({ data, label }: { data: BudgetViewData; label: string }) {
  const t = useTranslations("plan.budget");
  const nav = data.periodNav;
  const btn = "inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-clear-ground text-clear-ink transition-colors";
  const href = (month: string) => (month ? `/budget?month=${month}` : "/budget");
  return (
    <div data-tip-anchor="budgetPeriodNav" className="inline-flex h-[38px] items-center gap-0.5 rounded-full bg-clear-card px-[5px]">
      {nav &&
        (nav.prev != null ? (
          <Link href={href(nav.prev)} scroll={false} aria-label={t("previousPeriod")} className={cn(btn, "hover:bg-clear-line")}>
            <IconChevronLeft size={16} stroke={2.2} aria-hidden />
          </Link>
        ) : (
          <span aria-hidden className={cn(btn, "text-clear-placeholder")}>
            <IconChevronLeft size={16} stroke={2.2} />
          </span>
        ))}
      <span aria-live="polite" className={cn("text-[13px] font-bold whitespace-nowrap first-letter:uppercase", nav ? "px-1" : "px-2.5")}>
        {label}
      </span>
      {nav &&
        (nav.next != null ? (
          <Link href={href(nav.next)} scroll={false} aria-label={t("nextPeriod")} className={cn(btn, "hover:bg-clear-line")}>
            <IconChevronRight size={16} stroke={2.2} aria-hidden />
          </Link>
        ) : (
          <span aria-hidden className={cn(btn, "text-clear-placeholder")}>
            <IconChevronRight size={16} stroke={2.2} />
          </span>
        ))}
    </div>
  );
}

/** "⋯": Edit budget and the less common actions — the reset day lives in Settings. */
function MoreMenu() {
  const t = useTranslations("plan.budget");
  const editor = useBudgetEditor();
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger aria-label={t("more")} className={cn(clearButtonVariants({ variant: "surface", size: "icon" }), "size-12 lg:size-11")}>
        <IconDots aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={8} className="min-w-52 p-1.5">
        <DropdownMenuItem onClick={editor.openEdit}>
          <IconPencil aria-hidden />
          {t("editBudget")}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={editor.openAll}>
          <IconWallet aria-hidden />
          {t("editAll")}
        </DropdownMenuItem>
        <DropdownMenuLinkItem render={<Link href="/payday" />}>
          <IconCoin aria-hidden />
          {t("paydayAssistant")}
        </DropdownMenuLinkItem>
        <DropdownMenuLinkItem render={<Link href="/settings?panel=financialMonth" />}>{t("resetDay")}</DropdownMenuLinkItem>
        <DropdownMenuItem variant="destructive" disabled={editor.busy} onClick={editor.deleteBudget}>
          {t("deleteBudget")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// ── Hero ──────────────────────────────────────────────────────────────────────

function HeroCard({ data, figures }: { data: BudgetViewData; figures: SafeToSpend }) {
  const t = useTranslations("plan.budget.hero");
  const short = useShortDate();
  const { target, spent, reserved, perDay, pace, even, amount } = figures;
  // What is left once the bills still to come are paid, the figure Home and the per-day
  // tile use; an ended month has none to come.
  const left = data.ended ? target - spent : amount;
  const paceTone = data.ended ? (left >= 0 ? "mint" : "rose") : pace === "onPace" ? "mint" : pace === "fast" ? "butter" : "rose";
  const billsToCome = data.bills.filter((b) => !b.isIncome && !b.paid && b.dueDate != null && b.dueDate >= data.today).length;
  const tile = "fit-container flex min-w-0 flex-col gap-1 rounded-clear-tile px-3.5 py-3";
  const libre = data.libre;
  const missing = libre?.status === "short";

  return (
    <ClearCard hero aria-labelledby="budget-hero-title" className="gap-5">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h2 id="budget-hero-title" className="m-0 text-[17px] font-bold">
          {data.period === "weekly" ? t("titleWeekly") : t("title", { month: data.budgetMonthName })}
        </h2>
        {data.ended ? (
          <ClearChip tone={paceTone} icon={left >= 0 ? <IconCheck stroke={3} aria-hidden /> : <IconAlertTriangle stroke={2.4} aria-hidden />}>
            {left >= 0 ? t("endedUnder") : t("endedOver")}
          </ClearChip>
        ) : missing ? (
          <ClearChip tone="rose" icon={<IconAlertTriangle stroke={2.4} aria-hidden />}>
            {t("moneyMissing")}
          </ClearChip>
        ) : (
          <ClearChip tone={paceTone} icon={pace === "onPace" ? <IconCheck stroke={3} aria-hidden /> : <IconAlertTriangle stroke={2.4} aria-hidden />}>
            {t(`pace.${pace}`)}
          </ClearChip>
        )}
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
          {/* Full width: inside a wrapping row the box would shrink to nothing and the figure with it. */}
          <div className="fit-container w-full">
            <Amount value={left} fit className="text-[44px] lg:text-[52px]" />
          </div>
          <span className="text-base font-semibold text-clear-hero-ink-2">
            <MoneyText>{left >= 0 ? t("leftOf", { amount: formatEurWhole(target) }) : t("overOf", { amount: formatEurWhole(target) })}</MoneyText>
          </span>
        </span>
        <span className="text-sm text-clear-hero-ink-2">
          <MoneyText>{data.ended
            ? t("endedOn", { date: short(data.to) })
            : even >= spent
              ? t("underPace", { amount: formatEurWhole(even - spent), day: data.day })
              : t("overPace", { amount: formatEurWhole(spent - even), day: data.day })}</MoneyText>
        </span>
      </div>

      <div className="flex flex-col gap-2">
        <ClearProgress onHero value={spent / target} reserved={reserved / target} marker={data.ended ? undefined : data.elapsed} />
        <div className="flex flex-wrap justify-between gap-x-3 gap-y-1.5 text-[13px] text-clear-hero-ink-2">
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="size-2.5 rounded-[3px] bg-clear-ember" />
            <MoneyText>{t("spent", { amount: formatEur(spent) })}</MoneyText>
          </span>
          {reserved > 0 && (
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden className="clear-hatch-hero size-2.5 rounded-[3px]" />
              <MoneyText>{t("bills", { amount: approx(formatEur(reserved), figures.reservedEstimated) })}</MoneyText>
            </span>
          )}
          {!data.ended && (
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden className="h-3 w-0.5 bg-clear-hero-ink" />
              {t("today")}
            </span>
          )}
        </div>
      </div>

      <div className="mt-auto grid grid-cols-3 gap-2 lg:grid-cols-1 2xl:grid-cols-3">
        <div className={cn(tile, "fit-container bg-clear-hero-ink/8")}>
          <span className="text-[13px] text-clear-hero-ink-2">{t("allocated")}</span>
          <TileAmount value={data.allocated} className="text-[15px]" />
          <span className="text-xs leading-tight text-clear-hero-ink-2 whitespace-normal break-words">{t("categories", { count: data.rows.length })}</span>
        </div>
        {data.hasOverall ? (
          <div className={cn(tile, "fit-container bg-clear-hero-ink/8")}>
            <span className="text-[13px] text-clear-hero-ink-2">{t("free")}</span>
            <TileAmount value={target - data.allocated} className={cn("text-[15px]", target - data.allocated < 0 && "text-clear-negative")} />
            <span className="text-xs leading-tight text-clear-hero-ink-2 whitespace-normal break-words">{t("freeSub")}</span>
          </div>
        ) : (
          <div className={cn(tile, "fit-container bg-clear-hero-ink/8")}>
            <span className="text-[13px] text-clear-hero-ink-2">{t("billsLeft")}</span>
            <span className="clear-amount text-xl"><MoneyText>{approx(formatEurWhole(reserved), figures.reservedEstimated)}</MoneyText></span>
            <span className="text-xs leading-tight text-clear-hero-ink-2 whitespace-normal break-words">{t("billsLeftSub", { count: billsToCome })}</span>
          </div>
        )}
        <div className={cn(tile, "fit-container bg-clear-ember text-clear-ember-ink")}>
          {libre ? (
            <>
              <span className="text-[13px] font-semibold">{t(missing ? "missingUntil" : "freeUntil", { date: short(libre.until) })}</span>
              <span className="clear-amount text-[15px] font-bold"><MoneyText>{formatEurWhole(libre.amount)}</MoneyText></span>
              <span className="text-xs leading-tight font-semibold whitespace-normal break-words">{t("likeHome")}</span>
            </>
          ) : (
            <>
          <span className="text-[13px] font-semibold">{data.ended ? t("avgPerDay") : t("perDay")}</span>
          <TileAmount value={data.ended ? spent / data.totalDays : perDay} className="text-[15px] font-bold!" />
          <span className="text-xs leading-tight font-semibold whitespace-normal break-words">
            {data.ended ? t("overDays", { count: data.totalDays }) : t("until", { date: short(figures.resetsOn) })}
          </span>
            </>
          )}
        </div>
      </div>
    </ClearCard>
  );
}

function EmptyHeroCard() {
  const t = useTranslations("plan.budget.empty");
  const editor = useBudgetEditor();
  return (
    <ClearCard hero aria-labelledby="budget-hero-title" className="justify-between gap-5">
      <div className="flex flex-col gap-3">
        <h2 id="budget-hero-title" className="m-0 text-[17px] font-bold">{t("title")}</h2>
        <span className="clear-amount text-[52px]">—</span>
        <p className="m-0 text-[15px] leading-[1.45] text-clear-hero-ink-2">{t("body")}</p>
      </div>
      <button
        type="button"
        onClick={editor.openEdit}
        className={cn(clearButtonVariants({ size: "lg" }), "bg-clear-hero-ink text-clear-hero hover:opacity-90")}
      >
        <IconPlus aria-hidden />
        {t("create")}
      </button>
    </ClearCard>
  );
}

// ── Strategy ──────────────────────────────────────────────────────────────────

/**
 * The Needs / Commitments / Wants / Savings split, one bar per kind: the share of the base (the overall
 * budget, else the income) actually spent or saved so far (solid) over the target share
 * (hatched, ending in a tick), all on one shared scale. Kept short so the cards beside it
 * don't stretch.
 */
function StrategyCard({ strategy, base, actuals }: { strategy: BudgetStrategy; base: StrategyBase; actuals: BudgetStrategy }) {
  const t = useTranslations("plan.budget.strategy");
  const editor = useBudgetEditor();
  const income = base.amount;
  const actualPct = (k: BudgetPart) => (income > 0 ? (actuals[k] / income) * 100 : 0);
  const top = Math.max(...BUDGET_PARTS.map((k) => Math.max(strategy[k], actualPct(k))));
  // The scale runs to the next multiple of 20 (at least 60%), so short bars stay readable.
  const scale = Math.min(100, Math.max(60, Math.ceil(top / 20) * 20));
  const pos = (pct: number) => `${Math.min(100, (pct / scale) * 100)}%`;
  const share = (pct: number) => formatEurWhole((income * pct) / 100);

  return (
    <ClearCard data-tip-anchor="budgetStrategy" aria-labelledby="budget-strategy-title" className="order-3 gap-4 lg:order-none">
      <ClearCardHeader
        title={<span id="budget-strategy-title">{t("title")}</span>}
        subtitle={t("subtitle")}
        action={
          <ClearChip>
            {BUDGET_PARTS.map((k) => strategy[k]).join(" / ")}
          </ClearChip>
        }
      />
      <div className="flex flex-col gap-3">
        {BUDGET_PARTS.map((k) => {
          const actual = actualPct(k);
          const over = isOverShare(k, actual, strategy[k]);
          return (
            <div key={k} className="flex flex-col gap-1.5">
              <div className="flex items-baseline justify-between gap-2 text-sm">
                <span className="truncate font-bold">
                  {t(k)} <span className="font-semibold text-clear-muted">· <MoneyText>{formatEurWhole(actuals[k])}</MoneyText></span>
                </span>
                <span className="shrink-0 tabular-nums text-clear-ink-2">
                  {t.rich("of", {
                    actual: `${Math.round(actual)}%`,
                    target: `${strategy[k]}%`,
                    b: (c) => <b className={cn("text-[15px]", over ? "text-clear-negative" : "text-clear-ink")}>{c}</b>,
                  })}
                </span>
              </div>
              <span aria-hidden className="relative block h-2.5 rounded-full bg-clear-tile">
                <span
                  className="absolute inset-y-0 left-0 rounded-full bg-[repeating-linear-gradient(135deg,var(--clr-line)_0_3px,var(--clr-card)_3px_7px)]"
                  style={{ width: pos(strategy[k]) }}
                />
                <span className={cn("absolute inset-y-0 left-0 rounded-full", KIND_FILL[k])} style={{ width: pos(actual) }} />
                <span className="absolute -inset-y-1 w-0.5 rounded-full bg-clear-ink" style={{ left: `calc(${pos(strategy[k])} - 1px)` }} />
              </span>
            </div>
          );
        })}
      </div>
      {/* Legend right under the bars; the income split and Adjust in a tile at the foot. */}
      <div aria-hidden className="-mt-1 flex flex-wrap items-center gap-x-3.5 gap-y-1 text-xs font-semibold text-clear-ink-2">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-[18px] rounded-full bg-clear-primary" />
          {t("actual")}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-[18px] rounded-full bg-[repeating-linear-gradient(135deg,var(--clr-line)_0_2px,var(--clr-card)_2px_4px)] ring-1 ring-clear-line ring-inset" />
          {t("target")}
        </span>
      </div>
      <div className="mt-auto flex items-center justify-between gap-3 rounded-clear-tile bg-clear-tile px-4 py-3.5">
        <span className="text-sm leading-[1.45] text-clear-ink-2">
          <MoneyText>{income > 0
            ? t("onIncome", { source: base.source, income: formatEurWhole(income), needs: share(strategy.nodig), commitments: share(strategy.schulden), wants: share(strategy.willen), savings: share(strategy.sparen) })
            : t("noIncome")}</MoneyText>
        </span>
        <button type="button" onClick={editor.openStrategy} className="shrink-0 cursor-pointer text-[15px] font-bold text-clear-ember-text hover:underline">
          {t("adjust")}
        </button>
      </div>
    </ClearCard>
  );
}

// ── Suggestion ────────────────────────────────────────────────────────────────

// "Not now" hides a suggestion for this category until the next budget period. It is a
// per-browser convenience, so it lives in localStorage (guarded: it can be unavailable).
const DISMISS_KEY = "centje.budget.suggestionDismissed";
const DISMISS_EVENT = "centje-budget-suggestion";

function readDismissed() {
  try {
    return localStorage.getItem(DISMISS_KEY);
  } catch {
    return null;
  }
}

function subscribeDismissed(onChange: () => void) {
  window.addEventListener(DISMISS_EVENT, onChange);
  return () => window.removeEventListener(DISMISS_EVENT, onChange);
}

function SuggestionCard({ data }: { data: BudgetViewData }) {
  const t = useTranslations("plan.budget.suggestion");
  const editor = useBudgetEditor();
  const dismissed = useSyncExternalStore(subscribeDismissed, readDismissed, () => null);
  const s = data.suggestion;
  const dismissId = s ? `${s.categoryId}:${data.from}` : null;

  function dismiss() {
    try {
      localStorage.setItem(DISMISS_KEY, dismissId!);
    } catch {
      // Unavailable storage: the suggestion simply comes back on the next visit.
    }
    window.dispatchEvent(new Event(DISMISS_EVENT));
  }

  if (data.rows.length === 0) return <StartCard />;
  if (!s || dismissed === dismissId) return <OnTrackCard data={data} />;

  const tileClass = "fit-container flex min-w-0 flex-col gap-1 rounded-clear-tile bg-white/70 px-3.5 py-3 dark:bg-clear-card/60";
  const afterHot = s.move ? s.budget + s.move.amount - s.spent : null;
  const afterDonor = s.move ? s.move.fromBudget - s.move.amount - s.move.fromSpent : null;

  return (
    <ClearCard aria-labelledby="budget-suggestion-title" className="bg-clear-peach text-clear-ink lg:col-start-1 lg:self-start xl:col-start-auto xl:self-stretch">
      <div className="flex items-center gap-2.5">
        <span aria-hidden className="inline-flex size-9 items-center justify-center rounded-full bg-clear-card text-clear-peach-ink">
          <IconAlertTriangle size={18} stroke={2} />
        </span>
        <span className="text-sm font-bold text-clear-ink-2">{t("label")}</span>
      </div>
      <h2 id="budget-suggestion-title" className="m-0 text-2xl leading-[1.25] font-extrabold tracking-[-0.02em]">
        <MoneyText>{s.over > 0
          ? t("over", { name: s.name, amount: formatEurWhole(s.over), days: s.daysLeft })
          : t("near", { name: s.name, pct: s.pct, days: s.daysLeft })}</MoneyText>
      </h2>
      {s.move && afterHot != null && afterDonor != null && (
        <div className="grid grid-cols-2 gap-2">
          <div className={tileClass}>
            <span className="truncate text-[13px] font-bold text-clear-peach-ink">{s.name}</span>
            <span className="text-[15px] font-extrabold tabular-nums">
              <MoneyText>{t("change", { from: formatEurWhole(s.budget), to: formatEurWhole(s.budget + s.move.amount) })}</MoneyText>
            </span>
            <span className="text-xs text-clear-ink-2">
              <MoneyText>{afterHot >= 0 ? t("backOnBudget") : t("stillOver", { amount: formatEurWhole(-afterHot) })}</MoneyText>
            </span>
          </div>
          <div className={tileClass}>
            <span className="truncate text-[13px] font-bold text-clear-ink-2">{s.move.fromName}</span>
            <span className="text-[15px] font-extrabold tabular-nums">
              <MoneyText>{t("change", { from: formatEurWhole(s.move.fromBudget), to: formatEurWhole(s.move.fromBudget - s.move.amount) })}</MoneyText>
            </span>
            <span className="text-xs text-clear-ink-2"><MoneyText>{t("stillLeft", { amount: formatEurWhole(Math.max(0, afterDonor)) })}</MoneyText></span>
          </div>
        </div>
      )}
      <div className="mt-auto flex flex-wrap gap-2.5">
        {s.move ? (
          <button
            type="button"
            disabled={editor.busy}
            onClick={() => editor.moveBudget(s.move!.fromId, s.categoryId, s.move!.amount)}
            className={cn(clearButtonVariants(), "h-auto min-h-11 max-w-full py-2 text-center leading-snug whitespace-normal")}
          >
            <MoneyText>{t("move", { amount: formatEurWhole(s.move.amount), name: s.move.fromName })}</MoneyText>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => editor.openCategory(s.categoryId)}
            className={cn(clearButtonVariants(), "h-auto min-h-11 max-w-full py-2 text-center leading-snug whitespace-normal")}
          >
            {t("editCategory", { name: s.name })}
          </button>
        )}
        <button type="button" onClick={dismiss} className={cn(clearButtonVariants({ variant: "surface" }), "bg-white/70 dark:bg-clear-card/60")}>
          {t("notNow")}
        </button>
      </div>
    </ClearCard>
  );
}

/** No category runs hot: which one is closest to its limit, and which has most room. */
function OnTrackCard({ data }: { data: BudgetViewData }) {
  const t = useTranslations("plan.budget.suggestion.onTrack");
  const closest = [...data.rows].sort((a, z) => z.spent / z.budget - a.spent / a.budget)[0];
  const roomiest = [...data.rows].sort((a, z) => z.budget - z.spent - (a.budget - a.spent))[0];
  const tileClass = "fit-container flex min-w-0 flex-col gap-1 rounded-clear-tile bg-white/70 px-3.5 py-3 dark:bg-clear-card/60";
  return (
    <ClearCard aria-labelledby="budget-suggestion-title" className="bg-clear-mint text-clear-ink lg:col-start-1 lg:self-start xl:col-start-auto xl:self-stretch">
      <div className="flex items-center gap-2.5">
        <span aria-hidden className="inline-flex size-9 items-center justify-center rounded-full bg-clear-card text-clear-mint-ink">
          <IconCheck size={18} stroke={2.4} />
        </span>
        <span className="text-sm font-bold text-clear-ink-2">{t("label")}</span>
      </div>
      <h2 id="budget-suggestion-title" className="m-0 text-2xl leading-[1.25] font-extrabold tracking-[-0.02em]">
        {t("title")}
      </h2>
      <div className="mt-auto grid grid-cols-2 gap-2">
        <div className={tileClass}>
          <span className="text-xs text-clear-ink-2">{t("closest")}</span>
          <span className="truncate text-[15px] font-extrabold">{closest.name}</span>
          <span className="text-xs font-bold text-clear-mint-ink">{t("used", { pct: Math.round((closest.spent / closest.budget) * 100) })}</span>
        </div>
        <div className={tileClass}>
          <span className="text-xs text-clear-ink-2">{t("room")}</span>
          <span className="truncate text-[15px] font-extrabold">{roomiest.name}</span>
          <span className="text-xs font-bold text-clear-mint-ink"><MoneyText>{t("left", { amount: formatEurWhole(roomiest.budget - roomiest.spent) })}</MoneyText></span>
        </div>
      </div>
    </ClearCard>
  );
}

/** No category budgets yet: suggestions need them. */
function StartCard() {
  const t = useTranslations("plan.budget.suggestion.start");
  const editor = useBudgetEditor();
  return (
    <ClearCard aria-labelledby="budget-suggestion-title" className="bg-clear-butter text-clear-ink lg:col-start-1 lg:self-start xl:col-start-auto xl:self-stretch">
      <div className="flex items-center gap-2.5">
        <span aria-hidden className="inline-flex size-9 items-center justify-center rounded-full bg-clear-card text-clear-butter-ink">
          <IconSparkles size={18} stroke={2} />
        </span>
        <span className="text-sm font-bold text-clear-ink-2">{t("label")}</span>
      </div>
      <h2 id="budget-suggestion-title" className="m-0 text-2xl leading-[1.25] font-extrabold tracking-[-0.02em]">
        {t("title")}
      </h2>
      <div className="mt-auto">
        <button type="button" onClick={editor.openManage} className={cn(clearButtonVariants(), "h-auto min-h-11 max-w-full py-2.5 text-center whitespace-normal")}>
          <IconPlus aria-hidden />
          {t("add")}
        </button>
      </div>
    </ClearCard>
  );
}

// ── Category budgets ──────────────────────────────────────────────────────────

function CategoryBudgetsCard({ data }: { data: BudgetViewData }) {
  const t = useTranslations("plan.budget.categories");
  const editor = useBudgetEditor();
  const [openId, setOpenId] = useState<number | null>(null);
  const opened = data.rows.find((r) => r.categoryId === openId) ?? null;
  const spent = data.rows.reduce((s, r) => s + r.spent, 0);
  const free = (data.figures?.target ?? 0) - data.allocated;

  return (
    <ClearCard aria-labelledby="budget-categories-title" className="order-2 gap-3.5 lg:order-none lg:col-start-2 lg:row-span-2 xl:col-span-2 xl:col-start-auto xl:row-span-1">
      <ClearCardHeader
        title={<span id="budget-categories-title">{t("title")}</span>}
        subtitle={<MoneyText>{data.rows.length > 0 ? t("subtitle", { spent: formatEurWhole(spent), allocated: formatEurWhole(data.allocated) }) : undefined}</MoneyText>}
        action={
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={editor.openAll}
              className={cn(clearButtonVariants({ variant: "secondary", size: "sm" }), "h-auto min-h-9 max-w-full shrink py-1.5 text-left whitespace-normal")}
            >
              {t("editAll")}
            </button>
            <button
              type="button"
              onClick={editor.openManage}
              className={cn(clearButtonVariants({ variant: "secondary", size: "sm" }), "h-auto min-h-9 max-w-full shrink py-1.5 text-left whitespace-normal")}
            >
              <IconPlus aria-hidden />
              {t("add")}
            </button>
          </div>
        }
      />

      {data.rows.length === 0 ? (
        <p className="m-0 text-sm text-clear-muted">{t("empty")}</p>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {data.rows.map((row, i) => {
            const left = row.budget - row.spent;
            const over = left < 0;
            const near = !over && row.spent / row.budget >= 0.85;
            return (
              <li key={row.categoryId} className="flex items-center gap-2 border-b border-clear-ground last:border-b-0">
                {/* The row opens the category's detail; the pencil beside it edits its budget. */}
                <button
                  type="button"
                  onClick={() => setOpenId(row.categoryId)}
                  aria-label={t("open", { name: row.name })}
                  data-tip-anchor={i === 0 ? "budgetCategoryRow" : undefined}
                  className={cn(
                    "-ml-2 flex min-h-[72px] min-w-0 flex-1 cursor-pointer items-center gap-3.5 rounded-clear-row px-2 py-2 text-left transition-shadow hover:ring-2 hover:ring-clear-ink/10",
                    row.child && "pl-8",
                  )}
                >
                  <Icon iconKey={row.icon} color={row.color} size={row.child ? "sm" : "md"} soft />
                  <span className="flex min-w-0 flex-1 flex-col gap-2">
                    <span className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                      <span className="min-w-0 truncate text-[15px] font-bold">{row.name}</span>
                      {/* Wraps to its own line on narrow phones rather than squeezing or
                          clipping the two money figures. */}
                      <span className="min-w-0 text-sm tabular-nums text-clear-ink-2">
                        <MoneyText>{t.rich("of", { spent: formatEurWhole(row.spent), budget: formatEurWhole(row.budget), b: (c) => <b className="text-clear-ink"><MoneyText>{c}</MoneyText></b> })}</MoneyText>
                      </span>
                    </span>
                    <ClearProgress
                      size="sm"
                      value={row.spent / row.budget}
                      marker={data.elapsed}
                      className="bg-clear-tile"
                      fillColor={over ? undefined : row.color ?? undefined}
                      fillClassName={over ? "bg-clear-negative-fill" : undefined}
                      markerClassName="bg-clear-ink/35"
                    />
                  </span>
                  <span className="hidden w-[104px] shrink-0 flex-col items-end gap-0.5 sm:flex">
                    <span className={cn("text-[15px] font-extrabold tabular-nums", over ? "text-clear-negative" : near ? "text-clear-warning" : "text-clear-ink-2")}>
                      <MoneyText>{over ? t("over", { amount: formatEurWhole(-left) }) : t("left", { amount: formatEurWhole(left) })}</MoneyText>
                    </span>
                    <span className="text-xs text-clear-muted"><MoneyText>{over ? t("overBudget") : data.libre?.status === "short" ? t("unspent") : t("perDay", { amount: formatEur(left / data.daysLeft) })}</MoneyText></span>
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => editor.openCategory(row.categoryId)}
                  aria-label={t("edit", { name: row.name })}
                  className={cn(clearButtonVariants({ variant: "secondary", size: "icon" }), "shrink-0")}
                >
                  <IconPencil aria-hidden />
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {data.unbudgeted > 0 && (
        <Link
          href="/transactions"
          className="mt-auto flex min-h-[68px] items-center gap-3.5 rounded-clear-tile bg-clear-tile px-4 text-clear-ink no-underline transition-shadow hover:ring-2 hover:ring-clear-ink/10"
        >
          <span aria-hidden className="inline-flex size-11 shrink-0 items-center justify-center rounded-clear-icon bg-clear-card text-clear-ink-2">
            <IconTag size={20} stroke={1.9} />
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex flex-wrap items-baseline justify-between gap-x-3">
              <span className="text-[15px] font-bold">{t("unbudgeted.title")}</span>
              <Amount value={data.unbudgeted} sign="none" className="text-[17px]" splitCents={false} />
            </span>
            {/* Never clipped: the sentence carries a money figure and a cut one reads as
                a wrong number (phones). */}
            <span className="text-[13px] text-clear-muted">
              <MoneyText>{data.hasOverall ? t("unbudgeted.bodyFree", { amount: formatEurWhole(Math.max(0, free)) }) : t("unbudgeted.body")}</MoneyText>
            </span>
          </span>
          <IconChevronRight aria-hidden size={18} stroke={2.2} className="shrink-0 text-clear-muted" />
        </Link>
      )}

      <CategoryDetailPortal
        category={opened ? { categoryId: opened.categoryId, categoryName: opened.name, color: opened.color, icon: opened.icon } : null}
        financialMonth={data.financialMonth}
        budgetPeriod={{ from: data.from, to: data.to }}
        onClose={() => setOpenId(null)}
      />
    </ClearCard>
  );
}

// ── Bills ─────────────────────────────────────────────────────────────────────

/** How many open bills the card lists before "Show N more". */
const OPEN_ROWS = 6;

/**
 * This month's bills, kept short: a paid-of-total bar, then Overdue, Coming up (by due
 * date, one without a due day last as "This month") and everything paid folded into one
 * row that opens in place. Each row ends in its status: auto, Paid or Paid?. The next
 * income sits in a mint tile at the foot. Only bills due in this month are listed.
 */
function BillsCard({ data }: { data: BudgetViewData }) {
  const t = useTranslations("plan.budget.bills");
  const tFreq = useTranslations("plan.budget.bills.frequency");
  const short = useShortDate();
  const [showAll, setShowAll] = useState(false);
  const [paidOpen, setPaidOpen] = useState(false);
  const { overdue, comingUp, paid } = groupBudgetBills(data.bills);
  const open = [...overdue, ...comingUp];
  const paidTotal = billsTotal(paid);
  const dueTotal = billsTotal(open);
  const total = paidTotal + dueTotal;
  const fold = foldSummary(paid);
  const next = data.ended ? undefined : comingUp.find((b) => b.dueDate != null && b.dueDate >= data.today);
  const days = (date: string) =>
    Math.round((new Date(`${date}T12:00:00`).getTime() - new Date(`${data.today}T12:00:00`).getTime()) / 86_400_000);
  const nextIncome = data.nextIncome;
  const empty = open.length === 0 && paid.length === 0;

  // The first open rows only; overdue ones always come first, so they are never hidden.
  const visible = showAll ? open : open.slice(0, OPEN_ROWS);
  const shownOverdue = visible.filter((b) => overdue.includes(b));
  const shownComingUp = visible.filter((b) => !overdue.includes(b));

  const subtitle = empty
    ? undefined
    : open.length === 0
      ? t("allPaid")
      : [t("stillToPay", { amount: approx(formatEur(dueTotal), hasEstimate(open)) }), next ? t("next", { name: next.name, days: days(next.dueDate!) }) : null]
          .filter(Boolean)
          .join(" · ");

  function meta(b: BudgetBill): { text: string; ink: string } {
    const freq = b.frequency !== "monthly" && FREQUENCIES.has(b.frequency) ? tFreq(b.frequency) : null;
    const withFreq = (text: string) => (freq ? `${text} · ${freq}` : text);
    if (b.paid) {
      const how = b.paidSource === "match" ? t("matched") : t("marked");
      return { text: b.dueDate ? `${how} · ${short(b.dueDate)}` : how, ink: "text-clear-muted" };
    }
    if (!b.dueDate) return { text: withFreq(t("thisMonth")), ink: "text-clear-muted" };
    const d = days(b.dueDate);
    // A date gone by with no payment seen reads the same whether or not Arca can check it.
    if (b.overdue || d < 0) return { text: withFreq(t("dueAgo", { date: short(b.dueDate), days: -d })), ink: "text-clear-ember-text" };
    if (!data.ended && d <= 3) return { text: withFreq(t("dueIn", { date: short(b.dueDate), days: d })), ink: "text-clear-ember-text" };
    return { text: withFreq(t("due", { date: short(b.dueDate) })), ink: "text-clear-muted" };
  }

  function row(b: BudgetBill) {
    const m = meta(b);
    return (
      <li key={`${b.id}-${b.dueDate}`} className="flex min-h-[52px] flex-wrap items-center gap-x-3 gap-y-1 py-1.5">
        <Icon iconKey={b.icon} color={b.iconColor} background={b.iconBackground} size="md" soft />
        <span className="flex min-w-[110px] flex-1 flex-col gap-0.5">
          <span className="text-sm leading-snug font-bold break-words whitespace-normal">{b.name}</span>
          <span className={cn("text-xs leading-snug font-semibold break-words whitespace-normal", m.ink)}>{b.estimated ? `${m.text} · ${t("estimated")}` : m.text}</span>
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-3">
          <span className={cn("shrink-0 text-right text-sm font-extrabold tabular-nums", b.paid && "text-clear-ink-2")}>
            <MoneyText>{b.amount != null ? approx(formatEur(b.amount), b.estimated) : "—"}</MoneyText>
          </span>
          <span className="flex min-w-[68px] shrink-0 justify-end">
            {b.source === "card" ? (
              <ClearChip tone="butter" className="h-7 px-2.5 text-xs font-bold">{t("estimated")}</ClearChip>
            ) : (
              <BillStatusControl
                state={billControl(b, data.today)}
                recurringItemId={b.source === "recurring" ? b.id : undefined}
                month={data.billsMonth}
                item={b.item}
                estimate={b.variable ? b.amount : undefined}
                onMark={
                  b.source === "debt" && b.debtId != null
                    ? async (paid) => !(await setDebtMinimumPaidForMonthAction(b.debtId!, paid, data.billsMonth)).error
                    : undefined
                }
              />
            )}
          </span>
        </span>
      </li>
    );
  }

  const groupLabel = "flex items-center justify-between pt-3 pb-1 text-xs font-bold";

  return (
    <ClearCard aria-labelledby="budget-bills-title" className="gap-3.5">
      <ClearCardHeader
        title={<span id="budget-bills-title">{t("title", { month: data.billsMonthName })}</span>}
        subtitle={subtitle}
        action={<ClearCardLink href="/transactions/upcoming">{t("view")}</ClearCardLink>}
      />

      {empty ? (
        <p className="m-0 text-sm text-clear-muted">{t("empty")}</p>
      ) : (
        <>
          {total > 0 && (
            <div className="flex flex-col gap-1.5">
              <ClearProgress size="sm" value={paidTotal / total} hatchRemainder fillClassName="bg-clear-primary" />
              <div className="flex justify-between gap-3 text-xs tabular-nums text-clear-muted">
                <span><MoneyText>{t("paidAmount", { amount: approx(formatEur(paidTotal), hasEstimate(paid)) })}</MoneyText></span>
                <span><MoneyText>{t("total", { amount: approx(formatEur(total), hasEstimate([...paid, ...open])) })}</MoneyText></span>
              </div>
            </div>
          )}

          <div className="flex flex-col">
            {shownOverdue.length > 0 && (
              <>
                <div className={cn(groupLabel, "text-clear-ember-text")}>{t("overdueGroup")}</div>
                <ul className="m-0 flex list-none flex-col p-0">{shownOverdue.map(row)}</ul>
              </>
            )}
            {shownComingUp.length > 0 && (
              <>
                <div className={cn(groupLabel, "text-clear-muted")}>{data.ended ? t("notPaid") : t("comingUp")}</div>
                <ul className="m-0 flex list-none flex-col p-0">{shownComingUp.map(row)}</ul>
              </>
            )}
            {open.length > OPEN_ROWS && (
              <button
                type="button"
                onClick={() => setShowAll((v) => !v)}
                className={cn(clearButtonVariants({ variant: "ghost", size: "sm" }), "mt-1 self-start")}
              >
                {showAll ? t("showLess") : t("showMore", { count: open.length - OPEN_ROWS })}
              </button>
            )}
          </div>

          {paid.length > 0 && (
            <div className="flex flex-col">
              <button
                type="button"
                aria-expanded={paidOpen}
                onClick={() => setPaidOpen((v) => !v)}
                className="flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-clear-tile bg-clear-tile px-3.5 py-2.5 text-left transition-colors hover:bg-clear-line"
              >
                <span className="shrink-0 text-[13px] font-bold">
                  <MoneyText>{t("paidFold", { count: fold.count, amount: approx(formatEur(fold.total), hasEstimate(paid)) })}</MoneyText>
                </span>
                <span className="flex min-w-0 items-center gap-1.5 text-xs text-clear-muted">
                  <span className="truncate">
                    {fold.more > 0 ? t("foldNamesMore", { names: fold.names.join(", "), count: fold.more }) : fold.names.join(", ")}
                  </span>
                  <IconChevronDown size={14} stroke={2.2} aria-hidden className={cn("shrink-0 transition-transform", paidOpen && "rotate-180")} />
                </span>
              </button>
              {paidOpen && <ul className="m-0 flex list-none flex-col p-0 pt-1">{paid.map(row)}</ul>}
            </div>
          )}
        </>
      )}

      {nextIncome && (
        <div className="mt-auto flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-clear-tile bg-clear-mint px-3.5 py-3 text-clear-mint-ink">
          <span className="shrink-0 text-[13px] font-bold">{t("nextIncomeLabel")}</span>
          {/* Wraps instead of truncating: the line carries a money figure and a clipped
              one reads as a wrong number. The span stays shrinkable at every width
              (min-w-0, never flex-none) or a long payee pushes the page wide. */}
          <span className="min-w-0 flex-1 text-right text-[13px] font-bold">
            <MoneyText>
              {nextIncome.amount != null
                ? t("nextIncomeValue", { name: nextIncome.name, date: short(nextIncome.date), amount: approx(formatEurWhole(nextIncome.amount), nextIncome.estimated) })
                : t("nextIncomeNoAmount", { name: nextIncome.name, date: short(nextIncome.date) })}
              {" · "}
              {/* Expected, not received: it counts in no total until it arrives. */}
              {t("nextIncomePending")}
            </MoneyText>
          </span>
        </div>
      )}
    </ClearCard>
  );
}

const FREQUENCIES = new Set(["daily", "weekly", "four_weekly", "every_30_days", "quarterly", "semiannual", "yearly"]);

// ── Needs a category ──────────────────────────────────────────────────────────

/** How many transactions still have no category, the merchants most of them come
 *  from, and a way to sort them. Hidden once everything has a category. */
function NeedsCategoryCard({ summary }: { summary: NeedsReviewSummary }) {
  const t = useTranslations("plan.budget.needsCategory");
  if (summary.count === 0) return null;
  return (
    <ClearCard aria-labelledby="budget-review-title" className="gap-3">
      <ClearCardHeader
        title={<span id="budget-review-title">{t("title")}</span>}
        subtitle={t("subtitle", { count: summary.count, amount: formatEurWhole(summary.total) })}
      />
      <div className="flex flex-wrap gap-1.5">
        {summary.top.map((m) => (
          <ClearChip key={m.name} tone="stone" className="h-7 max-w-full px-2.5 text-xs">
            <span className="truncate">{m.count > 1 ? t("merchantCount", { name: m.name, count: m.count }) : m.name}</span>
          </ClearChip>
        ))}
        {summary.otherMerchants > 0 && (
          <ClearChip tone="stone" className="h-7 px-2.5 text-xs">
            {t("more", { count: summary.otherMerchants })}
          </ClearChip>
        )}
      </div>
      <Link href="/transactions/needs-review" className={cn(clearButtonVariants({ variant: "secondary", size: "sm" }), "self-start")}>
        {t("sort")}
      </Link>
    </ClearCard>
  );
}
