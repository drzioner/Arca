import { db } from "@/db";
import { billPayments, debtPayments, debtRecurring, recurringItems, transactions } from "@/db/schema";
import type { RecurringItem } from "@/db/schema";
import {
  dueKey,
  hasNoDueDates,
  matchBillPayments,
  paidAmount,
  paymentFitsItem,
  paymentReachDays,
  type BillPaymentMatches,
  type BillTx,
  type DirectionOf,
} from "@/lib/bill-match";
import { occurrencesBetween } from "@/lib/recurring-occurrence";
import { isVariableAmount } from "@/lib/amount-mode";
import { loadRecurringEstimates, withEstimates } from "@/lib/recurring-estimate";
import { recurringItemPatterns } from "@/lib/recurring-patterns";
import { eq, sql } from "drizzle-orm";
import { isInternalTransferExpr } from "@/lib/internal-transfers";
import { getPersonalLoans, type PersonalLoans } from "@/lib/personal-loans";
import { isPersonalLoanTransferType } from "@/lib/transfer-types";
import { debtBalanceDate, type DebtExtraPayment, type DebtProgress } from "@/app/debts/debt-shared";
import {
  currentFinancialMonth,
  financialMonthForDate,
  financialMonthRangeByMonth,
  offsetFinancialMonth,
  shiftDate,
  todayStr,
  type FinancialMonthConfig,
} from "@/lib/date-range";

/**
 * Debt payoff progress, derived from the paid-months history of the recurring bills a
 * debt is linked to (replacing the older "sum transactions in linked categories" model).
 *
 * A bill counts as paid in a given financial month using the same rule as the bills
 * calendar (see lib/bill-status.ts): a manual mark in bill_payments always wins,
 * otherwise each of the bill's due dates in that month is paid by its nearest payment
 * (lib/bill-match.ts — the same pairing the statuses use, so a date paid on Budget is
 * paid here). A marked month contributes the marked amount (else the bill's amount),
 * any other month the bill's amount once per paid due date. A bill with a variable amount
 * contributes what each payment really was, and its estimate only where none can be known.
 *
 * The months are financial months (payday to payday), the ones the bill statuses use,
 * from the one the balance date falls in: in that first month only payments after the
 * balance date count. A month the history can't tell about is taken as paid on schedule:
 * one that ended before the first imported transaction, or any ended month of a bill
 * without a match pattern (nothing could ever match it).
 */

export type DebtRecurringLinks = {
  /** debtId → linked recurring item ids */
  linkMap: Map<number, number[]>;
  /** recurring item id → item */
  itemsById: Map<number, RecurringItem>;
  /**
   * Paid per debt, from the linked bills' paid months between the debt's balance date and
   * the financial month `endMonth` (defaults to the current one — pass an earlier one to
   * reconstruct a historical balance). `null` for a debt with no links — callers fall back to the
   * linear minimumPayment × monthsElapsed model.
   *
   * Takes the debt rather than an id because the direction decides which way the
   * matching transactions move: a debt you owe is paid off by expenses, one you are
   * owed by the income landing back in your account.
   */
  paidFor: (
    debt: {
      id: number;
      startMonth: string;
      startDate?: string | null;
      /** Payments before this are already reflected in the debt's starting balance. */
      balanceDate?: string | null;
      direction?: string | null;
      /** "irregular": count what was really paid instead of the bill's own amount. */
      instalmentType?: string | null;
    },
    endMonth?: string,
  ) => DebtProgress | null;
  /** The extra and lump-sum payments logged on a debt (debt_payments, kind "extra")
   *  plus linked personal-loan repayments, oldest first. Pass them to computeDebt / debtBalance. */
  extrasFor: (debtId: number) => DebtExtraPayment[];
  /** The debt with its personal-loan movements counted (lib/personal-loans.ts). */
  debtFor: PersonalLoans["debtFor"];
};

/** Re-exported so callers don't need both modules for the one type. */
export type { DebtProgress };

