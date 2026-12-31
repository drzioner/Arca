// Deterministic parser for Colombian supermarket receipt transcripts (Ara, D1,
// SAO/Olímpica and a generic fallback). Pure, free of database and network: every number
// it returns comes straight from the text, with arithmetic checks flagging suspicious
// rows instead of silently rewriting them.

export type ReceiptChain = "ara" | "d1" | "olimpica" | "generic";
export type ReceiptReviewReason = "line_math_mismatch" | "duplicate_row" | "missing_price";

export interface ParsedReceiptItem {
  eanCode: string | null;
  rawName: string;
  productName: string;
  quantity: number;
  unit: string | null;
  unitPrice: number | null;
  discount: number;
  total: number;
  taxRate: number | null;
  needsReview: boolean;
  reviewReason: string | null;
}

export interface ParsedReceipt {
  chain: ReceiptChain;
  declaredTotal: number | null;
  /** Sales tax printed on the receipt (already included in the totals), never added on top. */
  declaredTax: number | null;
  expectedTotal: number | null;
  itemsSum: number;
  diff: number | null;
  sumMatches: boolean | null;
  items: ParsedReceiptItem[];
}

const MONEY_TOLERANCE_FLOOR = 50;
const MONEY_TOLERANCE_RATIO = 0.02;
const SUM_TOLERANCE = 1;

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/**
 * Parses a Colombian peso amount token. A 3-digit group after `.` or `,` is thousands
 * (`3.000` = 3000, `3,550` = 3550, `280,410` = 280410); one or two trailing digits are
 * decimals (`1.234,56` = 1234.56). With a single separator, three trailing digits after
 * four or more leading digits are decimals too (`1234.500` = 1234.5): a thousands group
 * never holds more than three digits. Returns null when the token is not an amount.
 */
export function parseCopAmount(raw: string): number | null {
  if (typeof raw !== "string") return null;
  let cleaned = raw.trim().replace(/^\$\s*/, "").replace(/^(COP)\s*/i, "").trim();
  cleaned = cleaned.replace(/[.,]+$/, "");
  if (!cleaned) return null;

  let negative = false;
  if (cleaned.startsWith("-") || cleaned.startsWith("\u2212")) {
    negative = true;
    cleaned = cleaned.slice(1).trim();
  }
  if (!/^\d[\d.,]*$/.test(cleaned)) return null;

  const hasDot = cleaned.includes(".");
  const hasComma = cleaned.includes(",");

  let amount: number | null = null;
  if (hasDot && hasComma) {
    const lastDot = cleaned.lastIndexOf(".");
    const lastComma = cleaned.lastIndexOf(",");
    const decimalIndex = Math.max(lastDot, lastComma);
    const decimalPart = cleaned.slice(decimalIndex + 1);
    if (!/^\d{1,2}$/.test(decimalPart)) return null;
    const decimalSep = cleaned[decimalIndex];
    const thousandsSep = decimalSep === "." ? "," : ".";
    const integerPart = cleaned.slice(0, decimalIndex);
    if (!integerPart || integerPart.includes(decimalSep)) return null;
    const groups = integerPart.split(thousandsSep);
    if (groups.length < 1 || !/^\d{1,3}$/.test(groups[0])) return null;
    if (groups.slice(1).some((group) => !/^\d{3}$/.test(group))) return null;
    amount = Number(`${groups.join("")}.${decimalPart}`);
  } else if (hasDot || hasComma) {
    const sep = hasDot ? "." : ",";
    const groups = cleaned.split(sep);
    if (groups.some((group) => !/^\d+$/.test(group))) return null;
    if (groups.length > 2) {
      if (!/^\d{1,3}$/.test(groups[0])) return null;
      if (groups.slice(1).some((group) => !/^\d{3}$/.test(group))) return null;
      amount = Number(groups.join(""));
    } else {
      const left = groups[0];
      const right = groups[1];
      if (right.length === 3 && left.length <= 3) {
        amount = Number(`${left}${right}`);
      } else if (right.length >= 1 && right.length <= 2) {
        amount = Number(`${left}.${right}`);
      } else if (right.length === 3 && left.length > 3) {
        amount = Number(`${left}.${right}`);
      } else {
        return null;
      }
    }
  } else {
    amount = Number(cleaned);
  }

  if (amount == null || !Number.isFinite(amount)) return null;
  return negative ? -amount : amount;
}

/** A receipt barcode is 8 to 14 digits, nothing else. */
export function normalizeEan(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const trimmed = String(raw).trim();
  if (!/^\d{8,14}$/.test(trimmed)) return null;
  return trimmed;
}

