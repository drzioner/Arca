/**
 * Colombia's certified consumer interest rate (TIBC, "interés bancario corriente") and the
 * usury rate that follows from it. Pure: the parser and the checks, shared by the server
 * and the simulator. Fetching and storing: rate-reference-store.ts.
 *
 * Source: Superintendencia Financiera de Colombia, dataset "Tasa de interés bancario
 * corriente (TIBC)" on datos.gov.co, id pare-7x5i, CC BY-SA 4.0 (consulted 2026-12-22).
 * The usury rate isn't in the dataset. It is 1.5 times the TIBC (Código de Comercio, art.
 * 884), and credit cards fall under "consumo y ordinario". December 2026: 19.51% → 29.27%.
 */

export const RATE_DATASET_URL = "https://www.datos.gov.co/resource/pare-7x5i.json";
export const CONSUMER_MODALITY = "CONSUMO Y ORDINARIO";

/** Older than this and the simulator says so: a new rate is certified every month. */
export const REFERENCE_MAX_AGE_DAYS = 45;

/**
 * What a consumer TIBC can plausibly be, in percent. It also keeps out the other
 * modalities of the same dataset, which run above 40%, should the filter ever break.
 */
const MIN_TIBC = 5;
const MAX_TIBC = 40;

export interface RateReference {
  /** E.A. percentages. */
  tibc: number;
  usury: number;
  /** YYYY-MM-DD, both inclusive. */
  validFrom: string;
  validTo: string;
  resolution: string | null;
  /** ISO timestamp of the request that brought it. */
  fetchedAt: string;
}

/** 1.5 × TIBC, to two decimals half up; in hundredths, so 29.265 doesn't fall to 29.26. */
export function usuryFromTibc(tibc: number): number {
  return Math.round((Math.round(tibc * 100) * 3) / 2) / 100;
}

/** "19.51%" → 19.51, or null for anything else and for a rate that can't be right. */
function parseTibc(value: unknown): number | null {
  const match = typeof value === "string" ? value.trim().match(/^(\d{1,3}(?:[.,]\d{1,4})?)\s*%?$/) : null;
  if (!match) return null;
  const rate = Number(match[1].replace(",", "."));
  return rate >= MIN_TIBC && rate <= MAX_TIBC ? rate : null;
}

/** "2026-12-01T00:00:00.000" → "2026-12-01", or null when it isn't a real date. */
function parseDay(value: unknown): string | null {
  const day = typeof value === "string" ? value.slice(0, 10) : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const date = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== day ? null : day;
}

/**
 * The newest consumer rate already in force on `today`, or null when no row will do. Next
 * month's is published a day or two early and waits its turn.
 */
export function parseRateRows(rows: unknown, today: string, fetchedAt: string): RateReference | null {
  if (!Array.isArray(rows)) return null;
  let best: RateReference | null = null;
  for (const row of rows as Record<string, unknown>[]) {
    if (typeof row !== "object" || row === null || row.modalidad !== CONSUMER_MODALITY) continue;
    const tibc = parseTibc(row.interes_bancario_corriente);
    const validFrom = parseDay(row.vigencia_desde);
    const validTo = parseDay(row.vigencia_hasta);
    if (tibc == null || !validFrom || !validTo || validTo < validFrom || validFrom > today) continue;
    if (best && best.validFrom >= validFrom) continue;
    const resolution = typeof row.resolucion === "string" && /^\d{1,6}$/.test(row.resolucion) ? row.resolucion : null;
    best = { tibc, usury: usuryFromTibc(tibc), validFrom, validTo, resolution, fetchedAt };
  }
  return best;
}

/** Whole days since the rate came into force. */
export function referenceAgeDays(reference: RateReference, today: string): number {
  return Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${reference.validFrom}T00:00:00Z`)) / 86_400_000);
}

export function isReferenceStale(reference: RateReference, today: string): boolean {
  return referenceAgeDays(reference, today) > REFERENCE_MAX_AGE_DAYS;
}

/** A card rate above the legal maximum. */
export function exceedsUsury(ea: number | null, reference: RateReference | null): boolean {
  return ea != null && reference != null && ea > reference.usury + 1e-9;
}
