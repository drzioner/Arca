// UI language is English; number formatting keeps Dutch (nl-NL) grouping ("1.234,56")
// because changing digit grouping / decimal separators in a finance app the family
// already reads is pure risk. COP uses es-CO ("12.345,67") and shows pesos whole. Dates use en-GB for English month names with day-first ordering
// ("3 Jul 2026"), closest to the Dutch reading habit.
// because changing digit grouping / decimal separators in a finance app the family
// already reads is pure risk. COP uses es-CO ("12.345,67") and shows pesos whole. Dates use en-GB for English month names with day-first ordering
// ("3 Jul 2026"), closest to the Dutch reading habit.

import { intlLocale } from "@/i18n/config";
import { isValidISODate } from "@/lib/date-valid";

export type SupportedCurrencyCode = "EUR" | "USD" | "GBP" | "COP";

// The names are translated where they are shown (settings.options.currencies).
export const SUPPORTED_CURRENCIES: { code: SupportedCurrencyCode; symbol: string }[] = [
  { code: "EUR", symbol: "€" },
  { code: "USD", symbol: "$" },
  { code: "GBP", symbol: "£" },
  { code: "COP", symbol: "$" },
];

const CURRENCY_SYMBOLS: Record<SupportedCurrencyCode, string> = {
  EUR: "€",
  USD: "$",
  GBP: "£",
  COP: "$",
};

export function isSupportedCurrency(value: string): value is SupportedCurrencyCode {
  return value in CURRENCY_SYMBOLS;
}

// App-wide currency, set once at render time from the "default_currency" app setting
// (see src/lib/app-settings.ts + src/components/currency-sync.tsx). It's a single global
// preference (not per-user/per-request), so a shared module variable is safe here — every
// concurrent request wants the same value, and it only changes on an explicit settings save
// followed by router.refresh().
let currentCurrencyCode: SupportedCurrencyCode = "EUR";

export function setCurrentCurrency(code: string | null | undefined) {
  if (code && isSupportedCurrency(code)) currentCurrencyCode = code;
}

export function getCurrentCurrency(): SupportedCurrencyCode {
  return currentCurrencyCode;
}

export function currencySymbol(): string {
  return CURRENCY_SYMBOLS[currentCurrencyCode];
}

function amountLocale(code: SupportedCurrencyCode = currentCurrencyCode): string {
  return code === "COP" ? intlLocale("es") : "nl-NL";
}