/** GS1 restricted-circulation prefixes 200-299 (also 02xx as GTIN-14): store-specific barcodes. */
export function isInStoreEan(ean: string): boolean {
  return (ean.length === 13 && /^2\d{2}/.test(ean)) || (ean.length === 14 && /^02\d{2}/.test(ean));
}

/**
 * Scope of a product_catalog entry: global barcodes share scope "", while in-store
 * barcodes are keyed by chain ("ara", "d1", or a merchant/description slug) so one
 * chain's internal code never resolves to another store's product.
 */
export function catalogScopeForEan(
  ean: string,
  ctx: { chain?: ReceiptChain; merchant?: string | null; description?: string | null },
): string {
  if (!isInStoreEan(ean)) return "";
  if (ctx.chain === "ara" || ctx.chain === "d1" || ctx.chain === "olimpica") return ctx.chain;
  const text = `${ctx.merchant ?? ""} ${ctx.description ?? ""}`.trim();
  if (ARA_MENTION.test(text)) return "ara";
  if (D1_MENTION.test(text)) return "d1";
  if (OLIMPICA_MENTION.test(text) || SAO_NIT_RE.test(text)) return "olimpica";
  const slug = (ctx.merchant?.trim() || ctx.description || "")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return slug || "unknown";
}

/** Readable fallback name for a printed receipt line when AI cleanup is absent or rejected. */
export function formatRawProductName(rawName: string): string {
  const collapsed = rawName.replace(/\s+/g, " ").trim();
  const withoutTax = collapsed.replace(/\s+[A-Z]$/, "");
  const cleaned =
    withoutTax !== collapsed && (withoutTax.match(/\p{L}/gu) ?? []).length >= 3 ? withoutTax : collapsed;
  const lower = cleaned.toLowerCase();
  return lower ? lower.charAt(0).toUpperCase() + lower.slice(1) : lower;
}

const CLEANUP_IGNORE_TOKENS = new Set([
  "c", "j", "x", "un", "kg", "gr", "ml", "lt", "g", "l", "de", "la", "el", "en", "y", "con",
]);

function cleanupTokens(text: string): string[] {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function isSubsequence(abbr: string, word: string): boolean {
  let i = 0;
  for (let j = 0; j < word.length && i < abbr.length; j++) {
    if (word[j] === abbr[i]) i++;
  }
  return i === abbr.length;
}

/** True when two words differ by at most one insertion, deletion or substitution. */
function isOneEditAway(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  if (a.length === b.length) {
    let diffs = 0;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i] && ++diffs > 1) return false;
    }
    return true;
  }
  const [shorter, longer] = a.length < b.length ? [a, b] : [b, a];
  let i = 0;
  let j = 0;
  let skipped = false;
  while (i < shorter.length && j < longer.length) {
    if (shorter[i] === longer[j]) {
      i++;
      j++;
    } else if (skipped) {
      return false;
    } else {
      skipped = true;
      j++;
    }
  }
  return true;
}

function tokenMatchesCleanup(rawTok: string, cleanTokens: string[]): boolean {
  return cleanTokens.some((c) => {
    if (c === rawTok) return true;
    // Whole-token prefix: the raw abbreviation expands into the full word
    // (ALUMI -> aluminio, TOMAT -> tomate, BOLS -> bolsa) but a different word
    // sharing only the first letters never matches (LECHE -> lechuga).
    if (rawTok.length >= 3 && c.startsWith(rawTok)) return true;
    // Whole-token prefix the other way: the cleanup dropped a suffix
    // (COSTALI -> costal).
    if (c.length >= 4 && rawTok.startsWith(c)) return true;
    if (
      rawTok.length >= 3 &&
      rawTok.length <= 6 &&
      c.length >= rawTok.length &&
      rawTok[0] === c[0] &&
      isSubsequence(rawTok, c)
    ) {
      return true;
    }
    // OCR misreads one character in a word (e.g. LECDE for LECHE).
    if (rawTok.length >= 4 && c.length >= 4 && isOneEditAway(rawTok, c)) return true;
    return false;
  });
}

/**
 * Guards local-model name cleanup against hallucinated category swaps: anchor words
 * (raw tokens of 5+ letters and the first token of 3+ letters) must still be recognizable
 * in the suggested name, so CAMARON PRECOC cannot become "Carne de mariscos".
 */
export function isPlausibleCleanupName(rawName: string, cleanedName: string): boolean {
  const trimmed = cleanedName.trim();
  if (!trimmed || trimmed.length > 120) return false;
  const cleanTokens = cleanupTokens(trimmed);
  if (cleanTokens.length === 0) return false;

  const tokens = cleanupTokens(rawName);
  while (tokens.length > 0 && CLEANUP_IGNORE_TOKENS.has(tokens[tokens.length - 1])) {
    tokens.pop();
  }
  if (tokens.length === 0) return false;

  for (const token of tokens) {
    if (token.length >= 5 && !tokenMatchesCleanup(token, cleanTokens)) return false;
  }
  const firstAnchor = tokens.find((token) => token.length >= 3);
  if (firstAnchor && !tokenMatchesCleanup(firstAnchor, cleanTokens)) return false;
  return true;
}

