// Parser for Nequi (Colombia) monthly "Extracto de depósito de bajo monto" PDF text.
// Pure (no database) and returns a SavingsStatement so it reuses the entire existing
// statement preview, batch review, originals archive, transfer pairing, reported balance
// and activity-undo flow without any parallel path.
//
// Layout facts:
//  - Header prints "NEQUI S.A. Compañía de Financiamiento", the account holder's name,
//    email, "Número de depósito de bajo monto: 3000000000", and the period
//    "Estado de depósito de bajo monto para el período de: yyyy/mm/dd a yyyy/mm/dd".
//  - Summary prints two columns per line: Saldo anterior, Total abonos, Total cargos,
//    Saldo actual on the left; Saldo promedio, Cuentas por cobrar, Valor de intereses
//    pagados, Retefuente on the right.
//  - Movements sit under "Fecha del movimiento | Descripción | Valor | Saldo" with
//    dd/mm/yyyy dates and US-formatted amounts (negatives as "$-1,234.00"). Later pages
//    repeat the header with different column spacing, and descriptions may wrap.
//  - Row order (oldest-first vs newest-first) is derived from the running balances and
//    always normalised to oldest-first before reconciliation and hashing.

import { roundToCents } from "@/lib/transaction-splits";
import { isWalletRechargeFromBank } from "@/lib/own-money";
import type { StatementRow, StatementRowKind } from "@/lib/card-statement";
import {
  finishSavingsStatement,
  parseHeaderDate,
  parseUsAmount,
  type SavingsStatement,
  type SavingsSummary,
  type SavingsWarning,
} from "@/lib/savings-statement";

const EMPTY_SUMMARY: SavingsSummary = {
  openingBalance: null,
  totalCredits: null,
  totalDebits: null,
  closingBalance: null,
};

/** appSettings key prefix remembering a Nequi account's printed holder name. */
export const NEQUI_HOLDER_SETTING_PREFIX = "nequi_holder_name:";

const moneyEqual = (a: number, b: number) => Math.abs(roundToCents(a) - roundToCents(b)) < 0.005;

function fold(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase();
}

function normalizeName(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .trim();
}

function titleCaseWord(word: string): string {
  const lower = word.toLowerCase();
  const idx = lower.search(/[a-z\u00c0-\u024f]/);
  return idx < 0 ? lower : lower.slice(0, idx) + lower[idx].toUpperCase() + lower.slice(idx + 1);
}

function titleCaseName(value: string): string {
  return value
    .trim()
    .replace(/\s+/g, " ")
    .split(" ")
    .filter(Boolean)
    .map(titleCaseWord)
    .join(" ");
}

const AMOUNT_PATTERN =
  "(?:(?:US)?\\$\\s*[-+]?(?:\\d{1,3}(?:,\\d{3})*|\\d+)(?:\\.\\d{1,2})?|[-+]?(?:US)?\\$(?:\\d{1,3}(?:,\\d{3})*|\\d+)(?:\\.\\d{1,2})?|[-+]?(?:\\d{1,3}(?:,\\d{3})*|\\d+)\\.\\d{2})";
const TRAILING_TWO_AMOUNTS = new RegExp(`^(.*?)\\s+(${AMOUNT_PATTERN})\\s+(${AMOUNT_PATTERN})\\s*$`);
const ONLY_TWO_AMOUNTS = new RegExp(`^(${AMOUNT_PATTERN})\\s+(${AMOUNT_PATTERN})\\s*$`);
const DATE_START = /^(\d{1,2}\/\d{1,2}\/\d{4})(?:\s+(.*))?$/;

const BOILERPLATE_PATTERNS = [
  /^RESUMEN\b/,
  /^EXTRACTO DE DEPOSITO\b/,
  /^ESTADO DE DEPOSITO\b/,
  /^NUMERO DE DEPOSITO\b/,
  /^NEQUI\b/,
  /^SALDO ANTERIOR\b/,
  /^SALDO PROMEDIO\b/,
  /^TOTAL ABONOS\b/,
  /^TOTAL CARGOS\b/,
  /^SALDO ACTUAL\b/,
  /^CUENTAS POR COBRAR\b/,
  /^VALOR DE INTERESES\b/,
  /^RETEFUENTE\b/,
  /^PAGINA\b/,
  /^PAGE\b/,
  /^FIN (?:DEL |DE )?(?:ESTADO|EXTRACTO)\b/,
  /^VIGILADO\b/,
  /^SUPERINTENDENCIA\b/,
  /^DEFENSOR DEL CONSUMIDOR\b/,
  /^NIT\b/,
  /^SI TIENES\b/,
  /^RECUERDA\b/,
  /^ESTE DOCUMENTO\b/,
  /^ESTOS SON\b/,
  /^WWW\./,
  /^HTTPS?:/,
  /^\d+\s*(?:DE|\/)\s*\d+$/,
];

function isBoilerplateLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (trimmed.includes("@")) return true;
  const upper = fold(trimmed);
  return BOILERPLATE_PATTERNS.some((pattern) => pattern.test(upper));
}

function isMovementsHeader(line: string): boolean {
  const upper = fold(line);
  return upper.includes("FECHA") && upper.includes("DESCRIPCION") && upper.includes("VALOR") && upper.includes("SALDO");
}

function readSummaryValue(line: string, label: string): number | null {
  const pattern = new RegExp(`${label}\\s*:?\\s*(${AMOUNT_PATTERN}|\\([^)]+\\))`, "i");
  const match = line.match(pattern);
  return match ? parseUsAmount(match[1]) : null;
}

/** Whether the extracted text looks like a Nequi monthly deposit statement. */
export function isNequiStatementText(text: string): boolean {
  const upper = fold(text);
  const hasNequi = upper.includes("NEQUI");
  const hasDeposit = upper.includes("DEPOSITO DE BAJO MONTO");
  const hasHeader = text.split(/\r?\n/).some(isMovementsHeader);
  const hasPeriod = /PERIODO DE\s*:?\s*\d{4}[/-]\d{1,2}[/-]\d{1,2}/.test(upper);
  return hasNequi && (hasDeposit || hasHeader) && (hasHeader || hasPeriod);
}

/** True when a description is a recharge from the household's Bancolombia account. */
export function isBancolombiaRecharge(description: string, amount: number): boolean {
  if (amount <= 0) return false;
  return /^RECARGA\s+DESDE\s+BANCOLOMBIA\b/.test(fold(description));
}

/**
 * True when a row names the statement's account holder (a move to/from another own
 * account). Requires the full printed name with at least two words so a first-name
 * collision like "Para Carlos" is never mistaken for an own-account transfer.
 */
export function isNequiHolderTransfer(description: string, holderName: string | null | undefined): boolean {
  if (!holderName) return false;
  const holder = normalizeName(holderName);
  const holderWords = holder.split(" ").filter(Boolean);
  if (holderWords.length < 2) return false;

  const upper = fold(description);
  // Charges, refunds, purchases and QR merchant payments are never own-account moves.
  if (/\b(?:INTERES|INTERESES|COMISION|SEGURO|IMPUESTO|4\s*X\s*1000|GMF|GRAVAMEN|REVERSO|REVERSION|DEVOLUCION|REEMBOLSO|COMPRA|PAGO\s+EN\s+QR)\b/.test(upper)) {
    return false;
  }

  const candidate = upper
    .replace(/^(?:PARA|DE|RECIBISTE\s+DE|ENVIADO\s+A|ENVIO\s+CON\s+BRE-?B(?:\s+A)?|ENVIO\s+A|TRANSFERENCIA\s+(?:A|DE|DESDE))\s*:?\s*/i, "")
    .trim();
  if (!candidate) return false;
  return normalizeName(candidate) === holder;
}

const normalizeAccountKey = (value: string | null | undefined) => value?.replace(/\s+/g, "").trim().toUpperCase() ?? "";

/** True when a row belongs to an account with a remembered Nequi holder name and names that holder. */
export function isNequiHolderRow(
  row: { account: string | null | undefined; description: string | null | undefined; rawDescription?: string | null },
  holderNames: ReadonlyMap<string, string>,
): boolean {
  const holder = holderNames.get(normalizeAccountKey(row.account));
  if (!holder) return false;
  return (
    isNequiHolderTransfer(row.description ?? "", holder) ||
    (!!row.rawDescription && isNequiHolderTransfer(row.rawDescription, holder))
  );
}

/**
 * True when a row is a wallet recharge from a bank or names its account holder:
 * learning, rules, automatic merchant assignment and recurring income linking must
 * never copy one row's decision onto another row with the same wording.
 */
