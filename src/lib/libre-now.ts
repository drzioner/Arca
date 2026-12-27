// Home's "Libre hasta el próximo pago" in the few facts an AI text needs, so what the AI
// writes can never say something else than Home does. Pure.

import { daysInclusive } from "@/lib/date-range";
import type { FreeMoneyState } from "@/lib/free-money";

export interface LibreNow {
  status: "short" | "free";
  /** What is missing when short, what is free otherwise; never negative. */
  amount: number;
  /** The next payday, YYYY-MM-DD. */
  until: string;
  daysLeft: number;
  /** Without category budgets the free figure has no day-to-day spending set aside. */
  hasBudgets: boolean;
}

export function libreNow(state: Pick<FreeMoneyState, "until" | "breakdown"> | null, today: string): LibreNow | null {
  if (!state) return null;
  const { amount, shortfall, categories } = state.breakdown;
  const short = amount < 0;
  return {
    status: short ? "short" : "free",
    amount: short ? shortfall : amount,
    until: state.until,
    daysLeft: Math.max(0, daysInclusive(today, state.until) - 1),
    hasBudgets: categories.length > 0,
  };
}

/** Part of a cache key: a text written for another situation or pay cycle is not reused. */
export function libreKey(libre: LibreNow | null): string {
  return libre ? `${libre.status}@${libre.until}` : "none";
}
