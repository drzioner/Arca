import { and, eq, inArray, isNotNull, notInArray } from "drizzle-orm";
import { db } from "@/db";
import { appSettings, banks, budgetTargets, categories, debtRecurring, recurringItems } from "@/db/schema";
import { getDefaultCurrency, getFinancialMonthConfig } from "@/lib/app-settings";
import { getActiveAnomalies } from "@/lib/anomalies";
import { generateJson, type AiResult } from "@/lib/ai-provider";
import { cardOfDebt } from "@/lib/card-debts";
import { currentFinancialMonth, financialMonthRangeByMonth, offsetFinancialMonth } from "@/lib/date-range";
import { getDebtSummary } from "@/lib/debt-calculations";
import { instalmentOn, instalmentSchedule } from "@/lib/debt-terms";
import { EMERGENCY_FUND_TARGET } from "@/lib/financial-health";
import { getFinancialHealth } from "@/lib/financial-health-data";
import { toMonthly } from "@/lib/format";
import { isSpendingKind, moneyTotals } from "@/lib/money-kind";
import { loadMovements } from "@/lib/money-flow";
import { getMonthlyFreeToSpend } from "@/lib/monthly-free-to-spend";
import { loadRecurringEstimates, withEstimates } from "@/lib/recurring-estimate";
import {
  MONTHLY_REVIEW_SCHEMA,
  buildMonthlyReviewPayload,
  buildMonthlyReviewPrompt,
  monthlyReviewCacheKey,
  toMonthlyReviewContent,
  type MonthlyReviewCategoryInput,
  type MonthlyReviewDebtInput,
  type MonthlyReviewPreview,
  type MonthlyReviewView,
} from "@/lib/monthly-review";

// Server/DB loader and cache for the opt-in monthly AI review. Reuses every existing
// Arca calculation — nothing is recomputed differently here, and no merchant,
// description, note, account number, bank name, person name, debt name or goal name is
// ever copied into the payload.

const MONTHLY_REVIEWS_KEY = "ai_monthly_reviews";
const MONTHLY_REVIEWS_KEPT = 24;
const PREVIOUS_MONTHS_WINDOW = 3;
const RECURRING_EXPENSE_TYPES = ["bill", "subscription", "plan"] as const;

interface StoredMonthlyReview extends MonthlyReviewView {
  key: string;
}

async function readStoredReviews(): Promise<Record<string, StoredMonthlyReview>> {
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, MONTHLY_REVIEWS_KEY)).limit(1);
  if (!row?.value) return {};
  try {
    const parsed = JSON.parse(row.value) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, StoredMonthlyReview> = {};
    for (const [key, entry] of Object.entries(parsed as Record<string, unknown>)) {
      if (!entry || typeof entry !== "object") continue;
      const e = entry as Record<string, unknown>;
      const content = toMonthlyReviewContent(e);
      if (!content || typeof e.createdAt !== "string" || typeof e.month !== "string" || typeof e.currency !== "string") continue;
      out[key] = {
        key,
        ...content,
        month: e.month,
        currency: e.currency,
        model: typeof e.model === "string" ? e.model : null,
        createdAt: e.createdAt,
      };
    }
    return out;
  } catch {
    return {};
  }
}

export async function getCachedMonthlyReview(cacheKey: string): Promise<MonthlyReviewView | null> {
  const stored = (await readStoredReviews())[cacheKey];
  if (!stored) return null;
  return {
    overview: stored.overview,
    observations: stored.observations,
    actions: stored.actions,
    concept: stored.concept,
    month: stored.month,
    currency: stored.currency,
    model: stored.model,
    createdAt: stored.createdAt,
  };
}

