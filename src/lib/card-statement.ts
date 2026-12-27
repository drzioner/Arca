// Parser for a Bancolombia credit card statement's PDF text, plus the one-to-one
// matcher against transactions already recorded on the same account.
//
// Pure on purpose — no database, only crypto — like src/lib/bank-parsers is for CSVs:
// unit tests, the preview builder and the confirm import all build on this file. The
// input is the text a PDF text extractor returned (see src/lib/pdf-text.ts), one
// statement per file, where every statement page repeats the movements table header.
//
// Layout facts this relies on (checked against a real Bancolombia statement):
//  - Page 1 is a summary: the card's cupo, the payment information and the vigent
//    interest rates, printed as TWO side-by-side blocks that one text line can carry
//    both of ("Cargos + Intereses de mora …  |  + Intereses de mora …"). The movements
//    themselves are only in the "Detalle de movimientos" pages.
//  - Every movements page repeats the header row ("Número de … Movimientos … % Interés
//    … Saldo pendiente") and may open with "Movimientos antes de …" — both ignored.
//  - A movement line reads: [auth number] dd/mm/yyyy description $ amount [n/n]
//    [$ instalment value] [% monthly % annual] [$ pending balance]; every column
//    after the amount is optional. Amounts are Colombian: dots for thousands, comma
//    for cents ("1.234.567,89"), negatives carry a leading minus.
//  - Interest (de mora, corrientes) has NO movement row: it only appears in the page-1
//    blocks, on both sides with the same value, so it is de-duplicated by name and
//    synthesised into its own movement dated at the statement's last movement day
//    (the cut-off).

import crypto from "crypto";
import { roundToCents } from "@/lib/transaction-splits";
import { isValidISODate } from "@/lib/date-valid";
import { parseLocaleAmount, type ParsedRow } from "@/lib/bank-parsers/types";
import { ownMoneyKind, type Household } from "@/lib/own-money";
import { parseCardSummary, type CardStatementSummary } from "@/lib/card-statement-summary";

export type StatementRowKind =
  | "purchase"
  | "fee"
  | "advance"
  | "payment"
  | "interest"
  | "movement"
  | "transfer"
  | "tax";

export interface StatementRow {
  /** "Número de autorización"; absent on some rows. */
  authNumber: string | null;
  /** ISO date. */
  date: string;
  /** The movement text, verbatim from the statement. */
  name: string;
  /** Signed in the app's convention: negative = cargo (money out), positive = abono
   *  (money in) — the statement prints the opposite, so it is flipped at parse. */
  amount: number;
  /** "Número cuotas", e.g. { current: 2, total: 24 }, when printed. */
  instalment: { current: number; total: number } | null;
  /** "Valor cuota/abono", card statements only. */
  instalmentValue?: number | null;
  /** The purchase in its own currency ("VR MONEDA ORIG"), positive. */
  originalAmount?: number | null;
  originalCurrency?: string | null;
  /** Percentages as printed ("9,9999 %" → 9.9999), null when the row has none. */
  monthlyRate: number | null;
  annualRate: number | null;
  /** "Saldo pendiente" when the row unambiguously shows one. */
  pendingBalance: number | null;
  kind: StatementRowKind;
  /** Instalment + rates as a compact string, stored on the imported row's notes. */
  notes: string | null;
  /** Savings statements: the branch (SUCURSAL) and document (DCTO.) columns. */
  branch?: string | null;
  reference?: string | null;
  /** Savings statements: the running balance after this movement (SALDO). */
  balance?: number | null;
  /** Statement-derived merchant/recipient name; `undefined` uses deriveMerchantName. */
  merchantName?: string | null;
  /** True when the statement format itself proved this row is an own-money transfer
   *  (e.g. Nequi recharge from Bancolombia or row to the holder's own name). */
  statementTransfer?: boolean;
}

