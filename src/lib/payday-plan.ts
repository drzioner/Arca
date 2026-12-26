import { db } from "@/db";
import { categories, goals, recurringItems } from "@/db/schema";
import { getBankBalances } from "@/lib/account-balances";
import { getDefaultCurrency, getFinancialMonthConfig } from "@/lib/app-settings";
import { getCashFlowForecast } from "@/lib/cash-flow-forecast";
import { daysInclusive, todayStr, type FinancialMonthConfig } from "@/lib/date-range";
import { getFinancialHealth } from "@/lib/financial-health-data";
import { getFreeMoneyState, type FreeMoneyState } from "@/lib/free-money";
import { buildEmergencyCushionConcept, type EmergencyCushionConcept } from "@/lib/money-concepts";
import { accountNumberSuffix, isInternalAccountNumber } from "@/lib/format";
import { loadMovements } from "@/lib/money-flow";
import { loadDebtsData } from "@/app/debts/load-debts";
import { computeFreeBreakdown } from "@/lib/free-money-calc";
import type { SimDebt } from "@/lib/debt-simulate";
import { loadPaydayPreviewMatches, type PaydayPreviewMatches } from "@/lib/payday-plan-store";
import {
  buildShortfallLevers,
  cycleDaysCount,
  groupPaydayBills,
  isLongCycle,
  suggestPaydayAllocations,
  type PaydayBillEntry,
  type PaydayBillGroup,
  type PaydayShortfallLevers,
} from "@/lib/payday-plan-calc";

// Full server-side payload for /payday. Reuses every canonical source in Arca:
// getFreeMoneyState / computeFreeBreakdown (cycle, bills & Libre),
// getBankBalances (accounts), loadDebtsData + SimDebt (extra debt simulator),
// getFinancialHealth + buildEmergencyCushionConcept (emergency cushion maths),
// loadPaydayPreviewMatches (preview == saved even before a plan exists).

export interface PaydayAccountRow {
  id: number;
  name: string;
  suffix: string | null;
  cardType: string | null;
  balance: number;
}

export interface PaydayCushionGoal {
  id: number;
  name: string;
  targetAmount: number;
  currentAmount: number;
  monthlyContribution: number | null;
  isEmergency: boolean;
}

export interface PaydayDebtOption {
  id: number;
  name: string;
  balance: number;
  instalment: number;
  interestRate: number | null;
  principal: number | null;
  charges: number;
  monthsLeft: number | null;
  startsIn: number;
}

export interface PaydayCardDebtNote {
  bankId: number;
  name: string;
  owed: number;
  deferredEaPercent: number | null;
}

export type PaydaySetupReason = "noStartingBalance" | "noSalaryItem";

export interface PaydayAssistantData {
  ready: true;
  today: string;
  currency: string;
  freeState: FreeMoneyState;
  cycleDays: number;
  daysLeft: number;
  longCycle: boolean;
  accounts: PaydayAccountRow[];
  billGroups: PaydayBillGroup[];
  allBills: PaydayBillEntry[];
  categoryConfigKeys: Record<number, string | null>;
  savingsGoals: PaydayCushionGoal[];
  defaultGoalId: number | null;
  emergencyCushion: EmergencyCushionConcept | null;
  debts: PaydayDebtOption[];
  simDebts: SimDebt[];
  cardDebts: PaydayCardDebtNote[];
  suggestedDebtId: number | null;
  suggestedCushion: number;
  suggestedExtraDebt: number;
  /** Libre before the current cycle's new cushion/extra allocations (already excludes carried goal balances). */
  baseFreeAmount: number;
  /** Pre-matched done/held amounts for every candidate goal and open debt so preview equals saved. */
  previewMatches: PaydayPreviewMatches;
  levers: PaydayShortfallLevers;
}

export interface PaydayNotReadyData {
  ready: false;
  reason: PaydaySetupReason;
  currency: string;
  hasAccounts: boolean;
  hasStartingBalance: boolean;
}

export type PaydayPageData = PaydayAssistantData | PaydayNotReadyData;

function looksLikeEmergencyGoal(name: string): boolean {
  const n = name
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
  return /\b(emergencia|colchon|respaldo|emergency|cushion|noodfonds|buffer)\b/.test(n);
}

function monthsBetween(fromYm: string, toYm: string): number {
  const [fy, fm] = fromYm.split("-").map(Number);
  const [ty, tm] = toYm.split("-").map(Number);
  return (ty - fy) * 12 + (tm - fm);
}

