// Pure helpers for the opt-in monthly AI review: strictly aggregates only, no database,
// no React, no I/O. Every identifier that could name a merchant, account, bank, person,
// transaction, note, debt, goal, or custom/renamed category is excluded from the payload
// before it can ever leave the server.

import { DEFAULT_CATEGORIES } from "@/config/categories";
import type { AiSchema } from "@/lib/ai-schema";

const DEFAULT_BY_KEY = new Map(DEFAULT_CATEGORIES.map((d) => [d.key, d]));

/** Maximum category rows sent in the aggregate payload (largest spending first). */
export const MONTHLY_REVIEW_MAX_CATEGORIES = 15;

export interface MonthlyReviewCategoryInput {
  id: number;
  name: string;
  isDefault: boolean;
  configKey: string | null;
  spent: number;
  budget: number | null;
  avgPrevMonths: number | null;
  avgMonthsCount: number;
}

export type AnnualRateBasis = "effectiveAnnual" | "nominal";

export interface MonthlyReviewDebtInput {
  id: number;
  /** Local display name — NEVER included in the AI payload. */
  name: string;
  kind: "loan" | "credit card";
  balance: number;
  annualRate: number | null;
  annualRateBasis?: AnnualRateBasis | null;
  instalment: number | null;
  monthsLeft: number | null;
}

export interface MonthlyReviewBuildInput {
  month: string; // YYYY-MM
  from: string;
  to: string;
  currency: string;
  locale: string;
  totals: {
    income: number;
    spending: number;
    setAside: number;
    /** Reimbursements received in the month (already subtracted from spending in net mode). */
    paidBack?: number;
  };
  /** When not "net", paidBack is deducted from spending for savingsRatePct to match Financial Health. */
  sharedCostMode?: "net" | "gross";
  categories: MonthlyReviewCategoryInput[];
  fixedCommitments: { monthlyTotal: number; shareOfIncomePct: number | null };
  freeMoney: { amount: number | null; basis: "monthlyPlan" | "cashFlow" | null };
  debts: MonthlyReviewDebtInput[];
  savingsCushion: { liquidSavings: number | null; monthsCovered: number | null; targetMonths: number };
  pendingAnomalies: { total: number; possibleDoubleCharge: number; unusualAmount: number; recurringPriceRise: number };
}

export interface MonthlyReviewPayloadCategory {
  category: string;
  spent: number;
  budget: number | null;
  vsBudgetPct: number | null;
  avgPrevMonths: number | null;
  vsAvgPct: number | null;
}

export interface MonthlyReviewPayloadDebt {
  label: string;
  balance: number;
  annualRatePct: number | null;
  annualRateBasis: AnnualRateBasis | null;
  monthlyInstalment: number | null;
  monthsLeft: number | null;
}

/** The exact JSON structure sent to the AI model — aggregates and neutral labels only. */
export interface MonthlyReviewPayload {
  month: string;
  currency: string;
  totals: {
    income: number;
    spending: number;
    /** Net money moved into savings accounts/categories (not income − spending). */
    setAside: number;
    /** (income − spending) ÷ income, whole percent — matches Financial Health. */
    savingsRatePct: number | null;
  };
  categories: MonthlyReviewPayloadCategory[];
  fixedCommitments: {
    monthlyTotal: number;
    shareOfIncomePct: number | null;
  };
  freeMoney: {
    amount: number | null;
  };
  debts: MonthlyReviewPayloadDebt[];
  savingsCushion: {
    liquidSavings: number | null;
    monthsCovered: number | null;
    targetMonths: number;
  };
  pendingAnomalies: {
    total: number;
    possibleDoubleCharge: number;
    unusualAmount: number;
    recurringPriceRise: number;
  };
}

/** Local-only metadata used to render real names and exact app numbers next to AI text. */
export interface MonthlyReviewLocalDebt {
  label: string;
  name: string;
  kind: "loan" | "credit card";
  balance: number;
  annualRatePct: number | null;
  annualRateBasis: AnnualRateBasis | null;
  monthlyInstalment: number | null;
  monthsLeft: number | null;
}