export interface CardStatement {
  /** Last digits of the card number ("************1234" → "1234"), null when absent. */
  cardDigits: string | null;
  /** Movements in file order; the synthesised interest rows come last. */
  rows: StatementRow[];
  /** First/last movement date across the rows (ISO), null with no rows. */
  from: string | null;
  to: string | null;
  /** "Saldo total a pagar", what is owed at the cut-off; null when not printed. */
  totalToPay: number | null;
  /** The page-1 summary; null when its period, pay-by date or total can't be read. */
  summary: CardStatementSummary | null;
}

// ─── Line shapes ─────────────────────────────────────────────────────────────

const DATE_TOKEN = /^\d{1,2}\/\d{1,2}\/\d{4}$/;
const AUTH_TOKEN = /^\d{4,}$/;
// "9/99" — but not a date, which carries a 4-digit year.
const INSTALMENT_TOKEN = /^(\d{1,3})\/(\d{1,3})$/;
// Colombian amount: dots for thousands, comma for cents ("1.234.567,89", "-999,99").
const AMOUNT_TOKEN = /^-?\d{1,3}(?:\.\d{3})*,\d{2}$/;
// A printed rate value: "9,9999" / "9.9999" / a bare day number inside a description.
const RATE_NUMBER_TOKEN = /^\d{1,2}(?:[.,]\d{1,6})?$/;

function tokensOf(line: string): string[] {
  // The "$" arrives as its own token or glued to the number; drop it either way.
  return line.replace(/\$/g, " ").trim().split(/\s+/).filter(Boolean);
}

