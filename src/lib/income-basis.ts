// How much income a month needs before a ratio of income means anything. Pure, so
// Health, Trends and the tests share one rule (docs/money-semantics.md).

import { SALARY_CONFIG_KEYS } from "@/lib/funding-month-rule";

const fold = (value: string) =>
  value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();

/** Words a salary or regular income goes by in a category or bank text. */
const SALARY_LIKE_WORDS = /\b(salari[oa]s?|sueldos?|nominas?|payroll|salary|salaris|loon|pension|pensional)\b/;

/** Whether a category name or bank description reads like a salary/payroll payment. */
export function isSalaryLikeText(value: string | null | undefined): boolean {
  return value != null && SALARY_LIKE_WORDS.test(fold(value));
}

export interface SalaryLikeFacts {
  /** What the movement counts as (lib/money-kind.ts); only "income" can be salary-like. */
  kind: string | null;
  /** categories.configKey of the movement's own category. */
  categoryConfigKey: string | null;
  categoryName: string | null;
  /** The bank or typed description. */
  description: string | null;
  /** True when it is matched to a recurring income that is not a reimbursement or a debt repayment. */
  recurringIncome: boolean;
}

/**
 * Whether an income movement looks like salary money: filed in Salary/Benefits, matched
 * to a recurring income, or named like a salary/payroll/pension. A month's small
 * interest, refund or one-off transfer does not make that month's income a basis for
 * savings or spending ratios.
 */
export function isSalaryLikeIncome(facts: SalaryLikeFacts): boolean {
  if (facts.kind !== "income") return false;
  if (facts.categoryConfigKey != null && (SALARY_CONFIG_KEYS as readonly string[]).includes(facts.categoryConfigKey)) return true;
  if (facts.recurringIncome) return true;
  if (isSalaryLikeText(facts.categoryName)) return true;
  if (isSalaryLikeText(facts.description)) return true;
  return false;
}

/**
 * The months with enough income data for a ratio of income: those with a salary-like
 * income. A month without one (a few euros of interest, a refund) is not enough data,
 * never a tiny denominator.
 */
export function monthsWithSalaryIncome<T extends { month: string }>(
  months: readonly T[],
  salaryMonths: ReadonlySet<string>,
): T[] {
  return months.filter((month) => salaryMonths.has(month.month));
}
