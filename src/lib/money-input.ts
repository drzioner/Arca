import { evaluateExpression } from "@/lib/amount-expression";
import { getCurrentCurrency, type SupportedCurrencyCode } from "@/lib/format";

// Shared editing logic for every money input. Amounts are stored in state as text
// (they can be mid-edit or an expression like "12+3"), so formatting has to preserve
// the user's punctuation and keep the caret sane while re-inserting es-CO grouping.
//
// When the app currency is COP, typing "1400000" shows "1.400.000" and decimals use a
// comma ("1.400.000,50"). Other currencies keep their previous behaviour (no grouping
// inserted while typing; both comma and period keep working as before).

export type MoneyInputOptions = {
  currency?: SupportedCurrencyCode;
  allowExpressions?: boolean;
  allowNegative?: boolean;
  maxDecimals?: number;
  /** Convert * / - to × ÷ − (the calculator's operator set). */
  canonicalOperators?: boolean;
  /** Keep a typed period as the decimal comma (non-COP fields that only take a comma). */
  decimalCommaOnly?: boolean;
  /** Previous formatted display value, used to tell existing grouping dots from a newly typed decimal dot. */
  previous?: string;
};

const OPERATOR_CHARS = /^[+\-*/×÷−]$/;
const isAnyOperator = (ch: string) => OPERATOR_CHARS.test(ch);

function isCop(options: MoneyInputOptions): boolean {
  return (options.currency ?? getCurrentCurrency()) === "COP";
}

type Sanitized = {
  text: string;
  /** original index for each kept character in `text` */
  origins: number[];
  /** whether the leading character is a negative sign */
  hasSign: boolean;
};

function sanitize(raw: string, allowExpressions: boolean, allowNegative: boolean): Sanitized {
  let text = "";
  const origins: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (/[\s€$£]/.test(ch)) continue;
    const isDigitOrSep = /[0-9.,]/.test(ch);
    const isOp = OPERATOR_CHARS.test(ch);
    if (isDigitOrSep) {
      text += ch;
      origins.push(i);
      continue;
    }
    if (isOp) {
      if (allowExpressions) {
        text += ch;
        origins.push(i);
        continue;
      }
      // Without expressions, only a leading minus (when allowed) survives.
      if (allowNegative && (ch === "-" || ch === "−") && text.length === 0) {
        text += "-";
        origins.push(i);
      }
      continue;
    }
  }
  let hasSign = false;
  if (allowNegative && (text[0] === "-" || text[0] === "−")) {
    hasSign = true;
    if (text[0] === "−") text = "-" + text.slice(1);
  }
  return { text, origins, hasSign };
}

function sanitizedCaretFor(origins: number[], rawCaret: number): number {
  let caret = 0;
  while (caret < origins.length && origins[caret] < rawCaret) caret++;
  return caret;
}

/** Non-COP keeps the typed digits/separators, stripping whatever the field does not allow. */
function formatPlain(raw: string, options: MoneyInputOptions, caret: number | null): { value: string; caret: number | null } {
  const sanitized = sanitize(raw, options.allowExpressions ?? true, options.allowNegative ?? true);
  const { hasSign } = sanitized;
  const chars = [...sanitized.text];
  let out = "";
  const outOrigins: number[] = [];
  for (let i = 0; i < chars.length; i++) {
    let ch = chars[i];
    const isLeadingSign = hasSign && i === 0;
    if (!isLeadingSign) {
      if (options.canonicalOperators) {
        if (ch === "*") ch = "×";
        else if (ch === "/") ch = "÷";
        else if (ch === "-") ch = "−";
      }
      if (options.decimalCommaOnly && ch === ".") ch = ",";
    }
    out += ch;
    outOrigins.push(sanitized.origins[i]);
  }
  return {
    value: out,
    caret: caret == null ? null : sanitizedCaretFor(outOrigins, caret),
  };
}

type SegmentResult = {
  out: string;
  /** [sanitized index, local output index] for characters the user typed that survive */
  maps: [number, number][];
};