function isoFromToken(token: string): string | null {
  const m = token.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return null;
  const iso = `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  // Shape isn't enough — 31/02/2026 splits into a token but isn't a real date.
  return isValidISODate(iso) ? iso : null;
}

function parseAmountToken(token: string): number | null {
  if (!AMOUNT_TOKEN.test(token)) return null;
  return roundToCents(parseFloat(token.replace(/\./g, "").replace(",", ".")));
}

/** A percentage as printed; "9,9999" and "9.9999" both read as 9.9999. */
function parseRateValue(raw: string): number {
  return roundToCents(parseLocaleAmount(raw) * 100) / 100;
}

/** A rate token is real when the "%" is glued to it or the next token over. */
function isRateToken(tokens: string[], i: number): boolean {
  const token = tokens[i];
  if (token.endsWith("%") && RATE_NUMBER_TOKEN.test(token.slice(0, -1))) return true;
  return RATE_NUMBER_TOKEN.test(token) && i + 1 < tokens.length && tokens[i + 1] === "%";
}

/** Instalment and rates as they will be kept on the row's notes, verbatim. */
function buildRowNotes(instalment: StatementRow["instalment"], rateStrings: string[]): string | null {
  const parts: string[] = [];
  if (instalment) parts.push(`Cuota ${instalment.current}/${instalment.total}`);
  if (rateStrings.length >= 1) parts.push(`Interés ${rateStrings[0]} % mensual`);
  if (rateStrings.length >= 2) parts.push(`${rateStrings[1]} % anual`);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** The card of a statement nobody chose an account for yet. */
const STATEMENT_CARD = "STATEMENT";

/**
 * What a row of a card statement is, by the same words as everywhere (own-money.ts):
 * a payment is money into the card through the bank's own channels ("ABONO SUCURSAL
 * VIRTUAL"), so a shop called "PAGO*…" and its refund stay purchases, visible in reports.
 * `household` knows the banks a payment can come from; without it only the bank's
 * vocabulary counts.
 */
export function cardRowKind(name: string, amount: number, account = STATEMENT_CARD, household: Household = { accounts: [] }): StatementRowKind {
  const upper = name.toUpperCase();
  if (/^COMISION\b/.test(upper) || /^CUOTA DE MANEJO\b/.test(upper)) return "fee";
  // The statement is a card's, whatever type its account has here.
  const known = household.accounts.find((a) => a.accountNumber === account);
  const card = { displayName: null, ...known, accountNumber: account, cardType: "creditcard" };
  const accounts = [card, ...household.accounts.filter((a) => a !== known)];
  switch (ownMoneyKind({ account, direction: amount < 0 ? "expense" : "income", description: name }, { ...household, accounts })) {
    case "credit_card_payment":
      return "payment";
    case "cash_advance":
      return "advance";
    case "loan_received":
      return "transfer";
    default:
      return "purchase";
  }
}

/**
 * One movement line, or null for everything else on the page (headers, section
 * markers, footers, the page-1 summary blocks). The columns after the first amount
 * are all optional and come in this order: cuotas, instalment value, rates, pending
 * balance — read as a token walk rather than by column position, because the text
 * extractor collapses the layout's spacing.
 */
function parseRowLine(line: string): StatementRow | null {
  const tokens = tokensOf(line);
  const dateIndex = tokens.findIndex((t) => DATE_TOKEN.test(t));
  if (dateIndex === -1) return null;
  const date = isoFromToken(tokens[dateIndex]);
  if (!date) return null;

  let authNumber: string | null = null;
  if (dateIndex >= 1 && AUTH_TOKEN.test(tokens[dateIndex - 1])) authNumber = tokens[dateIndex - 1];

  let i = dateIndex + 1;
  const descriptionStart = i;
  while (i < tokens.length) {
    if (AMOUNT_TOKEN.test(tokens[i]) || INSTALMENT_TOKEN.test(tokens[i])) break;
    // A bare 1–2 digit number only ends the description when it is a printed rate
    // ("%"), so descriptions like "PAGO NOMINA 15" stay whole.
    if (isRateToken(tokens, i)) break;
    i++;
  }
  const name = tokens.slice(descriptionStart, i).join(" ");

  // The movement's own amount is the first amount after the description.
  if (i >= tokens.length || !AMOUNT_TOKEN.test(tokens[i])) return null;
  const amount = parseAmountToken(tokens[i]);
  if (amount == null) return null;
  i++;

  let instalment: StatementRow["instalment"] = null;
  if (i < tokens.length && INSTALMENT_TOKEN.test(tokens[i])) {
    const m = tokens[i].match(INSTALMENT_TOKEN)!;
    instalment = { current: Number(m[1]), total: Number(m[2]) };
    i++;
  }

  // After that: amounts (instalment value, pending balance) and rates, in order.
  const restAmounts: number[] = [];
  const rates: string[] = [];
  let amountsBeforeRates = 0;
  let seenRate = false;
  while (i < tokens.length) {
    if (isRateToken(tokens, i)) {
      const token = tokens[i];
      if (token.endsWith("%")) rates.push(token.slice(0, -1));
      else rates.push(token);
      seenRate = true;
      i += token.endsWith("%") ? 1 : 2;
      continue;
    }
    const value = parseAmountToken(tokens[i]);
    if (value == null) return null;
    if (!seenRate) amountsBeforeRates++;
    restAmounts.push(value);
    i++;
  }

  // Rates print as a mensual/anual pair. The amounts before them are the instalment
  // value (the movement's own amount often repeats there), the pending balance is
  // the amount after them; without rates the first trailing amount is the repeated
  // cuota/abono value and the second, when printed, is the balance.
  let monthlyRate: number | null = null;
  let annualRate: number | null = null;
  if (rates.length >= 1) monthlyRate = parseRateValue(rates[0]);
  if (rates.length >= 2) annualRate = parseRateValue(rates[1]);

  const pendingBalance =
    rates.length > 0 ? (restAmounts[amountsBeforeRates] ?? null) : (restAmounts[1] ?? null);

  return {
    authNumber,
    date,
    name,
    // The statement prints cargos positive and abonos negative; the app's convention
    // is the opposite (money out is negative), so the sign flips here once.
    amount: -amount,
    instalment,
    instalmentValue: rates.length > 0 ? (amountsBeforeRates > 0 ? restAmounts[0] : null) : (restAmounts[0] ?? null),
    monthlyRate,
    annualRate,
    pendingBalance,
    kind: cardRowKind(name, -amount),
    notes: buildRowNotes(instalment, rates),
  };
}

// Follows its purchase's row, even across a page break.
/** Country codes whose purchases are billed in US dollars (the US and dollarised ones). */
const DOLLAR_COUNTRIES = new Set(["US", "USA", "PA", "EC", "SV", "PR"]);
const ORIGINAL_CURRENCY_LINE = /VR\s+MONEDA\s+ORIG\s+(\d[\d.,]*)\s*([A-Z]{2,3})\b/i;

/** Attach "VR MONEDA ORIG 9,99 USD" to the row before it; false for any other line. */
function readOriginalCurrency(line: string, row: StatementRow | undefined): boolean {
  const m = line.match(ORIGINAL_CURRENCY_LINE);
  if (!m) return false;
  const amount = parseLocaleAmount(m[1]);
  if (row && amount > 0) {
    row.originalAmount = amount;
    // Bancolombia prints the merchant's country, not a currency. Countries charged in
    // dollars map to USD so a USD alert matches; any other code is kept as printed.
    const code = m[2].toUpperCase();
    row.originalCurrency = DOLLAR_COUNTRIES.has(code) ? "USD" : code;
  }
  return true;
}

/** Interest lines from the page-1 blocks: "+ Intereses de mora $ 9,99". */
const INTEREST_LINE = /\+\s*Intereses\s+(de\s+mora|corrientes)\b/gi;
const AMOUNT_AFTER = /^[\s$:+-]*(-?\d{1,3}(?:\.\d{3})*,\d{2})/;

/**
 * The interest movements, synthesised from the summary blocks. Both page-1 blocks
 * print each figure (same name, same value), so they are de-duplicated by name —
 * the first occurrence wins.
 */
function parseInterestRows(lines: string[]): StatementRow[] {
  const byName = new Map<string, number>();
  for (const line of lines) {
    for (const match of line.matchAll(INTEREST_LINE)) {
      const label = match[1].toLowerCase().replace(/\s+/g, " ");
      if (byName.has(label)) continue;
      const rest = line.slice(match.index + match[0].length);
      const amount = rest.match(AMOUNT_AFTER)?.[1];
      const value = amount != null ? parseAmountToken(amount) : null;
      // A printed zero ("Intereses de mora $ 0,00") is not a charge.
      if (value != null && value > 0) byName.set(label, value);
    }
  }
  if (byName.size === 0) return [];
  return [...byName].map(([label, value]) => ({
    authNumber: null,
    date: "", // filled in by parseCardStatement with the cut-off date
    name: `Intereses ${label}`,
    // Interest is a charge on the card: money out, negative in the app's convention.
    amount: -value,
    instalment: null,
    monthlyRate: null,
    annualRate: null,
    pendingBalance: null,
    kind: "interest" as const,
    notes: null,
  }));
}

/** Names a printed interest row ("INTERESES CORRIENTES", "INTERÉS DE MORA"). */
function isInterestLine(name: string): boolean {
  return /inter[eé]s/i.test(name.normalize("NFD").replace(/\p{Diacritic}/gu, ""));
}

/** A Bancolombia card statement? The movements header plus a few readable rows. */
export function isCardStatementText(text: string): boolean {
  const lines = text.split(/\r?\n/);
  // The column header spans two printed lines in the bank's PDF, so the two words are
  // looked for in the document, not on one line.
  const hasHeader = lines.some((l) => /movimientos/i.test(l)) && lines.some((l) => /inter[eé]s/i.test(l));
  if (!hasHeader) return false;
  let rows = 0;
  for (const line of lines) {
    if (parseRowLine(line)) {
      rows++;
      if (rows >= 3) return true;
    }
  }
  return false;
}

/** "Tarjeta No. ************1234" (or its masked rendering) → "1234". */
function parseCardDigits(lines: string[]): string | null {
  for (const line of lines) {
    const m = line.match(/\*{3,}\s*(\d{3,4})/);
    if (m) return m[1];
  }
  return null;
}

/** The first "Saldo total a pagar: 1.234,56" (the pesos one, printed on page 1). */
function parseTotalToPay(lines: string[]): number | null {
  for (const line of lines) {
    const printed = line.match(/Saldo total a pagar:?\s*\$?\s*(-?\d{1,3}(?:\.\d{3})*,\d{2})/i);
    if (printed) return parseAmountToken(printed[1]);
  }
  return null;
}

/**
 * Parse an extracted statement's text. Returns null when it does not carry a
 * movements section — callers check isCardStatementText first for a clean error.
 */
export function parseCardStatement(text: string): CardStatement | null {
  const lines = text.split(/\r?\n/);
  const rows: StatementRow[] = [];
  for (const line of lines) {
    if (readOriginalCurrency(line, rows.at(-1))) continue;
    const row = parseRowLine(line);
    if (row) rows.push(row);
  }
  if (rows.length === 0) return null;

  // Interest is not a movement row; date it at the statement's cut-off (the last
  // movement day) and file it right after the movements. The summary prints interest
  // that the movements table also lists ("INTERESES CORRIENTES", same amount): only
  // add a summary charge the table doesn't already carry, so it is never counted twice.
  const cutOff = rows.reduce((max, row) => (row.date > max ? row.date : max), rows[0].date);
  const tableInterestAmounts = new Set(
    rows.filter((row) => isInterestLine(row.name)).map((row) => Math.abs(row.amount).toFixed(2)),
  );
  const interest = parseInterestRows(lines)
    .filter((row) => Math.abs(row.amount) > 0 && !tableInterestAmounts.has(Math.abs(row.amount).toFixed(2)))
    .map((row) => ({ ...row, date: cutOff }));

  const all = [...rows, ...interest];
  const from = all.reduce((min, row) => (row.date < min ? row.date : min), all[0].date);
  const to = all.reduce((max, row) => (row.date > max ? row.date : max), all[0].date);
  return { cardDigits: parseCardDigits(lines), rows: all, from, to, totalToPay: parseTotalToPay(lines), summary: parseCardSummary(lines) };
}

// ─── Import rows ─────────────────────────────────────────────────────────────

export interface StatementParsedRow {
  parsed: ParsedRow;
  kind: StatementRowKind;
  notes: string | null;
  /** True when the statement format itself proved this row is an own-money transfer. */
  statementTransfer?: boolean;
}

/**
 * Statement rows → import rows for one account. The hash is stable per re-import and
 * count-aware: two equal purchases on one day differ only by their occurrence index,
 * so both insert instead of colliding on the unique import_hash.
 */
export function buildStatementParsedRows(rows: StatementRow[], accountNumber: string): StatementParsedRow[] {
  const occurrences = new Map<string, number>();
  return rows.map((row) => {
    const key = `${row.date}|${row.name}|${row.amount.toFixed(2)}|${row.authNumber ?? ""}`;
    const occurrence = occurrences.get(key) ?? 0;
    occurrences.set(key, occurrence + 1);
    const hash = crypto
      .createHash("sha256")
      .update(`${key}|#${occurrence}`)
      .digest("hex")
      .slice(0, 32);
    return {
      parsed: {
        date: row.date,
        name: row.name,
        account: accountNumber,
        counterAccount: "",
        code: "",
        direction: row.amount < 0 ? "expense" : "income", // sign already flipped to the app's convention
        amount: Math.abs(row.amount),
        type: "",
        description: row.name,
        hash,
        reportedBalance: row.balance ?? null,
        originalAmount: row.originalAmount ?? null,
        originalCurrency: row.originalCurrency ?? null,
        ...(row.merchantName !== undefined ? { merchantName: row.merchantName } : {}),
      },
      kind: row.kind,
      notes: row.notes,
      ...(row.statementTransfer ? { statementTransfer: true } : {}),
    };
  });
}

