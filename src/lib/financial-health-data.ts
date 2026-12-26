import { db } from "@/db";
import { recurringItems, budgets, vermogenAccounts, debtRecurring } from "@/db/schema";
import { and, asc, eq, inArray, notInArray } from "drizzle-orm";
import { loadMovements } from "@/lib/money-flow";
import { isSpendingKind } from "@/lib/money-kind";
import { monthsWithSalaryIncome } from "@/lib/income-basis";
import { getBankBalances } from "@/lib/account-balances";
import { cardDebtsOnce } from "@/lib/card-debts";
import { getDebtSummary } from "@/lib/debt-calculations";
import { instalmentOn } from "@/lib/debt-terms";
import { getBudgetRecurringMode, getFinancialMonthConfig, getSharedCostMode } from "@/lib/app-settings";
import { recurringCountsToward } from "@/lib/safe-to-spend";
import { toMonthly } from "@/lib/format";
import { loadRecurringEstimates, withEstimates } from "@/lib/recurring-estimate";
import {
  currentFinancialMonth,
  financialMonthRangeByMonth,
  offsetFinancialMonth,
  type FinancialMonthConfig,
} from "@/lib/date-range";
import {
  scoreFinancialHealth,
  type FinancialHealthResult,
  type HealthMetrics,
  type HealthStateKey,
  type HealthCategoryKey,
} from "@/lib/financial-health";

// ─── Measuring the Financial Health metrics from real Arca data ──────────────
//
// The only module that reads the database for the health score; the scoring rules
// themselves live in financial-health.ts and stay pure. Nothing here invents a
// value: every metric that can't be measured from what the user has actually
// recorded comes back as null, and the scorer normalizes it away.

/** How many completed financial months the trailing metrics look back over. */
export const HEALTH_WINDOW_MONTHS = 6;

/** Income stability needs a real series before a variation figure means anything. */
const MIN_MONTHS_FOR_STABILITY = 3;

/** Asset account types that count as "liquid" for emergency-fund cover. Investments
 * (beleggingen) and possessions (bezitting) are deliberately excluded — they aren't
 * money you can reach this week. */
const LIQUID_VERMOGEN_TYPES = ["spaarrekening", "betaalrekening", "gezamenlijk"];

/** Recurring item types that are commitments going out. Mirrors the Forecast page's
 * EXPENSE_TYPES; "income" recurring items are the counterpart and never counted here. */
const RECURRING_EXPENSE_TYPES = ["bill", "subscription", "debt", "plan"];

export interface MonthTotals {
  month: string; // YYYY-MM (financial month)
  income: number;
  expenses: number;
  /** Variable-category spend only — what the overall budget is compared against. */
  variableSpend: number;
}

export interface FinancialHealthSnapshotInput {
  score: number | null;
  netWorth: number | null;
  savingsRate: number | null;
}

export interface FinancialHealth extends FinancialHealthResult {
  metrics: HealthMetrics;
  /** Liquid savings available for emergency cover, or null when no liquid account exists. */
  liquidSavings: number | null;
  /** Average monthly essential spending (needs + commitments) across active months, or null. */
  avgEssentialMonthly: number | null;
  /** Per-month totals behind the trailing metrics, oldest first. */
  monthTotals: MonthTotals[];
  /** The months whose income is salary-like (the basis of the income ratios). */
  incomeMonths: string[];
}

// ─── Window helpers ──────────────────────────────────────────────────────────

/**
 * The completed financial months the metrics are measured over, oldest first.
 * The current month is excluded: it is always partial, and a half-finished month
 * would drag the savings rate and income stability around for no real reason.
 */
function windowMonths(financialMonth: FinancialMonthConfig): string[] {
  const current = currentFinancialMonth(financialMonth);
  const list: string[] = [];
  for (let offset = HEALTH_WINDOW_MONTHS; offset >= 1; offset--) {
    list.push(offsetFinancialMonth(current, -offset));
  }
  return list;
}

