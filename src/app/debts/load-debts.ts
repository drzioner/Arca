import { db } from "@/db";
import { billPayments, categories, cardStatements, debtPayments, debts, recurringItems, transactions } from "@/db/schema";
import { desc, and, asc, eq, gte, inArray, isNotNull, lte } from "drizzle-orm";
import type { RecurringItem } from "@/db/schema";
import { cardSpentSince, instalmentsStillDue, unpaidOfStatement } from "@/lib/card-statement-left";
import { getFinancialMonthConfig } from "@/lib/app-settings";
import { getBankBalances } from "@/lib/account-balances";
import { resolveRecurringIcon } from "@/lib/auto-brand";
import { nextCardDueDate } from "@/lib/card-obligation";
import { cardDebtsOnce } from "@/lib/card-debts";
import { futureInstalments } from "@/lib/card-obligation";
import { getDebtRecurringLinks } from "@/lib/debt-recurring-paid";
import { getMonthlyFreeToSpend } from "@/lib/monthly-free-to-spend";
import { getBillStatuses } from "@/lib/bill-status";
import { billControl } from "@/lib/bill-groups";
import { isVariableAmount } from "@/lib/amount-mode";
import { loadRecurringEstimates, withEstimates } from "@/lib/recurring-estimate";
import { transactionMatchesRecurringItem } from "@/lib/recurring-match";
import { currentFinancialMonth, financialMonthRangeByMonth, todayStr } from "@/lib/date-range";
import { firstPaymentDate } from "@/lib/debt-terms";
import { debtMonthPaid } from "@/lib/debt-month-paid";
import { getDebtTrails } from "@/lib/debt-trail";
import { getBankEstimator } from "@/lib/debt-bank-value-data";
import { loadCostCards } from "@/lib/card-costs-store";
import { computeDebt } from "./debt-shared";
import type { CardDebtObligation, ComputedDebt, DebtMonthPayment, DebtsFreeToSpend, DebtsMonthPayments, DebtsPageData } from "./debt-shared";

/**
 * Every recurring item, for the debt form's "Linked recurring bills". Recurring bills
 * take their icon from their assigned category (brand logos belong to transactions, not
 * recurring items). Resolved here so the debt page — hero glyph and the linked bills —
 * always reflects the bill's current category icon instead of a stale stored value.
 * Also read by the shell's add menu (app/actions/quick-add.ts).
 */
export async function loadDebtBills(): Promise<RecurringItem[]> {
  const [storedBills, cats, estimates] = await Promise.all([
    db.select().from(recurringItems).orderBy(asc(recurringItems.name)),
    db.select({ id: categories.id, icon: categories.icon, color: categories.color }).from(categories),
    loadRecurringEstimates(),
  ]);
  const billsRaw = withEstimates(storedBills, estimates);
  const categoriesById = new Map(cats.map((c) => [c.id, { icon: c.icon, color: c.color }]));
  return billsRaw.map((b) => {
    const resolved = resolveRecurringIcon(b, categoriesById);
    return { ...b, icon: resolved.iconKey ?? b.icon, iconColor: resolved.color ?? b.iconColor };
  });
}

