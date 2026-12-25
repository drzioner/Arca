"use server";

import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { parseCardCosts } from "@/lib/card-cost";
import { saveCardCosts } from "@/lib/card-costs-store";
import { bogotaToday } from "@/lib/rate-reference-store";

/** Saves the rates and fees of one credit card. */
export async function saveCardCostsAction(bankId: number, input: unknown): Promise<{ error?: "signedOut" | "invalid" | "notFound" }> {
  const user = await getCurrentUser();
  if (!user) return { error: "signedOut" };
  const costs = parseCardCosts(input);
  if (!Number.isInteger(bankId) || !costs) return { error: "invalid" };
  if (!(await saveCardCosts(bankId, costs, bogotaToday()))) return { error: "notFound" };
  revalidatePath("/debts/cost");
  return {};
}
