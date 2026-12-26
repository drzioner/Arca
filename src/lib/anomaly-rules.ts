// Pure deterministic rules for proactive review findings on Home and in Notifications:
//   1. Possible double charge: two eligible expenses with the same amount, account, and
//      merchant/description within 2 days.
//   2. Unusual amount: an eligible expense much higher than what that merchant (or, with
//      too little merchant history, that category) normally costs, using a median/MAD rule
//      with a floor scaled to the user's own median expense (no hard-coded currency value).
//   3. Recurring price rise: a fixed recurring expense whose latest uninterrupted charge
//      stepped up meaningfully above its recent previous charges.
//
// Pure (no database imports), reusing median/daysBetween from recurring-detect/rhythm,
// FIXED_SPREAD from recurring-detect/amount, chargeRunStarts from recurring-charge-runs,
// normalizeMerchantKey from merchant-name, and resolveDisplayName from friendly-names.

import { isValidISODate } from "@/lib/date-valid";
import { resolveDisplayName } from "@/lib/friendly-names";
import { normalizeMerchantKey } from "@/lib/merchant-name";
import { chargeRunStarts } from "@/lib/recurring-charge-runs";
import { FIXED_SPREAD } from "@/lib/recurring-detect/amount";
import { daysBetween, median } from "@/lib/recurring-detect/rhythm";
import { roundToCents } from "@/lib/transaction-splits";

/** Only findings whose latest relevant charge falls within this many days are shown. */
export const ANOMALY_WINDOW_DAYS = 30;
/** Two matching charges up to this many calendar days apart may be a double charge. */
export const DOUBLE_CHARGE_MAX_DAYS = 2;
/** Minimum past samples required before judging an expense unusual for its merchant/category. */
export const UNUSUAL_MIN_SAMPLES = 4;
/** Expense must be at least this multiple of the median baseline, and also above every
 *  past sample: a big grocery run is several times the median and still ordinary. */
export const UNUSUAL_MIN_RATIO = 3;
/** Textbook Iglewicz-Hoaglin modified z-score threshold (0.6745 * (x - med) / MAD >= 3.5). */
export const UNUSUAL_MODIFIED_Z = 3.5;
const MAD_TO_SIGMA = 1.4826;
/** Minimum absolute difference above the baseline as a multiple of the user's own median expense. */
export const UNUSUAL_SPENDING_FLOOR_FACTOR = 1;
/** Minimum previous charges in the current run before calling a recurring price hike. */
export const RECURRING_MIN_PREVIOUS = 2;
/** Yearly items only repeat once a year, so allow a single prior charge. */
export const RECURRING_MIN_PREVIOUS_YEARLY = 1;
/** Minimum distinct short-gap repeats before treating consecutive-day/same-day charges as habitual. */
export const DOUBLE_CHARGE_HABIT_MIN_REPEATS = 3;
/** How many previous charges inside the current run establish the prior recurring price. */
export const RECURRING_PREV_LOOKBACK = 6;
/** Relative rise required above the previous recurring price (reuses FIXED_SPREAD = 5%). */
export const RECURRING_RISE_MIN_RATIO = FIXED_SPREAD;

export type AnomalyKind = "doubleCharge" | "unusualAmount" | "recurringPriceRise";

export const ANOMALY_KINDS: readonly AnomalyKind[] = [
  "doubleCharge",
  "unusualAmount",
  "recurringPriceRise",
];

export function isAnomalyKind(value: unknown): value is AnomalyKind {
  return typeof value === "string" && (ANOMALY_KINDS as readonly string[]).includes(value);
}

/** Validates a dismissal key against the exact format emitted by the rules below. */
export function isValidAnomalyKey(key: unknown, kind?: AnomalyKind): key is string {
  if (typeof key !== "string" || key.length > 100) return false;
  const match = /^(doubleCharge|unusualAmount|recurringPriceRise):(\d+(?::\d+)?)$/.exec(key);
  if (!match) return false;
  const [, prefix, rest] = match;
  if (kind && prefix !== kind) return false;
  if (prefix === "unusualAmount") return /^\d+$/.test(rest);
  return /^\d+:\d+$/.test(rest);
}

export interface AnomalyTransaction {
  id: number;
  date: string;
  direction: string;
  amount: number;
  correctedAmount: number | null;
  description: string;
  customName: string | null;
  account: string | null;
  accountName: string | null;
  merchantId: number | null;
  merchantName: string | null;
  categoryId: number | null;
  categoryName: string | null;
  recurringItemId: number | null;
  recurringName: string | null;
  recurringFriendlyName: string | null;
  isInternalTransfer: boolean;
  excludeFromReports: boolean;
  isReimbursement: boolean;
  isSplit: boolean;
  /** Reimbursed part of this expense (from reimbursements / shared cost), in positive units. */
  reimbursedAmount?: number;
}

