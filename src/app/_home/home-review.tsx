"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { IconAlertCircle, IconCopy, IconTrendingUp } from "@tabler/icons-react";
import { dismissAnomalyAction } from "@/app/actions/anomalies";
import { ClearButton } from "@/components/clear/button";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { ClearCard, ClearCardHeader } from "@/components/clear/card";
import { IconTile } from "@/components/clear/icon-tile";
import { MoneyText } from "@/components/clear/money";
import type { AnomalyKind } from "@/lib/anomaly-rules";

export interface HomeReviewItem {
  key: string;
  kind: AnomalyKind;
  /** Plain one-sentence summary with formatted money figures. */
  sentence: string;
  /** Brief explanation of why the finding may matter. */
  why: string;
  href: string;
  /** Label for the link ("View movement" / "View movements"). */
  actionLabel: string;
}

const ICONS: Record<AnomalyKind, typeof IconCopy> = {
  doubleCharge: IconCopy,
  unusualAmount: IconAlertCircle,
  recurringPriceRise: IconTrendingUp,
};

const TONES: Record<AnomalyKind, "peach" | "butter" | "ember"> = {
  doubleCharge: "peach",
  unusualAmount: "butter",
  recurringPriceRise: "ember",
};

const COMPACT_COUNT = 2;

/**
 * Proactive "To review" card on Home: surfaces possible double charges, unusual amounts,
 * and recurring price increases, with a link to the movement(s) and a persistent
 * "It's fine" action. Starts compact when more than two findings exist.
 */
export function HomeReviewCard({ items, className }: { items: HomeReviewItem[]; className?: string }) {
  const t = useTranslations("home.anomalies");
  const router = useRouter();
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set());
  const [expanded, setExpanded] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  const visible = items.filter((item) => !dismissed.has(item.key));
  if (visible.length === 0) return null;

  const canExpand = visible.length > COMPACT_COUNT;
  const shown = expanded ? visible : visible.slice(0, COMPACT_COUNT);
  const hiddenCount = Math.max(0, visible.length - shown.length);

  function dismiss(item: HomeReviewItem) {
    setErrorKey(null);
    setPendingKey(item.key);
    setDismissed((prev) => new Set(prev).add(item.key));
    startTransition(async () => {
      const result = await dismissAnomalyAction(item.key, item.kind).catch(() => ({ error: "failed" as const }));
      setPendingKey((current) => (current === item.key ? null : current));
      if (result.error) {
        setDismissed((prev) => {
          const next = new Set(prev);
          next.delete(item.key);
          return next;
        });
        setErrorKey(item.key);
        return;
      }
      router.refresh();
    });
  }

  return (
    <ClearCard aria-labelledby="home-review-title" className={className ? `gap-3 ${className}` : "gap-3"}>
      <ClearCardHeader
        title={<span id="home-review-title">{t("title")}</span>}
        subtitle={t("subtitle", { count: visible.length })}
        action={
          canExpand ? (
            <ClearButton variant="ghost" size="sm" onClick={() => setExpanded((v) => !v)}>
              {expanded ? t("showLess") : t("showAll", { count: hiddenCount })}
            </ClearButton>
          ) : undefined
        }
      />
      <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
        {shown.map((item) => {
          const ItemIcon = ICONS[item.kind];
          return (
            <li
              key={item.key}
              className="flex flex-col gap-3 rounded-clear-tile bg-clear-tile p-3.5 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex min-w-0 flex-1 items-start gap-3">
                <IconTile tone={TONES[item.kind]} size="sm" className="mt-0.5 shrink-0">
                  <ItemIcon stroke={1.9} aria-hidden />
                </IconTile>
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <p className="m-0 text-[15px] leading-snug font-bold text-clear-ink">
                    <MoneyText>{item.sentence}</MoneyText>
                  </p>
                  <p className="m-0 text-[13px] leading-snug text-clear-muted">{item.why}</p>
                  {errorKey === item.key && (
                    <p className="m-0 pt-1 text-[13px] font-semibold text-clear-negative" role="alert">
                      {t("dismissFailed")}
                    </p>
                  )}
                </div>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2 sm:flex-nowrap">
                <Link href={item.href} className={clearButtonVariants({ variant: "surface", size: "sm" })}>
                  {item.actionLabel}
                </Link>
                <ClearButton
                  variant="ghost"
                  size="sm"
                  disabled={pendingKey === item.key}
                  onClick={() => dismiss(item)}
                >
                  {t("dismiss")}
                </ClearButton>
              </div>
            </li>
          );
        })}
      </ul>
    </ClearCard>
  );
}
