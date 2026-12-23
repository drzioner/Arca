import { and, asc, eq, gte, isNotNull, like, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import { categories, merchants, recurringItems, transactions } from "@/db/schema";
import { getSharedCostMode } from "@/lib/app-settings";
import { outOfReportsExpr, savedTransferExpr } from "@/lib/internal-transfers";
import { moneyKind, moneyTotals, type MoneyKind, type MoneyTotals } from "@/lib/money-kind";
import { reimbursedAmountExpr } from "@/lib/reimbursed-amount";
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
  account: string | null;
  /** Matched to a recurring bill or income. */
  recurring: boolean;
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
}

/** Every movement in the period, split parts apart, in the shared-cost mode that is set. */
export async function loadMovements({ from, to, categoryIds, accounts, merchant, text }: MovementFilter) {
  const netReimbursements = (await getSharedCostMode()) === "net";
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
      budgetTypeOverride: transactions.budgetTypeOverride,
      account: transactions.account,
      description: transactions.description,
      customName: transactions.customName,
      merchantId: transactions.merchantId,
      merchantName: merchants.name,
      merchantIcon: merchants.icon,
      merchantColor: merchants.color,
      isReimbursement: transactions.isReimbursement,
      outOfReports: outOfReportsExpr,
      savedTransfer: savedTransferExpr,
      recurringItemId: transactions.recurringItemId,
      knownIncome: knownIncomeExpr,
    })
    .from(transactions)
    .leftJoin(categories, eq(transactions.categoryId, categories.id))
    .leftJoin(merchants, eq(transactions.merchantId, merchants.id))
    .leftJoin(recurringItems, eq(transactions.recurringItemId, recurringItems.id))
    .where(
      and(
        from != null ? gte(transactions.date, from) : undefined,
        to != null ? lte(transactions.date, to) : undefined,
        merchant === "any" ? isNotNull(transactions.merchantId) : merchant != null ? eq(transactions.merchantId, merchant) : undefined,
        text != null ? like(transactions.description, `%${text}%`) : undefined,
      ),
    )
    .orderBy(asc(transactions.date), asc(transactions.id));
  if (accounts?.length) rows = rows.filter((r) => r.account != null && accounts.includes(r.account));

  const [splitRows, categoryRows] = await Promise.all([
    getTransactionSplitRows(rows.map((r) => r.id)),
    db.select({ id: categories.id, budgetType: categories.budgetType }).from(categories),
  ]);
  const splitMap = groupTransactionSplits(splitRows);
  const budgetTypeOf = new Map(categoryRows.map((c) => [c.id, c.budgetType]));
  const rowById = new Map(rows.map((r) => [r.id, r]));

  let movements = buildSplitAllocations(rows, splitMap, { netReimbursements }).map((a): Movement => {
    const row = rowById.get(a.transactionId)!;
    // A split's parts take their own categories' budget types; the override is the whole row's.
    const override = splitMap.has(a.transactionId) ? null : row.budgetTypeOverride;
    return {
      transactionId: a.transactionId,
      date: a.date,
      direction: a.direction,
      amount: a.amount,
      kind: moneyKind({
        direction: a.direction,
        categoryId: a.categoryId,
        categoryGroup: a.categoryGroup,
        budgetType: override ?? (a.categoryId != null ? (budgetTypeOf.get(a.categoryId) ?? null) : null),
        isReimbursement: a.isReimbursement,
        outOfReports: !!a.outOfReports,
        savedTransfer: !!row.savedTransfer,
        knownIncome: !!row.knownIncome,
      }),
      categoryId: a.categoryId,
      categoryName: a.categoryName,
      categoryColor: a.categoryColor,
      categoryIcon: a.categoryIcon,
      categoryGroup: a.categoryGroup,
      account: row.account,
      recurring: row.recurringItemId != null,
    };
  });
  if (categoryIds?.length) {
    // After the split, so a part counts under its own category and not under the whole's.
    movements = movements.filter((m) => m.categoryId != null && categoryIds.includes(m.categoryId));
    const kept = new Set(movements.map((m) => m.transactionId));
    rows = rows.filter((r) => kept.has(r.id));
  }
  return { rows, rowById, movements };
}

/** Income, spent, saved and commitments over the same movements. */
export async function getMoneyTotals(filter: MovementFilter): Promise<MoneyTotals> {
  return moneyTotals((await loadMovements(filter)).movements);
}
