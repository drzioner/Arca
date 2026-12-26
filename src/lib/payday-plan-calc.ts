import { daysInclusive } from "@/lib/date-range";
import { debtExtraStep } from "@/lib/debt-simulate";
import { roundToCents } from "@/lib/transaction-splits";

// Pure calculations for the Payday assistant (/payday). Zero database, zero React,
// zero I/O: shared by server loaders, the client preview and unit tests so every screen
// agrees on cycle length, reservation/release, COP rounding, bill grouping and levers.

export type PaydayBillGroupKey = "home" | "family" | "subscriptions" | "debts" | "other";

export type PaydayItemStatus = "none" | "pending" | "partial" | "done";

export interface PaydayBillEntry {
  key: string;
  source: "recurring" | "debt" | "card";
  itemType: string;
  recurringItemId: number | null;
  debtId: number | null;
  cardId: number | null;
  name: string;
  amount: number;
  estimated: boolean;
  dueDate: string | null;
  paid: boolean;
  unrecorded: boolean;
  categoryId: number | null;
  categoryName: string | null;
  categoryConfigKey: string | null;
  icon: string | null;
  iconColor: string | null;
  iconBackground: string | null;
}

export interface PaydayBillGroup {
  key: PaydayBillGroupKey;
  total: number;
  estimated: boolean;
  bills: PaydayBillEntry[];
}

export interface PaydaySubscriptionLever {
  recurringItemId: number;
  name: string;
  amount: number;
  estimated: boolean;
  dueDate: string | null;
}

export interface PaydayBudgetLever {
  categoryId: number;
  categoryName: string;
  limit: number;
  avg3: number;
  saving: number;
}

export interface PaydayShortfallLevers {
  subscriptions: PaydaySubscriptionLever[];
  budgetsAboveAverage: PaydayBudgetLever[];
}

export interface PaydayReservation {
  cushionReserved: number;
  extraDebtReserved: number;
  totalReserved: number;
  cushionStatus: PaydayItemStatus;
  extraDebtStatus: PaydayItemStatus;
}

export const PAYDAY_GROUP_ORDER: readonly PaydayBillGroupKey[] = [
  "home",
  "family",
  "subscriptions",
  "debts",
  "other",
];

/** Rounds whole pesos for COP, or two decimals for decimal currencies. */
export function roundForCurrency(amount: number, currency: string): number {
  if (!Number.isFinite(amount)) return 0;
  return currency === "COP" ? Math.round(amount) : roundToCents(amount);
}

/** Length of `[since, until)` in whole calendar days (at least 1). */
export function cycleDaysCount(since: string, until: string): number {
  const inclusive = daysInclusive(since, until);
  return Math.max(1, inclusive - 1);
}

/** True when a payday cycle runs longer than a standard 31-day calendar month. */
export function isLongCycle(cycleDays: number): boolean {
  return cycleDays > 31;
}

/** Daily allowance over the remaining days of the cycle (whole pesos for COP). */
export function perDayAmount(amount: number, daysLeft: number, currency: string): number {
  const days = Math.max(1, Math.round(daysLeft));
  return roundForCurrency(amount / days, currency);
}

function itemStatus(planned: number, done: number): PaydayItemStatus {
  if (!(planned > 0)) return "none";
  if (done >= planned - 0.005) return "done";
  if (done > 0.005) return "partial";
  return "pending";
}

/**
 * Unreleased part of a confirmed payday plan. Once matching movements cover a planned
 * item (savings transfer / goal contribution for cushion, extra payment for debt), that
 * item stops being reserved so Libre never subtracts the same money twice.
 */
export function computePlannedReservation(input: {
  cushionAmount: number;
  cushionDone: number;
  extraDebtAmount: number;
  extraDebtDone: number;
}): PaydayReservation {
  const cushionPlanned = Math.max(0, roundToCents(input.cushionAmount));
  const cushionDone = Math.max(0, roundToCents(input.cushionDone));
  const extraPlanned = Math.max(0, roundToCents(input.extraDebtAmount));
  const extraDone = Math.max(0, roundToCents(input.extraDebtDone));

  const cushionReserved = Math.max(0, roundToCents(cushionPlanned - cushionDone));
  const extraDebtReserved = Math.max(0, roundToCents(extraPlanned - extraDone));
  const totalReserved = roundToCents(cushionReserved + extraDebtReserved);

  return {
    cushionReserved,
    extraDebtReserved,
    totalReserved,
    cushionStatus: itemStatus(cushionPlanned, cushionDone),
    extraDebtStatus: itemStatus(extraPlanned, extraDone),
  };
}

function normalizeText(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}

const FAMILY_KEYWORDS = /\b(padres|papa|mama|familia|parents|family|ouders|suegros|apoyo familiar|mesada)\b/;
const HOME_CONFIG_KEYS = new Set(["Housing", "Rent", "Mortgage", "Utilities", "Internet", "Phone", "Home"]);
const HOME_KEYWORDS = /\b(arriendo|alquiler|renta|administracion|servicios|energia|luz|agua|gas|internet|wifi|telefonia|hogar|casa|rent|housing|utilities|electric|water|heating|huur|woning|energie)\b/;

