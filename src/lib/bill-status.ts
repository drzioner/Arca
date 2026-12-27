import { cache } from "react";
import { getPersonalLoans } from "@/lib/personal-loans";
import { and, desc, eq, gte, isNotNull, lte, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { banks, billPayments, billSkips, cardStatements, categories, debtPayments, debtRecurring, debts, recurringItems, transactions } from "@/db/schema";
import type { RecurringItem } from "@/db/schema";
import { cardSpentSince, unpaidOfStatement } from "@/lib/card-statement-left";
import { getBalanceOn } from "@/lib/account-balances";
import { resolveRecurringIcon } from "@/lib/auto-brand";
import { isVariableAmount } from "@/lib/amount-mode";
import { isInternalTransferExpr } from "@/lib/internal-transfers";
import { dueKey, matchBillPayments, MATCH_CONTEXT_DAYS, paidAmount, paymentFitsItem } from "@/lib/bill-match";
import { cardPaymentDue, cardDueDatesBetween, lastStatementDate, statementCoversCycle } from "@/lib/card-obligation";
import { cardDebtsOnce, cardOfDebt } from "@/lib/card-debts";
import { debtMonthPaid } from "@/lib/debt-month-paid";
import { computeDebt, computeDebtPayoffSchedule } from "@/app/debts/debt-shared";
import { firstScheduledMonth, paymentDateIn } from "@/lib/debt-terms";
import { financialMonthForDate, financialMonthRangeByMonth, shiftDate, todayStr, type FinancialMonthConfig } from "@/lib/date-range";
import { nextOccurrence, occurrencesBetween } from "@/lib/recurring-occurrence";
import { loadRecurringEstimates } from "@/lib/recurring-estimate";
import { recurringItemPatterns } from "@/lib/recurring-patterns";

export type BillSource = "recurring" | "debt" | "card";

export type BillStatus = {
  /** Where this obligation comes from. Every screen reads the same list. */
  source: BillSource;
  /** Stable unique key across every source (`recurring:1`, `debt:4`, `card:2`). */
  key: string;
  item: RecurringItem;
  /** Set only for a recurring item; debt and card obligations have no item row. */
  recurringItemId: number | null;
  debtId: number | null;
  cardId: number | null;
  /** What this date costs. A fixed item: its amount. A variable one: the exact amount once
   *  paid (the payment's, else the one typed when marking it), its estimate until then. */
  amount: number | null;
  /** `amount` is an estimate: a variable item with no known payment for this date, or a
   *  credit card payment derived from the last statement. */
  estimated: boolean;
  /** A card payment taken from its statement: what is left of the minimum payment. */
  minimumPayment?: number;
  // Icon resolved from the item's brand/category (recurring items no longer carry
  // their own icon). iconBackground is the logo-style backdrop when applicable.
  icon: string | null;
  iconColor: string | null;
  iconBackground: string | null;
  // YYYY-MM-DD. Null only for a hand-made monthly item with no day at all (or a daily one).
  dueDate: string | null;
  // null = unknown (no matchPattern and no manual mark) — distinct from false ("known unpaid"),
  // since only a known-unpaid item with a passed due date should ever render as overdue.
  paid: boolean | null;
  paidSource: "match" | "manual" | null;
  overdue: boolean;
  /** Marked paid by hand while no movement shows it: the money isn't in spent, so Safe to
   *  spend keeps it reserved (see budgetBills). */
  unrecorded: boolean;
  /** The movement matched to this occurrence, when one is. */
  paymentId?: number;
  /** "Skip October": this month's occurrence is left out (only listed with includeSkipped). */
  skipped: boolean;
};

/** A synthetic recurring-item shape for debt/card obligations: screens that still read
 *  item fields keep working, while the negative id can never collide with a real row. */
function syntheticItem(partial: Partial<RecurringItem> & Pick<RecurringItem, "id" | "name" | "type">): RecurringItem {
  return {
    friendlyName: null,
    amount: null,
    amountMode: "fixed",
    frequency: "monthly",
    dueDay: null,
    startDate: null,
    endDate: null,
    categoryId: null,
    budgetType: null,
    active: true,
    paused: false,
    notes: null,
    icon: null,
    iconColor: null,
    matchPattern: null,
    altMatchPatterns: null,
    matchWholeWord: false,
    matchAmount: null,
    matchAmountMin: null,
    matchAmountMax: null,
    source: "manual",
    signature: null,
    dismissed: false,
    sharedReimbursedAmount: null,
    sharedWithCount: null,
    isReimbursement: false,
    planTotal: null,
    planParts: null,
    fundingMode: null,
    spendTagId: null,
    ...partial,
  };
}

function calendarMonthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let y = Number(from.slice(0, 4));
  let m = Number(from.slice(5, 7));
  const ey = Number(to.slice(0, 4));
  const em = Number(to.slice(5, 7));
  while (y < ey || (y === ey && m <= em)) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    if (m === 12) {
      y += 1;
      m = 1;
    } else m += 1;
  }
  return out;
}

const isoOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Recurrence types the "upcoming" surfaces treat as money leaving the account. */
const EXPENSE_TYPES = ["bill", "subscription", "debt", "plan", "savings"];

/** Everything with a schedule worth showing on an upcoming list — expenses plus the
 *  income you're still waiting on. Income deliberately stays out of the budget's bills
 *  calendar and the cash-flow forecast, which model it separately. */
export const UPCOMING_TYPES = [...EXPENSE_TYPES, "income"];

/**
 * A salary (or other income) that arrived before its due date has already happened:
 * the occurrence is history, not an upcoming event, and must not be announced again.
 */
export function isSettledEarly(status: BillStatus, today: string): boolean {
  return (
    status.source === "recurring" &&
    status.item.type === "income" &&
    status.paid === true &&
    status.dueDate != null &&
    status.dueDate > today
  );
}

/**
 * Resolve paid/overdue status for every active bill/subscription/debt in a financial
 * month. Manual marks (bill_payments) always win over the auto-match result — auto
 * status is cheaply recomputable for any month from the transactions table, so it's
 * not persisted; only the manual override needs a row.
 *
 * An item is listed once per date it is due in the month: a quarterly or yearly item
 * only in its own months, a weekly or four-weekly one on each of its dates. Each date is
 * paid by its nearest payment, even one just across the month boundary, and each
 * transaction pays one date of one item (see lib/bill-match.ts). An auto-detected item
 * with nothing to place it in a month is not a bill and is left out.
 */
/** One page asks for the same month several times (totals, Libre, notices): computed once
 *  per render. Outside a render (actions, jobs, tests) nothing is kept. */
const billStatusesOnce = cache((month: string, args: string) => {
  const [financialMonth, types, options] = JSON.parse(args) as [number | FinancialMonthConfig, string[], { includeSkipped?: boolean }];
  return computeBillStatuses(month, financialMonth, types, options);
});

export async function getBillStatuses(
  month: string,
  financialMonth: number | FinancialMonthConfig = 1,
  types: readonly string[] = EXPENSE_TYPES,
  options: { includeSkipped?: boolean } = {},
): Promise<BillStatus[]> {
  // A copy, so a caller sorting its list never reorders another's.
  return [...(await billStatusesOnce(month, JSON.stringify([financialMonth, types, options])))];
}

