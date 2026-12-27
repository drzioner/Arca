"use client";

import { useState } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { IconBulb, IconChevronDown, IconChevronUp, IconEye, IconRefresh, IconShieldCheck, IconSparkles } from "@tabler/icons-react";
import { ClearCard, ClearCardHeader, ClearTile } from "@/components/clear/card";
import { ClearChip } from "@/components/clear/chip";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { MoneyText } from "@/components/clear/money";
import { generateMonthlyReviewAction } from "@/app/actions/ai";
import { percentText, restoreMonthlyReviewPlaceholders, type MonthlyReviewPreview, type MonthlyReviewView } from "@/lib/monthly-review";
import { formatEur, formatEurWhole } from "@/lib/format";
import { cn } from "@/lib/utils";

function writtenAgo(createdAt: string, locale: string): string {
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const minutes = Math.max(1, Math.round((Date.now() - new Date(createdAt).getTime()) / 60_000));
  if (minutes < 60) return rtf.format(-minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (hours < 24) return rtf.format(-hours, "hour");
  return rtf.format(-Math.round(hours / 24), "day");
}

function monthLabel(month: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(new Date(`${month}-01T12:00:00`));
}

function dayMonth(date: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).format(new Date(`${date}T12:00:00`));
}

/**
 * Insights › Overview's opt-in monthly AI review card. Shows Arca's own computed
 * aggregates right next to the explanation, lets the user inspect the exact JSON
 * payload before sending (and any time after), never sends anything without a tap,
 * caches the answer per month, and clearly states it is guidance only.
 */