export interface AnomalyRecurringItem {
  id: number;
  name: string;
  friendlyName: string | null;
  type: string;
  frequency: string;
  amountMode: string | null;
  active: boolean;
  paused: boolean;
  dismissed: boolean;
}

export interface AnomalyFinding {
  /** Stable key used for dismissal and notification subject. */
  key: string;
  kind: AnomalyKind;
  /** Most recent relevant date (YYYY-MM-DD), used for sorting newest first. */
  date: string;
  /** Display name of the merchant, description or recurring item. */
  name: string;
  /** Triggering amount (positive). */
  amount: number;
  /** Baseline/previous amount (positive; equal to `amount` for doubleCharge). */
  referenceAmount: number;
  /** Earlier charge date for doubleCharge, or previous step date where helpful. */
  previousDate?: string;
  accountName?: string | null;
  categoryName?: string | null;
  basis?: "merchant" | "category";
  sampleCount?: number;
  /** Whole percent increase (e.g. 11 for +11%). */
  pct?: number;
  /** Positive money difference (`amount - referenceAmount`). */
  diff?: number;
  href: string;
  transactionIds: number[];
  recurringItemId?: number;
}

export interface AnomalyInputs {
  /** Local YYYY-MM-DD. */
  today: string;
  transactions: readonly AnomalyTransaction[];
  recurringItems: readonly AnomalyRecurringItem[];
  dismissedKeys?: ReadonlySet<string>;
  /** Override lookback window in days (defaults to ANOMALY_WINDOW_DAYS). */
  windowDays?: number;
  /** When true, unusualAmount uses each expense's net share (subtracting reimbursedAmount). */
  netReimbursements?: boolean;
}

function effectiveAmount(tx: Pick<AnomalyTransaction, "amount" | "correctedAmount">): number {
  const raw = tx.correctedAmount ?? tx.amount;
  if (!Number.isFinite(raw)) return 0;
  return roundToCents(Math.abs(raw));
}

function netExpenseAmount(
  tx: Pick<AnomalyTransaction, "amount" | "correctedAmount" | "reimbursedAmount">,
  netReimbursements: boolean,
): number {
  const gross = effectiveAmount(tx);
  if (!netReimbursements) return gross;
  const reimbursed = tx.reimbursedAmount ?? 0;
  if (!Number.isFinite(reimbursed) || reimbursed <= 0) return gross;
  return roundToCents(Math.max(0, gross - Math.min(reimbursed, gross)));
}

function isHandledByPriceRiseRule(item: AnomalyRecurringItem): boolean {
  return item.type !== "income" && item.active && !item.paused && !item.dismissed && item.amountMode !== "variable";
}

function minPreviousCharges(frequency: string): number {
  return frequency === "yearly" ? RECURRING_MIN_PREVIOUS_YEARLY : RECURRING_MIN_PREVIOUS;
}

function rawAbsAmount(tx: Pick<AnomalyTransaction, "amount">): number {
  if (!Number.isFinite(tx.amount)) return 0;
  return roundToCents(Math.abs(tx.amount));
}

function toCents(amount: number): number {
  return Math.round(amount * 100);
}

function isEligibleExpense(tx: AnomalyTransaction, today: string): boolean {
  if (tx.direction !== "expense") return false;
  if (tx.isInternalTransfer || tx.excludeFromReports || tx.isReimbursement || tx.isSplit) return false;
  if (!isValidISODate(tx.date) || tx.date > today) return false;
  return effectiveAmount(tx) > 0;
}

function counterpartyKey(tx: AnomalyTransaction): string | null {
  if (tx.merchantId != null) return `m:${tx.merchantId}`;
  const normalized = normalizeMerchantKey(resolveDisplayName(tx));
  return normalized ? `d:${normalized}` : null;
}

function displayLabel(tx: AnomalyTransaction): string {
  return tx.merchantName ?? resolveDisplayName(tx);
}

function cutoffDate(today: string, windowDays: number): string {
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - windowDays);
  return d.toISOString().slice(0, 10);
}

function byDateThenId(a: AnomalyTransaction, b: AnomalyTransaction): number {
  return a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id;
}

