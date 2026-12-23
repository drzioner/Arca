// The month a movement's money is available in (docs/money-semantics.md): the salary
// paid in the last days of December pays for January, and the screens say so. Only
// income uses this; expenses, savings, transfers, reimbursements and every balance,
// cash-flow, forecast and reconciliation figure keep the real date.
//
// One shared rule, one shared write: a movement gets its funds month when it is created
// or edited (the add form, the detail panel, imports and the e-mail ingest), and the
// loaders in money-flow.ts select income by it. A stored funds_month is the month; a
// NULL one reads as the month of the date — no backfill, historical totals never change.

import { eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { categories, recurringItems, transactions } from "@/db/schema";
import { getIncomeFundingConfig } from "@/lib/app-settings";
import { computeFundsMonth, SALARY_CONFIG_KEYS } from "@/lib/funding-month-rule";

export {
  computeFundsMonth,
  fundsPeriodDate,
  fundingWindowStartDay,
  isValidFundsMonth,
  normalizeFundingMode,
  offsetMonth,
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
}

/** The automatic funds month of one row's facts, or null to store nothing. */
export function automaticFundsMonth(facts: FundsMonthFacts): string | null {
  if (facts.direction !== "income") return null;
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

/**
 * Recalculates the automatic funds months of the given rows and stores what changed.
 * A manual value (funds_month_manual) is never touched, an old row stays NULL until
 * something about it changes, and non-income rows keep nothing (they count by date).
 * Called after any write that changes date, category, direction or the recurring link:
 * the add/edit API, imports and the ingest.
 */
export async function recalculateFundsMonths(ids: number[]): Promise<void> {
  if (ids.length === 0) return;
  const { days, weekendRollback } = await getIncomeFundingConfig();
  const rows = await db
    .select({
      id: transactions.id,
      date: transactions.date,
      direction: transactions.direction,
      fundsMonth: transactions.fundsMonth,
      fundsMonthManual: transactions.fundsMonthManual,
      categoryConfigKey: categories.configKey,
      itemType: recurringItems.type,
      itemCategoryId: recurringItems.categoryId,
      itemFundingMode: recurringItems.fundingMode,
    })
    .from(transactions)
    .leftJoin(categories, eq(transactions.categoryId, categories.id))
    .leftJoin(recurringItems, eq(transactions.recurringItemId, recurringItems.id))
    .where(inArray(transactions.id, ids));

  // The recurring items' categories come in a second pass (a second alias of categories).
  const itemCategoryIds = [...new Set(rows.map((r) => r.itemCategoryId).filter((v): v is number => v != null))];
  const itemConfigKeys = itemCategoryIds.length
    ? await db.select({ id: categories.id, configKey: categories.configKey }).from(categories).where(inArray(categories.id, itemCategoryIds))
    : [];
  const configKeyOf = new Map(itemConfigKeys.map((c) => [c.id, c.configKey]));

  for (const row of rows) {
    if (row.fundsMonthManual) continue;
    const item = row.itemType
      ? { type: row.itemType, categoryId: row.itemCategoryId, categoryConfigKey: row.itemCategoryId != null ? (configKeyOf.get(row.itemCategoryId) ?? null) : null, fundingMode: row.itemFundingMode }
      : null;
    const next = row.direction === "income"
      ? automaticFundsMonth({ direction: row.direction, date: row.date, categoryConfigKey: row.categoryConfigKey, item, days, weekendRollback })
      : null;
    if (next === (row.fundsMonth ?? null)) continue;
    await db.update(transactions).set({ fundsMonth: next }).where(eq(transactions.id, row.id));
  }
}

/** The funds month to store for one row being written (the add/edit API): the caller's
 * manual pick wins when it says so, otherwise the automatic rule. */
export async function resolveFundsMonthForWrite(input: {
  direction: string;
  date: string;
  categoryId: number | null;
  recurringItemId: number | null;
  /** A "Disponible en" pick from the form: the month, or null for "back to automatic". */
  manual?: { fundsMonth: string | null } | null;
}): Promise<{ fundsMonth: string | null; fundsMonthManual: boolean }> {
  if (input.manual) {
    if (!input.manual.fundsMonth) return { fundsMonth: null, fundsMonthManual: false };
    return { fundsMonth: input.manual.fundsMonth, fundsMonthManual: true };
  }
  if (input.direction !== "income") return { fundsMonth: null, fundsMonthManual: false };
  const [configKeyRow, item] = await Promise.all([
    input.categoryId != null
      ? db.select({ configKey: categories.configKey }).from(categories).where(eq(categories.id, input.categoryId)).limit(1)
      : Promise.resolve([] as { configKey: string | null }[]),
    input.recurringItemId != null
      ? db.select({ type: recurringItems.type, categoryId: recurringItems.categoryId, fundingMode: recurringItems.fundingMode }).from(recurringItems).where(eq(recurringItems.id, input.recurringItemId)).limit(1)
      : Promise.resolve([] as { type: string; categoryId: number | null; fundingMode: string | null }[]),
  ]);
  let itemCategoryConfigKey: string | null = null;
  const itemRow = item[0];
  if (itemRow?.categoryId != null) {
    const [itemCategory] = await db.select({ configKey: categories.configKey }).from(categories).where(eq(categories.id, itemRow.categoryId)).limit(1);
    itemCategoryConfigKey = itemCategory?.configKey ?? null;
  }
  const { days, weekendRollback } = await getIncomeFundingConfig();
  const fundsMonth = automaticFundsMonth({
    direction: input.direction,
    date: input.date,
    categoryConfigKey: configKeyRow[0]?.configKey ?? null,
    item: itemRow ? { type: itemRow.type, categoryId: itemRow.categoryId, categoryConfigKey: itemCategoryConfigKey, fundingMode: itemRow.fundingMode } : null,
    days,
    weekendRollback,
  });
  return { fundsMonth, fundsMonthManual: false };
}