export async function loadPaydayAssistantData(financialMonthConfig?: FinancialMonthConfig): Promise<PaydayPageData> {
  const financialMonth = financialMonthConfig ?? (await getFinancialMonthConfig());
  const currency = await getDefaultCurrency();
  const today = todayStr();

  const [freeState, bankBalances] = await Promise.all([
    getFreeMoneyState(financialMonth, { averages: true }),
    getBankBalances({ through: today }),
  ]);

  if (!freeState) {
    const cashFlow = await getCashFlowForecast(financialMonth);
    return {
      ready: false,
      reason: cashFlow.hasStartingBalance ? "noSalaryItem" : "noStartingBalance",
      currency,
      hasAccounts: bankBalances.length > 0,
      hasStartingBalance: cashFlow.hasStartingBalance,
    };
  }

  const cycleTo = today <= freeState.until ? today : freeState.until;

  const [catRows, recurringRows, goalRows, debtsData, health, cycle] = await Promise.all([
    db.select({ id: categories.id, name: categories.name, configKey: categories.configKey }).from(categories),
    db.select({ id: recurringItems.id, type: recurringItems.type }).from(recurringItems),
    db.select().from(goals),
    loadDebtsData(),
    getFinancialHealth(financialMonth).catch(() => null),
    loadMovements({ from: freeState.since, to: cycleTo, includeFundingElsewhere: true }),
  ]);

  const catById = new Map(catRows.map((c) => [c.id, c]));
  const recurringTypeById = new Map(recurringRows.map((r) => [r.id, r.type]));
  const categoryConfigKeys: Record<number, string | null> = Object.fromEntries(catRows.map((c) => [c.id, c.configKey ?? null]));

  // Use the exact list of items summed into freeState.bills so Step 2 and Step 6 always agree.
  const allBills: PaydayBillEntry[] = freeState.billItems.map((b) => {
    const cat = b.categoryId != null ? catById.get(b.categoryId) : undefined;
    const itemType =
      b.source === "debt"
        ? "debt"
        : b.source === "card"
          ? "card"
          : b.source === "transaction"
            ? "transaction"
            : (b.recurringItemId != null ? recurringTypeById.get(b.recurringItemId) : undefined) ?? "bill";
    return {
      key: b.key,
      source: b.source === "transaction" ? "recurring" : b.source,
      itemType,
      recurringItemId: b.recurringItemId,
      debtId: b.debtId,
      cardId: b.cardId,
      name: b.name,
      amount: b.amount,
      estimated: b.estimated,
      dueDate: b.dueDate,
      paid: b.paid,
      unrecorded: b.unrecorded,
      categoryId: b.categoryId,
      categoryName: cat?.name ?? null,
      categoryConfigKey: cat?.configKey ?? null,
      icon: b.icon,
      iconColor: b.iconColor,
      iconBackground: b.iconBackground,
    };
  });

  const billGroups = groupPaydayBills(allBills);

  const accounts: PaydayAccountRow[] = bankBalances.map((b) => ({
    id: b.id,
    name: b.displayName ?? (isInternalAccountNumber(b.accountNumber) ? null : b.accountNumber) ?? "—",
    suffix: accountNumberSuffix(b.accountNumber),
    cardType: b.cardType ?? null,
    balance: Number(b.balance) || 0,
  }));

  const savingsGoals: PaydayCushionGoal[] = goalRows
    .filter((g) => g.active && g.goalType === "savings")
    .map((g) => ({
      id: g.id,
      name: g.name,
      targetAmount: g.targetAmount,
      currentAmount: g.currentAmount,
      monthlyContribution: g.monthlyContribution ?? null,
      isEmergency: looksLikeEmergencyGoal(g.name),
    }))
    .sort((a, b) => Number(b.isEmergency) - Number(a.isEmergency) || a.name.localeCompare(b.name));

  const defaultGoalId = savingsGoals[0]?.id ?? null;

  const activeMonths = health?.monthTotals.filter((m) => m.income > 0 || m.expenses > 0) ?? [];
  const avgAllMonthly =
    activeMonths.length > 0
      ? activeMonths.reduce((s, m) => s + m.expenses, 0) / activeMonths.length
      : null;

  const emergencyCushion = buildEmergencyCushionConcept({
    liquidSavings: health?.liquidSavings ?? null,
    avgEssentialMonthly: health?.avgEssentialMonthly ?? null,
    avgAllMonthly,
  });

  const thisMonth = today.slice(0, 7);
  const openDebts = debtsData.computed.filter((c) => c.currentBalance > 0 && c.instalment > 0);
  const debts: PaydayDebtOption[] = openDebts
    .map((c) => {
      const startsIn = c.debt.firstPaymentMonth ? Math.max(0, monthsBetween(thisMonth, c.debt.firstPaymentMonth)) : 0;
      return {
        id: c.debt.id,
        name: c.debt.name,
        balance: c.currentBalance,
        instalment: c.instalment,
        interestRate: c.debt.interestRate ?? null,
        principal: c.principal ?? null,
        charges: c.debt.monthlyCharges ?? 0,
        monthsLeft: c.debt.termMonths ?? null,
        startsIn,
      };
    })
    .sort((a, b) => (b.interestRate ?? 0) - (a.interestRate ?? 0) || b.balance - a.balance);

  const simDebts: SimDebt[] = debts.map((d) => ({
    id: d.id,
    balance: d.balance,
    payment: d.instalment,
    annualRate: d.interestRate,
    principal: d.principal,
    charges: d.charges,
    monthsLeft: d.monthsLeft,
    startsIn: d.startsIn,
  }));

  const cardDebts: PaydayCardDebtNote[] = debtsData.cardDebts
    .filter((c) => c.owed > 0)
    .map((c) => ({
      bankId: c.bankId,
      name: c.name,
      owed: c.owed,
      deferredEaPercent: c.deferredEaPercent ?? null,
    }));

  const suggestedDebt = debts[0] ?? null;

  const previewMatches = await loadPaydayPreviewMatches({
    since: freeState.since,
    cycleTo,
    today,
    cycleMovements: cycle.movements,
    goalIds: savingsGoals.map((g) => g.id),
    debtIds: debts.map((d) => d.id),
  });

  // Base free amount BEFORE this cycle's new cushion/extra allocations (still excludes
  // emergency-fund goal balances built in earlier cycles).
  const baseBreakdown = computeFreeBreakdown({
    categories: freeState.categories,
    accounts: freeState.accounts,
    bills: freeState.bills,
    planReservation: freeState.carriedCushionReserved,
    hasOverall: freeState.hasOverall,
    recurringMode: freeState.recurringMode,
  });

  const cycleDays = cycleDaysCount(freeState.since, freeState.until);
  const daysLeft = Math.max(1, daysInclusive(today, freeState.until) - 1);

  const suggested = suggestPaydayAllocations({
    baseFree: baseBreakdown.amount,
    currency,
    cushionGap: emergencyCushion?.gapAmount ?? null,
    hasHighestRateDebt: suggestedDebt != null,
    highestDebtBalance: suggestedDebt?.balance ?? null,
  });

  const levers = buildShortfallLevers({
    bills: allBills,
    categories: freeState.breakdown.categories.map((row) => {
      const cat = freeState.categories.find((c) => c.categoryId === row.categoryId);
      return {
        categoryId: row.categoryId,
        categoryName: row.categoryName,
        limit: row.limit,
        avg3: cat?.avg3 ?? 0,
        configKey: categoryConfigKeys[row.categoryId] ?? null,
        hasRecurringBills: (cat?.pendingBills ?? 0) > 0 || (cat?.recurring ?? 0) > 0,
      };
    }),
    freeContext: {
      categories: freeState.categories,
      accounts: freeState.accounts,
      bills: freeState.bills,
      planReservation: freeState.plan?.totalReserved ?? freeState.carriedCushionReserved,
      hasOverall: freeState.hasOverall,
      recurringMode: freeState.recurringMode,
    },
  });

  return {
    ready: true,
    today,
    currency,
    freeState,
    cycleDays,
    daysLeft,
    longCycle: isLongCycle(cycleDays),
    accounts,
    billGroups,
    allBills,
    categoryConfigKeys,
    savingsGoals,
    defaultGoalId,
    emergencyCushion,
    debts,
    simDebts,
    cardDebts,
    suggestedDebtId: suggestedDebt?.id ?? null,
    suggestedCushion: suggested.cushion,
    suggestedExtraDebt: suggested.extraDebt,
    baseFreeAmount: baseBreakdown.amount,
    previewMatches,
    levers,
  };
}
