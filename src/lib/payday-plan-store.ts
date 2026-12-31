import { and, asc, eq, gte, inArray, isNotNull, lte } from "drizzle-orm";
import { db } from "@/db";
import { banks, debtPayments, debtRecurring, debts, goals, paydayPlans, transactions, type PaydayPlan } from "@/db/schema";
import { computeDebt } from "@/app/debts/debt-shared";
import { isSetAside } from "@/lib/account-names";
import { shiftDate } from "@/lib/date-range";
import { classifyDebtSettlements } from "@/lib/debt-month-paid";
import { goalDeltaForTransaction } from "@/lib/goal-contributions";
import { loadMovements, type Movement } from "@/lib/money-flow";
import { computePlannedReservation, type PaydayItemStatus } from "@/lib/payday-plan-calc";
import { getTransactionSplitTotal, roundToCents } from "@/lib/transaction-splits";

// Storage and reservation-release tracking for confirmed payday plans (payday_plans).
// Kept separate from payday-plan.ts so free-money.ts reads it without a circular import.

export interface FreePlanState {
  cycleSince: string;
  cycleUntil: string;
  fundsMonth: string;
  cushionGoalId: number | null;
  cushionGoalName: string | null;
  cushionAmount: number;
  cushionDone: number;
  /** Cushion balance held inside counted accounts (current + earlier cycles built via payday plans). */
  cushionHeldInAccounts: number;
  /** Total cushion reserved in Libre: pending planned amount + cushionHeldInAccounts. */
  cushionReserved: number;
  cushionStatus: PaydayItemStatus;
  extraDebtId: number | null;
  extraDebtName: string | null;
  extraDebtAmount: number;
  /** Actual extra-payment bank movements in the cycle (the only amount that releases the reservation). */
  extraDebtDone: number;
  /** Manual extra payments logged on debt_payments in the cycle (may lack a bank movement). */
  extraDebtLogged: number;
  /** True when a manual extra payment was logged without a matching bank movement. */
  extraDebtUnrecorded: boolean;
  extraDebtReserved: number;
  extraDebtStatus: PaydayItemStatus;
  /** Total reserved in Libre (cushionReserved + extraDebtReserved, including earlier-cycle goal balances). */
  totalReserved: number;
  confirmedAt: string;
  updatedAt: string;
}

export interface CushionPreviewMatch {
  done: number;
  held: number;
  goalDoneInCycle: number;
  goalHeld: number;
}

export interface PaydayPreviewMatches {
  cushionByGoal: Record<number, CushionPreviewMatch>;
  cushionNoGoal: CushionPreviewMatch;
  unlinkedDoneInCycle: number;
  unlinkedHeldInCycle: number;
  carriedUnlinkedHeld: number;
  otherGoalsHeld: number;
  extraDebtById: Record<number, number>;
  extraDebtLoggedById: Record<number, number>;
}

export interface CyclePlanLoadResult {
  plan: FreePlanState | null;
  /** Cushion balance built in earlier payday plans still sitting in counted accounts (used when plan is null). */
  carriedCushionReserved: number;
}

const monthOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;

/** Finds the confirmed payday plan whose `[cycleSince, cycleUntil)` contains `today`. */
export async function findActivePaydayPlan(today: string): Promise<PaydayPlan | null> {
  const rows = await db
    .select()
    .from(paydayPlans)
    .where(lte(paydayPlans.cycleSince, today))
    .orderBy(asc(paydayPlans.cycleSince));
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i].cycleUntil > today) return rows[i];
  }
  return null;
}

interface RawTxForCushion {
  id: number;
  date: string;
  direction: string;
  amount: number;
  correctedAmount: number | null;
  account: string | null;
  transferPairId: number | null;
  goalId: number | null;
  recurringItemId: number | null;
}

