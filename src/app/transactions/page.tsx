import { db } from "@/db";
import { transactions, categories, banks, goals, merchants, recurringItems, spendTags } from "@/db/schema";
import { eq, and, gte, lte, desc, sql, asc, isNotNull, inArray, or } from "drizzle-orm";
import { transactionSearchFilter } from "@/lib/activity-search";
import { isInternalTransferExpr, effectiveTransferTypeExpr } from "@/lib/internal-transfers";
import { transactionIdRef } from "@/lib/reimbursed-amount";
import { currentFinancialMonth, financialMonthRange, shiftDate, type FinancialMonthConfig } from "@/lib/date-range";
import { loadMovements } from "@/lib/money-flow";
import { isSpendingKind, moneyTotals } from "@/lib/money-kind";
import { getActivityContext } from "@/lib/activity-context";
import { getFinancialMonthConfig } from "@/lib/app-settings";
import { fundsMonthCandidates, rowCountsInPeriod } from "@/lib/funding-month";
import { getBillStatuses, UPCOMING_TYPES } from "@/lib/bill-status";
import { billsDueTotal } from "@/lib/bill-amounts";
import { normalizeBudgetType } from "@/lib/format";
import { getLocale } from "next-intl/server";
import { getNeedsReviewTransactions } from "@/lib/needs-review";
import { isReceiptScanReady } from "@/lib/ai-provider";
import { ActivityHeader, ActivityView, type ActivityFilters } from "./_activity/activity-view";
import { ActivitySelectionProvider } from "./_activity/select-mode";
import { ActivityNavigationProvider } from "./_activity/filter-transition";
import { ALL_FROM, todayStr } from "./periods";
import { buildSpendChart } from "./_activity/spend-chart";
import {
  getDisplayedTransactionCategory,
  groupTransactionSplits,
} from "@/lib/transaction-splits";
import { matchesForAndCategory } from "@/lib/spend-tag-shared";
import { getTransactionSplitRows } from "@/lib/transaction-split-queries";
import { hasEstimate } from "@/lib/bill-groups";
import { isProvisionalExpr } from "@/lib/provisional-charges";

type SortField = "date" | "description" | "amount" | "category" | "bank";
type SortDir = "asc" | "desc";

