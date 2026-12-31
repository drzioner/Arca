// Pure, dependency-free reader for the three Colombian DIAN QR payload formats:
// `Key: Value` lines (SAO/Olímpica, Ara), `Key=Value;...` (D1) and URL-only lookup links.
// Buyer identification (DocAdq / NumAdq) is never retained.

import { detectReceiptChain, parseCopAmount, type ReceiptChain } from "@/lib/receipt-items-parser";

export const DIAN_LOOKUP_ORIGIN = "https://catalogo-vpfe.dian.gov.co";
export const DIAN_LOOKUP_PATH = "/document/searchqr";
const DIAN_HOST = "catalogo-vpfe.dian.gov.co";
const CUFE_RE = /^[a-f0-9]{32,128}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const URL_TOKEN_RE = /https?:\/\/[^\s;"']+/i;

const NIT_TO_CHAIN: Record<string, ReceiptChain> = {
  "890107487": "olimpica",
  "900480569": "ara",
  "900276962": "d1",
};

const PRIVATE_KEYS = new Set(["docadq", "numadq", "docadqnum", "numadqnum"]);

export interface DianQrData {
  cufe: string;
  lookupUrl: string;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  issuerNit: string | null;
  declaredSubtotal: number | null;
  declaredTax: number | null;
  declaredTotal: number | null;
  chain: ReceiptChain | null;
}

/** Canonical DIAN verification URL, or throws when the CUFE is not a hex key. */
export function buildDianLookupUrl(cufe: string): string {
  const normalized = typeof cufe === "string" ? cufe.trim().toLowerCase() : "";
  if (!CUFE_RE.test(normalized)) throw new Error("Invalid DIAN CUFE");
  return `${DIAN_LOOKUP_ORIGIN}${DIAN_LOOKUP_PATH}?documentkey=${normalized}`;
}

/** Accepts only the official DIAN catalogue origin, path and hex document key. */
export function parseDianLookupUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const token = raw.trim().replace(/[),.;]+$/, "");
  if (!token || /\s/.test(token) || token.length > 512) return null;
  let url: URL;
  try {
    url = new URL(token);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.host !== DIAN_HOST || url.username || url.password) return null;
  if (url.pathname !== DIAN_LOOKUP_PATH) return null;
  const params = [...url.searchParams.keys()];
  if (params.length !== 1 || params[0] !== "documentkey") return null;
  const key = url.searchParams.get("documentkey");
  if (!key || !CUFE_RE.test(key)) return null;
  return buildDianLookupUrl(key);
}

/** Digits only, dropping the verification digit after a hyphen. */
export function normalizeNit(nit: string): string {
  if (typeof nit !== "string") return "";
  const main = nit.split("-", 1)[0] ?? "";
  return main.replace(/\D/g, "");
}

/** Known Colombian supermarketissuer NITs mapped to their catalog chain. */
export function dianNitToChain(nit: string): ReceiptChain | null {
  return NIT_TO_CHAIN[normalizeNit(nit)] ?? null;
}

const CHAIN_TO_NIT: Record<Exclude<ReceiptChain, "generic">, string> = {
  olimpica: "890107487",
  ara: "900480569",
  d1: "900276962",
};

/**
 * The public issuer NIT a merchant or description is known to use, remembered so the
 * encrypted DIAN PDFs of the same store open without asking again. Buyer NITs
 * (DocAdq / NumAdq) are never returned: only issuer NITs of supported chains.
 */
export function knownDianNitForMerchant(merchant?: string | null, description?: string | null): string | null {
  const text = `${merchant ?? ""} ${description ?? ""}`;
  if (!text.trim()) return null;
  const chain = detectReceiptChain(text);
  return chain === "generic" ? null : CHAIN_TO_NIT[chain];
}

function collectPairs(raw: string): Map<string, string> {
  const pairs = new Map<string, string>();
  for (const line of raw.split(/\r?\n/)) {
    const segments = line.includes(";") ? line.split(";") : [line];
    for (const segment of segments) {
      const match = /^\s*([A-Za-z0-9_.]+)\s*[:=]\s*(.+?)\s*$/.exec(segment);
      if (!match) continue;
      const key = match[1].toLowerCase().replace(/[^a-z0-9]/g, "");
      if (PRIVATE_KEYS.has(key)) continue;
      const value = match[2].trim().replace(/[;,]+$/, "");
      if (value) pairs.set(key, value);
    }
  }
  return pairs;
}

function getNumber(pairs: Map<string, string>, keys: string[]): number | null {
  for (const key of keys) {
    const raw = pairs.get(key);
    if (raw == null) continue;
    const value = parseCopAmount(raw);
    if (value != null) return value;
  }
  return null;
}

export function parseDianQrPayload(raw: string): DianQrData | null {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 8192) return null;
  const pairs = collectPairs(raw);
  for (const key of PRIVATE_KEYS) pairs.delete(key);

  // The link can appear as a bare line, as a `QRCode=` value, or after `CUFE=`.
  let lookupUrl = parseDianLookupUrl(pairs.get("qrcode") ?? null);
  if (!lookupUrl) {
    const urlMatch = URL_TOKEN_RE.exec(raw);
    lookupUrl = urlMatch ? parseDianLookupUrl(urlMatch[0]) : null;
  }

  let cufe = pairs.get("cufe")?.trim().toLowerCase() ?? "";
  if (!CUFE_RE.test(cufe)) cufe = "";
  if (!cufe && lookupUrl) {
    cufe = new URL(lookupUrl).searchParams.get("documentkey")?.toLowerCase() ?? "";
  }
  if (!CUFE_RE.test(cufe)) return null;

  const nit = normalizeNit(pairs.get("nitfac") ?? "");
  const invoiceDateRaw = pairs.get("fecfac")?.trim() ?? "";
  const invoiceNumberRaw = pairs.get("numfac")?.trim() ?? "";
  const valIva = getNumber(pairs, ["valiva"]);
  const valOtroIm = getNumber(pairs, ["valotroim"]);
  const declaredTax =
    valIva != null || valOtroIm != null ? (valIva ?? 0) + (valOtroIm ?? 0) : null;

  return {
    cufe,
    lookupUrl: buildDianLookupUrl(cufe),
    invoiceNumber: invoiceNumberRaw ? invoiceNumberRaw.slice(0, 64) : null,
    invoiceDate: DATE_RE.test(invoiceDateRaw) ? invoiceDateRaw : null,
    issuerNit: nit || null,
    declaredSubtotal: getNumber(pairs, ["valfac", "valsubtotal"]),
    declaredTax,
    declaredTotal: getNumber(pairs, ["valtolfac", "valtotalfac", "valtotal"]),
    chain: nit ? dianNitToChain(nit) : null,
  };
}
