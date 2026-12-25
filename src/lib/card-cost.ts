/**
 * What an operation on a credit card costs: a purchase in instalments, a cash advance or
 * a balance transfer. Pure (no database), shared by the server, the screen and the tests.
 * Colombian pesos only, so every amount is a whole peso.
 *
 * Every result is an ESTIMATE:
 *  - Rates are quoted as E.A. (effective annual). The monthly rate is
 *    (1 + E.A.)^(1/12) − 1, which reproduces the pairs banks publish: Bancolombia's
 *    29.2231% E.A. = 2.1594% M.V. (its "Tasas de Tarjeta de Crédito" PDF, December 2026,
 *    consulted 2026-12-22).
 *  - One month of interest per instalment. A bank counts the real days between
 *    statements, so its first instalments differ.
 *  - Bancolombia bills equal principal (amount / instalments) each month and charges the
 *    interest on what is left, as its card statements show (checked 2026-12-22), so
 *    "constant_capital" is the default. Other issuers aren't confirmed: the method is a
 *    choice per card.
 */

export const COST_KINDS = ["purchase", "advance", "transfer"] as const;
export type CostKind = (typeof COST_KINDS)[number];

/** "fixed": the same instalment every month. "constant_capital": the same principal
 *  every month plus the interest on what is left, so the instalment goes down. */
export const COST_METHODS = ["fixed", "constant_capital"] as const;
export type CostMethod = (typeof COST_METHODS)[number];

export const MAX_INSTALMENTS = 60;
export const MAX_AMOUNT = 1_000_000_000;

export const ADVANCE_CHANNELS = ["branch", "app", "ownAtm", "otherAtm", "correspondent", "otherBranch", "abroad"] as const;
export type AdvanceChannel = (typeof ADVANCE_CHANNELS)[number];
/** Pesos per advance; a channel that is missing isn't known, 0 is free. */
export type AdvanceFees = Partial<Record<AdvanceChannel, number>>;

export const CARD_RATES = ["single", "deferred", "advance", "transfer", "late"] as const;
export type CardRate = (typeof CARD_RATES)[number];

/** A card's stored costs. Rates are E.A. percentages; null is not known, 0 is no interest. */
export interface CardCosts {
  rates: Record<CardRate, number | null>;
  advanceFees: AdvanceFees;
  /** "Cuota de manejo", a month. */
  monthlyFee: number | null;
  method: CostMethod;
}

export const EMPTY_CARD_COSTS: CardCosts = {
  rates: { single: null, deferred: null, advance: null, transfer: null, late: null },
  advanceFees: {},
  monthlyFee: null,
  method: "constant_capital",
};

// ── Rates ────────────────────────────────────────────────────────────────────

/** E.A. percentage → M.V. percentage. */
export function eaToMonthly(ea: number): number {
  return ea > 0 ? (Math.pow(1 + ea / 100, 1 / 12) - 1) * 100 : 0;
}

/** M.V. percentage → E.A. percentage. */
export function monthlyToEa(monthly: number): number {
  return monthly > 0 ? (Math.pow(1 + monthly / 100, 12) - 1) * 100 : 0;
}

// ── Instalments ──────────────────────────────────────────────────────────────

export interface Instalment {
  amount: number;
  interest: number;
  principal: number;
  balanceAfter: number;
}

/** The payment plan in whole pesos; the last instalment takes what rounding left over. */
export function instalmentPlan(amount: number, count: number, ea: number, method: CostMethod): Instalment[] {
  const rate = eaToMonthly(ea) / 100;
  const level = rate === 0 ? amount / count : (amount * rate) / (1 - Math.pow(1 + rate, -count));
  const plan: Instalment[] = [];
  let balance = amount;
  for (let k = 1; k <= count; k++) {
    const interest = Math.round(balance * rate);
    const wanted = method === "fixed" ? Math.round(level) - interest : Math.round(amount / count);
    const principal = k === count ? balance : Math.min(balance, Math.max(0, wanted));
    balance -= principal;
    plan.push({ amount: principal + interest, interest, principal, balanceAfter: balance });
  }
  return plan;
}

// ── The operation ────────────────────────────────────────────────────────────

export interface CostInput {
  kind: CostKind;
  amount: number;
  instalments: number;
  /** Only for an advance. */
  channel: AdvanceChannel;
}

export interface CostTotals {
  interest: number;
  total: number;
}

export interface CostResult extends CostTotals {
  /** E.A. percentage used. */
  rate: number;
  firstInstalment: number;
  lastInstalment: number;
  fee: number;
  /** An advance through a channel whose fee the card doesn't have: not in the total. */
  feeUnknown: boolean;
  /** A purchase in one instalment on a card without that rate: counted as no interest. */
  singleRateAssumed: boolean;
  /** What is paid on top, as a percentage of the amount. */
  extraPercent: number;
  /** The same operation paid back in one instalment. */
  single: CostTotals;
}

