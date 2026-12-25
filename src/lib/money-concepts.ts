// Pure, deterministic builders for contextual money-concept explainers.
//
// Zero database, zero React, zero I/O: every function takes figures Arca already
// computes, decides whether the concept is relevant right now, and returns finite,
// rounded values (or null when data is missing, zero, or not actionable). Never emits
// NaN, Infinity, or divides by zero.

import { eaToMonthly } from "@/lib/card-cost";
import { monthlyRate, paymentCoversInterest } from "@/lib/debt-interest";
import { nominalToEffectiveAnnual, nominalToMonthlyPercent } from "@/lib/debt-rate";
import { debtExtraMax, debtExtraStep, simulatePayoff, type SimDebt } from "@/lib/debt-simulate";
import { EMERGENCY_FUND_TARGET, RECURRING_RATIO_TARGET } from "@/lib/financial-health";
import type { SafeToSpend } from "@/lib/safe-to-spend";

export type ConceptId =
  | "learnEmergencyCushion"
  | "learnDebtCost"
  | "learnEffectiveRate"
  | "learnFixedCommitments"
  | "learnBudgetPacing"
  | "learnCardFullVsMin"
  | "learnPayYourselfFirst";

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function isPositiveFinite(value: number | null | undefined): value is number {
  return value != null && Number.isFinite(value) && value > 0;
}

