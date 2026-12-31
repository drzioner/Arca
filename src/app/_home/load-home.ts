import { and, desc, eq } from "drizzle-orm";
import type { FlowDay, MonthBar } from "@/app/_home/home-sections";
import { db } from "@/db";
import { banks, categories, goals, merchants, recurringItems, spendTags, transactions } from "@/db/schema";
import { financialMonthForDate, financialMonthRange, shiftDate, type FinancialMonthConfig } from "@/lib/date-range";
import { effectiveTransferTypeExpr, isInternalTransferExpr } from "@/lib/internal-transfers";
import { loadMovements } from "@/lib/money-flow";
import { isSpendingKind, moneyTotals } from "@/lib/money-kind";
import type { SpendEntry } from "@/lib/safe-to-spend";
import { getTransactionSplitRows } from "@/lib/transaction-split-queries";
import { getDisplayedTransactionCategory, groupTransactionSplits, roundToCents } from "@/lib/transaction-splits";
import { isProvisionalExpr } from "@/lib/provisional-charges";

/** How many budget months the income-vs-spending chart shows. */
const CHART_MONTHS = 6;

/** Home's figures for [from, to], its chart months and the latest movements. */
export async function getHomeData(from: string, to: string, financialMonth: FinancialMonthConfig) {
  const chartFrom = financialMonthRange(financialMonth, -(CHART_MONTHS - 1)).from;
  const chartTo = financialMonthRange(financialMonth, 0).to;
  // One query covers both the chart's months and the selected period.
  const rangeFrom = from < chartFrom ? from : chartFrom;
  const rangeTo = to > chartTo ? to : chartTo;

  const [{ movements }, recentRows, allCategories, savingsGoals, recurringCount] = await Promise.all([
    // includeFundingElsewhere: the salary paid in this period but funding the next one
    // still moved cash on its real arrival day, so the daily money-flow curve shows it.
    // Period totals keep the funding month (filtered by periodDate below).
    loadMovements({ from: rangeFrom, to: rangeTo, includeFundingElsewhere: true }),

    db
      .select({
        id: transactions.id,
        isProvisional: isProvisionalExpr,
        date: transactions.date,
        direction: transactions.direction,
        amount: transactions.amount,
        correctedAmount: transactions.correctedAmount,
        description: transactions.description,
        rawDescription: transactions.rawDescription,
        categoryId: transactions.categoryId,
        categoryName: categories.name,
        categoryColor: categories.color,
        categoryIcon: categories.icon,
        categoryGroup: categories.group,
        brandIcon: transactions.brandIcon,
        brandIconColor: transactions.brandIconColor,
        brandIconBgColor: transactions.brandIconBgColor,
        bankName: banks.displayName,
        bankCardType: banks.cardType,
        originalAmount: transactions.originalAmount,
        originalCurrency: transactions.originalCurrency,
        fxRate: transactions.fxRate,
        fxRateDate: transactions.fxRateDate,
        notes: transactions.notes,
        customName: transactions.customName,
        receiptUrl: transactions.receiptUrl,
        receiptPdfUrl: transactions.receiptPdfUrl,
        isReimbursement: transactions.isReimbursement,
        isInternalTransfer: isInternalTransferExpr,
        transferType: effectiveTransferTypeExpr,
        goalId: transactions.goalId,
        debtId: transactions.debtId,
        recurringItemId: transactions.recurringItemId,
        recurringName: recurringItems.name,
        recurringFriendlyName: recurringItems.friendlyName,
        spendTagId: transactions.spendTagId,
        spendTagManual: transactions.spendTagManual,
        spendTagName: spendTags.name,
        spendTagColor: spendTags.color,
        merchantIcon: merchants.icon,
        merchantColor: merchants.color,
        fundsMonth: transactions.fundsMonth,
        fundsMonthManual: transactions.fundsMonthManual,
      })
      .from(transactions)
      .leftJoin(categories, eq(transactions.categoryId, categories.id))
      .leftJoin(banks, eq(transactions.account, banks.accountNumber))
      .leftJoin(recurringItems, eq(transactions.recurringItemId, recurringItems.id))
      .leftJoin(merchants, eq(transactions.merchantId, merchants.id))
      .leftJoin(spendTags, eq(transactions.spendTagId, spendTags.id))
      .orderBy(desc(transactions.date), desc(transactions.id))
      .limit(7),

    db.select().from(categories).orderBy(categories.name),
    db.select().from(goals).where(and(eq(goals.goalType, "savings"), eq(goals.active, true))),
    db.$count(recurringItems, eq(recurringItems.active, true)),
  ]);

  const splitMap = groupTransactionSplits(await getTransactionSplitRows(recentRows.map((r) => r.id)));

  const inPeriod = movements.filter((m) => m.periodDate >= from && m.periodDate <= to);
  const { income, spent, commitments, saved, unresolved } = moneyTotals(inPeriod);
  const spending = movements.filter((m) => isSpendingKind(m.kind));
  const fixed = roundToCents(inPeriod.filter((m) => m.recurring && isSpendingKind(m.kind)).reduce((sum, m) => sum + m.amount, 0));
  const byMonth = new Map<string, { income: number; expense: number }>();
  // Every expense, for the hero's pace line (lib/safe-to-spend decides what counts).
  // A hand-filed expense sits on its budget period's day, like the period totals.
  const expenses: SpendEntry[] = spending.map((m) => ({ date: m.periodDate, amount: m.amount, categoryId: m.categoryId, recurring: m.recurring }));
  // Money in and out per day of the period, for the Money flow chart. The curve is cash:
  // income lands on the day it arrived (docs/money-semantics.md), even when its money
  // counts in another month; the month bars below keep the funding month.
  const flow = new Map<string, { in: number; out: number }>();

  for (const m of movements) {
    const incoming = m.kind === "income";
    if (!incoming && !isSpendingKind(m.kind)) continue;
    if (m.date >= from && m.date <= to) {
      const flowDay = flow.get(m.date) ?? { in: 0, out: 0 };
      flowDay[incoming ? "in" : "out"] += m.amount;
      flow.set(m.date, flowDay);
    }
    const day = m.periodDate;
    if (day >= chartFrom && day <= chartTo) {
      const month = financialMonthForDate(day, financialMonth);
      const bar = byMonth.get(month) ?? { income: 0, expense: 0 };
      bar[incoming ? "income" : "expense"] += m.amount;
      byMonth.set(month, bar);
    }
  }

  const months: MonthBar[] = Array.from({ length: CHART_MONTHS }, (_, i) => {
    const range = financialMonthRange(financialMonth, -(CHART_MONTHS - 1) + i);
    const month = range.from.slice(0, 7);
    return { month, endsOn: range.to, income: byMonth.get(month)?.income ?? 0, expense: byMonth.get(month)?.expense ?? 0 };
  });
  // Drop leading months with no data, so a new household isn't shown five empty months.
  const firstWithData = months.findIndex((m) => m.income !== 0 || m.expense !== 0);
  const chartMonths = firstWithData === -1 ? [] : months.slice(firstWithData);
  const previous = months[months.length - 2];

  const recent = recentRows.map((row) => ({ ...row, ...getDisplayedTransactionCategory(row, splitMap.get(row.id) ?? []) }));

  const flowDays: FlowDay[] = [];
  for (let d = from; d <= to; d = shiftDate(d, 1)) {
    flowDays.push({ date: d, in: flow.get(d)?.in ?? 0, out: flow.get(d)?.out ?? 0 });
  }

  return {
    income,
    previousIncome: previous?.income ?? 0,
    spent,
    commitments,
    fixed,
    saved,
    unresolved,
    chartMonths,
    expenses,
    flowDays,
    recent,
    allCategories,
    savingsGoals,
    hasRecurring: recurringCount > 0,
  };
}
