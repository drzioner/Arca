import { toMonthly } from "@/lib/format";
import {
  applyPayments,
  monthlyRate,
  paymentCoversInterest,
  payoffMonths,
} from "@/lib/debt-interest";
import {
  capitalAndInterestPayment,
  constantPrincipal,
  firstPaymentDate,
  firstScheduledMonth,
  instalmentOn,
  instalmentSchedule,
  isEstimate,
  monthlyCharges,
  pastPaymentMonths,
  paymentDateIn,
  remainingTerm,
  replayHistory,
  type DebtDates,
  type DebtTerms,
} from "@/lib/debt-terms";
import { accruedInterestEstimate, addMonths } from "@/lib/debt-rate";
import type { Debt, RecurringItem } from "@/db/schema";
import type { DebtTrailEntry } from "@/lib/debt-trail";
import type { BillControl } from "@/lib/bill-groups";
import type { BankEstimate } from "@/lib/debt-bank-value";

/**
 * What the recurring bills linked to a debt cost per month — the debt's minimum
 * monthly payment defaults to this, because a linked bill *is* the payment and
 * typing the same figure twice only creates a chance for the two to disagree.
 *
 * Frequencies are normalised (a quarterly bill contributes a third of its amount each
 * month), and several linked bills add up. Rounded to cents so it drops cleanly into
 * an amount keypad.
 */
export function linkedBillsMonthlyTotal(bills: readonly RecurringItem[]): number {
  const total = bills.reduce((sum, b) => sum + toMonthly(b.amount, b.frequency), 0);
  return Math.round(total * 100) / 100;
}

/** A number as an amount-keypad expression string (comma decimal); "" for zero, which
 *  is what the keypads treat as empty. */
export function amountToExpr(amount: number): string {
  return amount ? String(amount).replace(".", ",") : "";
}

export function monthsElapsed(startMonth: string, asOf: Date = new Date()): number {
  const [sy, sm] = startMonth.split("-").map(Number);
  return Math.max(0, (asOf.getFullYear() - sy) * 12 + (asOf.getMonth() + 1 - sm));
}