function formatCopSegment(
  text: string,
  start: number,
  end: number,
  protectedDot: (index: number) => boolean,
  maxDecimals: number,
): SegmentResult {
  const seg = text.slice(start, end);
  const commas: number[] = [];
  const dots: number[] = [];
  for (let i = 0; i < seg.length; i++) {
    if (seg[i] === ",") commas.push(i);
    else if (seg[i] === ".") dots.push(i);
  }

  let decimalPos = -1;
  let decimalChar: "," | "." | null = null;

  // A second separator typed after the decimals ("1.400,50,") is noise; taking it as the
  // decimal mark would multiply the amount by a hundred.
  const extra = /,\d+[.,]$/.exec(seg);
  if (extra) {
    decimalChar = ",";
    decimalPos = extra.index;
  } else if (commas.length && dots.length) {
    const lastComma = commas[commas.length - 1];
    const lastDot = dots[dots.length - 1];
    if (lastComma > lastDot) {
      decimalChar = ",";
      decimalPos = lastComma;
    } else if (protectedDot(start + lastDot)) {
      // A protected grouping dot after a comma cannot be a decimal separator; the
      // comma stays the decimal marker.
      decimalChar = ",";
      decimalPos = lastComma;
    } else {
      decimalChar = ".";
      decimalPos = lastDot;
    }
  } else if (commas.length) {
    if (commas.length >= 2 && /^\d{1,3}(,\d{3})+$/.test(seg)) {
      decimalChar = null;
    } else {
      decimalChar = ",";
      decimalPos = commas[commas.length - 1];
    }
  } else if (dots.length) {
    const unprotected = dots.filter((d) => !protectedDot(start + d));
    if (unprotected.length === 0) {
      decimalChar = null;
    } else if (unprotected.length === dots.length && /^\d{1,3}(\.\d{3})+$/.test(seg)) {
      // All new dots and shaped like es-CO grouping: pasted "1.400.000".
      decimalChar = null;
    } else {
      decimalChar = ".";
      decimalPos = unprotected[unprotected.length - 1];
    }
  }

  type Entry = { index: number; digit: string };
  const intEntries: Entry[] = [];
  const decEntries: Entry[] = [];
  for (let i = 0; i < seg.length; i++) {
    const ch = seg[i];
    if (i === decimalPos) continue;
    if (ch === "," || ch === ".") continue;
    if (decimalPos >= 0 && i > decimalPos) decEntries.push({ index: start + i, digit: ch });
    else intEntries.push({ index: start + i, digit: ch });
  }

  // Drop redundant leading zeroes, keeping one zero when the number is just zero.
  let skipLeading = 0;
  while (skipLeading < intEntries.length - 1 && intEntries[skipLeading].digit === "0") skipLeading++;
  const keptInt = intEntries.slice(skipLeading);
  const keptDec = decEntries.slice(0, Math.max(0, maxDecimals));

  const outChars: string[] = [];
  const maps: [number, number][] = [];
  for (let i = 0; i < keptInt.length; i++) {
    if (i > 0 && (keptInt.length - i) % 3 === 0) outChars.push(".");
    const pos = outChars.length;
    outChars.push(keptInt[i].digit);
    maps.push([keptInt[i].index, pos]);
  }
  if (decimalChar) {
    if (keptInt.length === 0) outChars.push("0");
    const pos = outChars.length;
    outChars.push(",");
    maps.push([start + decimalPos, pos]);
    for (let i = 0; i < keptDec.length; i++) {
      const posDec = outChars.length;
      outChars.push(keptDec[i].digit);
      maps.push([keptDec[i].index, posDec]);
    }
  } else if (keptInt.length === 0) {
    // Empty segment stays empty.
  }
  return { out: outChars.join(""), maps };
}

/**
 * Format a money field as the user edits it. Returns the formatted value and the
 * caret position in that value (when a caret was supplied). `previous` is the
 * previously displayed value, so deleting a digit from "1.400" keeps its dot grouped
 * instead of re-reading "1.40" as a decimal.
 */