/**
 * Removes personal identifiers (C.C., IDENTIFICACION, CLIENTE) from a receipt header
 * before any OCR text is logged or sent to an optional local text model.
 */
export function redactReceiptHeader(text: string): string {
  const labelRe = /\b(C\.?\s*C\.?|IDENTIFICACI[OÓ]N|IDENTIFICACION|CLIENTE)(?![A-Za-z])/i;
  return text
    .split(/\r?\n/)
    .map((line) => {
      const match = labelRe.exec(line);
      if (!match || match.index == null) return line;
      const prefix = line.slice(0, match.index);
      const label = match[0].replace(/\s+/g, " ").trim();
      return `${prefix}${label}: [REDACTED]`;
    })
    .join("\n");
}

function normalizeName(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

const OLIMPICA_MENTION = /\b(ol[ií]mpica|sao\s*\d+|puntos\s+ol[ií]mpica)\b/i;
const SAO_NIT_RE = /NIT.*890\.?107\.?487/i;

export function detectReceiptChain(text: string): ReceiptChain {
  if (/TIENDAS?\s*ARA\b/i.test(text) || /\bJERONIMO\b/i.test(text) || text.includes("900480569")) return "ara";
  if (/\bD1\s*SAS\b/i.test(text) || /\bTIENDAS?\s*D1\b/i.test(text) || text.includes("900276962")) return "d1";
  if (OLIMPICA_MENTION.test(text) || SAO_NIT_RE.test(text)) return "olimpica";
  return "generic";
}

function lineTolerance(total: number): number {
  return Math.max(MONEY_TOLERANCE_FLOOR, Math.abs(total) * MONEY_TOLERANCE_RATIO);
}

function lineMathMatches(item: Pick<ParsedReceiptItem, "quantity" | "unitPrice" | "discount" | "total">): boolean {
  if (item.unitPrice == null || item.quantity <= 0) return true;
  const tolerance = lineTolerance(item.total);
  const gross = item.quantity * item.unitPrice;
  return (
    Math.abs(gross - item.discount - item.total) <= tolerance ||
    Math.abs(gross - item.total) <= tolerance
  );
}

function makeItem(input: {
  eanCode: string | null;
  rawName: string;
  quantity: number;
  unit: string | null;
  unitPrice: number | null;
  discount?: number;
  total: number;
  taxRate?: number | null;
}): ParsedReceiptItem {
  const rawName = normalizeName(input.rawName);
  return {
    eanCode: normalizeEan(input.eanCode),
    rawName,
    productName: rawName,
    quantity: input.quantity,
    unit: input.unit,
    unitPrice: input.unitPrice,
    discount: input.discount ?? 0,
    total: round2(input.total),
    taxRate: input.taxRate ?? null,
    needsReview: false,
    reviewReason: null,
  };
}

const GLUED_QTY_UNIT = /^(\d+(?:[.,]\d+)?)([A-Za-z]{1,4})$/;
const GLUED_TAX_QTY_UNIT = /^([A-Z])(\d+(?:[.,]\d+)?)([A-Za-z]{1,4})$/;

/** Splits an OCR-glued quantity+unit token ("2UN", "0,5KG"); null when it is not one. */
function splitGluedQtyUnit(token: string): { quantity: string; unit: string } | null {
  const match = GLUED_QTY_UNIT.exec(token);
  return match ? { quantity: match[1], unit: match[2] } : null;
}

/** Splits a receipt line into tokens, dropping Markdown table pipes so the chain
 * layouts survive OCR transcripts pasted as Markdown tables. */
function tokenizeLine(line: string): string[] {
  return line.replace(/\|/g, " ").trim().split(/\s+/).filter(Boolean);
}

interface TaxedTail {
  taxToken: string | null;
  quantity: number;
  unit: string;
  unitPrice: number;
  total: number;
  /** How many tail tokens the matched form consumed. */
  tailLength: number;
}

/**
 * Parses the money tail of an Ara-like line, with or without the separate tax token:
 * `[tax] qty unit unitPrice total` first, then `qty unit unitPrice total`. The tax
 * token may be a single-letter flag ("C") or a printed rate ("19"). `tailLength` says
 * how many tokens it consumed, so the product name is whatever comes before them.
 */
function parseTaxedTail(tail: string[]): TaxedTail | null {
  if (tail.length >= 5) {
    const [taxToken, qtyToken, unitToken, priceToken, totalToken] = tail.slice(-5);
    const quantity = parseCopAmount(qtyToken);
    const unitPrice = parseCopAmount(priceToken);
    const total = parseCopAmount(totalToken);
    if (
      /^[A-Z0-9]{1,3}$/.test(taxToken) &&
      /^[A-Za-z]{1,4}$/.test(unitToken) &&
      quantity != null && quantity > 0 &&
      unitPrice != null && total != null
    ) {
      return { taxToken, quantity, unit: unitToken, unitPrice, total, tailLength: 5 };
    }
  }
  const [qtyToken, unitToken, priceToken, totalToken] = tail.slice(-4);
  const quantity = parseCopAmount(qtyToken);
  const unitPrice = parseCopAmount(priceToken);
  const total = parseCopAmount(totalToken);
  if (!/^[A-Za-z]{1,4}$/.test(unitToken)) return null;
  if (quantity == null || quantity <= 0 || unitPrice == null || total == null) return null;
  return { taxToken: null, quantity, unit: unitToken, unitPrice, total, tailLength: 4 };
}

function findAraItem(line: string): ParsedReceiptItem | null {
  const rawTokens = tokenizeLine(line);
  if (rawTokens.length < 6) return null;
  if (!/^\d{1,4}$/.test(rawTokens[0])) return null;
  const ean = normalizeEan(rawTokens[1]);
  if (!ean) return null;

  // OCR and Markdown tables glue quantity and unit ("1UN", "2UN", "1KG", "0,5KG"),
  // and sometimes a single-letter tax flag in front of them ("C1UN"), near the line's end.
  const tokens: string[] = [];
  for (let i = 0; i < rawTokens.length; i++) {
    const token = rawTokens[i];
    if (i >= rawTokens.length - 4) {
      const withTax = GLUED_TAX_QTY_UNIT.exec(token);
      if (withTax) {
        tokens.push(withTax[1], withTax[2], withTax[3]);
        continue;
      }
      const glued = splitGluedQtyUnit(token);
      if (glued) {
        tokens.push(glued.quantity, glued.unit);
        continue;
      }
    }
    tokens.push(token);
  }
  if (tokens.length < 7) return null;

  const tail = parseTaxedTail(tokens.slice(2));
  if (!tail) return null;
  const rawName = tokens.slice(2, tokens.length - tail.tailLength).join(" ");
  if (!rawName || !/\p{L}/u.test(rawName)) return null;
  const numericTax = tail.taxToken != null && /^\d{1,2}$/.test(tail.taxToken) ? Number(tail.taxToken) : null;
  return makeItem({
    eanCode: ean,
    rawName,
    quantity: tail.quantity,
    unit: tail.unit.toUpperCase(),
    unitPrice: tail.unitPrice,
    total: tail.total,
    taxRate: numericTax != null && numericTax <= 100 ? numericTax : null,
  });
}

function findD1Item(line: string): ParsedReceiptItem | null {
  const tokens = tokenizeLine(line);
  if (!/^\d{1,4}$/.test(tokens[0] ?? "")) return null;
  // OCR glues quantity and unit at D1's quantity position ("2UN", "0,5KG"): the unit
  // travels with the quantity and every following token shifts one position left.
  const glued = splitGluedQtyUnit(tokens[1] ?? "");
  if (tokens.length < (glued ? 6 : 7)) return null;
  const quantityToken = glued ? glued.quantity : tokens[1];
  const unitToken = glued ? glued.unit : tokens[2];
  const unitPriceIndex = glued ? 2 : 3;
  const eanIndex = glued ? 3 : 4;
  const quantity = parseCopAmount(quantityToken);
  if (quantity == null || quantity <= 0) return null;
  if (!/^[A-Za-z]{1,4}$/.test(unitToken)) return null;
  const unitPrice = parseCopAmount(tokens[unitPriceIndex]);
  if (unitPrice == null) return null;
  const ean = normalizeEan(tokens[eanIndex]);
  if (!ean) return null;

  const rest = tokens.slice(eanIndex + 1);
  if (rest.length < 2) return null;

  let taxId: string | null = null;
  let totalToken = rest[rest.length - 1];
  let descTokens = rest.slice(0, -1);
  const maybeTax = rest[rest.length - 1];
  if (rest.length >= 3 && /^([A-Z]|[0-9])$/i.test(maybeTax) && parseCopAmount(rest[rest.length - 2]) != null) {
    taxId = maybeTax.toUpperCase();
    totalToken = rest[rest.length - 2];
    descTokens = rest.slice(0, -2);
  }
  const total = parseCopAmount(totalToken);
  if (total == null) return null;
  const rawName = descTokens.join(" ");
  if (!rawName || !/\p{L}/u.test(rawName)) return null;
  const numericTax = taxId != null && /^\d$/.test(taxId) ? Number(taxId) : null;
  return makeItem({
    eanCode: ean,
    rawName,
    quantity,
    unit: unitToken.toUpperCase(),
    unitPrice,
    total,
    taxRate: numericTax,
  });
}

const OLIMPICA_HEAD_RE = /^\s*(\d{2,8})\s+(.+?)\s*$/;
const OLIMPICA_TAIL_RE = /^\s*(\d{1,4})\s+(un|kg)\s+([\d.,]+)\s+([\d.,]+)\s+([\d.,]+)\s*$/i;
const OLIMPICA_DISCOUNT_RE = /^\s*\d{2,8}\s+AHORRO\b.*?([\d.,]+)-\s*$/i;
const OLIMPICA_FINAL_RE = /^\s*PRECIO\s+FINAL\s+([\d.,]+)/i;
const OLIMPICA_TOTAL_RE = /\bSUBTOTAL\s*\/\s*TOTAL\b[^\d]*([\d.,]+)/i;

/** Reads SAO/Olímpica 2-line items and folds their 2-line AHORRO discount blocks. */
function parseOlimpicaItems(lines: string[]): { items: ParsedReceiptItem[]; parsedLines: Set<number> } {
  const items: ParsedReceiptItem[] = [];
  const parsedLines = new Set<number>();

  for (let i = 0; i < lines.length; i++) {
    const head = OLIMPICA_HEAD_RE.exec(lines[i]);
    if (!head) continue;
    const tail = OLIMPICA_TAIL_RE.exec(lines[i + 1] ?? "");
    if (!tail) continue;
    const flag = /^(.*?)\s+([*BD])$/.exec(head[2]);
    const rawName = (flag ? flag[1] : head[2]).trim();
    if ((rawName.match(/\p{L}/gu) ?? []).length < 2) continue;
    const unitPrice = parseCopAmount(tail[3]);
    let qty = parseCopAmount(tail[4]);
    const total = parseCopAmount(tail[5]);
    if (unitPrice == null || qty == null || total == null || qty <= 0) continue;

    // Printed `kg` quantities are grams: decide by which reading reproduces the line total.
    const unit = tail[2].toUpperCase() === "KG" ? "KG" : "UN";
    if (unit === "KG" && qty >= 10) {
      const gramsError = Math.abs(unitPrice * (qty / 1000) - total);
      const unitsError = Math.abs(unitPrice * qty - total);
      if (gramsError < unitsError) qty /= 1000;
    }

    items.push(
      makeItem({
        eanCode: null,
        rawName,
        quantity: qty,
        unit,
        unitPrice,
        total,
      }),
    );
    parsedLines.add(i);
    parsedLines.add(i + 1);
    i++;

    // A discount right after an item ("<PLU> AHORRO ... 1.450-" / "PRECIO FINAL 16.120")
    // belongs to that item, not to a new one.
    const discount = OLIMPICA_DISCOUNT_RE.exec(lines[i + 1] ?? "");
    const finalPrice = OLIMPICA_FINAL_RE.exec(lines[i + 2] ?? "");
    if (discount && finalPrice && items.length > 0) {
      const target = items[items.length - 1];
      const discountAmount = parseCopAmount(discount[1]);
      const net = parseCopAmount(finalPrice[1]);
      if (discountAmount != null && net != null) {
        target.discount = Math.abs(discountAmount);
        target.total = round2(net);
      }
      parsedLines.add(i + 1);
      parsedLines.add(i + 2);
      i += 2;
    }
  }
  return { items, parsedLines };
}

function findOlimpicaTotal(lines: string[]): number | null {
  for (const line of lines) {
    const match = OLIMPICA_TOTAL_RE.exec(line);
    if (!match) continue;
    const value = parseCopAmount(match[1]);
    if (value != null) return value;
  }
  return null;
}

/** Last amount on the TOTAL row under "DETALLE DE IMPUESTOS IVA" is the declared tax. */
function findOlimpicaTax(lines: string[]): number | null {
  let inBlock = false;
  for (const line of lines) {
    if (/DETALLE\s+DE\s+IMPUESTOS\s+IVA/i.test(line)) {
      inBlock = true;
      continue;
    }
    if (!inBlock || !/^\s*TOTAL\b/i.test(line)) continue;
    const amounts = line.match(/\d[\d.,]*/g);
    if (!amounts || amounts.length < 2) continue;
    const value = parseCopAmount(amounts[amounts.length - 1]);
    if (value != null) return value;
  }
  return null;
}

const GENERIC_SKIP = /\b(TOTAL|SUBTOTAL|IVA|CAMBIO|TARJETA|CUFE|NIT|RESOLUCI[OÓ]N|RESOLUCION|EFECTIVO|FACTURA|CLIENTE|IDENTIFICACI[OÓ]N|IDENTIFICACION|C\.?\s*C\.?|FECHA|HORA|PAGADO|AHORRO|PRECIO\s+FINAL|AUTORIZACI[OÓ]N)\b/i;

function findGenericItem(line: string): ParsedReceiptItem | null {
  // Markdown tables: turn every pipe into a space so "| LECHE ENTERA | 4.200 |"
  // reads like a plain line and every guard below sees the real tokens.
  const trimmed = tokenizeLine(line).join(" ");
  if (!trimmed || GENERIC_SKIP.test(trimmed)) return null;
  // Barcode- or index-led lines belong to the chain parsers only: a promo row
  // ("07599999000001 PROMO ..."), a structured item ("1 7599999000001 ...") and a
  // malformed item whose EAN or amount failed the chain check ("1 1234567 ...",
  // "1 1UN abc 7599999000012 ...") must never re-enter as a generic name/total line.
  if (/^\d{1,4}\s+\d{5,}\b/.test(trimmed)) return null;
  if (/^\d{8,14}\s/.test(trimmed)) return null;
  if (/^\d{1,4}\s/.test(trimmed) && /\b\d{8,14}\b/.test(trimmed)) return null;
  const match = /^(.+?)\s+\$?\s*([\d][\d.,]*)\s*$/.exec(trimmed);
  if (!match) return null;
  const rawName = match[1].replace(/^\d{1,4}\s+/, "").trim();
  if (!rawName || (rawName.match(/\p{L}/gu) ?? []).length < 2) return null;
  const total = parseCopAmount(match[2]);
  if (total == null || total <= 0) return null;
  if (rawName.length > 120) return null;
  return makeItem({
    eanCode: null,
    rawName,
    quantity: 1,
    unit: null,
    unitPrice: total,
    total,
  });
}

function eanMatches(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length === 14 && a.startsWith("0") && a.slice(1) === b) return true;
  if (b.length === 14 && b.startsWith("0") && b.slice(1) === a) return true;
  return false;
}

