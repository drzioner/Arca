// Pure helpers for the opt-in monthly AI review: strictly aggregates only, no database,
// no React, no I/O. Every identifier that could name a merchant, account, bank, person,
// transaction, note, debt, goal, or custom/renamed category is excluded from the payload
// before it can ever leave the server.

import { DEFAULT_CATEGORIES } from "@/config/categories";
import { intlLocale } from "@/i18n/config";
import { checkAnswerFigures, checkNoSaving, collectFigures, type Checked } from "@/lib/ai-figures";
import { aiPhrases, type AiPhrases } from "@/lib/ai-phrases";
import type { AiSchema } from "@/lib/ai-schema";
import { formatAmountIn, formatWholeIn, isSupportedCurrency, type SupportedCurrencyCode } from "@/lib/format";
import type { LibreNow } from "@/lib/libre-now";

const DEFAULT_BY_KEY = new Map(DEFAULT_CATEGORIES.map((d) => [d.key, d]));

/** Category rows in the aggregate payload: the largest, plus any other over its budget. */
export const MONTHLY_REVIEW_MAX_CATEGORIES = 5;
const MAX_CATEGORY_ROWS = 7;
const MAX_STEPS = 3;

/** Below this share of the month's money, a usual amount is too small to compare with,
 *  and a difference too small to mention. */
const NEGLIGIBLE_BASELINE = 0.02;
const MATERIAL_DIFFERENCE = 0.03;
/** Months of history needed for any comparison, and for one as a percentage. */
const MONTHS_TO_COMPARE = 2;
const MONTHS_FOR_PERCENT = 3;

export interface MonthlyReviewCategoryInput {
  id: number;
  name: string;
  isDefault: boolean;
  configKey: string | null;
  spent: number;
  budget: number | null;
  avgPrevMonths: number | null;
  avgMonthsCount: number;
  /** A "wants" category: the one to pause when money is short. */
  discretionary?: boolean;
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
  /** The month is not over: nothing is compared with a whole month as if it were. */
  inProgress?: boolean;
  totals: {
    income: number;
    spending: number;
    setAside: number;
    /** Reimbursements received in the month (already subtracted from spending in net mode). */
    paidBack?: number;
  };
  /** When not "net", paidBack is deducted from spending for the share kept, as Financial Health does. */
  sharedCostMode?: "net" | "gross";
  categories: MonthlyReviewCategoryInput[];
  fixedCommitments: { monthlyTotal: number; shareOfIncomePct: number | null };
  /** Home's "Libre" today; null when Home has none. */
  libre: LibreNow | null;
  debts: MonthlyReviewDebtInput[];
  savingsCushion: { liquidSavings: number | null; monthsCovered: number | null; targetMonths: number };
  pendingAnomalies: { total: number; possibleDoubleCharge: number; unusualAmount: number; recurringPriceRise: number };
}

export interface MonthlyReviewPayloadCategory {
  name: string;
  spent: string;
  budget?: string;
  overBudgetBy?: string;
  leftInBudget?: string;
  comparedWithUsual?: string;
}

export interface MonthlyReviewPayloadDebt {
  name: string;
  owed: string;
  yearlyRate?: string;
  monthlyPayment?: string;
  monthsLeft?: string;
  interestPerMonthAbout?: string;
}

/**
 * The exact JSON sent to the AI model: aggregates and neutral labels only, every figure
 * already written the way the app writes it, and every judgement already made.
 */
