import { financialMonthForDate, financialMonthRangeByMonth, offsetFinancialMonth, type FinancialMonthConfig } from "@/lib/date-range";
import { loadMovements, type Movement } from "@/lib/money-flow";
import { isSpendingKind, moneyTotals } from "@/lib/money-kind";
import { previousPeriod } from "@/lib/period-facts";
import { listSpendTags, type SpendTagLite } from "@/lib/spend-tags";
import { roundToCents } from "@/lib/transaction-splits";

export const TOP_CATEGORIES_PER_TAG = 5;

export interface PeopleCategoryRow {
  categoryId: number | null;
  name: string | null;
  icon: string | null;
  color: string | null;
  spent: number;
  shareOfTag: number;
}

export interface PeopleTagSummary {
  /** Tag id, or null for untagged ("Sin asignar") spending. */
  id: number | null;
  name: string | null;
  color: string | null;
  spent: number;
  prevSpent: number;
  /** 0..1 share of total period spending. */
  share: number;
  /** Rounded percentage delta vs previous period, or null when prevSpent is 0. */
  changePct: number | null;
  topCategories: PeopleCategoryRow[];
}

export interface PeopleMonthBucket {
  month: string;
  from: string;
  to: string;
  total: number;
  /** Keyed by String(tagId) or "none" for untagged. */
  byTag: Record<string, number>;
}

export interface PeopleData {
  from: string;
  to: string;
  prevFrom: string;
  prevTo: string;
  monthsCount: 6 | 12;
  totalSpent: number;
  prevTotalSpent: number;
  totalChangePct: number | null;
  definedTags: SpendTagLite[];
  /** Configured tags in their household order. */
  tags: PeopleTagSummary[];
  /** Untagged spending ("Sin asignar"). */
  untagged: PeopleTagSummary;
  /** Spending of the period still to give a person: unassigned or on the default tag. */
  assignable: { count: number; total: number };
  /** Month-by-month breakdown (oldest → newest). */
  months: PeopleMonthBucket[];
}

export function tagBucketKey(id: number | null): string {
  return id == null ? "none" : String(id);
}

function pctChange(current: number, previous: number): number | null {
  if (!(previous > 0)) return null;
  return Math.round(((current - previous) / previous) * 100);
}

/**
 * Pure aggregation over `loadMovements` results: guarantees that the sum of all tags
 * plus untagged spending equals `moneyTotals(movements).spent` identically to Insights.
 */
export function summarizeSpendByTag(
  currentMovements: readonly Movement[],
  prevMovements: readonly Movement[],
  definedTags: readonly SpendTagLite[],
): {
  totalSpent: number;
  prevTotalSpent: number;
  totalChangePct: number | null;
  tags: PeopleTagSummary[];
  untagged: PeopleTagSummary;
} {
  const totalSpent = moneyTotals(currentMovements).spent;
  const prevTotalSpent = moneyTotals(prevMovements).spent;

  const currentSpent = currentMovements.filter((m) => isSpendingKind(m.kind));
  const prevSpent = prevMovements.filter((m) => isSpendingKind(m.kind));

  const validTagIds = new Set(definedTags.map((t) => t.id));
  const resolveId = (id: number | null): number | null => (id != null && validTagIds.has(id) ? id : null);

  const spentByKey = new Map<string, number>();
  const prevByKey = new Map<string, number>();
  const catsByKey = new Map<
    string,
    Map<string, { categoryId: number | null; name: string | null; icon: string | null; color: string | null; spent: number }>
  >();

  for (const m of currentSpent) {
    const key = tagBucketKey(resolveId(m.spendTagId));
    spentByKey.set(key, (spentByKey.get(key) ?? 0) + m.amount);
    let catMap = catsByKey.get(key);
    if (!catMap) {
      catMap = new Map();
      catsByKey.set(key, catMap);
    }
    const catKey = m.categoryId == null ? "none" : String(m.categoryId);
    const entry = catMap.get(catKey) ?? {
      categoryId: m.categoryId,
      name: m.categoryName,
      icon: m.categoryIcon,
      color: m.categoryColor,
      spent: 0,
    };
    entry.spent += m.amount;
    catMap.set(catKey, entry);
  }

  for (const m of prevSpent) {
    const key = tagBucketKey(resolveId(m.spendTagId));
    prevByKey.set(key, (prevByKey.get(key) ?? 0) + m.amount);
  }

  function buildSummary(id: number | null, name: string | null, color: string | null): PeopleTagSummary {
    const key = tagBucketKey(id);
    const spent = roundToCents(spentByKey.get(key) ?? 0);
    const previous = roundToCents(prevByKey.get(key) ?? 0);
    const catRows = [...(catsByKey.get(key)?.values() ?? [])]
      .map((c) => {
        const rounded = roundToCents(c.spent);
        return {
          ...c,
          spent: rounded,
          shareOfTag: spent > 0 ? rounded / spent : 0,
        };
      })
      .sort((a, b) => b.spent - a.spent)
      .slice(0, TOP_CATEGORIES_PER_TAG);
    return {
      id,
      name,
      color,
      spent,
      prevSpent: previous,
      share: totalSpent > 0 ? spent / totalSpent : 0,
      changePct: pctChange(spent, previous),
      topCategories: catRows,
    };
  }

  return {
    totalSpent,
    prevTotalSpent,
    totalChangePct: pctChange(totalSpent, prevTotalSpent),
    tags: definedTags.map((t) => buildSummary(t.id, t.name, t.color)),
    untagged: buildSummary(null, null, null),
  };
}

