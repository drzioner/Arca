// Parser for a Colombian payroll statement (desprendible de nómina) exported as a PDF
// text, plus the arithmetic checks on its totals and net pay. Pure (no database) like
// card-statement.ts is for card statements: unit tests, the preview and the save all
// build on this file. The input is the text extractPdfText returned (src/lib/pdf-text.ts),
// which rebuilds printed lines by position and separates columns with three spaces.
//
// Layout facts this relies on (checked against a Bancolombia payroll print):
//  - The top block gives the employer's name and a "… al periodo del dd/mm/yyyy al
//    dd/mm/yyyy" period line (the dates may sit on their own line after "del … al").
//  - The concept table header reads Concepto Nómina | Cantidad | Unidad/Valor Unitario |
//    Devengado | Deducido; a concept row carries any subset of the numeric columns.
//  - A deduction row prints its amount under Deducido and its quantity may sit far to
//    the right of the Cantidad column (right before the amount), so columns are read
//    from the header's anchors and rows are then read by token shape + name: rows whose
//    name is a known deduction (pension, salud, fondo, retención, …) keep their last
//    number as the deduction, whatever column it leans into.
//  - The summary prints "… Total <total devengado> <total deducido>" and "Neto Pagado
//    <neto>", Colombian amounts: dots for thousands, comma for cents ("1.234.567,89").
//
// Privacy: nothing here keeps identity data. The employer's name is kept; the employee's
// ID, the NIT line and any account number are never read — the parser only looks for
// names, dates and amounts, and the caller stores what the schema defines (no IDs).

import { isValidISODate } from "@/lib/date-valid";
import { roundToCents } from "@/lib/transaction-splits";

export type PayslipConceptKind = "pension" | "health" | "withholding" | "other";

/**
 * Which document of the payroll this statement is (1.22.0). A monthly salary, the
 * prima, cesantías and their interest, or any other payment: each type is one record
 * per period, so a prima beside the salary never overwrites it. The names a Colombian
 * print uses (folded, accents gone) decide; "other" is the fallback for anything that
 * carries none of the keywords.
 */
export type PayslipDocumentType = "salary" | "prima" | "vacations" | "cesantias" | "cesantias_interest" | "other";

export const PAYSLIP_DOCUMENT_TYPES: readonly PayslipDocumentType[] = ["salary", "prima", "vacations", "cesantias", "cesantias_interest", "other"];

export function isPayslipDocumentType(value: unknown): value is PayslipDocumentType {
  return typeof value === "string" && (PAYSLIP_DOCUMENT_TYPES as readonly string[]).includes(value);
}

/**
 * The lines that make up a document's title/header: everything before the concept
 * table header (or the first few lines when no table header is found). Concept lines
 * never decide the document type.
 */
function documentHeader(text: string): string {
  const lines = text.split("\n");
  let end = lines.findIndex((line) => {
    const f = fold(line);
    return /\bCONCEPTO\b/.test(f) || (/\bDEVENGADO\b/.test(f) && /\bDEDUCID/.test(f));
  });
  if (end < 0) end = Math.min(lines.length, 8);
  // The table header line ("Concepto Nómina … Devengado Deducido") is itself a header;
  // concept rows after it are not. A table simply labelled "Concepto Valor" says nothing.
  return lines.slice(0, end + 1).join("\n");
}

/** The document type of a statement, from its title/header evidence: a vacation
 *  settlement → cesantías (interest apart) → prima → monthly salary
 *  (nómina/desprendible/salario), else "other". */
export function detectPayslipDocumentType(text: string): PayslipDocumentType {
  const header = fold(documentHeader(text));
  if (!header) return "other";
  // By title only: a salary statement may list a vacation concept near its top.
  if (/LIQUIDACION DE VACACIONES/.test(header)) return "vacations";
  if (/CESANTIA/.test(header)) return /INTERES/.test(header) ? "cesantias_interest" : "cesantias";
  if (/\bPRIMA\b/.test(header)) return "prima";
  if (/\bNOMINA\b|\bDESPRENDIBLE\b|\bSALARIO\b|\bSUELDO\b/.test(header)) return "salary";
  return "other";
}