async function computeBillStatuses(
  month: string,
  financialMonth: number | FinancialMonthConfig = 1,
  /** Which recurrence types to report on. Defaults to outgoing money only — callers
   *  that show a full "what's still to come this month" list pass UPCOMING_TYPES. */
  types: readonly string[] = EXPENSE_TYPES,
  /** Skipped occurrences are left out of every total, so they are dropped unless the
   *  caller lists them itself (Upcoming shows them with an Undo). */
  options: { includeSkipped?: boolean } = {},
): Promise<BillStatus[]> {
  const { from, to } = financialMonthRangeByMonth(month, financialMonth);
  const today = new Date();
  const todayStrValue = todayStr();
  const shiftToday = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;

  const [items, periodTx, payments, cats, skips, estimates, debtRows, debtLinks, allDebtPayments, debtHistoryTx, cardRows] = await Promise.all([
    // Items that start later are switched off until then (syncRecurringLifecycle), but a
    // later month must still list them — a payment plan whose first part is next month.
    // They only stay in when they're actually due in this month (filtered below).
    db
      .select()
      .from(recurringItems)
      .where(or(eq(recurringItems.active, true), and(eq(recurringItems.dismissed, false), eq(recurringItems.paused, false), sql`${recurringItems.startDate} > ${todayStrValue}`))),
    // Both directions: an income recurrence is "paid" (received) by an *income*
    // transaction, so restricting this to expenses would leave every salary showing as
    // still outstanding. The matcher checks the direction per item. Read around the
    // month too: a bill due on the 22nd may be collected after the next payday.
    db.select({
      id: transactions.id,
      date: transactions.date,
      amount: transactions.amount,
      correctedAmount: transactions.correctedAmount,
      direction: transactions.direction,
      description: transactions.description,
      rawDescription: transactions.rawDescription,
      recurringItemId: transactions.recurringItemId,
      debtId: transactions.debtId,
      notIncome: sql<number>`(${isInternalTransferExpr} OR ${transactions.isReimbursement})`,
    })
      .from(transactions)
      .where(and(
        gte(transactions.date, shiftDate(from, -2 * MATCH_CONTEXT_DAYS)),
        lte(transactions.date, shiftDate(to, 2 * MATCH_CONTEXT_DAYS)),
      )),
    db.select().from(billPayments).where(eq(billPayments.month, month)),
    db.select({ id: categories.id, icon: categories.icon, color: categories.color, configKey: categories.configKey, isGroup: categories.isGroup }).from(categories),
    db.select({ recurringItemId: billSkips.recurringItemId }).from(billSkips).where(eq(billSkips.month, month)),
    loadRecurringEstimates(financialMonth),
    db.select().from(debts),
    db.select().from(debtRecurring),
    db.select().from(debtPayments),
    // Whole history of debt-tagged expenses: an early payment pays an overdue instalment first.
    db
      .select({ debtId: transactions.debtId, direction: transactions.direction, date: transactions.date, amount: transactions.amount })
      .from(transactions)
      .where(and(eq(transactions.direction, "expense"), isNotNull(transactions.debtId))),
    db.select().from(banks),
  ]);
  const skipped = new Set(skips.map((s) => s.recurringItemId));

  const paymentByItem = new Map(payments.map((p) => [p.recurringItemId, p]));
  const categoriesById = new Map(cats.map((c) => [c.id, { icon: c.icon, color: c.color }]));
  // A loan instalment without a linked recurring item has no category of its own: file
  // it under the Loans default so its pending amount meets that category's budget.
  const loansCategoryId = cats.find((c) => !c.isGroup && c.configKey === "Loans")?.id ?? null;

  // Every loaded item competes for the payments, whatever `types` asks to report, so a
  // due date reads the same on every screen. Only transactions moving the way an item
  // does count, so a same-named refund can't mark a bill as paid.
  const matches = matchBillPayments(items, periodTx, from, to);
  /** Items without a date (daily, or no day set) are paid by any payment in the month
   *  that no dated item took; the latest one, by item. */
  const undatedPaid = new Map(
    items.flatMap((item) => {
      const paying = periodTx.filter((t) => t.date >= from && t.date <= to && !matches.used.has(t.id) && paymentFitsItem(t, item));
      return paying.length > 0 ? [[item.id, paying.reduce((a, b) => (b.date > a.date ? b : a))] as const] : [];
    }),
  );

  /** The dates this item is due in the month; null when it has nothing to place it by. */
  function dueDatesOf(item: RecurringItem): (string | null)[] {
    if (item.frequency === "daily") return [null];
    if (item.dueDay == null && !item.startDate) return item.frequency === "monthly" && item.source !== "auto" ? [null] : [];
    // occurrencesBetween respects the item's own start and end date: changing a bill's
    // start date takes it off the list until that date arrives.
    return occurrencesBetween(item, from, to);
  }

  const recurringStatuses: BillStatus[] = items
    .filter((r) => types.includes(r.type) && (options.includeSkipped || !skipped.has(r.id)))
    .flatMap((item) => {
      const dates = dueDatesOf(item);
      // A not-yet-started item belongs only to the months it's due in; a quarterly or
      // yearly one only to its own months.
      if (dates.length === 0) return [];
      if (!item.active && dates[0] == null) return [];

      const manual = paymentByItem.get(item.id);
      const hasPattern = recurringItemPatterns(item).length > 0;
      const resolved = resolveRecurringIcon(item, categoriesById);

      return dates.map((dueDate): BillStatus => {
        const payment = dueDate == null ? undatedPaid.get(item.id) : matches.byDueDate.get(dueKey(item.id, dueDate));
        const matched = payment != null;
        const paymentId = payment?.id;
        let paid: boolean | null;
        let paidSource: "match" | "manual" | null;
        if (manual && !(matched && manual.transactionId != null)) {
          paid = true;
          paidSource = "manual";
        } else if (matched) {
          paid = true;
          paidSource = "match";
        } else if (hasPattern) {
          // Has a pattern but no payment for this date — known unpaid.
          paid = false;
          paidSource = null;
        } else {
          // No pattern, no linked payment and no manual mark — paid status is unknown.
          paid = null;
          paidSource = null;
        }

        // Overdue only once the due date has passed: a bill due today is simply due.
        const overdue = paid === false && dueDate != null && dueDate < shiftToday && shiftToday >= from && shiftToday <= to;

        // The bank's own figure wins over the one typed when marking the bill by hand.
        const exact = isVariableAmount(item) ? (payment ? paidAmount(payment) : manual?.amount ?? null) : item.amount;

        return {
          source: "recurring" as const,
          key: `recurring:${item.id}${dueDate ? `:${dueDate}` : ""}`,
          recurringItemId: item.id,
          debtId: null,
          cardId: null,
          item,
          amount: exact ?? estimates.get(item.id)?.amount ?? item.amount,
          estimated: isVariableAmount(item) && exact == null,
          icon: resolved.iconKey ?? null,
          iconColor: resolved.color,
          iconBackground: resolved.background,
          dueDate,
          paid,
          paidSource,
          overdue: overdue && !skipped.has(item.id),
          unrecorded: paid === true && !matched && manual?.transactionId == null,
          ...(paymentId != null ? { paymentId } : {}),
          skipped: skipped.has(item.id),
        };
      });
    });

  // ── Unlinked debt instalments ─────────────────────────────────────────────
  // A debt the household owes with a monthly payment and no linked recurring bill is an
  // obligation from its first payment month until paid off. A linked debt is already a
  // recurring bill and must not appear twice.
  const linkedDebtIds = new Set(debtLinks.map((l) => l.debtId));
  const extrasByDebt = new Map<number, { date: string; amount: number }[]>();
  for (const p of allDebtPayments) {
    if (p.kind !== "extra") continue;
    const list = extrasByDebt.get(p.debtId) ?? [];
    list.push({ date: p.date, amount: p.amount });
    extrasByDebt.set(p.debtId, list);
  }
  const cardAccounts = cardRows.filter((b) => b.cardType === "creditcard");
  const once = cardDebtsOnce(cardAccounts, debtRows);

  // ── Credit-card payment on its due date ───────────────────────────────────
  // Derived from the card account's balance at the last statement, less card payments
  // recorded since; never below zero. Labeled as an estimate. Computed before unlinked
  // debt instalments so a card-linked debt is skipped only when the card actually
  // produces an obligation for this period.
  const cardStatuses: BillStatus[] = [];
  if (types.includes("debt") && to >= shiftToday) {
    // A card whose debt already has a linked recurring bill is settled by that bill, not
    // duplicated here.
    const linkedCardIds = new Set<number>();
    for (const debt of debtRows) {
      if (debt.direction === "owed" || !linkedDebtIds.has(debt.id) && !debtLinks.some((l) => l.debtId === debt.id)) continue;
      const card = cardOfDebt(debt, cardAccounts);
      if (card) linkedCardIds.add(card.id);
    }
    const statementRows = await db.select().from(cardStatements).orderBy(desc(cardStatements.cutDate));
    for (const card of cardAccounts) {
      if (once.skipAccounts.has(card.id)) continue;
      if (linkedCardIds.has(card.id)) continue;
      const account = card.accountNumber;
      if (account == null) continue;
      const printed = statementRows.filter((row) => row.bankId === card.id);
      const latestStatement = card.statementDay ? lastStatementDate(shiftToday, card.statementDay) : null;

      const paymentsAfter = async (day: string) => {
        const [row] = await db
          .select({ total: sql<number>`COALESCE(SUM(${transactions.amount}), 0)` })
          .from(transactions)
          .where(and(
            eq(transactions.account, account),
            eq(transactions.direction, "income"),
            sql`${transactions.date} > ${day}`,
            lte(transactions.date, shiftToday),
            or(isInternalTransferExpr, eq(transactions.transferType, "credit_card_payment")),
          ));
        return Number(row?.total ?? 0);
      };
      const push = (dueDate: string, amount: number, minimumPayment?: number) => {
        const item = syntheticItem({
          id: -(1_000_000 + card.id),
          name: card.displayName ?? account,
          type: "debt",
          amount,
          frequency: "monthly",
          dueDay: Number(dueDate.slice(8, 10)),
          budgetType: "schulden",
          icon: card.icon,
          iconColor: card.color,
        });
        cardStatuses.push({
          source: "card",
          key: `card:${card.id}:${dueDate}`,
          recurringItemId: null,
          debtId: null,
          cardId: card.id,
          item,
          amount,
          estimated: minimumPayment === undefined,
          ...(minimumPayment ? { minimumPayment } : {}),
          icon: card.icon ?? "IconCreditCard",
          iconColor: card.color ?? null,
          iconBackground: null,
          dueDate,
          paid: false,
          paidSource: null,
          overdue: dueDate < shiftToday && shiftToday >= from && shiftToday <= to,
          unrecorded: false,
          skipped: false,
        });
      };

      // Never more than the card owes today: payments made before the app knew the card
      // only show in its balance, not as movements.
      const balanceToday = card.startingBalance == null ? null : await getBalanceOn(card.id, shiftToday);
      const owedNow = balanceToday == null ? null : Math.max(0, -balanceToday);
      // Purchases after a cut are the next statement's, not this one's.
      const unpaid = async (due: number, cutDate: string) => unpaidOfStatement(due, owedNow, await cardSpentSince(account, cutDate, shiftToday));

      // The bank's own figures, on the statement's pay-by date. A past one that a newer
      // cycle has replaced is left out, like the estimate below.
      const statement = printed[0];
      if (statement && statement.payByDate >= from && statement.payByDate <= to) {
        const newerClosed = latestStatement
          ? latestStatement > statement.cutDate && !statementCoversCycle(statement.cutDate, latestStatement)
          : shiftToday > shiftDate(statement.cutDate, 35);
        if (!(newerClosed && statement.payByDate < shiftToday)) {
          const paid = await paymentsAfter(statement.cutDate);
          const amount = await unpaid(cardPaymentDue(statement.totalPayment, paid), statement.cutDate);
          if (amount > 0) push(statement.payByDate, amount, Math.min(cardPaymentDue(statement.minimumPayment ?? 0, paid), amount));
        }
      }

      if (card.startingBalance == null || !card.statementDay || !card.paymentDueDay) continue;
      const dueDates = cardDueDatesBetween(from, to, card.paymentDueDay);
      for (const dueDate of dueDates) {
        // A due date collects the statement that closed before it, so one statement is one
        // obligation. A statement still open owes nothing yet (or every month ahead would
        // repeat the last amount), and a past due date whose statement a newer one has
        // replaced is left out: that balance is already carried in the newer one.
        const statementDate = lastStatementDate(shiftDate(dueDate, -1), card.statementDay);
        if (!statementDate || !latestStatement || statementDate > shiftToday) continue;
        if (statementDate < latestStatement && dueDate < shiftToday) continue;
        // An imported statement already stands for this cycle, on its own pay-by date.
        if (printed.some((row) => statementCoversCycle(row.cutDate, statementDate))) continue;
        const balanceAtStatement = await getBalanceOn(card.id, statementDate);
        if (balanceAtStatement == null) continue;
        const owedAtStatement = Math.max(0, -balanceAtStatement);
        const amount = await unpaid(cardPaymentDue(owedAtStatement, await paymentsAfter(statementDate)), statementDate);
        if (amount > 0) push(dueDate, amount);
      }
    }
  }

  const cardsWithObligation = new Set(
    cardStatuses.map((s) => s.cardId).filter((id): id is number => id != null),
  );

  // ── Unlinked debt instalments ─────────────────────────────────────────────
  // A debt the household owes with a monthly payment and no linked recurring bill is an
  // obligation from its first payment month until paid off. A linked debt is already a
  // recurring bill and must not appear twice; a card-linked debt is skipped only when
  // its card emitted an obligation for this period.
  const debtStatuses: BillStatus[] = [];
  if (types.includes("debt")) {
    const loans = await getPersonalLoans();
    for (const debt of debtRows) {
      if ((debt.direction ?? "owe") !== "owe") continue;
      if (linkedDebtIds.has(debt.id)) continue;
      const linkedCard = cardOfDebt(debt, cardAccounts);
      if (once.skipDebts.has(debt.id) && linkedCard != null && cardsWithObligation.has(linkedCard.id)) continue;
      if (!(debt.minimumPayment > 0)) continue;
      const computed = computeDebt(loans.debtFor(debt), null, [...(extrasByDebt.get(debt.id) ?? []), ...loans.repaymentsFor(debt.id)]);
      if (computed.currentBalance <= 0) continue;
      const firstDate = debt.firstPaymentMonth ? `${debt.firstPaymentMonth}-01` : null;
      // Without a first payment month, the month after the balance date: whatever fell due
      // before that is already in the balance, never an overdue instalment.
      const firstMonth = debt.firstPaymentMonth ?? firstScheduledMonth(debt);
      const lastMonth = computed.lastPaymentDate ? isoOf(computed.lastPaymentDate).slice(0, 7) : null;
      // Amount per month: the current schedule's prorated/constant-capital figure, else
      // this month's instalment for months outside the forward schedule.
      const scheduleByMonth = new Map<string, number>();
      for (const entry of computeDebtPayoffSchedule(debt, computed.currentBalance, computed.lastRecordedMonth)) {
        scheduleByMonth.set(`${entry.date.getFullYear()}-${String(entry.date.getMonth() + 1).padStart(2, "0")}`, entry.amount);
      }
      const dueDates: string[] = [];
      for (const m of calendarMonthsBetween(from, to)) {
        if (m < firstMonth) continue;
        if (lastMonth != null && m > lastMonth) continue;
        const date = paymentDateIn(debt, m);
        if (date < from || date > to) continue;
        if (firstDate && date < firstDate) continue;
        dueDates.push(date);
      }
      for (const dueDate of dueDates) {
        const payment = debtMonthPaid(debt, allDebtPayments, debtHistoryTx, from, to, lastMonth);
        const paidSource = payment?.source ?? null;
        const paid = payment != null;
        const m = dueDate.slice(0, 7);
        const amount = scheduleByMonth.get(m) ?? computed.instalment;
        const item = syntheticItem({
          id: -debt.id,
          name: debt.name,
          type: "debt",
          amount,
          frequency: "monthly",
          dueDay: Number((debt.startDate ?? `${debt.startMonth}-01`).slice(8, 10)) || 1,
          startDate: firstDate ?? debt.startDate ?? `${debt.startMonth}-01`,
          // So nothing announces a next date after the loan's last instalment.
          endDate: lastMonth != null ? paymentDateIn(debt, lastMonth) : null,
          budgetType: "schulden",
          categoryId: loansCategoryId,
          icon: debt.icon,
          iconColor: debt.color,
        });
        debtStatuses.push({
          source: "debt",
          key: `debt:${debt.id}:${dueDate}`,
          recurringItemId: null,
          debtId: debt.id,
          cardId: null,
          item,
          amount,
          estimated: computed.estimated,
          icon: debt.icon ?? null,
          iconColor: debt.color ?? null,
          iconBackground: null,
          dueDate,
          paid,
          paidSource,
          overdue: !paid && dueDate < shiftToday && shiftToday >= from && shiftToday <= to,
          unrecorded: payment?.unrecorded ?? false,
          skipped: false,
        });
      }
    }
  }

  return [...recurringStatuses, ...debtStatuses, ...cardStatuses];
}

