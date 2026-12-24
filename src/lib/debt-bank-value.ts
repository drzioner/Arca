/**
 * The bank's own "pago total" (payoff today) of a loan, rolled forward to today. The
 * amortisation schedule keeps using capital (app/debts/debt-shared.ts); this is only what
 * is shown as money owed today. Rule: docs/money-semantics.md. Pure, so it runs anywhere.
 */
import { nominalToEffectiveAnnual } from "@/lib/debt-rate";

export type BankValue = { id: number; date: string; amount: number };
export type BankPayment = { date: string; amount: number };

export type BankEstimate = {
  /** Estimated payoff today. */
  amount: number;
  /** The latest value the bank showed, and its date. */
  valueId: number;
  value: number;
  date: string;
  days: number;
  dailyAccrual: number;
  /** "history": the slope of the two last values; "rate": capital at the daily E.A. rate. */
  accrualSource: "history" | "rate";
  /** Payments subtracted from the value, and how many of them share its date. */
  paid: number;
  sameDayPayments: number;
};

/** A history slope above this multiple of the rate's accrual is not interest. */
const MAX_SLOPE_OVER_RATE = 3;
/** Without a rate: the largest believable daily growth, as a share of the balance. */
const MAX_DAILY_GROWTH = 0.002;
/** A hand-logged payment and a bank movement this close are the same payment. */
const SAME_PAYMENT_DAYS = 5;
/** A "minimum paid" mark is answered by any movement this close to it. */
const MARKED_PAYMENT_DAYS = 20;

const DAY_MS = 86_400_000;
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
const roundCents = (n: number) => Math.round(n * 100) / 100;

/**
 * Each payment of a debt once: its bank movements, plus what was only recorded by hand.
 * A logged extra payment matches one movement of the same amount; a "minimum paid" mark
 * is covered by a movement around it, since it names no amount that was really paid.
 */
export function uniqueDebtPayments(
  movements: readonly BankPayment[],
  logged: readonly BankPayment[],
  minimumMarks: readonly BankPayment[],
): BankPayment[] {
  const free = [...movements];
  const extra = logged.filter((entry) => {
    const i = free.findIndex((m) => Math.abs(m.amount - entry.amount) <= 1 && Math.abs(daysBetween(m.date, entry.date)) <= SAME_PAYMENT_DAYS);
    if (i === -1) return true;
    free.splice(i, 1);
    return false;
  });
  const marks = minimumMarks.filter((mark) => !free.some((m) => Math.abs(daysBetween(m.date, mark.date)) <= MARKED_PAYMENT_DAYS));
  return [...movements, ...extra, ...marks].map(({ date, amount }) => ({ date, amount }));
}

/** Null when the bank never showed a value on or before `today`. */
export function estimatePayoff(input: {
  values: readonly BankValue[];
  payments: readonly BankPayment[];
  /** Capital still owed per the schedule; the rate accrues on it. */
  capital: number;
  /** The debt's stored annual nominal percentage. */
  annualNominal: number | null | undefined;
  today: string;
}): BankEstimate | null {
  const { payments, today } = input;
  const known = input.values.filter((v) => v.date <= today).sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  const last = known.at(-1);
  if (!last) return null;

  const effective = nominalToEffectiveAnnual(input.annualNominal ?? 0) / 100;
  const base = input.capital > 0 ? input.capital : last.amount;
  let dailyAccrual = base * (Math.pow(1 + effective, 1 / 365) - 1);
  let accrualSource: BankEstimate["accrualSource"] = "rate";

  const previous = known.filter((v) => v.date < last.date).at(-1);
  // A payment dated on a value's own day is taken as not yet included in it.
  if (previous && !payments.some((p) => p.date >= previous.date && p.date < last.date)) {
    const slope = (last.amount - previous.amount) / daysBetween(previous.date, last.date);
    const limit = dailyAccrual > 0 ? dailyAccrual * MAX_SLOPE_OVER_RATE : previous.amount * MAX_DAILY_GROWTH;
    if (slope > 0 && slope <= limit) {
      dailyAccrual = slope;
      accrualSource = "history";
    }
  }

  const days = Math.max(0, daysBetween(last.date, today));
  const after = payments.filter((p) => p.date >= last.date && p.date <= today);
  const paid = roundCents(after.reduce((s, p) => s + p.amount, 0));
  return {
    amount: Math.max(0, roundCents(last.amount + dailyAccrual * days - paid)),
    valueId: last.id,
    value: last.amount,
    date: last.date,
    days,
    dailyAccrual: roundCents(dailyAccrual),
    accrualSource,
    paid,
    sameDayPayments: after.filter((p) => p.date === last.date).length,
  };
}