/** Local YYYY-MM-DD — never toISOString(), which shifts the day across UTC. */
function toDateString(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** YYYY-MM of a YYYY-MM-DD date. */
function monthOf(date: string): string {
  return date.slice(0, 7);
}

/**
 * The date `startingBalance` was actually true.
 *
 * Falls back to the start date for debts created before the two were separated, which is
 * exactly the behaviour those debts already had.
 */
export function debtBalanceDate(debt: {
  balanceDate?: string | null;
  startDate?: string | null;
  startMonth: string;
}): string {
  return debt.balanceDate ?? debt.startDate ?? `${debt.startMonth}-01`;
}

/**
 * The months that carry a payment between two dates, first instalment falling one month
 * *after* `fromDate` — a debt is taken on day one and repaid from the month after.
 *
 * The single place that convention lives. It used to be implied in three different
 * places that disagreed: an exclusive `monthsElapsed` count, an inclusive `monthRange`
 * in debt-recurring-paid.ts, and `payoffAnchor` treating the current month as the next
 * payment. That spread is what put the projected payoff date out by a month or two
 * depending on whether a recurring bill happened to be linked.
 */
export function scheduledPaymentMonths(fromDate: string, toDate: string): string[] {
  const first = addMonths(monthOf(fromDate), 1);
  const last = monthOf(toDate);
  const months: string[] = [];
  let cursor = first;
  // Bounded so a nonsense date can't spin forever.
  for (let i = 0; i < 1200 && cursor <= last; i++) {
    months.push(cursor);
    cursor = addMonths(cursor, 1);
  }
  return months;
}

/**
 * The month the next payment falls in: one month after whichever is later, the balance
 * date or the last month already accounted for. Replaces payoffAnchor, which anchored on
 * the current month and so double-counted a payment already recorded this month.
 *
 * With a payment history (a linked bill: `lastRecordedMonth` is the calendar month of its
 * latest payment) the next one is the month after that payment, never before this month:
 * a bill still to come this month is this month's payment, not next month's.
 *
 * A debt with a first payment month never starts before it.
 */
export function firstOutstandingMonth(
  debt: DebtDates,
  lastRecordedMonth?: string | null,
  asOf: Date = new Date(),
): string {
  const balanceDate = debtBalanceDate(debt);
  if (lastRecordedMonth) {
    const next = addMonths([monthOf(balanceDate), lastRecordedMonth].reduce((a, b) => (a > b ? a : b)), 1);
    const thisMonth = monthOf(toDateString(asOf));
    const first = debt.firstPaymentMonth ? firstScheduledMonth(debt) : "";
    return [next, thisMonth, first].reduce((a, b) => (a > b ? a : b));
  }
  if (debt.firstPaymentMonth) {
    const past = pastPaymentMonths(debt, toDateString(asOf));
    return past.length > 0 ? addMonths(past.at(-1)!, 1) : firstScheduledMonth(debt);
  }
  // Months already accounted for: every scheduled payment between the balance date and
  // now. Derived here rather than taken from the caller so the unlinked path lands on the
  // same month as the linked one — a debt shouldn't shift its payoff date by a month
  // purely because a recurring bill happens to be attached to it.
  const scheduled = scheduledPaymentMonths(balanceDate, toDateString(asOf));
  const covered = [monthOf(balanceDate), scheduled.at(-1) ?? "", lastRecordedMonth ?? ""].reduce((a, b) =>
    a > b ? a : b,
  );
  // A balance date in the future keeps its own later schedule; no clamp to today needed,
  // since `scheduled` already reaches the present for any past balance date.
  return addMonths(covered, 1);
}

/** A debt's real payment history, one entry per month since it started — including
 *  months where nothing was paid, which still accrue interest. */
export type DebtProgress = {
  /** Cash actually paid. Not the same as principal retired once interest is involved. */
  total: number;
  byMonth: { month: string; amount: number }[];
  /** The date of the latest payment counted; null when none was. */
  lastPaidDate?: string | null;
};

/**
 * How much of the debt has actually been retired, and what's left.
 *
 * Without an interest rate this is the original arithmetic: every euro paid comes
 * straight off the balance. With one, the history is replayed month by month so each
 * payment covers that month's interest first — so `amountPaid` is *principal* retired,
 * always ≤ the cash in `progress.total`.
 */
export function debtBalance(
  debt: Debt,
  progress: DebtProgress | null,
  asOf: Date = new Date(),
  /** Extra and lump-sum payments logged on the debt (debt_payments, kind "extra"). */
  extras: readonly DebtExtraPayment[] = [],
) {
  const rate = monthlyRate(debt.interestRate);
  const balanceDate = debtBalanceDate(debt);
  const asOfDate = toDateString(asOf);
  const charges = monthlyCharges(debt);
  const ciPayment = capitalAndInterestPayment(debt);
  // Everything is measured from the balance date, not the debt's start date. With the
  // default (balance date = today) there are no months in between, so nothing is assumed
  // repaid and the balance you entered is the balance you have.
  const scheduled = debt.firstPaymentMonth ? pastPaymentMonths(debt, asOfDate) : scheduledPaymentMonths(balanceDate, asOfDate);
  // An extra payment counts from the balance date on (one logged the day the balance was
  // entered still comes off it) up to the date the balance is read for.
  const counted = extras.filter((e) => e.amount > 0 && e.date >= balanceDate && e.date <= asOfDate);

  if (debt.firstPaymentMonth || debt.instalmentType !== "fixed" || debt.rateHistory || charges > 0 || debt.termMonths != null) {
    return balanceByTerms(debt, progress, scheduled, counted);
  }

  if (rate === 0) {
    const extraPaid = counted.reduce((s, e) => s + e.amount, 0);
    const paid =
      progress !== null
        ? progress.byMonth.length > 0
          ? progress.byMonth.reduce((s, m) => s + Math.max(0, roundCents(m.amount - charges)), 0)
          : Math.max(0, roundCents(progress.total - charges * scheduled.length))
        : scheduled.length * ciPayment;
    const amountPaid = Math.min(paid + extraPaid, debt.startingBalance);
    return { amountPaid, currentBalance: Math.max(debt.startingBalance - amountPaid, 0) };
  }

  // No links to read a history from — assume the schedule was kept to, which is the
  // same assumption the interest-free branch's linear model makes.
  const months = progress ? progress.byMonth.map((m) => m.month) : scheduled;
  const payments = progress
    ? progress.byMonth.map((m) => Math.max(0, roundCents(m.amount - charges)))
    : scheduled.map(() => ciPayment);
  // An extra joins its month's payment; one in the balance month itself (or a month the
  // history doesn't cover) comes straight off the balance before the first month.
  let upfront = 0;
  for (const e of counted) {
    const i = months.indexOf(monthOf(e.date));
    if (i === -1) upfront += e.amount;
    else payments[i] += e.amount;
  }
  const start = Math.max(0, Math.round((debt.startingBalance - upfront) * 100) / 100);
  const currentBalance = applyPayments(start, rate, payments);
  return { amountPaid: Math.max(debt.startingBalance - currentBalance, 0), currentBalance };
}

const roundCents = (n: number) => Math.round(n * 100) / 100;

/**
 * debtBalance for a debt with repayment terms of its own (lib/debt-terms.ts), replayed
 * month by month:
 * - no month before the first payment counts, so no interest is added for those months;
 * - a constant-capital month that was paid repays its fixed principal, whatever the
 *   linked bill's own amount says;
 * - an irregular debt only goes down by payments that were recorded (its bill's matched
 *   transactions, or payments logged by hand); a scheduled month without one still
 *   accrues interest.
 */
function balanceByTerms(debt: Debt, progress: DebtProgress | null, scheduled: readonly string[], extras: readonly DebtExtraPayment[]) {
  const constant = constantPrincipal(debt) != null;
  const first = firstScheduledMonth(debt);
  const charges = monthlyCharges(debt);
  const ciPayment = capitalAndInterestPayment(debt);
  const months = progress
    ? progress.byMonth
        .filter((m) => !debt.firstPaymentMonth || m.month >= first || m.amount > 0)
        .map(({ month, amount }) => {
          const paid = amount > 0 && debt.minimumPayment > 0 ? Math.max(1, Math.round(amount / debt.minimumPayment)) : Number(amount > 0);
          return constant
            ? { month, cash: 0, instalments: paid }
            : { month, cash: Math.max(0, roundCents(amount - charges)), instalments: 0 };
        })
    : scheduled.map((month) => ({
        month,
        // Fixed payments are total cash: only the part above the charges reaches the balance.
        cash: constant || debt.instalmentType === "irregular" ? 0 : ciPayment,
        instalments: constant ? 1 : 0,
      }));
  let upfront = 0;
  for (const e of extras) {
    const month = monthOf(e.date);
    // Paid before this month's own date: the month counts from now on, interest included.
    const last = months.at(-1)?.month ?? "";
    if (!progress && month >= first && month > last) {
      const from = last ? addMonths(last, 1) : first;
      for (let m = from; m <= month; m = addMonths(m, 1)) months.push({ month: m, cash: 0, instalments: 0 });
    }
    const entry = months.find((m) => m.month === month);
    if (entry) entry.cash += e.amount;
    else upfront += e.amount;
  }
  const start = Math.max(0, Math.round((debt.startingBalance - upfront) * 100) / 100);
  const currentBalance = replayHistory(debt, start, months);
  return { amountPaid: Math.max(debt.startingBalance - currentBalance, 0), currentBalance };
}

/** An extra or lump-sum payment logged on a debt (debt_payments, kind "extra"). */
export type DebtExtraPayment = { date: string; amount: number };

// `progress` is the payment history from the debt's linked recurring bills, or null when
// it has no links — in which case the linear minimumPayment × monthsElapsed model applies.
// `extras` are the extra payments logged on it, which come off the balance on their date.
export function computeDebt(debt: Debt, progress: DebtProgress | null, extras: readonly DebtExtraPayment[] = []) {
  const rate = monthlyRate(debt.interestRate);
  const { amountPaid, currentBalance } = debtBalance(debt, progress, new Date(), extras);
  const principal = constantPrincipal(debt);
  const ciPayment = capitalAndInterestPayment(debt);
  // The calendar month of the latest payment counted: the schedule resumes after it.
  const lastRecorded = progress?.lastPaidDate ? monthOf(progress.lastPaidDate) : null;
  const nextMonth = firstOutstandingMonth(debt, lastRecorded);
  const termLeft = termMonthsLeft(debt, nextMonth);
  const termActive = termLeft != null && termLeft > 0;
  const coversInterest = paymentCoversInterest(currentBalance, ciPayment, rate);
  const canPay = principal != null || coversInterest;
  const schedule = currentBalance > 0 && canPay ? instalmentSchedule(debt, currentBalance, { termMonths: termActive ? termLeft : null }) : [];
  const monthsRemaining = currentBalance === 0
    ? 0
    : termActive
      ? (schedule.length > 0 ? schedule.length : null)
      : principal != null
        ? schedule.length
        : debt.minimumPayment > 0
          ? (coversInterest ? payoffMonths(currentBalance, ciPayment, rate) : null)
          : null;
  // A payment at or below the monthly interest never clears the debt. Distinct from
  // "no payment set" (also null months), so the UI can say which is wrong. A contracted
  // term is no exception: the same gate decides whether it can ever pay off. Once the
  // term has elapsed with a balance left, normal amortisation applies above.
  const neverPaysOff =
    principal == null &&
    currentBalance > 0 &&
    debt.minimumPayment > 0 &&
    !coversInterest;
  // The FINAL payment's date (not the month after). With N payments left, counting from
  // the first outstanding one, the last falls (N − 1) months later. Keep the debt's own
  // payment day (its start date's day) so the date shows a real day, not the 1st.
  const lastPaymentDate =
    monthsRemaining != null && monthsRemaining > 0
      ? (() => {
          const [fy, fm] = nextMonth.split("-").map(Number);
          const d = new Date(fy, fm - 1 + (monthsRemaining - 1), 1);
          const day = debt.startDate ? Number(debt.startDate.slice(8, 10)) || 1 : 1;
          const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
          d.setDate(Math.min(day, lastDay));
          return d;
        })()
      : null;
  // What the interest actually costs over the rest of the payoff — 0 without a rate.
  const remainingInterest = Math.round(schedule.reduce((s, e) => s + e.interest, 0) * 100) / 100;
  // Estimated balance today: principal plus interest accrued since the last payment (or
  // the balance date), at the daily rate derived from the effective annual rate. Only
  // shown as an estimate; net worth and totals keep using the principal.
  const asOfDate = toDateString(new Date());
  const balanceDate = debtBalanceDate(debt);
  const accrualDate = progress?.lastPaidDate && progress.lastPaidDate > balanceDate ? progress.lastPaidDate : balanceDate;
  const accruedDays = Math.max(0, daysBetween(accrualDate, asOfDate));
  const accruedInterest = currentBalance > 0 ? accruedInterestEstimate(currentBalance, debt.interestRate, accruedDays) : 0;
  const estimatedBalanceToday = roundCents(currentBalance + accruedInterest);
  return {
    amountPaid,
    currentBalance,
    monthsRemaining,
    lastPaymentDate,
    neverPaysOff,
    remainingInterest,
    lastRecordedMonth: lastRecorded,
    instalment: instalmentOn(debt, currentBalance),
    principal,
    startsIn: debt.firstPaymentMonth ? Math.max(0, monthsElapsedBetween(addMonths(monthOf(asOfDate), 1), nextMonth)) : 0,
    estimated: isEstimate(debt),
    accrualDate,
    accruedDays,
    accruedInterest,
    estimatedBalanceToday,
  };
}

/**
 * How many instalments the contracted term still has from `nextMonth`: the stored term
 * count (or the endMonth fallback) less the payments the contract has already passed.
 */
export function termMonthsLeft(
  debt: DebtDates & Pick<Debt, "endMonth" | "termMonths" | "balanceDate" | "startDate" | "startMonth">,
  nextMonth: string,
): number | null {
  const total = remainingTerm(debt);
  if (total == null) return null;
  const balanceDate = debtBalanceDate(debt);
  const contractStart = debt.firstPaymentMonth ? firstScheduledMonth(debt) : addMonths(monthOf(balanceDate), 1);
  const elapsed = Math.max(0, monthsElapsedBetween(contractStart, nextMonth));
  return Math.max(0, total - elapsed);
}

/** Whole days from one YYYY-MM-DD to another (negative when `to` is earlier). */
function daysBetween(from: string, to: string): number {
  const a = new Date(`${from}T12:00:00`).getTime();
  const b = new Date(`${to}T12:00:00`).getTime();
  return Math.round((b - a) / 86_400_000);
}

/** Whole months from one YYYY-MM to another; negative when `to` is earlier. */
function monthsElapsedBetween(from: string, to: string): number {
  const index = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7));
  return index(to) - index(from);
}