/**
 * Signed change to the cushion balance sitting inside counted accounts for one transaction.
 * - Paired inside counted accounts (`banks`): money never left `accounts`, so inflows stay held (+amount)
 *   and withdrawals release (-amount).
 * - Unpaired expense leaving a counted savings account: money left `accounts`, so release (-amount).
 * - Unpaired expense leaving a non-savings counted account: money already left `accounts`, so held delta is 0.
 * - Unpaired income returning to a counted account: money returned from the goal, so release (-amount).
 */
function heldDeltaForTx(
  tx: { direction: string; amount: number; account: string | null; transferPairId: number | null },
  pairAccountById: ReadonlyMap<number, string | null>,
  countedAccounts: ReadonlySet<string>,
  savingsAccounts: ReadonlySet<string>,
): number {
  const pairAccount = tx.transferPairId != null ? (pairAccountById.get(tx.transferPairId) ?? null) : null;
  const stayedInCounted = tx.transferPairId != null && pairAccount != null && countedAccounts.has(pairAccount);
  if (tx.direction === "expense") {
    if (stayedInCounted) return tx.amount;
    if (tx.account != null && savingsAccounts.has(tx.account)) return -tx.amount;
    return 0;
  }
  return -tx.amount;
}

function dedupePairIds<T extends { id: number; direction: string; transferPairId: number | null }>(rows: readonly T[]): T[] {
  const byPair = new Map<number, T>();
  const out: T[] = [];
  for (const r of rows) {
    if (r.transferPairId == null) {
      out.push(r);
      continue;
    }
    const key = Math.min(r.id, r.transferPairId);
    const existing = byPair.get(key);
    if (!existing) {
      byPair.set(key, r);
      out.push(r);
      continue;
    }
    // Prefer the expense leg when both legs of a pair carry the same goal/marker.
    if (existing.direction !== "expense" && r.direction === "expense") {
      const idx = out.indexOf(existing);
      if (idx >= 0) out[idx] = r;
      byPair.set(key, r);
    }
  }
  return out;
}

