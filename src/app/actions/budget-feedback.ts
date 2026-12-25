"use server";

import { getCurrentUser } from "@/lib/auth";
import { loadBudgetFeedback, loadBudgetFeedbackForTransaction, parseBudgetFeedbackInput } from "@/lib/budget-feedback";

// What the add-transaction flow and Needs review ask for right after an expense lands:
// the category's figures for the current budget period, from the same computation as
// the Budget page (lib/budget-feedback.ts). Anything but the flows' own payload (a
// non-object, a bad id or date) answers null without touching the database.

export async function budgetFeedbackAction(input: unknown) {
  const user = await getCurrentUser();
  if (!user) return null;
  const parsed = parseBudgetFeedbackInput(input);
  if (!parsed) return null;
  // Needs review names the row itself; the add flow names the category and the date it
  // filed the expense under (it has no id to hand over).
  if (parsed.transactionId != null) return loadBudgetFeedbackForTransaction(parsed.transactionId);
  if (parsed.categoryId != null && parsed.date != null) return loadBudgetFeedback(parsed.categoryId, { date: parsed.date });
  return null;
}