"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import { IconAlertTriangle, IconCheck } from "@tabler/icons-react";
import { formatEur } from "@/lib/format";
import type { BudgetFeedback } from "@/lib/budget-feedback";
import { MoneyText } from "@/components/clear/money";

// The short, non-blocking message after an expense is recorded (the add-transaction
// flow) or a category is assigned in Needs review: what the category's budget still
// leaves in the current budget period and how many days that period has left, in the
// floating notice the bank sync button already uses (role="status", it leaves on its
// own). Mounted once by the root layout so it survives the add dialog closing; the
// flows call showBudgetFeedback() with what lib/budget-feedback.ts loaded.

const BUDGET_FEEDBACK_EVENT = "arca-budget-feedback";
const SHOW_MS = 6000;

/** One more than every toast shown so far: a late answer to an earlier expense never
 *  overwrites a newer toast (the component keeps the newest seq). */
let feedbackSeq = 0;

/** Shows the budget feedback toast. Safe to call after the caller has unmounted. */
export function showBudgetFeedback(feedback: BudgetFeedback) {
  feedbackSeq += 1;
  window.dispatchEvent(new CustomEvent(BUDGET_FEEDBACK_EVENT, { detail: { ...feedback, seq: feedbackSeq } }));
}

/** The same toast when there is nothing to say about a budget: the movement was saved. */
export function showSavedNotice() {
  feedbackSeq += 1;
  window.dispatchEvent(new CustomEvent(BUDGET_FEEDBACK_EVENT, { detail: { saved: true, over: 0, left: 0, days: 0, name: "", categoryId: 0, seq: feedbackSeq } }));
}

export function BudgetFeedbackToast() {
  const t = useTranslations("budgetFeedback");
  const [feedback, setFeedback] = useState<(BudgetFeedback & { seq: number; saved?: boolean }) | null>(null);

  useEffect(() => {
    function onFeedback(e: Event) {
      const detail = (e as CustomEvent<BudgetFeedback & { seq: number; saved?: boolean }>).detail;
      // Out-of-order answers (two expenses saved quickly) only ever move forward: an
      // older seq never replaces what a newer one already said.
      setFeedback((prev) => (prev && prev.seq > detail.seq ? prev : detail));
    }
    window.addEventListener(BUDGET_FEEDBACK_EVENT, onFeedback);
    return () => window.removeEventListener(BUDGET_FEEDBACK_EVENT, onFeedback);
  }, []);

  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(null), SHOW_MS);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  // Null until a recorded expense says something (a client-only event), so the portal
  // never runs on the server.
  if (!feedback) return null;

  const body = feedback.saved
    ? t("saved")
    : feedback.over > 0
    ? t("over", { category: feedback.name, amount: formatEur(feedback.over), days: feedback.days })
    : t("left", { category: feedback.name, amount: formatEur(feedback.left), days: feedback.days });

  return createPortal(
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-6 left-1/2 z-[70] flex max-w-[min(480px,calc(100vw-32px))] -translate-x-1/2 items-center gap-2.5 rounded-clear-tile bg-clear-card px-4 py-3 font-clear text-[15px] font-semibold text-clear-ink shadow-clear-float lg:left-[calc(50%+130px)] lg:max-w-[min(480px,calc(100vw-292px))]"
    >
      {feedback.over > 0 ? (
        <IconAlertTriangle size={18} stroke={2.2} aria-hidden className="shrink-0 text-clear-ember" />
      ) : (
        <IconCheck size={18} stroke={2.4} aria-hidden className="shrink-0 text-clear-positive" />
      )}
      {/* MoneyText: privacy mode dots the amounts like every other screen. */}
      <span className="min-w-0">
        <MoneyText>{body}</MoneyText>
      </span>
    </div>,
    document.body,
  );
}