export interface MonthlyReviewPayload {
  month: string;
  monthInProgress: boolean;
  today:
    | { status: "short"; missing: string; until: string; daysLeft: string }
    | { status: "free"; free: string; until: string; daysLeft: string; note?: string }
    | null;
  monthSoFar: { income: string; spending: string; result?: string; setAside?: string; takenFromSavings?: string; shareOfIncomeKept?: string };
  fixedBills?: { perMonth: string; shareOfIncome?: string };
  categories: MonthlyReviewPayloadCategory[];
  debts: MonthlyReviewPayloadDebt[];
  savingsCushion?: { savings?: string; covers: string; goal: string };
  chargesToCheck?: number;
  /** Set when there is too little to say anything about the month. */
  littleData?: string;
  /** What stands out, most important first: the model says these and nothing else. */
  notes: string[];
  /** What to do next, most important first. */
  steps: string[];
  concept: { topic: string; meaning: string; example: string };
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
  inProgress: boolean;
  /** Maps `"Own category N"` -> real category name for local rendering only. */
  categoryPlaceholderMap: Record<string, string>;
  /** Local legend for debt labels (never sent to the AI). */
  debts: MonthlyReviewLocalDebt[];
  libre: LibreNow | null;
  /** The numbers behind the card's tiles. */
  figures: { income: number; spending: number; setAside: number; fixedMonthly: number; cushionMonths: number | null; anomalies: number };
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

function nullableRound2(value: number | null | undefined): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  return round2(value);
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

export function percentText(locale: string, pct: number): string {
  const number = new Intl.NumberFormat(intlLocale(locale), { maximumFractionDigits: 1 }).format(pct);
  return locale === "es" || locale === "nl" ? `${number} %` : `${number}%`;
}

export function dayText(locale: string, date: string): string {
  return new Intl.DateTimeFormat(intlLocale(locale), { day: "numeric", month: "long" }).format(new Date(`${date}T12:00:00`));
}

/**
 * A category against its usual month, in words the model can only repeat. Nothing is said
 * with little history, and no percentage against a tiny base or a partial history. A month
 * still running is only compared once it has already passed a normal whole month.
 */
export function compareWithUsual(input: {
  spent: number;
  usual: number | null;
  months: number;
  inProgress: boolean;
  /** The month's money (the larger of income and spending): what "tiny" is measured against. */
  base: number;
  locale: string;
  money: (amount: number) => string;
}): string | undefined {
  const { spent, usual, months, inProgress, base, locale, money } = input;
  if (usual == null || months < MONTHS_TO_COMPARE || base <= 0) return undefined;
  const phrases = aiPhrases(locale);
  const difference = spent - usual;
  const material = Math.abs(difference) >= base * MATERIAL_DIFFERENCE;
  const negligible = usual < base * NEGLIGIBLE_BASELINE;
  if (!material) return undefined;
  if (negligible) return difference > 0 ? phrases.unusual : undefined;
  if (inProgress) return difference > 0 ? phrases.alreadyAboveUsual(money(usual)) : undefined;
  if (spent >= usual * 2) return phrases.doubleOrMore(money(usual));
  const pct = Math.round((Math.abs(difference) / usual) * 100);
  if (months < MONTHS_FOR_PERCENT) return difference > 0 ? phrases.muchMore(money(usual)) : phrases.muchLess(money(usual));
  return (difference > 0 ? phrases.percentMore : phrases.percentLess)(percentText(locale, pct), money(usual));
}

/** What stands out: budgets passed, then a change against usual, then the cushion. What
 *  a debt costs is left to the concept, so nothing is said twice. */
function monthNotes(input: {
  phrases: AiPhrases;
  rows: MonthlyReviewPayloadCategory[];
  overs: Category[];
  cushion: MonthlyReviewPayload["savingsCushion"];
  conceptTopic: string;
}): string[] {
  const { phrases, rows, overs, cushion, conceptTopic } = input;
  const passed = [...overs]
    .filter((c) => c.over > 0)
    .sort((a, b) => b.over - a.over)
    .slice(0, 2)
    .map((c) => rows.find((r) => r.name === c.label)!);
  const notes = passed.map((r) => phrases.noteOver(r.name, r.spent, r.overBudgetBy!));
  const changed = rows.find((r) => r.comparedWithUsual && !passed.includes(r));
  if (changed) notes.push(phrases.noteCompared(changed.name, changed.comparedWithUsual!));
  if (cushion && conceptTopic !== phrases.cushionTopic) notes.push(phrases.noteCushion(cushion.covers, cushion.goal));
  if (notes.length === 0) notes.push(rows.length > 0 ? phrases.noteBiggest(rows[0].name, rows[0].spent) : phrases.littleData);
  return notes.slice(0, MAX_STEPS);
}

/** Rounded down to two leading digits: an amount to suggest, not one to account for. */
function roundDown(value: number): number {
  if (value < 1) return 0;
  const step = 10 ** Math.max(0, Math.floor(Math.log10(value)) - 1);
  return Math.floor(value / step) * step;
}

/** About what a loan costs in interest this month. */
function monthlyInterest(balance: number, annualRatePct: number, basis: AnnualRateBasis): number {
  const rate = basis === "effectiveAnnual" ? (1 + annualRatePct / 100) ** (1 / 12) - 1 : annualRatePct / 1200;
  return balance * rate;
}

interface Category {
  label: string;
  spent: number;
  over: number;
  discretionary: boolean;
}

interface Plan {
  steps: string[];
  concept: MonthlyReviewPayload["concept"];
  sparse: boolean;
}

/** The next steps and the concept of the month, most urgent first: what is missing, then
 *  debts, then the cushion, then spending. While money is missing nothing is saved and
 *  nothing is paid extra. */
function planMonth(input: {
  build: MonthlyReviewBuildInput;
  phrases: AiPhrases;
  money: (amount: number) => string;
  categories: Category[];
  debts: (MonthlyReviewLocalDebt & { interest: number | null })[];
}): Plan {
  const { build, phrases, money, categories, debts } = input;
  const { libre, totals, savingsCushion: cushion, locale } = build;
  const anomalies = Math.max(0, Math.round(build.pendingAnomalies.total));
  const until = libre ? dayText(locale, libre.until) : "";
  const byRate = [...debts].sort((a, b) => (b.annualRatePct ?? 0) - (a.annualRatePct ?? 0));
  const instalment = byRate.find((d) => (d.monthlyInstalment ?? 0) > 0);
  const card = byRate.find((d) => d.kind === "credit card");
  const overBudget = [...categories].filter((c) => c.over > 0).sort((a, b) => b.over - a.over)[0];
  const wants = categories.find((c) => c.discretionary && c.spent > 0);
  const sparse = totals.income <= 0 && categories.length <= 1 && debts.length === 0;

  const steps: string[] = [];
  if (libre?.status === "short") {
    steps.push(phrases.coverGap(money(libre.amount), until));
    if (instalment) steps.push(phrases.payOnTimeNoExtra(money(instalment.monthlyInstalment!), instalment.label));
    else if (card) steps.push(phrases.cardMinimum(card.label));
    const pause = wants ?? overBudget;
    if (pause) steps.push(phrases.pause(pause.label, until));
  } else {
    if (sparse) steps.push(phrases.addData);
    if (!libre) steps.push(phrases.setPayday);
    else if (!libre.hasBudgets) steps.push(phrases.setBudgets);
    else {
      // Half of what is free, so a surprise before payday still fits.
      const spare = roundDown(libre.amount / 2);
      const costly = byRate.find((d) => (d.annualRatePct ?? 0) > 0);
      const covered = cushion.monthsCovered != null && cushion.monthsCovered >= cushion.targetMonths;
      if (spare > 0 && costly) steps.push(phrases.extraDebt(money(Math.min(spare, roundDown(costly.balance))), costly.label, until));
      else if (spare > 0 && !covered && !sparse) steps.push(phrases.cushion(money(spare), until));
    }
    if (instalment) steps.push(phrases.payOnTime(money(instalment.monthlyInstalment!), instalment.label));
    else if (card) steps.push(phrases.cardMinimum(card.label));
    if (anomalies > 0) steps.push(phrases.checkCharges(anomalies));
    if (!libre && !build.inProgress && totals.spending > totals.income && totals.income > 0) {
      steps.push(phrases.cutBack(money(totals.spending - totals.income)));
    }
    if (overBudget) steps.push(phrases.overCategory(overBudget.label, money(overBudget.over)));
    if (steps.length === 0) steps.push(phrases.addData);
  }

  const loan = byRate.find((d) => d.interest != null);
  const biggest = categories.find((c) => c.spent > 0);
  const concept = loan
      ? { topic: phrases.interestTopic, meaning: phrases.interestMeaning, example: phrases.interestExample(loan.label, money(loan.balance), money(loan.interest!)) }
      : libre?.status === "short"
        ? { topic: phrases.cashFlowTopic, meaning: phrases.cashFlowMeaning, example: phrases.cashFlowExample(money(libre.amount), until) }
        : cushion.monthsCovered != null && !sparse
          ? { topic: phrases.cushionTopic, meaning: phrases.cushionMeaning, example: phrases.cushionExample(monthsText(locale, cushion.monthsCovered), monthsText(locale, cushion.targetMonths)) }
          : { topic: phrases.budgetTopic, meaning: phrases.budgetMeaning, example: biggest ? phrases.budgetExample(biggest.label, money(biggest.spent)) : phrases.budgetNoDataExample };

  return { steps: steps.slice(0, MAX_STEPS), concept, sparse };
}

function monthsText(locale: string, months: number): string {
  return aiPhrases(locale).months(new Intl.NumberFormat(intlLocale(locale), { maximumFractionDigits: 1 }).format(months));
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
  const { locale, libre } = input;
  const inProgress = input.inProgress ?? false;
  const code: SupportedCurrencyCode = isSupportedCurrency(input.currency) ? input.currency : "EUR";
  const money = (amount: number) => formatWholeIn(code, amount);
  const phrases = aiPhrases(locale);

  const income = round2(input.totals.income);
  const spending = round2(input.totals.spending);
  const setAside = round2(input.totals.setAside);
  const paidBack = round2(input.totals.paidBack ?? 0);
  const base = Math.max(income, spending);

  const sorted = [...input.categories]
    .filter((c) => c.spent > 0 || (c.budget != null && c.budget > 0))
    .sort((a, b) => (b.spent !== a.spent ? b.spent - a.spent : a.id - b.id));
  const shown = sorted
    .filter((c, i) => i < MONTHLY_REVIEW_MAX_CATEGORIES || (c.budget != null && c.budget > 0 && c.spent > c.budget))
    .slice(0, MAX_CATEGORY_ROWS);

  const categoryPlaceholderMap: Record<string, string> = {};
  let ownIndex = 0;
  const categories: Category[] = [];
  const payloadCategories: MonthlyReviewPayloadCategory[] = shown.map((cat) => {
    let label = resolveDefaultCategoryName(cat, locale);
    if (label == null) {
      ownIndex += 1;
      label = phrases.ownCategory(ownIndex);
      categoryPlaceholderMap[label] = cat.name;
    }
    const spent = round2(cat.spent);
    const budget = cat.budget != null && cat.budget > 0 ? round2(cat.budget) : null;
    const over = budget != null && spent > budget ? round2(spent - budget) : 0;
    categories.push({ label, spent, over, discretionary: cat.discretionary ?? false });
    const row: MonthlyReviewPayloadCategory = { name: label, spent: money(spent) };
    if (budget != null) {
      row.budget = money(budget);
      if (over > 0) row.overBudgetBy = money(over);
      else if (libre?.status !== "short" && budget > spent) row.leftInBudget = money(budget - spent);
    }
    const compared = compareWithUsual({ spent, usual: cat.avgPrevMonths, months: cat.avgMonthsCount, inProgress, base, locale, money });
    if (compared) row.comparedWithUsual = compared;
    return row;
  });

  const localDebts: (MonthlyReviewLocalDebt & { interest: number | null })[] = [...input.debts]
    .filter((d) => Number.isFinite(d.balance) && d.balance > 0)
    .sort((a, b) => (b.balance !== a.balance ? b.balance - a.balance : a.id - b.id))
    .map((debt, i) => {
      const balance = round2(debt.balance);
      const annualRatePct = nullableRound2(debt.annualRate);
      const annualRateBasis: AnnualRateBasis | null =
        annualRatePct != null && annualRatePct > 0 ? (debt.annualRateBasis ?? "nominal") : null;
      const monthsLeft = debt.monthsLeft != null && Number.isFinite(debt.monthsLeft) && debt.monthsLeft >= 0 ? Math.round(debt.monthsLeft) : null;
      return {
        label: phrases.debtName(i + 1, debt.kind),
        name: debt.name,
        kind: debt.kind,
        balance,
        annualRatePct,
        annualRateBasis,
        monthlyInstalment: nullableRound2(debt.instalment),
        monthsLeft,
        // A card bought in one instalment pays no interest, so only loans are estimated.
        interest: debt.kind === "loan" && annualRateBasis ? monthlyInterest(balance, annualRatePct!, annualRateBasis) : null,
      };
    });

  const payloadDebts: MonthlyReviewPayloadDebt[] = localDebts.map((d) => {
    const row: MonthlyReviewPayloadDebt = { name: d.label, owed: money(d.balance) };
    if (d.annualRateBasis) row.yearlyRate = phrases.yearly(percentText(locale, d.annualRatePct!), d.annualRateBasis === "effectiveAnnual");
    if (d.monthlyInstalment) row.monthlyPayment = money(d.monthlyInstalment);
    if (d.monthsLeft != null) row.monthsLeft = phrases.months(String(d.monthsLeft));
    if (d.interest != null) row.interestPerMonthAbout = money(d.interest);
    return row;
  });

  // Today's situation is Home's figure, written as Home writes it.
  const today: MonthlyReviewPayload["today"] = !libre
    ? null
    : libre.status === "short"
      ? { status: "short", missing: money(libre.amount), until: dayText(locale, libre.until), daysLeft: phrases.days(libre.daysLeft) }
      : {
          status: "free",
          free: formatAmountIn(code, libre.amount),
          until: dayText(locale, libre.until),
          daysLeft: phrases.days(libre.daysLeft),
          ...(libre.hasBudgets ? {} : { note: phrases.noBudgetsNote }),
        };

  const short = libre?.status === "short";
  // With "Libre" known, it is the only "money left": a second leftover figure would read
  // as money to spare.
  const result =
    income <= 0 ? phrases.noIncome(money(spending)) : spending > income ? phrases.spentMore(money(spending - income)) : libre ? undefined : phrases.keptSome(money(income - spending));
  const monthSoFar: MonthlyReviewPayload["monthSoFar"] = { income: money(income), spending: money(spending), ...(result ? { result } : {}) };
  if (setAside > 0) monthSoFar.setAside = money(setAside);
  if (setAside < 0) monthSoFar.takenFromSavings = money(-setAside);
  // Match Financial Health: in gross mode, reimbursements reduce expenses in the share kept.
  const spendingForShare = input.sharedCostMode !== "net" && paidBack > 0 ? Math.max(0, spending - paidBack) : spending;
  // A share of a month's income only means something once the month is over.
  if (!inProgress && !short && income > 0 && income > spendingForShare) {
    monthSoFar.shareOfIncomeKept = percentText(locale, Math.round(((income - spendingForShare) / income) * 100));
  }

  const fixedMonthly = round2(input.fixedCommitments.monthlyTotal);
  const share = input.fixedCommitments.shareOfIncomePct;
  const { liquidSavings, targetMonths } = input.savingsCushion;
  const covered = input.savingsCushion.monthsCovered;
  const monthsCovered = covered != null && Number.isFinite(covered) ? Math.round(covered * 10) / 10 : null;

  let savingsCushion: MonthlyReviewPayload["savingsCushion"];
  if (monthsCovered != null) {
    savingsCushion = { covers: monthsText(locale, monthsCovered), goal: monthsText(locale, targetMonths) };
    if (liquidSavings != null) savingsCushion.savings = money(liquidSavings);
  }

  const { steps, concept, sparse } = planMonth({ build: input, phrases, money, categories, debts: localDebts });
  const anomalies = Math.max(0, Math.round(input.pendingAnomalies.total));
  const notes = sparse
    ? [phrases.littleData]
    : monthNotes({ phrases, rows: payloadCategories, overs: categories, cushion: savingsCushion, conceptTopic: concept.topic });

  const payload: MonthlyReviewPayload = {
    month: new Intl.DateTimeFormat(intlLocale(locale), { month: "long", year: "numeric" }).format(new Date(`${input.month}-01T12:00:00`)),
    monthInProgress: inProgress,
    today,
    monthSoFar,
    ...(fixedMonthly > 0
      ? { fixedBills: { perMonth: money(fixedMonthly), ...(!inProgress && share != null && Number.isFinite(share) ? { shareOfIncome: percentText(locale, Math.round(share)) } : {}) } }
      : {}),
    categories: payloadCategories,
    debts: payloadDebts,
    ...(savingsCushion ? { savingsCushion } : {}),
    ...(anomalies > 0 ? { chargesToCheck: anomalies } : {}),
    ...(sparse ? { littleData: phrases.littleData } : {}),
    notes,
    steps,
    concept,
  };

  return {
    payload,
    localMeta: {
      month: input.month,
      from: input.from,
      to: input.to,
      currency: input.currency,
      inProgress,
      categoryPlaceholderMap,
      debts: localDebts.map(({ interest: _interest, ...debt }) => debt),
      libre,
      figures: { income, spending, setAside, fixedMonthly, cushionMonths: monthsCovered, anomalies },
      avgMonthsCount: Math.max(0, ...input.categories.map((c) => c.avgMonthsCount)),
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

/** What to show instead of each way a model writes a debt label: "Debt 1 (loan)" becomes the
 *  debt's name, and a bare "debt 1" keeps the word in front of it. */
function debtPlaceholders(debts: readonly Pick<MonthlyReviewLocalDebt, "label" | "name">[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const { label, name } of debts) {
    const short = label.replace(/ \(.*\)$/, "");
    const word = short.split(" ")[0];
    for (const [key, value] of [
      [label, `«${name}»`],
      [short, `${word} «${name}»`],
    ]) {
      map[key] = value;
      map[key.toLowerCase()] = value.startsWith(word) ? `${word.toLowerCase()} «${name}»` : value;
    }
  }
  return map;
}

/** Restores category and debt placeholders across every text field of a monthly review for local display. */
export function restoreMonthlyReviewPlaceholders(
  content: MonthlyReviewContent,
  placeholderMap: Record<string, string>,
  debts: readonly Pick<MonthlyReviewLocalDebt, "label" | "name">[] = [],
): MonthlyReviewContent {
  const map = { ...debtPlaceholders(debts), ...placeholderMap };
  return {
    overview: restorePlaceholdersInText(content.overview, map),
    observations: content.observations.map((item) => restorePlaceholdersInText(item, map)),
    actions: content.actions.map((item) => restorePlaceholdersInText(item, map)),
    concept: {
      title: restorePlaceholdersInText(content.concept.title, map),
      explanation: restorePlaceholdersInText(content.concept.explanation, map),
    },
  };
}

/** Builds the system + user prompt. The user prompt is strictly the exact JSON payload. */
export function buildMonthlyReviewPrompt(payload: MonthlyReviewPayload, locale: string): { system: string; user: string } {
  const system = [
    `You are a calm, warm money coach for a couple who know nothing about finance and read on a phone. Write in ${aiPhrases(locale).language}.`,
    "The app has already done every calculation and every judgement. Your job is only to say them in everyday words.",
    "",
    "Rules:",
    "- Copy amounts, percentages, dates and names character by character from the data. Never write any other number (not even in an example), never add, subtract, round or convert, never add a currency code.",
    "- No finance jargon. If a finance word cannot be avoided, explain it in the same sentence.",
    "- Do not repeat a figure: each amount appears in one place only, except that an action may repeat the amount it asks for.",
    "- Never say something rose, grew, fell or is high or low compared with before unless its comparedWithUsual says so, and then use those words. Say nothing about categories that are not in the data.",
    "- Plain text, no markdown, no greetings, no praise without a reason, no general advice such as reviewing or limiting expenses.",
    payload.today?.status === "short"
      ? "- Money is missing until the next payday. The first sentence of overview tells them directly how much they are missing to reach that date. Never suggest saving, investing or paying extra on debts."
      : payload.today
        ? "- The first sentence of overview says how much is free and until when."
        : "- Nothing is known about free money: do not say money is free or missing.",
    payload.monthInProgress
      ? "- The month is not over: overview says so (the figures are up to today). Do not judge the month as finished."
      : "- The month is over.",
    "",
    "Answer:",
    payload.littleData
      ? "- overview: one short sentence with monthSoFar.result, nothing else."
      : "- overview: two short sentences: where they stand today, then how the month is going (monthSoFar.result when present, otherwise income and spending). Say each thing once.",
    "- observations: one per entry of notes, in the same order, saying only what the note says and keeping every amount and name. At most 25 words each. Add no other observation and no cause or consequence of your own.",
    "- Only say a budget was exceeded when the category has overBudgetBy.",
    "- actions: one per entry of steps, in the same order, keeping every amount, name and date of the step. Start with a verb, at most 30 words each.",
    "- concept: title is concept.topic; explanation is two short sentences: concept.meaning in your own words, then concept.example. Say each only once.",
  ].join("\n");
  return { system, user: JSON.stringify(payload) };
}

/** The model's answer with every figure as the app wrote it, or why it cannot be used. */
export function checkMonthlyReview(raw: unknown, payload: MonthlyReviewPayload, locale: string): Checked<MonthlyReviewContent> {
  const content = toMonthlyReviewContent(raw);
  if (!content) return { ok: false, problem: "overview, observations, actions and concept must all be filled in" };
  const checked = checkAnswerFigures(content, collectFigures(payload));
  if (!checked.ok) return checked;
  const saving = payload.today?.status === "short" ? checkNoSaving([checked.value.overview, ...checked.value.actions], locale) : null;
  if (saving) return { ok: false, problem: saving };
  // An observation beyond the notes is the model's own: dropped.
  return { ok: true, value: { ...checked.value, observations: checked.value.observations.slice(0, payload.notes.length) } };
}

export function monthlyReviewCacheKey(month: string, locale: string, situation: string): string {
  return `v2|${locale}|${month}|${situation}`;
}
