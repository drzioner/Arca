import { and, eq, gt, lte, or } from "drizzle-orm";
import { db } from "@/db";
import { categories, debtRecurring, debts, recurringItems, transactions } from "@/db/schema";
import { cardDebtsOnce } from "@/lib/card-debts";
import { resolveRecurringIcon, resolveTransactionIcon } from "@/lib/auto-brand";
import { findOwnAccountTransfer, isInternalTransferExpr } from "@/lib/internal-transfers";
import { getBankBalances } from "@/lib/account-balances";
import { getBillStatuses, UPCOMING_TYPES } from "@/lib/bill-status";
import { isVariableAmount } from "@/lib/amount-mode";
import { roundToCents } from "@/lib/transaction-splits";
import { loadRecurringEstimates, withEstimates } from "@/lib/recurring-estimate";
import { getCashFlowWarningThreshold, getFinancialMonthConfig, getOverdraftMode } from "@/lib/app-settings";
import { currentFinancialMonth, financialMonthRangeByMonth, offsetFinancialMonth, shiftDate, type FinancialMonthConfig } from "@/lib/date-range";
import { occurrencesBetween } from "@/lib/recurring-occurrence";
import {
  FORECAST_HORIZON_DAYS,
  firstShortPoint,
  judgeForecast,
  type CashFlowForecast,
  type ForecastEvent,
  type ForecastPoint,
  type ForecastStatus,
} from "@/lib/cash-flow-forecast-shared";

// Re-exported so server callers can keep importing everything forecast-related from
// here; client components must import from cash-flow-forecast-shared directly (this
// module reaches the database).
export * from "@/lib/cash-flow-forecast-shared";

// Forward-looking cash flow projection: where the money lands over the next N days
// given what Arca already knows — today's account balance, the recurring
// bills/subscriptions/debts/income that haven't happened yet, and any transactions
// already booked with a future date.
//
// The one thing this must never do is invent a starting balance. Bank balances here are
// transaction-derived (see account-balances.ts), which is only a real balance once the
// account has a set startingBalance. While any account lacks one the projection starts at
// zero and everything downstream is *cumulative cash flow*, not a balance —
// `hasStartingBalance` is what every UI surface keys its wording off, and no alert is
// raised from it.

// ── Forecast ─────────────────────────────────────────────────────────────────

