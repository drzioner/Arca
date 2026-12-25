import { getMoneyTotals } from "@/lib/money-flow";
import { financialMonthRange } from "@/lib/date-range";

// Last completed financial month vs. the one before it — the source for the
// "Totale uitgaven trend" / "Netto budget trend" comparison cards.
export async function getMonthComparison(financialMonth: { defaultStartDay: number }) {
  const lastRange = financialMonthRange(financialMonth, -1);
  const priorRange = financialMonthRange(financialMonth, -2);
  const [last, prior] = await Promise.all([getMoneyTotals(lastRange), getMoneyTotals(priorRange)]);
  const expenseLast = last.spent;
  const expensePrior = prior.spent;
  const netLast = last.income - last.spent;
  const netPrior = prior.income - prior.spent;
  return { expenseLast, expensePrior, netLast, netPrior, lastRange, priorRange };
}

export function pctChange(now: number, prev: number): number | null {
  if (prev === 0) return null;
  if (now !== 0 && Math.sign(now) !== Math.sign(prev)) return null;
  return ((now - prev) / Math.abs(prev)) * 100;
}
