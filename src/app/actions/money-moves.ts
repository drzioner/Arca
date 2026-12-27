"use server";

import type Database from "better-sqlite3";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { reclassifyOwnMoney } from "@/lib/own-money-reclassify";
import { resolveMovement, resolvePendingRechargesBulk, type MovementDecision, type MovementDecisionError, type PendingRechargeDecision } from "@/lib/resolve-movement";
import { linkManualTransferCounterpart, type CounterpartLinkResult } from "@/lib/manual-transfer-counterpart";
import { isMonthClosedError } from "@/lib/month-closed";
import { scheduleNotificationChecks } from "@/lib/notifications";

/** Needs review: what a movement was, when it isn't a category (lib/resolve-movement.ts). */
export async function resolveMovementAction(input: MovementDecision): Promise<{ error?: MovementDecisionError | "signedOut" | "month_closed" }> {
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
