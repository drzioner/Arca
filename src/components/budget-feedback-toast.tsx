"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import { IconAlertTriangle, IconCheck } from "@tabler/icons-react";
import { formatEur } from "@/lib/format";
import type { BudgetFeedback } from "@/lib/budget-feedback";
import { cn } from "@/lib/utils";

// The short, non-blocking message after an expense is recorded (the add-transaction
// flow) or a category is assigned in Needs review: what the category's budget still
// leaves in the payday cycle and how many days it has left, in the floating notice the
// bank sync button already uses (role="status", it leaves on its own). Mounted once by
// the root layout so it survives the add dialog closing; the flows call
// showBudgetFeedback() with what lib/budget-feedback.ts loaded.

const BUDGET_FEEDBACK_EVENT = "arca-budget-feedback";
const SHOW_MS = 6000;

/** Shows the budget feedback toast. Safe to call after the caller has unmounted. */
export function showBudgetFeedback(feedback: BudgetFeedback) {
  window.dispatchEvent(new CustomEvent(BUDGET_FEEDBACK_EVENT, { detail: feedback }));
}

export function BudgetFeedbackToast() {
  const t = useTranslations("budgetFeedback");
  const [feedback, setFeedback] = useState<BudgetFeedback | null>(null);

  useEffect(() => {
    function onFeedback(e: Event) {
      setFeedback((e as CustomEvent<BudgetFeedback>).detail);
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

  const over = feedback.categories.some((c) => c.over > 0);
  const single = feedback.categories.length === 1 ? feedback.categories[0] : null;
  const body = feedback.splitSkipped
    ? t("splitSkipped")
    : single
      ? single.over > 0
        ? t("over", { category: single.name, amount: formatEur(single.over), days: feedback.days })
        : t("left", { category: single.name, amount: formatEur(single.left), days: feedback.days })
      : [
          ...feedback.categories.map((c) => (c.over > 0 ? t("multiOver", { category: c.name, amount: formatEur(c.over) }) : t("multiLeft", { category: c.name, amount: formatEur(c.left) }))),
          t("multiDays", { days: feedback.days }),
        ].join(" · ");

  return createPortal(
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-6 left-1/2 z-[70] flex max-w-[min(480px,calc(100vw-32px))] -translate-x-1/2 items-center gap-2.5 rounded-clear-tile bg-clear-card px-4 py-3 font-clear text-[15px] font-semibold text-clear-ink shadow-clear-float lg:left-[calc(50%+130px)] lg:max-w-[min(480px,calc(100vw-292px))]"
    >
      {over || feedback.splitSkipped ? (
        <IconAlertTriangle size={18} stroke={2.2} aria-hidden className={cn("shrink-0", !feedback.splitSkipped && "text-clear-ember")} />
      ) : (
        <IconCheck size={18} stroke={2.4} aria-hidden className="shrink-0 text-clear-positive" />
      )}
      <span className="min-w-0">{body}</span>
    </div>,
    document.body,
  );
}