/** The figures a cesantías/prima/vacation card shows, read from the concept lines (1.22.0). */
export interface PayslipExtraFigures {
  cesantias?: number;
  cesantiasInterest?: number;
  prima?: number;
  vacaciones?: number;
}

/**
 * The cesantías/pension/vacation figures a document carries: the earned amounts of the
 * concept lines whose name says which benefit they are. Pure, so the review screen and
 * the saved row's card read the same.
 */
export function payslipExtraFigures(concepts: Array<Pick<PayslipConcept, "name" | "earned" | "deducted">>): PayslipExtraFigures {
  const figures: PayslipExtraFigures = {};
  let cesantiasInterest = 0;
  let cesantias = 0;
  let prima = 0;
  let vacaciones = 0;
  for (const concept of concepts) {
    const f = fold(concept.name);
    const value = concept.earned ?? 0;
    if (!/CESANTIA|PRIMA|VACACION/.test(f)) continue;
    if (/VACACION/.test(f)) vacaciones = roundToCents(vacaciones + value);
    else if (/CESANTIA/.test(f) && /INTERES/.test(f)) cesantiasInterest = roundToCents(cesantiasInterest + value);
    else if (/CESANTIA/.test(f)) cesantias = roundToCents(cesantias + value);
    else if (/PRIMA/.test(f)) prima = roundToCents(prima + value);
  }
  if (cesantias) figures.cesantias = cesantias;
  if (cesantiasInterest) figures.cesantiasInterest = cesantiasInterest;
  if (prima) figures.prima = prima;
  if (vacaciones) figures.vacaciones = vacaciones;
  return figures;
}

export interface PayslipConcept {
  /** The concept's name, verbatim from the statement ("Sueldo", "Aportes Salud …"). */
  name: string;
  /** Cantidad column: days or units the concept was paid over, when printed. */
  quantity: number | null;
  /** Valor Unitario column, when printed. */
  unitValue: number | null;
  /** Devengado column (money in), null when the row has none. */
  earned: number | null;
  /** Deducido column (money out), null when the row has none. */
  deducted: number | null;
}

export type PayslipWarningCode =
  | "periodMissing"
  | "totalsMissing"
  | "earnedMismatch"
  | "deductedMismatch"
  | "netMismatch";

export interface PayslipWarning {
  code: PayslipWarningCode;
  /** The statement's printed/expected figure, for the mismatch codes. */
  expected?: number;
  /** The figure derived from the concepts. */
  actual?: number;
}

export interface ParsedPayslip {
  employer: string | null;
  /** Period dates as ISO (dd/mm/yyyy → YYYY-MM-DD), null when absent/unreadable. */
  periodFrom: string | null;
  periodTo: string | null;
  concepts: PayslipConcept[];
  /** The printed "Total devengado", null when absent. */
  totalEarned: number | null;
  /** The printed "Total deducido", null when absent. */
  totalDeducted: number | null;
  /** The printed "Neto Pagado", null when absent. */
  netPaid: number | null;
  warnings: PayslipWarning[];
  reconciled: boolean;
}

// ─── Token shapes ────────────────────────────────────────────────────────────

// Colombian amount: dots for thousands, comma for cents ("4.500.000", "1.234.567,89",
// "-50.000,00"). A plain run of 4+ digits ("900000") or a comma decimal ("0,89") also
// counts; a plain run of 1–3 digits is a quantity, not an amount.
const AMOUNT_TOKEN = /^-?\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$|^-?\d{4,}(?:,\d{1,2})?$|^-?\d+,\d{1,2}$/;
// Cantidad: a plain small integer ("30" days, "1" unit).
const QUANTITY_TOKEN = /^\d{1,3}$/;
const SLASH_DATE = /(\d{1,2})\/(\d{1,2})\/(\d{4})/g;

interface Token {
  value: number;
  plainSmall: boolean;
  start: number;
  end: number;
}

/** Folds text for matching: uppercase, accents and repeated whitespace gone. */
function fold(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase();
}