async function computeCushionTracking(input: {
  since: string;
  cycleTo: string;
  today: string;
  cycleMovements: readonly Movement[];
  allPlans: readonly PaydayPlan[];
  candidateGoalIds: readonly number[];
}) {
  const earlierPlans = input.allPlans.filter((p) => p.cycleSince < input.since && p.cushionAmount > 0);
  const currentPlan = input.allPlans.find((p) => p.cycleSince === input.since) ?? null;

  // Earliest date we need to inspect for goal balances built through payday plans.
  const firstPlanSinceByGoal = new Map<number, string>();
  for (const p of earlierPlans) {
    if (p.cushionGoalId == null) continue;
    const prev = firstPlanSinceByGoal.get(p.cushionGoalId);
    if (!prev || p.cycleSince < prev) firstPlanSinceByGoal.set(p.cushionGoalId, p.cycleSince);
  }
  const trackedGoalIds = new Set<number>([...firstPlanSinceByGoal.keys(), ...input.candidateGoalIds]);
  if (currentPlan?.cushionGoalId != null) trackedGoalIds.add(currentPlan.cushionGoalId);

  let earliestDate = input.since;
  for (const p of earlierPlans) {
    if (p.cycleSince < earliestDate) earliestDate = p.cycleSince;
  }

  const [bankRows, goalTxRows, allSavedMoves] = await Promise.all([
    db.select({ accountNumber: banks.accountNumber, cardType: banks.cardType, transferKind: banks.transferKind }).from(banks),
    trackedGoalIds.size > 0
      ? db
          .select({
            id: transactions.id,
            date: transactions.date,
            direction: transactions.direction,
            amount: transactions.amount,
            correctedAmount: transactions.correctedAmount,
            account: transactions.account,
            transferPairId: transactions.transferPairId,
            goalId: transactions.goalId,
            recurringItemId: transactions.recurringItemId,
          })
          .from(transactions)
          .where(
            and(
              inArray(transactions.goalId, [...trackedGoalIds]),
              gte(transactions.date, earliestDate),
              lte(transactions.date, input.today),
            ),
          )
      : Promise.resolve([] as RawTxForCushion[]),
    earlierPlans.length > 0
      ? loadMovements({ from: earliestDate, to: input.today, includeFundingElsewhere: true }).then((r) =>
          r.movements.filter((m) => m.inPeriod && m.kind === "saved"),
        )
      : Promise.resolve(input.cycleMovements.filter((m) => m.inPeriod && m.kind === "saved")),
  ]);

  const countedAccounts = new Set(bankRows.map((b) => b.accountNumber).filter((v): v is string => !!v));
  const savingsAccounts = new Set(
    bankRows
      .filter((b) => b.cardType === "savings" || isSetAside({ transferKind: b.transferKind ?? null }))
      .map((b) => b.accountNumber)
      .filter((v): v is string => !!v),
  );

  // Lookup pair metadata (account, goalId, recurringItemId) for both goal-linked rows and saved moves.
  const pairIds = new Set<number>();
  for (const tx of goalTxRows) {
    if (tx.transferPairId != null) pairIds.add(tx.transferPairId);
  }
  const savedTxIds = new Set(allSavedMoves.map((m) => m.transactionId));
  const savedTxMetaRows =
    savedTxIds.size > 0
      ? await db
          .select({
            id: transactions.id,
            account: transactions.account,
            transferPairId: transactions.transferPairId,
            goalId: transactions.goalId,
            recurringItemId: transactions.recurringItemId,
          })
          .from(transactions)
          .where(inArray(transactions.id, [...savedTxIds]))
      : [];
  const savedTxMeta = new Map(savedTxMetaRows.map((r) => [r.id, r]));
  for (const r of savedTxMetaRows) {
    if (r.transferPairId != null) pairIds.add(r.transferPairId);
  }

  const pairRows =
    pairIds.size > 0
      ? await db
          .select({ id: transactions.id, account: transactions.account })
          .from(transactions)
          .where(inArray(transactions.id, [...pairIds]))
      : [];
  const pairAccountById = new Map(pairRows.map((r) => [r.id, r.account]));

  // Deduplicate pairs and ignore recurring movements (already accounted for in bills).
  const nonRecurringGoalTx = dedupePairIds(goalTxRows.filter((tx) => tx.recurringItemId == null));

  // Net goal-linked balance still inside counted accounts, and current-cycle progress per goal.
  const goalHeldById = new Map<number, number>();
  const goalDoneInCycleById = new Map<number, number>();
  for (const tx of nonRecurringGoalTx) {
    if (tx.goalId == null) continue;
    const amount = getTransactionSplitTotal(tx.amount, tx.correctedAmount);
    // Goal balance from earlier cycles starts at the earliest payday plan that targeted that goal.
    const startDate = firstPlanSinceByGoal.get(tx.goalId) ?? input.since;
    if (tx.date >= startDate && tx.date <= input.today) {
      const hDelta = heldDeltaForTx(
        { direction: tx.direction, amount, account: tx.account, transferPairId: tx.transferPairId },
        pairAccountById,
        countedAccounts,
        savingsAccounts,
      );
      goalHeldById.set(tx.goalId, (goalHeldById.get(tx.goalId) ?? 0) + hDelta);
    }
    if (tx.date >= input.since && tx.date <= input.cycleTo) {
      const dDelta = goalDeltaForTransaction(tx.direction, amount);
      goalDoneInCycleById.set(tx.goalId, (goalDoneInCycleById.get(tx.goalId) ?? 0) + dDelta);
    }
  }
  for (const [gid, val] of goalHeldById) {
    goalHeldById.set(gid, Math.max(0, roundToCents(val)));
  }

  // Unlinked non-recurring saved movements (no goalId on the row).
  const unlinkedSaved = allSavedMoves.filter((m) => {
    if (m.recurring) return false;
    const meta = savedTxMeta.get(m.transactionId);
    if (meta?.recurringItemId != null) return false;
    if (meta?.goalId != null) return false;
    return true;
  });

  // Track unlinked savings balance built during earlier payday plans (capped per plan).
  let carriedUnlinkedHeld = 0;
  for (let i = 0; i < earlierPlans.length; i++) {
    const p = earlierPlans[i];
    const pEnd = shiftDate(p.cycleUntil, -1);
    let planGoalDone = 0;
    if (p.cushionGoalId != null) {
      for (const tx of nonRecurringGoalTx) {
        if (tx.goalId !== p.cushionGoalId || tx.date < p.cycleSince || tx.date > pEnd) continue;
        planGoalDone += goalDeltaForTransaction(tx.direction, getTransactionSplitTotal(tx.amount, tx.correctedAmount));
      }
    }
    let planUnlinkedHeld = 0;
    for (const m of unlinkedSaved) {
      if (m.date < p.cycleSince || m.date > pEnd) continue;
      const meta = savedTxMeta.get(m.transactionId);
      planUnlinkedHeld += heldDeltaForTx(
        {
          direction: m.direction,
          amount: m.amount,
          account: meta?.account ?? m.account,
          transferPairId: meta?.transferPairId ?? null,
        },
        pairAccountById,
        countedAccounts,
        savingsAccounts,
      );
    }
    const cap = Math.max(0, roundToCents(p.cushionAmount - Math.max(0, planGoalDone)));
    if (planUnlinkedHeld >= 0) {
      carriedUnlinkedHeld = roundToCents(carriedUnlinkedHeld + Math.min(cap, planUnlinkedHeld));
    } else {
      carriedUnlinkedHeld = Math.max(0, roundToCents(carriedUnlinkedHeld + planUnlinkedHeld));
    }
  }

  // Current cycle unlinked savings progress and held-in-accounts delta.
  let unlinkedDoneInCycle = 0;
  let unlinkedHeldInCycle = 0;
  for (const m of unlinkedSaved) {
    if (m.date < input.since || m.date > input.cycleTo) continue;
    unlinkedDoneInCycle += goalDeltaForTransaction(m.direction, m.amount);
    const meta = savedTxMeta.get(m.transactionId);
    unlinkedHeldInCycle += heldDeltaForTx(
      {
        direction: m.direction,
        amount: m.amount,
        account: meta?.account ?? m.account,
        transferPairId: meta?.transferPairId ?? null,
      },
      pairAccountById,
      countedAccounts,
      savingsAccounts,
    );
  }
  unlinkedDoneInCycle = roundToCents(unlinkedDoneInCycle);
  unlinkedHeldInCycle = roundToCents(unlinkedHeldInCycle);

  // If unlinked savings were withdrawn this cycle, reduce carriedUnlinkedHeld accordingly.
  const effectiveCarriedUnlinkedHeld =
    unlinkedHeldInCycle < 0
      ? Math.max(0, roundToCents(carriedUnlinkedHeld + unlinkedHeldInCycle))
      : carriedUnlinkedHeld;

  return {
    firstPlanSinceByGoal,
    goalHeldById,
    goalDoneInCycleById,
    unlinkedDoneInCycle,
    unlinkedHeldInCycle,
    carriedUnlinkedHeld: effectiveCarriedUnlinkedHeld,
  };
}