function assignableSpend(movements: readonly Movement[]): { count: number; total: number } {
  const open = movements.filter((m) => isSpendingKind(m.kind) && m.assignable);
  return { count: open.length, total: roundToCents(open.reduce((sum, m) => sum + m.amount, 0)) };
}

export async function getPeopleData(
  from: string,
  to: string,
  financialMonth: FinancialMonthConfig,
  monthsCount: 6 | 12 = 6,
): Promise<PeopleData> {
  const { from: prevFrom, to: prevTo } = previousPeriod(from, to, financialMonth);

  // Build the trailing window of financial months ending at the selected period's end month.
  const endMonth = financialMonthForDate(to, financialMonth);
  const monthSpecs = Array.from({ length: monthsCount }, (_, idx) => {
    const month = offsetFinancialMonth(endMonth, idx - (monthsCount - 1));
    const range = financialMonthRangeByMonth(month, financialMonth);
    return { month, from: range.from, to: range.to };
  });
  const historyFrom = monthSpecs[0].from;
  const historyTo = monthSpecs[monthSpecs.length - 1].to;

  const [definedTagRows, current, previous, history] = await Promise.all([
    listSpendTags(),
    loadMovements({ from, to }),
    loadMovements({ from: prevFrom, to: prevTo }),
    loadMovements({ from: historyFrom, to: historyTo }),
  ]);

  const definedTags: SpendTagLite[] = definedTagRows.map(({ id, name, color, position }) => ({ id, name, color, position }));
  const validTagIds = new Set(definedTags.map((t) => t.id));
  const summary = summarizeSpendByTag(current.movements, previous.movements, definedTags);

  // Bucket the history window once using each spending movement's financial month.
  const byMonth = new Map<string, { total: number; byTag: Record<string, number> }>();
  for (const spec of monthSpecs) byMonth.set(spec.month, { total: 0, byTag: {} });

  for (const m of history.movements) {
    if (!isSpendingKind(m.kind)) continue;
    const month = financialMonthForDate(m.periodDate, financialMonth);
    const bucket = byMonth.get(month);
    if (!bucket) continue;
    const key = tagBucketKey(m.spendTagId != null && validTagIds.has(m.spendTagId) ? m.spendTagId : null);
    bucket.total += m.amount;
    bucket.byTag[key] = (bucket.byTag[key] ?? 0) + m.amount;
  }

  const months: PeopleMonthBucket[] = monthSpecs.map((spec) => {
    const bucket = byMonth.get(spec.month)!;
    const roundedByTag: Record<string, number> = {};
    for (const [k, v] of Object.entries(bucket.byTag)) roundedByTag[k] = roundToCents(v);
    return {
      month: spec.month,
      from: spec.from,
      to: spec.to,
      total: roundToCents(bucket.total),
      byTag: roundedByTag,
    };
  });

  return {
    from,
    to,
    prevFrom,
    prevTo,
    monthsCount,
    ...summary,
    assignable: assignableSpend(current.movements),
    definedTags,
    months,
  };
}