/** One reader per receipt layout, tried in order by parseReceiptTranscript. */
const LINE_PARSERS: { chain: ReceiptChain; parse: (line: string) => ParsedReceiptItem | null }[] = [
  { chain: "ara", parse: findAraItem },
  { chain: "d1", parse: findD1Item },
  { chain: "generic", parse: findGenericItem },
];

function parseAraPromotions(lines: string[]): { ean: string; discount: number }[] {
  const promos: { ean: string; discount: number }[] = [];
  let inBlock = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (/^PROMOCIONES\s*:?\s*$/i.test(line) || /^PROMOCIONES\b/i.test(line)) {
      inBlock = true;
      const rest = line.replace(/^PROMOCIONES\s*:?\s*/i, "").trim();
      if (!rest) continue;
    }
    if (!inBlock) continue;
    if (!line) continue;
    const tokens = line.split(/\s+/);
    const ean = normalizeEan(tokens[0]);
    if (!ean || tokens.length < 3) {
      if (promos.length > 0) inBlock = false;
      continue;
    }
    const last = tokens[tokens.length - 1];
    const discountToken = last.replace(/^\$/, "");
    const discount = parseCopAmount(discountToken.replace(/^-/, ""));
    if (discount == null || discount <= 0) continue;
    promos.push({ ean, discount });
  }
  return promos;
}