/**
 * Computes extra-debt progress for one or more debts using the full debt history and
 * `classifyDebtSettlements` (the same rule as Debts/Upcoming).
 * Only actual bank movements release the reservation; manual `debt_payments` rows
 * logged without a movement are returned separately as `logged` so the UI can warn.
 */
async function computeExtraDebtProgress(input: {
  debtIds: readonly number[];
  since: string;
  cycleTo: string;
}): Promise<{ doneById: Map<number, number>; loggedById: Map<number, number> }> {
  const doneById = new Map<number, number>();
  const loggedById = new Map<number, number>();
  const uniqueIds = [...new Set(input.debtIds)];
  if (uniqueIds.length === 0) return { doneById, loggedById };

  const [debtRows, linkRows, paymentRows, txRows] = await Promise.all([
    db.select().from(debts).where(inArray(debts.id, uniqueIds)),
    db
      .select({ debtId: debtRecurring.debtId, recurringItemId: debtRecurring.recurringItemId })
      .from(debtRecurring)
      .where(inArray(debtRecurring.debtId, uniqueIds)),
    db.select().from(debtPayments).where(inArray(debtPayments.debtId, uniqueIds)),
    db
      .select({
        id: transactions.id,
        debtId: transactions.debtId,
        direction: transactions.direction,
        date: transactions.date,
        amount: transactions.amount,
        correctedAmount: transactions.correctedAmount,
        recurringItemId: transactions.recurringItemId,
      })
      .from(transactions)
      .where(and(inArray(transactions.debtId, uniqueIds), eq(transactions.direction, "expense"), lte(transactions.date, input.cycleTo))),
  ]);

  const linkedDebtIds = new Set(linkRows.map((l) => l.debtId));
  for (const debt of debtRows) {
    const ownPayments = paymentRows.filter((p) => p.debtId === debt.id);
    const loggedExtra = ownPayments
      .filter((p) => p.kind === "extra" && p.date >= input.since && p.date <= input.cycleTo)
      .reduce((s, p) => s + Math.max(0, p.amount), 0);
    loggedById.set(debt.id, roundToCents(loggedExtra));

    const ownTx = txRows.filter((t) => t.debtId === debt.id);
    let taggedExtra = 0;
    if (linkedDebtIds.has(debt.id)) {
      // Linked debts pay their regular instalment via the recurring item; any tagged
      // movement without a recurring link is an extra payment.
      for (const tx of ownTx) {
        if (tx.date < input.since || tx.date > input.cycleTo) continue;
        if (tx.recurringItemId == null) {
          taggedExtra += getTransactionSplitTotal(tx.amount, tx.correctedAmount);
        }
      }
    } else {
      // Unlinked debts: use the full history and the shared debtSettlements rule so
      // an instalment paid before the cycle (or an overdue one) is classified accurately.
      const extraPayments = ownPayments.filter((p) => p.kind === "extra");
      const minPayments = ownPayments.filter((p) => p.kind === "minimum");
      const computed = computeDebt(debt, null, extraPayments);
      const lastMonth = computed.lastPaymentDate ? monthOf(computed.lastPaymentDate) : null;
      const normalized = ownTx.map((t) => ({
        id: t.id,
        debtId: t.debtId,
        direction: t.direction,
        date: t.date,
        amount: getTransactionSplitTotal(t.amount, t.correctedAmount),
      }));
      const { extras } = classifyDebtSettlements(debt, minPayments, normalized, lastMonth);
      for (const tx of extras) {
        if (tx.date >= input.since && tx.date <= input.cycleTo) {
          taggedExtra += tx.amount;
        }
      }
    }
    doneById.set(debt.id, Math.max(0, roundToCents(taggedExtra)));
  }

  return { doneById, loggedById };
}

