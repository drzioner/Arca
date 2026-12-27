"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { MoneyText, maskedMoney } from "@/components/clear/money";
import { usePrivacyMode } from "@/components/privacy-toggle";
import { compactTick, niceRange, stackSegments } from "@/lib/chart-scale";
import { formatEurWhole } from "@/lib/format";
import { computeGroupedBarMetrics } from "@/lib/spend-tag-shared";
import { cn } from "@/lib/utils";
import type { PeopleMonthBucket } from "./load-people";

export interface PeopleChartSeries {
  key: string;
  label: string;
  color: string;
}

const PAD = { left: 40, right: 8, top: 20, bottom: 32 };

/**
 * Month-by-month spending grouped or stacked by "For" tag. Pure inline SVG matching
 * Insights › Trends (src/app/trends/spending-chart.tsx): no extra chart library, real
 * pixel sizing for crisp 12px phone labels, CSS variable support and MoneyText privacy.
 */
export function PeopleChart({
  months,
  series,
  description,
  layout = "stacked",
}: {
  months: PeopleMonthBucket[];
  series: PeopleChartSeries[];
  description: string;
  layout?: "stacked" | "grouped";
}) {
  const t = useTranslations("insights.people");
  const locale = useLocale();
  const privacy = usePrivacyMode();
  const boxRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) =>
      setSize({ w: Math.round(entry.contentRect.width), h: Math.round(entry.contentRect.height) }),
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const n = months.length;
  const sCount = Math.max(1, series.length);
  const containerWidth = size.w;
  const height = size.h;
  const plotH = Math.max(0, height - PAD.top - PAD.bottom);

  const groupedMetrics = computeGroupedBarMetrics({
    containerWidth,
    padLeft: PAD.left,
    padRight: PAD.right,
    monthCount: n,
    seriesCount: sCount,
  });
  const width = layout === "grouped" ? groupedMetrics.svgWidth : containerWidth;
  const plotW = layout === "grouped" ? groupedMetrics.plotWidth : Math.max(0, containerWidth - PAD.left - PAD.right);
  const needsScroll = layout === "grouped" && width > containerWidth;

  const maxValue =
    layout === "stacked"
      ? Math.max(...months.map((m) => m.total), 1)
      : Math.max(...months.flatMap((m) => series.map((s) => m.byTag[s.key] ?? 0)), 1);

  const scale = niceRange(0, maxValue, 3);
  const y = (v: number) => PAD.top + (1 - (v - scale.lo) / (scale.hi - scale.lo)) * plotH;
  const base = y(0);
  const col = layout === "grouped" ? groupedMetrics.col : (n > 0 ? plotW / n : 0);
  const cx = (i: number) => PAD.left + (i + 0.5) * col;
  const stackedBarW = Math.max(10, Math.min(34, col * 0.56));
  const { barWidth: groupBarW, gap: groupGap, groupWidth: totalGroupW } = groupedMetrics;

  // Name each budget month after the month it ends in, matching Insights › Trends.
  const shortMonth = (m: PeopleMonthBucket) =>
    new Intl.DateTimeFormat(locale, { month: "short" }).format(new Date(`${m.to}T12:00:00`));
  const longMonth = (m: PeopleMonthBucket) =>
    new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(new Date(`${m.to}T12:00:00`));

  const active = hover != null ? months[hover] : null;
  const showEvery = !needsScroll && n > 8 && width < 520 ? 2 : 1;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {series.map((s) => (
          <span key={s.key} className="inline-flex items-center gap-1.5 text-xs font-semibold text-clear-ink-2">
            <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: s.color }} />
            <span>{s.label}</span>
          </span>
        ))}
      </div>

      <div ref={boxRef} className="relative h-[220px] w-full sm:h-[260px]" onMouseLeave={() => setHover(null)}>
        {containerWidth > 0 && height > 0 && (
          <div className={cn("h-full w-full", needsScroll && "overflow-x-auto overflow-y-hidden")}>
            <svg
              width={width}
              height={height}
              role="img"
              aria-label={description}
              className="block overflow-visible"
            >
              {scale.ticks.map((tick) => {
                const ty = y(tick);
                return (
                  <g key={tick}>
                    <line
                      x1={PAD.left}
                      x2={width - PAD.right}
                      y1={ty}
                      y2={ty}
                      stroke="var(--clr-line)"
                      strokeWidth={1}
                      strokeDasharray={tick === 0 ? undefined : "3 4"}
                    />
                    <text
                      x={PAD.left - 8}
                      y={ty + 4}
                      textAnchor="end"
                      className="fill-clear-muted text-[12px] font-medium tabular-nums"
                    >
                      <tspan className="money-real">{compactTick(tick, locale)}</tspan>
                      <tspan className="money-mask">{tick === 0 ? "0" : "•••"}</tspan>
                    </text>
                  </g>
                );
              })}

              {months.map((m, i) => {
                const isHover = hover === i;
                const centerX = cx(i);
                const labelVisible = i % showEvery === 0 || i === n - 1;
                const formattedTotal = formatEurWhole(m.total);
                return (
                  <g
                    key={m.month}
                    tabIndex={0}
                    role="button"
                    aria-label={`${longMonth(m)}: ${privacy ? maskedMoney(formattedTotal) : formattedTotal}`}
                    onMouseEnter={() => setHover(i)}
                    onFocus={() => setHover(i)}
                    onBlur={() => setHover(null)}
                    onClick={() => setHover((cur) => (cur === i ? null : i))}
                    onKeyDown={(e) => {
                      if (e.key === "ArrowRight") setHover(Math.min(n - 1, i + 1));
                      if (e.key === "ArrowLeft") setHover(Math.max(0, i - 1));
                      if (e.key === "Escape") setHover(null);
                    }}
                    className="cursor-pointer outline-none"
                  >
                    <rect
                      x={PAD.left + i * col}
                      y={PAD.top}
                      width={col}
                      height={plotH}
                      rx={8}
                      fill={isHover ? "var(--clr-tile)" : "transparent"}
                    />

                    {layout === "stacked" ? (
                      stackSegments(series.map((s) => m.byTag[s.key] ?? 0)).map((seg, segIdx, arr) => {
                        const topY = y(seg.to);
                        const botY = y(seg.from);
                        const h = Math.max(2, botY - topY);
                        const isTop = segIdx === arr.length - 1;
                        return (
                          <rect
                            key={series[seg.index].key}
                            x={centerX - stackedBarW / 2}
                            y={topY}
                            width={stackedBarW}
                            height={h}
                            rx={isTop ? 5 : 2}
                            fill={series[seg.index].color}
                          />
                        );
                      })
                    ) : (
                      series.map((s, si) => {
                        const val = m.byTag[s.key] ?? 0;
                        if (val <= 0) return null;
                        const x = centerX - totalGroupW / 2 + si * (groupBarW + groupGap);
                        const topY = y(val);
                        const h = Math.max(2, base - topY);
                        return <rect key={s.key} x={x} y={topY} width={groupBarW} height={h} rx={4} fill={s.color} />;
                      })
                    )}

                    {labelVisible && (
                      <text
                        x={centerX}
                        y={height - 10}
                        textAnchor="middle"
                        className={cn("text-[12px] font-semibold first-letter:uppercase", isHover ? "fill-clear-ink" : "fill-clear-muted")}
                      >
                        {shortMonth(m)}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>
          </div>
        )}

        {active && hover != null && (
          <div
            role="status"
            className="pointer-events-none absolute top-0 left-1/2 z-10 flex min-w-[180px] -translate-x-1/2 flex-col gap-1.5 rounded-clear-tile bg-clear-card p-3 shadow-clear-dialog ring-1 ring-clear-line sm:left-auto sm:right-2 sm:translate-x-0"
          >
            <div className="flex items-baseline justify-between gap-4 border-b border-clear-line pb-1.5">
              <span className="text-xs font-extrabold first-letter:uppercase text-clear-ink">{longMonth(active)}</span>
              <span className="text-xs font-extrabold tabular-nums text-clear-ink">
                <MoneyText>{formatEurWhole(active.total)}</MoneyText>
              </span>
            </div>
            {series.map((s) => {
              const val = active.byTag[s.key] ?? 0;
              return (
                <div key={s.key} className="flex items-center justify-between gap-3 text-xs">
                  <span className="inline-flex min-w-0 items-center gap-1.5 text-clear-ink-2">
                    <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ backgroundColor: s.color }} />
                    <span className="truncate">{s.label}</span>
                  </span>
                  <span className="shrink-0 font-bold tabular-nums text-clear-ink">
                    <MoneyText>{formatEurWhole(val)}</MoneyText>
                  </span>
                </div>
              );
            })}
            {active.total === 0 && <span className="text-xs text-clear-muted">{t("noSpending")}</span>}
          </div>
        )}
      </div>
    </div>
  );
}