async function getTransactions(
  from: string | undefined,
  to: string | undefined,
  direction?: string,
  search?: string,
  accounts?: string[],
  sort?: string,
  dir?: string,
  ignoreDateFilter?: boolean,
  recurring?: boolean,
  min?: number,
  max?: number,
  financialMonth?: FinancialMonthConfig,
) {
  const conditions = [];
  // While searching we deliberately look across every date so results aren't hidden
  // by the active month/date filter.
  if (from && to && !ignoreDateFilter) {
    // A salary paid in the last days of a month funds the next one, and a spending
    // expense may be filed in another month by hand (lib/funding-month.ts): rows
    // funding this period come in too, even though they are dated outside it. A funds
    // month's period reaches one calendar month either side of the range's months, so
    // the SQL takes that superset and the exact period date decides below. Over a
    // range of years the superset is every stored month anyway: then the plain
    // "with a funds month" fetch is cheaper and the filter below still narrows.
    const candidates = fundsMonthCandidates(from, to);
    const fundsMatch = candidates.length && candidates.length <= 24
      ? inArray(transactions.fundsMonth, candidates)
      : isNotNull(transactions.fundsMonth);
    conditions.push(
      or(
        and(gte(transactions.date, from), lte(transactions.date, to)),
        and(
          inArray(transactions.direction, ["income", "expense"]),
          fundsMatch,
          // An expense only uses a stored funds month when the owner set it by hand.
          or(eq(transactions.direction, "income"), eq(transactions.fundsMonthManual, true)),
        ),
      ),
    );
  } else {
    if (from && !ignoreDateFilter) conditions.push(gte(transactions.date, from));
    if (to && !ignoreDateFilter) conditions.push(lte(transactions.date, to));
  }
  if (direction) conditions.push(eq(transactions.direction, direction as "income" | "expense"));
  const searchCondition = search ? transactionSearchFilter(search) : undefined;
  if (searchCondition) conditions.push(searchCondition);
  if (accounts && accounts.length > 0) conditions.push(inArray(transactions.account, accounts));
  if (recurring) conditions.push(isNotNull(transactions.recurringItemId));
  // Sum range is sign-agnostic — it matches the magnitude of the operation, letting the
  // separate transaction-type filter decide the sign.
  if (min != null) conditions.push(gte(sql`ABS(${transactions.amount})`, min));
  if (max != null) conditions.push(lte(sql`ABS(${transactions.amount})`, max));

  const sortField = (sort as SortField | undefined) ?? "date";
  const sortDir: SortDir = dir === "asc" ? "asc" : "desc";
  const orderFn = sortDir === "asc" ? asc : desc;

  const sortExpr = {
    date: transactions.date,
    description: transactions.description,
    amount: transactions.amount,
    category: categories.name,
    bank: banks.displayName,
  }[sortField] ?? transactions.date;

  const rowsRaw = await db
    .select({
      id: transactions.id,
      date: transactions.date,
      direction: transactions.direction,
      type: transactions.type,
      amount: transactions.amount,
      description: transactions.description,
      rawDescription: transactions.rawDescription,
      categoryId: transactions.categoryId,
      categoryName: categories.name,
      categoryColor: categories.color,
      categoryIcon: categories.icon,
      categoryBudgetType: categories.budgetType,
      account: transactions.account,
      counterAccount: transactions.counterAccount,
      brandIcon: transactions.brandIcon,
      brandIconColor: transactions.brandIconColor,
      brandIconBgColor: transactions.brandIconBgColor,
      source: transactions.source,
      correctedAmount: transactions.correctedAmount,
      isReimbursement: transactions.isReimbursement,
      isProvisional: isProvisionalExpr,
      hasLinkedReimbursement: sql<number>`EXISTS (SELECT 1 FROM reimbursements r WHERE r.original_transaction_id = ${transactionIdRef})`,
      isManualTransfer: transactions.isManualTransfer,
      isInternalTransfer: isInternalTransferExpr,
      transferType: effectiveTransferTypeExpr,
      categoryGroup: categories.group,
      bankName: banks.displayName,
      bankCardType: banks.cardType,
      notes: transactions.notes,
      customName: transactions.customName,
      receiptUrl: transactions.receiptUrl,
      receiptPdfUrl: transactions.receiptPdfUrl,
      excludeFromReports: transactions.excludeFromReports,
      budgetTypeOverride: transactions.budgetTypeOverride,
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
      merchantName: merchants.name,
      // The month the money is available in (income) or counts in the budget (a
      // spending expense), and whether it was set by hand.
      fundsMonth: transactions.fundsMonth,
      fundsMonthManual: transactions.fundsMonthManual,
      originalAmount: transactions.originalAmount,
      originalCurrency: transactions.originalCurrency,
      fxRate: transactions.fxRate,
      fxRateDate: transactions.fxRateDate,
    })
    .from(transactions)
    .leftJoin(categories, eq(transactions.categoryId, categories.id))
    .leftJoin(banks, eq(transactions.account, banks.accountNumber))
    .leftJoin(recurringItems, eq(transactions.recurringItemId, recurringItems.id))
    .leftJoin(merchants, eq(transactions.merchantId, merchants.id))
    .leftJoin(spendTags, eq(transactions.spendTagId, spendTags.id))
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(orderFn(sortExpr), desc(transactions.id));

  // Exactly the rows the period shows: their real date in [from, to], or their money
  // counting in it (income, or a spending expense filed by hand, whose effective
  // period date is in the range).
  const rows =
    from && to && !ignoreDateFilter && financialMonth
      ? rowsRaw.filter((row) => rowCountsInPeriod(row, from, to, financialMonth))
      : rowsRaw;
  return rows;
}

async function getCategories() {
  return db.select().from(categories).orderBy(categories.group, categories.name);
}

export const dynamic = "force-dynamic";