function movementHref(txs: readonly AnomalyTransaction[], opts?: { recurring?: boolean }): string {
  const dates = txs.map((t) => t.date).sort();
  const params = new URLSearchParams({
    direction: "expense",
    from: dates[0],
    to: dates[dates.length - 1],
  });
  if (opts?.recurring) params.set("recurring", "1");
  // Filter by raw amount magnitude only when every linked row shares the same raw value
  // (Activity's min/max filters on ABS(transactions.amount), not correctedAmount).
  const rawAmounts = txs.map(rawAbsAmount);
  if (rawAmounts.length > 0 && rawAmounts.every((v) => v === rawAmounts[0]) && rawAmounts[0] > 0) {
    params.set("min", String(rawAmounts[0]));
    params.set("max", String(rawAmounts[0]));
  }
  return `/transactions?${params.toString()}`;
}

export function detectDoubleCharges(
  eligible: readonly AnomalyTransaction[],
  recurringById: ReadonlyMap<number, AnomalyRecurringItem>,
  cutoff: string,
): AnomalyFinding[] {
  const groups = new Map<string, AnomalyTransaction[]>();
  for (const tx of eligible) {
    const cp = counterpartyKey(tx);
    if (!cp) continue;
    const key = `${tx.account ?? ""}|${toCents(effectiveAmount(tx))}|${cp}`;
    const list = groups.get(key);
    if (list) list.push(tx);
    else groups.set(key, [tx]);
  }

  const out: AnomalyFinding[] = [];
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const sorted = [...list].sort(byDateThenId);

    // Measure whether repeats are already habitual using ONLY history older than the
    // recent window under review (never the charges being evaluated), requiring repeats
    // across at least two different calendar months. Different-day and same-day habits
    // are tracked separately so a genuine same-day double tap is still flagged even for a
    // habitual daily expense, and a same-day burst above the usual daily count (e.g. a
    // retry loop or a 3rd charge where 2/day is usual) is still flagged.
    const historyCountByDate = new Map<string, number>();
    const recentCountByDate = new Map<string, number>();
    for (const tx of sorted) {
      recentCountByDate.set(tx.date, (recentCountByDate.get(tx.date) ?? 0) + 1);
      if (tx.date < cutoff) {
        historyCountByDate.set(tx.date, (historyCountByDate.get(tx.date) ?? 0) + 1);
      }
    }
    const historyUniqueDates = [...historyCountByDate.keys()].sort();
    let differentDayRepeats = 0;
    const differentDayMonths = new Set<string>();
    for (let i = 0; i < historyUniqueDates.length - 1; i++) {
      const gap = daysBetween(historyUniqueDates[i], historyUniqueDates[i + 1]);
      if (gap > 0 && gap <= DOUBLE_CHARGE_MAX_DAYS) {
        differentDayRepeats++;
        differentDayMonths.add(historyUniqueDates[i + 1].slice(0, 7));
      }
    }
    const sameDayCounts: number[] = [];
    const sameDayMonths = new Set<string>();
    for (const [date, count] of historyCountByDate) {
      if (count >= 2) {
        sameDayCounts.push(count);
        sameDayMonths.add(date.slice(0, 7));
      }
    }
    const differentDayHabitual =
      differentDayRepeats >= DOUBLE_CHARGE_HABIT_MIN_REPEATS && differentDayMonths.size >= 2;
    const sameDayHabitual =
      sameDayCounts.length >= DOUBLE_CHARGE_HABIT_MIN_REPEATS && sameDayMonths.size >= 2;
    const usualDailyCount = sameDayHabitual ? Math.max(2, Math.floor(median(sameDayCounts))) : 0;

    // 1-based position of each charge within its calendar day (used to skip only the
    // expected first `usualDailyCount` charges when same-day repeats are habitual).
    const seenOnDate = new Map<string, number>();
    const occurrenceOnDate = new Map<number, number>();
    for (const tx of sorted) {
      const n = (seenOnDate.get(tx.date) ?? 0) + 1;
      seenOnDate.set(tx.date, n);
      occurrenceOnDate.set(tx.id, n);
    }

    for (let i = 0; i < sorted.length - 1; i++) {
      const a = sorted[i];
      const b = sorted[i + 1];
      if (b.date < cutoff) continue;
      if (a.id === b.id) continue;
      const gap = daysBetween(a.date, b.date);
      if (gap < 0 || gap > DOUBLE_CHARGE_MAX_DAYS) continue;
      if (gap === 0) {
        const dayTotal = recentCountByDate.get(b.date) ?? 0;
        const bIndex = occurrenceOnDate.get(b.id) ?? 0;
        if (sameDayHabitual && (dayTotal <= usualDailyCount || bIndex <= usualDailyCount)) continue;
      } else if (differentDayHabitual) {
        continue;
      }
      // Exclude an expected daily recurring item that legitimately repeats within 2 days.
      if (a.recurringItemId != null && b.recurringItemId != null && a.recurringItemId === b.recurringItemId) {
        const item = recurringById.get(a.recurringItemId);
        if (item && item.frequency === "daily") continue;
      }
      const lowId = Math.min(a.id, b.id);
      const highId = Math.max(a.id, b.id);
      const amount = effectiveAmount(b);
      out.push({
        key: `doubleCharge:${lowId}:${highId}`,
        kind: "doubleCharge",
        date: b.date,
        previousDate: a.date,
        name: displayLabel(b),
        amount,
        referenceAmount: amount,
        accountName: b.accountName ?? a.accountName,
        href: movementHref([a, b]),
        transactionIds: [lowId, highId],
      });
    }
  }
  return out;
}

