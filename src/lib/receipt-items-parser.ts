// Deterministic parser for Colombian supermarket receipt transcripts (Ara, D1 and a
// generic fallback). Pure, free of database and network: every number it returns comes
// straight from the text, with arithmetic checks flagging suspicious rows instead of
// silently rewriting them.

export type ReceiptChain = "ara" | "d1" | "generic";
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
  if (ctx.chain === "ara" || ctx.chain === "d1") return ctx.chain;
  const text = `${ctx.merchant ?? ""} ${ctx.description ?? ""}`.trim();
  if (ARA_MENTION.test(text)) return "ara";
  if (D1_MENTION.test(text)) return "d1";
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

function detectChain(text: string): ReceiptChain {
  if (/TIENDAS?\s*ARA\b/i.test(text) || /\bJERONIMO\b/i.test(text) || text.includes("900480569")) return "ara";
  if (/\bD1\s*SAS\b/i.test(text) || /\bTIENDAS?\s*D1\b/i.test(text) || text.includes("900276962")) return "d1";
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

function findAraItem(line: string): ParsedReceiptItem | null {
  const tokens = line.trim().split(/\s+/);
  if (tokens.length < 9) return null;
  if (!/^\d{1,4}$/.test(tokens[0])) return null;
  const ean = normalizeEan(tokens[1]);
  if (!ean) return null;

  const tail = tokens.slice(-5);
  const [taxId, qtyToken, unitToken, unitPriceToken, totalToken] = tail;
  if (!/^[A-Z0-9]{1,3}$/.test(taxId)) return null;
  if (!/^[A-Za-z]{1,4}$/.test(unitToken)) return null;
  const quantity = parseCopAmount(qtyToken);
  const unitPrice = parseCopAmount(unitPriceToken);
  const total = parseCopAmount(totalToken);
  if (quantity == null || unitPrice == null || total == null || quantity <= 0) return null;

  const rawName = tokens.slice(2, -5).join(" ");
  if (!rawName || !/\p{L}/u.test(rawName)) return null;
  const numericTax = /^\d{1,2}$/.test(taxId) ? Number(taxId) : null;
  return makeItem({
    eanCode: ean,
    rawName,
    quantity,
    unit: unitToken.toUpperCase(),
    unitPrice,
    total,
    taxRate: numericTax != null && numericTax <= 100 ? numericTax : null,
  });
}

function findD1Item(line: string): ParsedReceiptItem | null {
  const tokens = line.trim().split(/\s+/);
  if (tokens.length < 7) return null;
  if (!/^\d{1,4}$/.test(tokens[0])) return null;
  const quantity = parseCopAmount(tokens[1]);
  if (quantity == null || quantity <= 0) return null;
  if (!/^[A-Za-z]{1,4}$/.test(tokens[2])) return null;
  const unitPrice = parseCopAmount(tokens[3]);
  if (unitPrice == null) return null;
  const ean = normalizeEan(tokens[4]);
  if (!ean) return null;

  const rest = tokens.slice(5);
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
    unit: tokens[2].toUpperCase(),
    unitPrice,
    total,
    taxRate: numericTax,
  });
}

const GENERIC_SKIP = /\b(TOTAL|SUBTOTAL|IVA|CAMBIO|TARJETA|CUFE|NIT|RESOLUCI[OÓ]N|RESOLUCION|EFECTIVO|FACTURA|CLIENTE|IDENTIFICACI[OÓ]N|IDENTIFICACION|C\.?\s*C\.?)\b/i;

function findGenericItem(line: string): ParsedReceiptItem | null {
  const trimmed = line.trim();
  if (!trimmed || GENERIC_SKIP.test(trimmed)) return null;
  if (/^\d{1,4}\s+\d{8,14}\b/.test(trimmed)) return null;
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

function findLabeledTotal(lines: string[], chain: ReceiptChain): number | null {
  const araPatterns = [/FACTURA\s*=?\s*\$?\s*([\d.,]+)/i, /^\s*TOTAL\s*:?\s*\$?\s*([\d.,]+)/i];
  const d1Patterns = [/VALOR\s+PAGADO\b/i, /^\s*TOTAL\b/i];
  const genericPatterns = [/^\s*TOTAL\b[^\d\n]*(?:[\$]\s*)?([\d][\d.,]*)/i];

  const patterns = chain === "ara" ? araPatterns : chain === "d1" ? d1Patterns : genericPatterns;
  for (const pattern of patterns) {
    for (const line of lines) {
      if (/^\s*SUBTOTAL\b/i.test(line)) continue;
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
  // Only a one-sided contradiction counts: a generic chain or text naming both chains
  // is ambiguous and stays unflagged.
  let storeMismatch = false;
  if (input.chain === "ara") storeMismatch = mentionsD1 && !mentionsAra;
  else if (input.chain === "d1") storeMismatch = mentionsAra && !mentionsD1;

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
  const chain = detectChain(text);
  const declaredTotal = findLabeledTotal(lines, chain);
  const expectedTotal = opts.expectedTotal ?? null;

  const items: ParsedReceiptItem[] = [];
  if (chain === "ara") {
    for (const line of lines) {
      const item = findAraItem(line);
      if (item) items.push(item);
    }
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
  } else if (chain === "d1") {
    for (const line of lines) {
      const item = findD1Item(line);
      if (item) items.push(item);
    }
  } else {
    for (const line of lines) {
      const item = findGenericItem(line);
      if (item) items.push(item);
    }
  }

  return validateReceiptItems(items, { chain, declaredTotal, expectedTotal });
}