const TAX_LABEL_RE = /\b(?:TOTAL\s+IMPUESTOS|TOTAL\s+IVA|IVA\s+TOTAL)\b\s*:?\s*/i;

function findLabeledTotal(lines: string[], chain: ReceiptChain): number | null {
  const araPatterns = [/FACTURA\s*=?\s*\$?\s*([\d.,]+)/i, /^\s*TOTAL\s*:?\s*\$?\s*([\d.,]+)/i];
  const d1Patterns = [/VALOR\s+PAGADO\b/i, /^\s*TOTAL\b/i];
  const genericPatterns = [/^\s*TOTAL\b[^\d\n]*(?:[\$]\s*)?([\d][\d.,]*)/i];

  const patterns = chain === "ara" ? araPatterns : chain === "d1" ? d1Patterns : genericPatterns;
  for (const pattern of patterns) {
    for (const rawLine of lines) {
      // Markdown pipes must not sit between the label and the amount.
      const line = tokenizeLine(rawLine).join(" ");
      if (/^\s*SUBTOTAL\b/i.test(line)) continue;
      // A tax line is not the total: "TOTAL IVA: 19%" must never become the receipt total.
      if (TAX_LABEL_RE.test(line)) continue;
      if (chain === "d1") {
        if (!pattern.test(line)) continue;
        if (/^\s*TOTAL\s+(?:UNIDADES|ARTICULOS|ART[IÍ]CULOS|ITEMS?|CANTIDAD)\b/i.test(line)) continue;
        const amounts = line.match(/\d[\d.,]*/g);
        const candidate = amounts && amounts.length > 0 ? amounts[amounts.length - 1] : null;
        if (!candidate) continue;
        const parsed = parseCopAmount(candidate);
        if (parsed != null) return parsed;
        continue;
      }
      const match = pattern.exec(line);
      const candidate = match?.[1] ?? null;
      if (!candidate) continue;
      const parsed = parseCopAmount(candidate);
      if (parsed != null) return parsed;
    }
  }
  return null;
}