export function parseAmountToken(token: string): number | null {
  if (!AMOUNT_TOKEN.test(token)) return null;
  const value = Number.parseFloat(token.replace(/\./g, "").replace(",", "."));
  return Number.isFinite(value) ? roundToCents(value) : null;
}

/** The numeric tokens of a line with their character positions, in print order. */
function numericTokens(line: string): Token[] {
  const tokens: Token[] = [];
  for (const match of line.matchAll(/-?\d[\d.,]*/g)) {
    const raw = match[0].replace(/[.,]+$/, "");
    const value = parseAmountToken(raw) ?? (QUANTITY_TOKEN.test(raw) ? Number.parseInt(raw, 10) : null);
    if (value == null) continue;
    tokens.push({ value, plainSmall: QUANTITY_TOKEN.test(raw), start: match.index ?? 0, end: (match.index ?? 0) + match[0].length });
  }
  return tokens;
}

function isoFromParts(day: number, month: number, year: number): string | null {
  const iso = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return isValidISODate(iso) ? iso : null;
}

function isoFromToken(token: string): string | null {
  const m = token.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  return m ? isoFromParts(Number(m[1]), Number(m[2]), Number(m[3])) : null;
}

// ─── The period ──────────────────────────────────────────────────────────────

/** "… al periodo del 01/12/2026 al 31/12/2026", also when the dates sit on two lines
 *  ("… al periodo del" / "01/12/2026 al 31/12/2026"). */
function parsePeriod(lines: string[]): { from: string | null; to: string | null } {
  for (const line of lines) {
    if (!/\bal\b/i.test(line)) continue;
    const dates = [...line.matchAll(SLASH_DATE)].map((m) => isoFromToken(m[0])).filter((iso): iso is string => iso != null);
    // An inline pair joined by "al" wins; the separator has to carry it, so two
    // unrelated dates on one page line are not read as a period.
    if (dates.length >= 2) return { from: dates[0], to: dates[1] };
  }
  // A date at the end of one line and one at the start of the next ("… del" / "… al …").
  for (let i = 0; i + 1 < lines.length; i++) {
    const here = [...lines[i].matchAll(SLASH_DATE)].map((m) => isoFromToken(m[0]));
    const next = [...lines[i + 1].matchAll(SLASH_DATE)].map((m) => isoFromToken(m[0]));
    const from = here.length === 1 ? here[0] : null;
    const to = next.length >= 1 ? next[0] : null;
    if (from && to && /\b(al|del|periodo)\b/i.test(lines[i])) return { from, to };
  }
  // Last resort: the first two slash dates anywhere.
  const all: string[] = [];
  for (const line of lines) {
    for (const m of line.matchAll(SLASH_DATE)) {
      const iso = isoFromToken(m[0]);
      if (iso) all.push(iso);
    }
    if (all.length >= 2) break;
  }
  return all.length >= 2 ? { from: all[0], to: all[1] } : { from: null, to: null };
}

// ─── The employer ────────────────────────────────────────────────────────────

/** Words that mark the employee block of a certificate/payslip (never the employer). */
const EMPLOYEE_BLOCK =
  /\b(?:emplead[oa]|trabajador(?:a)?|cotizante|afiliad[oa]|c\.?\s*c\.?|cedula(?:\s+de\s+ciudadania)?|documento\s+de\s+identidad|identificacion)\b|^\s*nombres?\s*[:.]/i;
/** Generic document titles that are never a name. */
const DOCUMENT_TITLE = /^(?:certificado|comprobante|desprendible|nomina\b|extracto|periodo\b|concepto\b|devengado\b|deducido\b)/i;
const EMPLOYER_LABEL = /\b(?:(?:nombre\s+o\s+)?raz[oó]n\s+social|empleador(?:a)?|empresa)\b\s*:?\s*/i;
const NIT_LABEL = /\b(?:n\.?\s?i\.?\s?t\.?)\b\s*:?/i;
const COMPANY_SUFFIX = /\b(?:s\.?a\.?s\.?|s\.?a\.?|ltda\.?|limitada|sociedad|corporaci[oó]n|fundaci[oó]n|cooperativa|e\.?u\.?)\b/i;

