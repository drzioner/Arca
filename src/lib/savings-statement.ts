// Parser for a Bancolombia savings-account statement exported as XLSX, plus the
// reconciliation checks on its summary and running balance. Pure (no database) like
// card-statement.ts: unit tests, the preview and the confirm import all build on it.
//
// Layout facts this relies on (checked against a Bancolombia savings XLSX export):
//  - The header block ("Información Cliente", then a DESDE/HASTA/TIPO CUENTA/… CUENTA
//    row and its values) gives the account number and the statement's date period.
//  - The summary block prints SALDO ANTERIOR, TOTAL ABONOS, TOTAL CARGOS, SALDO ACTUAL
//    on one row and their values on the next.
//  - Movements sit under a FECHA | DESCRIPCIÓN | SUCURSAL | DCTO. | VALOR | SALDO
//    header. FECHA has no year ("d/mm"); it is resolved from DESDE/HASTA, including a
//    period that crosses New Year. VALOR/SALDO are US-formatted ("-1,234.56"), with
//    negative VALOR already meaning money out (the app's own sign convention).
//  - A printed statement repeats the whole header/summary/movements header on every
//    page and may continue on further sheets, so the parser scans every sheet and every
//    repeated block for movement rows instead of stopping at the first header.

import { isValidISODate } from "@/lib/date-valid";
import { roundToCents } from "@/lib/transaction-splits";
import type { StatementRow, StatementRowKind } from "@/lib/card-statement";
import type { XlsxSheet, XlsxWorkbook } from "@/lib/xlsx";
import { readXlsxWorkbook } from "@/lib/xlsx";

export interface SavingsSummary {
  openingBalance: number | null;
  totalCredits: number | null;
  totalDebits: number | null;
  closingBalance: number | null;
}

export type SavingsWarningCode =
  | "summaryMissing"
  | "creditsMismatch"
  | "debitsMismatch"
  | "closingMismatch"
  | "runningBalanceMismatch";

export interface SavingsWarning {
  code: SavingsWarningCode;
  /** The statement's printed/expected figure. */
  expected?: number;
  /** The figure derived from the movements. */
  actual?: number;
  /** Summary fields that were absent/unreadable, for "summaryMissing". */
  missing?: string[];
  /** 0-based row index and date, for a running-balance mismatch. */
  rowIndex?: number;
  date?: string;
}

export interface SavingsStatement {
  statementType: "savings";
  accountNumber: string | null;
  /** Header period (DESDE/HASTA), else the movements' own range. */
  from: string | null;
  to: string | null;
  summary: SavingsSummary;
  rows: StatementRow[];
  warnings: SavingsWarning[];
  reconciled: boolean;
}

export interface MovementColumns {
  date: number;
  description: number;
  branch: number | null;
  reference: number | null;
  amount: number;
  balance: number | null;
}

const EMPTY_SUMMARY: SavingsSummary = {
  openingBalance: null,
  totalCredits: null,
  totalDebits: null,
  closingBalance: null,
};

const moneyEqual = (a: number, b: number) => Math.abs(roundToCents(a) - roundToCents(b)) < 0.005;

function fold(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase();
}

function cell(row: string[] | undefined, index: number | null | undefined): string {
  if (!row || index == null || index < 0 || index >= row.length) return "";
  return (row[index] ?? "").trim();
}

/** Parse a US-formatted amount ("-1,234.56", "$ 1,234.56", ".99") to cents. */
export function parseUsAmount(raw: string | null | undefined): number | null {
  if (raw == null) return null;
  let s = raw.trim().replace(/\s+/g, "");
  if (!s) return null;
  const opened = s.startsWith("(") && s.endsWith(")");
  if (opened) s = s.slice(1, -1);
  s = s.replace(/^(?:US)?\$/i, "");
  let negative = opened;
  if (s.startsWith("-")) {
    negative = true;
    s = s.slice(1);
  } else if (s.startsWith("+")) {
    s = s.slice(1);
  }
  if (!/^(?:\d{1,3}(?:,\d{3})*|\d+)?(?:\.\d{1,2})?$/.test(s) || s === "" || s === ".") return null;
  if (s.includes(",") && !/^\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?$/.test(s)) return null;
  const value = Number.parseFloat(s.replace(/,/g, ""));
  if (!Number.isFinite(value)) return null;
  return roundToCents(negative ? -value : value);
}

