// Local parser for Colombian DIAN "Solución Gratuita" electronic invoice PDFs, using
// unpdf's PDF.js build (which handles Standard V4 R4 128-bit AES encryption with the
// issuer NIT as password). Zero GPU, zero OCR, zero network calls.

import { getDocumentProxy, extractText } from "unpdf";
import { PasswordException } from "unpdf/pdfjs";
import { normalizeNit } from "@/lib/dian-qr";
import {
  formatRawProductName,
  parseCopAmount,
  validateReceiptItems,
  type ParsedReceiptItem,
} from "@/lib/receipt-items-parser";

export interface DianPdfMetadata {
  cufe: string;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  issuerNit: string | null;
  issuerName: string | null;
  declaredSubtotal: number | null;
  declaredDiscount: number | null;
  declaredTax: number | null;
  declaredTotal: number | null;
}

export type DianPdfError = "needs_password" | "wrong_password" | "not_dian_pdf" | "parse_error";

export type DianPdfResult =
  | { ok: true; metadata: DianPdfMetadata; items: ParsedReceiptItem[] }
  | { ok: false; error: DianPdfError; message?: string };

interface ItemTail {
  desc: string;
  um: string;
  numbers: number[];
}

// DIAN money columns always carry two decimal digits; requiring them keeps the U/M code
// ("94", "58") from being swallowed into the trailing numeric columns.
const NUMBER_TOKEN_RE = /^\d[\d.,]*[.,]\d{1,2}$/;
const TAX_FLAG_RE = /^[A-Z]$/;

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/** Maps UN/ECE recommendation 20 codes printed in DIAN product rows. */
function mapUnit(um: string): string {
  const code = um.toUpperCase();
  if (code === "94") return "UN";
  if (code === "58") return "KG";
  return code.slice(0, 8);
}

/**
 * Splits a product row line into its description, U/M code and trailing numeric columns.
 * Scans from the right so wrapped descriptions may contain numbers ("150G", "1.5 L").
 */
function parseItemTail(line: string): ItemTail | null {
  const tokens = line.trim().split(/\s+/).filter(Boolean);
  const numbers: number[] = [];
  for (let i = tokens.length - 1; i >= 0; i--) {
    if (!NUMBER_TOKEN_RE.test(tokens[i])) break;
    const value = parseCopAmount(tokens[i]);
    if (value == null) break;
    numbers.unshift(value);
  }
  if (numbers.length < 5) return null;
  const umIndex = tokens.length - numbers.length - 1;
  if (umIndex < 0) return null;
  const um = tokens[umIndex];
  if (!/^(\d{1,4}|[A-Z]{1,4})$/i.test(um)) return null;
  const descTokens = tokens.slice(0, umIndex);
  while (descTokens.length > 0 && TAX_FLAG_RE.test(descTokens[descTokens.length - 1])) {
    descTokens.pop();
  }
  return { desc: descTokens.join(" ").trim(), um, numbers };
}

const HEAD_RE = /^\s*(\d{1,4})\s+(\d{8})(?:\s+(.*))?$/;
// Barcodes wrap as 8 digits + 5 (EAN-13) or 8 + 6 (GTIN-14).
const SPLIT_EAN_RE = /^(\d{5,6})(?:\s+(.*))?$/;

interface RawPdfItem {
  eanCode: string | null;
  rawName: string;
  quantity: number;
  unit: string;
  unitPrice: number;
  discount: number;
  total: number;
  taxRate: number | null;
  taxAmount: number;
}

/**
 * Reads product rows across all pages. A DIAN row starts with `<line> <8 barcode digits>`;
 * the remaining 5 barcode digits and the description can wrap onto up to 4 following
 * lines before the U/M and money columns.
 */
