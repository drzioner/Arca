/**
 * The time of day a bank wrote into a transaction's description — ING's card payments
 * ("Datum: 24-10-2026 Tijd: 12:24") and transfers ("Datum/Tijd: 27-10-2026 01:42:33"),
 * or Colombian alerts ("el 05/12/2026 a las 10:15") — as "12:24". Transactions from
 * statements only carry a date, so most have none: null.
 */
export function transactionTime(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const dutch = raw.match(/\bTijd:\s*(?:\d{1,2}-\d{1,2}-\d{4}\s+)?(\d{1,2}):(\d{2})\b/i);
  if (dutch) return `${dutch[1].padStart(2, "0")}:${dutch[2]}`;
  const spanish = raw.match(/\ba\s+las\s+(\d{1,2}):(\d{2})(?::\d{2})?\b/i);
  if (spanish) return `${spanish[1].padStart(2, "0")}:${spanish[2]}`;
  return null;
}

/**
 * Parse a timestamp into whole UTC minutes for comparing two movements (alerts, future
 * phone notifications, or bank texts that include date + time). Returns null when only
 * a date is available so callers can fall back to the date-only window.
 */
export function parseOccurredAtMinutes(
  occurredAt: string | null | undefined,
  fallbackDate?: string | null,
  rawDescription?: string | null,
): number | null {
  const fromParts = (y: string, mo: string, d: string, h: string, mi: string): number | null => {
    const year = Number(y);
    const month = Number(mo);
    const day = Number(d);
    const hour = Number(h);
    const minute = Number(mi);
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
    const ms = Date.UTC(year, month - 1, day, hour, minute);
    return Number.isNaN(ms) ? null : Math.floor(ms / 60_000);
  };

  if (occurredAt) {
    const iso = occurredAt.trim().match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
    if (iso) return fromParts(iso[1], iso[2], iso[3], iso[4], iso[5]);
  }
  if (rawDescription) {
    const fullSpanish = rawDescription.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\s+a\s+las\s+(\d{1,2}):(\d{2})/i);
    if (fullSpanish) return fromParts(fullSpanish[3], fullSpanish[2], fullSpanish[1], fullSpanish[4], fullSpanish[5]);
    const fullDutch = rawDescription.match(/\b(\d{1,2})-(\d{1,2})-(\d{4})\s+(\d{1,2}):(\d{2})/);
    if (fullDutch) return fromParts(fullDutch[3], fullDutch[2], fullDutch[1], fullDutch[4], fullDutch[5]);
    const time = transactionTime(rawDescription);
    if (time && fallbackDate) {
      const dateMatch = fallbackDate.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (dateMatch) {
        const [h, mi] = time.split(":");
        return fromParts(dateMatch[1], dateMatch[2], dateMatch[3], h, mi);
      }
    }
  }
  return null;
}