/** Header dates are yyyy/mm/dd in the export; also accept yyyy-mm-dd, dd/mm/yyyy and Excel serials. */
export function parseHeaderDate(raw: string | null | undefined): string | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
  if (m) {
    const iso = `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
    return isValidISODate(iso) ? iso : null;
  }
  m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (m) {
    const iso = `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
    return isValidISODate(iso) ? iso : null;
  }
  if (/^\d{5}(?:\.\d+)?$/.test(s)) {
    const serial = Number.parseFloat(s);
    const date = new Date((serial - 25569) * 86_400_000);
    if (!Number.isNaN(date.getTime())) {
      const iso = date.toISOString().slice(0, 10);
      return isValidISODate(iso) ? iso : null;
    }
  }
  return null;
}

function isoFromMonthDay(day: number, month: number, year: number): string | null {
  const iso = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return isValidISODate(iso) ? iso : null;
}

/**
 * Resolve a d/mm movement date to a full ISO date using the header period. When the
 * period crosses a year boundary, try every year the period spans and keep the one
 * inside [from, to]; fall back to the natural side of the boundary.
 */
export function resolveMovementDate(
  raw: string,
  periodFrom: string | null,
  periodTo: string | null,
): string | null {
  const s = raw.trim();
  const m = s.match(/^(\d{1,2})\/(\d{1,2})$/);
  if (!m) {
    if (/^\d{5}(?:\.\d+)?$/.test(s)) {
      const header = parseHeaderDate(s);
      if (header) return header;
    }
    return null;
  }
  const day = Number.parseInt(m[1], 10);
  const month = Number.parseInt(m[2], 10);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;

  if (periodFrom && periodTo) {
    const startYear = Number.parseInt(periodFrom.slice(0, 4), 10);
    const endYear = Number.parseInt(periodTo.slice(0, 4), 10);
    if (endYear >= startYear && endYear - startYear <= 5) {
      for (let year = startYear; year <= endYear; year++) {
        const iso = isoFromMonthDay(day, month, year);
        if (iso && iso >= periodFrom && iso <= periodTo) return iso;
      }
      const startMonth = Number.parseInt(periodFrom.slice(5, 7), 10);
      const year = startYear === endYear ? startYear : month >= startMonth ? startYear : endYear;
      return isoFromMonthDay(day, month, year);
    }
  }
  if (periodFrom) return isoFromMonthDay(day, month, Number.parseInt(periodFrom.slice(0, 4), 10));
  if (periodTo) return isoFromMonthDay(day, month, Number.parseInt(periodTo.slice(0, 4), 10));
  return null;
}

function headerIndex(row: string[], pattern: RegExp): number {
  return row.findIndex((value) => pattern.test(fold(value)));
}

function parsePeriodRow(row: string[], valueRow: string[]): { from: string | null; to: string | null; accountNumber: string | null } {
  const fromIndex = headerIndex(row, /^DESDE$/);
  const toIndex = headerIndex(row, /^HASTA$/);
  if (fromIndex < 0 || toIndex < 0) return { from: null, to: null, accountNumber: null };
  const accountIndex = row.findIndex((value) => {
    const label = fold(value);
    return label.includes("CUENTA") && !label.includes("TIPO") && !label.includes("SUCURSAL");
  });
  let accountNumber = accountIndex >= 0 ? cell(valueRow, accountIndex).replace(/\s+/g, "") : null;
  if (!accountNumber) {
    accountNumber =
      valueRow
        .map((value) => value.trim())
        .find((value) => /^\d{6,}$/.test(value.replace(/\s+/g, "")))?.replace(/\s+/g, "") ?? null;
  }
  return {
    from: parseHeaderDate(cell(valueRow, fromIndex)),
    to: parseHeaderDate(cell(valueRow, toIndex)),
    accountNumber: accountNumber || null,
  };
}

function parseSummary(labelRow: string[], valueRow: string[]): Partial<SavingsSummary> {
  const read = (pattern: RegExp) => parseUsAmount(cell(valueRow, headerIndex(labelRow, pattern)));
  return {
    openingBalance: read(/^SALDO ANTERIOR$/),
    totalCredits: read(/^TOTAL ABONOS$/),
    totalDebits: read(/^TOTAL CARGOS$/),
    closingBalance: read(/^SALDO ACTUAL$/),
  };
}