/**
 * The period a debt gives its linked bills, so their due dates and reminders follow it:
 * from the first payment (else the debt's start date) to the projected last one. An
 * irregular debt's end is only a guess, so its bills stay open until it is settled.
 */
export function debtBillPeriod(debt: DebtTerms): { startDate: string; dueDay: number; endDate: string | null } {
  const start = debt.startDate ?? `${debt.startMonth}-01`;
  const dueDay = Number(start.slice(8, 10)) || 1;
  const startDate = firstPaymentDate(debt) ?? start;
  if (debt.instalmentType === "irregular") return { startDate, dueDay, endDate: null };
  const term = remainingTerm(debt);
  if (debt.firstPaymentMonth || term != null || constantPrincipal(debt) != null) {
    const schedule = instalmentSchedule(debt, debt.startingBalance);
    const endDate = schedule.length > 0 ? paymentDateIn(debt, addMonths(firstScheduledMonth(debt), schedule.length - 1)) : null;
    return { startDate, dueDay, endDate };
  }
  return {
    startDate,
    dueDay,
    endDate: computeDebtBillEndDate(start, debt.startingBalance, debt.minimumPayment, debt.interestRate, monthlyCharges(debt)),
  };
}

// The linked recurring bill's end date: the full date of the debt's final payment,
// projected from the FULL starting balance (a freshly created/edited debt has the
// whole balance still outstanding). Keeps the bill's day-of-month aligned with the
// debt's start date. Null when there's no minimum payment to project from, or when the
// payment can never clear the interest.
export function computeDebtBillEndDate(
  startDate: string,
  startingBalance: number,
  minimumPayment: number,
  interestRate?: number | null,
  charges: number = 0,
): string | null {
  const servicePayment = Math.max(0, minimumPayment - Math.max(0, charges));
  if (servicePayment <= 0 || startingBalance <= 0) return null;
  const months = payoffMonths(startingBalance, servicePayment, monthlyRate(interestRate));
  if (months == null || months <= 0) return null;
  // The first instalment falls one month after the start date (scheduledPaymentMonths),
  // so N payments end N months out, not N − 1 — this is what keeps the bill's stored end
  // date equal to the debt's own last-payment date.
  // The day is clamped to the target month's length (Jan 31 + 10 months is Nov 30, not
  // Dec 1) — the same clamp computeDebt applies to lastPaymentDate, so the bill's end
  // date and the debt's own last payment can't land in different months.
  const [y, m, d] = startDate.split("-").map(Number);
  const end = new Date(y, (m - 1) + months, 1);
  const lastDay = new Date(end.getFullYear(), end.getMonth() + 1, 0).getDate();
  end.setDate(Math.min(d || 1, lastDay));
  return `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, "0")}-${String(end.getDate()).padStart(2, "0")}`;
}