export function detectRecurringPriceRises(
  eligible: readonly AnomalyTransaction[],
  recurringItems: readonly AnomalyRecurringItem[],
  cutoff: string,
): AnomalyFinding[] {
  const byItem = new Map<number, AnomalyTransaction[]>();
  for (const tx of eligible) {
    if (tx.recurringItemId == null) continue;
    const list = byItem.get(tx.recurringItemId);
    if (list) list.push(tx);
    else byItem.set(tx.recurringItemId, [tx]);
  }

  const out: AnomalyFinding[] = [];
  for (const item of recurringItems) {
    if (!isHandledByPriceRiseRule(item)) continue;
    const minPrev = minPreviousCharges(item.frequency);
    const txs = byItem.get(item.id);
    if (!txs || txs.length < minPrev + 1) continue;
    const sorted = [...txs].sort(byDateThenId);
    const runStarts = chargeRunStarts(sorted.map((t) => t.date), item.frequency);
    const runStart = runStarts[runStarts.length - 1];
    const run = sorted.slice(runStart);
    if (run.length < minPrev + 1) continue;

    // Walk back while charges match the latest price (same pattern as recurring-charges.tsx)
    // so dismissing a price rise keeps it dismissed on subsequent charges at that same price.
    const latestTx = run[run.length - 1];
    const latestCents = toCents(effectiveAmount(latestTx));
    let since = run.length - 1;
    while (since > 0 && toCents(effectiveAmount(run[since - 1])) === latestCents) {
      since--;
    }
    if (since < minPrev) continue;

    const firstRiseTx = run[since];
    // Only surface price rises that started inside the recent window.
    if (firstRiseTx.date < cutoff) continue;

    const prevSlice = run.slice(Math.max(0, since - RECURRING_PREV_LOOKBACK), since);
    if (prevSlice.length < minPrev) continue;
    const prevMedian = roundToCents(median(prevSlice.map(effectiveAmount)));
    if (prevMedian <= 0) continue;

    const latestAmount = effectiveAmount(latestTx);
    const diff = roundToCents(latestAmount - prevMedian);
    if (diff / prevMedian < RECURRING_RISE_MIN_RATIO) continue;

    const plateauTxs = run.slice(since);
    out.push({
      key: `recurringPriceRise:${item.id}:${firstRiseTx.id}`,
      kind: "recurringPriceRise",
      date: latestTx.date,
      previousDate: prevSlice[prevSlice.length - 1].date,
      name: item.friendlyName ?? item.name,
      amount: latestAmount,
      referenceAmount: prevMedian,
      diff,
      pct: Math.round((diff / prevMedian) * 100),
      href: movementHref([latestTx], { recurring: true }),
      transactionIds: plateauTxs.map((t) => t.id),
      recurringItemId: item.id,
    });
  }
  return out;
}

