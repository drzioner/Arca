// What the period summary sends to the AI provider, and how its answer is checked. Pure:
// every figure is written the way the page writes it and every judgement is made here, so
// the model only words them.

import { redactForAi, type AiSchema } from "@/lib/ai-schema";
import { checkAnswerFigures, checkNoSaving, collectFigures, type Checked } from "@/lib/ai-figures";
import { aiPhrases } from "@/lib/ai-phrases";
import { formatAmountIn, type SupportedCurrencyCode } from "@/lib/format";
import type { LibreNow } from "@/lib/libre-now";
import { dayText, percentText } from "@/lib/monthly-review";
import { balanceOf, toPeriodSummary, type PeriodSummary, type SummaryFacts } from "@/lib/period-facts";

/** A change this small is not worth a percentage. */
const SAME_PCT = 5;
const OVER_BUDGET_ROWS = 3;

export interface SummaryPayload {
  period: string;
  periodStillRunning: boolean;
  /** Home's "Libre", only while the period runs. */
  today?: { status: "short"; missing: string; until: string } | { status: "free"; free: string; until: string };
  income: string;
  spent: string;
  result?: string;
  setAside?: string;
  comparedWithLastPeriod?: string;
  budgetLeft?: { amount: string; perDay: string; days: string };
  overBudgetBy?: string;
  overBudgetCategories?: { name: string; spent: string; overBy: string }[];
  biggestGroup?: { name: string; spent: string };
  topMerchant?: { name: string; spent: string };
  withoutCategory?: { transactions: number; amount: string };
  nextStep: string;
}

export interface SummaryContext {
  currency: SupportedCurrencyCode;
  locale: string;
  libre: LibreNow | null;
}

export function buildSummaryPayload(facts: SummaryFacts, { currency, locale, libre }: SummaryContext): SummaryPayload {
  const money = (v: number) => formatAmountIn(currency, v);
  const phrases = aiPhrases(locale);
  const now = facts.ongoing ? libre : null;
  const short = now?.status === "short";

  const balance = balanceOf(facts.income, facts.expense);
  // With "Libre" known, it is the only "money left": a second leftover figure would read
  // as money to spare.
  const result =
    balance.kind === "noIncome"
      ? phrases.noIncome(money(balance.amount))
      : balance.kind === "ahead"
        ? phrases.spentMore(money(balance.amount))
        : now
          ? undefined
          : phrases.keptSome(money(balance.amount));

  // A period still running is never compared with a whole one.
  const change = facts.ongoing ? null : facts.expenseChangePct;
  const compared =
    change == null
      ? undefined
      : Math.abs(change) < SAME_PCT
        ? phrases.sameAsLast
        : change > 100
          ? phrases.muchMoreThanLast
          : (change > 0 ? phrases.moreThanLast : phrases.lessThanLast)(percentText(locale, Math.abs(change)));

  const overCategories = facts.categories
    .filter((c) => c.budget != null && c.budget > 0 && c.spent > c.budget)
    .sort((a, b) => b.spent - b.budget! - (a.spent - a.budget!))
    .slice(0, OVER_BUDGET_ROWS);
  const left = !short ? facts.left : null;
  const uncategorised = facts.other.transactions > 0 ? { transactions: facts.other.transactions, amount: money(facts.other.amount) } : undefined;

  const worst = overCategories[0];
  const nextStep = short
    ? phrases.coverGap(money(now.amount), dayText(locale, now.until))
    : worst
      ? facts.ongoing
        ? phrases.pause(redactForAi(worst.name), dayText(locale, facts.to))
        : phrases.overCategory(redactForAi(worst.name), money(worst.spent - worst.budget!))
      : left && left.amount > 0 && left.daysLeft > 0
        ? phrases.spendPerDay(money(left.perDay), phrases.days(left.daysLeft))
        : uncategorised
          ? phrases.categorise(uncategorised.transactions, uncategorised.amount)
          : facts.expense <= 0
            ? phrases.addData
            : phrases.setBudgets;

  return {
    period: `${dayText(locale, facts.from)} – ${dayText(locale, facts.to)}`,
    periodStillRunning: facts.ongoing,
    ...(now
      ? {
          today: short
            ? { status: "short" as const, missing: money(now.amount), until: dayText(locale, now.until) }
            : { status: "free" as const, free: money(now.amount), until: dayText(locale, now.until) },
        }
      : {}),
    income: money(facts.income),
    spent: money(facts.expense),
    ...(result ? { result } : {}),
    ...(facts.saved > 0 ? { setAside: money(facts.saved) } : {}),
    ...(compared ? { comparedWithLastPeriod: compared } : {}),
    ...(!now && left && left.amount > 0 ? { budgetLeft: { amount: money(left.amount), perDay: money(left.perDay), days: phrases.days(left.daysLeft) } } : {}),
    ...(!now && left && left.amount < 0 ? { overBudgetBy: money(-left.amount) } : {}),
    ...(overCategories.length > 0
      ? { overBudgetCategories: overCategories.map((c) => ({ name: redactForAi(c.name), spent: money(c.spent), overBy: money(c.spent - c.budget!) })) }
      : {}),
    ...(facts.biggestGroup ? { biggestGroup: { name: redactForAi(facts.biggestGroup.name), spent: money(facts.biggestGroup.spent) } } : {}),
    ...(facts.topMerchant ? { topMerchant: { name: redactForAi(facts.topMerchant.name), spent: money(facts.topMerchant.total) } } : {}),
    ...(uncategorised ? { withoutCategory: uncategorised } : {}),
    nextStep,
  };
}