export function isPendingOwnMoneyRow(
  row: { direction: string; account: string | null | undefined; description: string | null | undefined; rawDescription?: string | null },
  holderNames: ReadonlyMap<string, string>,
): boolean {
  if (
    isWalletRechargeFromBank({
      direction: row.direction,
      account: row.account ?? null,
      description: row.description ?? null,
      rawDescription: row.rawDescription ?? null,
    })
  ) {
    return true;
  }
  return isNequiHolderRow(row, holderNames);
}

/**
 * Clean merchant/recipient name for a Nequi movement so category and "For" tag choices
 * are made once per person/shop and remembered. Returns null for empty QR payees,
 * cash withdrawals, own-money transfers, interest and tax rows.
 */
export function nequiRecipientName(description: string): string | null {
  const trimmed = description.replace(/\s+/g, " ").trim();
  if (!trimmed) return null;
  const upper = fold(trimmed);

  // Cash withdrawals follow Arca's existing behaviour (ordinary expense, no shop profile).
  if (/^RETIRO\s+(?:EN\s+)?CAJERO\b/.test(upper)) return null;

  const stripPrefix = (pattern: RegExp): string | null | undefined => {
    const match = trimmed.match(pattern);
    if (!match) return undefined;
    const rest = (match[1] ?? "").replace(/^[\s:.-]+|[\s:.-]+$/g, "").trim();
    return rest || null;
  };

  const prefixes = [
    /^pago\s+en\s+qr(?:\s+bre-?b)?\s*:?\s*(.*)$/i,
    /^pago\s+qr(?:\s+bre-?b)?\s*:?\s*(.*)$/i,
    /^env[ií]o\s+con\s+bre-?b(?:\s+a)?\s*:?\s*(.*)$/i,
    /^compra(?:\s+en)?\s*:?\s*(.*)$/i,
    /^pago\s+(?:de|del|a|al)\s+(.*)$/i,
    /^para\s+(.*)$/i,
    /^de\s+(.*)$/i,
  ];
  let extracted: string | null | undefined;
  for (const pattern of prefixes) {
    const result = stripPrefix(pattern);
    if (result !== undefined) {
      extracted = result;
      break;
    }
  }

  if (extracted === null) return null;
  const raw = extracted !== undefined ? extracted : trimmed.replace(/^[\s:.-]+|[\s:.-]+$/g, "").trim();
  if (!raw || !/[a-zA-Z\u00c0-\u024f]/.test(raw)) return null;
  return titleCaseName(raw);
}

function classifyNequiRow(
  description: string,
  amount: number,
  holderName: string | null,
): { kind: StatementRowKind; merchantName: string | null; statementTransfer: boolean } {
  const upper = fold(description);
  if (/IMPTO\s+GOBIERNO|4\s*X\s*1000|GRAVAMEN|\bGMF\b/.test(upper)) {
    return { kind: "tax", merchantName: null, statementTransfer: false };
  }
  if (amount > 0 && /\bINTERES(?:ES)?\b/.test(upper) && !/\b(?:COMISION|SEGURO|RETEFUENTE)\b/.test(upper)) {
    return { kind: "interest", merchantName: null, statementTransfer: false };
  }
  // Neither a Bancolombia recharge nor a row named like the account holder is assumed
  // to be own money on text alone: leave it as a plain movement (no fake merchant) so
  // transfer-pairs.ts pairs it only when a matching leg exists (±1 day, 1-to-1) and
  // otherwise leaves it flagged for the user to decide.
  if (isBancolombiaRecharge(description, amount) || isNequiHolderTransfer(description, holderName)) {
    return { kind: "movement", merchantName: null, statementTransfer: false };
  }
  return { kind: "movement", merchantName: nequiRecipientName(description), statementTransfer: false };
}

/**
 * Derive whether the statement prints movements oldest-first or newest-first from the
 * running balances (with opening/closing balance and dates as tie-breakers), and return
 * them oldest-first.
 */
function normalizeRowOrder(rows: StatementRow[], summary: SavingsSummary): StatementRow[] {
  if (rows.length <= 1) return rows;

  let forwardScore = 0;
  let reverseScore = 0;

  for (let i = 1; i < rows.length; i++) {
    const prev = rows[i - 1];
    const curr = rows[i];
    if (prev.balance != null && curr.balance != null) {
      if (moneyEqual(prev.balance + curr.amount, curr.balance)) forwardScore += 2;
      if (moneyEqual(curr.balance + prev.amount, prev.balance)) reverseScore += 2;
    }
  }

  const first = rows[0];
  const last = rows[rows.length - 1];
  if (summary.openingBalance != null) {
    if (first.balance != null && moneyEqual(summary.openingBalance + first.amount, first.balance)) forwardScore += 1;
    if (last.balance != null && moneyEqual(summary.openingBalance + last.amount, last.balance)) reverseScore += 1;
  }
  if (summary.closingBalance != null) {
    if (last.balance != null && moneyEqual(last.balance, summary.closingBalance)) forwardScore += 1;
    if (first.balance != null && moneyEqual(first.balance, summary.closingBalance)) reverseScore += 1;
  }

  if (reverseScore > forwardScore) return [...rows].reverse();
  if (forwardScore > reverseScore) return rows;
  if (first.date > last.date) return [...rows].reverse();
  return rows;
}

