import { daysInclusive } from "@/lib/date-range";
import { debtExtraStep, payoffOrder, simulatePayoff, type SimDebt } from "@/lib/debt-simulate";
import { computeFreeBreakdown, type FreeBreakdownInput } from "@/lib/free-money-calc";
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
 * Unreleased part of a confirmed payday plan.
 * - For the extra debt payment, `extraDebtDone` (actual movements only) releases the reservation.
 * - For the cushion, `cushionDone` tracks progress toward the cycle target, while
 *   `cushionHeldInAccounts` keeps excluding money that still sits inside a counted account
 *   (including goal balances built in earlier cycles). Only money that leaves counted
 *   accounts or is removed from the goal stops being reserved.
 */
export function computePlannedReservation(input: {
  cushionAmount: number;
  cushionDone: number;
  cushionHeldInAccounts?: number;
  extraDebtAmount: number;
  extraDebtDone: number;
}): PaydayReservation {
  const cushionPlanned = Math.max(0, roundToCents(input.cushionAmount));
  const cushionDone = Math.max(0, roundToCents(input.cushionDone));
  const cushionHeld = Math.max(0, roundToCents(input.cushionHeldInAccounts ?? 0));
  const extraPlanned = Math.max(0, roundToCents(input.extraDebtAmount));
  const extraDone = Math.max(0, roundToCents(input.extraDebtDone));

  const cushionPending = Math.max(0, roundToCents(cushionPlanned - cushionDone));
  const cushionReserved = roundToCents(cushionPending + cushionHeld);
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

/** True when a category is essential (housing/rent, family support, loans, or carries recurring bills). */
export function isEssentialPaydayCategory(cat: {
  categoryName: string;
  configKey?: string | null;
  isEssential?: boolean;
  hasRecurringBills?: boolean;
}): boolean {
  if (cat.isEssential || cat.hasRecurringBills) return true;
  if (cat.configKey === "Loans") return true;
  if (cat.configKey && HOME_CONFIG_KEYS.has(cat.configKey)) return true;
  const text = normalizeText(cat.categoryName);
  return HOME_KEYWORDS.test(text) || FAMILY_KEYWORDS.test(text);
}

/**
 * Concrete levers from the household's own data when the cycle result is negative:
 * discretionary subscriptions that could be paused and non-essential category budgets
 * set above their average spend (with the exact Libre freed computed via computeFreeBreakdown).
 */
export function buildShortfallLevers(input: {
  bills: readonly PaydayBillEntry[];
  categories: readonly {
    categoryId: number;
    categoryName: string;
    limit: number;
    avg3: number;
    configKey?: string | null;
    isEssential?: boolean;
    hasRecurringBills?: boolean;
  }[];
  freeContext?: FreeBreakdownInput;
  maxPerList?: number;
}): PaydayShortfallLevers {
  const limit = input.maxPerList ?? 5;
  const subscriptions: PaydaySubscriptionLever[] = input.bills
    .filter((b) => {
      if (b.source !== "recurring" || b.itemType !== "subscription" || b.recurringItemId == null || !(b.amount > 0)) return false;
      const group = classifyPaydayBillGroup(b);
      return group !== "home" && group !== "family" && group !== "debts";
    })
    .sort((a, b) => b.amount - a.amount)
    .slice(0, limit)
    .map((b) => ({
      recurringItemId: b.recurringItemId!,
      name: b.name,
      amount: b.amount,
      estimated: b.estimated,
      dueDate: b.dueDate,
    }));

  // Any category that owns a non-subscription recurring bill is essential.
  const recurringCatIds = new Set<number>();
  for (const b of input.bills) {
    if (b.categoryId == null) continue;
    if (b.source === "debt" || b.source === "card" || (b.source === "recurring" && b.itemType !== "subscription")) {
      recurringCatIds.add(b.categoryId);
    }
  }

  const baseFree = input.freeContext ? computeFreeBreakdown(input.freeContext).amount : null;

  const budgetsAboveAverage: PaydayBudgetLever[] = input.categories
    .filter((c) => {
      if (!(c.limit > 0) || !(c.avg3 > 0) || !(c.limit - c.avg3 > 0.5)) return false;
      if (recurringCatIds.has(c.categoryId)) return false;
      return !isEssentialPaydayCategory(c);
    })
    .map((c) => {
      let saving = roundToCents(c.limit - c.avg3);
      if (input.freeContext && baseFree != null) {
        const nextContext: FreeBreakdownInput = input.freeContext.monthLimits
          ? {
              ...input.freeContext,
              monthLimits: { ...input.freeContext.monthLimits, [c.categoryId]: c.avg3 },
            }
          : {
              ...input.freeContext,
              limits: { ...(input.freeContext.limits ?? {}), [c.categoryId]: c.avg3 },
            };
        const nextFree = computeFreeBreakdown(nextContext).amount;
        saving = Math.max(0, roundToCents(nextFree - baseFree));
      }
      return {
        categoryId: c.categoryId,
        categoryName: c.categoryName,
        limit: roundToCents(c.limit),
        avg3: roundToCents(c.avg3),
        saving,
      };
    })
    .filter((c) => c.saving > 0.5)
    .sort((a, b) => b.saving - a.saving)
    .slice(0, limit);

  return { subscriptions, budgetsAboveAverage };
}

/**
 * Selects only the category budgets that the user actually edited and changed for the
 * chosen scope, so one-month overrides never silently overwrite permanent defaults.
 */
export function collectChangedBudgetTargets(input: {
  categories: readonly { categoryId: number; defaultBudget: number; monthBudget: number | null }[];
  draftLimits: Record<number, number>;
  budgetScope: "cycle" | "default";
  editedCategoryIds: ReadonlySet<number>;
}): { categoryId: number; amount: number }[] {
  const out: { categoryId: number; amount: number }[] = [];
  for (const c of input.categories) {
    if (!input.editedCategoryIds.has(c.categoryId)) continue;
    const next = input.draftLimits[c.categoryId] ?? 0;
    const prev = input.budgetScope === "cycle" ? (c.monthBudget ?? c.defaultBudget) : c.defaultBudget;
    if (next !== prev) out.push({ categoryId: c.categoryId, amount: next });
  }
  return out;
}

/**
 * Resolves effective cushion and extra-debt amounts: suggestions not edited by the user
 * automatically drop to 0 whenever Libre would be <= 0.
 */
export function resolvePaydayExtras(input: {
  baseFree: number;
  suggestedCushion: number;
  suggestedExtraDebt: number;
  cushionEdited: boolean;
  extraDebtEdited: boolean;
  typedCushion: number;
  typedExtraDebt: number;
}): { cushionAmount: number; extraDebtAmount: number } {
  const cushionAmount = input.cushionEdited
    ? Math.max(0, input.typedCushion)
    : input.baseFree > 0
      ? Math.max(0, input.suggestedCushion)
      : 0;
  const remaining = input.baseFree - cushionAmount;
  const extraDebtAmount = input.extraDebtEdited
    ? Math.max(0, input.typedExtraDebt)
    : remaining > 0
      ? Math.max(0, input.suggestedExtraDebt)
      : 0;
  return { cushionAmount, extraDebtAmount };
}

/**
 * Simulates the effect of adding a monthly extra payment on the selected debt.
 * Uses the same rollover mode (`rollover: true`) for both base and scenario so freed-up
 * minimums never masquerade as interest saved by a tiny extra payment.
 */
export function simulatePaydayExtraDebt(input: {
  simDebts: readonly SimDebt[];
  selectedDebtId: number | null;
  extraDebtAmount: number;
  currency: string;
}): {
  neverClears: boolean;
  monthsSaved: number;
  interestSaved: number;
  baseMonths: number | null;
  newMonths: number | null;
} | null {
  if (input.selectedDebtId == null || input.simDebts.length === 0) return null;
  if (!input.simDebts.some((d) => d.id === input.selectedDebtId)) return null;
  const defaultOrder = payoffOrder(input.simDebts);
  const preferred = [input.selectedDebtId, ...defaultOrder.filter((id) => id !== input.selectedDebtId)];
  const base = simulatePayoff(input.simDebts, 0, 600, preferred, { rollover: true });
  const withExtra =
    input.extraDebtAmount > 0
      ? simulatePayoff(input.simDebts, input.extraDebtAmount, 600, preferred, { rollover: true })
      : base;
  if (base.months == null) {
    return { neverClears: true, monthsSaved: 0, interestSaved: 0, baseMonths: null, newMonths: withExtra.months };
  }
  if (withExtra.months == null) {
    return { neverClears: true, monthsSaved: 0, interestSaved: 0, baseMonths: base.months, newMonths: null };
  }
  return {
    neverClears: false,
    monthsSaved: Math.max(0, base.months - withExtra.months),
    interestSaved: Math.max(0, roundForCurrency(base.interest - withExtra.interest, input.currency)),
    baseMonths: base.months,
    newMonths: withExtra.months,
  };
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