function movementColumns(row: string[]): MovementColumns | null {
  const date = headerIndex(row, /^FECHA$/);
  const description = headerIndex(row, /^DESCRIPCION$/);
  const amount = headerIndex(row, /^VALOR$/);
  if (date < 0 || description < 0 || amount < 0) return null;
  const branch = headerIndex(row, /^SUCURSAL$/);
  const reference = row.findIndex((value) => /^DCTO\b/.test(fold(value)));
  const balance = headerIndex(row, /^SALDO$/);
  return {
    date,
    description,
    branch: branch >= 0 ? branch : null,
    reference: reference >= 0 ? reference : null,
    amount,
    balance: balance >= 0 ? balance : null,
  };
}

function rowKind(name: string, amount: number): StatementRowKind {
  const upper = fold(name);
  if (/IMPTO\s+GOBIERNO|4\s*X\s*1000|GRAVAMEN/.test(upper)) return "tax";
  if (/INTERESES?/.test(upper)) return "interest";
  // Positive "ABONO INTERESES AHORROS" is savings interest (income); any other plain
  // movement is left for the database-aware own-account transfer check.
  void amount;
  return "movement";
}

/**
 * Parse a savings statement from a workbook's sheets. Returns null unless a header
 * block, a movements table and at least one movement were found.
 */