function extractHolderName(lines: string[]): string | null {
  let sawNequi = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const upper = fold(line);
    if (upper.includes("NEQUI")) {
      sawNequi = true;
      continue;
    }
    if (!sawNequi) continue;
    if (upper.includes("DEPOSITO DE BAJO MONTO") || upper.includes("ESTADO DE DEPOSITO") || upper.includes("EXTRACTO DE DEPOSITO")) {
      continue;
    }
    if (line.includes("@") || upper.startsWith("NUMERO DE") || upper.startsWith("RESUMEN") || isMovementsHeader(line)) {
      return null;
    }
    if (/[A-Z]/.test(upper) && !/\d{4}[/-]\d{1,2}[/-]\d{1,2}/.test(line)) {
      return line.replace(/\s+/g, " ").trim();
    }
  }
  return null;
}

function parseNequiRowValues(rawLine: string): { description: string; amount: number; balance: number } | null {
  const onlyAmounts = rawLine.match(ONLY_TWO_AMOUNTS);
  if (onlyAmounts) {
    const amount = parseUsAmount(onlyAmounts[1]);
    const balance = parseUsAmount(onlyAmounts[2]);
    if (amount != null && balance != null) return { description: "", amount, balance };
  }
  const match = rawLine.match(TRAILING_TWO_AMOUNTS);
  if (!match) return null;
  const amount = parseUsAmount(match[2]);
  const balance = parseUsAmount(match[3]);
  if (amount == null || balance == null) return null;
  return { description: match[1].replace(/\s+/g, " ").trim(), amount, balance };
}

interface PendingRow {
  date: string;
  description: string;
  rawLine: string;
}

/**
 * Parse a Nequi monthly PDF statement from extracted layout text. Returns null when
 * the text is not a Nequi statement. Never silently drops malformed movement lines: any
 * unparseable date-prefixed line inside the movements section becomes an `unparsedRow`
 * warning so reconciliation fails clearly.
 */
