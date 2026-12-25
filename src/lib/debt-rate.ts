/**
 * Debt interest rates as people quote them vs. the stored annual *nominal* percentage.
 *
 * The database stores an annual nominal rate (`debts.interest_rate`): the monthly rate the
 * payoff engine uses is simply that number ÷ 12 × 100 (see monthlyRate in debt-interest.ts).
 * Colombian lenders quote E.A. (effective annual) or M.V. (monthly), so the COP form
 * converts between those quotes and the stored nominal figure — without touching the
 * engine or the meaning of stored rows.
 */
import { monthlyRate, payoffMonths } from "@/lib/debt-interest";

/** How the rate field is quoted: effective annual (E.A.) or monthly (Mensual/M.V.). */
export type RateQuote = "ea" | "monthly";

function positivePercent(percent: number): number {
  return Number.isFinite(percent) && percent > 0 ? percent : 0;
}

/** Annual nominal percentage → monthly rate as a percentage (the N.M.V. quote). */
export function nominalToMonthlyPercent(nominalPercent: number): number {
  return positivePercent(nominalPercent) / 12;
}

/** Effective annual percentage (E.A.) → annual nominal percentage (what gets stored). */
export function effectiveAnnualToNominal(effectiveAnnualPercent: number): number {
  const ea = positivePercent(effectiveAnnualPercent);
  if (ea === 0) return 0;
  const monthly = Math.pow(1 + ea / 100, 1 / 12) - 1;
  return monthly * 12 * 100;
}

/** Stored annual nominal percentage → effective annual percentage (E.A.). */
export function nominalToEffectiveAnnual(nominalPercent: number): number {
  const nominal = positivePercent(nominalPercent);
  if (nominal === 0) return 0;
  const monthly = nominal / 100 / 12;
  return (Math.pow(1 + monthly, 12) - 1) * 100;
}

/** Monthly percentage (Mensual/M.V.) → annual nominal percentage (what gets stored). */
export function monthlyPercentToNominal(monthlyPercent: number): number {
  return positivePercent(monthlyPercent) * 12;
}

/** A quote as typed → the stored annual nominal percentage. */
export function quoteToStoredNominal(value: number, quote: RateQuote): number {
  return quote === "ea" ? effectiveAnnualToNominal(value) : monthlyPercentToNominal(value);
}

/** The stored annual nominal percentage → the quote shown in the form. */
export function storedNominalToQuote(nominalPercent: number, quote: RateQuote): number {
  return quote === "ea" ? nominalToEffectiveAnnual(nominalPercent) : nominalToMonthlyPercent(nominalPercent);
}

/**
 * The fixed monthly instalment that clears `balance` in `months` payments at the stored
 * annual nominal rate. Rate 0 is plain balance ÷ months. Rounded to cents.
 */
export function amortizedInstalment(
  balance: number,
  months: number,
  annualNominalPercent: number | null | undefined,
): number | null {
  if (!Number.isFinite(balance) || balance <= 0) return null;
  if (!Number.isFinite(months) || months < 1) return null;
  const term = Math.round(months);
  if (term < 1) return null;
  const rate = monthlyRate(annualNominalPercent);
  const exact = rate === 0 ? balance / term : (balance * rate) / (1 - Math.pow(1 + rate, -term));
  if (!Number.isFinite(exact) || exact <= 0) return null;
  const rounded = Math.round(exact * 100) / 100;
  // Cent rounding may land a fraction below what the term needs; bump to the next cent
  // so the instalment still clears the balance within the term.
  const payoff = payoffMonths(balance, rounded, rate);
  if (payoff != null && payoff > term) return Math.ceil(exact * 100 - 1e-9) / 100;
  return rounded;
}

/** YYYY-MM + n months (n may be positive or negative). */
export function addMonths(month: string, n: number): string {
  const [year, mon] = month.split("-").map(Number);
  const total = year * 12 + (mon - 1) + n;
  const y = Math.floor(total / 12);
  const m = ((total % 12) + 12) % 12 + 1;
  return `${y}-${String(m).padStart(2, "0")}`;
}

/**
 * The end month (YYYY-MM) for a term: start month + term − 1, so a 1-month term ends in
 * the start month and a 12-month term starting in March ends the following February.
 */
export function endMonthFromTerm(startDateOrMonth: string, termMonths: number): string | null {
  if (!Number.isFinite(termMonths) || termMonths < 1) return null;
  const startMonth = startDateOrMonth.slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(startMonth)) return null;
  return addMonths(startMonth, Math.round(termMonths) - 1);
}

/** The number of months between a start month and an end month (inclusive), or null. */
export function termMonthsFromEndMonth(startDateOrMonth: string, endMonth: string | null | undefined): number | null {
  if (!endMonth) return null;
  const startMonth = startDateOrMonth.slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(startMonth) || !/^\d{4}-\d{2}$/.test(endMonth)) return null;
  const [sy, sm] = startMonth.split("-").map(Number);
  const [ey, em] = endMonth.split("-").map(Number);
  const term = (ey - sy) * 12 + (em - sm) + 1;
  return term >= 1 ? term : null;
}

/**
 * Daily rate derived from the stored annual nominal percentage, through the effective
 * annual rate: (1 + EA)^(1/365) - 1, where EA = (1 + nominal/12)^12 - 1.
 */
export function dailyRateFromNominal(annualNominalPercent: number | null | undefined): number {
  const nominal = positivePercent(annualNominalPercent ?? 0);
  if (nominal === 0) return 0;
  const monthly = nominal / 100 / 12;
  return Math.pow(1 + monthly, 12 / 365) - 1;
}

/** Estimated interest accrued on `principal` for `days` whole days, simple daily rate. */
export function accruedInterestEstimate(
  principal: number,
  annualNominalPercent: number | null | undefined,
  days: number,
): number {
  if (!Number.isFinite(principal) || principal <= 0) return 0;
  if (!Number.isFinite(days) || days <= 0) return 0;
  const daily = dailyRateFromNominal(annualNominalPercent);
  if (daily <= 0) return 0;
  return Math.round(principal * daily * days * 100) / 100;
}

/** A rate number formatted for the UI in the given locale. */
export function formatRate(rate: number, locale: string, maxFractionDigits = 2): string {
  return rate.toLocaleString(locale, { maximumFractionDigits: maxFractionDigits });
}