/**
 * The next date each recurring item is actually still due: the first occurrence after
 * yesterday, skipping dates a payment has already settled (a salary that arrived before
 * its due day is not announced again). One central rule for Settings › Recurring and
 * every surface that asks "when is the next one".
 */
export async function getRecurringNextDates(
  items: readonly RecurringItem[],
  financialMonth: number | FinancialMonthConfig,
): Promise<Record<number, string>> {
  const anchor = shiftDate(todayStr(), -1);
  const cache = new Map<string, Promise<BillStatus[]>>();
  const statusesFor = (month: string) => {
    const cached = cache.get(month);
    if (cached) return cached;
    const request = getBillStatuses(month, financialMonth, UPCOMING_TYPES, { includeSkipped: true });
    cache.set(month, request);
    return request;
  };
  const out: Record<number, string> = {};
  for (const item of items) {
    if (item.dueDay == null && !item.startDate) continue;
    let next = nextOccurrence(item, anchor);
    for (let i = 0; next && i < 6; i++) {
      const month = financialMonthForDate(next, financialMonth);
      const statuses = await statusesFor(month);
      const status = statuses.find(
        (s) => s.source === "recurring" && s.recurringItemId === item.id && s.dueDate === next,
      );
      if (!status || (status.paid !== true && !status.skipped)) break;
      next = nextOccurrence(item, next);
    }
    if (next) out[item.id] = next;
  }
  return out;
}