function cleanEmployerName(value: string): string | null {
  const name = value.replace(/^[\s:;–-]+/, "").replace(/[\s:;–-]+$/, "").trim();
  if (!/\p{L}/u.test(name)) return null;
  if (/^(?:nombre|nombre o|nombre o raz[oó]n social|raz[oó]n social|nit|n\.?i\.?t\.?|empleador(?:a)?|empresa|emplead[oa])$/i.test(name)) return null;
  return name;
}

/**
 * The employer's name. Prefer the employer block (razón social / empresa / NIT block),
 * never the employee block of a payment certificate: those lines carry the employee's
 * own name beside a "NIT/C.C." label too.
 */
function parseEmployer(lines: string[]): string | null {
  const employerLines = lines.filter((line) => line.trim() && !EMPLOYEE_BLOCK.test(line));

  // 1. An explicit employer label: "Nombre o razón social: Empresa S.A.S.", "Empleador: …".
  for (let i = 0; i < employerLines.length; i++) {
    const line = employerLines[i];
    const match = EMPLOYER_LABEL.exec(line);
    if (!match) continue;
    const after = cleanEmployerName(line.slice(match.index + match[0].length));
    if (after) return after;
    const before = cleanEmployerName(line.slice(0, match.index));
    if (before) return before;
    // A label on its own line ("Nombre o razón social") names the next value line.
    for (let j = i + 1; j < employerLines.length; j++) {
      const next = employerLines[j];
      const nit = NIT_LABEL.exec(next);
      if (nit) {
        const beforeNit = cleanEmployerName(next.slice(0, nit.index));
        if (beforeNit) return beforeNit;
        continue;
      }
      const name = cleanEmployerName(next);
      if (name) return name;
    }
  }

  // 2. A line carrying a company suffix ("… S.A.S.", "… Ltda.") is the company, even if
  //    it prints without a label. (The employee block is excluded above.)
  for (const line of employerLines) {
    const candidate = cleanEmployerName(line.split(/\s+(?:nit|n\.?i\.?t\.?)\b/i)[0] ?? line);
    if (candidate && COMPANY_SUFFIX.test(candidate)) return candidate;
  }

  // 3. The company name printed before its NIT label ("Acme S.A.S. Nit 900123456").
  for (const line of employerLines) {
    const match = NIT_LABEL.exec(line);
    if (!match) continue;
    const before = cleanEmployerName(line.slice(0, match.index));
    if (before) return before;
  }

  // 4. Fall back to the first non-empty line that is not a document title or a label.
  for (const line of employerLines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (DOCUMENT_TITLE.test(trimmed)) return null;
    if (/^(concepto|periodo|devengado|deducido|nit|n\.?i\.?t\.?|c\.?\s*c\.?|identificaci[oó]n)\b/i.test(trimmed)) continue;
    const candidate = cleanEmployerName(trimmed);
    if (candidate) return candidate;
    return null;
  }
  return null;
}

// ─── Concept classification ──────────────────────────────────────────────────

/**
 * What a concept counts as in the evolution view. The deduction names a Colombian
 * payroll always prints, folded (accents gone): "Aportes Pension …", "Aportes Salud
 * … EPS …", "Fondo de Solidaridad …", "Retencion en la Fuente".
 */
export function classifyConcept(name: string): PayslipConceptKind {
  const f = fold(name);
  if (/PENSION/.test(f)) return "pension";
  if (/\bSALUD\b|EPS\b/.test(f)) return "health";
  if (/RETENCION/.test(f)) return "withholding";
  return "other";
}

/** A concept whose money sits in the Deducido column, read from its name. Names the
 *  real statements print for deductions (cooperativas, libranzas, sindicatos,
 *  embargos, fondos, aportaciones) all fold-match here; everything else is earned. */
export function isDeductionName(name: string): boolean {
  return /PENSION|SALUD|EPS\b|FONDO|RETENCION|SINDICATO|COOPERATIVA|LIBRANZA|EMBARGO|DEDUCCION|APORTE\b|PRESTA|SANCION|IMPUESTO|GRAVAMEN/.test(fold(name));
}

// ─── Concept rows ────────────────────────────────────────────────────────────