export function formatMoneyInputWithCaret(
  raw: string,
  caret: number | null,
  options: MoneyInputOptions = {},
): { value: string; caret: number | null } {
  const allowExpr = options.allowExpressions ?? true;
  const allowNeg = options.allowNegative ?? true;
  const maxDecimals = options.maxDecimals ?? 2;

  if (!isCop(options)) {
    return formatPlain(raw, options, caret);
  }

  const { text, origins } = sanitize(raw, allowExpr, allowNeg);
  const previousSanitized = options.previous != null ? sanitize(options.previous, allowExpr, allowNeg).text : "";
  let prefix = 0;
  while (prefix < previousSanitized.length && prefix < text.length && previousSanitized[prefix] === text[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < previousSanitized.length - prefix &&
    suffix < text.length - prefix &&
    previousSanitized[previousSanitized.length - 1 - suffix] === text[text.length - 1 - suffix]
  ) {
    suffix++;
  }
  const protectedDot = (i: number) => {
    if (text[i] !== ".") return false;
    if (i < prefix) return previousSanitized[i] === ".";
    if (i >= text.length - suffix) {
      const prevIndex = previousSanitized.length - (text.length - i);
      return prevIndex >= 0 && previousSanitized[prevIndex] === ".";
    }
    return false;
  };

  let sign = "";
  let bodyStart = 0;
  if (allowNeg && (text[0] === "-" || text[0] === "−")) {
    sign = "-";
    bodyStart = 1;
  }

  const out: string[] = [];
  const sigMap = new Map<number, number>();
  if (sign) {
    sigMap.set(0, 0);
    out.push(sign);
  }

  let cursor = bodyStart;
  while (cursor < text.length) {
    const ch = text[cursor];
    if (allowExpr && OPERATOR_CHARS.test(ch)) {
      let op = ch === "−" ? "−" : ch;
      if (options.canonicalOperators) {
        if (op === "*") op = "×";
        else if (op === "/") op = "÷";
        else if (op === "-") op = "−";
      }
      sigMap.set(cursor, out.length);
      out.push(op);
      cursor++;
      continue;
    }
    if (/[0-9.,]/.test(ch)) {
      let end = cursor;
      while (end < text.length && /[0-9.,]/.test(text[end])) end++;
      const seg = formatCopSegment(text, cursor, end, protectedDot, maxDecimals);
      const base = out.length;
      out.push(seg.out);
      for (const [rawIdx, localPos] of seg.maps) sigMap.set(rawIdx, base + localPos);
      cursor = end;
      continue;
    }
    cursor++;
  }

  const value = out.join("");
  let outCaret: number | null = null;
  if (caret != null) {
    const sc = Math.min(sanitizedCaretFor(origins, caret), text.length);
    if (sc >= text.length) outCaret = value.length;
    else {
      let pos = 0;
      for (const [rawIdx, outPos] of sigMap) {
        if (rawIdx < sc) pos = Math.max(pos, outPos + 1);
      }
      outCaret = Math.min(pos, value.length);
    }
  }
  return { value, caret: outCaret };
}

export function formatMoneyInput(raw: string, options: MoneyInputOptions = {}): string {
  return formatMoneyInputWithCaret(raw, null, options).value;
}

function normalizeNumberSegment(typed: string, currency: SupportedCurrencyCode): string {
  // The same noise formatCopSegment ignores: a separator typed after the decimals.
  const seg = typed.replace(/(,\d+)[.,]+$/, "$1");
  const hasComma = seg.includes(",");
  const hasDot = seg.includes(".");
  let intPart = "";
  let decPart = "";

  if (hasComma && hasDot) {
    const lastComma = seg.lastIndexOf(",");
    const lastDot = seg.lastIndexOf(".");
    if (lastComma > lastDot) {
      intPart = seg.slice(0, lastComma).replace(/[.,]/g, "");
      decPart = seg.slice(lastComma + 1).replace(/[.,]/g, "");
    } else {
      intPart = seg.slice(0, lastDot).replace(/[.,]/g, "");
      decPart = seg.slice(lastDot + 1).replace(/[.,]/g, "");
    }
  } else if (hasComma) {
    const commas = seg.split(",").length - 1;
    if (commas >= 2) {
      if (!/^\d{1,3}(,\d{3})+$/.test(seg)) return "";
      intPart = seg.replace(/,/g, "");
    } else {
      const last = seg.lastIndexOf(",");
      intPart = seg.slice(0, last).replace(/,/g, "");
      decPart = seg.slice(last + 1).replace(/,/g, "");
    }
  } else if (hasDot) {
    const dotCount = seg.split(".").length - 1;
    if (/^\d{1,3}(\.\d{3})+$/.test(seg) && (currency === "COP" || dotCount >= 2)) {
      intPart = seg.replace(/\./g, "");
    } else if (dotCount > 1) {
      return "";
    } else {
      const last = seg.lastIndexOf(".");
      intPart = seg.slice(0, last).replace(/\./g, "");
      decPart = seg.slice(last + 1).replace(/\./g, "");
    }
  } else {
    intPart = seg;
  }

  intPart = intPart.replace(/\D/g, "");
  decPart = decPart.replace(/\D/g, "");
  intPart = intPart.replace(/^0+(?=\d)/, "");
  if (!intPart && !decPart) return "";
  if (decPart) return `${intPart || "0"}.${decPart}`;
  return intPart || "0";
}

/**
 * Parse a typed money value (possibly grouped with es-CO dots and/or containing an
 * expression) into a number. "1.400.000" is always one million four hundred thousand,
 * never 1.4. Returns null when empty or invalid.
 */
export function parseMoneyInput(
  raw: string,
  options: { allowExpressions?: boolean; allowNegative?: boolean; currency?: SupportedCurrencyCode } = {},
): number | null {
  const allowExpr = options.allowExpressions ?? true;
  const allowNeg = options.allowNegative ?? true;
  const currency = options.currency ?? getCurrentCurrency();
  let s = raw.replace(/[\s€$£]/g, "");
  if (!s) return null;

  let negative = false;
  if (s[0] === "-" || s[0] === "−") {
    if (!allowNeg) return null;
    negative = true;
    s = s.slice(1);
  }
  if (!s) return null;

  const tokens: string[] = [];
  let buffer = "";
  const flush = () => {
    if (!buffer) return false;
    const normalized = normalizeNumberSegment(buffer, currency);
    if (!normalized) return false;
    tokens.push(normalized);
    buffer = "";
    return true;
  };

  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (/[0-9.,]/.test(ch)) {
      buffer += ch;
      continue;
    }
    if (isAnyOperator(ch)) {
      if (!allowExpr) return null;
      const chNorm = ch === "−" ? "-" : ch;
      // A leading operator other than a sign is invalid; a second operator with no
      // number in between is invalid too (evaluateExpression's own behaviour).
      if (!flush()) return null;
      tokens.push(chNorm);
      continue;
    }
    return null;
  }
  if (buffer) {
    if (!flush()) return null;
  } else if (tokens.length > 0 && isAnyOperator(tokens[tokens.length - 1])) {
    // Allow a trailing operator while typing, matching evaluateExpression.
    tokens.pop();
  }
  if (tokens.length === 0) return null;
  if (!tokens.some((t) => !isAnyOperator(t))) return null;
  // In a sum the leading minus belongs to the first number only: -1000+500 is -500.
  if (negative && tokens.length > 1) {
    tokens.unshift("0", "-");
    negative = false;
  }

  const result = evaluateExpression(tokens.join(""));
  if (result == null) return null;
  return negative ? -result : result;
}

/** True when the string contains a binary operator between numbers (a typed sum). */
export function hasMoneyExpression(raw: string): boolean {
  return /\d\s*[+\-*/×÷−]\s*\d/.test(raw);
}