/**
 * Tax printed on the receipt: already included in the line totals, shown as "IVA incluido".
 * Takes the last money amount on the labeled line, skipping percentages ("IVA 19%" reads
 * 19 as a rate, not a tax value); the caller drops a tax larger than the declared total.
 */
function findLabeledTax(lines: string[]): number | null {
  for (const line of lines) {
    const match = TAX_LABEL_RE.exec(line);
    if (!match) continue;
    const rest = line.slice(match.index + match[0].length);
    let value: number | null = null;
    const amounts = /\d[\d.,]*/g;
    for (let amount: RegExpExecArray | null; (amount = amounts.exec(rest)); ) {
      if (/^\s*%/.test(rest.slice(amount.index + amount[0].length))) continue;
      const parsed = parseCopAmount(amount[0]);
      if (parsed != null) value = parsed;
    }
    if (value != null) return value;
  }
  return null;
}

/**
 * Flags a receipt that disagrees with the transaction it is attached to: a photo whose
 * chain (Ara vs D1) contradicts the merchant the transaction is filed under, and a
 * declared total far from the transaction amount (beyond the money tolerance the parser
 * itself uses: max(50, 2 % of the expected total)).
 */
export interface ReceiptMismatch {
  storeMismatch: boolean;
  detectedChain: ReceiptChain;
  amountMismatch: boolean;
  declaredTotal: number | null;
  expectedTotal: number | null;
}