/** The header's column anchors: where "Devengado" and "Deducido" start. */
interface Anchors {
  devX: number | null;
  dedX: number | null;
}

function parseAnchors(lines: string[]): Anchors {
  for (const line of lines) {
    const devX = /\bDevengado\b/i.exec(line)?.index ?? null;
    const dedX = /\bDeducid\w*/i.exec(line)?.index ?? null;
    if (devX != null && dedX != null) return { devX, dedX };
  }
  return { devX: null, dedX: null };
}

function assignConceptNumbers(
  name: string,
  tokens: Token[],
  anchors: Anchors,
): Pick<PayslipConcept, "quantity" | "unitValue" | "earned" | "deducted"> {
  const out: Pick<PayslipConcept, "quantity" | "unitValue" | "earned" | "deducted"> = {
    quantity: null,
    unitValue: null,
    earned: null,
    deducted: null,
  };
  if (tokens.length === 0) return out;

  // Two money columns with a 0 in the one that doesn't apply ("… 900.000 0" earned,
  // "… 0 90.000" deducted): the last two numbers are Devengado and Deducido, wherever
  // they happen to sit on the line.
  if (anchors.devX != null && tokens.length >= 2) {
    const [earned, deducted] = tokens.slice(-2);
    if ((earned.value === 0) !== (deducted.value === 0)) {
      if (earned.value !== 0) out.earned = earned.value;
      else out.deducted = deducted.value;
      const before = tokens.slice(0, -2);
      const quantity = before.find((token) => token.plainSmall);
      out.quantity = quantity?.value ?? null;
      out.unitValue = before.find((token) => token !== quantity)?.value ?? null;
      return out;
    }
  }

  // Known deduction rows keep their small plain numbers as the quantity and their last
  // remaining number as the deduction: its quantity prints close to the amount, leaning
  // into the Devengado column, so position alone would misread it as earned.
  if (isDeductionName(name)) {
    const rest = [...tokens];
    const firstPlain = rest.findIndex((t) => t.plainSmall);
    if (firstPlain >= 0) {
      out.quantity = rest[firstPlain].value;
      rest.splice(firstPlain, 1);
    }
    const last = rest[rest.length - 1];
    if (last) out.deducted = last.value;
    return out;
  }

  // Without the header's anchors ("Devengado"/"Deducido" not found) the shape decides:
  // the row's last number is its money, a small plain number before it is the quantity.
  if (anchors.devX == null) {
    const last = tokens[tokens.length - 1];
    out.earned = last.value;
    const plains = tokens.slice(0, -1).filter((t) => t.plainSmall);
    if (plains.length > 0) out.quantity = plains[0].value;
    const dotted = tokens.slice(0, -1).filter((t) => !t.plainSmall);
    if (dotted.length > 0) out.unitValue = dotted[0].value;
    return out;
  }

  // Every other row: position decides. A number ending at or past the Deducido anchor
  // (the amounts right-align under their labels) is the deduction; one ending at or
  // past the Devengado anchor is the earning; anything left of that is Cantidad /
  // Valor Unitario (the first small plain number is the quantity, the next is the unit).
  let sawLeftQuantity = false;
  for (const token of tokens) {
    if (anchors.dedX != null && token.end >= anchors.dedX - 2) {
      out.deducted = out.deducted ?? token.value;
    } else if (anchors.devX != null && token.end >= anchors.devX - 2) {
      out.earned = out.earned ?? token.value;
    } else if (!sawLeftQuantity && token.plainSmall) {
      out.quantity = token.value;
      sawLeftQuantity = true;
    } else if (out.unitValue == null) {
      out.unitValue = token.value;
    }
  }
  return out;
}

function parseConceptRow(line: string, anchors: Anchors): PayslipConcept | null {
  const tokens = numericTokens(line);
  if (tokens.length === 0) return null;
  const name = line.slice(0, tokens[0].start).trim().replace(/[\s.:,-]+$/, "");
  if (!name) return null;
  // A row whose every number is a plain, separator-free run of 7+ digits is an
  // identity line (a NIT or document number), never a concept: payroll money is
  // printed with dot-grouped thousands or with cents.
  if (tokens.every((t) => /^\d{7,}$/.test(line.slice(t.start, t.end)))) return null;
  return { name, ...assignConceptNumbers(name, tokens, anchors) };
}