export const SUMMARY_SCHEMA: AiSchema = {
  type: "OBJECT",
  properties: {
    headline: { type: "STRING" },
    facts: { type: "ARRAY", items: { type: "STRING" }, minItems: 1, maxItems: 3 },
    tip: { type: "STRING" },
  },
  required: ["headline", "facts", "tip"],
};

export function buildSummaryPrompt(payload: SummaryPayload, locale: string): { system: string; user: string } {
  const system = [
    `You are a calm, warm money coach for a couple who know nothing about finance and read on a phone. You sum up one period of their spending in ${aiPhrases(locale).language}.`,
    "The app has already done every calculation and every judgement. Your job is only to say them in everyday words.",
    "",
    "Rules:",
    "- Copy amounts, percentages, dates and names character by character from the data. Never write any other number, never add, subtract, round or convert, never add a currency code.",
    "- No finance jargon. Plain text, no markdown, no greetings, no general advice.",
    "- Do not repeat a figure between headline and facts.",
    payload.today?.status === "short"
      ? "- Money is missing until the next payday: the headline says how much is missing and until when. Never suggest saving, investing or paying extra on debts."
      : "- Start with what went over budget, if anything did.",
    payload.periodStillRunning ? "- The period is not over: the figures are up to today, so do not judge it as finished." : "- The period is over.",
    "",
    "Answer:",
    "- headline: one sentence of at most 14 words about the one thing that matters most.",
    "- facts: up to three full sentences of at most 20 words, each with its amount from the data and each about something different: over budget, the biggest spending (biggestGroup is where most money went, not something that grew), what has no category or how it compares. Fewer is better than repeating.",
    "- tip: say nextStep in your words, keeping every amount, name and date in it.",
  ].join("\n");
  return { system, user: JSON.stringify(payload) };
}

/** The model's answer with every figure as the app wrote it, or why it cannot be used. */
export function checkSummary(raw: unknown, payload: SummaryPayload, locale: string): Checked<PeriodSummary> {
  const summary = toPeriodSummary(raw, new Date().toISOString());
  if (!summary) return { ok: false, problem: "headline, facts and tip must all be filled in" };
  const { createdAt, ...text } = summary;
  const checked = checkAnswerFigures(text, collectFigures(payload));
  if (!checked.ok) return checked;
  const saving = payload.today?.status === "short" ? checkNoSaving([checked.value.headline, ...checked.value.facts, checked.value.tip], locale) : null;
  return saving ? { ok: false, problem: saving } : { ok: true, value: { ...checked.value, createdAt } };
}