// When an original amount is set (and genuinely bigger than the starting balance —
// i.e. tracking began after some of it was already paid off), progress is measured
// against that true original total instead of the starting balance alone.
function hasOriginalAmount(debt: Debt): boolean {
  return debt.originalAmount != null && debt.originalAmount > debt.startingBalance;
}

/** The denominator progress is measured against: originalAmount when set, else startingBalance. */
export function debtEffectiveTotal(debt: Debt): number {
  return hasOriginalAmount(debt) ? debt.originalAmount! : debt.startingBalance;
}

/** The numerator: originalAmount − currentBalance when set, else the modeled amountPaid. */
export function debtEffectivePaid(debt: Debt, amountPaid: number, currentBalance: number): number {
  return hasOriginalAmount(debt) ? debt.originalAmount! - currentBalance : amountPaid;
}

// The "% paid/received" figure for a single debt — see debtEffectiveTotal/debtEffectivePaid
// above for why this needs to differ from a plain amountPaid/startingBalance ratio when an
// original amount is set (that ratio would otherwise read as 0% for a debt that already
// had a head start before tracking began).
export function debtPaidPct(debt: Debt, amountPaid: number, currentBalance: number): number {
  const total = debtEffectiveTotal(debt);
  if (total <= 0) return 0;
  return Math.min(Math.max((debtEffectivePaid(debt, amountPaid, currentBalance) / total) * 100, 0), 100);
}