/** Classifies one obligation into the assistant's five plain-language groups. */
export function classifyPaydayBillGroup(
  bill: Pick<PaydayBillEntry, "source" | "itemType" | "name" | "categoryName" | "categoryConfigKey">,
): PaydayBillGroupKey {
  if (bill.source === "debt" || bill.source === "card" || bill.itemType === "debt") return "debts";
  if (bill.categoryConfigKey === "Loans") return "debts";
  if (bill.itemType === "subscription") return "subscriptions";

  const text = normalizeText(`${bill.name} ${bill.categoryName ?? ""}`);
  if (FAMILY_KEYWORDS.test(text)) return "family";
  if (bill.categoryConfigKey && HOME_CONFIG_KEYS.has(bill.categoryConfigKey)) return "home";
  if (HOME_KEYWORDS.test(text)) return "home";
  return "other";
}

/** Groups obligations in the assistant's display order, skipping empty groups. */
export function groupPaydayBills(bills: readonly PaydayBillEntry[]): PaydayBillGroup[] {
  const buckets = new Map<PaydayBillGroupKey, PaydayBillEntry[]>();
  for (const bill of bills) {
    const key = classifyPaydayBillGroup(bill);
    buckets.set(key, [...(buckets.get(key) ?? []), bill]);
  }
  const out: PaydayBillGroup[] = [];
  for (const key of PAYDAY_GROUP_ORDER) {
    const list = buckets.get(key);
    if (!list || list.length === 0) continue;
    list.sort((a, b) => (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") || a.name.localeCompare(b.name));
    out.push({
      key,
      total: roundToCents(list.reduce((s, b) => s + b.amount, 0)),
      estimated: list.some((b) => b.estimated),
      bills: list,
    });
  }
  return out;
}

/**
 * Concrete levers from the household's own data when the cycle result is negative:
 * active subscriptions that could be paused and category budgets set above their
 * 3-month average spend.
 */
export function buildShortfallLevers(input: {
  bills: readonly PaydayBillEntry[];
  categories: readonly { categoryId: number; categoryName: string; limit: number; avg3: number }[];
  maxPerList?: number;
}): PaydayShortfallLevers {
  const limit = input.maxPerList ?? 5;
  const subscriptions: PaydaySubscriptionLever[] = input.bills
    .filter((b) => b.source === "recurring" && b.itemType === "subscription" && b.recurringItemId != null && b.amount > 0)
    .sort((a, b) => b.amount - a.amount)
    .slice(0, limit)
    .map((b) => ({
      recurringItemId: b.recurringItemId!,
      name: b.name,
      amount: b.amount,
      estimated: b.estimated,
      dueDate: b.dueDate,
    }));

  const budgetsAboveAverage: PaydayBudgetLever[] = input.categories
    .filter((c) => c.limit > 0 && c.avg3 > 0 && c.limit - c.avg3 > 0.5)
    .map((c) => ({
      categoryId: c.categoryId,
      categoryName: c.categoryName,
      limit: roundToCents(c.limit),
      avg3: roundToCents(c.avg3),
      saving: roundToCents(c.limit - c.avg3),
    }))
    .sort((a, b) => b.saving - a.saving)
    .slice(0, limit);

  return { subscriptions, budgetsAboveAverage };
}

function roundDownToStep(amount: number, step: number, currency: string): number {
  if (!(amount > 0)) return 0;
  if (step <= 0) return roundForCurrency(amount, currency);
  const stepped = Math.floor(amount / step) * step;
  return roundForCurrency(stepped > 0 ? stepped : amount, currency);
}

/**
 * Default cushion and extra-debt suggestions for the assistant.
 * When `baseFree <= 0` (the household is already short for the cycle), both suggestions
 * are forced to 0.
 */
export function suggestPaydayAllocations(input: {
  /** Libre before any cushion or extra-debt allocation. */
  baseFree: number;
  currency: string;
  cushionGap: number | null;
  hasHighestRateDebt: boolean;
  highestDebtBalance: number | null;
}): { cushion: number; extraDebt: number } {
  const baseFree = roundForCurrency(input.baseFree, input.currency);
  if (baseFree <= 0) return { cushion: 0, extraDebt: 0 };

  const step = debtExtraStep(input.currency);

  // Suggest up to 10% of the cycle's free money toward the emergency cushion (never
  // exceeding the gap to the target months, when that gap is known).
  let cushion = 0;
  if (input.cushionGap == null || input.cushionGap > 0) {
    const rawCushion = baseFree * 0.1;
    const capped = input.cushionGap != null ? Math.min(rawCushion, input.cushionGap) : rawCushion;
    cushion = Math.min(baseFree, roundDownToStep(capped, step, input.currency));
  }

  // Suggest up to 10% of what remains toward the highest-rate open debt.
  let extraDebt = 0;
  const remaining = Math.max(0, roundForCurrency(baseFree - cushion, input.currency));
  if (input.hasHighestRateDebt && remaining > 0) {
    const rawExtra = remaining * 0.1;
    const capped = input.highestDebtBalance != null ? Math.min(rawExtra, input.highestDebtBalance) : rawExtra;
    extraDebt = Math.min(remaining, roundDownToStep(capped, step, input.currency));
  }

  return { cushion, extraDebt };
}

/** Counts how many planned items are done vs still pending for the compact Home card. */
export function classifyPlanProgress(plan: {
  cushionAmount: number;
  cushionStatus: PaydayItemStatus;
  extraDebtAmount: number;
  extraDebtStatus: PaydayItemStatus;
}): { doneCount: number; pendingCount: number; totalCount: number } {
  const statuses: PaydayItemStatus[] = [];
  if (plan.cushionAmount > 0) statuses.push(plan.cushionStatus);
  if (plan.extraDebtAmount > 0) statuses.push(plan.extraDebtStatus);
  const doneCount = statuses.filter((s) => s === "done").length;
  const totalCount = statuses.length;
  return { doneCount, pendingCount: totalCount - doneCount, totalCount };
}
