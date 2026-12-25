// The money-flow chart's "expected" lines. Pure (no database).

export type ExpectedItem = {
  source: "recurring" | "debt" | "card";
  dueDate: string | null;
  amount: number | null;
  item: { type: string; categoryId: number | null };
};

export type ExpectedDay = { date: string; in: number; out: number };

/**
 * What the unpaid scheduled items still bring in or take out after `today` and by `to`, per
 * day. Savings are left out, as they are of the flow itself, and so is a card payment: it
 * settles purchases the flow already counts as money out.
 */
export function expectedFlowByDay(
  upcoming: readonly ExpectedItem[],
  today: string,
  to: string,
  savingsCategoryIds: ReadonlySet<number>,
): ExpectedDay[] {
  const byDay = new Map<string, ExpectedDay>();
  for (const s of upcoming) {
    if (s.source === "card" || s.dueDate == null || s.dueDate <= today || s.dueDate > to) continue;
    if (s.item.type === "savings" || (s.item.categoryId != null && savingsCategoryIds.has(s.item.categoryId))) continue;
    const amount = Math.abs(s.amount ?? 0);
    if (amount === 0) continue;
    const day = byDay.get(s.dueDate) ?? { date: s.dueDate, in: 0, out: 0 };
    day[s.item.type === "income" ? "in" : "out"] += amount;
    byDay.set(s.dueDate, day);
  }
  return [...byDay.values()];
}
