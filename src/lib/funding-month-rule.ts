// The month a movement's money is available in — the pure rule (docs/money-semantics.md):
// the salary paid in the last days of December pays for January. No database, so the
// forms compute the same value the server will store; src/lib/funding-month.ts applies
// it and recalculates stored rows.

import { financialMonthForDate, financialMonthRangeByMonth, type FinancialMonthConfig } from "@/lib/date-range";

/** How the automatic window rule treats a linked recurring income item. */
export type FundingMode = "automatic" | "same_month" | "next_month";
export const FUNDING_MODES: readonly FundingMode[] = ["automatic", "same_month", "next_month"];

export function normalizeFundingMode(value: string | null | undefined): FundingMode {
  return FUNDING_MODES.includes(value as FundingMode) ? (value as FundingMode) : "automatic";
}

/** Categories whose income is a paycheque: only these fund the next month (rule 3). */
export const SALARY_CONFIG_KEYS = ["Salary", "Benefits"];

export function isValidFundsMonth(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

function pad(value: number) {
  return String(value).padStart(2, "0");
}

/** The month N whole months from `month` (YYYY-MM), forwards or back. */
export function offsetMonth(month: string, n: number): string {
  const [year, monthNumber] = month.split("-").map(Number);
  const date = new Date(year, monthNumber - 1 + n, 1);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}`;
}

/**
 * The first day of the automatic window inside `month`: the last `days` calendar days,
 * or null when the rule is off (days = 0). When that first day is a Saturday or Sunday
 * and the rollback is on, the window starts the Friday before — a payroll landing on
 * the last weekend is still the next month's money.
 */
export function fundingWindowStartDay(month: string, days: number, weekendRollback: boolean): number | null {
  if (!Number.isInteger(days) || days <= 0) return null;
  const [year, monthNumber] = month.split("-").map(Number);
  const lastDay = new Date(year, monthNumber, 0).getDate();
  let start = lastDay - Math.min(days, 10) + 1;
  if (weekendRollback) {
    const dow = new Date(year, monthNumber - 1, start).getDay(); // 0 = Sunday, 6 = Saturday
    if (dow === 6) start -= 1;
    else if (dow === 0) start -= 2;
  }
  return start;
}

export interface FundsMonthInput {
  /** The real date (YYYY-MM-DD). */
  date: string;
  /** True for a salary or benefit: a Salary/Benefits category, own or the linked item's. */
  salaryLike: boolean;
  /** The linked recurring income item's choice; null when unlinked or automatic. */
  fundingMode?: string | null;
  /** Setting income_funding_days: 0 disables, else the window length (1..10). */
  days: number;
  /** Setting income_funding_weekend_rollback. */
  weekendRollback: boolean;
  /**
   * Setting income_funding_since (YYYY-MM-DD): the day the funds-month feature moved in.
   * The automatic rule never applies to a row dated before it — history keeps counting
   * by its real date, and editing a rule or a recurring item never moves it. Null when
   * the setting isn't stored (then the rule applies to every row).
   */
  since?: string | null;
}

/**
 * The month the money is available in, or null when it funds its own month (stored as
 * NULL and read as the month of the date). The linked item's explicit choice wins; the
 * automatic rule otherwise applies only to a salary or benefit inside the window, and
 * never to a row dated before `since`.
 */
export function computeFundsMonth({ date, salaryLike, fundingMode, days, weekendRollback, since }: FundsMonthInput): string | null {
  if (since != null && date < since) return null;
  const own = date.slice(0, 7);
  const mode = normalizeFundingMode(fundingMode);
  if (mode === "same_month") return null;
  if (mode === "next_month") return offsetMonth(own, 1);
  if (!salaryLike) return null;
  const start = fundingWindowStartDay(own, days, weekendRollback);
  if (start == null) return null;
  const day = Number(date.slice(8, 10));
  return day >= start ? offsetMonth(own, 1) : null;
}

/**
 * The day an income row (or a spending expense whose budget month was picked by hand)
 * counts on for period selection (money-flow.ts): its real date when that date already
 * lies inside the financial period that contains the 1st of the funding month (a "same
 * month" pick keeps its day: a 5 December income chosen as December's counts on the
 * 5th), else the 1st of the funding month. Either day sits in the period that contains
 * the funding month's 1st, so a stored month never changes period when the start-day
 * setting does.
 */
export function fundsPeriodDate(date: string, fundsMonth: string | null, financialMonth: FinancialMonthConfig): string {
  if (fundsMonth == null) return date;
  const first = `${fundsMonth}-01`;
  const period = financialMonthRangeByMonth(financialMonthForDate(first, financialMonth), financialMonth);
  return date >= period.from && date <= period.to ? date : first;
}

/**
 * The funds months whose period date can fall inside [from, to]: every month one
 * financial period either side of the range's own calendar months. A period is one
 * calendar month long at most (start days 1..28, the weekend rollback at most two
 * days back), so this superset is all the SQL needs before the exact filter
 * (rowCountsInPeriod) narrows it again.
 */
export function fundsMonthCandidates(from: string | null, to: string | null): string[] {
  const months: string[] = [];
  const firstMonth = (from ?? to ?? "").slice(0, 7);
  const lastMonth = (to ?? from ?? "").slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(firstMonth) || !/^\d{4}-\d{2}$/.test(lastMonth)) return [];
  for (let m = offsetMonth(firstMonth, -1); m <= offsetMonth(lastMonth, 1); m = offsetMonth(m, 1)) {
    months.push(m);
  }
  return months;
}

/** Whether one row counts in [from, to]: the activity list shows exactly the rows whose
 * real date is in the range, plus income rows and hand-filed spending expenses whose
 * effective period date is. The SQL fetch is a superset; this narrows it back. */
export function rowCountsInPeriod(
  row: {
    date: string;
    direction: string;
    fundsMonth: string | null;
    fundsMonthManual?: boolean | number | null;
    isReimbursement?: boolean | number | null;
    isInternalTransfer?: boolean | number | null;
    categoryGroup?: string | null;
  },
  from: string | null,
  to: string | null,
  financialMonth: FinancialMonthConfig,
): boolean {
  const datedIn = (from == null || row.date >= from) && (to == null || row.date <= to);
  if (datedIn) return true;
  if (row.isReimbursement || row.isInternalTransfer || row.categoryGroup === "savings") return false;
  // An expense only uses a stored funds month when the owner set it by hand: a missing
  // flag is not a hand-pick, so a stale stored month never moves spending.
  const usesFundsMonth =
    row.direction === "income" ||
    (row.direction === "expense" && row.fundsMonthManual === true);
  if (!usesFundsMonth || row.fundsMonth == null) return false;
  const day = fundsPeriodDate(row.date, row.fundsMonth, financialMonth);
  return (from == null || day >= from) && (to == null || day <= to);
}
