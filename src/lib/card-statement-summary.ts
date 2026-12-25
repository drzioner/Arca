// The page-1 summary of a Bancolombia card statement: the billed period, what to pay and
// by when, and the credit limit. Pure, like card-statement.ts, which calls it.
//
// The PDF text repeats bold figures two or three times on one line ("$ 1,00$ 1,00"), so
// the first occurrence is read. The labels print on the line above their values.

import { isValidISODate } from "@/lib/date-valid";

export interface CardStatementSummary {
  periodFrom: string | null;
  /** End of the billed period. */
  cutDate: string;
  payByDate: string;
  totalPayment: number;
  minimumPayment: number | null;
  creditLimit: number | null;
  available: number | null;
}

const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const AMOUNT = String.raw`\$\s*(-?\d{1,3}(?:\.\d{3})*,\d{2})`;
// "05 nov - 04 dic. 2026 $ 1.234,00": the total payment follows the period.
const PERIOD_LINE = new RegExp(String.raw`(\d{1,2})\s+([a-z]{3,})\.?(?:\s+(\d{4}))?\s*-\s*(\d{1,2})\s+([a-z]{3,})\.?\s+(\d{4}).*?${AMOUNT}`, "i");
// "dic. 16, 2026 … $ 99,00": the minimum payment follows the pay-by date.
const PAY_BY_LINE = new RegExp(String.raw`\b([a-z]{3,})\.?\s+(\d{1,2}),\s*(\d{4}).*?${AMOUNT}`, "i");
const PAY_BY_LABEL = /(?:Fecha l[ií]mite de pago|Pagar antes de):?\s*(\d{1,2})\s+([a-z]{3,})\.?\s+(\d{4})/i;
const TOTAL_LABEL = new RegExp(String.raw`(?:Saldo total a pagar|Pago total):?\s*${AMOUNT}`, "i");

function money(raw: string): number {
  return Number(raw.replace(/\./g, "").replace(",", "."));
}

function iso(year: number, monthWord: string, day: string): string | null {
  const month = MONTHS.indexOf(monthWord.slice(0, 3).toLowerCase()) + 1;
  if (month === 0) return null;
  const date = `${year}-${String(month).padStart(2, "0")}-${day.padStart(2, "0")}`;
  return isValidISODate(date) ? date : null;
}

function first<T>(lines: string[], read: (line: string) => T | null): T | null {
  for (const line of lines) {
    const value = read(line);
    if (value != null) return value;
  }
  return null;
}

/** Null unless the period, the pay-by date and the total payment can all be read. */
export function parseCardSummary(lines: string[]): CardStatementSummary | null {
  // A dollar statement's figures are not pesos; only the peso one is kept.
  if (lines.some((l) => /Moneda:.*D[OÓ]LAR/i.test(l))) return null;

  const period = first(lines, (line) => {
    const m = line.match(PERIOD_LINE);
    if (!m) return null;
    const [, fromDay, fromMonth, fromYear, toDay, toMonth, toYear, total] = m;
    const cutDate = iso(Number(toYear), toMonth, toDay);
    if (!cutDate) return null;
    let periodFrom = iso(Number(fromYear ?? toYear), fromMonth, fromDay);
    // "15 dic - 14 ene. 2027": the start is in the year before.
    if (periodFrom && !fromYear && periodFrom > cutDate) periodFrom = iso(Number(toYear) - 1, fromMonth, fromDay);
    return { periodFrom, cutDate, total: money(total) };
  });
  const payBy = first(lines, (line) => {
    const m = line.match(PAY_BY_LINE);
    const date = m ? iso(Number(m[3]), m[1], m[2]) : null;
    return date ? { date, minimum: money(m![4]) } : null;
  });
  const payByDate = payBy?.date ?? first(lines, (line) => {
    const m = line.match(PAY_BY_LABEL);
    return m ? iso(Number(m[3]), m[2], m[1]) : null;
  });
  const totalPayment = period?.total ?? first(lines, (line) => {
    const m = line.match(TOTAL_LABEL);
    return m ? money(m[1]) : null;
  });
  if (!period || !payByDate || totalPayment == null) return null;

  const labelled = (label: string) => first(lines, (line) => {
    const m = line.match(new RegExp(String.raw`${label}:\s*${AMOUNT}`, "i"));
    return m ? money(m[1]) : null;
  });
  return {
    periodFrom: period.periodFrom,
    cutDate: period.cutDate,
    payByDate,
    totalPayment,
    minimumPayment: payBy?.minimum ?? null,
    creditLimit: labelled("Cupo total"),
    available: labelled("Disponible"),
  };
}
