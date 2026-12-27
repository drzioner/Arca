import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { IconArrowRight, IconTags } from "@tabler/icons-react";
import { Amount } from "@/components/clear/amount";
import { ClearCard, ClearCardHeader } from "@/components/clear/card";
import { DeltaChip } from "@/components/clear/chip";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { MoneyText } from "@/components/clear/money";
import { ClearProgress } from "@/components/clear/progress";
import { Icon } from "@/components/icon";
import { SpendTagChip } from "@/components/spend-tag-chip";
import { getDefaultCurrency } from "@/lib/app-settings";
import type { FinancialMonthConfig } from "@/lib/date-range";
import { formatEur, setCurrentCurrency } from "@/lib/format";
import { SPEND_TAG_COLOR_PRESETS } from "@/lib/spend-tags";
import { cn } from "@/lib/utils";
import { getPeopleData, tagBucketKey, type PeopleTagSummary } from "./load-people";
import { PeopleChart, type PeopleChartSeries } from "./people-chart";

function formatPct(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function buildTxHref(opts: { forId: number | null; from: string; to: string; catId?: number | null }) {
  const params = new URLSearchParams();
  params.set("from", opts.from);
  params.set("to", opts.to);
  params.set("for", opts.forId == null ? "none" : String(opts.forId));
  if (opts.catId !== undefined) params.set("category", opts.catId == null ? "none" : String(opts.catId));
  return `/transactions?${params.toString()}`;
}

export function assignHref(by: "merchant" | "category", from: string, to: string) {
  return `/reports?${new URLSearchParams({ tab: "people", assign: by, from, to }).toString()}`;
}

function TagCard({
  summary,
  from,
  to,
  seriesColors,
  t,
}: {
  summary: PeopleTagSummary;
  from: string;
  to: string;
  seriesColors: Map<string, string>;
  t: Awaited<ReturnType<typeof getTranslations<"insights.people">>>;
}) {
  const isUntagged = summary.id == null;
  const color = isUntagged ? null : (summary.color ?? seriesColors.get(tagBucketKey(summary.id)) ?? null);
  const label = isUntagged ? t("untagged") : (summary.name ?? "");
  const deltaLabel =
    summary.changePct != null
      ? t("vsPrevPct", { pct: `${summary.changePct > 0 ? "+" : ""}${summary.changePct}%` })
      : summary.prevSpent > 0
        ? t("vsPrevAmount", { amount: formatEur(summary.prevSpent) })
        : null;

  return (
    <ClearCard className="gap-4 p-5">
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          {isUntagged ? (
            <span className="inline-flex h-6 w-fit min-w-0 items-center gap-1.5 rounded-full bg-clear-stone px-2.5 text-xs font-bold text-clear-stone-ink">
              <span aria-hidden className="size-[7px] shrink-0 rounded-full bg-clear-placeholder" />
              <span className="truncate">{label}</span>
            </span>
          ) : (
            <SpendTagChip name={label} color={color} className="w-fit max-w-full" />
          )}
          <span className="shrink-0 text-sm font-extrabold tabular-nums text-clear-ink-2">{formatPct(summary.share)}</span>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <Amount value={summary.spent} className="text-[28px] leading-tight tracking-[-0.03em]" />
          {deltaLabel && summary.changePct != null && summary.changePct !== 0 && (
            <DeltaChip direction={summary.changePct > 0 ? "up" : "down"} good={summary.changePct < 0} className="h-auto min-h-7 max-w-full shrink py-1 whitespace-normal">
              {deltaLabel}
            </DeltaChip>
          )}
          {deltaLabel && (summary.changePct == null || summary.changePct === 0) && (
            <span className="inline-flex min-h-7 max-w-full items-center rounded-full bg-clear-stone px-3 py-1 text-xs font-bold text-clear-stone-ink">
              <MoneyText>{deltaLabel}</MoneyText>
            </span>
          )}
        </div>
      </div>

      <ClearProgress
        value={summary.share}
        size="sm"
        fillColor={color ?? undefined}
        fillClassName={color ? undefined : "bg-clear-placeholder"}
      />

      {summary.topCategories.length > 0 ? (
        <div className="flex flex-col gap-1">
          <span className="px-1 text-xs font-bold text-clear-muted">{t("topCategories")}</span>
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {summary.topCategories.map((cat) => (
              <li key={cat.categoryId ?? "none"}>
                <Link
                  href={buildTxHref({ forId: summary.id, from, to, catId: cat.categoryId })}
                  className="flex min-h-10 flex-wrap items-center gap-x-2.5 gap-y-0.5 rounded-clear-row px-2 py-1.5 text-sm no-underline transition-colors hover:bg-clear-tile"
                >
                  <Icon iconKey={cat.icon} color={cat.color} size="xs" soft />
                  <span className="min-w-0 flex-[1_1_7rem] truncate font-semibold text-clear-ink">
                    {cat.name ?? t("uncategorized")}
                  </span>
                  <span className="shrink-0 text-xs font-semibold tabular-nums text-clear-muted">
                    {formatPct(cat.shareOfTag)}
                  </span>
                  <span className="shrink-0 font-bold tabular-nums text-clear-ink">
                    <MoneyText>{formatEur(cat.spent)}</MoneyText>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="m-0 text-sm text-clear-muted">{t("noSpending")}</p>
      )}

      <Link
        href={isUntagged ? assignHref("merchant", from, to) : buildTxHref({ forId: summary.id, from, to })}
        className={cn(clearButtonVariants({ variant: isUntagged ? "ember" : "secondary", size: "sm" }), "mt-auto w-full justify-between no-underline")}
      >
        <span>{isUntagged ? t("assignMissing") : t("viewTransactions")}</span>
        <IconArrowRight size={16} stroke={2} aria-hidden />
      </Link>
    </ClearCard>
  );
}

export async function PeopleTab({
  from,
  to,
  financialMonth,
  monthsCount = 6,
  chartLayout = "stacked",
}: {
  from: string;
  to: string;
  financialMonth: FinancialMonthConfig;
  monthsCount?: 6 | 12;
  chartLayout?: "stacked" | "grouped";
}) {
  setCurrentCurrency(await getDefaultCurrency());
  const [data, t] = await Promise.all([
    getPeopleData(from, to, financialMonth, monthsCount),
    getTranslations("insights.people"),
  ]);

  const seriesColors = new Map<string, string>();
  data.definedTags.forEach((tag, i) => {
    seriesColors.set(tagBucketKey(tag.id), tag.color ?? SPEND_TAG_COLOR_PRESETS[i % SPEND_TAG_COLOR_PRESETS.length]);
  });
  const untaggedColor = "var(--clr-placeholder)";

  const chartSeries: PeopleChartSeries[] = [
    ...data.definedTags.map((tag) => ({
      key: tagBucketKey(tag.id),
      label: tag.name,
      color: seriesColors.get(tagBucketKey(tag.id))!,
    })),
    ...(data.months.some((m) => (m.byTag.none ?? 0) > 0) || data.untagged.spent > 0
      ? [{ key: "none", label: t("untagged"), color: untaggedColor }]
      : []),
  ];

  const shareBarSegments = [
    ...data.tags
      .filter((s) => s.spent > 0)
      .map((s) => ({
        key: tagBucketKey(s.id),
        label: s.name ?? t("untagged"),
        color: s.id != null ? (seriesColors.get(tagBucketKey(s.id)) ?? SPEND_TAG_COLOR_PRESETS[0]) : untaggedColor,
        share: s.share,
      })),
    ...(data.untagged.spent > 0
      ? [{ key: "none", label: t("untagged"), color: untaggedColor, share: data.untagged.share }]
      : []),
  ];

  const rangeQs = (overrides: Record<string, string>) => {
    const params = new URLSearchParams({ tab: "people", from, to, months: String(monthsCount), view: chartLayout, ...overrides });
    return `/reports?${params.toString()}`;
  };

  return (
    <div className="flex flex-col gap-5">
      {/* Hero total + distribution bar */}
      <ClearCard hero className="gap-5 p-6 lg:p-7">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-col gap-1">
            <span className="text-sm font-semibold text-clear-hero-ink-2">{t("totalSpentLabel")}</span>
            <Amount value={data.totalSpent} className="text-[36px] leading-none tracking-[-0.03em] text-clear-hero-ink lg:text-[44px]" />
          </div>
          {data.totalChangePct != null && (
            <span className="rounded-full bg-clear-hero-ink/10 px-3 py-1.5 text-xs font-bold text-clear-hero-ink">
              {t("vsPrevPct", { pct: `${data.totalChangePct > 0 ? "+" : ""}${data.totalChangePct}%` })}
            </span>
          )}
        </div>

        {shareBarSegments.length > 0 && (
          <div className="flex flex-col gap-2.5">
            <div className="flex h-3 w-full overflow-hidden rounded-full bg-clear-hero-ink/10">
              {shareBarSegments.map((seg) => (
                <div
                  key={seg.key}
                  style={{ width: `${Math.max(seg.share * 100, 1.5)}%`, backgroundColor: seg.color }}
                  title={`${seg.label}: ${formatPct(seg.share)}`}
                  className="h-full first:rounded-l-full last:rounded-r-full"
                />
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
              {shareBarSegments.map((seg) => (
                <span key={seg.key} className="inline-flex items-center gap-1.5 text-xs font-semibold text-clear-hero-ink-2">
                  <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ backgroundColor: seg.color }} />
                  <span>{seg.label}</span>
                  <span className="tabular-nums text-clear-hero-ink">{formatPct(seg.share)}</span>
                </span>
              ))}
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-clear-hero-ink/10 pt-3">
          <span className="text-xs text-clear-hero-ink-2">{t("sameTotalNote")}</span>
          <Link href="/settings?panel=spendTags" className="inline-flex items-center gap-1 text-xs font-bold text-clear-hero-ink underline-offset-4 hover:underline">
            <IconTags size={14} stroke={2} aria-hidden />
            {t("manageTags")}
          </Link>
        </div>
      </ClearCard>

      {/* Nothing tagged yet: say what to do. */}
      {data.totalSpent > 0 && data.tags.every((s) => s.spent === 0) ? (
        <ClearCard className="items-center gap-3 p-8 text-center">
          <IconTags size={32} stroke={1.6} className="text-clear-muted" aria-hidden />
          <h2 className="m-0 text-lg font-bold">{t("nothingTitle")}</h2>
          <p className="m-0 text-sm text-clear-ink-2">{t("nothingBody")}</p>
          <Link href={assignHref("merchant", from, to)} className={cn(clearButtonVariants({ variant: "ember", size: "sm" }), "no-underline")}>
            {t("assignMissing")}
          </Link>
        </ClearCard>
      ) : data.assignable.count > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-clear-tile bg-clear-peach px-4 py-3.5 text-clear-peach-ink">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-sm font-extrabold">
              <MoneyText>{t("assignableTitle", { amount: formatEur(data.assignable.total) })}</MoneyText>
            </span>
            <span className="text-xs opacity-85">{t("assignableHint")}</span>
          </div>
          <Link href={assignHref("merchant", from, to)} className={cn(clearButtonVariants({ variant: "primary", size: "sm" }), "shrink-0 no-underline")}>
            {t("assignMissing")}
            <IconArrowRight size={15} stroke={2} aria-hidden />
          </Link>
        </div>
      ) : null}

      {/* Per-tag cards */}
      {data.totalSpent === 0 && data.tags.length === 0 ? (
        <ClearCard className="items-center gap-3 p-8 text-center">
          <IconTags size={32} stroke={1.6} className="text-clear-muted" aria-hidden />
          <p className="m-0 text-sm text-clear-ink-2">{t("empty")}</p>
          <Link href="/settings?panel=spendTags" className={cn(clearButtonVariants({ size: "sm" }), "no-underline")}>
            {t("manageTags")}
          </Link>
        </ClearCard>
      ) : (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
          {data.tags.map((summary) => (
            <TagCard key={summary.id} summary={summary} from={from} to={to} seriesColors={seriesColors} t={t} />
          ))}
          {(data.untagged.spent > 0 || data.untagged.prevSpent > 0) && (
            <TagCard summary={data.untagged} from={from} to={to} seriesColors={seriesColors} t={t} />
          )}
        </div>
      )}

      {/* Month-by-month chart (6 or 12 months) */}
      <ClearCard className="gap-4 p-5 lg:p-6">
        <ClearCardHeader
          title={t("historyTitle", { months: monthsCount })}
          action={
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-full bg-clear-tile p-1">
                <Link
                  href={rangeQs({ view: "stacked" })}
                  scroll={false}
                  className={cn(
                    "rounded-full px-3 py-1 text-xs font-bold no-underline transition-colors",
                    chartLayout === "stacked" ? "bg-clear-primary text-clear-primary-ink" : "text-clear-ink-2 hover:text-clear-ink",
                  )}
                >
                  {t("stacked")}
                </Link>
                <Link
                  href={rangeQs({ view: "grouped" })}
                  scroll={false}
                  className={cn(
                    "rounded-full px-3 py-1 text-xs font-bold no-underline transition-colors",
                    chartLayout === "grouped" ? "bg-clear-primary text-clear-primary-ink" : "text-clear-ink-2 hover:text-clear-ink",
                  )}
                >
                  {t("grouped")}
                </Link>
              </div>
              <div className="inline-flex rounded-full bg-clear-tile p-1">
                {([6, 12] as const).map((count) => (
                  <Link
                    key={count}
                    href={rangeQs({ months: String(count) })}
                    scroll={false}
                    className={cn(
                      "rounded-full px-3 py-1 text-xs font-bold no-underline transition-colors",
                      monthsCount === count ? "bg-clear-primary text-clear-primary-ink" : "text-clear-ink-2 hover:text-clear-ink",
                    )}
                  >
                    {t("monthsOption", { count })}
                  </Link>
                ))}
              </div>
            </div>
          }
        />
        <PeopleChart
          months={data.months}
          series={chartSeries}
          layout={chartLayout}
          description={t("historyDescription", { months: monthsCount })}
        />
      </ClearCard>
    </div>
  );
}
