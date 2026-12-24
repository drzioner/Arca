// What the detail sheet says about a row recorded from a foreign-currency alert.
import { intlLocale } from "@/i18n/config";
import { convertUsdToCop } from "@/lib/fx-trm";

export interface FxRow {
  date?: string;
  amount: number;
  originalAmount: number | null;
  originalCurrency: string | null;
  fxRate: number | null;
  fxRateDate: string | null;
}

export function fxLine(row: FxRow, locale: string): { original: string; date: string; estimated: boolean } | null {
  const { originalAmount, originalCurrency, fxRate } = row;
  const rateDate = row.fxRateDate ?? row.date;
  if (!originalCurrency || originalAmount == null || fxRate == null || !rateDate) return null;
  const tag = intlLocale(locale);
  const amount = new Intl.NumberFormat(tag, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(originalAmount);
  return {
    original: `${originalCurrency === "USD" ? "US$" : originalCurrency} ${amount}`,
    date: new Intl.DateTimeFormat(tag, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${rateDate}T12:00:00Z`)),
    // An amount that is no longer the conversion is the bank's own, from a statement.
    estimated: Math.abs(row.amount - convertUsdToCop(originalAmount, fxRate)) < 0.005,
  };
}