// ─── The summary rows ────────────────────────────────────────────────────────

/** A totals row: "Costos del Empleado  Total  4.900.000  1.326.000", or the inline
 *  "Total Devengado 4.900.000 … Total Deducido 1.326.000" spelling. */
function parseTotalRow(line: string, anchors: Anchors): { earned: number | null; deducted: number | null } {
  const inlineDev = /\bDevengado\b/i.exec(line);
  const inlineDed = /\bDeducid\w*/i.exec(line);
  if (inlineDev && inlineDed) {
    const afterDev = numericTokens(line.slice((inlineDev.index ?? 0) + inlineDev[0].length))[0];
    const afterDed = numericTokens(line.slice((inlineDed.index ?? 0) + inlineDed[0].length))[0];
    return { earned: afterDev?.value ?? null, deducted: afterDed?.value ?? null };
  }
  const tokens = numericTokens(line);
  if (tokens.length === 0) return { earned: null, deducted: null };
  // Two numbers on the totals row are the two columns, in order.
  if (tokens.length >= 2) return { earned: tokens[tokens.length - 2].value, deducted: tokens[tokens.length - 1].value };
  const ded = anchors.dedX != null ? tokens.find((t) => t.end >= anchors.dedX! - 2) ?? null : null;
  const rest = tokens.filter((t) => t !== ded);
  return { earned: rest[0]?.value ?? null, deducted: ded?.value ?? null };
}

/** The net row: "Neto Pagado  3.574.000" (also "Neto a Pagar" / "PAGADO NETO"). */
function parseNetRow(line: string): number | null {
  const tokens = numericTokens(line);
  return tokens.length > 0 ? tokens[tokens.length - 1].value : null;
}

// ─── Concept table ───────────────────────────────────────────────────────────

function parseTable(lines: string[]): Figures {
  const anchors = parseAnchors(lines);

  const concepts: PayslipConcept[] = [];
  let totalEarned: number | null = null;
  let totalDeducted: number | null = null;
  let netPaid: number | null = null;
  let tableOpen = false;
  // The summary closes the concept table for good: it prints after every concept, so
  // what follows (footers, dates, page ends) is never read as a concept.
  let tableDone = false;

  for (const [i, line] of lines.entries()) {
    const f = fold(line);
    if (!f) continue;

    // The summary comes after the concepts and closes the table.
    if (/\bTOTAL\b/.test(f) && numericTokens(line).length > 0) {
      const parsed = parseTotalRow(line, anchors);
      totalEarned = totalEarned ?? parsed.earned;
      totalDeducted = totalDeducted ?? parsed.deducted;
      tableOpen = false;
      tableDone = true;
      continue;
    }
    if (/NETO PAGADO|NETO A PAGAR|PAGADO NETO/.test(f)) {
      // Some prints put the amount alone on the next line.
      netPaid = netPaid ?? parseNetRow(line) ?? parseNetRow(lines[i + 1] ?? "");
      continue;
    }

    // The header may omit "Concepto" and start at the figure columns.
    if (!tableOpen && !tableDone && (/\bCONCEPTO\b/.test(f) || (/\bDEVENGADO\b/.test(f) && /\bDEDUCID/.test(f)))) {
      tableOpen = true;
      if (!/\bCONCEPTO\b/.test(f)) continue;
    }
    if (!tableOpen) continue;

    // "Cargo: <title> … Sueldo Básico 4.500.000" annotates the salary row; the salary
    // itself arrives as its own concept row, so the annotation is skipped.
    if (/^CARGO\b/.test(f) || /SUELDO BASICO/.test(f)) continue;
    // The employer block between the header and the concepts repeats name and NIT.
    if (/\bNIT\b|N\.I\.T\.|RAZON SOCIAL/.test(f)) continue;
    // A printed date inside the table region (a page footer) is never a concept.
    if (/(\d{1,2})\/(\d{1,2})\/(\d{4})/.test(line)) continue;

    const concept = parseConceptRow(line, anchors);
    if (concept) concepts.push(concept);
  }

  return { concepts, totalEarned, totalDeducted, netPaid };
}

