"use server";

import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { resolveMovement, type MovementDecision, type MovementDecisionError } from "@/lib/resolve-movement";

/** Needs review: what a movement was, when it isn't a category (lib/resolve-movement.ts). */
export async function resolveMovementAction(input: MovementDecision): Promise<{ error?: MovementDecisionError | "signedOut" }> {
  if (!(await getCurrentUser())) return { error: "signedOut" };
  const result = await resolveMovement(input);
  if (!result.error) revalidatePath("/", "layout");
  return result;
}