// Projected future payments toward payoff, one per month, starting this month —
// each capped at whatever balance remains, so the final entry is prorated instead
// of always equal to minimumPayment (e.g. a 1100 balance at 300/month shows
// 300, 300, 300, 200, not four full 300s).
export function computeDebtPayoffSchedule(
  debt: Debt,
  currentBalance: number,
  /** Last month a payment was actually recorded, so the schedule resumes after it. */
  lastRecordedMonth?: string | null,
): { date: Date; amount: number; interest: number; principal: number; charges: number }[] {
  if (currentBalance <= 0 || (debt.minimumPayment <= 0 && constantPrincipal(debt) == null)) return [];
  // Starts at the first payment not already accounted for — the same anchor
  // computeDebt's last-payment date uses, so the list and the date always agree.
  const nextMonth = firstOutstandingMonth(debt, lastRecordedMonth);
  const termLeft = termMonthsLeft(debt, nextMonth);
  // An elapsed term with a balance left falls back to normal amortisation instead of
  // treating the debt as paid or writing off a final balloon payment.
  const termMonths = termLeft != null && termLeft > 0 ? termLeft : null;
  const [fy, fm] = nextMonth.split("-").map(Number);
  // Interest-bearing debts split each payment; without a rate `interest` is 0 throughout
  // and this reduces to the old "full payment until the prorated last one".
  return instalmentSchedule(debt, currentBalance, { termMonths }).map(
    (entry, i) => ({
      date: new Date(fy, fm - 1 + i, 1),
      amount: entry.amount,
      interest: entry.interest,
      principal: entry.principal,
      charges: entry.charges ?? 0,
    }),
  );
}

