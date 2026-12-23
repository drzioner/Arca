"use server";

import type Database from "better-sqlite3";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { reclassifyOwnMoney } from "@/lib/own-money-reclassify";
import { resolveMovement, type MovementDecision, type MovementDecisionError } from "@/lib/resolve-movement";

/** Needs review: what a movement was, when it isn't a category (lib/resolve-movement.ts). */
export async function resolveMovementAction(input: MovementDecision): Promise<{ error?: MovementDecisionError | "signedOut" }> {
  if (!(await getCurrentUser())) return { error: "signedOut" };
  const result = await resolveMovement(input);
  if (!result.error) revalidatePath("/", "layout");
  return result;
}

/**
 * Settings › Data health: reads the stored movements nobody decided about again, for
 * accounts that were added or renamed since (lib/own-money-reclassify.ts).
 */
export async function rereadOwnMoneyAction(): Promise<{ changed: number } | { error: "signedOut" }> {
  if (!(await getCurrentUser())) return { error: "signedOut" };
  const changed = reclassifyOwnMoney((db as unknown as { $client: Database.Database }).$client);
  revalidatePath("/", "layout");
  return { changed };
}