export function detectUnusualAmounts(
  eligible: readonly AnomalyTransaction[],
  cutoff: string,
  suppressTxIds: ReadonlySet<number> = new Set(),
  recurringById: ReadonlyMap<number, AnomalyRecurringItem> = new Map(),
  netReimbursements = false,
): AnomalyFinding[] {
  const amountOf = (tx: AnomalyTransaction) => netExpenseAmount(tx, netReimbursements);
  const nonzero = netReimbursements ? eligible.filter((tx) => amountOf(tx) > 0) : eligible;
  if (nonzero.length < UNUSUAL_MIN_SAMPLES + 1) return [];
  const userMedian = median(nonzero.map(amountOf));
  if (userMedian <= 0) return [];
  const spendingFloor = userMedian * UNUSUAL_SPENDING_FLOOR_FACTOR;

  const byCounterparty = new Map<string, AnomalyTransaction[]>();
  const byCategory = new Map<number, AnomalyTransaction[]>();
  for (const tx of nonzero) {
    const cp = counterpartyKey(tx);
    if (cp) {
      const list = byCounterparty.get(cp);
      if (list) list.push(tx);
      else byCounterparty.set(cp, [tx]);
    }
    if (tx.categoryId != null) {
      const list = byCategory.get(tx.categoryId);
      if (list) list.push(tx);
      else byCategory.set(tx.categoryId, [tx]);
    }
  }

  const out: AnomalyFinding[] = [];
  for (const tx of nonzero) {
    if (tx.date < cutoff) continue;
    if (suppressTxIds.has(tx.id)) continue;

    // Charges of a fixed recurring item handled by the price-rise rule never raise
    // unusualAmount, so dismissing a rise stays dismissed on every subsequent charge.
    const linkedRecurring = tx.recurringItemId != null ? recurringById.get(tx.recurringItemId) : undefined;
    if (linkedRecurring && isHandledByPriceRiseRule(linkedRecurring)) continue;

    const cp = counterpartyKey(tx);
    const merchantHistory = cp
      ? (byCounterparty.get(cp) ?? []).filter((h) => h.id !== tx.id && h.date <= tx.date)
      : [];
    const categoryHistory =
      merchantHistory.length < UNUSUAL_MIN_SAMPLES && tx.categoryId != null
        ? (byCategory.get(tx.categoryId) ?? []).filter((h) => h.id !== tx.id && h.date <= tx.date)
        : [];

    const basis: "merchant" | "category" | null =
      merchantHistory.length >= UNUSUAL_MIN_SAMPLES
        ? "merchant"
        : categoryHistory.length >= UNUSUAL_MIN_SAMPLES
          ? "category"
          : null;
    if (!basis) continue;

    const samples = (basis === "merchant" ? merchantHistory : categoryHistory).map(amountOf);
    const baseline = roundToCents(median(samples));
    if (baseline <= 0) continue;

    const amount = amountOf(tx);
    const diff = roundToCents(amount - baseline);
    if (diff < spendingFloor) continue;
    if (amount < baseline * UNUSUAL_MIN_RATIO) continue;
    // Not unusual if it was already paid here (or in this category) before.
    if (amount <= Math.max(...samples)) continue;

    const mad = median(samples.map((v) => Math.abs(v - baseline)));
    if (mad > 0 && diff < UNUSUAL_MODIFIED_Z * MAD_TO_SIGMA * mad) continue;

    out.push({
      key: `unusualAmount:${tx.id}`,
      kind: "unusualAmount",
      date: tx.date,
      name: displayLabel(tx),
      amount,
      referenceAmount: baseline,
      diff,
      pct: Math.round((diff / baseline) * 100),
      basis,
      sampleCount: samples.length,
      categoryName: tx.categoryName,
      accountName: tx.accountName,
      href: movementHref([tx]),
      transactionIds: [tx.id],
    });
  }
  return out;
}

/**
 * Runs all three proactive checks on recent eligible expenses, suppresses unusual-amount
 * duplicates for charges already surfaced as a recurring price rise, drops dismissed
 * findings, and returns the rest newest first.
 */
export function detectAnomalies(input: AnomalyInputs): AnomalyFinding[] {
  const windowDays = input.windowDays ?? ANOMALY_WINDOW_DAYS;
  const cutoff = cutoffDate(input.today, windowDays);
  const eligible = input.transactions.filter((tx) => isEligibleExpense(tx, input.today));
  if (eligible.length === 0) return [];

  const recurringById = new Map(input.recurringItems.map((item) => [item.id, item]));
  const priceRises = detectRecurringPriceRises(eligible, input.recurringItems, cutoff);
  const suppressed = new Set(priceRises.flatMap((f) => f.transactionIds));
  const doubleCharges = detectDoubleCharges(eligible, recurringById, cutoff);
  const unusualAmounts = detectUnusualAmounts(eligible, cutoff, suppressed, recurringById, input.netReimbursements === true);

  const dismissed = input.dismissedKeys ?? new Set<string>();
  return [...doubleCharges, ...priceRises, ...unusualAmounts]
    .filter((f) => !dismissed.has(f.key))
    .sort((a, b) => (a.date > b.date ? -1 : a.date < b.date ? 1 : a.kind.localeCompare(b.kind) || a.key.localeCompare(b.key)));
}