export type ComputedDebt = {
  debt: Debt;
  // The recurring bills that pay this debt off — their paid months drive amountPaid.
  linkedBills: RecurringItem[];
  linkedBillIds: number[];
  amountPaid: number;
  /** Capital per the schedule: what instalments, term and simulator run on. */
  currentBalance: number;
  /** What is shown as owed today: the bank's figure rolled forward, else the capital. */
  owedBalance: number;
  /** The debt with its personal-loan movements counted: what progress is measured
   *  against. `debt` stays the stored row, the one the form edits. */
  balanceDebt: Debt;
  bank: BankEstimate | null;
  monthsRemaining: number | null;
  // Date of the final payment (last payment month), or null when already settled.
  lastPaymentDate: Date | null;
  /** The minimum payment doesn't cover the monthly interest — this debt grows forever. */
  neverPaysOff: boolean;
  /** Interest still to be paid over the remaining term. 0 on an interest-free debt. */
  remainingInterest: number;
  /** Last month a payment was actually recorded, so the schedule resumes after it. */
  lastRecordedMonth: string | null;
  /** What is due each month now: the monthly payment, or this month's constant-capital instalment. */
  instalment: number;
  /** The fixed principal of a constant-capital debt; null for the others. */
  principal: number | null;
  /** Months, counted from next month, before its first payment falls. */
  startsIn: number;
  /** Its projections are estimates (variable rate or irregular payments). */
  estimated: boolean;
  /** The money that came in on it and the payments, with their notes (lib/debt-trail.ts). */
  trail: DebtTrailEntry[];
  /** Date the daily accrual starts from: last payment, else the balance/disbursement date. */
  accrualDate: string;
  /** Whole days since `accrualDate`. */
  accruedDays: number;
  /** Estimated interest accrued since `accrualDate` (principal × daily rate × days). */
  accruedInterest: number;
  /** Estimated balance today: principal + accrued interest. An estimate only. */
  estimatedBalanceToday: number;
};

/** A credit card's revolving debt, derived from its account balance (never a debts row). */
export interface CardDebtObligation {
  bankId: number;
  name: string;
  icon: string | null;
  color: string | null;
  /** What is owed now (positive), derived from the card account's balance. */
  owed: number;
  creditLimit: number | null;
  /** Limit minus owed; null when the limit isn't set. */
  available: number | null;
  statementDay: number | null;
  dueDay: number | null;
  /** Next payment due date on or after today (YYYY-MM-DD), when a due day is set. */
  dueDate: string | null;
  /** Stored deferred purchase E.A. rate percentage (from card_costs), when known. */
  deferredEaPercent?: number | null;
  /** The card's latest imported statement, when there is one. */
  statement?: {
    cutDate: string;
    payByDate: string;
    totalPayment: number;
    minimumPayment: number | null;
    /** Instalments of deferred purchases still to come, per month (YYYY-MM). */
    future: { month: string; amount: number }[];
  };
}

