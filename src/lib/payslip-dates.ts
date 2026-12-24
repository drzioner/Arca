// The pure date and match rules of the payslip income (lib/payslip-income.ts): the pay
// date a save suggests, the window a recorded salary matches in, and when a period is
// too old for the funds-month rule. No database, so the client and the server compute
// the same values (like funding-month-rule.ts does for the funds month).
import { roundToCents } from "@/lib/transaction-splits";

/**
 * How many days after the period's end the pay lands (the bank alert, the statement or
 * a manual entry with the same net amount links to the payslip instead of duplicating).
 */
export const PAYSLIP_INCOME_WINDOW_DAYS = 7;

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

/** One movement's facts for the match: its real date and signed amount (income, positive). */
export interface PayslipIncomeCandidate {
  date: string;
  amount: number;
}

/**
 * Whether a movement is the salary of this payslip: an income of the same net amount
 * inside the window that starts on the period's end date (a pay usually lands within
 * days of it, never before). A payslip without a period never matches — nothing links.
 */
export function payslipIncomeMatches(
  movement: PayslipIncomeCandidate,
  periodTo: string | null,
  netPaid: number,
  windowDays = PAYSLIP_INCOME_WINDOW_DAYS,
): boolean {
  if (periodTo == null || !Number.isFinite(netPaid) || netPaid <= 0) return false;
  const from = periodTo;
  const to = addDays(periodTo, windowDays);
  if (movement.date < from || movement.date > to) return false;
  return Math.abs(roundToCents(movement.amount) - roundToCents(netPaid)) < 0.01;
}

/** True when the payslip's pay date is before the funds-month setting's start: the
 *  automatic rule would not apply to it, so a save creates no movement unless the user
 *  asks (the review screen shows an opt-in). */
export function incomeRegistrationDisabledBefore(since: string | null, payDate: string | null): boolean {
  if (since == null || payDate == null) return false;
  return payDate < since;
}