// ─── The whole statement ─────────────────────────────────────────────────────

// ─── Summary list (label and amount per line, no concept table) ──────────────

/** The labels of the summary print, mapped to the concept name kept. Money in. */
const SUMMARY_EARNINGS: ReadonlyArray<[RegExp, string]> = [
  [/^DEVENGADO\b/, "Sueldo"],
  [/^INCAPACIDAD\b/, "Incapacidad"],
  [/^HORAS EXTRAS?\b/, "Horas extras"],
  [/^AUXILIO DE TRANSPORTE\b/, "Auxilio de transporte"],
  [/^RECARGO NOCTURNO\b/, "Recargo nocturno"],
  [/^TURNOS EXTRAS?\b/, "Turnos extras"],
  [/^OTROS DEVENGADOS\b/, "Otros devengados"],
];
/** Money out. */
const SUMMARY_DEDUCTIONS: ReadonlyArray<[RegExp, string]> = [
  [/^APORTES EPS\b/, "Aportes Salud EPS"],
  [/^APORTES PENSION\b/, "Aportes Pensión"],
  [/^RETENCION EN LA FUENTE\b/, "Retención en la Fuente"],
  [/^FONDO DE SOLIDARIDAD\b/, "Fondo de Solidaridad"],
  [/^PRESTAMOS?\b/, "Préstamos"],
  [/^OTROS DESCUENTOS\b/, "Otros descuentos"],
];

interface Figures {
  concepts: PayslipConcept[];
  totalEarned: number | null;
  totalDeducted: number | null;
  netPaid: number | null;
  /** Set when the layout carries its own period (settlements). */
  period?: { from: string | null; to: string | null };
}

function isSummaryList(folded: string): boolean {
  return folded.includes("TOTAL DEVENGADO") && folded.includes("TOTAL DESCUENTOS") && folded.includes("NETO A PAGAR");
}

function parseSummaryList(lines: string[]): Figures {
  const figures: Figures = { concepts: [], totalEarned: null, totalDeducted: null, netPaid: null };
  let days: number | null = null;
  for (const line of lines) {
    const f = fold(line);
    const value = numericTokens(line).at(-1)?.value ?? null;
    if (value == null) continue;
    if (/^DIAS TRABAJADOS\b/.test(f)) days = value;
    else if (/^TOTAL DEVENGADO\b/.test(f)) figures.totalEarned = value;
    else if (/^TOTAL DESCUENTOS\b/.test(f)) figures.totalDeducted = value;
    else if (/^NETO A PAGAR\b/.test(f)) figures.netPaid = value;
    else if (value !== 0) {
      const earning = SUMMARY_EARNINGS.find(([label]) => label.test(f));
      const deduction = SUMMARY_DEDUCTIONS.find(([label]) => label.test(f));
      if (earning) figures.concepts.push({ name: earning[1], quantity: earning[1] === "Sueldo" ? days : null, unitValue: null, earned: value, deducted: null });
      else if (deduction) figures.concepts.push({ name: deduction[1], quantity: null, unitValue: null, earned: null, deducted: value });
    }
  }
  return figures;
}

// ─── Settlements (prima, vacations): one row of columns and its totals ────────

/** The money columns that close the totals row of each settlement, left to right. */
const SETTLEMENTS = [
  {
    title: /LIQUIDACION PRIMA/,
    columns: [["Prima de Servicios", "earned"], ["Anticipo", "deducted"], ["Otros devengados", "earned"], ["Otros deducidos", "deducted"]],
    // Accrual period: the first two dates of the row.
    periodFrom: 0,
  },
  {
    title: /LIQUIDACION DE VACACIONES/,
    columns: [["Vacaciones", "earned"], ["Anticipo", "deducted"], ["Otros devengados", "earned"], ["Aportes", "deducted"], ["Otros deducidos", "deducted"]],
    // Accrual from/to come first; the days off (leave, end) follow and date the record.
    periodFrom: 2,
  },
] as const;