/** What the Debts page loads (see load-debts.ts). */
export interface DebtsPageData {
  bills: RecurringItem[];
  computed: ComputedDebt[];
  /** Debts in the "owed" direction — money others owe you. */
  computedOwed: ComputedDebt[];
  /** Credit cards shown as revolving debt from their account balance. */
  cardDebts: CardDebtObligation[];
  totalDebt: number;
  /** Sum of current balances of "owed" debts (money coming in). */
  totalOwed: number;
  totalMonthly: number;
}

/** This month's free to spend, for the extra-payment simulator (see load-debts.ts). */
export interface DebtsFreeToSpend {
  /** Recurring income this month; 0 means there is nothing to measure against. */
  income: number;
  /** Free to spend each month before any extra payment. */
  free: number;
}

/** One debt's payment in "This month's payments" (see loadDebtsMonthPayments). */
export interface DebtMonthPayment {
  debtId: number;
  /** "bill": paid by a linked recurring bill due this month; "notDue": linked, but its
   *  bill isn't due this month (or its first payment is still to come); "unlinked": no
   *  bill, marked by hand; "log": irregular payments, recorded with their real amount. */
  kind: "bill" | "notDue" | "unlinked" | "log";
  amount: number;
  /** Paid by a bill with a variable amount: `amount` is that bill's, not the debt's own. */
  variable?: boolean;
  /** `amount` is an estimate: that bill isn't paid yet. */
  estimated?: boolean;
  /** What to suggest when marking a variable bill paid; undefined for a fixed one. */
  estimate?: number | null;
  /** The financial month (YYYY-MM). */
  month: string;
  paid: boolean;
  /** YYYY-MM-DD: the matched transaction's date or the day it was marked. */
  paidOn: string | null;
  source: "match" | "manual" | null;
  /** The linked bill's due date this month. */
  dueDate: string | null;
  /** An unlinked debt's payment day (its start date's day). */
  dueDay: number | null;
  /** The bill status control's state; null when there is nothing to mark. */
  control: BillControl | null;
  billId: number | null;
  /** The linked bill when it has no pattern, for "Teach Arca the pattern". */
  item: RecurringItem | null;
}

export interface DebtsMonthPayments {
  month: string;
  payments: DebtMonthPayment[];
  /** Extra payments logged this calendar year. */
  extraThisYear: number;
}

// ── Order ─────────────────────────────────────────────────────────────────────

/**
 * The payoff order: how the simulator's extra is shared out, and the order "Your
 * debts" lists them in. "Quickest win first" (the "snowball": the smallest balance
 * first, so a debt is gone soonest), "Highest interest first" (the "avalanche", which
 * saves the most interest) or "Spread over all debts" (the extra in equal parts over
 * every open debt; listed highest interest first). Saved in app settings
 * (debt_payoff_order, see getDebtPayoffOrder).
 */
export const DEBT_SORTS = ["quickest", "interest", "spread"] as const;
export type DebtSort = (typeof DEBT_SORTS)[number];

/** Stored values from before the three-way switch, and what they are now. */
const LEGACY_DEBT_SORTS: Readonly<Record<string, DebtSort>> = { smallest: "quickest" };

/** A stored order; a legacy value reads as its new one, anything unknown is the
 *  default, highest interest first. */
export function parseDebtSort(value: string | null | undefined): DebtSort {
  if (value != null && Object.hasOwn(LEGACY_DEBT_SORTS, value)) return LEGACY_DEBT_SORTS[value];
  return (DEBT_SORTS as readonly string[]).includes(value ?? "") ? (value as DebtSort) : "interest";
}

/** Debts in the chosen order. Paid-off debts always come last; ties go to the smaller balance. */
export function sortDebts<T extends Pick<ComputedDebt, "debt" | "currentBalance">>(list: readonly T[], sort: DebtSort): T[] {
  const rate = (c: T) => c.debt.interestRate ?? 0;
  const byRate = (a: T, b: T) => rate(b) - rate(a);
  const compare: Record<DebtSort, (a: T, b: T) => number> = {
    quickest: (a, b) => a.currentBalance - b.currentBalance,
    interest: byRate,
    spread: byRate,
  };
  return [...list].sort(
    (a, b) =>
      Number(a.currentBalance <= 0) - Number(b.currentBalance <= 0) ||
      compare[sort](a, b) ||
      a.currentBalance - b.currentBalance,
  );
}
