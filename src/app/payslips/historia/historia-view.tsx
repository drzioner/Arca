"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { IconChevronLeft, IconPaperclip } from "@tabler/icons-react";
import { ClearCard, ClearCardHeader } from "@/components/clear/card";
import { ClearChip } from "@/components/clear/chip";
import { Segmented } from "@/components/clear/segmented";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { formatEur } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { PayslipsViewData, PayslipPerson } from "@/lib/payslip-store";
import { AttachFilesDialog, FileChip } from "../payslip-file-ui";
import { PayslipPersonSelect } from "../person-select";
import { PAYSLIP_DOCUMENT_TYPES } from "@/lib/payslip-parser";
/** The payslip history: pick a year, see its totals and its months, and compare the
 *  years side by side (net, deductions, pension, health, withholding), with each
 *  document type's part (a prima or a cesantías payment never mixes with the salary).
 *  Everything is per person (default: the signed-in user), with an explicit "Hogar" sum. */
export function HistoryView({
  views,
  defaultKey,
  showSelector,
  members,
}: {
  views: Record<string, PayslipsViewData>;
  defaultKey: string;
  showSelector: boolean;
  members: PayslipPerson[];
}) {
  const t = useTranslations("payroll.history");
  const tPayroll = useTranslations("payroll");
  const tFiles = useTranslations("payroll.files");
  const locale = useLocale();
  const router = useRouter();
  const [person, setPerson] = useState(defaultKey);
  const data = views[person] ?? views[defaultKey] ?? { rows: [], series: [], years: [] };
  const [year, setYear] = useState(data.years[0]?.year ?? "");
  const [attachOpen, setAttachOpen] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const singleAttachRef = useRef<HTMLInputElement>(null);
  const pendingRow = useRef<number | null>(null);
  const monthFmt = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" });
  const dateFmt = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" });
  const periodLabel = (row: { periodFrom: string | null; periodTo: string | null }) => {
    if (row.periodFrom && row.periodTo) {
      return `${dateFmt.format(new Date(`${row.periodFrom}T12:00:00`))} – ${dateFmt.format(new Date(`${row.periodTo}T12:00:00`))}`;
    }
    const one = row.periodFrom ?? row.periodTo;
    return one ? dateFmt.format(new Date(`${one}T12:00:00`)) : tPayroll("noPeriod");
  };

  const effectiveYear = data.years.some((y) => y.year === year) ? year : data.years[0]?.year ?? "";
  const yearData = data.years.find((y) => y.year === effectiveYear);
  const months = data.series.filter((point) => point.month.startsWith(`${effectiveYear}-`));
  const yearRows = data.rows.filter((row) => ((row.periodTo ?? row.periodFrom)?.slice(0, 4) ?? null) === effectiveYear);
  const attachable = data.rows.some((row) => row.mine && row.files.length === 0);
  const typesPresent = PAYSLIP_DOCUMENT_TYPES.filter((type) => data.years.some((y) => y.byType[type].count > 0));

  async function attachFile(rowId: number, file: File) {
    setAttachError(null);
    const body = new FormData();
    body.append("payslipId", String(rowId));
    body.append("file", file);
    const res = await fetch("/api/payslips/files", { method: "POST", body });
    if (res.ok) router.refresh();
    else {
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      setAttachError(json.error === "File is too large (max 10 MB)" ? "tooLarge" : json.error === "Only PDF, PNG, JPG and WEBP are allowed" ? "notPdf" : json.error === "File contents do not match its type" ? "notPdf" : "unknown");
    }
  }

  async function removeFile(fileId: number) {
    const res = await fetch(`/api/payslips/files/${fileId}`, { method: "DELETE" });
    if (res.ok) router.refresh();
  }

  return (
    <div className="flex flex-col gap-5 px-4 pt-[calc(var(--sat)+16px)] font-clear text-clear-ink lg:gap-7 lg:px-8 lg:pt-7 lg:pb-12">
      <input
        ref={singleAttachRef}
        type="file"
        accept="application/pdf,image/png,image/jpeg,image/webp,.pdf,.png,.jpg,.jpeg,.webp"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          const rowId = pendingRow.current;
          e.target.value = "";
          pendingRow.current = null;
          if (file && rowId != null) void attachFile(rowId, file);
        }}
      />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <Link href="/payslips" className="inline-flex items-center gap-1.5 self-start text-sm font-bold text-clear-ink-2 hover:text-clear-ink">
            <IconChevronLeft size={16} aria-hidden />
            {t("back")}
          </Link>
          <h1 className="m-0 text-[26px] font-extrabold tracking-[-0.03em] lg:text-[40px]">{t("title")}</h1>
        </div>
      </div>

      {showSelector && <PayslipPersonSelect members={members} value={person} onChange={setPerson} />}

      {attachError && (
        <p role="alert" className="m-0 rounded-clear-tile bg-clear-warning-fill px-4 py-3 text-sm font-semibold text-clear-ink">
          {tPayroll(`errors.${attachError}`)}
        </p>
      )}

      {data.years.length === 0 ? (
        <ClearCard hero className="max-w-[560px] self-start">
          <h2 className="m-0 text-2xl font-extrabold">{t("emptyTitle")}</h2>
          <p className="m-0 text-sm leading-relaxed opacity-80">{t("emptyBody")}</p>
        </ClearCard>
      ) : (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2 xl:grid-cols-3">
          {/* Year picker + the picked year's totals. */}
          <ClearCard aria-label={t("yearTitle")}>
            <ClearCardHeader title={t("yearTitle")} />
            <Segmented
              label={t("yearTitle")}
              value={effectiveYear}
              onChange={setYear}
              items={data.years.map((y) => ({ value: y.year, label: y.year }))}
              // Years of payslips do not fit a phone: the row scrolls instead of the page.
              className="max-w-full self-start overflow-x-auto"
            />
            {yearData && (
              <div className="mt-4 grid grid-cols-[repeat(auto-fill,minmax(min(100%,14rem),1fr))] gap-x-6 gap-y-3 text-sm">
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
                {PAYSLIP_DOCUMENT_TYPES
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

          {/* The picked year's saved payslips with their original files: view, download, attach. */}
          <ClearCard className="lg:col-span-2 xl:col-span-3" aria-label={t("documentsTitle")}>
            <ClearCardHeader title={t("documentsTitle")} subtitle={t("documentsSubtitle", { year: effectiveYear })} />
            {yearRows.length === 0 ? (
              <p className="m-0 text-sm text-clear-muted">{t("noMonths")}</p>
            ) : (
              <div className="flex flex-col gap-2.5">
                {yearRows.map((row) => (
                  <div key={row.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-clear-ground pb-2.5 last:border-b-0">
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span className="flex min-w-0 items-center gap-2 text-sm font-bold">
                        <span className="truncate">{row.employer ?? tPayroll("noEmployer")}</span>
                        <ClearChip tone={row.documentType === "salary" ? "neutral" : "butter"}>{tPayroll(`type.${row.documentType}`)}</ClearChip>
                        {!row.mine && <ClearChip tone="sky">{tPayroll("ownedBy", { name: row.ownerName })}</ClearChip>}
                      </span>
                      <span className="text-[13px] text-clear-ink-2">
                        {periodLabel(row)}
                        {row.netPaid != null && <> · {tPayroll("net")}: {formatEur(row.netPaid)}</>}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {row.files.map((file) => (
                        <FileChip key={file.id} file={file} onDelete={row.mine ? () => void removeFile(file.id) : null} />
                      ))}
                      {row.mine && row.files.length === 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            pendingRow.current = row.id;
                            singleAttachRef.current?.click();
                          }}
                          className={clearButtonVariants({ variant: "surface", size: "sm" })}
                        >
                          <IconPaperclip aria-hidden />
                          {tFiles("attach")}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
                {attachable && (
                  <button type="button" onClick={() => setAttachOpen(true)} className={cn(clearButtonVariants({ variant: "surface" }), "self-start")}>
                    <IconPaperclip aria-hidden />
                    {tPayroll("attach.title")}
                  </button>
                )}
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
                    <tr key={y.year} className={cn("border-t border-clear-ground", y.year === effectiveYear && "bg-clear-tile")}>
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
      {attachOpen && (
        <AttachFilesDialog
          rows={data.rows.filter((row) => row.mine && row.files.length === 0)}
          onClose={() => setAttachOpen(false)}
          onDone={() => {
            setAttachOpen(false);
            router.refresh();
          }}
        />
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