function parseProductRows(pages: string[]): RawPdfItem[] {
  const lines = pages.flatMap((page) => page.split(/\r?\n/));
  const items: RawPdfItem[] = [];

  for (let i = 0; i < lines.length; i++) {
    const head = HEAD_RE.exec(lines[i]);
    if (!head) continue;
    let code = head[2];
    const descParts: string[] = [];
    let pending = (head[3] ?? "").trim();
    let tail: ItemTail | null = null;
    let cursor = i;

    for (let step = 0; step <= 5 && cursor < lines.length; step++) {
      if (pending) {
        if (code.length === 8) {
          const split = SPLIT_EAN_RE.exec(pending);
          if (split) {
            code += split[1];
            pending = (split[2] ?? "").trim();
          }
        }
        const parsed = parseItemTail(pending);
        if (parsed) {
          descParts.push(parsed.desc);
          tail = parsed;
          break;
        }
        if (pending) descParts.push(pending);
      }
      cursor++;
      let next = (lines[cursor] ?? "").trim();
      while (!next && step < 5 && cursor + 1 < lines.length) {
        cursor++;
        next = (lines[cursor] ?? "").trim();
      }
      pending = next;
    }
    if (!tail) continue;
    i = cursor;

    const rawName = descParts.join(" ").replace(/\s+/g, " ").trim();
    const letters = rawName.match(/\p{L}/gu) ?? [];
    if (letters.length < 2 || rawName.length > 200) continue;

    const [quantity, unitPrice, discountDetail, surcharge, ...rest] = tail.numbers;
    const netBase = rest.pop();
    if (netBase == null || quantity < 0 || unitPrice < 0 || discountDetail < 0 || surcharge < 0 || netBase < 0) {
      continue;
    }
    // After qty, unitPrice, discount and surcharge the optional tax pairs are
    // `[iva, ivaPct]` and `[inc, incPct]`, followed by the pre-tax net base.
    let iva = 0;
    let ivaPct = 0;
    let inc = 0;
    let incPct = 0;
    if (rest.length === 2) {
      [iva, ivaPct] = rest;
    } else if (rest.length === 4) {
      [iva, ivaPct, inc, incPct] = rest;
    }

    // Gross math: the paper total is IVA-included, while the PDF prints net base and tax.
    const lineTax = (iva ?? 0) + (inc ?? 0);
    const netWithTax = round2(netBase + lineTax);
    const taxFactor = 1 + ((ivaPct ?? 0) + (incPct ?? 0)) / 100;
    // Gross discounts on Colombian paper receipts are whole pesos: rounding to the peso
    // here reproduces the printed discount and unit price exactly (e.g. 3.386,55 net
    // with 19 % IVA prints as 4.030-, making a 20.150 unit price).
    const discountWithTax = discountDetail > 0 ? Math.round(discountDetail * taxFactor) : 0;
    const unitPriceWithTax =
      quantity > 0 ? round2((netWithTax + discountWithTax) / quantity) : round2(unitPrice);

    const eanCode = /^0{6,}\d+$/.test(code) ? null : code;
    items.push({
      eanCode,
      rawName,
      quantity,
      unit: mapUnit(tail.um),
      unitPrice: unitPriceWithTax,
      discount: discountWithTax,
      total: netWithTax,
      taxRate: ivaPct > 0 ? ivaPct : null,
      taxAmount: lineTax,
    });
  }
  return items;
}

/** Extracts the totals from the real `MONEDA COP` block, not the empty template block. */
function parseDatosTotales(pages: string[]) {
  const text = pages.join("\n");
  const copMatches = [...text.matchAll(/MONEDA\s+COP/gi)];
  const totalsMatches = [...text.matchAll(/Datos\s+Totales/gi)];
  const start = copMatches.length
    ? copMatches[copMatches.length - 1].index ?? 0
    : totalsMatches.length
      ? totalsMatches[totalsMatches.length - 1].index ?? 0
      : -1;
  if (start < 0) return { subtotal: null, discount: null, tax: null, total: null };
  const blockLines = text.slice(start).split(/\r?\n/).slice(0, 80);
  const read = (re: RegExp): number | null => {
    for (const line of blockLines) {
      const match = re.exec(line);
      if (!match) continue;
      const value = parseCopAmount(match[1]);
      if (value != null) return value;
    }
    return null;
  };
  // `$` and `COP` tokens may sit between the label and the amount
  // ("Total factura (=) $ $ COP $ $ 280.409,99").
  const amount = /(?:\$\s*|\bCOP\b\s*)*([\d.,]+)/.source;
  return {
    subtotal: read(new RegExp(`^\\s*Subtotal\\s*:?\\s*${amount}`, "i")),
    discount: read(new RegExp(`^\\s*Descuento\\s+detalle\\s*:?\\s*${amount}`, "i")),
    tax: read(new RegExp(`^\\s*Total\\s+impuesto\\s*\\(?=\\)?\\s*:?\\s*${amount}`, "i")),
    // Some issuers label the total "Total neto factura"; it only counts when the plain
    // label is absent from the real MONEDA COP block.
    total:
      read(new RegExp(`^\\s*Total\\s+factura\\s*\\(?=\\)?\\s*:?\\s*${amount}`, "i"))
      ?? read(new RegExp(`^\\s*Total\\s+neto\\s+factura\\s*\\(?=\\)?\\s*:?\\s*${amount}`, "i")),
  };
}

