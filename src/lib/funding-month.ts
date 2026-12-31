// The month a movement's money is available in (docs/money-semantics.md): the salary
// paid in the last days of December pays for January, and the screens say so. A
// spending expense can also be filed in another month by hand (never automatically);
// savings, transfers, reimbursements and every balance, cash-flow, forecast and
// reconciliation figure keep the real date.
//
// One shared rule, one shared recalculation: a movement gets its funds month when it is
// created or edited, and `recalculateAllIncomeFundsMonths` runs after every write that
// can change a category, a recurring link, a direction or the rule. A stored funds_month
// is the month; a NULL one reads as the month of the date. The automatic rule never
// applies to rows dated before income_funding_since, and a manual pick (funds_month_
// manual) is never recalculated — history and hand-picks hold.

import { eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { categories, recurringItems, transactions } from "@/db/schema";
import { getIncomeFundingConfig } from "@/lib/app-settings";
import { computeFundsMonth, SALARY_CONFIG_KEYS } from "@/lib/funding-month-rule";
import { isInternalTransferExpr } from "@/lib/internal-transfers";
import { isSavingsCategory } from "@/lib/money-kind";

export {
  computeFundsMonth,
  fundsMonthCandidates,
  fundsPeriodDate,
  fundingWindowStartDay,
  isValidFundsMonth,
  normalizeFundingMode,
  offsetMonth,
  rowCountsInPeriod,
  FUNDING_MODES,
  SALARY_CONFIG_KEYS,
} from "@/lib/funding-month-rule";
export type { FundsMonthInput, FundingMode } from "@/lib/funding-month-rule";

export interface FundsMonthFacts {
  direction: string;
  date: string;
  /** categories.configKey of the row's own category. */
  categoryConfigKey: string | null;
  /** The linked recurring item, when it is an income one. */
  item: { type: string; categoryId: number | null; categoryConfigKey: string | null; fundingMode: string | null } | null;
  days: number;
  weekendRollback: boolean;
  /** Setting income_funding_since: the automatic rule never applies to rows dated before it. */
  since: string | null;
}

/** The automatic funds month of one row's facts, or null to store nothing. */
export function automaticFundsMonth(facts: FundsMonthFacts): string | null {
  if (facts.direction !== "income") return null;
  if (facts.since != null && facts.date < facts.since) return null;
  const item = facts.item && facts.item.type === "income" ? facts.item : null;
  const salaryLike =
    (facts.categoryConfigKey != null && SALARY_CONFIG_KEYS.includes(facts.categoryConfigKey)) ||
    (item?.categoryConfigKey != null && SALARY_CONFIG_KEYS.includes(item.categoryConfigKey));
  return computeFundsMonth({
    date: facts.date,
    salaryLike,
    fundingMode: item?.fundingMode ?? null,
    days: facts.days,
    weekendRollback: facts.weekendRollback,
  });
}

interface StoredRow {
  id: number;
  date: string;
  direction: string;
  fundsMonth: string | null;
  fundsMonthManual: boolean;
  isReimbursement: boolean;
  isInternalTransfer: boolean;
  categoryConfigKey: string | null;
  /** categories.group of the row's own category: "savings" for money set aside. */
  categoryGroup: string | null;
  itemType: string | null;
  itemCategoryId: number | null;
  itemFundingMode: string | null;
}

/**
 * The one funds-month recalculation (lib/funding-month.ts): idempotent, over the given
 * rows or over the whole table. A manual value (funds_month_manual) on an income row or
 * on a spending expense is never touched; any other non-income row keeps nothing (its
 * money counts by its real date, and both fields are cleared); a savings expense keeps
 * nothing either (its money is set aside, not spent); a row dated before
 * income_funding_since keeps NULL — history never moves, however often rules, imports
 * or recurring items are edited. Called after every write that can change a category, a
 * recurring link, a direction or the rule.
 */
async function recalculate(rows: StoredRow[], config: { days: number; weekendRollback: boolean; since: string | null }): Promise<void> {
  // The recurring items' categories come in a second pass (a second alias of categories).
  const itemCategoryIds = [...new Set(rows.map((r) => r.itemCategoryId).filter((v): v is number => v != null))];
  const itemConfigKeys = itemCategoryIds.length
    ? await db.select({ id: categories.id, configKey: categories.configKey }).from(categories).where(inArray(categories.id, itemCategoryIds))
    : [];
  const configKeyOf = new Map(itemConfigKeys.map((c) => [c.id, c.configKey]));

  for (const row of rows) {
    const item = row.itemType
      ? { type: row.itemType, categoryId: row.itemCategoryId, categoryConfigKey: row.itemCategoryId != null ? (configKeyOf.get(row.itemCategoryId) ?? null) : null, fundingMode: row.itemFundingMode }
      : null;
    if (row.direction === "expense" && isSavingsCategory(row.categoryGroup)) {
      // A savings expense's money is set aside, not spent: it never has a funds
      // month, and a stale one (hand-picked or not) goes, so no dead pill is left.
      if (row.fundsMonth != null || row.fundsMonthManual) {
        await db.update(transactions).set({ fundsMonth: null, fundsMonthManual: false }).where(eq(transactions.id, row.id));
      }
      continue;
    }
    if (row.isReimbursement || row.isInternalTransfer) {
      // A reimbursement or internal transfer never gets an automatic funds month; a
      // hand-picked one is still kept (the readers ignore it for those kinds anyway).
      if (row.fundsMonthManual) continue;
      if (row.fundsMonth != null) {
        await db.update(transactions).set({ fundsMonth: null }).where(eq(transactions.id, row.id));
      }
      continue;
    }
    if (row.direction === "expense" && row.fundsMonthManual) continue; // "Cuenta en" picked by hand: never recalculated.
    if (row.direction !== "income") {
      // Money that stopped being income counts by its date again: clear both fields.
      if (row.fundsMonth != null || row.fundsMonthManual) {
        await db.update(transactions).set({ fundsMonth: null, fundsMonthManual: false }).where(eq(transactions.id, row.id));
      }
      continue;
    }
    if (row.fundsMonthManual) continue; // "Disponible en" picked by hand: never recalculated.
    const next = automaticFundsMonth({
      direction: row.direction,
      date: row.date,
      categoryConfigKey: row.categoryConfigKey,
      item,
      days: config.days,
      weekendRollback: config.weekendRollback,
      since: config.since,
    });
    if (next === (row.fundsMonth ?? null)) continue;
    await db.update(transactions).set({ fundsMonth: next }).where(eq(transactions.id, row.id));
  }
}

async function loadRows(ids: number[] | null): Promise<StoredRow[]> {
  const query = db
    .select({
      id: transactions.id,
      date: transactions.date,
      direction: transactions.direction,
      fundsMonth: transactions.fundsMonth,
      fundsMonthManual: transactions.fundsMonthManual,
      isReimbursement: transactions.isReimbursement,
      isInternalTransfer: isInternalTransferExpr,
      categoryConfigKey: categories.configKey,
      categoryGroup: categories.group,
      itemType: recurringItems.type,
      itemCategoryId: recurringItems.categoryId,
      itemFundingMode: recurringItems.fundingMode,
    })
    .from(transactions)
    .leftJoin(categories, eq(transactions.categoryId, categories.id))
    .leftJoin(recurringItems, eq(transactions.recurringItemId, recurringItems.id));
  const rows = ids ? await query.where(inArray(transactions.id, ids)) : await query;
  return rows as StoredRow[];
}

/** Recalculates the automatic funds months of the given rows and stores what changed. */
export async function recalculateFundsMonths(ids: number[]): Promise<void> {
  if (ids.length === 0) return;
  await recalculate(await loadRows(ids), await getIncomeFundingConfig());
}

/** Recalculates every income row's automatic funds month — the one call every path
 * makes after it changes a category, a recurring link, the direction or the rule
 * (rule passes, category rules, merchant defaults, recurring suggestions and bank
 * patterns, category deletes, the undo, the funding settings themselves). Idempotent:
 * a second run stores nothing. */
export async function recalculateAllIncomeFundsMonths(): Promise<void> {
  await recalculate(await loadRows(null), await getIncomeFundingConfig());
}

/** The funds month to store for one row being written (the add/edit API): the caller's
 * manual pick wins when it says so, otherwise the automatic rule. */
export async function resolveFundsMonthForWrite(input: {
  direction: string;
  date: string;
  categoryId: number | null;
  recurringItemId: number | null;
  /** A "Disponible en" / "Cuenta en" pick from the form: the month, or null for "back to automatic". */
  manual?: { fundsMonth: string | null } | null;
}): Promise<{ fundsMonth: string | null; fundsMonthManual: boolean }> {
  if (input.manual) {
    if (!input.manual.fundsMonth) return { fundsMonth: null, fundsMonthManual: false };
    if (input.direction !== "income" && input.direction !== "expense") return { fundsMonth: null, fundsMonthManual: false };
    return { fundsMonth: input.manual.fundsMonth, fundsMonthManual: true };
  }
  if (input.direction !== "income") return { fundsMonth: null, fundsMonthManual: false };
  const [configKeyRow, item, funding] = await Promise.all([
    input.categoryId != null
      ? db.select({ configKey: categories.configKey }).from(categories).where(eq(categories.id, input.categoryId)).limit(1)
      : Promise.resolve([] as { configKey: string | null }[]),
    input.recurringItemId != null
      ? db.select({ type: recurringItems.type, categoryId: recurringItems.categoryId, fundingMode: recurringItems.fundingMode }).from(recurringItems).where(eq(recurringItems.id, input.recurringItemId)).limit(1)
      : Promise.resolve([] as { type: string; categoryId: number | null; fundingMode: string | null }[]),
    getIncomeFundingConfig(),
  ]);
  let itemCategoryConfigKey: string | null = null;
  const itemRow = item[0];
  if (itemRow?.categoryId != null) {
    const [itemCategory] = await db.select({ configKey: categories.configKey }).from(categories).where(eq(categories.id, itemRow.categoryId)).limit(1);
    itemCategoryConfigKey = itemCategory?.configKey ?? null;
  }
  const fundsMonth = automaticFundsMonth({
    direction: input.direction,
    date: input.date,
    categoryConfigKey: configKeyRow[0]?.configKey ?? null,
    item: itemRow ? { type: itemRow.type, categoryId: itemRow.categoryId, categoryConfigKey: itemCategoryConfigKey, fundingMode: itemRow.fundingMode } : null,
    days: funding.days,
    weekendRollback: funding.weekendRollback,
    since: funding.since,
  });
  return { fundsMonth, fundsMonthManual: false };
}