export interface MonthlyReviewLocalMeta {
  month: string;
  from: string;
  to: string;
  currency: string;
  /** Maps `"Own category N"` -> real category name for local rendering only. */
  categoryPlaceholderMap: Record<string, string>;
  /** Local legend for debt labels (never sent to the AI). */
  debts: MonthlyReviewLocalDebt[];
  freeMoneyBasis: "monthlyPlan" | "cashFlow" | null;
  avgMonthsCount: number;
}

export interface MonthlyReviewConcept {
  title: string;
  explanation: string;
}

export interface MonthlyReviewContent {
  overview: string;
  observations: string[];
  actions: string[];
  concept: MonthlyReviewConcept;
}

export interface MonthlyReviewView extends MonthlyReviewContent {
  month: string;
  currency: string;
  payloadHash: string;
  categoryPlaceholderMap: Record<string, string>;
  debts: MonthlyReviewLocalDebt[];
  model: string | null;
  createdAt: string;
}

export interface MonthlyReviewPreview {
  cacheKey: string;
  payloadHash: string;
  payload: MonthlyReviewPayload;
  localMeta: MonthlyReviewLocalMeta;
  cached: MonthlyReviewView | null;
}

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

function round1(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 10) / 10;
}

function nullableRound2(value: number | null | undefined): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  return round2(value);
}

function pctDiff(actual: number, reference: number | null | undefined): number | null {
  if (reference == null || !Number.isFinite(reference) || reference <= 0) return null;
  return Math.round(((actual - reference) / reference) * 100);
}

/**
 * Returns the hardcoded seed name for an unmodified default category (never the raw DB
 * string), or null if the category is custom or has been renamed by the user.
 */
export function resolveDefaultCategoryName(
  cat: { name: string; isDefault: boolean; configKey: string | null },
  locale: string,
): string | null {
  if (!cat.isDefault || !cat.configKey) return null;
  const def = DEFAULT_BY_KEY.get(cat.configKey);
  if (!def) return null;
  const normalized = cat.name.trim().toLowerCase();
  const matchesSeed = [def.name, def.nameEs, def.nameNl].some((seed) => seed.trim().toLowerCase() === normalized);
  if (!matchesSeed) return null;
  if (locale === "es") return def.nameEs;
  if (locale === "nl") return def.nameNl;
  return def.name;
}

function ownCategoryPlaceholder(index: number): string {
  return `Own category ${index}`;
}

function debtPlaceholder(index: number, kind: "loan" | "credit card"): string {
  return `Debt ${index} (${kind})`;
}

/**
 * Builds the strictly allowlisted aggregate payload plus local-only mapping metadata.
 * No raw merchant, description, note, account number, bank name, person name, debt name,
 * goal name, or user-created/renamed category name can enter `payload`.
 */