// ─── Matching ────────────────────────────────────────────────────────────────

/** A transaction already recorded, possibly on the same account or linked to a payslip. */
export interface StatementMatchCandidate {
  id: number;
  date: string;
  direction: "income" | "expense";
  /** Positive, as stored. */
  amount: number;
  /** Payslip-registered salary: match inside its own period window instead of ±2 days. */
  dateFrom?: string;
  dateTo?: string;
  /** Payslip-registered salary: one currency unit tolerance instead of exact cents. */
  amountTolerance?: number;
  /** The recorded row's description, for the foreign-currency pass below. */
  name?: string;
  /** Set only on a row recorded from a foreign-currency alert (lib/fx-trm.ts): its COP
   *  amount is an estimate at that day's TRM, so a statement row may differ slightly. */
  originalCurrency?: string | null;
  originalAmount?: number | null;
}

/** The same money in the purchase's own currency; null when either side has none. */
function sameOriginal(
  row: { originalAmount?: number | null; originalCurrency?: string | null },
  other: { originalAmount?: number | null; originalCurrency?: string | null },
): boolean | null {
  if (row.originalAmount == null || other.originalAmount == null) return null;
  return row.originalCurrency === other.originalCurrency && Math.abs(row.originalAmount - other.originalAmount) < 0.005;
}

