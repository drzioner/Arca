"use client";

import { useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { IconBulb, IconChevronDown, IconChevronRight } from "@tabler/icons-react";
import { ClearButton } from "@/components/clear/button";
import { IconTile } from "@/components/clear/icon-tile";
import { MoneyText } from "@/components/clear/money";
import { useGuide } from "@/lib/guide-context";
import type { ConceptId } from "@/lib/money-concepts";
import type { ConceptCardItem } from "@/lib/money-concepts-copy";
import { cn } from "@/lib/utils";

/**
 * Calm, non-blocking "What does this mean?" inline explainer card.
 *
 * Shows at most ONE concept per screen: the first item in `items` that has not been
 * dismissed yet. Unlike floating feature tips (lib/tips.ts), it never marks itself
 * seen on mount — only when the user clicks "Got it" — and once dismissed it stays
 * hidden for the rest of the visit instead of swapping in the next concept. Reuses
 * the account's guide state (users.guide_state), so Settings › Help ("Tips" switch
 * and "Show every tip and tour again") controls and restores these automatically.
 */
export function ConceptCard({
  items,
  className,
}: {
  items: readonly ConceptCardItem[];
  className?: string;
}) {
  const t = useTranslations("concepts");
  const { state, update } = useGuide();
  const [expanded, setExpanded] = useState(false);
  const [dismissedId, setDismissedId] = useState<ConceptId | null>(null);
  const [lockedId, setLockedId] = useState<ConceptId | null>(null);

  if (!state || !state.tipsOn || items.length === 0) return null;

  // Lock onto the first unseen concept once interacted with; dismissing hides the card
  // for the rest of this visit instead of immediately swapping in the next concept.
  const firstUnseen = items.find((item) => !state.tipsSeen.includes(item.id)) ?? null;

  const active = dismissedId != null
    ? null
    : lockedId != null
      ? items.find((item) => item.id === lockedId && !state.tipsSeen.includes(item.id)) ?? null
      : firstUnseen;

  if (!active) return null;

  function toggle() {
    setLockedId(active!.id);
    setExpanded((prev) => !prev);
  }

  function dismiss() {
    setDismissedId(active!.id);
    setExpanded(false);
    update({ kind: "tipSeen", id: active!.id });
  }

  const panelId = `concept-panel-${active.id}`;

  return (
    <section
      aria-label={t("kicker")}
      className={cn(
        "rounded-clear-card bg-clear-card font-clear text-clear-ink transition-colors",
        className,
      )}
    >
      <button
        type="button"
        onClick={toggle}
        aria-expanded={expanded}
        aria-controls={panelId}
        className="flex w-full cursor-pointer items-center gap-3 rounded-clear-card px-4 py-3.5 text-left outline-none transition-colors hover:bg-clear-tile/60 focus-visible:ring-3 focus-visible:ring-clear-ember/50 sm:px-5"
      >
        <IconTile tone="sky" size="sm" className="shrink-0">
          <IconBulb stroke={1.9} aria-hidden />
        </IconTile>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-xs font-semibold text-clear-muted">{t("kicker")}</span>
          <span className="text-[15px] leading-snug font-bold text-clear-ink">{active.title}</span>
        </span>
        <span
          aria-hidden
          className={cn(
            "inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-clear-tile text-clear-ink-2 transition-transform",
            expanded && "rotate-180",
          )}
        >
          <IconChevronDown size={18} stroke={2.1} />
        </span>
      </button>

      {expanded && (
        <div id={panelId} className="flex flex-col gap-3 border-t border-clear-ground px-4 pt-3.5 pb-4 sm:px-5 sm:pb-5">
          <p className="m-0 text-[15px] leading-relaxed text-clear-ink">
            <MoneyText>{active.body}</MoneyText>
          </p>
          {active.detail && (
            <p className="m-0 text-sm leading-relaxed text-clear-ink-2">
              <MoneyText>{active.detail}</MoneyText>
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1">
            <div className="min-w-0">
              {active.href && active.linkLabel && (
                <Link
                  href={active.href}
                  className="inline-flex min-h-9 items-center gap-1 text-sm font-bold text-clear-ember-text no-underline hover:underline"
                >
                  {active.linkLabel}
                  <IconChevronRight size={15} stroke={2.4} aria-hidden />
                </Link>
              )}
            </div>
            <ClearButton variant="secondary" size="sm" onClick={dismiss}>
              {t("gotIt")}
            </ClearButton>
          </div>
        </div>
      )}
    </section>
  );
}
