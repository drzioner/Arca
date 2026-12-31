import type Database from "better-sqlite3";
import { and, asc, eq, gte, inArray, isNotNull, like, lte, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { categories, merchants, recurringItems, spendTags, transactionSplits, transactions } from "@/db/schema";
import { getFinancialMonthConfig, getSharedCostMode } from "@/lib/app-settings";
import { fundsMonthCandidates, fundsPeriodDate, offsetMonth } from "@/lib/funding-month";
import { outOfReportsExpr, savedTransferExpr } from "@/lib/internal-transfers";
import { isSpendingKind, moneyKind, moneyTotals, type MoneyKind, type MoneyTotals } from "@/lib/money-kind";
import { isNequiHolderRow } from "@/lib/nequi-statement";
import { loadNequiHolderNames } from "@/lib/transfer-pairs";
import { isSalaryLikeIncome } from "@/lib/income-basis";
import { reimbursedAmountExpr, transactionIdRef } from "@/lib/reimbursed-amount";
import { getTransactionSplitRows } from "@/lib/transaction-split-queries";
import { buildSplitAllocations, groupTransactionSplits } from "@/lib/transaction-splits";

// The one place income, spent, saved and commitments are read from the database. A screen
// that shows any of them loads its movements here and adds up their `kind`; it never
// filters transactions by direction itself. The rule: src/lib/money-kind.ts.

// A recurring income is known money, unless it is somebody paying the household back.
const knownIncomeExpr = sql<number>`(
  ${recurringItems.type} = 'income' and ${recurringItems.isReimbursement} = 0
  and not exists (
    select 1 from debt_recurring dr join debts d on d.id = dr.debt_id
    where dr.recurring_item_id = ${recurringItems.id} and d.direction = 'owed'
  )
)`;

/** One movement, or one part of a split one, with what it counts as. */
export interface Movement {
  transactionId: number;
  date: string;
  direction: string;
  /** Positive; the household's own share in net shared-cost mode. */
  amount: number;
  kind: MoneyKind;
  categoryId: number | null;
  categoryName: string | null;
  categoryColor: string | null;
  categoryIcon: string | null;
  categoryGroup: string | null;
  /** Effective "For" tag (split part's own tag, else parent transaction's tag). */
  spendTagId: number | null;
  spendTagName: string | null;
  spendTagColor: string | null;
  /** The split part this is, or null for a whole row. */
  splitId: number | null;
  /** Unassigned, or only carrying the default tag: what "assign by person" offers. */
  assignable: boolean;
  account: string | null;
  /** Matched to a recurring bill or income. */
  recurring: boolean;
  /** Income that looks like salary money (lib/income-basis.ts), the basis of ratios. */
  salaryLike: boolean;
  /**
   * The month the money is available in (YYYY-MM): income, or a spending expense whose
   * budget month the owner picked by hand. NULL for every other movement and for
   * income that funds its own month (then it counts by its date).
   */
  fundsMonth: string | null;
  /** true = the owner picked that month by hand; never recalculated. */
  fundsMonthManual: boolean;
  /**
   * The day this movement counts on for the period it was loaded for: its real date
   * when that lies inside the funding month's financial period, else that period's
   * 1st (lib/funding-month-rule.ts). Balances and forecasts use the real date; period
   * totals, lists and period charts use this.
   */
  periodDate: string;
  /** Whether it counts in the period that was loaded (see MovementFilter). */
  inPeriod: boolean;
}

export interface MovementFilter {
  /** Both days included; without one, since or until always. */
  from?: string;
  to?: string;
  /** Only movements filed in one of these categories; of a split one, the parts that are. */
  categoryIds?: number[];
  /** Only movements of one of these accounts (banks.accountNumber). */
  accounts?: string[];
  /** Only movements at this merchant, or at any. */
  merchant?: number | "any";
  /** Only movements whose description contains this. */
  text?: string;
  /**
   * Keep movements received in the period whose money funds another one (a salary paid
   * 30 December that is available in January): they come back with inPeriod false, so a
   * list can show them with a "available in January" label instead of dropping them.
   * Totals ignore them; without this they are left out entirely.
   */
  includeFundingElsewhere?: boolean;
}

/** Whether one movement counts in [from, to]: income, or a spending expense with a
 * hand-picked budget month, on the day that month counts (its real date when that lies
 * in the month's period, else that period's 1st); everything else on its real date. */
function countsInPeriod(
  m: { kind: MoneyKind; direction: string; date: string; fundsMonth: string | null; fundsMonthManual: boolean },
  from?: string,
  to?: string,
  financialMonth?: Awaited<ReturnType<typeof getFinancialMonthConfig>>,
): boolean {
  const fundsMonth =
    m.kind === "income"
      ? m.fundsMonth
      : m.direction === "expense" && isSpendingKind(m.kind) && m.fundsMonthManual
        ? m.fundsMonth
        : null;
  const day = fundsPeriodDate(m.date, fundsMonth, financialMonth ?? { defaultStartDay: 1 });
  return (from == null || day >= from) && (to == null || day <= to);
}

/** Every movement in the period, split parts apart, in the shared-cost mode that is set. */
export async function loadMovements({ from, to, categoryIds, accounts, merchant, text, includeFundingElsewhere }: MovementFilter) {
  const [netReimbursements, financialMonth] = await Promise.all([getSharedCostMode(), getFinancialMonthConfig()]);
  // Income, and spending expenses with a hand-picked budget month, can count in the
  // period while dated outside it (a December salary that is January's money, or a
  // 30 December purchase filed in January), so the window fetches both: rows dated in
  // the period and rows funding it. The funds month's own period reaches one calendar
  // month either side of the range's months, so the SQL takes that superset and the
  // exact period date (the rule above) decides below. Rows funding another period are
  // dropped unless includeFundingElsewhere keeps them for a labelled list.
  const fundsRows = and(
    inArray(transactions.direction, ["income", "expense"]),
    isNotNull(transactions.fundsMonth),
    // An expense only uses a stored funds month when the owner set it by hand; a stale
    // non-manual value never moves spending.
    or(eq(transactions.direction, "income"), eq(transactions.fundsMonthManual, true)),
  );
  const dateCondition =
    from != null && to != null
      ? and(gte(transactions.date, from), lte(transactions.date, to))
      : from != null
        ? gte(transactions.date, from)
        : to != null
          ? lte(transactions.date, to)
          : undefined;
  const fundsCondition =
    from != null && to != null
      ? and(fundsRows, inArray(transactions.fundsMonth, fundsMonthCandidates(from, to)))
      : from != null
        ? and(fundsRows, gte(transactions.fundsMonth, offsetMonth(from.slice(0, 7), -1)))
        : to != null
          ? and(fundsRows, lte(transactions.fundsMonth, offsetMonth(to.slice(0, 7), 1)))
          : undefined;
  let rows = await db
    .select({
      id: transactions.id,
      date: transactions.date,
      direction: transactions.direction,
      amount: transactions.amount,
      correctedAmount: transactions.correctedAmount,
      reimbursedAmount: reimbursedAmountExpr,
      categoryId: transactions.categoryId,
      categoryName: categories.name,
      categoryColor: categories.color,
      categoryIcon: categories.icon,
      categoryGroup: categories.group,
      categoryConfigKey: categories.configKey,
      spendTagId: transactions.spendTagId,
      spendTagSource: transactions.spendTagSource,
      budgetTypeOverride: transactions.budgetTypeOverride,
      account: transactions.account,
      description: transactions.description,
      rawDescription: transactions.rawDescription,
      customName: transactions.customName,
      merchantId: transactions.merchantId,
      merchantName: merchants.name,
      merchantIcon: merchants.icon,
      merchantColor: merchants.color,
      isReimbursement: transactions.isReimbursement,
      notTransfer: transactions.notTransfer,
      manuallyCategorized: transactions.manuallyCategorized,
      outOfReports: outOfReportsExpr,
      savedTransfer: savedTransferExpr,
      recurringItemId: transactions.recurringItemId,
      knownIncome: knownIncomeExpr,
      fundsMonth: transactions.fundsMonth,
      fundsMonthManual: transactions.fundsMonthManual,
    })
    .from(transactions)
    .leftJoin(categories, eq(transactions.categoryId, categories.id))
    .leftJoin(merchants, eq(transactions.merchantId, merchants.id))
    .leftJoin(recurringItems, eq(transactions.recurringItemId, recurringItems.id))
    .where(
      and(
        dateCondition != null && fundsCondition != null ? or(dateCondition, fundsCondition) : (dateCondition ?? fundsCondition),
        merchant === "any" ? isNotNull(transactions.merchantId) : merchant != null ? eq(transactions.merchantId, merchant) : undefined,
        text != null ? like(transactions.description, `%${text}%`) : undefined,
      ),
    )
    .orderBy(asc(transactions.date), asc(transactions.id));
  if (accounts?.length) rows = rows.filter((r) => r.account != null && accounts.includes(r.account));

  const [splitRows, categoryRows, tagRows] = await Promise.all([
    getTransactionSplitRows(rows.map((r) => r.id)),
    db.select({ id: categories.id, budgetType: categories.budgetType, configKey: categories.configKey }).from(categories),
    db.select({ id: spendTags.id, name: spendTags.name, color: spendTags.color }).from(spendTags),
  ]);
  const holderNames = loadNequiHolderNames((db as unknown as { $client: Database.Database }).$client);
  const splitMap = groupTransactionSplits(splitRows);
  const budgetTypeOf = new Map(categoryRows.map((c) => [c.id, c.budgetType]));
  const categoryConfigKeyById = new Map(categoryRows.map((c) => [c.id, c.configKey]));
  const tagById = new Map(tagRows.map((t) => [t.id, t]));
  const rowById = new Map(rows.map((r) => [r.id, r]));

  // Parts come out in the order of their splits.
  const partsSeen = new Map<number, number>();
  let movements = buildSplitAllocations(rows, splitMap, { netReimbursements: netReimbursements === "net" }).map((a): Movement => {
    const row = rowById.get(a.transactionId)!;
    const part = partsSeen.get(a.transactionId) ?? 0;
    partsSeen.set(a.transactionId, part + 1);
    const split = splitMap.get(a.transactionId)?.[part];
    // A split's parts take their own categories' budget types; the override is the whole row's.
    const override = splitMap.has(a.transactionId) ? null : row.budgetTypeOverride;
    // An undecided outgoing transfer to the statement's holder name stays neutral
    // (neither spent nor income) until it pairs or the user decides in Needs review.
    const pendingOwnMove =
      a.direction === "expense" &&
      !row.notTransfer &&
      !a.outOfReports &&
      !a.isReimbursement &&
      !row.manuallyCategorized &&
      a.categoryId == null &&
      row.recurringItemId == null &&
      isNequiHolderRow(row, holderNames);
    const kind = moneyKind({
      direction: a.direction,
      categoryId: a.categoryId,
      categoryGroup: a.categoryGroup,
      budgetType: override ?? (a.categoryId != null ? (budgetTypeOf.get(a.categoryId) ?? null) : null),
      isReimbursement: a.isReimbursement,
      outOfReports: !!a.outOfReports,
      savedTransfer: !!row.savedTransfer,
      knownIncome: !!row.knownIncome,
      pendingOwnMove,
    });
    const fundsMonth =
      kind === "income"
        ? (row.fundsMonth ?? null)
        : a.direction === "expense" && isSpendingKind(kind) && row.fundsMonthManual
          ? (row.fundsMonth ?? null)
          : null;
    const periodDate = fundsPeriodDate(a.date, fundsMonth, financialMonth);
    const salaryLike = isSalaryLikeIncome({
      kind,
      categoryConfigKey: a.categoryId != null && a.categoryId === row.categoryId ? row.categoryConfigKey : categoryConfigKeyById.get(a.categoryId ?? -1) ?? null,
      categoryName: a.categoryName,
      description: row.description,
      recurringIncome: !!row.knownIncome,
    });
    return {
      transactionId: a.transactionId,
      date: a.date,
      direction: a.direction,
      amount: a.amount,
      kind,
      categoryId: a.categoryId,
      categoryName: a.categoryName,
      categoryColor: a.categoryColor,
      categoryIcon: a.categoryIcon,
      categoryGroup: a.categoryGroup,
      spendTagId: a.spendTagId,
      spendTagName: a.spendTagId != null ? (tagById.get(a.spendTagId)?.name ?? null) : null,
      spendTagColor: a.spendTagId != null ? (tagById.get(a.spendTagId)?.color ?? null) : null,
      splitId: split?.id ?? null,
      assignable: split?.spendTagId == null && (row.spendTagId == null || row.spendTagSource === "default"),
      account: row.account,
      recurring: row.recurringItemId != null,
      salaryLike,
      fundsMonth,
      fundsMonthManual: fundsMonth != null && row.fundsMonthManual,
      periodDate,
      inPeriod: countsInPeriod(
        { kind, direction: a.direction, date: a.date, fundsMonth: row.fundsMonth ?? null, fundsMonthManual: row.fundsMonthManual },
        from,
        to,
        financialMonth,
      ),
    };
  });
  if (categoryIds?.length) {
    // After the split, so a part counts under its own category and not under the whole's.
    movements = movements.filter((m) => m.categoryId != null && categoryIds.includes(m.categoryId));
    const kept = new Set(movements.map((m) => m.transactionId));
    rows = rows.filter((r) => kept.has(r.id));
  }
  if (!includeFundingElsewhere) movements = movements.filter((m) => m.inPeriod);
  return { rows, rowById, movements };
}

/** Income, spent, saved and commitments over the same movements. */
export async function getMoneyTotals(filter: MovementFilter): Promise<MoneyTotals> {
  return moneyTotals((await loadMovements(filter)).movements);
}

/**
 * Reimbursed amounts per unsplit expense in [from, to] when net shared-cost mode is on
 * (an empty map in gross mode). Kept here so reimbursedAmountExpr stays owned solely by
 * money-flow.ts without loading split rows for a wide history window.
 */
export async function loadExpenseReimbursements(
  from: string,
  to: string,
): Promise<{ netReimbursements: boolean; byTransactionId: Map<number, number> }> {
  const mode = await getSharedCostMode();
  if (mode !== "net") return { netReimbursements: false, byTransactionId: new Map() };
  const rows = await db
    .select({ id: transactions.id, reimbursedAmount: reimbursedAmountExpr })
    .from(transactions)
    .where(
      and(
        eq(transactions.direction, "expense"),
        eq(transactions.isReimbursement, false),
        gte(transactions.date, from),
        lte(transactions.date, to),
        sql`not exists (select 1 from ${transactionSplits} where ${sql.identifier("transaction_splits")}.${sql.identifier("transaction_id")} = ${transactionIdRef})`,
      ),
    );
  const byTransactionId = new Map<number, number>();
  for (const r of rows) {
    const amount = Number(r.reimbursedAmount ?? 0);
    if (Number.isFinite(amount) && amount > 0) byTransactionId.set(r.id, amount);
  }
  return { netReimbursements: true, byTransactionId };
}
