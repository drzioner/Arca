import { getMoneyTotals } from "@/lib/money-flow";
import { currentFinancialMonth, financialMonthRangeByMonth, type FinancialMonthConfig } from "@/lib/date-range";

/** Income received in the current financial month, as every screen counts it. */
export async function getCurrentMonthIncome(financialMonth: FinancialMonthConfig): Promise<number> {
  return (await getMoneyTotals(financialMonthRangeByMonth(currentFinancialMonth(financialMonth), financialMonth))).income;
}