/** Validates a calendar date and returns it as ISO `YYYY-MM-DD` (null when invented). */
function toIsoDate(raw: string): string | null {
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(raw);
  const dmy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw);
  if (!iso && !dmy) return null;
  const year = iso ? Number(iso[1]) : Number(dmy![3]);
  const month = iso ? Number(iso[2]) : Number(dmy![2]);
  const day = iso ? Number(iso[3]) : Number(dmy![1]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return null;
  }
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${year}-${pad(month)}-${pad(day)}`;
}

/** Metadata comes strictly from the issuer block before "Datos del Adquiriente". */
function parseIssuerMetadata(pages: string[]): Omit<DianPdfMetadata, "declaredTax" | "declaredTotal" | "declaredSubtotal" | "declaredDiscount"> | null {
  const firstPage = pages[0] ?? "";
  const buyerIndex = firstPage.search(/Datos\s+del\s+Adquiriente/i);
  const issuerBlock = buyerIndex >= 0 ? firstPage.slice(0, buyerIndex) : firstPage;
  const cufeMatch = /C\.?\s*U\.?\s*F\.?\s*E\.?\s*:?\s*([a-f0-9]{32,128})/i.exec(firstPage);
  if (!cufeMatch) return null;

  const numberMatch = /N[uú]mero\s+de\s+Factura\s*:?\s*([A-Z0-9-]{3,30})/i.exec(issuerBlock);
  // Real DIAN PDFs print "30/12/2026"; the fictional-format "2026-12-30" stays valid.
  const dateMatch = /Fecha\s+de\s+Emisi[oó]n\s*:?\s*(\d{1,2}\/\d{1,2}\/\d{4}|\d{4}-\d{1,2}-\d{1,2})/i.exec(issuerBlock);
  const nameMatch = /Raz[oó]n\s+Social\s*:?\s*([^\n]{2,120})/i.exec(issuerBlock);
  const nitMatch = /Nit\s+del\s+Emisor\s*:?\s*([\d.\-]+)/i.exec(issuerBlock);
  const nit = nitMatch ? normalizeNit(nitMatch[1]) : "";

  return {
    cufe: cufeMatch[1].toLowerCase(),
    invoiceNumber: numberMatch ? numberMatch[1] : null,
    invoiceDate: dateMatch ? toIsoDate(dateMatch[1]) : null,
    issuerNit: nit || null,
    issuerName: nameMatch ? nameMatch[1].trim().slice(0, 120) : null,
  };
}

/** Pure page-text parser so fixtures can be tested without binary PDFs. */
export function parseDianPdfPages(pages: string[]): DianPdfResult {
  if (!Array.isArray(pages) || pages.length === 0) return { ok: false, error: "not_dian_pdf" };
  const issuer = parseIssuerMetadata(pages);
  const rawItems = parseProductRows(pages);
  if (!issuer || rawItems.length === 0) return { ok: false, error: "not_dian_pdf" };

  const totals = parseDatosTotales(pages);
  const items: ParsedReceiptItem[] = rawItems.map((row) => {
    const item = validateReceiptItems(
      [
        {
          eanCode: row.eanCode,
          rawName: row.rawName,
          productName: formatRawProductName(row.rawName),
          quantity: row.quantity,
          unit: row.unit,
          unitPrice: row.unitPrice,
          discount: row.discount,
          total: row.total,
          taxRate: row.taxRate,
          needsReview: false,
          reviewReason: null,
        },
      ],
      { declaredTotal: totals.total },
    ).items[0];
    return item;
  });

  return {
    ok: true,
    metadata: {
      ...issuer,
      declaredSubtotal: totals.subtotal,
      declaredDiscount: totals.discount,
      declaredTax: totals.tax ?? round2(rawItems.reduce((sum, row) => sum + row.taxAmount, 0)),
      declaredTotal: totals.total,
    },
    items,
  };
}

function isPasswordException(err: unknown): boolean {
  if (err instanceof PasswordException) return true;
  return typeof err === "object" && err !== null && (err as { name?: unknown }).name === "PasswordException";
}

/** Reads a DIAN PDF entirely locally, mapping PDF.js password codes to explicit errors. */
export async function parseDianPdf(bytes: Uint8Array, password?: string): Promise<DianPdfResult> {
  if (bytes.length < 5 || String.fromCharCode(...bytes.slice(0, 5)) !== "%PDF-") {
    return { ok: false, error: "not_dian_pdf" };
  }
  try {
    // PDF.js transfers (detaches) the ArrayBuffer it is handed: pass a copy, so the
    // caller's bytes stay readable for a retry with a different password (route.ts).
    const pdf = await getDocumentProxy(bytes.slice(), password ? { password } : undefined);
    const { text: pages } = await extractText(pdf, { mergePages: false });
    return parseDianPdfPages(pages);
  } catch (err) {
    if (isPasswordException(err)) {
      const code = (err as { code?: unknown }).code;
      return { ok: false, error: code === 2 ? "wrong_password" : "needs_password" };
    }
    const message = err instanceof Error ? err.message.slice(0, 160) : undefined;
    return { ok: false, error: "parse_error", message };
  }
}
