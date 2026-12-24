"use client";

import { useState } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { IconChevronLeft } from "@tabler/icons-react";
import { ClearCard, ClearCardHeader } from "@/components/clear/card";
import { Segmented } from "@/components/clear/segmented";
import { formatEur } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { PayslipDocumentType, PayslipsViewData } from "@/lib/payslip-store";
/** The payslip history: pick a year, see its totals and its months, and compare the
 *  years side by side (net, deductions, pension, health, withholding), with each
 *  document type's part (a prima or a cesantías payment never mixes with the salary). */
export function HistoryView({ data }: { data: PayslipsViewData }) {
  const t = useTranslations("payroll.history");
  const tPayroll = useTranslations("payroll");
  const locale = useLocale();
  const [year, setYear] = useState(data.years[0]?.year ?? "");
  const monthFmt = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" });

  const yearData = data.years.find((y) => y.year === year);
  const months = data.series.filter((point) => point.month.startsWith(`${year}-`));
  const documentTypes: PayslipDocumentType[] = ["salary", "prima", "cesantias", "cesantias_interest", "other"];
  const typesPresent = documentTypes.filter((type) => data.years.some((y) => y.byType[type].count > 0));

  return (
    <div className="flex flex-col gap-5 px-4 pt-[calc(var(--sat)+16px)] font-clear text-clear-ink lg:gap-7 lg:px-8 lg:pt-7 lg:pb-12">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <Link href="/payslips" className="inline-flex items-center gap-1.5 self-start text-sm font-bold text-clear-ink-2 hover:text-clear-ink">
            <IconChevronLeft size={16} aria-hidden />
            {t("back")}
          </Link>
          <h1 className="m-0 text-[26px] font-extrabold tracking-[-0.03em] lg:text-[40px]">{t("title")}</h1>
        </div>
      </div>

      {data.years.length === 0 ? (
        <ClearCard hero className="max-w-[560px] self-start">
          <h2 className="m-0 text-2xl font-extrabold">{t("emptyTitle")}</h2>
          <p className="m-0 text-sm leading-relaxed opacity-80">{t("emptyBody")}</p>
        </ClearCard>
      ) : (
        <div className="grid gap-5 lg:grid-cols-2 xl:grid-cols-3">
          {/* Year picker + the picked year's totals. */}
          <ClearCard aria-label={t("yearTitle")}>
            <ClearCardHeader title={t("yearTitle")} />
            <Segmented
              label={t("yearTitle")}
              value={year}
              onChange={setYear}
              items={data.years.map((y) => ({ value: y.year, label: y.year }))}
              className="self-start"
            />
            {yearData && (
              <div className="mt-4 grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
                <YearRow label={tPayroll("net")} value={yearData.net} strong />
                <YearRow label={tPayroll("totalEarned")} value={yearData.earned} />
                <YearRow label={tPayroll("totalDeducted")} value={yearData.deducted} />
                <YearRow label={tPayroll("pension")} value={yearData.pension} />
                <YearRow label={tPayroll("health")} value={yearData.health} />
                <YearRow label={tPayroll("withholding")} value={yearData.withholding} />
                {yearData.byType.salary.count > 0 && <YearRow label={t("docs", { count: yearData.byType.salary.count })} value={yearData.byType.salary.net} />}
              </div>
            )}
          </ClearCard>

          {/* The picked year's documents by type. */}
          {yearData && (
            <ClearCard aria-label={t("typesTitle")}>
              <ClearCardHeader title={t("typesTitle")} subtitle={t("typesSubtitle")} />
              <div className="flex flex-col gap-2">
                {documentTypes
                  .filter((type) => yearData.byType[type].count > 0)
                  .map((type) => (
                    <div key={type} className="flex min-w-0 items-baseline justify-between gap-3 border-b border-clear-ground pb-2 last:border-b-0">
                      <span className="min-w-0 break-words text-sm text-clear-ink-2">{tPayroll(`type.${type}`)}</span>
                      <span className="flex shrink-0 items-baseline gap-2 tabular-nums">
                        <span className="text-[13px] text-clear-muted">
                          {t("docs", { count: yearData.byType[type].count })}
                        </span>
                        <span className="text-sm font-bold">
                          <span className="whitespace-nowrap">{formatEur(yearData.byType[type].net)}</span>
                        </span>
                      </span>
                    </div>
                  ))}
                {typesPresent.length === 0 && <p className="m-0 text-sm text-clear-muted">{t("noTypes")}</p>}
              </div>
            </ClearCard>
          )}

          {/* The picked year, month by month. */}
          <ClearCard className="lg:col-span-2 xl:col-span-3" aria-label={t("monthsTitle")}>
            <ClearCardHeader title={t("monthsTitle")} subtitle={t("monthsSubtitle", { year })} />
            {months.length === 0 ? (
              <p className="m-0 text-sm text-clear-muted">{t("noMonths")}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[560px] border-collapse text-sm">
                  <thead>
                    <tr className="text-left text-[13px] text-clear-muted">
                      <th className="px-2 py-1.5 font-bold">{t("month")}</th>
                      <th className="px-2 py-1.5 text-right font-bold">{tPayroll("net")}</th>
                      <th className="px-2 py-1.5 text-right font-bold">{tPayroll("pension")}</th>
                      <th className="px-2 py-1.5 text-right font-bold">{tPayroll("health")}</th>
                      <th className="px-2 py-1.5 text-right font-bold">{tPayroll("withholding")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {months.map((point) => (
                      <tr key={point.month} className="border-t border-clear-ground">
                        <td className="px-2 py-1.5 font-semibold">{monthFmt.format(new Date(`${point.month}-15T12:00:00`))}</td>
                        <td className="px-2 py-1.5 text-right font-bold tabular-nums">{point.net != null ? formatEur(point.net) : "—"}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums text-clear-ink-2">{point.pension != null ? formatEur(point.pension) : "—"}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums text-clear-ink-2">{point.health != null ? formatEur(point.health) : "—"}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums text-clear-ink-2">{point.withholding != null ? formatEur(point.withholding) : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </ClearCard>

          {/* The years side by side: the comparison the income tax return asks about. */}
          <ClearCard className="lg:col-span-2 xl:col-span-3" aria-label={t("compareTitle")}>
            <ClearCardHeader title={t("compareTitle")} subtitle={t("compareSubtitle")} />
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] border-collapse text-sm">
                <thead>
                  <tr className="text-left text-[13px] text-clear-muted">
                    <th className="px-2 py-1.5 font-bold">{t("year")}</th>
                    <th className="px-2 py-1.5 text-right font-bold">{tPayroll("net")}</th>
                    <th className="px-2 py-1.5 text-right font-bold">{tPayroll("totalEarned")}</th>
                    <th className="px-2 py-1.5 text-right font-bold">{tPayroll("totalDeducted")}</th>
                    <th className="px-2 py-1.5 text-right font-bold">{tPayroll("pension")}</th>
                    <th className="px-2 py-1.5 text-right font-bold">{tPayroll("health")}</th>
                    <th className="px-2 py-1.5 text-right font-bold">{tPayroll("withholding")}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.years.map((y) => (
                    <tr key={y.year} className={cn("border-t border-clear-ground", y.year === year && "bg-clear-tile")}>
                      <td className="px-2 py-1.5 font-bold">{y.year}</td>
                      <td className="px-2 py-1.5 text-right font-bold tabular-nums">{formatEur(y.net)}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{formatEur(y.earned)}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{formatEur(y.deducted)}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums text-clear-ink-2">{formatEur(y.pension)}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums text-clear-ink-2">{formatEur(y.health)}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums text-clear-ink-2">{formatEur(y.withholding)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </ClearCard>
        </div>
      )}
    </div>
  );
}

function YearRow({ label, value, strong = false }: { label: string; value: number; strong?: boolean }) {
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-3 border-b border-clear-ground pb-2 last:border-b-0">
      <span className={cn("min-w-0 whitespace-normal break-words", strong ? "font-bold" : "text-clear-ink-2")}>{label}</span>
      <span className={cn("shrink-0 tabular-nums", strong ? "text-[17px] font-extrabold" : "font-bold")}>
        <span className="whitespace-nowrap">{formatEur(value)}</span>
      </span>
    </div>
  );
}
