// The pure date and match rules of the payslip income (lib/payslip-income.ts): the pay
// date a save suggests, the window a recorded salary matches in, and when a period is
// too old for the funds-month rule. No database, so the client and the server compute
// the same values (like funding-month-rule.ts does for the funds month).
import { roundToCents } from "@/lib/transaction-splits";

/**
 * How many days BEFORE the period's end a real payday can land and still be this payslip's
 * salary: Colombian payrolls often pay on the 23rd, 30th or last business day before a
 * weekend (docs/payslips.md). The automatic window spans the last 10 days of the period
 * through 7 days after it.
 */
export const PAYSLIP_INCOME_WINDOW_DAYS_BEFORE = 10;
/** ... and how many days after the period's end the deposit can land. */
export const PAYSLIP_INCOME_WINDOW_DAYS_AFTER = 7;
/** Backwards-compatible alias for the after-window constant. */
export const PAYSLIP_INCOME_WINDOW_DAYS = PAYSLIP_INCOME_WINDOW_DAYS_AFTER;
/** Difference in the app's currency unit that still counts as the same net amount. */
export const PAYSLIP_INCOME_AMOUNT_TOLERANCE = 1;
/** Near matches within this share of the net are shown for confirmation, never linked alone. */
export const PAYSLIP_INCOME_NEAR_RATIO = 0.01;

function isoOf(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function addDays(iso: string, days: number): string {
  const date = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(date.getTime())) return iso;
  date.setDate(date.getDate() + days);
  return isoOf(date);
}

/**
 * The pay date a save suggests: the period's last business day. Colombian payrolls pay
 * on the last working day of the month; holidays are not known here, so Saturday and
 * Sunday roll back and the owner can always pick the real day.
 */
export function lastBusinessDayOfPeriod(periodTo: string | null): string | null {
  if (periodTo == null) return null;
  const date = new Date(`${periodTo}T12:00:00`);
  if (Number.isNaN(date.getTime())) return null;
  const dow = date.getDay();
  if (dow === 0) date.setDate(date.getDate() - 2);
  else if (dow === 6) date.setDate(date.getDate() - 1);
  return isoOf(date);
}

/** The date range a salary recorded for this period may fall in (inclusive). */
export function payslipIncomeWindow(periodTo: string | null): { from: string; to: string } | null {
  if (periodTo == null) return null;
  const date = new Date(`${periodTo}T12:00:00`);
  if (Number.isNaN(date.getTime())) return null;
  return {
    from: addDays(periodTo, -PAYSLIP_INCOME_WINDOW_DAYS_BEFORE),
    to: addDays(periodTo, PAYSLIP_INCOME_WINDOW_DAYS_AFTER),
  };
}

/** One movement's facts for the match: its real date and signed amount (income, positive). */
export interface PayslipIncomeCandidate {
  date: string;
  amount: number;
}

export type PayslipIncomeMatchStrength = "exact" | "near";

/**
 * How a recorded income movement relates to a payslip's net and period:
 *  - "exact": inside the period window and within 1 currency unit of the net (auto-link);
 *  - "near": inside the window and within 1% of the net (shown for confirmation only);
 *  - null: a different money or outside the window.
 */
export function payslipIncomeMatchStrength(
  movement: PayslipIncomeCandidate,
  periodTo: string | null,
  netPaid: number,
): PayslipIncomeMatchStrength | null {
  if (!Number.isFinite(netPaid) || netPaid <= 0) return null;
  const window = payslipIncomeWindow(periodTo);
  if (!window) return null;
  if (!movement.date || movement.date < window.from || movement.date > window.to) return null;
  const diff = Math.abs(roundToCents(movement.amount) - roundToCents(netPaid));
  if (diff <= PAYSLIP_INCOME_AMOUNT_TOLERANCE + 1e-9) return "exact";
  if (diff <= netPaid * PAYSLIP_INCOME_NEAR_RATIO + 1e-9) return "near";
  return null;
}

/**
 * Whether a movement is the salary of this payslip for the automatic link: an income of
 * the same net amount (within one currency unit) inside the window from the last 10
 * days of the period through 7 days after it. Near matches need the owner's confirmation
 * (`payslipIncomeMatchStrength` returns "near"). A payslip without a period never matches.
 */
export function payslipIncomeMatches(
  movement: PayslipIncomeCandidate,
  periodTo: string | null,
  netPaid: number,
): boolean {
  return payslipIncomeMatchStrength(movement, periodTo, netPaid) === "exact";
}

/** True when the payslip's pay date is before the funds-month setting's start: the
 *  automatic rule would not apply to it, so a save creates no movement unless the user
 *  asks (the review screen shows an opt-in). */
export function incomeRegistrationDisabledBefore(since: string | null, payDate: string | null): boolean {
  if (since == null || payDate == null) return false;
  return payDate < since;
}

/**
 * Whether a salary document has what the income registration needs: a salary document,
 * a positive net and a pay date. Older-than-since periods can still be opted in by the
 * owner (the review screen shows the note and turns the switch off by default).
 */
export function canRegisterPayslipIncome(input: {
  documentType: string;
  netPaid: number | null;
  payDate: string | null | undefined;
}): boolean {
  const { documentType, netPaid, payDate } = input;
  if (documentType !== "salary") return false;
  if (netPaid == null || !Number.isFinite(netPaid) || netPaid <= 0) return false;
  return payDate != null && payDate !== "";
}
