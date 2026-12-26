import { db } from "@/db";
import { accountReconciliations, banks, categories, goals } from "@/db/schema";
import { getBankBalances } from "@/lib/account-balances";
import { getDefaultCurrency, getFinancialMonthConfig } from "@/lib/app-settings";
import { getBillStatuses, UPCOMING_TYPES } from "@/lib/bill-status";
import { getCashFlowForecast } from "@/lib/cash-flow-forecast";
import { currentFinancialMonth, daysInclusive, offsetFinancialMonth, todayStr, type FinancialMonthConfig } from "@/lib/date-range";
import { getFinancialHealth } from "@/lib/financial-health-data";
import { getFreeMoneyState, type FreeMoneyState } from "@/lib/free-money";
import { buildEmergencyCushionConcept, type EmergencyCushionConcept } from "@/lib/money-concepts";
import { accountNumberSuffix, isInternalAccountNumber } from "@/lib/format";
import { loadDebtsData } from "@/app/debts/load-debts";
import { computeFreeBreakdown } from "@/lib/free-money-calc";
import type { SimDebt } from "@/lib/debt-simulate";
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
// getFreeMoneyState / computeFreeBreakdown (cycle & Libre), getBillStatuses (obligations),
// getBankBalances (accounts), loadDebtsData + SimDebt (extra debt simulator),
// getFinancialHealth + buildEmergencyCushionConcept (emergency cushion maths).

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
  savingsGoals: PaydayCushionGoal[];
  defaultGoalId: number | null;
  emergencyCushion: EmergencyCushionConcept | null;
  debts: PaydayDebtOption[];
  simDebts: SimDebt[];
  cardDebts: PaydayCardDebtNote[];
  suggestedDebtId: number | null;
  suggestedCushion: number;
  suggestedExtraDebt: number;
  /** Libre before the confirmed plan's cushion/extra reservations. */
  baseFreeAmount: number;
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

  const current = currentFinancialMonth(financialMonth);
  const monthKeys = [-1, 0, 1, 2, 3].map((ahead) => offsetFinancialMonth(current, ahead));

  const [
    cashFlow,
    statusMonths,
    catRows,
    bankRows,
    reconciliations,
    goalRows,
    debtsData,
    health,
  ] = await Promise.all([
    getCashFlowForecast(financialMonth),
    Promise.all(monthKeys.map((m) => getBillStatuses(m, financialMonth, UPCOMING_TYPES))),
    db.select({ id: categories.id, name: categories.name, configKey: categories.configKey }).from(categories),
    db.select({ date: banks.startingDate }).from(banks),
    db.select({ date: accountReconciliations.date }).from(accountReconciliations),
    db.select().from(goals),
    loadDebtsData(),
    getFinancialHealth(financialMonth).catch(() => null),
  ]);

  const catById = new Map(catRows.map((c) => [c.id, c]));
  const latestBalanceDate =
    [...bankRows.map((r) => r.date), ...reconciliations.map((r) => r.date)]
      .filter((d): d is string => d != null)
      .sort()
      .at(-1) ?? null;

  // Rebuild the exact bill entries that free-money counts before next payday, using the
  // single obligations list (getBillStatuses) so step 2 matches step 1 & step 6.
  const allStatuses = statusMonths.flat();
  const cycleTo = today <= freeState.until ? today : freeState.until;
  const seenKeys = new Set<string>();
  const allBills: PaydayBillEntry[] = [];
  for (const s of allStatuses) {
    if (s.source === "card" || s.skipped || s.item.type === "income") continue;
    if (s.dueDate == null || s.amount == null || s.amount <= 0) continue;
    if (s.dueDate < freeState.since || s.dueDate >= freeState.until) continue;
    const unpaid = s.paid !== true;
    const unrecordedAfterBalance =
      s.paid === true && s.unrecorded && (latestBalanceDate == null || s.dueDate >= latestBalanceDate);
    if (!unpaid && !unrecordedAfterBalance) continue;
    // Skip bills due today/overdue only if beyond cycleTo
    if (unpaid && s.dueDate <= today && s.dueDate > cycleTo) continue;
    const uniqueKey = `${s.key}:${s.dueDate}`;
    if (seenKeys.has(uniqueKey)) continue;
    seenKeys.add(uniqueKey);
    const cat = s.item.categoryId != null ? catById.get(s.item.categoryId) : undefined;
    allBills.push({
      key: uniqueKey,
      source: s.source,
      itemType: s.item.type,
      recurringItemId: s.recurringItemId,
      debtId: s.debtId,
      cardId: s.cardId,
      name: s.item.friendlyName ?? s.item.name,
      amount: s.amount,
      estimated: s.estimated,
      dueDate: s.dueDate,
      paid: s.paid === true,
      unrecorded: s.unrecorded,
      categoryId: s.item.categoryId ?? null,
      categoryName: cat?.name ?? null,
      categoryConfigKey: cat?.configKey ?? null,
      icon: s.icon,
      iconColor: s.iconColor,
      iconBackground: s.iconBackground,
    });
  }

  // Fallback for any forecast event not represented above (for example a future booked
  // expense) — keep the bill list honest with Libre.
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

  // Base free amount BEFORE any confirmed payday plan reservation.
  const baseBreakdown = computeFreeBreakdown({
    categories: freeState.categories,
    accounts: cashFlow.current,
    bills: freeState.bills,
    planReservation: 0,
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
    categories: freeState.breakdown.categories.map((row) => ({
      categoryId: row.categoryId,
      categoryName: row.categoryName,
      limit: row.limit,
      avg3: freeState.categories.find((c) => c.categoryId === row.categoryId)?.avg3 ?? 0,
    })),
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
    levers,
  };
}