export async function getCashFlowForecast(
  financialMonthConfig?: FinancialMonthConfig,
  horizonDays = FORECAST_HORIZON_DAYS,
): Promise<CashFlowForecast> {
  const financialMonth = financialMonthConfig ?? (await getFinancialMonthConfig());

  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const from = shiftDate(today, 1);
  const to = shiftDate(today, horizonDays);

  const [bankBalances, threshold, overdraftMode, storedItems, cats, futureTx, allStatuses, estimates] = await Promise.all([
    // As of today: what is booked for later is an event below, on its own day.
    getBankBalances({ through: today }),
    getCashFlowWarningThreshold(),
    getOverdraftMode(),
    // Items starting later are switched off until then (syncRecurringLifecycle), but their
    // occurrences inside the horizon are real — a payment plan whose first part is next month.
    db
      .select()
      .from(recurringItems)
      .where(and(eq(recurringItems.dismissed, false), or(eq(recurringItems.active, true), and(eq(recurringItems.paused, false), gt(recurringItems.startDate, today))))),
    db.select({ id: categories.id, icon: categories.icon, color: categories.color, group: categories.group }).from(categories),
    db
      .select({
        id: transactions.id,
        date: transactions.date,
        direction: transactions.direction,
        amount: transactions.amount,
        account: transactions.account,
        transferPairId: transactions.transferPairId,
        transferType: transactions.transferType,
        counterAccount: transactions.counterAccount,
        rawDescription: transactions.rawDescription,
        description: transactions.description,
        customName: transactions.customName,
        brandIcon: transactions.brandIcon,
        brandIconColor: transactions.brandIconColor,
        brandIconBgColor: transactions.brandIconBgColor,
        categoryIcon: categories.icon,
        categoryColor: categories.color,
        categoryId: transactions.categoryId,
        recurringItemId: transactions.recurringItemId,
        isInternalTransfer: isInternalTransferExpr,
      })
      .from(transactions)
      .leftJoin(categories, eq(transactions.categoryId, categories.id))
      .where(and(gt(transactions.date, today), lte(transactions.date, to)))
      .orderBy(transactions.date),
    // Skipped occurrences ("Skip October") included, so they can count as settled below,
    // and income types, so a salary that arrived isn't expected again. The next months
    // too (the horizon can cross three financial months): a salary often lands before
    // the month it is due in starts, and debt/card obligations live in the same list.
    Promise.all(
      [0, 1, 2, 3].map((ahead) =>
        getBillStatuses(offsetFinancialMonth(currentFinancialMonth(financialMonth), ahead), financialMonth, UPCOMING_TYPES, { includeSkipped: true }),
      ),
    ),
    loadRecurringEstimates(financialMonth),
  ]);
  const items = withEstimates(storedItems, estimates);
  const [billStatuses, nextStatuses] = [allStatuses[0], allStatuses[1]];

  // Real only when every account's balance was set: one left as summed movements can be
  // off by anything, in either direction.
  const hasStartingBalance = bankBalances.length > 0 && bankBalances.every((b) => b.startingBalance != null);
  const current = hasStartingBalance ? roundToCents(bankBalances.reduce((sum, b) => sum + b.balance, 0)) : 0;
  // The projection is one combined line, so the room below zero is every account's
  // overdraft together. Without a real balance there is nothing for a limit to apply to.
  const overdraftLimit = hasStartingBalance ? bankBalances.reduce((sum, b) => sum + (b.overdraftLimit ?? 0), 0) : 0;
  const floor = { overdraftLimit, overdraftMode };

  const categoriesById = new Map(cats.map((c) => [c.id, { icon: c.icon, color: c.color }]));
  const groupById = new Map(cats.map((c) => [c.id, c.group]));

  const events: ForecastEvent[] = [];

  // What is owed on a card is already off the starting point, so a bill paying the debt
  // that stands for that card (Plan › Debts) would take it off again.
  const [debtRows, debtLinks] = await Promise.all([db.select().from(debts), db.select().from(debtRecurring)]);
  const onCards = cardDebtsOnce(bankBalances, debtRows).skipDebts;
  const paysCard = new Set(debtLinks.filter((l) => onCards.has(l.debtId)).map((l) => l.recurringItemId));

  // 1. Already-booked future transactions. A transfer between own accounts nets to zero
  //    when both its legs are still to come, or when its one leg says the other side is a
  //    bank account or a card here. Otherwise a leg on a bank account does leave (or reach)
  //    the combined balance, e.g. to an account kept by hand.
  const bookedRecurringMonths = new Set<string>();
  const bankNumbers = new Set(bankBalances.map((b) => b.accountNumber));
  const booked = new Set(futureTx.map((row) => row.id));
  const moves = new Set<string>();
  const hasCard = bankBalances.some((b) => b.cardType === "creditcard");
  const staysHere = (row: (typeof futureTx)[number]) =>
    (hasCard && (row.transferType === "credit_card_payment" || row.transferType === "cash_advance")) ||
    findOwnAccountTransfer({ account: row.account, counterAccount: row.counterAccount, name: row.description, description: row.rawDescription }, bankBalances)?.kind === "bank";
  for (const row of futureTx) {
    if (row.isInternalTransfer) {
      if (!row.account || !bankNumbers.has(row.account)) continue;
      // A paired leg whose other one is already in today's balance still has to happen.
      if (row.transferPairId != null ? booked.has(row.transferPairId) : staysHere(row)) continue;
      moves.add(`tx-${row.id}`);
    }
    const name = row.customName ?? row.description;
    const resolved = resolveTransactionIcon(row);
    if (row.recurringItemId != null) bookedRecurringMonths.add(`${row.recurringItemId}|${row.date.slice(0, 7)}`);
    events.push({
      key: `tx-${row.id}`,
      date: row.date,
      name,
      amount: row.direction === "income" ? row.amount : -row.amount,
      kind: "transaction",
      transactionId: row.id,
      recurringItemId: row.recurringItemId,
      categoryId: row.categoryId ?? null,
      icon: resolved.iconKey ?? null,
      iconColor: resolved.color,
      iconBackground: resolved.background,
    });
  }

  // 2. Projected recurring occurrences. Two double-count guards: an item already paid
  //    this financial month (matched or manually marked), and an item that already has
  //    a booked future transaction in the same calendar month.
  // Weekly and four-weekly items have a status per due date: a paid date is skipped on
  // its own, and once every date this month is paid the whole month is.
  // A skipped month counts as settled: nothing leaves the account for it.
  const settled = (s: (typeof billStatuses)[number]) => s.paid === true || s.skipped;
  const paidDates = new Set([...billStatuses, ...nextStatuses].filter((s) => settled(s) && s.dueDate).map((s) => `${s.item.id}|${s.dueDate}`));
  const unpaidItems = new Set(billStatuses.filter((s) => !settled(s)).map((s) => s.item.id));
  const paidThisMonth = new Set(billStatuses.filter((s) => settled(s) && !unpaidItems.has(s.item.id)).map((s) => s.item.id));
  // "This month" is the financial month the statuses were read for (payday to payday),
  // not the calendar month: from the 1st to payday a calendar check dropped every
  // occurrence after payday of a bill already paid this financial month.
  const statusMonth = financialMonthRangeByMonth(currentFinancialMonth(financialMonth), financialMonth);

  for (const item of items) {
    if (item.amount == null || item.amount === 0 || paysCard.has(item.id)) continue;
    const isIncome = item.type === "income" || (item.categoryId != null && groupById.get(item.categoryId) === "income");
    const resolved = resolveRecurringIcon(item, categoriesById);

    for (const date of occurrencesBetween(item, from, to)) {
      const monthKey = date.slice(0, 7);
      if (paidDates.has(`${item.id}|${date}`)) continue;
      if (date >= statusMonth.from && date <= statusMonth.to && paidThisMonth.has(item.id)) continue;
      if (bookedRecurringMonths.has(`${item.id}|${monthKey}`)) continue;
      events.push({
        key: `rec-${item.id}-${date}`,
        date,
        name: item.friendlyName ?? item.name,
        amount: isIncome ? item.amount : -item.amount,
        estimated: isVariableAmount(item),
        kind: "recurring",
        transactionId: null,
        recurringItemId: item.id,
        categoryId: item.categoryId ?? null,
        icon: resolved.iconKey ?? null,
        iconColor: resolved.color,
        iconBackground: resolved.background,
      });
    }
  }

  // 2b. Debt instalments and credit-card payments from the one obligation source.
  // A card payment settles the card from a cash account: in the combined total the card
  // already nets it (the debt is in the starting balance), so it is listed but does not
  // move the line — the cash-only running balance on Upcoming counts it. A loan
  // instalment leaves the household for good, so it does move it.
  const seenObligations = new Set<string>();
  for (const statuses of allStatuses) {
    for (const s of statuses) {
      if (s.source === "recurring" || s.paid === true || s.skipped || s.dueDate == null) continue;
      if (s.dueDate < from || s.dueDate > to || s.amount == null || s.amount === 0) continue;
      if (seenObligations.has(s.key)) continue;
      seenObligations.add(s.key);
      const name = s.item.friendlyName ?? s.item.name;
      events.push({
        key: `obligation-${s.source}-${s.item.id}-${s.dueDate}`,
        date: s.dueDate,
        name,
        amount: -Math.abs(s.amount),
        estimated: s.estimated,
        kind: "recurring",
        transactionId: null,
        recurringItemId: null,
        source: s.source,
        debtId: s.debtId,
        cardId: s.cardId,
        categoryId: s.item.categoryId ?? null,
        affectsBalance: s.source !== "card",
        icon: s.icon,
        iconColor: s.iconColor,
        iconBackground: s.iconBackground,
      });
    }
  }

  events.sort((a, z) => (a.date === z.date ? z.amount - a.amount : a.date < z.date ? -1 : 1));

  // 3. Daily projection: starting amount + income − expenses, day by day.
  const changeByDate = new Map<string, number>();
  let totalIncome = 0;
  let totalExpenses = 0;
  for (const event of events) {
    if (event.affectsBalance === false) continue;
    changeByDate.set(event.date, (changeByDate.get(event.date) ?? 0) + event.amount);
    if (event.amount >= 0) totalIncome += event.amount;
    else totalExpenses += -event.amount;
  }

  const points: ForecastPoint[] = [{ date: today, amount: current, change: 0 }];
  let running = current;
  let lowest: { amount: number; date: string } = { amount: current, date: today };

  for (let cursor = from; cursor <= to; cursor = shiftDate(cursor, 1)) {
    const change = changeByDate.get(cursor) ?? 0;
    running += change;
    points.push({ date: cursor, amount: running, change });
    if (running < lowest.amount) lowest = { amount: running, date: cursor };
  }

  // Money moved from another own account is no income.
  const nextIncome = events.find((e) => e.amount > 0 && !moves.has(e.key)) ?? null;

  // Nothing to project from — no known balance and no future movement — so the flat
  // zero line is an absence of data, not a cash flow problem. Scoring it would warn
  // every fresh install that it drops below the threshold "today".
  const hasAnything = hasStartingBalance || events.length > 0;

  const status: ForecastStatus = !hasAnything ? "empty" : !hasStartingBalance ? "unknown" : judgeForecast(lowest.amount, threshold, floor).status;

  return {
    from: today,
    to,
    hasStartingBalance,
    current,
    points,
    events,
    // A "lowest point" on a flat line nobody has data for is noise — the detail page
    // renders an em dash for it instead.
    lowest: hasStartingBalance ? lowest : null,
    firstShortDate: hasStartingBalance ? (firstShortPoint(points, overdraftLimit)?.date ?? null) : null,
    nextIncome,
    totalIncome,
    totalExpenses,
    netChange: totalIncome - totalExpenses,
    warningThreshold: threshold,
    status,
    ...floor,
  };
}
