// Pulls the paid total in Colombian pesos out of a transcribed receipt or payment
// screenshot. Pure and database-free so the scan route, tests and future callers share it.

export type ReceiptTotal =
  | { ok: true; amount: number; source: "same-line" | "next-line" }
  | { ok: false; reason: "no-label-amount" | "ambiguous-amount"; candidate?: string };

type ParsedAmount = { ok: true; amount: number } | { ok: false; reason: string };

const LABEL_RE =
  /(?:^|[^\p{L}])(total\s+transferido|valor\s+a\s+transferir|valor\s+enviado|total\s+pagado|cu[aá]nta\s+plata|total|valor|monto|cu[aá]nto|cuanto)(?![\p{L}])/iu;

const NUMBER_RE = /\$?\s*(\d[\d.,]*)/;

function stripTrailingSeparators(token: string): string {
  return token.replace(/[.,]+$/, "");
}

function thousandsOk(groups: string[]): boolean {
  if (groups.length < 2) return false;
  if (!/^\d{1,3}$/.test(groups[0])) return false;
  return groups.slice(1).every((group) => /^\d{3}$/.test(group));
}

/**
 * Normalizes a COP amount token. Accepts optional "$" prefix and strips trailing
 * punctuation. Returns "empty" when there is nothing left and "ambiguous" when the
 * separators do not match one of the accepted Colombian formats.
 */
export function parseCopAmount(token: string): ParsedAmount {
  const cleaned = stripTrailingSeparators(token.trim().replace(/^\$\s*/, "").trim());
  if (!cleaned) return { ok: false, reason: "empty" };
  if (!/^\d[\d.,]*$/.test(cleaned)) return { ok: false, reason: "ambiguous" };

  const hasDot = cleaned.includes(".");
  const hasComma = cleaned.includes(",");

  if (!hasDot && !hasComma) {
    const amount = Number(cleaned);
    return Number.isFinite(amount) ? { ok: true, amount } : { ok: false, reason: "ambiguous" };
  }

  if (hasDot && hasComma) {
    const lastDot = cleaned.lastIndexOf(".");
    const lastComma = cleaned.lastIndexOf(",");
    const decimalIndex = Math.max(lastDot, lastComma);
    const decimalPart = cleaned.slice(decimalIndex + 1);
    if (!/^\d{2}$/.test(decimalPart)) return { ok: false, reason: "ambiguous" };

    const decimalSep = cleaned[decimalIndex];
    const thousandsSep = decimalSep === "." ? "," : ".";
    const integerPart = cleaned.slice(0, decimalIndex);
    if (!integerPart || integerPart.includes(decimalSep)) return { ok: false, reason: "ambiguous" };

    const groups = integerPart.split(thousandsSep);
    if (!thousandsOk(groups)) return { ok: false, reason: "ambiguous" };
    const amount = Number(`${groups.join("")}.${decimalPart}`);
    return Number.isFinite(amount) ? { ok: true, amount } : { ok: false, reason: "ambiguous" };
  }

  if (hasComma) {
    const groups = cleaned.split(",");
    if (groups.length === 2 && /^\d{2}$/.test(groups[1])) {
      const amount = Number(`${groups[0]}.${groups[1]}`);
      return Number.isFinite(amount) ? { ok: true, amount } : { ok: false, reason: "ambiguous" };
    }
    if (thousandsOk(groups)) {
      const amount = Number(groups.join(""));
      return Number.isFinite(amount) ? { ok: true, amount } : { ok: false, reason: "ambiguous" };
    }
    return { ok: false, reason: "ambiguous" };
  }

  const groups = cleaned.split(".");
  if (!thousandsOk(groups)) return { ok: false, reason: "ambiguous" };
  const amount = Number(groups.join(""));
  return Number.isFinite(amount) ? { ok: true, amount } : { ok: false, reason: "ambiguous" };
}

/**
 * Finds the total in two passes: first the rest of a line with a label, then the two
 * lines after it. Unparseable numbers are reported as "ambiguous-amount" with the token.
 */
export function extractReceiptTotal(text: string): ReceiptTotal {
  const lines = text.split(/\r?\n/);
  let ambiguousCandidate: string | undefined;

  for (const line of lines) {
    const label = LABEL_RE.exec(line);
    if (!label) continue;
    const rest = line.slice(label.index + label[0].length);
    const match = NUMBER_RE.exec(rest);
    if (!match) continue;
    const token = stripTrailingSeparators(match[1]);
    const parsed = parseCopAmount(token);
    if (parsed.ok) return { ok: true, amount: parsed.amount, source: "same-line" };
    ambiguousCandidate ??= token;
  }

  for (let i = 0; i < lines.length; i++) {
    if (!LABEL_RE.test(lines[i])) continue;
    for (let offset = 1; offset <= 2 && i + offset < lines.length; offset++) {
      const match = NUMBER_RE.exec(lines[i + offset]);
      // A bare integer on the next line is usually a date, a phone or a quantity, not the
      // amount: only "$" or a thousands/decimal separator counts when the label is above.
      if (!match || !(match[0].includes("$") || /[.,]/.test(match[1]))) continue;
      const token = stripTrailingSeparators(match[1]);
      const parsed = parseCopAmount(token);
      if (parsed.ok) return { ok: true, amount: parsed.amount, source: "next-line" };
      return { ok: false, reason: "ambiguous-amount", candidate: token };
    }
  }

  if (ambiguousCandidate !== undefined) {
    return { ok: false, reason: "ambiguous-amount", candidate: ambiguousCandidate };
  }
  return { ok: false, reason: "no-label-amount" };
}