const D1_MENTION = /\b(tiendas?\s+d1|d1|koba)\b/i;
const ARA_MENTION = /\b(tiendas?\s+ara|ara|jer[oó]nimo\s+martins)\b/i;

export function checkReceiptMismatch(input: {
  chain: ReceiptChain;
  declaredTotal: number | null;
  expectedTotal: number | null;
  merchant: string | null;
  description: string | null;
}): ReceiptMismatch {
  const text = `${input.merchant ?? ""} ${input.description ?? ""}`.trim();
  const mentionsD1 = D1_MENTION.test(text);
  const mentionsAra = ARA_MENTION.test(text);
  // SAO is the store brand on bank alerts and Olímpica S.A. on the receipt header:
  // both belong to the same chain.
  const mentionsOlimpica = OLIMPICA_MENTION.test(text) || SAO_NIT_RE.test(text);
  // Only a one-sided contradiction counts: a generic chain or text naming both chains
  // is ambiguous and stays unflagged.
  let storeMismatch = false;
  if (input.chain === "ara") storeMismatch = (mentionsD1 || mentionsOlimpica) && !mentionsAra;
  else if (input.chain === "d1") storeMismatch = (mentionsAra || mentionsOlimpica) && !mentionsD1;
  else if (input.chain === "olimpica") storeMismatch = (mentionsAra || mentionsD1) && !mentionsOlimpica;

  const { declaredTotal, expectedTotal } = input;
  const amountMismatch =
    declaredTotal != null &&
    expectedTotal != null &&
    Number.isFinite(declaredTotal) &&
    Number.isFinite(expectedTotal) &&
    Math.abs(declaredTotal - expectedTotal) > Math.max(MONEY_TOLERANCE_FLOOR, Math.abs(expectedTotal) * MONEY_TOLERANCE_RATIO);

  return {
    storeMismatch,
    detectedChain: input.chain,
    amountMismatch,
    declaredTotal,
    expectedTotal,
  };
}

export interface ValidateReceiptOptions {
  chain?: ReceiptChain;
  declaredTotal?: number | null;
  declaredTax?: number | null;
  expectedTotal?: number | null;
}

/**
 * Runs the strict arithmetic checks over already-parsed rows: per-line math, duplicate
 * rows and the sum against the declared or expected total. Shared with the digitizer's
 * optional local text extraction so both paths apply identical checks.
 */