/** Words of a shop name for the FX rules: accents and punctuation gone, so
 *  "AMAZON.COM" and "Amazon" stand a chance of meeting. */
function fxNameWords(name: string | undefined): string[] {
  return (name ?? "")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** Every word of the shorter name is a word of the other one, or a prefix of 4+
 *  characters of it (statements truncate names) — never a substring inside a word. */
export function fxNamesMatch(a: string | undefined, b: string | undefined): boolean {
  const first = fxNameWords(a);
  const second = fxNameWords(b);
  const [short, long] = first.length <= second.length ? [first, second] : [second, first];
  if (!short.some((word) => word.length >= 3)) return false;
  return short.every((word) =>
    long.some((other) => word === other || (Math.min(word.length, other.length) >= 4 && (word.startsWith(other) || other.startsWith(word)))),
  );
}

/** How far apart a converted amount and the bank's own may be. */
export const FX_AMOUNT_TOLERANCE = 0.05;

export function dayDiff(a: string, b: string): number | null {
  const da = Date.parse(`${a}T12:00:00Z`);
  const db = Date.parse(`${b}T12:00:00Z`);
  if (Number.isNaN(da) || Number.isNaN(db)) return null;
  return Math.round((da - db) / 86_400_000);
}

/**
 * One-to-one matching of statement rows onto recorded transactions: the same signed
 * amount and a date within `toleranceDays` (2). Count-aware — two equal purchases
 * stay two, each row claims its own candidate — and deterministic: closest date
 * first, ties to the earliest date then the lowest id. Returns row index → id.
 */
export function matchStatementRows(
  rows: ReadonlyArray<{ date: string; amount: number; name?: string; originalAmount?: number | null; originalCurrency?: string | null }>,
  candidates: readonly StatementMatchCandidate[],
  toleranceDays = 2,
): Map<number, number> {
  const claimed = new Set<number>();
  const matches = new Map<number, number>();
  // First, the same amount in the original currency: the strongest evidence there is,
  // whatever each side estimated or printed in pesos.
  const original: { rowIndex: number; candidate: number; id: number; named: number; dateDiff: number }[] = [];
  for (const [rowIndex, row] of rows.entries()) {
    for (const [candidateIndex, candidate] of candidates.entries()) {
      if (!sameOriginal(row, candidate) || (candidate.direction === "income") !== (row.amount > 0)) continue;
      const diff = dayDiff(row.date, candidate.date);
      if (diff == null || Math.abs(diff) > toleranceDays) continue;
      original.push({ rowIndex, candidate: candidateIndex, id: candidate.id, named: fxNamesMatch(row.name, candidate.name) ? 0 : 1, dateDiff: Math.abs(diff) });
    }
  }
  original.sort((a, b) => a.named - b.named || a.dateDiff - b.dateDiff || a.id - b.id || a.rowIndex - b.rowIndex);
  for (const pair of original) {
    if (matches.has(pair.rowIndex) || claimed.has(pair.candidate)) continue;
    claimed.add(pair.candidate);
    matches.set(pair.rowIndex, pair.id);
  }

  const exactPass = () => {
  for (const [rowIndex, row] of rows.entries()) {
    if (matches.has(rowIndex)) continue;
    // Closest date wins; ties go to the earliest candidate date, then the lowest id.
    let best: { candidate: number; id: number; diff: number } | null = null;
    for (const [candidateIndex, candidate] of candidates.entries()) {
      // A converted amount is an estimate: an equal one is a coincidence, so those
      // rows are left to the FX pass, which also asks for the name.
      if (claimed.has(candidateIndex) || candidate.originalCurrency) continue;
      const signed = candidate.direction === "income" ? candidate.amount : -candidate.amount;
      const allowedAmount = candidate.amountTolerance ?? 0.005;
      if (Math.abs(signed - row.amount) > allowedAmount + 1e-9) continue;
      const diff = dayDiff(row.date, candidate.date);
      if (diff == null) continue;
      if (candidate.dateFrom != null || candidate.dateTo != null) {
        if ((candidate.dateFrom != null && row.date < candidate.dateFrom) || (candidate.dateTo != null && row.date > candidate.dateTo)) {
          continue;
        }
      } else if (Math.abs(diff) > toleranceDays) {
        continue;
      }
      const absDiff = Math.abs(diff);
      if (
        !best ||
        absDiff < best.diff ||
        (absDiff === best.diff && candidate.id < best.id)
      ) {
        best = { candidate: candidateIndex, id: candidate.id, diff: absDiff };
      }
    }
    if (best) {
      claimed.add(best.candidate);
      matches.set(rowIndex, best.id);
    }
  }
  };
  exactPass();

  // Second pass, only for rows recorded from a foreign-currency alert: their COP
  // amount was estimated at that day's TRM, while the statement carries the bank's
  // own COP amount, slightly different. Name and date within 5 % of the amount. All
  // valid pairs are collected first and assigned closest first, so an earlier row
  // never takes the candidate a later one fits better.
  const pairs: { rowIndex: number; candidate: number; id: number; relDiff: number; dateDiff: number }[] = [];
  for (const [rowIndex, row] of rows.entries()) {
    if (matches.has(rowIndex)) continue;
    for (const [candidateIndex, candidate] of candidates.entries()) {
      if (claimed.has(candidateIndex) || !candidate.originalCurrency) continue;
      if (!fxNamesMatch(row.name, candidate.name) || sameOriginal(row, candidate) === false) continue;
      const signed = candidate.direction === "income" ? candidate.amount : -candidate.amount;
      const scale = Math.max(Math.abs(row.amount), Math.abs(signed), 1);
      const relDiff = Math.abs(signed - row.amount) / scale;
      if (relDiff > FX_AMOUNT_TOLERANCE) continue;
      const diff = dayDiff(row.date, candidate.date);
      if (diff == null || Math.abs(diff) > toleranceDays) continue;
      pairs.push({ rowIndex, candidate: candidateIndex, id: candidate.id, relDiff, dateDiff: Math.abs(diff) });
    }
  }
  pairs.sort((a, b) => a.relDiff - b.relDiff || a.dateDiff - b.dateDiff || a.id - b.id || a.rowIndex - b.rowIndex);
  for (const pair of pairs) {
    if (matches.has(pair.rowIndex) || claimed.has(pair.candidate)) continue;
    claimed.add(pair.candidate);
    matches.set(pair.rowIndex, pair.id);
  }
  return matches;
}
