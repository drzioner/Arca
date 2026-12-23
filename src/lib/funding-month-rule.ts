// The month a movement's money is available in — the pure rule (docs/money-semantics.md):
// the salary paid in the last days of December pays for January. No database, so the
// forms compute the same value the server will store; src/lib/funding-month.ts applies
// it and recalculates stored rows.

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
}

/**
 * The month the money is available in, or null when it funds its own month (stored as
 * NULL and read as the month of the date). The linked item's explicit choice wins; the
 * automatic rule otherwise applies only to a salary or benefit inside the window.
 */
export function computeFundsMonth({ date, salaryLike, fundingMode, days, weekendRollback }: FundsMonthInput): string | null {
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

/** The day an income row counts on for period selection (money-flow.ts): the 1st of its
 * funding month when one is stored, else its real date. */
export function fundsPeriodDate(date: string, fundsMonth: string | null): string {
  return fundsMonth != null ? `${fundsMonth}-01` : date;
}
