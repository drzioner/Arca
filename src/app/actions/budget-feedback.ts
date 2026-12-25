"use server";

import { getCurrentUser } from "@/lib/auth";
import { loadBudgetFeedback } from "@/lib/budget-feedback";

// What the add-transaction flow and Needs review ask for right after an expense lands:
// the category's figures for the current payday cycle, from the same computation as
// Home's "Libre hasta el próximo pago" (lib/budget-feedback.ts).

export async function budgetFeedbackAction(input: { categoryIds: number[]; transactionId?: number }) {
  const user = await getCurrentUser();
  if (!user) return null;
  return loadBudgetFeedback(input.categoryIds, input.transactionId);
}