function settlementOf(folded: string) {
  return folded.includes("VR NETO") ? SETTLEMENTS.find((s) => s.title.test(folded)) : undefined;
}

function parseSettlement(lines: string[], layout: (typeof SETTLEMENTS)[number]): Figures | null {
  const idRow = lines.findIndex((line) => /^\s*\d{6,}\b/.test(line));
  const totalRow = lines.findIndex((line) => /^\s*TOTAL\b/i.test(line));
  if (idRow < 0 || totalRow < idRow) return null;
  const amounts = numericTokens(lines[totalRow]).map((t) => t.value).slice(-(layout.columns.length + 1));
  if (amounts.length !== layout.columns.length + 1) return null;

  const concepts: PayslipConcept[] = [];
  let totalEarned = 0;
  let totalDeducted = 0;
  layout.columns.forEach(([name, side], i) => {
    const value = amounts[i];
    if (value === 0) return;
    if (side === "earned") totalEarned = roundToCents(totalEarned + value);
    else totalDeducted = roundToCents(totalDeducted + value);
    concepts.push({ name, quantity: null, unitValue: null, earned: side === "earned" ? value : null, deducted: side === "deducted" ? value : null });
  });

  const dates = lines
    .slice(idRow, totalRow)
    .flatMap((line) => [...line.matchAll(SLASH_DATE)].map((m) => isoFromToken(m[0])))
    .filter((iso): iso is string => iso != null);
  const start = dates.length >= layout.periodFrom + 2 ? layout.periodFrom : 0;
  return { concepts, totalEarned, totalDeducted, netPaid: amounts[layout.columns.length], period: { from: dates[start] ?? null, to: dates[start + 1] ?? null } };
}

/** True when a text looks like a payroll statement and not any other document. */
export function isPayslipText(text: string): boolean {
  const f = fold(text);
  if (isSummaryList(f) || settlementOf(f)) return true;
  return f.includes("DEVENGADO") && f.includes("DEDUCID") && (f.includes("NETO PAGADO") || /\bTOTAL\b/.test(f));
}

/**
 * Parse a payroll statement from its extracted text. Returns null unless the concept
 * table was found with at least one concept or a net figure.
 */
export function parsePayslipText(text: string): ParsedPayslip | null {
  const lines = text.split("\n");
  const folded = fold(text);
  const settlement = settlementOf(folded);
  const figures = settlement ? parseSettlement(lines, settlement) : isSummaryList(folded) ? parseSummaryList(lines) : parseTable(lines);
  if (!figures) return null;
  const { concepts, totalEarned, totalDeducted, netPaid } = figures;
  const period = figures.period ?? parsePeriod(lines);
  const employer = parseEmployer(lines);

  if (concepts.length === 0 && netPaid == null) return null;

  const warnings: PayslipWarning[] = [];
  if (period.from == null || period.to == null) warnings.push({ code: "periodMissing" });
  if (totalEarned == null && totalDeducted == null && netPaid == null) warnings.push({ code: "totalsMissing" });

  const sumEarned = roundToCents(concepts.reduce((sum, c) => sum + (c.earned ?? 0), 0));
  const sumDeducted = roundToCents(concepts.reduce((sum, c) => sum + (c.deducted ?? 0), 0));
  const same = (a: number, b: number) => Math.abs(roundToCents(a) - roundToCents(b)) < 0.01;
  if (totalEarned != null && !same(totalEarned, sumEarned)) {
    warnings.push({ code: "earnedMismatch", expected: totalEarned, actual: sumEarned });
  }
  if (totalDeducted != null && !same(totalDeducted, sumDeducted)) {
    warnings.push({ code: "deductedMismatch", expected: totalDeducted, actual: sumDeducted });
  }
  if (netPaid != null) {
    const derivedNet = roundToCents((totalEarned ?? sumEarned) - (totalDeducted ?? sumDeducted));
    if (!same(netPaid, derivedNet)) {
      warnings.push({ code: "netMismatch", expected: netPaid, actual: derivedNet });
    }
  }

  return { employer, periodFrom: period.from, periodTo: period.to, concepts, totalEarned, totalDeducted, netPaid, warnings, reconciled: warnings.length === 0 };
}
