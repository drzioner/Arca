/**
 * Observed consumer lending rates per bank in Colombia and loan refinancing estimates.
 * Pure: the parser, staleness checks and refinancing maths, shared by the server, the loan
 * cost view and the tests. Fetching and storing: rate-reference-store.ts.
 *
 * Source: Superintendencia Financiera de Colombia, dataset "Tasas de interés activas por
 * tipo de crédito" on datos.gov.co, id qzsc-9esp, CC BY-SA 4.0 (the last two weekly
 * cutoffs of disbursed credit, consulted 2026-12-25).
 */
import { amortizationSchedule, monthlyRate } from "@/lib/debt-interest";
import { amortizedInstalment, effectiveAnnualToNominal, nominalToEffectiveAnnual } from "@/lib/debt-rate";
import { monthlyCharges } from "@/lib/debt-terms";

export const BANK_RATES_DATASET_ID = "qzsc-9esp";
export const BANK_RATES_DATASET_URL = `https://www.datos.gov.co/resource/${BANK_RATES_DATASET_ID}.json`;
export const BANK_RATES_LICENSE = "CC BY-SA 4.0";

/** Superintendencia Financiera code for banks ("BC-ESTABLECIMIENTO BANCARIO"). */
export const BANK_ENTITY_TYPE = "1";
export const CONSUMER_CREDIT_TYPE = "Consumo";

/** Older than this (since the dataset's latest cutoff date) and no saving is shown. */
export const BANK_RATES_MAX_AGE_DAYS = 45;

/** Consumer credit products relevant to refinancing, in display order. */
export const REFINANCE_PRODUCTS = ["free_investment", "balance_transfer", "payroll"] as const;
export type RefinanceProduct = (typeof REFINANCE_PRODUCTS)[number];

/** Product names as they appear in datos.gov.co dataset qzsc-9esp. */
export const SFC_REFINANCE_PRODUCTS = ["Libre inversión", "Compra de cartera", "Libranza otros"] as const;

/** Plausible observed E.A. percentages for consumer bank loans in Colombia. */
const MIN_BANK_EA = 1;
const MAX_BANK_EA = 100;
const MAX_BANK_NAME_LEN = 120;

export interface BankObservedRate {
  bank: string;
  product: RefinanceProduct;
  /** Disbursed-amount weighted effective annual rate (E.A. %), rounded to 2 decimals. */
  ea: number;
  /** Number of credits observed in the window. */
  credits: number;
}

export interface BankRatesSnapshot {
  /** Earliest cutoff date (fecha_corte) in the observed window, YYYY-MM-DD. */
  fromDate: string;
  /** Latest cutoff date (fecha_corte) in the observed window, YYYY-MM-DD. */
  asOfDate: string;
  /** ISO timestamp of the request that brought this snapshot. */
  fetchedAt: string;
  /** Minimal aggregated rows per bank and product, sorted by ascending E.A. */
  rows: BankObservedRate[];
}

export interface ComparableLoan {
  id: number;
  name: string;
  /** Remaining principal balance in COP. */
  remainingBalance: number;
  /** Remaining monthly instalments. */
  monthsRemaining: number;
  /** Current loan's effective annual rate (E.A. %). */
  ea: number;
  /** Current monthly capital + interest payment (excludes insurance and other charges). */
  currentMonthly: number;
  /** Remaining interest to be paid if the loan is kept as is. */
  remainingInterest: number;
}

export interface BankComparison {
  bank: string;
  product: RefinanceProduct;
  observedEa: number;
  credits: number;
  /** Loan's E.A. minus observed bank E.A. (positive when the bank is cheaper). */
  rateDiffEa: number;
  /** Estimated new monthly instalment at the observed rate (fees not included), whole COP. */
  estimatedMonthly: number;
  /** Current monthly capital+interest minus estimated new monthly instalment, whole COP. */
  monthlySaved: number;
  /** Estimated total interest at the observed rate over the remaining term, whole COP. */
  estimatedInterest: number;
  /** Current remaining interest minus estimated total interest, whole COP. */
  interestSaved: number;
  /** True only when the observed bank rate is lower and saves interest. */
  hasSaving: boolean;
}

export interface LoanComparisonResult {
  status: "ready" | "missing" | "stale";
  /** Empty whenever status is "missing" or "stale" so no saving can be shown. */
  rows: BankComparison[];
  /** Lowest-rate bank with positive interest saved, only when status is "ready". */
  best: BankComparison | null;
  fromDate: string | null;
  asOfDate: string | null;
}