export function parseSavingsStatement(workbook: XlsxWorkbook | XlsxSheet[]): SavingsStatement | null {
  const sheets: XlsxSheet[] = Array.isArray(workbook) ? workbook : workbook.sheets;
  let accountNumber: string | null = null;
  let periodFrom: string | null = null;
  let periodTo: string | null = null;
  const summary: SavingsSummary = { ...EMPTY_SUMMARY };
  let columns: MovementColumns | null = null;
  let sawHeader = false;
  let sawMovementsHeader = false;
  const rows: StatementRow[] = [];

  const scanRow = (row: string[]) => {
    // Header period row: DESDE | HASTA | TIPO CUENTA | … | … CUENTA | SUCURSAL
    if (headerIndex(row, /^DESDE$/) >= 0 && headerIndex(row, /^HASTA$/) >= 0) {
      sawHeader = true;
      return;
    }
    // Summary labels row: SALDO ANTERIOR | TOTAL ABONOS | TOTAL CARGOS | SALDO ACTUAL
    if (headerIndex(row, /^SALDO ANTERIOR$/) >= 0 && headerIndex(row, /^TOTAL ABONOS$/) >= 0) {
      return;
    }
    const cols = movementColumns(row);
    if (cols) {
      columns = cols;
      sawMovementsHeader = true;
      return;
    }
    if (!columns) return;
    const dateRaw = cell(row, columns.date);
    if (!/^\d{1,2}\/\d{1,2}$/.test(dateRaw) && !/^\d{5}(?:\.\d+)?$/.test(dateRaw)) return;
    const name = cell(row, columns.description);
    if (!name) return;
    const amount = parseUsAmount(cell(row, columns.amount));
    if (amount == null) return;
    const date = resolveMovementDate(dateRaw, periodFrom, periodTo);
    if (!date) return;
    const balance = columns.balance != null ? parseUsAmount(cell(row, columns.balance)) : null;
    const branch = columns.branch != null ? cell(row, columns.branch) || null : null;
    const reference = columns.reference != null ? cell(row, columns.reference) || null : null;
    rows.push({
      authNumber: null,
      date,
      name,
      amount,
      instalment: null,
      monthlyRate: null,
      annualRate: null,
      pendingBalance: null,
      kind: rowKind(name, amount),
      notes: null,
      branch,
      reference,
      balance,
    });
  };

  for (const sheet of sheets) {
    for (let i = 0; i < sheet.rows.length; i++) {
      const row = sheet.rows[i].map((value) => value.trim());
      // Header period values row (the next non-empty row after DESDE/HASTA).
      if (headerIndex(row, /^DESDE$/) >= 0 && headerIndex(row, /^HASTA$/) >= 0) {
        sawHeader = true;
        let valueIndex = i + 1;
        while (valueIndex < sheet.rows.length && sheet.rows[valueIndex].every((value) => !value.trim())) valueIndex++;
        if (valueIndex < sheet.rows.length) {
          const parsed = parsePeriodRow(row, sheet.rows[valueIndex].map((value) => value.trim()));
          if (parsed.from) periodFrom = periodFrom ?? parsed.from;
          if (parsed.to) periodTo = periodTo ?? parsed.to;
          if (parsed.accountNumber) accountNumber = accountNumber ?? parsed.accountNumber;
          i = valueIndex;
          continue;
        }
      }
      // Summary labels row: values on the next non-empty row.
      if (headerIndex(row, /^SALDO ANTERIOR$/) >= 0 && headerIndex(row, /^TOTAL ABONOS$/) >= 0) {
        let valueIndex = i + 1;
        while (valueIndex < sheet.rows.length && sheet.rows[valueIndex].every((value) => !value.trim())) valueIndex++;
        if (valueIndex < sheet.rows.length) {
          const parsed = parseSummary(row, sheet.rows[valueIndex].map((value) => value.trim()));
          if (summary.openingBalance == null && parsed.openingBalance != null) summary.openingBalance = parsed.openingBalance;
          if (summary.totalCredits == null && parsed.totalCredits != null) summary.totalCredits = parsed.totalCredits;
          if (summary.totalDebits == null && parsed.totalDebits != null) summary.totalDebits = parsed.totalDebits;
          if (summary.closingBalance == null && parsed.closingBalance != null) summary.closingBalance = parsed.closingBalance;
          i = valueIndex;
          continue;
        }
      }
      scanRow(row);
    }
  }

  if (!sawHeader || !sawMovementsHeader || rows.length === 0) return null;

  const movementFrom = rows.reduce((min, row) => (row.date < min ? row.date : min), rows[0].date);
  const movementTo = rows.reduce((max, row) => (row.date > max ? row.date : max), rows[0].date);
  const from = periodFrom ?? movementFrom;
  const to = periodTo ?? movementTo;

  const warnings: SavingsWarning[] = [];
  const missing: string[] = [];
  for (const field of ["openingBalance", "totalCredits", "totalDebits", "closingBalance"] as const) {
    if (summary[field] == null) missing.push(field);
  }
  if (missing.length > 0) warnings.push({ code: "summaryMissing", missing });

  const movementCredits = roundToCents(rows.filter((row) => row.amount > 0).reduce((sum, row) => sum + row.amount, 0));
  const movementDebits = roundToCents(rows.filter((row) => row.amount < 0).reduce((sum, row) => sum + Math.abs(row.amount), 0));

  if (summary.totalCredits != null && !moneyEqual(summary.totalCredits, movementCredits)) {
    warnings.push({ code: "creditsMismatch", expected: summary.totalCredits, actual: movementCredits });
  }
  if (summary.totalDebits != null && !moneyEqual(summary.totalDebits, movementDebits)) {
    warnings.push({ code: "debitsMismatch", expected: summary.totalDebits, actual: movementDebits });
  }
  if (summary.openingBalance != null && summary.totalCredits != null && summary.totalDebits != null && summary.closingBalance != null) {
    const expectedClosing = roundToCents(summary.openingBalance + summary.totalCredits - summary.totalDebits);
    if (!moneyEqual(expectedClosing, summary.closingBalance)) {
      warnings.push({ code: "closingMismatch", expected: expectedClosing, actual: summary.closingBalance });
    }
  }
  if (summary.openingBalance != null) {
    let running = summary.openingBalance;
    rows.forEach((row, index) => {
      running = roundToCents(running + row.amount);
      if (row.balance != null && !moneyEqual(running, row.balance)) {
        warnings.push({
          code: "runningBalanceMismatch",
          rowIndex: index,
          date: row.date,
          expected: running,
          actual: row.balance,
        });
      }
    });
  }

  return {
    statementType: "savings",
    accountNumber,
    from,
    to,
    summary,
    rows,
    warnings,
    reconciled: warnings.length === 0,
  };
}

export function isSavingsStatement(statement: object): statement is SavingsStatement {
  return (statement as { statementType?: string }).statementType === "savings";
}

/** Parse a savings statement straight from XLSX bytes; throws XlsxError on bad input. */
export function parseSavingsStatementFromXlsx(bytes: Uint8Array): SavingsStatement | null {
  return parseSavingsStatement(readXlsxWorkbook(bytes));
}

/** Cache round-trip for the parsed statement kept server-side between preview and confirm. */
export function serializeSavingsStatement(statement: SavingsStatement): string {
  return JSON.stringify(statement);
}

export function deserializeSavingsStatement(text: string): SavingsStatement | null {
  try {
    const value = JSON.parse(text) as Partial<SavingsStatement> | null;
    if (!value || value.statementType !== "savings" || !Array.isArray(value.rows)) return null;
    return value as SavingsStatement;
  } catch {
    return null;
  }
}