async function saveCachedMonthlyReview(cacheKey: string, review: MonthlyReviewView): Promise<void> {
  const all = await readStoredReviews();
  const next: Record<string, StoredMonthlyReview> = { ...all, [cacheKey]: { ...review, key: cacheKey } };
  const kept = Object.entries(next)
    .sort(([, a], [, z]) => z.createdAt.localeCompare(a.createdAt))
    .slice(0, MONTHLY_REVIEWS_KEPT);
  const value = JSON.stringify(Object.fromEntries(kept));
  await db
    .insert(appSettings)
    .values({ key: MONTHLY_REVIEWS_KEY, value })
    .onConflictDoUpdate({ target: appSettings.key, set: { value } });
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Loads all computed aggregates for `month` (YYYY-MM) and builds the anonymized preview + cached review. */
export async function loadMonthlyReviewPreview(month: string, locale: string): Promise<MonthlyReviewPreview> {
  const financialMonth = await getFinancialMonthConfig();
  const currency = await getDefaultCurrency();
  const { from, to } = financialMonthRangeByMonth(month, financialMonth);
  const [year, monthNumber] = month.split("-").map(Number);
  const prevMonths = Array.from({ length: PREVIOUS_MONTHS_WINDOW }, (_, i) => offsetFinancialMonth(month, -(i + 1)));
  const currentMonth = currentFinancialMonth(financialMonth);
  const cacheKey = monthlyReviewCacheKey(month, locale);

  const [
    currentMovements,
    prevMovementsList,
    allCategories,
    targets,
    storedRecurring,
    estimates,
    debtSummary,
    bankRows,
    health,
    anomalies,
    freePlan,
    cached,
  ] = await Promise.all([
    loadMovements({ from, to }),
    Promise.all(prevMonths.map((m) => loadMovements(financialMonthRangeByMonth(m, financialMonth)))),
    db
      .select({
        id: categories.id,
        name: categories.name,
        isDefault: categories.isDefault,
        configKey: categories.configKey,
        isGroup: categories.isGroup,
        group: categories.group,
      })
      .from(categories),
    db.select().from(budgetTargets).where(isNotNull(budgetTargets.categoryId)),
    // Same non-debt recurring basis as financial-health-data.ts so debt payments aren't double-counted.
    db
      .select({ id: recurringItems.id, type: recurringItems.type, amount: recurringItems.amount, frequency: recurringItems.frequency })
      .from(recurringItems)
      .where(
        and(
          eq(recurringItems.active, true),
          inArray(recurringItems.type, [...RECURRING_EXPENSE_TYPES]),
          notInArray(recurringItems.id, db.select({ id: debtRecurring.recurringItemId }).from(debtRecurring)),
        ),
      ),
    loadRecurringEstimates(financialMonth),
    getDebtSummary(),
    db
      .select({
        id: banks.id,
        cardType: banks.cardType,
        accountNumber: banks.accountNumber,
        displayName: banks.displayName,
        startingBalance: banks.startingBalance,
      })
      .from(banks),
    getFinancialHealth(financialMonth),
    getActiveAnomalies(),
    month === currentMonth ? getMonthlyFreeToSpend(financialMonth).catch(() => null) : Promise.resolve(null),
    getCachedMonthlyReview(cacheKey),
  ]);

  // Month totals (same money-kind rule as Insights and Month close).
  const totals = moneyTotals(currentMovements.movements);

  // Per-category spending for the selected month.
  const spentByCategory = new Map<number, number>();
  for (const m of currentMovements.movements) {
    if (!isSpendingKind(m.kind) || m.categoryId == null) continue;
    spentByCategory.set(m.categoryId, round2((spentByCategory.get(m.categoryId) ?? 0) + m.amount));
  }

  // Per-category average across active previous months (up to 3).
  const activePrevMaps = prevMovementsList
    .map((res) => {
      const map = new Map<number, number>();
      let hasAny = false;
      for (const m of res.movements) {
        if (!isSpendingKind(m.kind)) continue;
        hasAny = true;
        if (m.categoryId == null) continue;
        map.set(m.categoryId, (map.get(m.categoryId) ?? 0) + m.amount);
      }
      return hasAny ? map : null;
    })
    .filter((m): m is Map<number, number> => m !== null);

  // Category budgets: month-specific target wins over default (year=0, month=0).
  const defaultBudget = new Map<number, number>();
  const monthBudget = new Map<number, number>();
  for (const row of targets) {
    if (row.categoryId == null) continue;
    if (row.year === 0 && row.month === 0) defaultBudget.set(row.categoryId, row.targetAmount);
    else if (row.year === year && row.month === monthNumber) monthBudget.set(row.categoryId, row.targetAmount);
  }

  const categoryInputs: MonthlyReviewCategoryInput[] = allCategories
    .filter((c) => !c.isGroup && c.group !== "income" && c.group !== "savings")
    .map((c) => {
      const spent = spentByCategory.get(c.id) ?? 0;
      const budget = monthBudget.get(c.id) ?? defaultBudget.get(c.id) ?? null;
      const avgPrevMonths =
        activePrevMaps.length > 0
          ? round2(activePrevMaps.reduce((s, map) => s + (map.get(c.id) ?? 0), 0) / activePrevMaps.length)
          : null;
      return {
        id: c.id,
        name: c.name,
        isDefault: c.isDefault,
        configKey: c.configKey,
        spent,
        budget,
        avgPrevMonths,
        avgMonthsCount: activePrevMaps.length,
      };
    });

  // Fixed commitments (recurring expense items excluding debt-linked bills).
  const recurring = withEstimates(storedRecurring, estimates);
  const fixedMonthlyTotal = round2(recurring.reduce((s, item) => s + toMonthly(item.amount, item.frequency), 0));
  const fixedSharePct = totals.income > 0 ? Math.round((fixedMonthlyTotal / totals.income) * 100) : null;

  // Debts (only debts you owe with remaining balance).
  const debtInputs: MonthlyReviewDebtInput[] = (debtSummary?.debts ?? [])
    .filter((d) => d.debt.direction !== "owed" && d.currentBalance > 0)
    .map((d) => {
      const isCard = cardOfDebt(d.debt, bankRows) !== null;
      const instalment = instalmentOn(d.debt, d.currentBalance);
      const schedule = instalmentSchedule(d.debt, d.currentBalance);
      return {
        id: d.debt.id,
        name: d.debt.name,
        kind: isCard ? "credit card" : "loan",
        balance: d.owedBalance,
        annualRate: d.debt.interestRate ?? null,
        instalment: instalment > 0 ? instalment : null,
        monthsLeft: schedule.length > 0 ? schedule.length : null,
      };
    });

  // Pending anomalies counts (never titles, merchants, descriptions or ids).
  const anomalyCounts = {
    total: anomalies.length,
    possibleDoubleCharge: anomalies.filter((a) => a.kind === "doubleCharge").length,
    unusualAmount: anomalies.filter((a) => a.kind === "unusualAmount").length,
    recurringPriceRise: anomalies.filter((a) => a.kind === "recurringPriceRise").length,
  };

  // Free money: monthly plan when looking at the current financial month, else net cash flow (income - spending).
  const freeMoney =
    freePlan != null
      ? { amount: freePlan.free, basis: "monthlyPlan" as const }
      : totals.income > 0 || totals.spent > 0
        ? { amount: round2(totals.income - totals.spent), basis: "cashFlow" as const }
        : { amount: null, basis: null };

  const { payload, localMeta } = buildMonthlyReviewPayload({
    month,
    from,
    to,
    currency,
    locale,
    totals: {
      income: totals.income,
      spending: totals.spent,
      savings: totals.saved,
    },
    categories: categoryInputs,
    fixedCommitments: {
      monthlyTotal: fixedMonthlyTotal,
      shareOfIncomePct: fixedSharePct,
    },
    freeMoney,
    debts: debtInputs,
    savingsCushion: {
      liquidSavings: health.liquidSavings,
      monthlySpending: health.avgEssentialMonthly,
      monthsCovered: health.metrics.emergencyFundMonths,
      targetMonths: EMERGENCY_FUND_TARGET,
    },
    pendingAnomalies: anomalyCounts,
  });

  return { cacheKey, payload, localMeta, cached };
}

/** Generates a fresh monthly AI review from the exact anonymized aggregate payload and caches it. */
export async function generateMonthlyReview(month: string, locale: string): Promise<AiResult<MonthlyReviewView>> {
  const preview = await loadMonthlyReviewPreview(month, locale);
  const prompt = buildMonthlyReviewPrompt(preview.payload, locale);
  const result = await generateJson<unknown>(prompt, MONTHLY_REVIEW_SCHEMA);
  if (!result.ok) return result;
  const content = toMonthlyReviewContent(result.value);
  if (!content) return { ok: false, error: "badResponse" };
  const review: MonthlyReviewView = {
    ...content,
    month,
    currency: preview.payload.currency,
    model: result.model ?? null,
    createdAt: new Date().toISOString(),
  };
  await saveCachedMonthlyReview(preview.cacheKey, review);
  return { ok: true, value: review };
}