function normalizeLabel(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/\s+/g, " ");
}

/** Maps an SFC producto_de_cr_dito label to a refinancing product key, or null. */
export function parseRefinanceProduct(value: unknown): RefinanceProduct | null {
  if (typeof value !== "string") return null;
  const norm = normalizeLabel(value);
  if (norm === "libre inversion") return "free_investment";
  if (norm === "compra de cartera") return "balance_transfer";
  if (norm === "libranza otros" || norm === "libranza") return "payroll";
  return null;
}

function parsePositiveNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : null;
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/%$/, "").replace(",", ".");
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function parsePositiveInt(value: unknown): number | null {
  const n = parsePositiveNumber(value);
  if (n == null || !Number.isInteger(n)) return null;
  return n;
}

/** "2026-12-11T00:00:00.000" → "2026-12-11", or null when it isn't a real date. */
function parseDay(value: unknown): string | null {
  const day = typeof value === "string" ? value.slice(0, 10) : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const date = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== day ? null : day;
}

/** How many published weekly cutoffs are read, newest first. */
export const BANK_RATES_CUTS = 2;
/** Rows asked per request; a week of these products is some 25 000. */
export const BANK_RATES_PAGE_SIZE = 5_000;

/** Fixed query for the newest weekly cutoff. Sends zero user data. */
export function latestCutRequestUrl(): string {
  return `${BANK_RATES_DATASET_URL}?${new URLSearchParams({ $select: "max(fecha_corte) as latest" })}`;
}

/**
 * Fixed query for one page of one cutoff's plain rows. The portal answers these in seconds,
 * while asking it to group the rows took minutes or never answered, so they are weighted
 * here (parseBankRateRows). Sends zero user data.
 */
export function bankRatesPageUrl(cutDate: string, page: number): string {
  const products = SFC_REFINANCE_PRODUCTS.map((p) => `'${p}'`).join(",");
  const query = new URLSearchParams({
    $select: [
      "nombre_entidad",
      "producto_de_cr_dito",
      "fecha_corte",
      "tasa_efectiva_promedio",
      "montos_desembolsados",
      "numero_de_creditos",
    ].join(","),
    $where: [
      `fecha_corte='${cutDate}T00:00:00.000'`,
      `tipo_de_cr_dito='${CONSUMER_CREDIT_TYPE}'`,
      `tipo_entidad='${BANK_ENTITY_TYPE}'`,
      `producto_de_cr_dito in(${products})`,
    ].join(" AND "),
    $order: ":id",
    $limit: String(BANK_RATES_PAGE_SIZE),
    $offset: String(page * BANK_RATES_PAGE_SIZE),
  });
  return `${BANK_RATES_DATASET_URL}?${query}`;
}

/** The newest cutoff in the answer to latestCutRequestUrl, or null when it isn't a date. */
export function parseLatestCut(rows: unknown): string | null {
  return Array.isArray(rows) ? parseDay((rows[0] as { latest?: unknown } | undefined)?.latest) : null;
}

/**
 * Parses either SoQL-aggregated rows or raw qzsc-9esp rows into minimal per-bank,
 * disbursed-amount-weighted E.A. rows. Returns null when no usable row remains.
 */