export function validateReceiptItems(items: ParsedReceiptItem[], opts: ValidateReceiptOptions = {}): ParsedReceipt {
  const out = items.map((item) => ({ ...item }));

  for (const item of out) {
    item.needsReview = false;
    item.reviewReason = null;
    if (item.unitPrice == null) {
      item.needsReview = true;
      item.reviewReason = "missing_price";
    } else if (item.quantity > 0 && !lineMathMatches(item)) {
      item.needsReview = true;
      item.reviewReason = "line_math_mismatch";
    }
  }

  const seen = new Set<string>();
  for (const item of out) {
    const nameKey = normalizeName(item.rawName).toLowerCase();
    const key = `${item.eanCode ?? ""}|${nameKey}|${round2(item.total).toFixed(2)}`;
    if (seen.has(key)) {
      item.needsReview = true;
      item.reviewReason = "duplicate_row";
    } else {
      seen.add(key);
    }
  }

  const expectedTotal = opts.expectedTotal ?? null;
  const declaredTotal = opts.declaredTotal ?? null;
  const compareTotal = expectedTotal ?? declaredTotal;
  const itemsSum = round2(out.reduce((sum, item) => sum + item.total, 0));
  const diff = compareTotal != null ? round2(itemsSum - compareTotal) : null;
  const sumMatches = compareTotal != null && diff != null ? Math.abs(diff) <= SUM_TOLERANCE : null;

  return {
    chain: opts.chain ?? "generic",
    declaredTotal,
    declaredTax: opts.declaredTax ?? null,
    expectedTotal,
    itemsSum,
    diff,
    sumMatches,
    items: out,
  };
}

export function parseReceiptTranscript(
  text: string,
  opts: { expectedTotal?: number | null } = {},
): ParsedReceipt {
  const lines = text.split(/\r?\n/);
  const chain = detectReceiptChain(text);
  const declaredTotal =
    chain === "olimpica" ? (findOlimpicaTotal(lines) ?? findLabeledTotal(lines, chain)) : findLabeledTotal(lines, chain);
  let declaredTax =
    chain === "olimpica" ? (findOlimpicaTax(lines) ?? findLabeledTax(lines)) : findLabeledTax(lines);
  // A tax larger than the declared total is an OCR misread, never a real tax.
  if (declaredTax != null && declaredTotal != null && declaredTax > declaredTotal) declaredTax = null;
  const expectedTotal = opts.expectedTotal ?? null;

  const olimpica = chain === "olimpica" ? parseOlimpicaItems(lines) : null;
  const items: ParsedReceiptItem[] = olimpica ? olimpica.items : [];
  const parsedLines = new Set<number>(olimpica ? olimpica.parsedLines : []);
  const eansSeen = new Set<string>();
  for (const item of items) {
    if (item.eanCode != null) eansSeen.add(item.eanCode);
  }

  // The detected chain's parser reads every line first; a line it cannot read may still
  // be one of the other layouts (OCR mashed two formats onto one receipt, or a plain
  // name/total line), so the remaining parsers get a pass, never re-reading a line the
  // primary already parsed and never duplicating an EAN it already extracted.
  const primary = LINE_PARSERS.find((entry) => entry.chain === chain) ?? LINE_PARSERS[LINE_PARSERS.length - 1];
  const others = LINE_PARSERS.filter((entry) => entry !== primary);
  for (const parser of [primary, ...others]) {
    // The chain's own parser is authoritative: its duplicates are flagged, not dropped.
    // The fallbacks must not re-extract what it already parsed, by line or by EAN.
    const isPrimary = parser === primary;
    for (let index = 0; index < lines.length; index++) {
      if (parsedLines.has(index)) continue;
      const item = parser.parse(lines[index]);
      if (!item) continue;
      if (!isPrimary && item.eanCode != null && eansSeen.has(item.eanCode)) continue;
      items.push(item);
      parsedLines.add(index);
      if (item.eanCode != null) eansSeen.add(item.eanCode);
    }
  }

  if (chain === "ara") {
    const promos = parseAraPromotions(lines);
    for (const promo of promos) {
      const target = items.find((item) => item.eanCode != null && eanMatches(item.eanCode, promo.ean));
      if (!target || target.unitPrice == null) continue;
      const candidateDiscount = round2(target.discount + promo.discount);
      const tolerance = lineTolerance(target.total);
      const reflected =
        Math.abs(target.quantity * target.unitPrice - candidateDiscount - target.total) <= tolerance;
      if (reflected) target.discount = candidateDiscount;
    }
  }

  return validateReceiptItems(items, { chain, declaredTotal, declaredTax, expectedTotal });
}