/** Population coefficient of variation (σ ÷ mean). Null when it isn't defined. */
function coefficientOfVariation(values: number[]): number | null {
  if (values.length < 2) return null;
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  if (mean <= 0) return null;
  const variance = values.reduce((s, v) => s + (v - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance) / mean;
}

// ─── Per-month income / expense totals ───────────────────────────────────────

/**
 * Split-aware income and expense totals per financial month over the window.
 *
 * Income and spending are the ones every screen shows (lib/money-flow.ts), with one
 * difference on purpose: reimbursements received (Tikkie) come off that month's expenses
 * when reporting gross (netting, the expenses already shrank by them), so a shared
 * holiday costs your share in the savings rate. Spending against the budget
 * (variableSpend) stays as the budget counts it.
 */
export async function getMonthTotals(months: string[], financialMonth: FinancialMonthConfig): Promise<MonthTotals[]> {
  return (await loadMonthTotals(months, financialMonth)).totals;
}

/** Per-month totals plus which months have a salary-like income (lib/income-basis.ts). */
async function loadMonthTotals(
  months: string[],
  financialMonth: FinancialMonthConfig,
): Promise<{ totals: MonthTotals[]; salaryMonths: Set<string>; essentialByMonth: Map<string, number> }> {
  if (months.length === 0) return { totals: [], salaryMonths: new Set(), essentialByMonth: new Map() };

  const ranges = months.map((month) => ({ month, ...financialMonthRangeByMonth(month, financialMonth) }));
  const from = ranges[0].from;
  const to = ranges[ranges.length - 1].to;

  const [{ movements }, sharedCostMode, recurringMode] = await Promise.all([
    loadMovements({ from, to }),
    getSharedCostMode(),
    getBudgetRecurringMode(),
  ]);

  const totals = new Map<string, MonthTotals>(
    ranges.map((r) => [r.month, { month: r.month, income: 0, expenses: 0, variableSpend: 0 }]),
  );
  const essentialByMonth = new Map<string, number>();
  const salaryMonths = new Set<string>();

  const paidBack = new Map<string, number>();
  for (const m of movements) {
    // Income counts in the month its money is available in; everything else by date.
    const range = ranges.find((r) => m.periodDate >= r.from && m.periodDate <= r.to);
    if (!range) continue;
    const bucket = totals.get(range.month)!;
    if (m.kind === "paidBack") {
      if (sharedCostMode !== "net") paidBack.set(range.month, (paidBack.get(range.month) ?? 0) + m.amount);
    } else if (m.kind === "income") {
      bucket.income += m.amount;
      if (m.salaryLike) salaryMonths.add(range.month);
    } else if (isSpendingKind(m.kind)) {
      bucket.expenses += m.amount;
      if (m.kind === "needs" || m.kind === "commitments") {
        essentialByMonth.set(range.month, (essentialByMonth.get(range.month) ?? 0) + m.amount);
      }
      if (!m.recurring || recurringCountsToward(recurringMode, true, false)) {
        bucket.variableSpend += m.amount;
      }
    }
  }

  for (const [month, amount] of paidBack) {
    const bucket = totals.get(month)!;
    bucket.expenses = Math.max(0, bucket.expenses - amount);
  }
  return { totals: ranges.map((r) => totals.get(r.month)!), salaryMonths, essentialByMonth };
}

// ─── Liquid savings ──────────────────────────────────────────────────────────

/**
 * Money reachable in an emergency: manually-tracked savings/current asset accounts
 * plus any linked bank account marked for savings (an everyday account of type savings isn't). Returns null when the
 * user has no such account at all — an unmeasurable metric, not a zero balance, so
 * the emergency-fund category drops out of the score instead of scoring nothing.
 */
async function getLiquidSavings(): Promise<number | null> {
  const [assetAccounts, bankAccounts] = await Promise.all([
    db
      .select({ value: vermogenAccounts.value })
      .from(vermogenAccounts)
      .where(and(eq(vermogenAccounts.active, true), inArray(vermogenAccounts.type, LIQUID_VERMOGEN_TYPES))),
    getBankBalances(),
  ]);

  const savingsBanks = bankAccounts.filter((b) => b.transferKind === "savings");
  if (assetAccounts.length === 0 && savingsBanks.length === 0) return null;

  const assetTotal = assetAccounts.reduce((s, a) => s + a.value, 0);
  // A negative (overdrawn) account can't contribute negative emergency cover.
  const bankTotal = savingsBanks.reduce((s, b) => s + Math.max(0, Number(b.balance) || 0), 0);
  return Math.max(0, assetTotal + bankTotal);
}

// ─── Metrics ─────────────────────────────────────────────────────────────────

/**
 * Measures every health metric. Each one is independently guarded: a metric with
 * too little data behind it returns null rather than a misleading number.
 */
export async function getHealthMetrics(financialMonth: FinancialMonthConfig): Promise<{
  metrics: HealthMetrics;
  liquidSavings: number | null;
  avgEssentialMonthly: number | null;
  monthTotals: MonthTotals[];
  incomeMonths: string[];
}> {
  const months = windowMonths(financialMonth);

  const [{ totals: monthTotals, salaryMonths, essentialByMonth }, liquidSavings, budgetRows, storedRecurring, debtSummary, bankBalances, estimates] = await Promise.all([
    loadMonthTotals(months, financialMonth),
    getLiquidSavings(),
    // Same "first active row wins" rule as getBudgetOverview, so the Health tab is
    // always measuring against the budget the Budget portal shows.
    db.select().from(budgets).where(eq(budgets.active, true)).orderBy(asc(budgets.id)).limit(1),
    // Debt payments are the debt ratio's; leaving them (and bills that pay a debt) out
    // here keeps them from counting twice.
    db
      .select({ id: recurringItems.id, type: recurringItems.type, amount: recurringItems.amount, frequency: recurringItems.frequency })
      .from(recurringItems)
      .where(
        and(
          eq(recurringItems.active, true),
          inArray(recurringItems.type, RECURRING_EXPENSE_TYPES.filter((type) => type !== "debt")),
          notInArray(recurringItems.id, db.select({ id: debtRecurring.recurringItemId }).from(debtRecurring)),
        ),
      ),
    getDebtSummary(),
    getBankBalances(),
    loadRecurringEstimates(financialMonth),
  ]);
  const recurring = withEstimates(storedRecurring, estimates);

  // Only months that actually recorded something count — a stretch of empty months
  // before the user's first import would otherwise drag every average towards zero.
  const activeMonths = monthTotals.filter((m) => m.income > 0 || m.expenses > 0);
  // Ratios of income use only months with salary-like income (docs/money-semantics.md):
  // a month with a few euros of interest is not enough data, not a tiny denominator.
  const incomeMonthsList = monthsWithSalaryIncome(activeMonths, salaryMonths);
  const monthsCovered = incomeMonthsList.length;

  const totalIncome = incomeMonthsList.reduce((s, m) => s + m.income, 0);
  const totalExpenses = incomeMonthsList.reduce((s, m) => s + m.expenses, 0);
  const avgIncome = monthsCovered > 0 ? totalIncome / monthsCovered : 0;
  // Cover (months of expenses) doesn't divide by income: every active month's spending counts.
  const avgExpenses = activeMonths.length > 0 ? activeMonths.reduce((s, m) => s + m.expenses, 0) / activeMonths.length : 0;

  // ── Savings rate — aggregated across the window rather than a mean of monthly
  // ratios, so one unusually small pay month can't dominate the figure.
  const savingsRate = totalIncome > 0 ? (totalIncome - totalExpenses) / totalIncome : null;

  // ── Emergency fund — months of expenses the liquid savings cover.
  const emergencyFundMonths = liquidSavings !== null && avgExpenses > 0 ? liquidSavings / avgExpenses : null;

  // ── Budget adherence — needs an overall budget to measure against. Each month
  // scores 1 when spending landed within the limit and falls linearly to 0 at
  // double the limit; the metric is the mean across the months with spending.
  const budgetRow = budgetRows[0];
  const monthlyLimit = budgetRow
    ? budgetRow.period === "weekly"
      ? budgetRow.amount * (52 / 12)
      : budgetRow.amount
    : null;
  const budgetMonths = monthTotals.filter((m) => m.variableSpend > 0);
  const budgetAdherence =
    monthlyLimit && monthlyLimit > 0 && budgetMonths.length > 0
      ? budgetMonths.reduce((s, m) => s + Math.max(0, 1 - Math.max(0, m.variableSpend - monthlyLimit) / monthlyLimit), 0) /
        budgetMonths.length
      : null;

  // ── Recurring commitments as a share of income.
  const recurringMonthly = recurring.reduce((s, item) => s + toMonthly(item.amount, item.frequency), 0);
  const recurringRatio = avgIncome > 0 && recurring.length > 0 ? recurringMonthly / avgIncome : null;

  // ── Debt payments as a share of income. Only debts you owe that still have a
  // balance left count, deduplicated against credit card accounts just like /debts;
  // no debts at all is a real, measurable zero, not missing data.
  const debtRows = debtSummary?.debts ?? [];
  const once = cardDebtsOnce(
    bankBalances.filter((b) => !b.netWorthExcluded),
    debtRows.map((d) => ({ ...d.debt, currentBalance: d.owedBalance })),
  );
  const monthlyDebtPayments = debtRows
    .filter((d) => d.debt.direction !== "owed" && d.currentBalance > 0 && !once.skipDebts.has(d.debt.id))
    .reduce((s, d) => s + instalmentOn(d.debt, d.currentBalance), 0);
  const debtRatio = avgIncome > 0 ? monthlyDebtPayments / avgIncome : null;

  // ── Income stability — how much monthly income moves around.
  const incomeSeries = incomeMonthsList.map((m) => m.income).filter((v) => v > 0);
  const incomeVariation =
    incomeSeries.length >= MIN_MONTHS_FOR_STABILITY ? coefficientOfVariation(incomeSeries) : null;

  const essentialValues = activeMonths
    .map((m) => essentialByMonth.get(m.month) ?? 0)
    .filter((v) => v > 0);
  const avgEssentialMonthly = essentialValues.length > 0
    ? essentialValues.reduce((s, v) => s + v, 0) / essentialValues.length
    : null;

  return {
    metrics: {
      savingsRate,
      emergencyFundMonths,
      budgetAdherence,
      recurringRatio,
      debtRatio,
      incomeVariation,
      monthsCovered,
    },
    liquidSavings,
    avgEssentialMonthly,
    monthTotals,
    incomeMonths: incomeMonthsList.map((m) => m.month),
  };
}

/** The full health result — metrics, score, breakdown, opportunities and summary. */
export async function getFinancialHealth(financialMonth?: FinancialMonthConfig): Promise<FinancialHealth> {
  const config = financialMonth ?? (await getFinancialMonthConfig());
  const { metrics, liquidSavings, avgEssentialMonthly, monthTotals, incomeMonths } = await getHealthMetrics(config);
  return { ...scoreFinancialHealth(metrics), metrics, liquidSavings, avgEssentialMonthly, monthTotals, incomeMonths };
}

/** Just what the dashboard card renders — the score, its state, and the single
 * biggest improvement opportunity. */
export interface FinancialHealthSummary {
  score: number | null;
  stateKey: HealthStateKey | null;
  color: string | null;
  /** Highest-impact category to work on, or null at a perfect (or unscorable) score. */
  topOpportunity: HealthCategoryKey | null;
}

/**
 * Card-sized variant for the dashboard. Same computation as getFinancialHealth —
 * kept as its own entry point so the call site reads as intent, and so the card can
 * later be cached independently of the full page.
 */
export async function getFinancialHealthScore(
  financialMonth?: FinancialMonthConfig,
): Promise<FinancialHealthSummary> {
  const health = await getFinancialHealth(financialMonth);
  return {
    score: health.score,
    stateKey: health.state?.key ?? null,
    color: health.state?.color ?? null,
    topOpportunity: health.opportunities[0]?.key ?? null,
  };
}