export default async function TransactionsPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string; month?: string; direction?: string; category?: string; for?: string; search?: string; limit?: string; view?: string; account?: string; sort?: string; dir?: string; budgetType?: string; recurring?: string; min?: string; max?: string }>;
}) {
  const sp = await searchParams;
  const financialMonth = await getFinancialMonthConfig();
  // Transactions default to the full history ("All"). Unlike other pages we deliberately
  // do NOT inherit the date_from/date_to or selected_bank cookies here — otherwise the page
  // would silently open on a range/account the user never picked from this filter.
  const from = sp.from ?? ALL_FROM;
  const to = sp.to ?? todayStr();
  const { direction, category } = sp;
  const forTag = sp.for?.trim() || undefined;
  const search = sp.search?.trim() || undefined;
  const account = sp.account ?? undefined;
  const accountList = account ? account.split(",").filter(Boolean) : [];
  const sort = sp.sort;
  const dir = sp.dir;
  const budgetType = sp.budgetType ? normalizeBudgetType(sp.budgetType) : undefined;
  const recurring = sp.recurring === "1";
  const min = sp.min != null && sp.min !== "" ? Number(sp.min) : undefined;
  const max = sp.max != null && sp.max !== "" ? Number(sp.max) : undefined;

  // Searching always spans every date, regardless of the active date filter.
  const searchAll = !!search;
  const limit = Math.max(50, parseInt(sp.limit ?? "50"));

  // Categories are a comma-separated list of ids, or the literal "none" for uncategorized.
  const categoryIds = category === "none" ? "none" : category ? category.split(",").filter(Boolean).map(Number) : [];
  // "For" tags: "none" for untagged expenses, or a comma-separated list of spend_tag ids.
  const forTagTokens = forTag ? forTag.split(",").filter(Boolean) : [];
  const wantsUntaggedFor = forTagTokens.includes("none");
  const forTagIds = new Set(forTagTokens.filter((v) => v !== "none").map(Number).filter((n) => Number.isInteger(n) && n > 0));

  const upcomingMonth = currentFinancialMonth(financialMonth);

  const [rows, cats, allBanks, savingsGoalOptions, billStatuses, needsReview] = await Promise.all([
    getTransactions(from, to, direction, search, accountList, sort, dir, searchAll, recurring, min, max, financialMonth),
    getCategories(),
    db.select().from(banks).orderBy(asc(banks.displayName), asc(banks.accountNumber)),
    db.select().from(goals).where(and(eq(goals.goalType, "savings"), eq(goals.active, true))).orderBy(asc(goals.name)),
    getBillStatuses(upcomingMonth, financialMonth, UPCOMING_TYPES),
    getNeedsReviewTransactions(),
  ]);

  // Upcoming = active recurring items with a due date this financial month that haven't
  // been paid yet. Items without a due date are excluded.
  const upcomingStatuses = billStatuses
    .filter((s) => s.dueDate != null && s.paid !== true && s.item.type !== "income")
    .sort((a, z) => (a.dueDate! < z.dueDate! ? -1 : 1));
  const upcomingCount = upcomingStatuses.length;
  const upcomingTotal = billsDueTotal(upcomingStatuses);

  const splitRows = await getTransactionSplitRows(rows.map((row) => row.id));

  const splitMap = groupTransactionSplits(splitRows);

  const preparedRows = rows.map((row) => {
    const splits = splitMap.get(row.id) ?? [];
    return {
      ...row,
      ...getDisplayedTransactionCategory(row, splits),
      splits,
    };
  });

  // Filtering by a parent category also matches every transaction in its sub-categories.
  // Any number of categories can be selected at once — a transaction matches if it (or
  // one of its splits) falls under any of them.
  const rollupIds = Array.isArray(categoryIds) && categoryIds.length > 0
    ? new Set<number>(categoryIds.flatMap((id) => [id, ...cats.filter((c) => c.parentCategoryId === id).map((c) => c.id)]))
    : null;

  // Budget type is derived (transaction override wins, else the category's budget type).
  // A per-category map lets split rows match if any of their split categories qualify.
  const catBudgetTypeById = new Map(cats.map((c) => [c.id, normalizeBudgetType(c.budgetType)]));
  function rowMatchesBudgetType(row: (typeof preparedRows)[number]): boolean {
    if (!budgetType) return true;
    if (row.budgetTypeOverride) return normalizeBudgetType(row.budgetTypeOverride) === budgetType;
    if (row.splits.length > 0) {
      return row.splits.some((split) => split.categoryId != null && catBudgetTypeById.get(split.categoryId) === budgetType);
    }
    return row.categoryId != null && catBudgetTypeById.get(row.categoryId) === budgetType;
  }

  const filteredRows = preparedRows.filter((row) => {
    if (!rowMatchesBudgetType(row)) return false;
    return matchesForAndCategory(row, {
      forTagIds,
      wantsUntaggedFor,
      categoryNone: categoryIds === "none",
      categoryIds: rollupIds,
    });
  });

  const visibleRows = filteredRows.slice(0, limit);

  // ── The hero: always the current financial month, whatever the list shows (period
  // and filters only narrow the list).
  const monthRange = financialMonthRange(financialMonth, 0);
  const { movements: monthMovements } = await loadMovements(monthRange);
  const { income, spent: expense } = moneyTotals(monthMovements);
  const expenseRows = monthMovements.filter((m) => isSpendingKind(m.kind));
  // For the hero's In and Out explanations: how many payments came in, and how much of
  // the money out went to recurring bills.
  const incomeCount = new Set(monthMovements.filter((m) => m.kind === "income").map((m) => m.transactionId)).size;
  const fixed = expenseRows.filter((m) => m.recurring).reduce((sum, m) => sum + m.amount, 0);

  // "Show more" link — bumps the row limit by 50 while keeping every other filter intact.
  const showMoreHref = (() => {
    const next = new URLSearchParams();
    next.set("from", from);
    next.set("to", to);
    if (direction) next.set("direction", direction);
    if (category) next.set("category", category);
    if (forTag) next.set("for", forTag);
    if (search) next.set("search", search);
    if (account) next.set("account", account);
    if (sp.budgetType) next.set("budgetType", sp.budgetType);
    if (recurring) next.set("recurring", "1");
    if (min != null) next.set("min", String(min));
    if (max != null) next.set("max", String(max));
    if (sort) next.set("sort", sort);
    if (dir) next.set("dir", dir);
    next.set("limit", String(limit + 50));
    return `?${next.toString()}`;
  })();
  const hasMore = filteredRows.length > visibleRows.length;

  // ── Context for the detail panel (see _activity/context.ts and lib/activity-context.ts)
  const linkedRecurringIds = visibleRows.map((r) => r.recurringItemId).filter((id): id is number => id != null);
  const [context, locale, receiptScan] = await Promise.all([getActivityContext(financialMonth, linkedRecurringIds), getLocale(), isReceiptScanReady()]);

  const filters: ActivityFilters = {
    cats,
    banks: allBanks,
    spendTags: context.spendTags ?? [],
    from,
    to,
    financialMonth,
    direction,
    category,
    forTag,
    account,
    budgetType: sp.budgetType,
    recurring,
    search,
    min: sp.min,
    max: sp.max,
    sort,
    dir,
  };

  // ── The hero's chart: this month's money out per day, the bills still due after
  // today hatched.
  const today = todayStr();
  const chart = buildSpendChart({
    start: monthRange.from,
    end: monthRange.to,
    today,
    spending: expenseRows.map((m) => ({ date: m.periodDate, amount: m.amount })),
    scheduled: upcomingStatuses.map((s) => ({ date: s.dueDate!, amount: Math.abs(s.amount ?? 0) })),
  });

  // ── The cards beside the hero ──────────────────────────────────────────────
  const resetDate = shiftDate(monthRange.to, 1);
  const until = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).format(new Date(`${resetDate}T12:00:00`));
  // The next three, for the Upcoming card when nothing needs a category.
  const next = upcomingStatuses
    .filter((s) => s.dueDate! >= today)
    .slice(0, 3)
    .map((s) => ({ id: `${s.item.id}-${s.dueDate}`, name: s.item.name, date: s.dueDate!, amount: Math.abs(s.amount ?? 0), estimated: s.estimated }));
  const tiles = {
    upcoming: upcomingCount > 0 ? { count: upcomingCount, total: upcomingTotal, estimated: hasEstimate(upcomingStatuses), until, next } : null,
    needsReview:
      needsReview.length > 0
        ? { count: needsReview.length, total: needsReview.reduce((sum, r) => sum + (r.correctedAmount ?? r.amount), 0) }
        : null,
  };

  return (
    <div className="flex flex-col gap-3.5 px-4 pt-[calc(var(--sat)+16px)] font-clear text-clear-ink lg:gap-7 lg:px-8 lg:pt-7 lg:pb-12">
      <ActivityNavigationProvider>
      <ActivitySelectionProvider>
      <ActivityHeader accountCount={allBanks.length} needsReviewCount={needsReview.length} filters={filters} receiptScan={receiptScan} />
      <ActivityView
        filters={filters}
        categories={cats}
        savingsGoals={savingsGoalOptions}
        rows={visibleRows}
        filteredCount={filteredRows.length}
        income={income}
        expense={expense}
        fixed={fixed}
        incomeCount={incomeCount}
        showMoreHref={showMoreHref}
        hasMore={hasMore}
        tiles={tiles}
        chart={chart}
        context={context}
      />
      </ActivitySelectionProvider>
      </ActivityNavigationProvider>
    </div>
  );
}
