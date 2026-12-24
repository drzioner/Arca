// The Colombian official TRM (tasa representativa del mercado) for one date, from
// datos.gov.co. Used for exactly one thing: a USD bank alert arriving at a COP
// household (POST /api/ingest), converted at the rate in force on the alert's date.
//
// Verified against the live API (2026-12-24): GET /resource/32sa-8pi3.json with
// `$where=vigenciadesde <= '<date>T00:00:00.000' AND vigenciahasta >= '<date>T00:00:00.000'`
// returns one row {valor, unidad, vigenciadesde, vigenciahasta}; a Sunday such as
// 2026-12-20 is covered by the 2026-12-19..2026-12-21 validity range, so weekends and
// holidays need no nearest-weekday logic. Only the date is sent: no amount, account or
// merchant ever leaves the server in this query.
//
// Nothing here guesses: any failure (network, timeout, non-200, malformed or
// out-of-range payload) returns null and the caller rejects the alert as retryable.

import { isValidISODate } from "@/lib/date-valid";

const TRM_URL = "https://www.datos.gov.co/resource/32sa-8pi3.json";
const TIMEOUT_MS = 5_000;

export interface UsdCopTrm {
  rate: number;
  validFrom: string;
  validTo: string;
}

const cache = new Map<string, UsdCopTrm>();

/** Rates already fetched this process lifetime, by alert date (YYYY-MM-DD). */
export function cachedTrm(date: string): UsdCopTrm | null {
  return cache.get(date) ?? null;
}

/** Test seam: forget cached rates. */
export function clearTrmCache(): void {
  cache.clear();
}

export async function getUsdCopTrm(
  date: string,
  fetchFn: typeof fetch = fetch,
  timeoutMs: number = TIMEOUT_MS,
): Promise<UsdCopTrm | null> {
  const hit = cache.get(date);
  if (hit) return hit;

  const stamp = `${date}T00:00:00.000`;
  const params = new URLSearchParams({
    $where: `vigenciadesde <= '${stamp}' AND vigenciahasta >= '${stamp}'`,
    $limit: "1",
    $order: "vigenciadesde DESC",
  });
  let payload: unknown;
  try {
    const response = await fetchFn(`${TRM_URL}?${params}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    payload = await response.json();
  } catch {
    return null;
  }
  const row: unknown = Array.isArray(payload) ? payload[0] : null;
  if (typeof row !== "object" || row === null) return null;
  const { valor, unidad, vigenciadesde, vigenciahasta } = row as Record<string, unknown>;
  const rate = typeof valor === "number" || (typeof valor === "string" && valor.trim() !== "") ? Number(valor) : NaN;
  if (!Number.isFinite(rate) || rate <= 0) return null;
  if (unidad !== undefined && unidad !== "COP") return null;
  const validFrom = isoDay(vigenciadesde);
  const validTo = isoDay(vigenciahasta);
  if (!validFrom || !validTo) return null;
  // The API answered for another date: never apply its rate to this alert.
  if (date < validFrom || date > validTo) return null;

  const trm: UsdCopTrm = { rate, validFrom, validTo };
  cache.set(date, trm);
  return trm;
}

/** The calendar day of an API timestamp, or null when it is not a real date. */
function isoDay(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const day = value.slice(0, 10);
  return isValidISODate(day) ? day : null;
}

/** USD into COP at a TRM rate, rounded to cents (COP rows carry no smaller unit here). */
export function convertUsdToCop(amountUsd: number, rate: number): number {
  return Math.round(amountUsd * rate * 100) / 100;
}