function nextDay(date: string): string {
  const d = new Date(`${date}T12:00:00`);
  d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const sumPaid = (txs: readonly BillTx[]) => txs.reduce((s, tx) => s + paidAmount(tx), 0);
const minDate = (a: string, b: string) => (a < b ? a : b);
const maxDate = (a: string, b: string) => (a > b ? a : b);

export async function getDebtRecurringLinks(
  financialMonth: FinancialMonthConfig,
): Promise<DebtRecurringLinks> {
  const [links, extraRows, loans] = await Promise.all([
    db.select().from(debtRecurring),
    db
      .select({ debtId: debtPayments.debtId, date: debtPayments.date, amount: debtPayments.amount })
      .from(debtPayments)
      .where(eq(debtPayments.kind, "extra"))
      .orderBy(debtPayments.date),
    getPersonalLoans(),
  ]);
  const extrasByDebt = new Map<number, DebtExtraPayment[]>();
  for (const row of extraRows) {
    const list = extrasByDebt.get(row.debtId) ?? [];
    list.push({ date: row.date, amount: row.amount });
    extrasByDebt.set(row.debtId, list);
  }
  const extrasFor = (debtId: number) =>
    [...(extrasByDebt.get(debtId) ?? []), ...loans.repaymentsFor(debtId)].sort((a, b) => a.date.localeCompare(b.date));
  const { debtFor } = loans;

  const linkMap = new Map<number, number[]>();
  for (const row of links) {
    const list = linkMap.get(row.debtId) ?? [];
    list.push(row.recurringItemId);
    linkMap.set(row.debtId, list);
  }

  if (links.length === 0) {
    return { linkMap, itemsById: new Map(), paidFor: () => null, extrasFor, debtFor };
  }

  const linkedIds = new Set(links.map((l) => l.recurringItemId));
  // Both directions, filtered per debt below. Restricting this to expenses (as it once
  // did) silently broke every "owed" debt: money lent out is repaid by *income*
  // transactions, so nothing ever matched, paidFor returned 0 for a debt that does have
  // links — never null — and the linear fallback could not kick in either. The debt then
  // showed 0% received and a payoff date a full elapsed-term too late.
  const [storedItems, payments, allTx, estimates] = await Promise.all([
    db.select().from(recurringItems),
    db.select().from(billPayments),
    db.select({
      id: transactions.id,
      date: transactions.date,
      amount: transactions.amount,
      correctedAmount: transactions.correctedAmount,
      direction: transactions.direction,
      description: transactions.description,
      rawDescription: transactions.rawDescription,
      recurringItemId: transactions.recurringItemId,
      transferType: transactions.transferType,
      debtId: transactions.debtId,
      notIncome: sql<number>`(${isInternalTransferExpr} OR ${transactions.isReimbursement})`,
    }).from(transactions),
    loadRecurringEstimates(financialMonth),
  ]);
  const items = withEstimates(storedItems, estimates);
  // A repayment linked to a person's debt already counts as one of its extras.
  const billTx = allTx.filter((t) => !(t.debtId != null && isPersonalLoanTransferType(t.transferType)));

  const itemsById = new Map(items.filter((i) => linkedIds.has(i.id)).map((i) => [i.id, i]));
  const firstTxDate = allTx.reduce<string | null>((min, t) => (min == null || t.date < min ? t.date : min), null);

  // (itemId, month) → manual mark
  const paymentKey = (itemId: number, month: string) => `${itemId}:${month}`;
  const paymentByItemMonth = new Map(payments.map((p) => [paymentKey(p.recurringItemId, p.month), p]));

  // The whole history paired once (per direction, below). The items the statuses list
  // compete here too, so a charge that pays another bill doesn't also pay a debt's.
  const competitors = items.filter((i) => i.active || linkedIds.has(i.id));
  const historyFrom = firstTxDate ?? todayStr();
  const historyTo = shiftDate(todayStr(), 62);
  const matchesByDirection = new Map<boolean, BillPaymentMatches>();
  // A debt in the "owed" direction is repaid *to* you, so its bills settle on income.
  const directionOf = (owed: boolean): DirectionOf => (item) =>
    (owed && linkedIds.has(item.id)) || item.type === "income" ? "income" : "expense";
  function matchesFor(owed: boolean): BillPaymentMatches {
    let matches = matchesByDirection.get(owed);
    if (!matches) {
      matches = matchBillPayments(competitors, billTx, historyFrom, historyTo, directionOf(owed));
      matchesByDirection.set(owed, matches);
    }
    return matches;
  }

  /** The payments of the item's due dates in [datesFrom, to] (paid after `after`),
   *  and how many dates it is due in [scheduleFrom, to]. An item with no date at all is
   *  due once a month and paid by any payment in the range no dated item took. */
  function paymentsOf(
    item: RecurringItem,
    range: { datesFrom: string; scheduleFrom: string; to: string },
    after: string | null,
    owed: boolean,
  ) {
    const matches = matchesFor(owed);
    if (hasNoDueDates(item)) {
      const tx = billTx.find(
        (t) =>
          t.date >= range.scheduleFrom && t.date <= range.to && (after == null || t.date > after) &&
          !matches.used.has(t.id) && paymentFitsItem(t, item, directionOf(owed)),
      );
      return { paid: tx ? [tx] : [], due: 1 };
    }
    const paid = occurrencesBetween(item, range.datesFrom, range.to)
      .map((date) => matches.byDueDate.get(dueKey(item.id, date)))
      .filter((tx) => tx != null)
      .filter((tx) => after == null || tx.date > after);
    return { paid, due: occurrencesBetween(item, range.scheduleFrom, range.to).length };
  }

  function paidFor(
    debt: {
      id: number;
      startMonth: string;
      startDate?: string | null;
      /** Payments before this are already reflected in the debt's starting balance. */
      balanceDate?: string | null;
      direction?: string | null;
      /** "irregular": count what was really paid instead of the bill's own amount. */
      instalmentType?: string | null;
    },
    endMonth: string = currentFinancialMonth(financialMonth),
  ): DebtProgress | null {
    const ids = linkMap.get(debt.id);
    if (!ids || ids.length === 0) return null;

    // Same rule as the bills calendar (lib/bill-status.ts): an income recurrence is
    // settled by an income transaction. A debt in the "owed" direction is repaid *to*
    // you, so its linked bills settle on income however they are typed (directionOf).
    const owed = debt.direction === "owed";
    const irregular = debt.instalmentType === "irregular";

    let total = 0;
    let lastPaidDate: string | null = null;
    // One entry per month, including the ones where nothing was paid — an interest-
    // bearing debt still accrues on a missed month, so the gaps have to be in the list
    // rather than collapsed out of it (see debtBalance in app/debts/debt-shared.ts).
    const byMonth: { month: string; amount: number }[] = [];
    // Only the payments that come *after* the balance date — anything earlier is already
    // baked into startingBalance.
    const balanceDate = debtBalanceDate(debt);
    const today = todayStr();
    const firstMonth = financialMonthForDate(balanceDate, financialMonth);
    // A payment in the balance date's own month joins the next month's entry, so there is
    // one entry per month of interest after the balance date (none for the balance month).
    let carry = 0;
    let opening = true;
    for (let month = firstMonth, i = 0; month <= endMonth && i < 1200; month = offsetFinancialMonth(month, 1), i++) {
      const range = financialMonthRangeByMonth(month, financialMonth);
      if (month === firstMonth && nextDay(balanceDate) > range.to) continue;
      // The first month counted takes only payments after the balance date, including
      // the late one for a date due shortly before it (the balance didn't include it),
      // and is on schedule only from the day after it.
      const after = opening ? balanceDate : null;
      const window = {
        datesFrom: opening ? minDate(range.from, shiftDate(balanceDate, -paymentReachDays("monthly"))) : range.from,
        scheduleFrom: opening ? maxDate(range.from, nextDay(balanceDate)) : range.from,
        to: range.to,
      };
      opening = false;
      const ended = range.to < today;
      let paidThisMonth = 0;
      for (const id of ids) {
        const item = itemsById.get(id);
        if (!item) continue;
        const variable = isVariableAmount(item);
        const mark = month === firstMonth ? undefined : paymentByItemMonth.get(paymentKey(id, month));
        if (mark) {
          // A variable bill counts what the bank says was paid, when the payment is known.
          const known = variable ? paymentsOf(item, window, after, owed).paid : [];
          paidThisMonth += known.length > 0 ? sumPaid(known) : mark.amount ?? item.amount ?? 0;
          if (lastPaidDate == null || range.to > lastPaidDate) lastPaidDate = range.to;
          continue;
        }
        const { paid, due } = paymentsOf(item, window, after, owed);
        const unknowable = ended && ((firstTxDate != null && range.to < firstTxDate) || recurringItemPatterns(item).length === 0);
        // A month the history can't tell about is paid on schedule: once per due date.
        // Irregular payments have no schedule to assume, only what was really paid.
        const count = unknowable && !irregular ? Math.max(due, paid.length) : paid.length;
        // Real payments at their real amount, and only a date nobody can check at the estimate.
        if (irregular) paidThisMonth += paid.reduce((s, tx) => s + Math.abs(tx.amount), 0);
        else if (variable) paidThisMonth += sumPaid(paid) + (count - paid.length) * (item.amount ?? 0);
        else paidThisMonth += count * (item.amount ?? 0);
        const paidOn = paid.length > 0 ? paid.map((tx) => tx.date).reduce((a, b) => (a > b ? a : b)) : count > 0 ? range.to : null;
        if (paidOn != null && (lastPaidDate == null || paidOn > lastPaidDate)) lastPaidDate = paidOn;
      }
      total += paidThisMonth;
      if (month === firstMonth && month < endMonth) {
        carry = paidThisMonth;
        continue;
      }
      byMonth.push({ month, amount: paidThisMonth + carry });
      carry = 0;
    }
    return { total, byMonth, lastPaidDate };
  }

  return { linkMap, itemsById, paidFor, extrasFor, debtFor };
}
