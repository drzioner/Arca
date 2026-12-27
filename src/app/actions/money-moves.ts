"use server";

import type Database from "better-sqlite3";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { reclassifyOwnMoney } from "@/lib/own-money-reclassify";
import {
  resolveCashToWallet,
  resolveGiftMovement,
  resolveGroupDecision,
  resolveMovement,
  resolvePendingRechargesBulk,
  revertInternalTransfer,
  type MovementDecision,
  type MovementDecisionError,
  type PendingRechargeDecision,
} from "@/lib/resolve-movement";
import type { PeopleChoice } from "@/lib/money-choices";
import { linkManualTransferCounterpart, type CounterpartLinkResult } from "@/lib/manual-transfer-counterpart";
import { isMonthClosedError } from "@/lib/month-closed";
import { scheduleNotificationChecks } from "@/lib/notifications";

/** Needs review & detail panel: what a movement was, when it isn't a category (lib/resolve-movement.ts). */
export async function resolveMovementAction(input: MovementDecision): Promise<{ debtId?: number | null; error?: MovementDecisionError | "signedOut" | "month_closed" }> {
  if (!(await getCurrentUser())) return { error: "signedOut" };
  try {
    const result = await resolveMovement(input);
    if (!result.error) {
      revalidatePath("/", "layout");
      scheduleNotificationChecks();
    }
    return result;
  } catch (error) {
    if (isMonthClosedError(error)) return { error: "month_closed" };
    throw error;
  }
}

/** Files movements as gifts or support sent/received; remembers per recipient only for gifts/support. */
export async function resolveGiftMovementAction(input: {
  ids: number[];
  categoryId: number;
  note?: string | null;
  rememberRecipient?: boolean;
}): Promise<{ updated: number; skippedLocked: number; error?: MovementDecisionError | "signedOut" | "month_closed" }> {
  if (!(await getCurrentUser())) return { updated: 0, skippedLocked: 0, error: "signedOut" };
  try {
    const result = await resolveGiftMovement(input);
    if (result.updated > 0) {
      revalidatePath("/", "layout");
      scheduleNotificationChecks();
    }
    return result;
  } catch (error) {
    if (isMonthClosedError(error)) return { updated: 0, skippedLocked: 0, error: "month_closed" };
    throw error;
  }
}

/** Moves a cash withdrawal to a cash account, creating one in one tap if missing. */
export async function resolveCashToWalletAction(input: {
  id: number;
  account?: string | null;
  defaultCashName?: string;
  note?: string | null;
}): Promise<{ account?: string; error?: MovementDecisionError | "signedOut" | "month_closed" }> {
  if (!(await getCurrentUser())) return { error: "signedOut" };
  try {
    const result = await resolveCashToWallet(input);
    if (!result.error) {
      revalidatePath("/", "layout");
      scheduleNotificationChecks();
    }
    return result;
  } catch (error) {
    if (isMonthClosedError(error)) return { error: "month_closed" };
    throw error;
  }
}

/** Reverts any internal transfer (or generated counterpart) so it can be categorised again. */
export async function revertInternalTransferAction(id: number): Promise<{ deletedCounterpart?: boolean; originalId?: number | null; error?: MovementDecisionError | "signedOut" | "month_closed" }> {
  if (!(await getCurrentUser())) return { error: "signedOut" };
  try {
    const result = await revertInternalTransfer(id);
    if (!result.error) {
      revalidatePath("/", "layout");
      scheduleNotificationChecks();
    }
    return result;
  } catch (error) {
    if (isMonthClosedError(error)) return { error: "month_closed" };
    throw error;
  }
}

/** Group decision in Needs review (by recipient). Remembers per recipient only for gifts/support. */
export async function resolveGroupDecisionAction(input: {
  ids: number[];
  choice: PeopleChoice | "cash_to_wallet";
  categoryId?: number | null;
  debtId?: number | null;
  newDebtName?: string | null;
  note?: string | null;
  account?: string | null;
  defaultCashName?: string;
  rememberRecipient?: boolean;
}): Promise<{ updated: number; skippedLocked: number; debtId?: number | null; error?: MovementDecisionError | "signedOut" | "month_closed" }> {
  if (!(await getCurrentUser())) return { updated: 0, skippedLocked: 0, error: "signedOut" };
  try {
    const result = await resolveGroupDecision(input);
    if (result.updated > 0) {
      revalidatePath("/", "layout");
      scheduleNotificationChecks();
    }
    return result;
  } catch (error) {
    if (isMonthClosedError(error)) return { updated: 0, skippedLocked: 0, error: "month_closed" };
    throw error;
  }
}

/** Needs review: bulk decision for unmatched incoming recharges. */
export async function resolvePendingRechargesBulkAction(input: {
  ids: number[];
  decision: PendingRechargeDecision;
  categoryId?: number | null;
  note?: string | null;
}): Promise<{ updated: number; skippedLocked: number; error?: MovementDecisionError | "signedOut" | "month_closed" }> {
  if (!(await getCurrentUser())) return { updated: 0, skippedLocked: 0, error: "signedOut" };
  try {
    const result = await resolvePendingRechargesBulk(input);
    if (result.updated > 0) {
      revalidatePath("/", "layout");
      scheduleNotificationChecks();
    }
    return result;
  } catch (error) {
    if (isMonthClosedError(error)) return { updated: 0, skippedLocked: 0, error: "month_closed" };
    throw error;
  }
}

/** Activity detail: picks the other account of an internal transfer so both balances move. */
export async function setTransferAccountAction(transactionId: number, account: string, transferType?: string | null): Promise<CounterpartLinkResult | { error: "signedOut" | "month_closed" }> {
  if (!(await getCurrentUser())) return { error: "signedOut" };
  try {
    const result = await linkManualTransferCounterpart({ transactionId, account, transferType });
    if (!result.error) {
      revalidatePath("/", "layout");
      scheduleNotificationChecks();
    }
    return result;
  } catch (error) {
    if (isMonthClosedError(error)) return { error: "month_closed" };
    throw error;
  }
}

/**
 * Settings › Data health: reads the stored movements nobody decided about again, for
 * accounts that were added or renamed since (lib/own-money-reclassify.ts).
 */
export async function rereadOwnMoneyAction(): Promise<{ changed: number } | { error: "signedOut" | "month_closed" }> {
  if (!(await getCurrentUser())) return { error: "signedOut" };
  try {
    const changed = reclassifyOwnMoney((db as unknown as { $client: Database.Database }).$client);
    revalidatePath("/", "layout");
    return { changed };
  } catch (error) {
    if (isMonthClosedError(error)) return { error: "month_closed" };
    throw error;
  }
}