export function buildMonthlyReviewPayload(input: MonthlyReviewBuildInput): {
  payload: MonthlyReviewPayload;
  localMeta: MonthlyReviewLocalMeta;
} {
  const income = round2(input.totals.income);
  const spending = round2(input.totals.spending);
  const setAside = round2(input.totals.setAside);
  const paidBack = round2(input.totals.paidBack ?? 0);
  // Match Financial Health: in gross mode, reimbursements reduce expenses in the savings rate.
  const spendingForSavingsRate =
    input.sharedCostMode !== "net" && paidBack > 0 ? Math.max(0, spending - paidBack) : spending;
  const savingsRatePct = income > 0 ? Math.round(((income - spendingForSavingsRate) / income) * 100) : null;

  const sortedCategories = [...input.categories]
    .filter((c) => c.spent > 0 || (c.budget != null && c.budget > 0))
    .sort((a, b) => (b.spent !== a.spent ? b.spent - a.spent : a.id - b.id))
    .slice(0, MONTHLY_REVIEW_MAX_CATEGORIES);

  const categoryPlaceholderMap: Record<string, string> = {};
  let ownIndex = 0;
  let maxAvgMonths = 0;

  const payloadCategories: MonthlyReviewPayloadCategory[] = sortedCategories.map((cat) => {
    if (cat.avgMonthsCount > maxAvgMonths) maxAvgMonths = cat.avgMonthsCount;
    const defaultName = resolveDefaultCategoryName(cat, input.locale);
    let label: string;
    if (defaultName != null) {
      label = defaultName;
    } else {
      ownIndex += 1;
      label = ownCategoryPlaceholder(ownIndex);
      categoryPlaceholderMap[label] = cat.name;
    }
    const spent = round2(cat.spent);
    const budget = nullableRound2(cat.budget);
    const avgPrevMonths = nullableRound2(cat.avgPrevMonths);
    return {
      category: label,
      spent,
      budget,
      vsBudgetPct: pctDiff(spent, budget),
      avgPrevMonths,
      vsAvgPct: pctDiff(spent, avgPrevMonths),
    };
  });

  const sortedDebts = [...input.debts]
    .filter((d) => Number.isFinite(d.balance) && d.balance > 0)
    .sort((a, b) => (b.balance !== a.balance ? b.balance - a.balance : a.id - b.id));

  const payloadDebts: MonthlyReviewPayloadDebt[] = [];
  const localDebts: MonthlyReviewLocalDebt[] = [];
  sortedDebts.forEach((debt, i) => {
    const label = debtPlaceholder(i + 1, debt.kind);
    const balance = round2(debt.balance);
    const annualRatePct = nullableRound2(debt.annualRate);
    const annualRateBasis: AnnualRateBasis | null =
      annualRatePct != null && annualRatePct > 0 ? (debt.annualRateBasis ?? "nominal") : null;
    const monthlyInstalment = nullableRound2(debt.instalment);
    const monthsLeft = debt.monthsLeft != null && Number.isFinite(debt.monthsLeft) && debt.monthsLeft >= 0 ? Math.round(debt.monthsLeft) : null;
    payloadDebts.push({ label, balance, annualRatePct, annualRateBasis, monthlyInstalment, monthsLeft });
    localDebts.push({ label, name: debt.name, kind: debt.kind, balance, annualRatePct, annualRateBasis, monthlyInstalment, monthsLeft });
  });

  const payload: MonthlyReviewPayload = {
    month: input.month,
    currency: input.currency,
    totals: { income, spending, setAside, savingsRatePct },
    categories: payloadCategories,
    fixedCommitments: {
      monthlyTotal: round2(input.fixedCommitments.monthlyTotal),
      shareOfIncomePct:
        input.fixedCommitments.shareOfIncomePct != null && Number.isFinite(input.fixedCommitments.shareOfIncomePct)
          ? Math.round(input.fixedCommitments.shareOfIncomePct)
          : null,
    },
    freeMoney: {
      amount: nullableRound2(input.freeMoney.amount),
    },
    debts: payloadDebts,
    savingsCushion: {
      liquidSavings: nullableRound2(input.savingsCushion.liquidSavings),
      monthsCovered:
        input.savingsCushion.monthsCovered != null && Number.isFinite(input.savingsCushion.monthsCovered)
          ? round1(input.savingsCushion.monthsCovered)
          : null,
      targetMonths: Math.round(input.savingsCushion.targetMonths),
    },
    pendingAnomalies: {
      total: Math.max(0, Math.round(input.pendingAnomalies.total)),
      possibleDoubleCharge: Math.max(0, Math.round(input.pendingAnomalies.possibleDoubleCharge)),
      unusualAmount: Math.max(0, Math.round(input.pendingAnomalies.unusualAmount)),
      recurringPriceRise: Math.max(0, Math.round(input.pendingAnomalies.recurringPriceRise)),
    },
  };

  return {
    payload,
    localMeta: {
      month: input.month,
      from: input.from,
      to: input.to,
      currency: input.currency,
      categoryPlaceholderMap,
      debts: localDebts,
      freeMoneyBasis: input.freeMoney.basis,
      avgMonthsCount: maxAvgMonths,
    },
  };
}