/**
 * Loads the confirmed payday plan for the cycle (plus any cushion balance built through
 * earlier payday plans that still sits in counted accounts).
 */
export async function loadCyclePlanState(input: {
  since: string;
  cycleTo: string;
  today?: string;
  cycleMovements: readonly Movement[];
}): Promise<CyclePlanLoadResult> {
  const today = input.today ?? input.cycleTo;
  const allPlans = await db
    .select()
    .from(paydayPlans)
    .where(lte(paydayPlans.cycleSince, input.since))
    .orderBy(asc(paydayPlans.cycleSince));

  const plan = allPlans.find((p) => p.cycleSince === input.since && p.cycleUntil > today) ?? null;
  const hasEarlierCushion = allPlans.some((p) => p.cycleSince < input.since && p.cushionAmount > 0);
  if (!plan && !hasEarlierCushion) {
    return { plan: null, carriedCushionReserved: 0 };
  }

  const [cushion, debtProgress, goalRow, debtRow] = await Promise.all([
    computeCushionTracking({
      since: input.since,
      cycleTo: input.cycleTo,
      today,
      cycleMovements: input.cycleMovements,
      allPlans,
      candidateGoalIds: plan?.cushionGoalId != null ? [plan.cushionGoalId] : [],
    }),
    plan?.extraDebtId != null
      ? computeExtraDebtProgress({ debtIds: [plan.extraDebtId], since: input.since, cycleTo: input.cycleTo })
      : Promise.resolve({ doneById: new Map<number, number>(), loggedById: new Map<number, number>() }),
    plan?.cushionGoalId != null
      ? db.select({ id: goals.id, name: goals.name }).from(goals).where(eq(goals.id, plan.cushionGoalId)).limit(1)
      : Promise.resolve([]),
    plan?.extraDebtId != null
      ? db.select({ id: debts.id, name: debts.name }).from(debts).where(eq(debts.id, plan.extraDebtId)).limit(1)
      : Promise.resolve([]),
  ]);

  let totalGoalsHeld = 0;
  for (const [gid, held] of cushion.goalHeldById) {
    if (cushion.firstPlanSinceByGoal.has(gid) || gid === plan?.cushionGoalId) {
      totalGoalsHeld = roundToCents(totalGoalsHeld + held);
    }
  }

  if (!plan) {
    return {
      plan: null,
      carriedCushionReserved: roundToCents(totalGoalsHeld + cushion.carriedUnlinkedHeld),
    };
  }

  const goalDone = plan.cushionGoalId != null ? (cushion.goalDoneInCycleById.get(plan.cushionGoalId) ?? 0) : 0;
  const cushionDone =
    plan.cushionAmount > 0 ? Math.max(0, roundToCents(goalDone + cushion.unlinkedDoneInCycle)) : 0;
  const unlinkedHeldCapped =
    plan.cushionAmount > 0
      ? Math.min(
          Math.max(0, cushion.unlinkedHeldInCycle),
          Math.max(0, roundToCents(plan.cushionAmount - Math.max(0, goalDone))),
        )
      : 0;
  const cushionHeldInAccounts = roundToCents(totalGoalsHeld + cushion.carriedUnlinkedHeld + unlinkedHeldCapped);

  const extraDebtDone = plan.extraDebtId != null ? (debtProgress.doneById.get(plan.extraDebtId) ?? 0) : 0;
  const extraDebtLogged = plan.extraDebtId != null ? (debtProgress.loggedById.get(plan.extraDebtId) ?? 0) : 0;
  const extraDebtUnrecorded = extraDebtLogged > extraDebtDone + 0.005;

  const reservation = computePlannedReservation({
    cushionAmount: plan.cushionAmount,
    cushionDone,
    cushionHeldInAccounts,
    extraDebtAmount: plan.extraDebtAmount,
    extraDebtDone,
  });

  return {
    carriedCushionReserved: roundToCents(
      [...cushion.firstPlanSinceByGoal.keys()].reduce((s, gid) => s + (cushion.goalHeldById.get(gid) ?? 0), 0) +
        cushion.carriedUnlinkedHeld,
    ),
    plan: {
      cycleSince: plan.cycleSince,
      cycleUntil: plan.cycleUntil,
      fundsMonth: plan.fundsMonth,
      cushionGoalId: plan.cushionGoalId,
      cushionGoalName: goalRow[0]?.name ?? null,
      cushionAmount: roundToCents(plan.cushionAmount),
      cushionDone,
      cushionHeldInAccounts,
      cushionReserved: reservation.cushionReserved,
      cushionStatus: reservation.cushionStatus,
      extraDebtId: plan.extraDebtId,
      extraDebtName: debtRow[0]?.name ?? null,
      extraDebtAmount: roundToCents(plan.extraDebtAmount),
      extraDebtDone,
      extraDebtLogged,
      extraDebtUnrecorded,
      extraDebtReserved: reservation.extraDebtReserved,
      extraDebtStatus: reservation.extraDebtStatus,
      totalReserved: reservation.totalReserved,
      confirmedAt: plan.confirmedAt,
      updatedAt: plan.updatedAt,
    },
  };
}

