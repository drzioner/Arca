import { createHash } from "node:crypto";
import { and, eq, inArray, isNotNull, min, notInArray } from "drizzle-orm";
import { db } from "@/db";
import { appSettings, budgetTargets, categories, debtRecurring, recurringItems, transactions } from "@/db/schema";
import { loadDebtsData } from "@/app/debts/load-debts";
import { getDefaultCurrency, getFinancialMonthConfig, getSharedCostMode } from "@/lib/app-settings";
import { getActiveAnomalies } from "@/lib/anomalies";
import { generateCheckedJson, type AiResult } from "@/lib/ai-provider";
import { currentFinancialMonth, financialMonthRangeByMonth, offsetFinancialMonth, shiftDate, todayStr } from "@/lib/date-range";
import { nominalToEffectiveAnnual } from "@/lib/debt-rate";
import { EMERGENCY_FUND_TARGET } from "@/lib/financial-health";
import { getFinancialHealth } from "@/lib/financial-health-data";
import { normalizeBudgetType, toMonthly } from "@/lib/format";
import { getFreeMoneyState } from "@/lib/free-money";
import { libreKey, libreNow } from "@/lib/libre-now";
import { isSpendingKind, moneyTotals } from "@/lib/money-kind";
import { loadMovements } from "@/lib/money-flow";
import { loadRecurringEstimates, withEstimates } from "@/lib/recurring-estimate";
import {
  MONTHLY_REVIEW_SCHEMA,
  buildMonthlyReviewPayload,
  buildMonthlyReviewPrompt,
  checkMonthlyReview,
  monthlyReviewCacheKey,
  toMonthlyReviewContent,
  type AnnualRateBasis,
  type MonthlyReviewCategoryInput,
  type MonthlyReviewDebtInput,
  type MonthlyReviewLocalDebt,
  type MonthlyReviewPayload,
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
/** A first movement this many days into a month still counts the month as whole. */
const HISTORY_GRACE_DAYS = 5;
const RECURRING_EXPENSE_TYPES = ["bill", "subscription", "plan"] as const;

interface StoredMonthlyReview extends MonthlyReviewView {
  key: string;
}

export function hashMonthlyReviewPayload(payload: MonthlyReviewPayload): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 16);
}

function parseStringMap(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

function parseLocalDebts(raw: unknown): MonthlyReviewLocalDebt[] {
  if (!Array.isArray(raw)) return [];
  const out: MonthlyReviewLocalDebt[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const d = entry as Record<string, unknown>;
    if (typeof d.label !== "string" || typeof d.name !== "string") continue;
    if (d.kind !== "loan" && d.kind !== "credit card") continue;
    if (typeof d.balance !== "number" || !Number.isFinite(d.balance)) continue;
    const annualRateBasis: AnnualRateBasis | null =
      d.annualRateBasis === "effectiveAnnual" || d.annualRateBasis === "nominal" ? d.annualRateBasis : null;
    out.push({
      label: d.label,
      name: d.name,
      kind: d.kind,
      balance: d.balance,
      annualRatePct: typeof d.annualRatePct === "number" && Number.isFinite(d.annualRatePct) ? d.annualRatePct : null,
      annualRateBasis,
      monthlyInstalment: typeof d.monthlyInstalment === "number" && Number.isFinite(d.monthlyInstalment) ? d.monthlyInstalment : null,
      monthsLeft: typeof d.monthsLeft === "number" && Number.isFinite(d.monthsLeft) ? d.monthsLeft : null,
    });
  }
  return out;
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
      if (
        !content ||
        typeof e.createdAt !== "string" ||
        typeof e.month !== "string" ||
        typeof e.currency !== "string" ||
        typeof e.payloadHash !== "string"
      ) {
        continue;
      }
      out[key] = {
        key,
        ...content,
        month: e.month,
        currency: e.currency,
        payloadHash: e.payloadHash,
        categoryPlaceholderMap: parseStringMap(e.categoryPlaceholderMap),
        debts: parseLocalDebts(e.debts),
        model: typeof e.model === "string" ? e.model : null,
        createdAt: e.createdAt,
      };
    }
    return out;
  } catch {
    return {};
  }
}

