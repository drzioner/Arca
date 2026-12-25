import { eq } from "drizzle-orm";
import { db } from "@/db";
import { appSettings } from "@/db/schema";
import { getDefaultCurrency } from "@/lib/app-settings";
import { CONSUMER_MODALITY, RATE_DATASET_URL, parseRateRows, type RateReference } from "@/lib/rate-reference";

// Keeps the usury rate up to date, for households in Colombian pesos only. Started once
// per server process from src/instrumentation.ts. It wakes every hour and asks when the
// stored rate has run out, at most once a day: about one request a month. A request that
// fails or brings nothing usable leaves the last good rate in place.
//
// The request carries no personal data: a fixed query and a User-Agent that names neither
// the app nor the household. RATE_REFERENCE_DISABLED=1 switches it off.

const REFERENCE_KEY = "co_rate_reference"; // JSON RateReference
const ATTEMPT_KEY = "co_rate_reference_attempt"; // ISO of the last request, whatever came of it

const CHECK_EVERY_MS = 60 * 60 * 1000;
const FIRST_CHECK_MS = 60 * 1000;
const RETRY_AFTER_MS = 23.5 * 60 * 60 * 1000;
const TIMEOUT_MS = 20_000;
const MAX_BODY_CHARS = 100_000;

const state = globalThis as typeof globalThis & { __arcaRateReferenceScheduler?: boolean };

async function readSetting(key: string): Promise<string | null> {
  const [row] = await db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, key)).limit(1);
  return row?.value ?? null;
}

async function writeSetting(key: string, value: string) {
  await db.insert(appSettings).values({ key, value }).onConflictDoUpdate({ target: appSettings.key, set: { value } });
}

/** The last good rate, or null when there has never been one. */
export async function getRateReference(): Promise<RateReference | null> {
  const raw = await readSetting(REFERENCE_KEY);
  return raw ? (JSON.parse(raw) as RateReference) : null;
}

/** Today in Colombia, where the rate comes into force at midnight. */
export function bogotaToday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function rateRequestUrl(): string {
  const query = new URLSearchParams({ $where: `modalidad='${CONSUMER_MODALITY}'`, $order: "vigencia_desde DESC", $limit: "4" });
  return `${RATE_DATASET_URL}?${query}`;
}

type Options = { now?: Date; fetchImpl?: typeof fetch };

/** One request. Throws when there is no usable answer; the stored rate is then untouched. */
async function fetchRateReference({ now = new Date(), fetchImpl = fetch }: Options): Promise<RateReference> {
  const res = await fetchImpl(rateRequestUrl(), {
    headers: { Accept: "application/json", "User-Agent": "rate-reference/1.0" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    redirect: "error",
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`datos.gov.co answered ${res.status}`);
  const body = await res.text();
  if (body.length > MAX_BODY_CHARS) throw new Error("datos.gov.co answered with far more than asked for");
  const reference = parseRateRows(JSON.parse(body), bogotaToday(now), now.toISOString());
  if (!reference) throw new Error("datos.gov.co has no usable consumer rate");
  return reference;
}

export type RefreshOutcome = "updated" | "unchanged" | "failed" | "not-due" | "not-cop";

/** Refreshes the rate when it is due. */
export async function refreshRateReference(options: Options = {}): Promise<RefreshOutcome> {
  const now = options.now ?? new Date();
  if ((await getDefaultCurrency()) !== "COP") return "not-cop";
  const stored = await getRateReference();
  if (stored && stored.validTo >= bogotaToday(now)) return "not-due";
  const attempt = await readSetting(ATTEMPT_KEY);
  if (attempt && now.getTime() - Date.parse(attempt) < RETRY_AFTER_MS) return "not-due";

  await writeSetting(ATTEMPT_KEY, now.toISOString());
  let reference: RateReference;
  try {
    reference = await fetchRateReference({ ...options, now });
  } catch (err) {
    console.warn("[rate-reference] kept the last good rate:", err instanceof Error ? err.message : err);
    return "failed";
  }
  // The new month isn't published yet, or the dataset went back in time.
  if (stored && reference.validFrom <= stored.validFrom) return "unchanged";
  await writeSetting(REFERENCE_KEY, JSON.stringify(reference));
  return "updated";
}

async function tick() {
  try {
    if ((await refreshRateReference()) === "updated") console.log("[rate-reference] stored this month's usury rate");
  } catch (err) {
    console.warn("[rate-reference] check failed:", err);
  }
}

export function isRateReferenceDisabled(): boolean {
  return process.env.RATE_REFERENCE_DISABLED === "1";
}

export function startRateReferenceScheduler() {
  if (state.__arcaRateReferenceScheduler || isRateReferenceDisabled()) return;
  state.__arcaRateReferenceScheduler = true;
  setTimeout(() => void tick(), FIRST_CHECK_MS).unref();
  setInterval(() => void tick(), CHECK_EVERY_MS).unref();
}