// Loads + computes everything the Debts page needs: every debt with its payoff
// figures, split by direction, and the totals the summary tiles show.
export async function loadDebtsData(): Promise<DebtsPageData> {
  const [rows, bills, financialMonth, trails, bankBalances, costCards] = await Promise.all([
    db.select().from(debts).orderBy(asc(debts.name)),
    loadDebtBills(),
    getFinancialMonthConfig(),
    getDebtTrails(),
    getBankBalances(),
    loadCostCards(),
  ]);
  const costRateByBank = new Map(costCards.map((c) => [c.id, c.costs.rates.deferred]));

  // Payoff progress comes from the paid-months history of each debt's linked
  // recurring bills (see lib/debt-recurring-paid.ts).
  const { linkMap, paidFor, extrasFor, debtFor } = await getDebtRecurringLinks(financialMonth);
  const billMap = new Map(bills.map((b) => [b.id, b]));

  // One card debt, counted once (lib/card-debts): the account balance wins while set;
  // otherwise the typed debt row stands. The card is shown derived from the account,
  // never duplicated as a debt row.
  const cardAccounts = bankBalances.filter((b) => b.cardType === "creditcard");
  const once = cardDebtsOnce(cardAccounts, rows.map((d) => ({ id: d.id, name: d.name, direction: d.direction, bankId: d.bankId })));
  const today = todayStr();
  const statements = await db.select().from(cardStatements).orderBy(desc(cardStatements.cutDate));
  const statementOf = async (bankId: number, account: string | null, owed: number): Promise<CardDebtObligation["statement"]> => {
    const row = statements.find((s) => s.bankId === bankId);
    if (!row) return undefined;
    const { cutDate, payByDate, totalPayment, minimumPayment } = row;
    // Only what is still unpaid of it, and only the instalments that fit in that.
    const spent = account ? await cardSpentSince(account, cutDate, today) : 0;
    const pending = unpaidOfStatement(totalPayment, owed, spent);
    const future = instalmentsStillDue(futureInstalments(JSON.parse(row.instalments), payByDate, today.slice(0, 7)), pending);
    return { cutDate, payByDate, totalPayment: pending, minimumPayment: minimumPayment == null ? minimumPayment : Math.min(minimumPayment, pending), future };
  };
  const cardDebts: CardDebtObligation[] = await Promise.all(cardAccounts
    .filter((b) => !once.skipAccounts.has(b.id) && b.startingBalance != null)
    .map(async (b) => {
      const owed = Math.max(0, Math.round(-Number(b.balance ?? 0) * 100) / 100);
      const creditLimit = b.creditLimit ?? null;
      const deferredEaPercent = costRateByBank.get(b.id);
      return {
        bankId: b.id,
        name: b.displayName ?? b.accountNumber ?? "Tarjeta",
        icon: b.icon ?? null,
        color: b.color ?? null,
        owed,
        creditLimit,
        available: creditLimit != null ? Math.max(0, Math.round((creditLimit - owed) * 100) / 100) : null,
        statementDay: b.statementDay ?? null,
        dueDay: b.paymentDueDay ?? null,
        dueDate: nextCardDueDate(today, b.paymentDueDay),
        ...(deferredEaPercent != null ? { deferredEaPercent } : {}),
        statement: await statementOf(b.id, b.accountNumber ?? null, owed),
      };
    }));

  const bankEstimate = await getBankEstimator(trails);
  const computedAll = rows
    .filter((debt) => !once.skipDebts.has(debt.id))
    .map((debt) => {
      const linkedBillIds = linkMap.get(debt.id) ?? [];
      const linkedBills = linkedBillIds.map((id) => billMap.get(id)).filter((b): b is RecurringItem => !!b);
      const effective = debtFor(debt);
      const computed = computeDebt(effective, paidFor(effective), extrasFor(debt.id));
      const bank = bankEstimate(effective, computed.currentBalance);
      return { debt, linkedBills, linkedBillIds, trail: trails.get(debt.id) ?? [], ...computed, bank, owedBalance: bank?.amount ?? computed.currentBalance, balanceDebt: effective };
    })
    .sort((a, b) => b.currentBalance - a.currentBalance);

  // Split by direction: the payoff model (progress, simulator, timeline) is about "owe"
  // debts; "owed" (money coming in) has its own tile and card.
  const computed = computedAll.filter((c) => (c.debt.direction ?? "owe") === "owe");
  const computedOwed = computedAll.filter((c) => c.debt.direction === "owed");

  const totalDebt = computed.reduce((s, c) => s + c.owedBalance, 0) + cardDebts.reduce((s, c) => s + c.owed, 0);
  const totalOwed = computedOwed.reduce((s, c) => s + c.owedBalance, 0);
  const totalMonthly = computed.reduce((s, c) => s + c.instalment, 0);

  return { bills, computed, computedOwed, cardDebts, totalDebt, totalOwed, totalMonthly };
}