export function parseBankRateRows(rows: unknown, today: string, fetchedAt: string): BankRatesSnapshot | null {
  if (!Array.isArray(rows)) return null;

  type Bucket = { bank: string; product: RefinanceProduct; weightedSum: number; totalAmount: number; credits: number };
  const buckets = new Map<string, Bucket>();
  let fromDate: string | null = null;
  let asOfDate: string | null = null;

  for (const item of rows) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;

    if (row.tipo_entidad != null && String(row.tipo_entidad).trim() !== BANK_ENTITY_TYPE) continue;
    if (row.tipo_de_cr_dito != null && normalizeLabel(String(row.tipo_de_cr_dito)) !== normalizeLabel(CONSUMER_CREDIT_TYPE)) continue;

    const product = parseRefinanceProduct(row.producto_de_cr_dito);
    if (!product) continue;

    const bank = typeof row.nombre_entidad === "string" ? row.nombre_entidad.trim().replace(/\s+/g, " ") : "";
    if (!bank || bank.length > MAX_BANK_NAME_LEN) continue;

    const rowFrom = parseDay(row.from_date ?? row.fecha_corte);
    const rowTo = parseDay(row.to_date ?? row.fecha_corte);
    if (!rowFrom || !rowTo || rowTo < rowFrom || rowTo > today) continue;

    let weightedSum: number | null = null;
    let totalAmount: number | null = null;

    if (row.weighted_sum != null && row.total_amount != null) {
      weightedSum = parsePositiveNumber(row.weighted_sum);
      totalAmount = parsePositiveNumber(row.total_amount);
    } else {
      const rate = parsePositiveNumber(row.tasa_efectiva_promedio);
      const amount = parsePositiveNumber(row.montos_desembolsados);
      if (rate != null && amount != null) {
        weightedSum = rate * amount;
        totalAmount = amount;
      }
    }

    if (weightedSum == null || totalAmount == null) continue;
    const impliedEa = weightedSum / totalAmount;
    if (!Number.isFinite(impliedEa) || impliedEa < MIN_BANK_EA || impliedEa > MAX_BANK_EA) continue;

    const rawCredits = row.credit_count ?? row.numero_de_creditos;
    const credits = rawCredits == null ? 1 : parsePositiveInt(rawCredits);
    if (credits == null) continue;

    const key = `${product}\0${normalizeLabel(bank)}`;
    const existing = buckets.get(key);
    if (existing) {
      existing.weightedSum += weightedSum;
      existing.totalAmount += totalAmount;
      existing.credits += credits;
    } else {
      buckets.set(key, { bank, product, weightedSum, totalAmount, credits });
    }

    if (!fromDate || rowFrom < fromDate) fromDate = rowFrom;
    if (!asOfDate || rowTo > asOfDate) asOfDate = rowTo;
  }

  const aggregated: BankObservedRate[] = [];
  for (const bucket of buckets.values()) {
    const ea = Math.round((bucket.weightedSum / bucket.totalAmount) * 100) / 100;
    if (!Number.isFinite(ea) || ea < MIN_BANK_EA || ea > MAX_BANK_EA) continue;
    aggregated.push({ bank: bucket.bank, product: bucket.product, ea, credits: bucket.credits });
  }

  if (aggregated.length === 0 || !fromDate || !asOfDate) return null;

  aggregated.sort((a, b) => a.ea - b.ea || b.credits - a.credits || a.bank.localeCompare(b.bank));
  return { fromDate, asOfDate, fetchedAt, rows: aggregated };
}

/** Validates a stored JSON string from app_settings; returns null when corrupt or empty. */
export function parseStoredBankRates(raw: string | null): BankRatesSnapshot | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  const fromDate = parseDay(obj.fromDate);
  const asOfDate = parseDay(obj.asOfDate);
  const fetchedAt = typeof obj.fetchedAt === "string" && !Number.isNaN(Date.parse(obj.fetchedAt)) ? obj.fetchedAt : null;
  if (!fromDate || !asOfDate || asOfDate < fromDate || !fetchedAt || !Array.isArray(obj.rows)) return null;

  const rows: BankObservedRate[] = [];
  for (const item of obj.rows) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return null;
    const r = item as Record<string, unknown>;
    const bank = typeof r.bank === "string" ? r.bank.trim() : "";
    const product = REFINANCE_PRODUCTS.find((p) => p === r.product);
    const ea = typeof r.ea === "number" && Number.isFinite(r.ea) && r.ea >= MIN_BANK_EA && r.ea <= MAX_BANK_EA ? r.ea : null;
    const credits = typeof r.credits === "number" && Number.isInteger(r.credits) && r.credits >= 1 ? r.credits : null;
    if (!bank || !product || ea == null || credits == null) return null;
    rows.push({ bank, product, ea, credits });
  }
  return rows.length > 0 ? { fromDate, asOfDate, fetchedAt, rows } : null;
}