/** formatEur for an explicit currency, for text built outside a render (AI inputs). */
export function formatAmountIn(code: SupportedCurrencyCode, amount: number, showSign = false): string {
  // Pesos have no everyday cents: every COP figure is shown whole, so no screen mixes both.
  const decimals = code === "COP" ? 0 : 2;
  const value = decimals === 0 ? Math.round(amount) : amount;
  const numberPart = new Intl.NumberFormat(amountLocale(code), {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(Math.abs(value));

  // Sign goes after the currency symbol, not before it ("€-20,00", not "-€20,00").
  const sign = value < 0 ? "-" : showSign && value > 0 ? "+" : "";
  return `${CURRENCY_SYMBOLS[code]}${sign}${numberPart}`;
}

/** formatEurWhole for an explicit currency. */
export function formatWholeIn(code: SupportedCurrencyCode, amount: number): string {
  const rounded = Math.round(amount);
  const numberPart = new Intl.NumberFormat(amountLocale(code), { maximumFractionDigits: 0 }).format(Math.abs(rounded));
  return `${CURRENCY_SYMBOLS[code]}${rounded < 0 ? "-" : ""}${numberPart}`;
}

export function formatEur(amount: number, showSign = false): string {
  return formatAmountIn(currentCurrencyCode, amount, showSign);
}

/** Whole euros, no cents — "€1.115", "€-40". For budget and plan figures, where cents
 *  are noise (the Plan pages, the budget gauge). */
export function formatEurWhole(amount: number): string {
  return formatWholeIn(currentCurrencyCode, amount);
}

// Same as formatEur, but with a negative sign placed before the currency symbol
// instead of after it ("-€20,00", not "€-20,00") — used by the accounts
// card/page, where balances read more naturally with the sign leading.
export function formatEurSignFirst(amount: number): string {
  return amount < 0 ? `-${formatEur(-amount)}` : formatEur(amount);
}

// Short human label for a category rule's amount condition — exact amount, a range,
// or a one-sided bound. Returns null when the rule has no amount constraint.
export function ruleAmountLabel(rule: { amount?: number | null; amountMin?: number | null; amountMax?: number | null }): string | null {
  if (rule.amountMin != null || rule.amountMax != null) {
    if (rule.amountMin != null && rule.amountMax != null) return `${formatEur(rule.amountMin)}–${formatEur(rule.amountMax)}`;
    if (rule.amountMin != null) return `≥ ${formatEur(rule.amountMin)}`;
    return `≤ ${formatEur(rule.amountMax!)}`;
  }
  if (rule.amount != null) return formatEur(rule.amount);
  return null;
}

// Intl.DateTimeFormat.format() *throws* a RangeError on an Invalid Date — it does not
// render "Invalid Date". An unparseable value in transactions.date (a CSV imported with
// the date mapped to the wrong column) therefore used to take down the whole component
// mid-render, including the transaction detail dialog — which made the offending row
// impossible to open and impossible to delete.
//
// So these three never throw: a value that isn't a real YYYY-MM-DD is shown verbatim.
// The user sees the nonsense that is actually stored, and every control around it keeps
// working — see the Data health panel for cleaning it up.
function formatWith(dateStr: string, options: Intl.DateTimeFormatOptions): string {
  if (!isValidISODate(dateStr)) return dateStr ?? "";
  // Local midnight, not the UTC Date from parseISODateSafe: Intl formats in the local
  // timezone, and a UTC-midnight instant renders as the previous day west of Greenwich.
  return new Intl.DateTimeFormat("en-GB", options).format(new Date(dateStr + "T00:00:00"));
}

export function formatDate(dateStr: string): string {
  return formatWith(dateStr, { day: "numeric", month: "short", year: "numeric" });
}

export function formatMonth(dateStr: string): string {
  return formatWith(dateStr, { month: "long", year: "numeric" });
}

export function formatMonthShort(dateStr: string): string {
  return formatWith(dateStr, { month: "short", year: "numeric" });
}

export function toISODate(excelSerial: number): string {
  // Excel dates are days since 1900-01-01 (with the 1900 leap year bug)
  const d = new Date((excelSerial - 25569) * 86400 * 1000);
  return d.toISOString().split("T")[0];
}

export function ingDateToISO(dateStr: string): string {
  // ING format: YYYYMMDD
  if (dateStr.length !== 8) return dateStr;
  return `${dateStr.slice(0, 4)}-${dateStr.slice(4, 6)}-${dateStr.slice(6, 8)}`;
}

export function ingAmountToNumber(amountStr: string): number {
  // ING uses comma as decimal separator: "1.234,56" -> 1234.56
  return parseFloat(amountStr.replace(/\./g, "").replace(",", "."));
}

// Keys are stored DB values (never rename); only the display labels are English.
export const GROUP_LABELS: Record<string, string> = {
  income: "Income",
  bill: "Bills",
  debt: "Debts",
  subscription: "Subscriptions",
  variable: "Variable expenses",
  savings: "Savings",
};

// Budget types are stored inconsistently across the app: the edit form and the
// recurring seed write Dutch keys (BUDGET_PARTS in lib/budget-parts.ts), while the
// category seed (src/config/categories.ts) writes English ("Needs"/"Commitments"/"Wants"/"Savings").
// Normalize both to the Dutch canonical key so filtering and label lookups work
// regardless of which vocabulary a given row happens to use.
export function normalizeBudgetType(value?: string | null): string {
  switch ((value ?? "").toLowerCase()) {
    case "nodig":
    case "needs":
    case "need":
      return "nodig";
    case "schulden":
    case "commitments":
    case "commitment":
      return "schulden";
    case "willen":
    case "wants":
    case "want":
      return "willen";
    case "sparen":
    case "savings":
    case "saving":
      return "sparen";
    default:
      return value ?? "";
  }
}

export function toMonthly(amount: number | null, frequency: string): number {
  if (!amount) return 0;
  switch (frequency) {
    case "yearly":    return amount / 12;
    case "quarterly": return amount / 3;
    case "semiannual": return amount / 6;
    case "weekly":    return amount * (52 / 12);
    case "four_weekly": return amount * (13 / 12);
    case "every_30_days": return amount * (365.25 / 30) / 12;
    case "daily":     return amount * (365 / 12);
    case "once":      return 0;
    default:       return amount; // monthly
  }
}

// Compact "$5M" style, used for tight spots (stat tiles, calendar cells) where the full
// amount string would wrap or overflow. Same locale as the rest of the money formatting
// (es-CO when the currency is COP), so a tile never mixes "10.5M" with "$10.482.300".
export function formatCompactEur(n: number): string {
  const formatted = new Intl.NumberFormat(amountLocale(), { notation: "compact", maximumFractionDigits: 1 }).format(Math.abs(n));
  return `${n < 0 ? "-" : ""}${currencySymbol()}${formatted}`;
}

/** "NL91INGB0001234821" → "••4821". Hand-kept accounts carry an internal
 *  "CUSTOM-<id>" placeholder that is never shown; both return "" / null for it. */
export function isInternalAccountNumber(accountNumber: string | null | undefined): boolean {
  return typeof accountNumber === "string" && accountNumber.startsWith("CUSTOM-");
}

export function accountNumberSuffix(accountNumber: string | null | undefined): string | null {
  if (!accountNumber || isInternalAccountNumber(accountNumber)) return null;
  const compact = accountNumber.replace(/\s/g, "");
  return compact ? compact.slice(-4) : null;
}

export function maskAccountNumber(accountNumber: string): string {
  const suffix = accountNumberSuffix(accountNumber);
  return suffix ? `••${suffix}` : "";
}

/**
 * The string twin of <Amount>: sign before the symbol with the app's typographic
 * minus ("−$4.200.000", "+$39.000"), whole or with the currency's usual decimals.
 * Use it wherever a formatted amount is interpolated into a sentence or notification.
 */
export function formatSignedEur(
  amount: number,
  opts: { whole?: boolean; sign?: "auto" | "always" | "none" } = {},
): string {
  const { whole = false, sign = "auto" } = opts;
  const formatted = whole ? formatEurWhole(Math.abs(amount)) : formatEur(Math.abs(amount));
  const prefix = sign === "none" ? "" : amount < 0 ? "−" : sign === "always" && amount > 0 ? "+" : "";
  return `${prefix}${formatted}`;
}

/** "30 Jan": a YYYY-MM-DD date in a sentence. */
export function shortDate(date: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).format(new Date(`${date}T00:00:00`));
}