function isNonNegativeFinite(value: number | null | undefined): value is number {
  return value != null && Number.isFinite(value) && value >= 0;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

// ── 1. Emergency cushion ──────────────────────────────────────────────────────

export interface EmergencyCushionConcept {
  id: "learnEmergencyCushion";
  liquidSavings: number;
  monthlySpending: number;
  monthsCovered: number;
  targetMonths: number;
  targetAmount: number;
  gapAmount: number;
  basis: "essential" | "all";
}

export function buildEmergencyCushionConcept(input: {
  liquidSavings: number | null | undefined;
  avgEssentialMonthly: number | null | undefined;
  avgAllMonthly: number | null | undefined;
  targetMonths?: number;
}): EmergencyCushionConcept | null {
  if (!isNonNegativeFinite(input.liquidSavings)) return null;
  const targetMonths = isPositiveFinite(input.targetMonths) ? input.targetMonths : EMERGENCY_FUND_TARGET;
  const useEssential = isPositiveFinite(input.avgEssentialMonthly);
  const monthly = useEssential
    ? input.avgEssentialMonthly
    : isPositiveFinite(input.avgAllMonthly)
      ? input.avgAllMonthly
      : null;
  if (!monthly) return null;

  const targetAmount = round2(monthly * targetMonths);
  const monthsCovered = round1(input.liquidSavings / monthly);
  if (!Number.isFinite(monthsCovered) || !Number.isFinite(targetAmount)) return null;

  return {
    id: "learnEmergencyCushion",
    liquidSavings: round2(input.liquidSavings),
    monthlySpending: round2(monthly),
    monthsCovered,
    targetMonths,
    targetAmount,
    gapAmount: Math.max(0, round2(targetAmount - input.liquidSavings)),
    basis: useEssential ? "essential" : "all",
  };
}

// ── 2. Debt cost (interest vs principal + small extra payment) ────────────────

export interface NamedSimDebt extends SimDebt {
  name?: string;
}

export interface DebtCostConcept {
  id: "learnDebtCost";
  debtId: number;
  debtName: string;
  balance: number;
  payment: number;
  annualRate: number;
  monthlyInterest: number;
  principalPart: number;
  interestSharePct: number;
  coversInterest: boolean;
  smallExtra: number | null;
  monthsSaved: number | null;
  interestSaved: number | null;
}

/** Small extra payment step count: €50 (5 × €10) or $50.000 COP (5 × $10.000). */
const SMALL_EXTRA_STEPS = 5;

export function buildDebtCostConcept(input: {
  debts: readonly NamedSimDebt[];
  currency: string;
}): DebtCostConcept | null {
  const active = input.debts.filter(
    (d) => isPositiveFinite(d.balance) && isPositiveFinite(d.payment),
  );
  const bearing = active.filter((d) => isPositiveFinite(d.annualRate));
  if (bearing.length === 0) return null;

  // Focus on the highest-rate open debt (ties: largest balance).
  const focus = [...bearing].sort(
    (a, b) => (b.annualRate ?? 0) - (a.annualRate ?? 0) || b.balance - a.balance,
  )[0];
  const rate = monthlyRate(focus.annualRate);
  if (rate <= 0) return null;

  const charges = isNonNegativeFinite(focus.charges) ? focus.charges : 0;
  const servicePayment = Math.max(0, round2(focus.payment - charges));
  if (servicePayment <= 0) return null;

  const monthlyInterest = round2(focus.balance * rate);
  const effectivePayment = round2(Math.min(servicePayment, focus.balance + monthlyInterest));
  const principalPart = Math.max(0, round2(Math.min(focus.balance, effectivePayment - monthlyInterest)));
  const interestSharePct = effectivePayment > 0 ? Math.min(100, Math.round((monthlyInterest / effectivePayment) * 100)) : 0;
  const coversInterest = paymentCoversInterest(focus.balance, effectivePayment, rate);

  // Use the app's own payoff simulator for a realistic small extra payment.
  const totalMonthly = active.reduce((s, d) => s + d.payment, 0);
  const step = debtExtraStep(input.currency);
  const maxExtra = debtExtraMax(totalMonthly, input.currency);
  const candidateExtra = Math.min(maxExtra, step * SMALL_EXTRA_STEPS);
  let smallExtra: number | null = null;
  let monthsSaved: number | null = null;
  let interestSaved: number | null = null;

  if (coversInterest && candidateExtra > 0) {
    const order = [...active]
      .sort((a, b) => (b.annualRate ?? 0) - (a.annualRate ?? 0) || a.balance - b.balance)
      .map((d) => d.id);
    const base = simulatePayoff(active, 0, 600, order);
    const withExtra = simulatePayoff(active, candidateExtra, 600, order, { rollover: true });
    if (base.months != null && withExtra.months != null) {
      const mSaved = Math.max(0, base.months - withExtra.months);
      const iSaved = Math.max(0, round2(base.interest - withExtra.interest));
      if (mSaved > 0 || iSaved > 0) {
        smallExtra = candidateExtra;
        monthsSaved = mSaved;
        interestSaved = iSaved;
      }
    }
  }

  return {
    id: "learnDebtCost",
    debtId: focus.id,
    debtName: focus.name?.trim() || "",
    balance: round2(focus.balance),
    payment: effectivePayment,
    annualRate: round2(focus.annualRate!),
    monthlyInterest,
    principalPart,
    interestSharePct,
    coversInterest,
    smallExtra,
    monthsSaved,
    interestSaved,
  };
}

// ── 3. Effective annual rate vs monthly rate ──────────────────────────────────

export interface EffectiveRateConcept {
  id: "learnEffectiveRate";
  label: string | null;
  effectiveAnnualPct: number;
  monthlyPct: number;
  simpleAnnualPct: number;
  compoundingDiffPct: number;
}

export function buildEffectiveRateConcept(input: {
  annualNominalPercent?: number | null;
  effectiveAnnualPercent?: number | null;
  label?: string | null;
}): EffectiveRateConcept | null {
  let effectiveAnnualPct = 0;
  let monthlyPct = 0;

  if (isPositiveFinite(input.effectiveAnnualPercent)) {
    effectiveAnnualPct = input.effectiveAnnualPercent;
    monthlyPct = eaToMonthly(effectiveAnnualPct);
  } else if (isPositiveFinite(input.annualNominalPercent)) {
    effectiveAnnualPct = nominalToEffectiveAnnual(input.annualNominalPercent);
    monthlyPct = nominalToMonthlyPercent(input.annualNominalPercent);
  } else {
    return null;
  }

  const simpleAnnualPct = monthlyPct * 12;
  const compoundingDiffPct = Math.max(0, effectiveAnnualPct - simpleAnnualPct);
  if (!Number.isFinite(effectiveAnnualPct) || !Number.isFinite(monthlyPct) || compoundingDiffPct < 0.01) {
    return null;
  }

  return {
    id: "learnEffectiveRate",
    label: input.label?.trim() || null,
    effectiveAnnualPct: round2(effectiveAnnualPct),
    monthlyPct: round2(monthlyPct),
    simpleAnnualPct: round2(simpleAnnualPct),
    compoundingDiffPct: round2(compoundingDiffPct),
  };
}

// ── 4. Fixed commitments vs income ────────────────────────────────────────────

export interface FixedCommitmentsConcept {
  id: "learnFixedCommitments";
  income: number;
  fixedMonthly: number;
  sharePct: number;
  leftForVariable: number;
  status: "comfortable" | "moderate" | "heavy";
}

const MODERATE_COMMITMENTS_RATIO = 0.55;

export function buildFixedCommitmentsConcept(input: {
  income: number | null | undefined;
  fixedMonthly: number | null | undefined;
}): FixedCommitmentsConcept | null {
  if (!isPositiveFinite(input.income) || !isPositiveFinite(input.fixedMonthly)) return null;
  const ratio = input.fixedMonthly / input.income;
  if (!Number.isFinite(ratio)) return null;

  const status: FixedCommitmentsConcept["status"] =
    ratio <= RECURRING_RATIO_TARGET
      ? "comfortable"
      : ratio <= MODERATE_COMMITMENTS_RATIO
        ? "moderate"
        : "heavy";

  return {
    id: "learnFixedCommitments",
    income: round2(input.income),
    fixedMonthly: round2(input.fixedMonthly),
    sharePct: Math.round(ratio * 100),
    leftForVariable: round2(input.income - input.fixedMonthly),
    status,
  };
}

// ── 5. Budget pacing ──────────────────────────────────────────────────────────

export interface BudgetPacingConcept {
  id: "learnBudgetPacing";
  isOver: boolean;
  /** True when spent + reserved bills exceed the budget even though spending alone has not. */
  overCommitted: boolean;
  committedAmount: number;
  committedPct: number;
  overAmount: number;
  spentPct: number;
  elapsedPct: number;
  aheadAmount: number;
  perDay: number;
  daysLeft: number;
}

export function buildBudgetPacingConcept(input: {
  figures: SafeToSpend | null | undefined;
  daysLeft: number | null | undefined;
  ended?: boolean;
}): BudgetPacingConcept | null {
  const f = input.figures;
  if (!f || input.ended || f.pace === "onPace") return null;
  if (!isPositiveFinite(f.target) || !isPositiveFinite(f.totalDays)) return null;
  const isOver = f.pace === "over";
  // Allow elapsed === 0 (day 1) when spending is already ahead of pace.
  if (!isOver && (!Number.isFinite(f.elapsed) || f.elapsed < 0)) return null;

  const aheadAmount = Math.max(0, round2(f.spent - f.even));
  if (!isOver && aheadAmount <= 0) return null;

  const committedAmount = round2(f.spent + f.reserved);
  const overAmount = Math.max(0, round2(committedAmount - f.target));
  const overCommitted = isOver && f.spent < f.target && committedAmount > f.target;
  const committedPct = Math.round((committedAmount / f.target) * 100);

  const dayToDayBudget = Math.max(0, f.target - f.billsSpent - f.reserved);
  const dayToDaySpent = Math.max(0, f.spent - f.billsSpent);
  const rawSpentPct = dayToDayBudget > 0 ? (dayToDaySpent / dayToDayBudget) * 100 : (f.spent / f.target) * 100;
  if (!Number.isFinite(rawSpentPct) || !Number.isFinite(committedPct)) return null;

  const daysLeft = isPositiveFinite(input.daysLeft) ? Math.max(1, Math.round(input.daysLeft)) : 1;

  return {
    id: "learnBudgetPacing",
    isOver,
    overCommitted,
    committedAmount,
    committedPct,
    overAmount,
    spentPct: Math.max(0, Math.round(rawSpentPct)),
    elapsedPct: Math.round(clamp01(f.elapsed) * 100),
    aheadAmount,
    perDay: Math.max(0, round2(f.perDay)),
    daysLeft,
  };
}

// ── 6. Paying a credit card in full vs the minimum ────────────────────────────

export interface CardFullVsMinConcept {
  id: "learnCardFullVsMin";
  cardName: string;
  totalPayment: number;
  minimumPayment: number;
  carriedBalance: number;
  payByDate: string | null;
  effectiveAnnualPct: number | null;
  monthlyInterestEstimate: number | null;
}

export function buildCardFullVsMinConcept(input: {
  cardName: string;
  totalPayment: number | null | undefined;
  minimumPayment: number | null | undefined;
  payByDate?: string | null;
  deferredEaPercent?: number | null;
}): CardFullVsMinConcept | null {
  if (!isPositiveFinite(input.totalPayment) || !isPositiveFinite(input.minimumPayment)) return null;
  if (input.minimumPayment >= input.totalPayment) return null;

  const carriedBalance = round2(input.totalPayment - input.minimumPayment);
  if (carriedBalance <= 0) return null;

  const hasRate = isPositiveFinite(input.deferredEaPercent);
  const monthlyInterestEstimate = hasRate
    ? round2(carriedBalance * (eaToMonthly(input.deferredEaPercent!) / 100))
    : null;

  return {
    id: "learnCardFullVsMin",
    cardName: input.cardName.trim() || "",
    totalPayment: round2(input.totalPayment),
    minimumPayment: round2(input.minimumPayment),
    carriedBalance,
    payByDate: input.payByDate ?? null,
    effectiveAnnualPct: hasRate ? round2(input.deferredEaPercent!) : null,
    monthlyInterestEstimate: monthlyInterestEstimate != null && Number.isFinite(monthlyInterestEstimate)
      ? monthlyInterestEstimate
      : null,
  };
}

// ── 7. "Pay yourself first" around payday ─────────────────────────────────────

export interface PayYourselfFirstConcept {
  id: "learnPayYourselfFirst";
  income: number;
  timing: "before" | "after";
  days: number;
  suggestedTenPct: number;
  plannedMonthlySaving: number | null;
  savedThisPeriod: number;
  hasGoals: boolean;
}

export const PAYDAY_WINDOW_BEFORE = 3;
export const PAYDAY_WINDOW_AFTER = 5;

export function buildPayYourselfFirstConcept(input: {
  income: number | null | undefined;
  daysToPayday: number | null | undefined;
  daysSincePayday: number | null | undefined;
  plannedMonthlySaving?: number | null;
  savedThisPeriod?: number | null;
  hasGoals?: boolean;
}): PayYourselfFirstConcept | null {
  if (!isPositiveFinite(input.income)) return null;

  let timing: "before" | "after" | null = null;
  let days = 0;

  if (isNonNegativeFinite(input.daysSincePayday) && input.daysSincePayday <= PAYDAY_WINDOW_AFTER) {
    timing = "after";
    days = Math.round(input.daysSincePayday);
  } else if (isNonNegativeFinite(input.daysToPayday) && input.daysToPayday <= PAYDAY_WINDOW_BEFORE) {
    timing = "before";
    days = Math.round(input.daysToPayday);
  }

  if (!timing) return null;

  return {
    id: "learnPayYourselfFirst",
    income: round2(input.income),
    timing,
    days,
    suggestedTenPct: round2(input.income * 0.1),
    plannedMonthlySaving: isPositiveFinite(input.plannedMonthlySaving) ? round2(input.plannedMonthlySaving) : null,
    savedThisPeriod: isNonNegativeFinite(input.savedThisPeriod) ? round2(input.savedThisPeriod) : 0,
    hasGoals: Boolean(input.hasGoals),
  };
}

export type MoneyConcept =
  | EmergencyCushionConcept
  | DebtCostConcept
  | EffectiveRateConcept
  | FixedCommitmentsConcept
  | BudgetPacingConcept
  | CardFullVsMinConcept
  | PayYourselfFirstConcept;

/** Drops nulls and preserves priority order. */
export function compactConcepts(list: readonly (MoneyConcept | null | undefined)[]): MoneyConcept[] {
  return list.filter((item): item is MoneyConcept => item != null);
}