/** Whole days since the snapshot's latest cutoff date (`asOfDate`). */
export function bankRatesAgeDays(snapshot: BankRatesSnapshot, today: string): number {
  return Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${snapshot.asOfDate}T00:00:00Z`)) / 86_400_000);
}

export function isBankRatesStale(snapshot: BankRatesSnapshot, today: string): boolean {
  return bankRatesAgeDays(snapshot, today) > BANK_RATES_MAX_AGE_DAYS;
}

/** Products present in the snapshot, in canonical display order. */
export function availableProducts(snapshot: BankRatesSnapshot | null): RefinanceProduct[] {
  if (!snapshot) return [];
  const present = new Set(snapshot.rows.map((r) => r.product));
  return REFINANCE_PRODUCTS.filter((p) => present.has(p));
}

/**
 * Estimates moving `loan`'s remaining balance over its remaining term to a fixed-instalment
 * loan at `targetEa` (% E.A.). Fees and insurance are excluded on both sides.
 */
export function estimateRefinance(loan: ComparableLoan, targetEa: number): Omit<BankComparison, "bank" | "product" | "credits"> | null {
  if (!Number.isFinite(loan.remainingBalance) || loan.remainingBalance <= 0) return null;
  if (!Number.isInteger(loan.monthsRemaining) || loan.monthsRemaining < 1) return null;
  if (!Number.isFinite(loan.ea) || loan.ea <= 0) return null;
  if (!Number.isFinite(targetEa) || targetEa < 0 || targetEa > MAX_BANK_EA) return null;

  const nominal = effectiveAnnualToNominal(targetEa);
  const newMonthlyRaw = amortizedInstalment(loan.remainingBalance, loan.monthsRemaining, nominal);
  if (newMonthlyRaw == null) return null;

  const schedule = amortizationSchedule(loan.remainingBalance, newMonthlyRaw, monthlyRate(nominal));
  const newInterestRaw = schedule.reduce((sum, entry) => sum + entry.interest, 0);

  const estimatedMonthly = Math.round(newMonthlyRaw);
  const estimatedInterest = Math.round(newInterestRaw);
  const monthlySaved = Math.round(loan.currentMonthly - newMonthlyRaw);
  const interestSaved = Math.round(loan.remainingInterest - newInterestRaw);
  const rateDiffEa = Math.round((loan.ea - targetEa) * 100) / 100;
  const hasSaving = targetEa < loan.ea - 1e-6 && interestSaved > 0;

  return {
    observedEa: targetEa,
    rateDiffEa,
    estimatedMonthly,
    monthlySaved,
    estimatedInterest,
    interestSaved,
    hasSaving,
  };
}

/**
 * Compares a loan's E.A. against observed bank lending rates for one credit product.
 * Returns empty rows and no best saving whenever data is missing or stale.
 */
export function compareLoanToBankRates(
  loan: ComparableLoan,
  snapshot: BankRatesSnapshot | null,
  product: RefinanceProduct,
  today: string,
): LoanComparisonResult {
  if (!snapshot || snapshot.rows.length === 0) {
    return { status: "missing", rows: [], best: null, fromDate: null, asOfDate: null };
  }
  if (isBankRatesStale(snapshot, today)) {
    return { status: "stale", rows: [], best: null, fromDate: snapshot.fromDate, asOfDate: snapshot.asOfDate };
  }

  const rows: BankComparison[] = [];
  for (const observed of snapshot.rows) {
    if (observed.product !== product) continue;
    const estimate = estimateRefinance(loan, observed.ea);
    if (!estimate) continue;
    rows.push({
      bank: observed.bank,
      product: observed.product,
      credits: observed.credits,
      ...estimate,
    });
  }
  rows.sort((a, b) => a.observedEa - b.observedEa || b.credits - a.credits || a.bank.localeCompare(b.bank));

  const best = rows.find((r) => r.hasSaving) ?? null;
  return { status: "ready", rows, best, fromDate: snapshot.fromDate, asOfDate: snapshot.asOfDate };
}

/** Converts a computed debt into a refinancing-comparable loan, or null when missing balance, rate or term. */
export function toComparableLoan(computed: {
  debt: { id: number; name: string; interestRate: number | null; monthlyCharges?: number | null };
  currentBalance: number;
  monthsRemaining: number | null;
  neverPaysOff: boolean;
  instalment: number;
  remainingInterest: number;
}): ComparableLoan | null {
  if (computed.currentBalance <= 0) return null;
  if (computed.debt.interestRate == null || computed.debt.interestRate <= 0) return null;
  if (computed.monthsRemaining == null || computed.monthsRemaining < 1 || computed.neverPaysOff) return null;
  const ea = Math.round(nominalToEffectiveAnnual(computed.debt.interestRate) * 100) / 100;
  if (ea <= 0) return null;
  const currentMonthly = Math.max(0, computed.instalment - monthlyCharges(computed.debt));
  if (currentMonthly <= 0) return null;
  return {
    id: computed.debt.id,
    name: computed.debt.name,
    remainingBalance: computed.currentBalance,
    monthsRemaining: computed.monthsRemaining,
    ea,
    currentMonthly,
    remainingInterest: computed.remainingInterest,
  };
}