export function MonthlyReviewCard({
  preview: initialPreview,
  aiFeatureReady,
  className,
}: {
  preview: MonthlyReviewPreview;
  aiFeatureReady: boolean;
  className?: string;
}) {
  const t = useTranslations("insights.monthlyReview");
  const locale = useLocale();
  const [preview, setPreview] = useState<MonthlyReviewPreview>(initialPreview);
  const [review, setReview] = useState<MonthlyReviewView | null>(initialPreview.cached);
  const [showPayload, setShowPayload] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [prevSync, setPrevSync] = useState(`${initialPreview.cacheKey}|${initialPreview.payloadHash}`);
  const syncKey = `${initialPreview.cacheKey}|${initialPreview.payloadHash}`;
  if (syncKey !== prevSync) {
    setPrevSync(syncKey);
    setPreview(initialPreview);
    setReview(initialPreview.cached);
    setError(null);
  }

  async function generate() {
    setBusy(true);
    setError(null);
    const result = await generateMonthlyReviewAction(preview.localMeta.month).catch(() => ({ error: "unavailable" as const }));
    setBusy(false);
    if ("review" in result) {
      setPreview(result.preview);
      setReview(result.review);
    } else {
      setError(t.has(`errors.${result.error}`) ? t(`errors.${result.error}`) : t("errors.unavailable"));
    }
  }

  const { payload, localMeta } = preview;
  const { figures, libre } = localMeta;
  const restored = review
    ? { ...review, ...restoreMonthlyReviewPlaceholders(review, review.categoryPlaceholderMap, review.debts) }
    : null;
  const dataChanged = review != null && review.payloadHash !== preview.payloadHash;
  const legendDebts = restored ? restored.debts : localMeta.debts;
  const exactJson = JSON.stringify(payload, null, 2);

  return (
    <ClearCard id="monthly-review" aria-labelledby="monthly-review-title" className={cn("scroll-mt-24 gap-4", className)}>
      <ClearCardHeader
        title={<span id="monthly-review-title">{t("title")}</span>}
        subtitle={localMeta.inProgress ? t("inProgress", { month: monthLabel(localMeta.month, locale) }) : monthLabel(localMeta.month, locale)}
        action={
          <ClearChip tone="mint" icon={<IconShieldCheck aria-hidden />} className="h-6 px-2.5 text-xs font-semibold">
            {t("aggregatesChip")}
          </ClearChip>
        }
      />

      {/* Always show our own computed aggregates next to any AI explanation. */}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,8.5rem),1fr))] gap-2.5">
        <MetricTile label={t("metrics.income")} value={<MoneyText>{formatEurWhole(figures.income)}</MoneyText>} />
        <MetricTile label={t("metrics.spending")} value={<MoneyText>{formatEurWhole(figures.spending)}</MoneyText>} />
        <MetricTile label={t("metrics.savings")} value={<MoneyText>{formatEurWhole(figures.setAside)}</MoneyText>} />
        <MetricTile label={t("metrics.fixed")} value={<MoneyText>{formatEurWhole(figures.fixedMonthly)}</MoneyText>} />
        {/* Home's "Libre", as Home writes it: what is free, or what is missing. */}
        {libre && (
          <MetricTile
            label={t(libre.status === "short" ? "metrics.missing" : "metrics.libre", { date: dayMonth(libre.until, locale) })}
            value={<MoneyText>{libre.status === "short" ? formatEurWhole(libre.amount) : formatEur(libre.amount)}</MoneyText>}
          />
        )}
        {figures.cushionMonths != null && (
          <MetricTile label={t("metrics.cushion")} value={t("metrics.months", { count: figures.cushionMonths })} />
        )}
        <MetricTile label={t("metrics.anomalies")} value={String(figures.anomalies)} />
      </div>

      {/* Local legend so the user recognizes which debt is "Debt 1 (loan)" without sending its name. */}
      {legendDebts.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-clear-muted">
          <span className="font-bold text-clear-ink-2">{t("debtLegend")}:</span>
          {legendDebts.map((d) => (
            <span key={d.label}>
              <b className="font-semibold text-clear-ink-2">{d.label}</b> = {d.name} (
              <MoneyText>{formatEurWhole(d.balance)}</MoneyText>
              {d.annualRatePct != null
                ? `, ${percentText(locale, d.annualRatePct)}${d.annualRateBasis === "effectiveAnnual" ? " E.A." : ""}`
                : ""}
              {d.monthsLeft != null ? `, ${t("metrics.months", { count: d.monthsLeft })}` : ""})
            </span>
          ))}
        </div>
      )}

      {dataChanged && (
        <div role="status" className="rounded-clear-tile bg-clear-butter px-3.5 py-2.5 text-xs font-semibold text-clear-butter-ink">
          {t("dataChanged")}
        </div>
      )}

      {/* Controls: preview exact payload anytime + explicit send / regenerate button. */}
      <div className="flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          onClick={() => setShowPayload((v) => !v)}
          aria-expanded={showPayload}
          className={clearButtonVariants({ variant: "secondary", size: "sm" })}
        >
          <IconEye aria-hidden size={16} stroke={2} />
          {t("seePayload")}
          {showPayload ? <IconChevronUp aria-hidden size={16} stroke={2} /> : <IconChevronDown aria-hidden size={16} stroke={2} />}
        </button>

        {aiFeatureReady ? (
          <button
            type="button"
            onClick={generate}
            disabled={busy}
            className={clearButtonVariants({ variant: restored ? "surface" : "primary", size: "sm" })}
          >
            {restored ? <IconRefresh aria-hidden size={16} stroke={2} /> : <IconSparkles aria-hidden size={16} stroke={2} />}
            {busy ? t("generating") : restored ? t("regenerate") : t("generate")}
          </button>
        ) : (
          <Link href="/settings?panel=ai" className={clearButtonVariants({ variant: "surface", size: "sm" })}>
            {t("enableInSettings")}
          </Link>
        )}
      </div>

      {showPayload && (
        <div className="flex flex-col gap-2 rounded-clear-tile bg-clear-tile p-3.5">
          <p className="m-0 text-xs leading-snug text-clear-ink-2">{t("payloadNote")}</p>
          <pre className="m-0 max-h-72 overflow-auto rounded-clear-row bg-clear-card p-3 font-mono text-[12px] leading-relaxed text-clear-ink">
            {exactJson}
          </pre>
        </div>
      )}

      {error && <p role="alert" className="m-0 text-[13px] font-semibold text-clear-negative">{error}</p>}

      {restored && (
        <div className="flex flex-col gap-4 border-t border-clear-line pt-4">
          <section className="flex flex-col gap-1.5">
            <h3 className="m-0 text-sm font-bold text-clear-ink-2">{t("sections.overview")}</h3>
            <p className="m-0 text-[15px] leading-relaxed text-clear-ink text-pretty">
              <MoneyText>{restored.overview}</MoneyText>
            </p>
          </section>

          <div className="grid gap-4 md:grid-cols-2">
            <section className="flex flex-col gap-2">
              <h3 className="m-0 text-sm font-bold text-clear-ink-2">{t("sections.observations")}</h3>
              <ol className="m-0 flex list-none flex-col gap-2 p-0">
                {restored.observations.map((item, i) => (
                  <li key={i} className="flex gap-2.5 text-sm leading-snug text-clear-ink-2">
                    <span aria-hidden className="inline-flex size-[22px] shrink-0 items-center justify-center rounded-full bg-clear-tile text-xs font-bold text-clear-ink">
                      {i + 1}
                    </span>
                    <span className="min-w-0"><MoneyText>{item}</MoneyText></span>
                  </li>
                ))}
              </ol>
            </section>

            <section className="flex flex-col gap-2">
              <h3 className="m-0 text-sm font-bold text-clear-ink-2">{t("sections.actions")}</h3>
              <ol className="m-0 flex list-none flex-col gap-2 p-0">
                {restored.actions.map((item, i) => (
                  <li key={i} className="flex gap-2.5 text-sm leading-snug text-clear-ink-2">
                    <span aria-hidden className="inline-flex size-[22px] shrink-0 items-center justify-center rounded-full bg-clear-mint text-xs font-bold text-clear-mint-ink">
                      {i + 1}
                    </span>
                    <span className="min-w-0"><MoneyText>{item}</MoneyText></span>
                  </li>
                ))}
              </ol>
            </section>
          </div>

          <div className="flex items-start gap-3 rounded-clear-tile bg-clear-butter px-3.5 py-3 text-clear-butter-ink">
            <IconBulb aria-hidden size={18} stroke={2} className="mt-0.5 shrink-0" />
            <div className="flex min-w-0 flex-col gap-0.5 text-sm leading-snug">
              <span className="font-bold">
                {t("sections.concept")}: {restored.concept.title}
              </span>
              <span><MoneyText>{restored.concept.explanation}</MoneyText></span>
            </div>
          </div>
        </div>
      )}

      {!restored && (
        <p className="m-0 text-sm text-clear-muted">
          {aiFeatureReady ? t("emptyReady") : t("emptyOff")}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-clear-muted">
        <span>{t("disclaimer")}</span>
        {restored && (
          <span suppressHydrationWarning>
            {restored.model
              ? t("writtenWithModel", { time: writtenAgo(restored.createdAt, locale), model: restored.model })
              : t("written", { time: writtenAgo(restored.createdAt, locale) })}
          </span>
        )}
      </div>
    </ClearCard>
  );
}

function MetricTile({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <ClearTile className="flex min-w-0 flex-col gap-0.5 px-3 py-2.5">
      <span className="truncate text-xs font-semibold text-clear-muted">{label}</span>
      <span className="truncate text-base font-extrabold tabular-nums text-clear-ink">{value}</span>
    </ClearTile>
  );
}