/**
 * Computes preview match values for every candidate savings goal and open debt so
 * /payday's preview shows the exact same Libre as after saving — even before a plan exists.
 */
export async function loadPaydayPreviewMatches(input: {
  since: string;
  cycleTo: string;
  today: string;
  cycleMovements: readonly Movement[];
  goalIds: readonly number[];
  debtIds: readonly number[];
}): Promise<PaydayPreviewMatches> {
  const allPlans = await db
    .select()
    .from(paydayPlans)
    .where(lte(paydayPlans.cycleSince, input.since))
    .orderBy(asc(paydayPlans.cycleSince));

  const [cushion, debtProgress] = await Promise.all([
    computeCushionTracking({
      since: input.since,
      cycleTo: input.cycleTo,
      today: input.today,
      cycleMovements: input.cycleMovements,
      allPlans,
      candidateGoalIds: input.goalIds,
    }),
    computeExtraDebtProgress({
      debtIds: input.debtIds,
      since: input.since,
      cycleTo: input.cycleTo,
    }),
  ]);

  const earlierGoalIds = [...cushion.firstPlanSinceByGoal.keys()];
  const totalEarlierGoalsHeld = earlierGoalIds.reduce((s, gid) => s + (cushion.goalHeldById.get(gid) ?? 0), 0);

  const cushionByGoal: Record<number, CushionPreviewMatch> = {};
  for (const gid of input.goalIds) {
    const goalDoneInCycle = roundToCents(cushion.goalDoneInCycleById.get(gid) ?? 0);
    const goalHeld = roundToCents(cushion.goalHeldById.get(gid) ?? 0);
    const otherHeld = cushion.firstPlanSinceByGoal.has(gid)
      ? roundToCents(totalEarlierGoalsHeld - goalHeld)
      : roundToCents(totalEarlierGoalsHeld);
    cushionByGoal[gid] = {
      done: Math.max(0, roundToCents(goalDoneInCycle + cushion.unlinkedDoneInCycle)),
      held: roundToCents(goalHeld + otherHeld + cushion.carriedUnlinkedHeld),
      goalDoneInCycle,
      goalHeld,
    };
  }

  return {
    cushionByGoal,
    cushionNoGoal: {
      done: Math.max(0, roundToCents(cushion.unlinkedDoneInCycle)),
      held: roundToCents(totalEarlierGoalsHeld + cushion.carriedUnlinkedHeld),
      goalDoneInCycle: 0,
      goalHeld: 0,
    },
    unlinkedDoneInCycle: cushion.unlinkedDoneInCycle,
    unlinkedHeldInCycle: cushion.unlinkedHeldInCycle,
    carriedUnlinkedHeld: cushion.carriedUnlinkedHeld,
    otherGoalsHeld: roundToCents(totalEarlierGoalsHeld),
    extraDebtById: Object.fromEntries(debtProgress.doneById),
    extraDebtLoggedById: Object.fromEntries(debtProgress.loggedById),
  };
}

/** Convenience lookup for tests or routes that need raw rows by goal/debt. */
export async function listAllPaydayPlans() {
  return db.select().from(paydayPlans).where(isNotNull(paydayPlans.cycleSince));
}

export async function getGoalIdsForIds(ids: number[]) {
  if (ids.length === 0) return [];
  return db.select({ id: goals.id, name: goals.name }).from(goals).where(inArray(goals.id, ids));
}