/** The stored rate an operation uses. */
export function rateKeyFor(kind: CostKind, instalments: number): CardRate {
  if (kind === "advance") return "advance";
  if (kind === "transfer") return "transfer";
  return instalments === 1 ? "single" : "deferred";
}

export function isValidCostInput(input: CostInput): boolean {
  return (
    Number.isSafeInteger(input.amount) &&
    input.amount > 0 &&
    input.amount <= MAX_AMOUNT &&
    Number.isInteger(input.instalments) &&
    input.instalments >= 1 &&
    input.instalments <= MAX_INSTALMENTS
  );
}

/** The cost, or the rate the card is missing. The input must be valid (isValidCostInput). */
export function cardCost(input: CostInput, costs: CardCosts): CostResult | { missingRate: CardRate } {
  if (!isValidCostInput(input)) throw new RangeError("Invalid card cost input");
  // Most cards charge nothing on a purchase in one instalment that is paid on time.
  const rateOf = (count: number) => {
    const key = rateKeyFor(input.kind, count);
    return costs.rates[key] ?? (key === "single" ? 0 : null);
  };
  const rate = rateOf(input.instalments);
  if (rate == null) return { missingRate: rateKeyFor(input.kind, input.instalments) };

  const storedFee = input.kind === "advance" ? costs.advanceFees[input.channel] : 0;
  const fee = storedFee ?? 0;
  const plan = instalmentPlan(input.amount, input.instalments, rate, costs.method);
  const interest = plan.reduce((sum, p) => sum + p.interest, 0);
  const singleInterest = instalmentPlan(input.amount, 1, rateOf(1) ?? rate, costs.method)[0].interest;
  return {
    rate,
    firstInstalment: plan[0].amount,
    lastInstalment: plan[plan.length - 1].amount,
    interest,
    fee,
    feeUnknown: storedFee == null,
    singleRateAssumed: input.kind === "purchase" && costs.rates.single == null,
    total: input.amount + interest + fee,
    extraPercent: ((interest + fee) / input.amount) * 100,
    single: { interest: singleInterest, total: input.amount + singleInterest + fee },
  };
}

// ── Dates ────────────────────────────────────────────────────────────────────

/** A day of a month (0-based, may overflow the year) as YYYY-MM-DD, clamped to its length. */
function dayIn(year: number, month: number, day: number): string {
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(day, last))).toISOString().slice(0, 10);
}

/**
 * The first and last payment date of an operation, from the card's cut-off and due day;
 * null when either isn't set. What is bought on the cut-off day is still in that statement.
 */
export function paymentDates(date: string, instalments: number, statementDay: number | null, dueDay: number | null): { first: string; last: string } | null {
  if (!statementDay || !dueDay) return null;
  const [year, month] = date.split("-").map(Number);
  const closing = date <= dayIn(year, month - 1, statementDay) ? month - 1 : month;
  const due = dueDay > statementDay ? closing : closing + 1;
  return { first: dayIn(year, due, dueDay), last: dayIn(year, due + instalments - 1, dueDay) };
}

// ── Stored values ────────────────────────────────────────────────────────────

/** No consumer rate comes near this; it only stops a slip like 292 for 29.2. */
const MAX_EA = 200;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isAmount = (value: unknown, max: number): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= max;

/** A card's costs as sent by the browser, checked field by field; null when anything is off. */
export function parseCardCosts(value: unknown): CardCosts | null {
  if (!isObject(value) || !isObject(value.rates) || !isObject(value.advanceFees)) return null;
  const rates = { ...EMPTY_CARD_COSTS.rates };
  for (const key of CARD_RATES) {
    const rate = value.rates[key] ?? null;
    if (rate !== null && !isAmount(rate, MAX_EA)) return null;
    rates[key] = rate;
  }
  const advanceFees: AdvanceFees = {};
  for (const channel of ADVANCE_CHANNELS) {
    const fee = value.advanceFees[channel] ?? null;
    if (fee === null) continue;
    if (!isAmount(fee, MAX_AMOUNT)) return null;
    advanceFees[channel] = Math.round(fee);
  }
  const monthlyFee = value.monthlyFee ?? null;
  if (monthlyFee !== null && !isAmount(monthlyFee, MAX_AMOUNT)) return null;
  const method = COST_METHODS.find((m) => m === value.method);
  if (!method) return null;
  return { rates, advanceFees, monthlyFee: monthlyFee === null ? null : Math.round(monthlyFee), method };
}