export async function getCachedMonthlyReview(cacheKey: string, currency?: string): Promise<MonthlyReviewView | null> {
  const stored = (await readStoredReviews())[cacheKey];
  if (!stored) return null;
  // Invalidate cached review whenever the household currency changes.
  if (currency && stored.currency !== currency) return null;
  return {
    overview: stored.overview,
    observations: stored.observations,
    actions: stored.actions,
    concept: stored.concept,
    month: stored.month,
    currency: stored.currency,
    payloadHash: stored.payloadHash,
    categoryPlaceholderMap: stored.categoryPlaceholderMap,
    debts: stored.debts,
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
  const inProgress = month === currentFinancialMonth(financialMonth);

  const [
    currentMovements,
    prevMovementsList,
    sharedCostMode,
    allCategories,
    targets,
    storedRecurring,
    estimates,
    debtsData,
    health,
    anomalies,
    freeState,
    firstMovement,
  ] = await Promise.all([
    loadMovements({ from, to }),
    Promise.all(prevMonths.map((m) => loadMovements(financialMonthRangeByMonth(m, financialMonth)))),
    getSharedCostMode(),
    db
      .select({
        id: categories.id,
        name: categories.name,
        parentCategoryId: categories.parentCategoryId,
        isDefault: categories.isDefault,
        configKey: categories.configKey,
        isGroup: categories.isGroup,
        group: categories.group,
        budgetType: categories.budgetType,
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
    // Reuse /debts calculation: deduplicates card debts via cardDebtsOnce, includes revolving
    // credit cards, and passes remaining term to instalmentSchedule.
    loadDebtsData(),
    getFinancialHealth(financialMonth),
    getActiveAnomalies(),
    // Home's "Libre", whatever month is reviewed: the advice is for now.
    getFreeMoneyState(financialMonth),
    db.select({ date: min(transactions.date) }).from(transactions),
  ]);
  const libre = libreNow(freeState, todayStr());
  const cacheKey = monthlyReviewCacheKey(month, locale, libreKey(libre));
  const cached = await getCachedMonthlyReview(cacheKey, currency);

  // Month totals (same money-kind rule as Insights and Month close).
  const totals = moneyTotals(currentMovements.movements);

  // Per-category spending for the selected month.
  const spentByCategory = new Map<number, number>();
  for (const m of currentMovements.movements) {
    if (!isSpendingKind(m.kind) || m.categoryId == null) continue;
    spentByCategory.set(m.categoryId, round2((spentByCategory.get(m.categoryId) ?? 0) + m.amount));
  }

  // Per-category average across previous months (up to 3) that the data covers from
  // about their start: a month the history began halfway through says nothing usual.
  const historyStart = firstMovement[0]?.date ?? null;
  const activePrevMaps = prevMovementsList
    .filter((_, i) => historyStart != null && historyStart <= shiftDate(financialMonthRangeByMonth(prevMonths[i], financialMonth).from, HISTORY_GRACE_DAYS))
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
  const budgetOf = (id: number) => monthBudget.get(id) ?? defaultBudget.get(id) ?? null;

  // Respect group-level budgets the same way getBudgetOverview does: a budgeted parent
  // rolls up spending from children without their own budget (and those children are not
  // emitted separately so spending is never double-counted).
  const expenseCategories = allCategories.filter((c) => c.group !== "income" && c.group !== "savings");
  const childrenByParent = new Map<number, typeof expenseCategories>();
  for (const c of expenseCategories) {
    if (c.parentCategoryId == null) continue;
    const list = childrenByParent.get(c.parentCategoryId) ?? [];
    list.push(c);
    childrenByParent.set(c.parentCategoryId, list);
  }
  const budgetedParentIds = new Set(
    expenseCategories
      .filter((c) => c.parentCategoryId == null && (budgetOf(c.id) ?? 0) > 0)
      .map((c) => c.id),
  );
  const rolledSpent = (catId: number, map: Map<number, number>): number => {
    const own = map.get(catId) ?? 0;
    const children = childrenByParent.get(catId) ?? [];
    const childSum = children
      .filter((child) => budgetOf(child.id) == null)
      .reduce((s, child) => s + (map.get(child.id) ?? 0), 0);
    return own + childSum;
  };

  const categoryInputs: MonthlyReviewCategoryInput[] = expenseCategories
    .filter((c) => {
      const budget = budgetOf(c.id);
      if (c.parentCategoryId == null) {
        return !c.isGroup || (budget != null && budget > 0);
      }
      // Child of a budgeted parent with no budget of its own is rolled into its parent.
      if (budgetedParentIds.has(c.parentCategoryId) && budget == null) return false;
      return true;
    })
    .map((c) => {
      const budget = budgetOf(c.id);
      const rollUp = c.parentCategoryId == null && budgetedParentIds.has(c.id);
      const spent = rollUp ? round2(rolledSpent(c.id, spentByCategory)) : (spentByCategory.get(c.id) ?? 0);
      const avgPrevMonths =
        activePrevMaps.length > 0
          ? round2(
              activePrevMaps.reduce((s, map) => s + (rollUp ? rolledSpent(c.id, map) : (map.get(c.id) ?? 0)), 0) /
                activePrevMaps.length,
            )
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
        discretionary: normalizeBudgetType(c.budgetType) === "willen",
      };
    });

  // Fixed commitments (recurring expense items excluding debt-linked bills).
  const recurring = withEstimates(storedRecurring, estimates);
  const fixedMonthlyTotal = round2(recurring.reduce((s, item) => s + toMonthly(item.amount, item.frequency), 0));
  const fixedSharePct = totals.income > 0 ? Math.round((fixedMonthlyTotal / totals.income) * 100) : null;

  // Debts (loans + revolving credit cards, deduplicated exactly as /debts does).
  const cop = currency === "COP";
  const debtInputs: MonthlyReviewDebtInput[] = [
    ...debtsData.computed
      .filter((d) => d.currentBalance > 0)
      .map((d): MonthlyReviewDebtInput => {
        const storedRate = d.debt.interestRate;
        const hasRate = storedRate != null && Number.isFinite(storedRate) && storedRate > 0;
        const annualRate =
          storedRate == null ? null : cop && hasRate ? round2(nominalToEffectiveAnnual(storedRate)) : round2(storedRate);
        const annualRateBasis: AnnualRateBasis | null = hasRate ? (cop ? "effectiveAnnual" : "nominal") : null;
        return {
          id: d.debt.id,
          name: d.debt.name,
          kind: "loan",
          balance: d.owedBalance,
          annualRate,
          annualRateBasis,
          instalment: d.instalment > 0 ? d.instalment : null,
          monthsLeft: d.monthsRemaining,
        };
      }),
    ...debtsData.cardDebts
      .filter((c) => c.owed > 0)
      .map((c): MonthlyReviewDebtInput => {
        const hasRate = c.deferredEaPercent != null && Number.isFinite(c.deferredEaPercent) && c.deferredEaPercent > 0;
        return {
          id: -c.bankId,
          name: c.name,
          kind: "credit card",
          balance: c.owed,
          annualRate: hasRate ? round2(c.deferredEaPercent!) : null,
          annualRateBasis: hasRate ? "effectiveAnnual" : null,
          instalment: null,
          monthsLeft: null,
        };
      }),
  ];

  // Pending anomalies counts (never titles, merchants, descriptions or ids).
  const anomalyCounts = {
    total: anomalies.length,
    possibleDoubleCharge: anomalies.filter((a) => a.kind === "doubleCharge").length,
    unusualAmount: anomalies.filter((a) => a.kind === "unusualAmount").length,
    recurringPriceRise: anomalies.filter((a) => a.kind === "recurringPriceRise").length,
  };

  const { payload, localMeta } = buildMonthlyReviewPayload({
    month,
    from,
    to,
    currency,
    locale,
    inProgress,
    totals: {
      income: totals.income,
      spending: totals.spent,
      setAside: totals.saved,
      paidBack: totals.paidBack,
    },
    sharedCostMode,
    categories: categoryInputs,
    fixedCommitments: {
      monthlyTotal: fixedMonthlyTotal,
      shareOfIncomePct: fixedSharePct,
    },
    libre,
    debts: debtInputs,
    savingsCushion: {
      liquidSavings: health.liquidSavings,
      monthsCovered: health.metrics.emergencyFundMonths,
      targetMonths: EMERGENCY_FUND_TARGET,
    },
    pendingAnomalies: anomalyCounts,
  });

  const payloadHash = hashMonthlyReviewPayload(payload);
  return { cacheKey, payloadHash, payload, localMeta, cached };
}

/** Generates a fresh monthly AI review from the exact anonymized aggregate payload and caches it. */
export async function generateMonthlyReview(
  month: string,
  locale: string,
): Promise<AiResult<{ review: MonthlyReviewView; preview: MonthlyReviewPreview }>> {
  const preview = await loadMonthlyReviewPreview(month, locale);
  const prompt = buildMonthlyReviewPrompt(preview.payload, locale);
  const result = await generateCheckedJson(prompt, MONTHLY_REVIEW_SCHEMA, (answer) => checkMonthlyReview(answer, preview.payload, locale));
  if (!result.ok) return result;
  const review: MonthlyReviewView = {
    ...result.value,
    month,
    currency: preview.localMeta.currency,
    payloadHash: preview.payloadHash,
    categoryPlaceholderMap: preview.localMeta.categoryPlaceholderMap,
    debts: preview.localMeta.debts,
    model: result.model ?? null,
    createdAt: new Date().toISOString(),
  };
  await saveCachedMonthlyReview(preview.cacheKey, review);
  return { ok: true, value: { review, preview: { ...preview, cached: review } } };
}