/**
 * This month's free to spend, for the simulator: the plan the Forecast shows (see
 * getMonthlyFreeToSpend — recurring income minus the bills, subscriptions and debt
 * payments the budget doesn't cover, savings contributions and the budget), minus the
 * minimums of open debts that no recurring bill pays. Those are paid every month too,
 * but only linked debts are in the recurring items the plan reads; an overall budget
 * already covers them, like any other spending.
 */
export async function loadDebtsFreeToSpend(computed: readonly ComputedDebt[]): Promise<DebtsFreeToSpend> {
  const config = await getFinancialMonthConfig();
  const plan = await getMonthlyFreeToSpend(config);
  const { to } = financialMonthRangeByMonth(currentFinancialMonth(config), config);
  const unlinked = plan.budgetSource === "overall" ? 0 : unlinkedDebtMinimums(computed, to);
  return { income: plan.income, free: plan.free - unlinked };
}

/**
 * Monthly minimums of open debts (you owe) that no recurring bill pays, in the month that
 * ends on `through`: a debt whose first payment falls later costs nothing yet.
 */
export function unlinkedDebtMinimums(computed: readonly ComputedDebt[], through: string): number {
  return computed
    .filter((c) => (c.debt.direction ?? "owe") === "owe" && c.currentBalance > 0 && c.linkedBillIds.length === 0)
    .filter((c) => {
      if ((firstPaymentDate(c.debt) ?? "") > through) return false;
      const last = c.lastPaymentDate
        ? `${c.lastPaymentDate.getFullYear()}-${String(c.lastPaymentDate.getMonth() + 1).padStart(2, "0")}`
        : null;
      // The last instalment's month still costs its minimum; later months do not.
      return last == null || through.slice(0, 7) <= last;
    })
    .reduce((s, c) => s + Math.max(0, c.instalment), 0);
}

const monthOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;

const minDate = (a: string, b: string) => (a < b ? a : b);

/**
 * "This month's payments": each open debt's payment in the current financial month.
 * A debt paid by a linked recurring bill takes that bill's status (matched to a
 * transaction, marked by hand, or still to come), the same rule as the bills on Plan ›
 * Budget; a debt without one is "Paid?" until it is marked (debt_payments, kind
 * "minimum"). Also the extra payments logged so far this calendar year.
 */
