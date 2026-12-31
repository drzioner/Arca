// What a movement counts as. The one rule behind every screen (docs/money-semantics.md):
// Home, Activity, Budget and every Insights tab add up what this file says, through
// src/lib/money-flow.ts. Free of the database, so it is tested on its own.

import { normalizeBudgetType } from "@/lib/format";
import { roundToCents } from "@/lib/transaction-splits";

/** The parts of spending, in the order they are stacked and listed. */
export const SPENDING_KINDS = ["needs", "commitments", "wants"] as const;
export type SpendingKind = (typeof SPENDING_KINDS)[number];

/**
 * income · needs, commitments, wants (spent) · saved (net) · paidBack (others returning
 * their share) · unresolved (money in that nobody said what it was) · null: left out, it
 * only changed places or the owner excluded it.
 */
export type MoneyKind = "income" | SpendingKind | "saved" | "paidBack" | "unresolved" | null;

export interface MoneyFacts {
  direction: string;
  categoryId: number | null;
  /** categories.group: "income", "savings" or "" (spending). */
  categoryGroup: string | null;
  /** The movement's own budget type, else its category's. */
  budgetType: string | null;
  isReimbursement: boolean;
  /** An internal transfer, or excluded from reports (outOfReportsExpr). */
  outOfReports: boolean;
  /** To or from a savings or investment account (savedTransferExpr). */
  savedTransfer?: boolean;
  /** Matched to a recurring income: a salary or benefit, whatever its category. */
  knownIncome?: boolean;
  /** Outgoing transfer to the holder's own name waiting for a pair or user decision. */
  pendingOwnMove?: boolean;
}

export function isSpendingKind(kind: MoneyKind | undefined): kind is SpendingKind {
  return (SPENDING_KINDS as readonly unknown[]).includes(kind);
}

/**
 * A category whose money is set aside (categories.group = "savings"): the money is
 * saved, not spent, so it never has a budget month. The one rule every screen uses
 * to tell savings from spending.
 */
export function isSavingsCategory(categoryGroup: string | null | undefined): boolean {
  return categoryGroup === "savings";
}

/** What spending with this budget type counts as; anything but a need or a commitment is a want. */
export function spendingKind(budgetType: string | null | undefined): SpendingKind {
  const part = normalizeBudgetType(budgetType);
  return part === "nodig" ? "needs" : part === "schulden" ? "commitments" : "wants";
}

/**
 * Money out is spent unless it was moved, saved or excluded, also before it has a
 * category. Money in has to say why it came: without a category it is unresolved, never
 * income, except a known salary.
 */
export function moneyKind(m: MoneyFacts): MoneyKind {
  if (m.isReimbursement) return m.direction === "income" && !m.outOfReports ? "paidBack" : null;
  if (m.savedTransfer) return "saved";
  if (m.outOfReports) return null;
  if (m.pendingOwnMove) return null;
  if (isSavingsCategory(m.categoryGroup)) return "saved";
  if (m.direction !== "income") return spendingKind(m.budgetType);
  return m.categoryId != null || m.knownIncome ? "income" : "unresolved";
}

export interface MoneyTotals {
  income: number;
  /** needs + commitments + wants. */
  spent: number;
  needs: number;
  commitments: number;
  wants: number;
  /** Put aside minus taken back; below zero when more came out of savings. */
  saved: number;
  paidBack: number;
  /** Money in waiting for its meaning: shown, never added to income. */
  unresolved: number;
}

/** What a movement adds to its kind: money taken out of savings lowers what was saved. */
export function moneyValue(m: { kind: MoneyKind; direction: string; amount: number }): number {
  return m.kind === "saved" && m.direction === "income" ? -m.amount : m.amount;
}

export function moneyTotals(movements: readonly { kind: MoneyKind; direction: string; amount: number }[]): MoneyTotals {
  const sums = { income: 0, needs: 0, commitments: 0, wants: 0, saved: 0, paidBack: 0, unresolved: 0 };
  for (const m of movements) if (m.kind) sums[m.kind] += moneyValue(m);
  const cents = Object.fromEntries(Object.entries(sums).map(([k, v]) => [k, roundToCents(v)])) as typeof sums;
  return { ...cents, spent: roundToCents(sums.needs + sums.commitments + sums.wants) };
}