export function parseNequiStatementPdf(text: string): SavingsStatement | null {
  if (!isNequiStatementText(text)) return null;

  const lines = text.split(/\r?\n/);
  const holderName = extractHolderName(lines);
  let accountNumber: string | null = null;
  let periodFrom: string | null = null;
  let periodTo: string | null = null;
  let sawMovementsHeader = false;
  let inMovements = false;
  const summary: SavingsSummary = { ...EMPTY_SUMMARY };
  const rawRows: Array<{ date: string; name: string; amount: number; balance: number }> = [];
  const extraWarnings: SavingsWarning[] = [];

  let pending: PendingRow | null = null;
  let lastRowIndex: number | null = null;

  const flushPendingAsWarning = () => {
    if (!pending) return;
    extraWarnings.push({
      code: "unparsedRow",
      date: pending.date,
      rawText: pending.rawLine.slice(0, 120),
    });
    pending = null;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      // Blank lines break wrapped-description attachment for a completed row,
      // but may occur inside a table between rows or repeated headers.
      lastRowIndex = null;
      continue;
    }

    const folded = fold(line);

    if (accountNumber == null) {
      const accountMatch = line.match(/n[uú]mero\s+de\s+dep[oó]sito\s+de\s+bajo\s+monto\s*:?\s*([0-9][0-9\s-]*)/i);
      if (accountMatch) {
        accountNumber = accountMatch[1].replace(/\D+/g, "") || null;
        continue;
      }
    }

    if (periodFrom == null || periodTo == null) {
      const periodMatch = line.match(/per[ií]odo\s+de\s*:?\s*(\d{4}[/-]\d{1,2}[/-]\d{1,2})\s+(?:a|al|hasta)\s+(\d{4}[/-]\d{1,2}[/-]\d{1,2})/i);
      if (periodMatch) {
        periodFrom = periodFrom ?? parseHeaderDate(periodMatch[1]);
        periodTo = periodTo ?? parseHeaderDate(periodMatch[2]);
        continue;
      }
    }

    if (isMovementsHeader(line)) {
      flushPendingAsWarning();
      sawMovementsHeader = true;
      inMovements = true;
      lastRowIndex = null;
      continue;
    }

    // Summary lines sit above the movements table (and may repeat on page headers).
    if (!inMovements || folded.startsWith("SALDO ANTERIOR") || folded.startsWith("TOTAL ABONOS") || folded.startsWith("TOTAL CARGOS") || folded.startsWith("SALDO ACTUAL")) {
      const opening = readSummaryValue(line, "saldo\\s+anterior");
      if (opening != null && summary.openingBalance == null) summary.openingBalance = opening;
      const credits = readSummaryValue(line, "total\\s+abonos");
      if (credits != null && summary.totalCredits == null) summary.totalCredits = Math.abs(credits);
      const debits = readSummaryValue(line, "total\\s+cargos");
      if (debits != null && summary.totalDebits == null) summary.totalDebits = Math.abs(debits);
      const closing = readSummaryValue(line, "saldo\\s+actual");
      if (closing != null && summary.closingBalance == null) summary.closingBalance = closing;
      if (opening != null || credits != null || debits != null || closing != null) {
        flushPendingAsWarning();
        lastRowIndex = null;
        continue;
      }
    }

    if (!inMovements) continue;

    if (isBoilerplateLine(line)) {
      flushPendingAsWarning();
      lastRowIndex = null;
      continue;
    }

    const dateMatch = line.match(DATE_START);
    if (dateMatch) {
      flushPendingAsWarning();
      lastRowIndex = null;
      const date = parseHeaderDate(dateMatch[1]);
      const rest = (dateMatch[2] ?? "").trim();
      if (!date) {
        extraWarnings.push({ code: "unparsedRow", rawText: line.slice(0, 120) });
        continue;
      }
      const parsed = parseNequiRowValues(rest);
      if (parsed && parsed.description) {
        rawRows.push({ date, name: parsed.description, amount: parsed.amount, balance: parsed.balance });
        lastRowIndex = rawRows.length - 1;
      } else if (parsed) {
        // Date + amounts without description: treat as pending/unparsed rather than losing text.
        pending = { date, description: "", rawLine: line };
      } else {
        pending = { date, description: rest, rawLine: line };
      }
      continue;
    }

    if (pending) {
      const parsed = parseNequiRowValues(line);
      if (parsed) {
        const description = [pending.description, parsed.description].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
        if (description) {
          rawRows.push({ date: pending.date, name: description, amount: parsed.amount, balance: parsed.balance });
          lastRowIndex = rawRows.length - 1;
        } else {
          extraWarnings.push({ code: "unparsedRow", date: pending.date, rawText: pending.rawLine.slice(0, 120) });
        }
        pending = null;
      } else {
        pending.description = [pending.description, line].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
      }
      continue;
    }

    if (lastRowIndex != null) {
      const trailingOnly = parseNequiRowValues(line);
      if (!trailingOnly) {
        rawRows[lastRowIndex].name = `${rawRows[lastRowIndex].name} ${line}`.replace(/\s+/g, " ").trim();
      } else {
        extraWarnings.push({ code: "unparsedRow", rawText: line.slice(0, 120) });
        lastRowIndex = null;
      }
    }
  }

  flushPendingAsWarning();

  if (!sawMovementsHeader || (rawRows.length === 0 && extraWarnings.length === 0)) return null;

  const builtRows: StatementRow[] = rawRows.map((row) => ({
    authNumber: null,
    date: row.date,
    name: row.name,
    amount: row.amount,
    instalment: null,
    monthlyRate: null,
    annualRate: null,
    pendingBalance: null,
    kind: "movement",
    notes: null,
    balance: row.balance,
  }));

  const ordered = normalizeRowOrder(builtRows, summary).map((row) => {
    const classified = classifyNequiRow(row.name, row.amount, holderName);
    return {
      ...row,
      kind: classified.kind,
      merchantName: classified.merchantName,
      ...(classified.statementTransfer ? { statementTransfer: true } : {}),
    };
  });

  return finishSavingsStatement({
    accountNumber,
    periodFrom,
    periodTo,
    summary,
    rows: ordered,
    statementFormat: "nequi",
    holderName,
    extraWarnings,
  });
}