export async function loadDebtsMonthPayments(computed: readonly ComputedDebt[]): Promise<DebtsMonthPayments> {
  const config = await getFinancialMonthConfig();
  const month = currentFinancialMonth(config);
  const { from, to } = financialMonthRangeByMonth(month, config);
  const today = todayStr();
  const yearStart = `${today.slice(0, 4)}-01-01`;
  const open = computed.filter((c) => (c.debt.direction ?? "owe") === "owe" && c.currentBalance > 0);
  const billIds = [...new Set(open.flatMap((c) => c.linkedBillIds))];

  const [statuses, marks, minimumMarks, extraRows, monthTx, debtTx] = await Promise.all([
    billIds.length ? getBillStatuses(month, config) : [],
    billIds.length
      ? db.select().from(billPayments).where(and(eq(billPayments.month, month), inArray(billPayments.recurringItemId, billIds)))
      : [],
    db.select().from(debtPayments).where(eq(debtPayments.kind, "minimum")),
    db
      .select({ debtId: debtPayments.debtId, date: debtPayments.date, amount: debtPayments.amount })
      .from(debtPayments)
      .where(and(eq(debtPayments.kind, "extra"), gte(debtPayments.date, minDate(yearStart, from)), lte(debtPayments.date, today)))
      .orderBy(asc(debtPayments.date)),
    billIds.length
      ? db
          .select({ date: transactions.date, description: transactions.description, amount: transactions.amount })
          .from(transactions)
          .where(and(eq(transactions.direction, "expense"), gte(transactions.date, from), lte(transactions.date, to)))
          .orderBy(asc(transactions.date))
      : [],
    // Whole history: an early payment pays the oldest overdue instalment first.
    db
      .select({ debtId: transactions.debtId, direction: transactions.direction, date: transactions.date, amount: transactions.amount })
      .from(transactions)
      .where(and(eq(transactions.direction, "expense"), isNotNull(transactions.debtId), lte(transactions.date, to))),
  ]);

  const payments = open.map((c): DebtMonthPayment => {
    const base = { debtId: c.debt.id, amount: c.instalment, month };
    // Nothing fell due, yet money went to it this month: say it was paid.
    const notDue = (billId: number | null): DebtMonthPayment => {
      const month = debtTx.filter((t) => t.debtId === c.debt.id && t.date >= from).sort((a, b) => b.date.localeCompare(a.date));
      const total = month.reduce((s, t) => s + Math.abs(t.amount), 0);
      const early = total >= c.instalment * 0.95 ? { date: month[0]?.date, amount: total } : undefined;
      const none = { ...base, control: null, dueDate: null, dueDay: null, billId, item: null };
      return early
        ? { ...none, amount: early.amount, kind: "unlinked", paid: true, paidOn: early.date, source: "match" }
        : { ...none, kind: "notDue", paid: false, paidOn: null, source: null };
    };
    if (c.linkedBillIds.length === 0) {
      const first = firstPaymentDate(c.debt);
      if (first != null && first > to) {
        return notDue(null);
      }
      // The same rule as the obligations list (see debtMonthPaid).
      const logged = extraRows.filter((e) => e.debtId === c.debt.id).map((e) => ({ ...e, kind: "extra" }));
      const payment = debtMonthPaid(c.debt, [...minimumMarks, ...logged], debtTx, from, to, c.lastPaymentDate ? monthOf(c.lastPaymentDate) : null);
      const day = c.debt.startDate ? Number(c.debt.startDate.slice(8, 10)) || null : null;
      const shared = { ...base, paid: !!payment, paidOn: payment?.date ?? null, source: payment?.source ?? null, dueDate: null, dueDay: day, billId: null, item: null };
      if (c.debt.instalmentType === "irregular") {
        // Paid by what was logged this month, never by a mark: the amount is the point.
        return { ...shared, amount: payment?.amount ?? c.instalment, kind: "log", control: null };
      }
      return { ...shared, kind: "unlinked", control: payment?.source === "manual" ? "paid" : payment ? null : "ask" };
    }
    // The first linked bill that is due this month.
    const status = statuses.find((s) => s.source === "recurring" && s.recurringItemId != null && c.linkedBillIds.includes(s.recurringItemId));
    if (!status) {
      return notDue(c.linkedBillIds[0]);
    }
    const paid = status.paid === true;
    let paidOn: string | null = null;
    if (status.paidSource === "manual") {
      paidOn = marks.find((m) => m.recurringItemId === status.item.id)?.paidAt?.slice(0, 10) ?? null;
    } else if (status.paidSource === "match") {
      paidOn = monthTx.find((t) => transactionMatchesRecurringItem(t.description, t.amount, status.item))?.date ?? null;
    }
    const control = billControl(
      { paid, paidSource: status.paidSource, hasPattern: !!status.item.matchPattern, dueDate: status.dueDate },
      today,
    );
    return {
      ...base,
      // A constant-capital instalment gets smaller each month; its bill's amount doesn't.
      amount: c.principal != null ? c.instalment : status.amount ?? c.instalment,
      variable: c.principal == null && isVariableAmount(status.item),
      estimated: c.principal == null && status.estimated,
      estimate: isVariableAmount(status.item) ? status.amount : undefined,
      kind: "bill",
      paid,
      paidOn,
      source: status.paidSource,
      dueDate: status.dueDate,
      dueDay: null,
      control,
      billId: status.item.id,
      // Only a bill without a pattern needs the item itself: "Teach Arca the pattern".
      item: status.item.matchPattern ? null : status.item,
    };
  });

  // An irregular debt's logged payments are its instalments, not extra money.
  const irregular = new Set(computed.filter((c) => c.debt.instalmentType === "irregular").map((c) => c.debt.id));
  const extras = extraRows.filter((r) => r.date >= yearStart && !irregular.has(r.debtId));
  return { month, payments, extraThisYear: Math.round(extras.reduce((s, r) => s + r.amount, 0) * 100) / 100 };
}