/** Schema expected from the model: concise explanation, up to 3 observations, up to 3 actions, 1 concept. */
export const MONTHLY_REVIEW_SCHEMA: AiSchema = {
  type: "OBJECT",
  properties: {
    overview: { type: "STRING" },
    observations: { type: "ARRAY", items: { type: "STRING" }, minItems: 1, maxItems: 3 },
    actions: { type: "ARRAY", items: { type: "STRING" }, minItems: 1, maxItems: 3 },
    concept: {
      type: "OBJECT",
      properties: {
        title: { type: "STRING" },
        explanation: { type: "STRING" },
      },
      required: ["title", "explanation"],
    },
  },
  required: ["overview", "observations", "actions", "concept"],
};

function cleanText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Checks and normalises a parsed model answer (or cached entry), returning null if invalid. */
export function toMonthlyReviewContent(raw: unknown): MonthlyReviewContent | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const overview = cleanText(r.overview);
  if (!overview) return null;
  if (!Array.isArray(r.observations) || !Array.isArray(r.actions)) return null;
  const observations = r.observations.map(cleanText).filter(Boolean);
  const actions = r.actions.map(cleanText).filter(Boolean);
  if (observations.length < 1 || observations.length > 3) return null;
  if (actions.length < 1 || actions.length > 3) return null;
  if (!r.concept || typeof r.concept !== "object" || Array.isArray(r.concept)) return null;
  const c = r.concept as Record<string, unknown>;
  const title = cleanText(c.title);
  const explanation = cleanText(c.explanation);
  if (!title || !explanation) return null;
  return { overview, observations, actions, concept: { title, explanation } };
}

/** Replaces `"Own category N"` placeholders with real local category names in a single pass. */
export function restorePlaceholdersInText(text: string, placeholderMap: Record<string, string>): string {
  const keys = Object.keys(placeholderMap).sort((a, b) => b.length - a.length);
  if (keys.length === 0) return text;
  const escaped = keys.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const pattern = new RegExp(`(?<![A-Za-z0-9_])(${escaped.join("|")})(?![A-Za-z0-9_])`, "g");
  return text.replace(pattern, (match) => placeholderMap[match] ?? match);
}

/** Restores category placeholders across every text field of a monthly review for local display. */
export function restoreMonthlyReviewPlaceholders(
  content: MonthlyReviewContent,
  placeholderMap: Record<string, string>,
): MonthlyReviewContent {
  return {
    overview: restorePlaceholdersInText(content.overview, placeholderMap),
    observations: content.observations.map((item) => restorePlaceholdersInText(item, placeholderMap)),
    actions: content.actions.map((item) => restorePlaceholdersInText(item, placeholderMap)),
    concept: {
      title: restorePlaceholdersInText(content.concept.title, placeholderMap),
      explanation: restorePlaceholdersInText(content.concept.explanation, placeholderMap),
    },
  };
}

/** Builds the system + user prompt. The user prompt is strictly the exact JSON payload. */
export function buildMonthlyReviewPrompt(payload: MonthlyReviewPayload, locale: string): { system: string; user: string } {
  const language =
    locale === "es"
      ? 'Spanish (use informal "tú" and correct accents)'
      : locale === "nl"
        ? 'Dutch (use informal "je")'
        : "English";
  const system = [
    `You review one month of aggregated personal-finance numbers in ${language}. Plain text only, no markdown.`,
    "overview: 2 to 3 concise sentences explaining how the month went.",
    "observations: 1 to 3 short, specific observations grounded strictly in the input numbers.",
    "actions: 1 to 3 concrete, practical actions the reader can take next month.",
    "concept: one relevant personal-finance concept (title + 2-sentence explanation) connected to this month's figures.",
    "Never invent, estimate, or recalculate numbers — quote only figures present in the JSON input.",
    "totals.setAside is money moved into/out of savings accounts or savings categories; never call it the savings rate. totals.savingsRatePct is (income - spending) / income.",
    'Keep neutral labels such as "Own category 1" and "Debt 1 (loan)" verbatim so the app can render them cleanly.',
    "Keep the tone supportive and educational: this is guidance only, not professional financial advice.",
  ].join(" ");
  return { system, user: JSON.stringify(payload) };
}

export function monthlyReviewCacheKey(month: string, locale: string): string {
  return `v1|${locale}|${month}`;
}
