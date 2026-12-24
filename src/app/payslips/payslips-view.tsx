"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import {
  IconBuilding,
  IconChevronDown,
  IconFileText,
  IconFileUpload,
  IconLoader2,
  IconPencil,
  IconPlus,
  IconTrash,
  IconUsersGroup,
} from "@tabler/icons-react";
import { Amount } from "@/components/clear/amount";
import { ClearChip } from "@/components/clear/chip";
import { ClearSwitch } from "@/components/clear/switch";
import { ClearCard, ClearCardHeader } from "@/components/clear/card";
import { ClearDialogFooter, ClearDialogHeader } from "@/components/clear/dialog-chrome";
import { ClearField, CLEAR_INPUT_CLASS } from "@/components/clear/field";
import { MoneyClearInput } from "@/components/clear/money-input";
import { Segmented } from "@/components/clear/segmented";
import { ListRow } from "@/components/clear/list-row";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { useConfirm } from "@/components/clear/confirm-dialog";
import { PdfPasswordForm } from "@/components/pdf-password-form";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { formatEur } from "@/lib/format";
import { parseMoneyInput } from "@/lib/money-input";
import { cn } from "@/lib/utils";
import type { EvolutionPoint, PayslipInputLine, PayslipRowView, PayslipsViewData } from "@/lib/payslip-store";
import type { PayslipWarning, ParsedPayslip } from "@/lib/payslip-parser";

interface Props {
  data: PayslipsViewData;
}

interface Review {
  payslip: ParsedPayslip;
  fileName: string;
}

/** A concept row being typed by hand; every money cell is text until it is read back. */
interface DraftLine {
  name: string;
  quantity: string;
  unitValue: string;
  earned: string;
  deducted: string;
}

const emptyDraftLine = (): DraftLine => ({ name: "", quantity: "", unitValue: "", earned: "", deducted: "" });

export function PayslipsView({ data }: Props) {
  const t = useTranslations("payroll");
  const tWarn = useTranslations("payroll.warnings");
  const tPassword = useTranslations("pdfPassword");
  const locale = useLocale();
  const router = useRouter();
  const confirm = useConfirm();

  const fileRef = useRef<HTMLInputElement>(null);
  const pendingPdf = useRef<File | null>(null);
  const passwordBusy = useRef(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [passwordPrompt, setPasswordPrompt] = useState<{ fileName: string; wrong: boolean; busy: boolean } | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [saving, setSaving] = useState(false);
  // The manual form: null = closed; `edit` null = a fresh entry, else editing that row.
  const [form, setForm] = useState<{ edit: PayslipRowView | null; preset?: PayslipInputLine[]; presetEmployer?: string | null; presetPeriod?: [string | null, string | null] } | null>(null);

  const [year, setYear] = useState<string>(data.years[0]?.year ?? "");
  const [expanded, setExpanded] = useState<number | null>(null);
  const [bulkEmployerOpen, setBulkEmployerOpen] = useState(false);

  const monthFmt = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" });
  const dayFmt = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" });
  const asDate = (iso: string) => new Date(`${iso}T12:00:00`);
  const monthLabel = (month: string) => {
    const d = new Date(`${month}-15T12:00:00`);
    return Number.isNaN(d.getTime()) ? month : new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(d);
  };
  const periodLabel = (row: { periodFrom: string | null; periodTo: string | null }) => {
    if (row.periodFrom && row.periodTo) {
      return row.periodFrom.slice(0, 4) === row.periodTo.slice(0, 4)
        ? `${dayFmt.format(asDate(row.periodFrom))} – ${monthFmt.format(asDate(row.periodTo))}`
        : `${monthFmt.format(asDate(row.periodFrom))} – ${monthFmt.format(asDate(row.periodTo))}`;
    }
    return (row.periodFrom ?? row.periodTo) ? monthFmt.format(asDate((row.periodFrom ?? row.periodTo)!)) : t("noPeriod");
  };

  async function sendPdf(file: File, password?: string) {
    setUploading(true);
    setError(null);
    const body = new FormData();
    body.append("file", file);
    if (password !== undefined) body.append("password", password);
    try {
      const res = await fetch("/api/payslips/preview", { method: "POST", body });
      const json = (await res.json().catch(() => ({}))) as { payslip?: ParsedPayslip; error?: string };
      if (!res.ok) {
        if (json.error === "pdfPassword" || json.error === "pdfWrongPassword") {
          pendingPdf.current = file;
          setPasswordPrompt({ fileName: file.name, wrong: json.error === "pdfWrongPassword", busy: false });
          setUploading(false);
          return;
        }
        pendingPdf.current = null;
        setPasswordPrompt(null);
        setUploading(false);
        setError(json.error ?? "unknown");
        return;
      }
      pendingPdf.current = null;
      setPasswordPrompt(null);
      setUploading(false);
      if (!json.payslip) {
        setError("unknown");
        return;
      }
      setReview({ payslip: json.payslip, fileName: file.name });
    } catch {
      pendingPdf.current = null;
      setPasswordPrompt(null);
      setUploading(false);
      setError("unknown");
    }
  }

  function upload(file: File) {
    pendingPdf.current = null;
    setPasswordPrompt(null);
    void sendPdf(file);
  }

  async function submitPassword(password: string) {
    const file = pendingPdf.current;
    if (!file || passwordBusy.current) return;
    passwordBusy.current = true;
    setPasswordPrompt((p) => (p ? { ...p, busy: true } : p));
    try {
      await sendPdf(file, password);
    } finally {
      passwordBusy.current = false;
    }
  }

  function cancelPassword() {
    if (passwordBusy.current) return;
    pendingPdf.current = null;
    setPasswordPrompt(null);
  }

  /** POSTs a payslip; on a same-period conflict asks, then repeats with replace. */
  async function persist(payload: Record<string, unknown>): Promise<boolean> {
    setSaving(true);
    setError(null);
    const res = await fetch("/api/payslips/save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const json = (await res.json().catch(() => ({}))) as { conflict?: { netPaid: number | null }; error?: string };
    setSaving(false);
    if (res.ok) {
      setReview(null);
      setForm(null);
      router.refresh();
      return true;
    }
    if (json.conflict) {
      const ok = await confirm({
        title: t("replaceTitle"),
        body: t("replaceBody", { net: formatEur(json.conflict.netPaid ?? 0) }),
        confirmLabel: t("replaceConfirm"),
      });
      if (!ok) return false;
      return persist({ ...payload, replace: true });
    }
    setError(json.error ?? "unknown");
    return false;
  }

  function reviewPayload(payslip: ParsedPayslip, fileName: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      employer: payslip.employer,
      periodFrom: payslip.periodFrom,
      periodTo: payslip.periodTo,
      totalEarned: payslip.totalEarned,
      totalDeducted: payslip.totalDeducted,
      netPaid: payslip.netPaid,
      source: "pdf",
      fileName,
      lines: payslip.concepts.map((c) => ({ name: c.name, quantity: c.quantity, unitValue: c.unitValue, earned: c.earned, deducted: c.deducted })),
      ...extra,
    };
  }

  async function toggleShare(row: PayslipRowView, shared: boolean) {
    const res = await fetch("/api/payslips", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: row.id, shared }),
    });
    if (res.ok) router.refresh();
  }

  async function remove(row: PayslipRowView) {
    const ok = await confirm({ title: t("deleteTitle"), body: t("deleteBody"), confirmLabel: t("delete"), destructive: true });
    if (!ok) return;
    const res = await fetch("/api/payslips", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: row.id }),
    });
    if (res.ok) router.refresh();
  }

  async function setEmployerEverywhere(employer: string): Promise<boolean> {
    setError(null);
    const res = await fetch("/api/payslips", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ employer }),
    });
    if (!res.ok) {
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      setError(json.error ?? "unknown");
      return false;
    }
    setBulkEmployerOpen(false);
    router.refresh();
    return true;
  }

  function editManually(row: PayslipRowView) {
    setForm({ edit: row });
  }

  const empty = data.rows.length === 0;
  const yearData = data.years.find((y) => y.year === year);

  return (
    <div className="flex flex-col gap-5 px-4 pt-[calc(var(--sat)+16px)] font-clear text-clear-ink lg:gap-7 lg:px-8 lg:pt-7 lg:pb-12">
      <input
        ref={fileRef}
        type="file"
        accept="application/pdf,.pdf"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void upload(file);
        }}
      />

      {/* Heading */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <h1 className="m-0 text-[26px] font-extrabold tracking-[-0.03em] lg:text-[40px]">{t("title")}</h1>
          {!empty && (
            <span className="hidden text-base text-clear-ink-2 lg:inline">{t("subtitle", { count: data.rows.length })}</span>
          )}
        </div>
        <div className="flex items-center gap-2.5">
          {!empty && (
            <button
              type="button"
              onClick={() => setBulkEmployerOpen(true)}
              aria-label={t("fixEmployer")}
              title={t("fixEmployer")}
              className={cn(clearButtonVariants({ variant: "surface" }), "max-lg:size-12 max-lg:px-0")}
            >
              <IconBuilding aria-hidden />
              <span className="max-lg:hidden">{t("fixEmployer")}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            disabled={uploading}
            className={cn(clearButtonVariants(), "max-lg:size-12 max-lg:px-0")}
          >
            {uploading ? <IconLoader2 className="animate-spin" aria-hidden /> : <IconFileUpload aria-hidden />}
            <span className="max-lg:hidden">{uploading ? t("uploading") : t("upload")}</span>
          </button>
          <button
            type="button"
            onClick={() => setForm({ edit: null })}
            className={cn(clearButtonVariants({ variant: "surface" }), "max-lg:size-12 max-lg:px-0")}
          >
            <IconPencil aria-hidden />
            <span className="max-lg:hidden">{t("manual")}</span>
          </button>
        </div>
      </div>

      {error && (
        <p role="alert" className="m-0 rounded-clear-tile bg-clear-warning-fill px-4 py-3 text-sm font-semibold text-clear-ink">
          {t(`errors.${error === "unknown" ? "unknown" : error}`)}
        </p>
      )}

      {passwordPrompt && (
        <PdfPasswordForm
          fileName={passwordPrompt.fileName}
          wrong={passwordPrompt.wrong}
          busy={passwordPrompt.busy}
          className="rounded-clear-card bg-clear-card p-5 lg:p-6"
          labels={{
            title: tPassword("title"),
            body: tPassword("body"),
            label: tPassword("label"),
            show: tPassword("show"),
            hide: tPassword("hide"),
            submit: tPassword("submit"),
            submitting: tPassword("submitting"),
            cancel: tPassword("cancel"),
            wrong: tPassword("wrong"),
          }}
          onSubmit={submitPassword}
          onCancel={cancelPassword}
        />
      )}

      {empty ? (
        <ClearCard hero className="max-w-[560px] self-start">
          <IconFileText size={28} aria-hidden />
          <h2 className="m-0 text-2xl font-extrabold">{t("emptyTitle")}</h2>
          <p className="m-0 text-sm leading-relaxed opacity-80">{t("emptyBody")}</p>
        </ClearCard>
      ) : (
        <div className="grid gap-5 lg:grid-cols-2 xl:grid-cols-3">
          {/* Evolution: pension, health, withholding and net, month by month. */}
          <ClearCard className="xl:col-span-2" aria-label={t("evolutionTitle")}>
            <ClearCardHeader title={t("evolutionTitle")} subtitle={t("evolutionSubtitle")} />
            {data.series.length >= 2 ? (
              <EvolutionChart series={data.series} />
            ) : (
              <p className="m-0 text-sm text-clear-muted">{t("evolutionEmpty")}</p>
            )}
          </ClearCard>

          {/* Year to date: what the income tax return asks about. */}
          {yearData && (
            <ClearCard aria-label={t("ytdTitle")}>
              <ClearCardHeader title={t("ytdTitle")} />
              {data.years.length > 1 && (
                <Segmented
                  label={t("ytdTitle")}
                  value={year}
                  onChange={setYear}
                  items={data.years.map((y) => ({ value: y.year, label: y.year }))}
                  className="self-start"
                />
              )}
              {/* One column on the narrowest phones: two columns truncate the Spanish
                  labels ("Total devengado"…) before their figures. */}
              <div className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
                <YtdRow label={t("net")} value={yearData.net} strong />
                <YtdRow label={t("totalEarned")} value={yearData.earned} />
                <YtdRow label={t("totalDeducted")} value={yearData.deducted} />
                <YtdRow label={t("pension")} value={yearData.pension} />
                <YtdRow label={t("health")} value={yearData.health} />
                <YtdRow label={t("withholding")} value={yearData.withholding} />
              </div>
            </ClearCard>
          )}

          {/* Month by month: every payslip with its earning and deduction lines. */}
          <ClearCard className="lg:col-span-2 xl:col-span-3" aria-label={t("monthsTitle")}>
            <ClearCardHeader title={t("monthsTitle")} subtitle={t("monthsSubtitle")} />
            <div className="-mx-2">
              {data.rows.map((row) => (
                <PayslipRow
                  key={row.id}
                  row={row}
                  open={expanded === row.id}
                  onToggle={() => setExpanded((cur) => (cur === row.id ? null : row.id))}
                  onShare={(shared) => void toggleShare(row, shared)}
                  onEdit={() => editManually(row)}
                  onDelete={() => void remove(row)}
                  periodLabel={periodLabel(row)}
                  monthName={row.month ? monthLabel(row.month) : null}
                />
              ))}
            </div>
          </ClearCard>
        </div>
      )}

      {/* The review screen: what the PDF parse found, saved only on confirm. */}
      <Dialog open={review != null} onOpenChange={(open) => !open && setReview(null)}>
        <DialogContent
          hideHeaderRow
          title={t("review.title")}
          className="gap-5 pt-7"
          sheetClassName="lg:w-[min(94vw,820px)]"
          footer={
            <ClearDialogFooter>
              <button type="button" onClick={() => setReview(null)} className={clearButtonVariants({ variant: "secondary" })}>
                {t("review.discard")}
              </button>
              <button
                type="button"
                onClick={() => review && void persist(reviewPayload(review.payslip, review.fileName))}
                disabled={saving}
                className={clearButtonVariants()}
              >
                {saving ? t("saving") : t("review.save")}
              </button>
            </ClearDialogFooter>
          }
        >
          <ClearDialogHeader
            title={t("review.title")}
            subtitle={review?.fileName}
            onClose={() => setReview(null)}
            closeLabel={t("close")}
          />
          {review && <PayslipTable payslip={review.payslip} locale={locale} />}
          {review && review.payslip.warnings.length > 0 && (
            <div className="flex flex-col gap-2 rounded-clear-tile bg-clear-warning-fill p-4 text-sm font-semibold text-clear-ink">
              {review.payslip.warnings.map((warning, i) => (
                <p key={i} className="m-0">{warningText(tWarn, warning)}</p>
              ))}
            </div>
          )}
          {review && (
            <button
              type="button"
              onClick={() => {
                setForm({
                  edit: null,
                  preset: review.payslip.concepts,
                  presetEmployer: review.payslip.employer,
                  presetPeriod: [review.payslip.periodFrom, review.payslip.periodTo],
                });
                setReview(null);
              }}
              className={clearButtonVariants({ variant: "ghost" })}
            >
              {t("review.fixManually")}
            </button>
          )}
        </DialogContent>
      </Dialog>

      {form && (
        <ManualPayslipDialog
          form={form}
          saving={saving}
          onClose={() => setForm(null)}
          onSave={(payload) => void persist(payload)}
        />
      )}
      {bulkEmployerOpen && <BulkEmployerDialog onClose={() => setBulkEmployerOpen(false)} onSave={setEmployerEverywhere} />}
    </div>
  );
}

// ─── Pieces ─────────────────────────────────────────────────────────────────

function YtdRow({ label, value, strong = false }: { label: string; value: number; strong?: boolean }) {
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-3 border-b border-clear-ground pb-2 last:border-b-0">
      <span className={cn("min-w-0 whitespace-normal break-words", strong ? "font-bold" : "text-clear-ink-2")}>{label}</span>
      <span className={cn("shrink-0 tabular-nums", strong ? "text-[17px] font-extrabold" : "font-bold")}>
        <MoneyInline value={value} />
      </span>
    </div>
  );
}

/** Plain formatted money (the app's currency, as everywhere else). */
function MoneyInline({ value }: { value: number }) {
  return <span className="whitespace-nowrap">{formatEur(value)}</span>;
}

/** One payslip row in the month list, expanding into its printed concept lines. */
function PayslipRow({
  row,
  open,
  onToggle,
  onShare,
  onEdit,
  onDelete,
  periodLabel,
  monthName,
}: {
  row: PayslipRowView;
  open: boolean;
  onToggle: () => void;
  onShare: (shared: boolean) => void;
  onEdit: () => void;
  onDelete: () => void;
  periodLabel: string;
  monthName: string | null;
}) {
  const t = useTranslations("payroll");
  const isMine = row.mine;
  const earned = row.lines.filter((l) => l.earned != null);
  const deducted = row.lines.filter((l) => l.deducted != null);

  return (
    <div>
      <ListRow
        icon={<IconTileForGlyph />}
        onClick={onToggle}
        title={
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate">{row.employer ?? t("noEmployer")}</span>
            {!row.shared && isMine && <ClearChip tone="neutral" className="max-lg:hidden">{t("private")}</ClearChip>}
            {!isMine && (
              <ClearChip tone="sky" className="max-lg:hidden">
                {t("sharedBy", { name: row.ownerName })}
              </ClearChip>
            )}
          </span>
        }
        meta={monthName ? `${monthName} · ${periodLabel}` : periodLabel}
        wrapMeta
        trailing={
          <span className="flex shrink-0 items-center gap-2">
            {row.netPaid != null && <Amount value={row.netPaid} className="text-[15px]" />}
            <IconChevronDown aria-hidden className={cn("size-4 text-clear-muted transition-transform", open && "rotate-180")} />
          </span>
        }
        className="cursor-pointer"
      />
      {open && (
        <div className="flex flex-col gap-3 border-b border-clear-ground px-2 pb-4 pt-1 last:border-b-0">
          {isMine ? (
            <div className="flex flex-wrap items-center gap-2">
              <ClearChip tone="neutral">{row.source === "manual" ? t("sourceManual") : t("sourcePdf")}</ClearChip>
              {!row.shared && <ClearChip tone="neutral">{t("private")}</ClearChip>}
              <ClearSwitch
                checked={row.shared}
                onCheckedChange={onShare}
                label={t("shareLabel")}
                className="ml-1"
              />
              <span className="flex items-center gap-1.5 text-[13px] font-semibold text-clear-ink-2">
                <IconUsersGroup size={16} aria-hidden />
                {t("shareLabel")}
              </span>
              <span className="flex-1" />
              <button type="button" onClick={onEdit} aria-label={t("edit")} className={cn(clearButtonVariants({ variant: "ghost", size: "icon" }))}>
                <IconPencil aria-hidden />
              </button>
              <button type="button" onClick={onDelete} aria-label={t("delete")} className={cn(clearButtonVariants({ variant: "ghost", size: "icon" }))}>
                <IconTrash aria-hidden />
              </button>
            </div>
          ) : (
            <ClearChip tone="sky" className="self-start">
              {t("sharedBy", { name: row.ownerName })}
            </ClearChip>
          )}

          <ConceptTable lines={row.lines} />

          <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm font-semibold">
            {row.totalEarned != null && (
              <span>
                {t("totalEarned")}: <MoneyInline value={row.totalEarned} />
              </span>
            )}
            {row.totalDeducted != null && (
              <span>
                {t("totalDeducted")}: <MoneyInline value={row.totalDeducted} />
              </span>
            )}
            {row.netPaid != null && (
              <span className="text-clear-ink">
                {t("net")}: <MoneyInline value={row.netPaid} />
              </span>
            )}
          </div>
          {earned.length === 0 && deducted.length === 0 && (
            <p className="m-0 text-sm text-clear-muted">{t("noLines")}</p>
          )}
        </div>
      )}
    </div>
  );
}

function IconTileForGlyph() {
  return (
    <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-clear-icon bg-clear-tile text-clear-ink-2">
      <IconBuilding size={18} stroke={1.9} aria-hidden />
    </span>
  );
}

/** The printed concept lines: one table, earned and deducted side by side. */
function ConceptTable({ lines }: { lines: PayslipInputLine[] }) {
  const t = useTranslations("payroll");
  if (lines.length === 0) return null;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[560px] border-collapse text-sm">
        <thead>
          <tr className="text-left text-[13px] text-clear-muted">
            <th className="px-2 py-1.5 font-bold">{t("concept")}</th>
            <th className="px-2 py-1.5 text-right font-bold">{t("quantity")}</th>
            <th className="px-2 py-1.5 text-right font-bold">{t("unitValue")}</th>
            <th className="px-2 py-1.5 text-right font-bold">{t("earned")}</th>
            <th className="px-2 py-1.5 text-right font-bold">{t("deducted")}</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line, i) => (
            <tr key={i} className="border-t border-clear-ground">
              <td className="px-2 py-1.5 font-semibold">{line.name}</td>
              <td className="px-2 py-1.5 text-right tabular-nums text-clear-ink-2">{line.quantity ?? ""}</td>
              <td className="px-2 py-1.5 text-right tabular-nums text-clear-ink-2">{line.unitValue != null ? formatEur(line.unitValue) : ""}</td>
              <td className="px-2 py-1.5 text-right font-semibold tabular-nums">{line.earned != null ? formatEur(line.earned) : ""}</td>
              <td className="px-2 py-1.5 text-right font-semibold tabular-nums text-clear-negative">{line.deducted != null ? formatEur(line.deducted) : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The review screen's read-only table of what the parser found. */
function PayslipTable({ payslip, locale }: { payslip: ParsedPayslip; locale: string }) {
  const t = useTranslations("payroll");
  const dateFmt = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric" });
  const period = payslip.periodFrom && payslip.periodTo
    ? `${dateFmt.format(new Date(`${payslip.periodFrom}T12:00:00`))} – ${dateFmt.format(new Date(`${payslip.periodTo}T12:00:00`))}`
    : t("noPeriod");

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-lg font-extrabold">{payslip.employer ?? t("noEmployer")}</span>
        <span className="text-sm text-clear-muted">{period}</span>
      </div>
      <ConceptTable lines={payslip.concepts} />
      <div className="flex flex-wrap gap-x-6 gap-y-1 border-t border-clear-line pt-3 text-sm font-semibold">
        {payslip.totalEarned != null && (
          <span>
            {t("totalEarned")}: <MoneyInline value={payslip.totalEarned} />
          </span>
        )}
        {payslip.totalDeducted != null && (
          <span>
            {t("totalDeducted")}: <MoneyInline value={payslip.totalDeducted} />
          </span>
        )}
        <span className="text-base font-extrabold">
          {t("net")}: {payslip.netPaid != null ? <MoneyInline value={payslip.netPaid} /> : t("unknownNet")}
        </span>
      </div>
    </div>
  );
}

/** The translated text of one parse warning. */
function warningText(t: ReturnType<typeof useTranslations<"payroll.warnings">>, warning: PayslipWarning): string {
  const money = (value: number | undefined) => (value == null ? "" : formatEur(value));
  switch (warning.code) {
    case "periodMissing":
      return t("periodMissing");
    case "totalsMissing":
      return t("totalsMissing");
    case "earnedMismatch":
      return t("earnedMismatch", { expected: money(warning.expected), actual: money(warning.actual) });
    case "deductedMismatch":
      return t("deductedMismatch", { expected: money(warning.expected), actual: money(warning.actual) });
    case "netMismatch":
      return t("netMismatch", { expected: money(warning.expected), actual: money(warning.actual) });
  }
}

// ─── The evolution chart (Clear style, like the net-worth trend) ────────────

const SERIES = [
  { key: "net", stroke: "stroke-clear-ink" },
  { key: "pension", stroke: "stroke-clear-mint-ink" },
  { key: "health", stroke: "stroke-clear-sky-ink" },
  { key: "withholding", stroke: "stroke-clear-ember" },
] as const;

function EvolutionChart({ series }: { series: EvolutionPoint[] }) {
  const t = useTranslations("payroll");
  const locale = useLocale();
  const [hover, setHover] = useState<number | null>(null);

  const monthFmt = new Intl.DateTimeFormat(locale, { month: "short" });
  const monthLongFmt = new Intl.DateTimeFormat(locale, { month: "short", year: "numeric" });

  const count = series.length;
  if (count < 2) return null;
  const px = (i: number) => (i / (count - 1)) * 100;
  // The hover hit target per month: one step wide, half a step each side, clamped
  // at the ends so it never sticks out of the card.
  const zone = 100 / (count - 1);
  const halfZone = zone / 2;

  const values = series.flatMap((p) => [p.net ?? 0, p.pension, p.health, p.withholding]).filter((v): v is number => v != null);
  const lo = Math.min(...values, 0);
  let hi = Math.max(...values, 1);
  if (hi - lo < 1) hi = lo + 1;
  const dMin = lo - (hi - lo) * 0.1;
  const dMax = hi + (hi - lo) * 0.15;
  const py = (v: number) => (1 - (v - dMin) / (dMax - dMin)) * 100;

  const point = (key: "net" | "pension" | "health" | "withholding", i: number) => {
    const value = series[i][key];
    return value == null ? null : `${px(i)},${py(value)}`;
  };
  const line = (key: "net" | "pension" | "health" | "withholding") =>
    series.map((_, i) => point(key, i)).filter((p): p is string => p != null).join(" ");

  const xEvery = Math.ceil(count / 7);
  const hovered = hover != null ? series[hover] : null;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {SERIES.map((s) => (
          <span key={s.key} className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-clear-ink-2">
            <span aria-hidden className={cn("inline-block size-2.5 rounded-full", seriesDot(s.key))} />
            {t(s.key)}
          </span>
        ))}
      </div>
      <div role="img" aria-label={t("chartDescription")} className="flex h-[190px] min-h-0 gap-2">
        <div className="relative min-h-0 flex-1">
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden className="absolute inset-0 h-full w-full overflow-visible">
            <line x1="0" x2="100" y1="100" y2="100" className="stroke-clear-line" vectorEffect="non-scaling-stroke" />
            {SERIES.map((s) => (
              <polyline
                key={s.key}
                points={line(s.key)}
                fill="none"
                className={s.stroke}
                strokeWidth={s.key === "net" ? 2.5 : 1.75}
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {hovered && (
              <line x1={px(hover!)} x2={px(hover!)} y1="0" y2="100" className="stroke-clear-muted" strokeOpacity="0.6" vectorEffect="non-scaling-stroke" />
            )}
          </svg>
          {series.map((p, i) => (
            <button
              key={p.month}
              type="button"
              aria-label={`${monthLongFmt.format(new Date(`${p.month}-15T12:00:00`))}: ${([["net", p.net], ["pension", p.pension], ["health", p.health], ["withholding", p.withholding]] as const).map(([k, v]) => `${t(k)} ${v != null ? formatEur(v) : "—"}`).join(", ")}`}
              className="absolute inset-y-0 cursor-pointer bg-transparent outline-none"
              // One zone per point, clamped to the plot so the end months' hit targets
              // never stick out of the card (that would widen the page on a phone).
              style={{ left: `${Math.max(0, Math.min(px(i) - halfZone, 100 - zone)).toFixed(2)}%`, width: `${zone.toFixed(2)}%` }}
              onMouseEnter={() => setHover(i)}
              onFocus={() => setHover(i)}
              onMouseLeave={() => setHover(null)}
              onBlur={() => setHover(null)}
            />
          ))}
          {hovered && hover != null && (
            <div
              className={cn(
                "pointer-events-none absolute top-0 z-10 flex min-w-44 flex-col gap-1 rounded-clear-row bg-clear-card p-3 shadow-clear-dialog",
                hover < count / 4 ? "left-0" : hover > count * 0.75 ? "right-0" : "left-1/2 -translate-x-1/2",
              )}
              style={hover > count / 4 && hover <= count * 0.75 ? { left: `${px(hover)}%` } : undefined}
            >
              <span className="text-xs font-bold text-clear-muted">{monthLongFmt.format(new Date(`${hovered.month}-15T12:00:00`))}</span>
              {([["net", hovered.net], ["pension", hovered.pension], ["health", hovered.health], ["withholding", hovered.withholding]] as const).map(([key, value]) =>
                value != null ? (
                  <span key={key} className="flex items-baseline justify-between gap-3 text-[13px]">
                    <span className="font-semibold text-clear-ink-2">{t(key)}</span>
                    <span className="font-bold tabular-nums">{formatEur(value)}</span>
                  </span>
                ) : null,
              )}
            </div>
          )}
        </div>
      </div>
      <div aria-hidden className="relative h-4 text-xs text-clear-muted">
        {series.map((p, i) =>
          i % xEvery === 0 ? (
            <span
              key={p.month}
              className="absolute whitespace-nowrap"
              style={{ left: `${px(i)}%`, transform: i === 0 ? undefined : i === count - 1 ? "translateX(-100%)" : "translateX(-50%)" }}
            >
              {monthFmt.format(new Date(`${p.month}-15T12:00:00`))}
            </span>
          ) : null,
        )}
      </div>
    </div>
  );
}

function seriesDot(key: "net" | "pension" | "health" | "withholding"): string {
  switch (key) {
    case "net": return "bg-clear-ink";
    case "pension": return "bg-clear-mint-ink";
    case "health": return "bg-clear-sky-ink";
    case "withholding": return "bg-clear-ember";
  }
}

function BulkEmployerDialog({ onClose, onSave }: { onClose: () => void; onSave: (employer: string) => Promise<boolean> }) {
  const t = useTranslations("payroll");
  const [employer, setEmployer] = useState("");
  const [busy, setBusy] = useState(false);
  const id = "payslip-bulk-employer";
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent hideHeaderRow title={t("fixEmployer")} className="gap-5 pt-7">
        <ClearDialogHeader title={t("fixEmployerTitle")} subtitle={t("fixEmployerSubtitle")} onClose={onClose} closeLabel={t("close")} />
        <form
          id={id}
          className="flex flex-col gap-4 font-clear text-clear-ink"
          onSubmit={(e) => {
            e.preventDefault();
            const name = employer.trim();
            if (!name || busy) return;
            setBusy(true);
            void onSave(name).finally(() => setBusy(false));
          }}
        >
          <ClearField label={t("form.employer")} htmlFor={`${id}-input`}>
            <input
              id={`${id}-input`}
              value={employer}
              onChange={(e) => setEmployer(e.target.value)}
              className={CLEAR_INPUT_CLASS}
              autoComplete="off"
              autoFocus
            />
          </ClearField>
        </form>
        <ClearDialogFooter>
          <button type="button" onClick={onClose} disabled={busy} className={clearButtonVariants({ variant: "secondary" })}>
            {t("cancel")}
          </button>
          <button type="submit" form={id} disabled={!employer.trim() || busy} className={clearButtonVariants()}>
            {busy ? t("saving") : t("form.save")}
          </button>
        </ClearDialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── The manual entry / edit form ───────────────────────────────────────────

type FormState = {
  edit: PayslipRowView | null;
  preset?: PayslipInputLine[];
  presetEmployer?: string | null;
  presetPeriod?: [string | null, string | null];
};

function ManualPayslipDialog({
  form,
  saving,
  onClose,
  onSave,
}: {
  form: FormState;
  saving: boolean;
  onClose: () => void;
  onSave: (payload: Record<string, unknown>) => void;
}) {
  const t = useTranslations("payroll.form");
  const parent = useTranslations("payroll");
  const [employer, setEmployer] = useState(form.presetEmployer ?? form.edit?.employer ?? "");
  const [from, setFrom] = useState(form.presetPeriod?.[0] ?? form.edit?.periodFrom ?? "");
  const [to, setTo] = useState(form.presetPeriod?.[1] ?? form.edit?.periodTo ?? "");
  const [lines, setLines] = useState<DraftLine[]>(() =>
    (form.preset ?? form.edit?.lines ?? []).map((l) => ({
      name: l.name,
      quantity: l.quantity != null ? String(l.quantity) : "",
      unitValue: l.unitValue != null ? String(l.unitValue) : "",
      earned: l.earned != null ? String(l.earned) : "",
      deducted: l.deducted != null ? String(l.deducted) : "",
    })),
  );

  const parsed = useMemo(
    () =>
      lines.map((line) => ({
        name: line.name.trim(),
        quantity: numberFrom(line.quantity),
        unitValue: numberFrom(line.unitValue),
        earned: numberFrom(line.earned),
        deducted: numberFrom(line.deducted),
      })),
    [lines],
  );
  const totalEarned = roundSum(parsed.map((l) => l.earned));
  const totalDeducted = roundSum(parsed.map((l) => l.deducted));
  const net = Math.round((totalEarned - totalDeducted) * 100) / 100;
  const complete = parsed.length > 0 && parsed.every((l) => l.name) && (from || to);

  function setLine(index: number, patch: Partial<DraftLine>) {
    setLines((cur) => cur.map((line, i) => (i === index ? { ...line, ...patch } : line)));
  }

  function save() {
    if (!complete) return;
    onSave({
      id: form.edit?.id,
      employer: employer.trim() || null,
      periodFrom: from || null,
      periodTo: to || null,
      totalEarned,
      totalDeducted,
      netPaid: net,
      source: "manual",
      fileName: null,
      lines: parsed.map((l) => ({ name: l.name, quantity: l.quantity, unitValue: l.unitValue, earned: l.earned, deducted: l.deducted })),
    });
  }

  const ids = `payslip-form-${form.edit?.id ?? "new"}`;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        hideHeaderRow
        title={form.edit ? parent("editTitle") : parent("form.title")}
        className="gap-5 pt-7"
        sheetClassName="lg:w-[min(94vw,860px)]"
        footer={
          <ClearDialogFooter>
            <button type="button" onClick={onClose} className={clearButtonVariants({ variant: "secondary" })}>
              {parent("cancel")}
            </button>
            <button type="button" form={ids} disabled={!complete || saving} className={clearButtonVariants()}>
              {saving ? parent("saving") : t("save")}
            </button>
          </ClearDialogFooter>
        }
      >
        <ClearDialogHeader
          title={form.edit ? parent("editTitle") : parent("form.title")}
          subtitle={form.edit ? t("editSubtitle") : t("subtitle")}
          onClose={onClose}
          closeLabel={parent("close")}
        />
        <form
          id={ids}
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
          className="flex flex-col gap-5 font-clear text-clear-ink"
        >
          <div className="grid gap-4 sm:grid-cols-3">
            <ClearField label={t("employer")} htmlFor={`${ids}-employer`}>
              <input id={`${ids}-employer`} value={employer} onChange={(e) => setEmployer(e.target.value)} className={CLEAR_INPUT_CLASS} autoComplete="off" />
            </ClearField>
            <ClearField label={t("from")} htmlFor={`${ids}-from`}>
              <input id={`${ids}-from`} type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={CLEAR_INPUT_CLASS} />
            </ClearField>
            <ClearField label={t("to")} htmlFor={`${ids}-to`}>
              <input id={`${ids}-to`} type="date" value={to} onChange={(e) => setTo(e.target.value)} className={CLEAR_INPUT_CLASS} />
            </ClearField>
          </div>

          <div className="flex flex-col gap-2">
            <div className="hidden items-end gap-2 px-1 text-[13px] font-bold text-clear-ink-2 sm:flex">
              <span className="flex-1">{t("lineName")}</span>
              <span className="w-20">{parent("quantity")}</span>
              <span className="w-32">{parent("unitValue")}</span>
              <span className="w-32">{parent("earned")}</span>
              <span className="w-32">{parent("deducted")}</span>
              <span className="size-9" aria-hidden />
            </div>
            {lines.map((line, i) => (
              <div key={i} className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                <input
                  value={line.name}
                  onChange={(e) => setLine(i, { name: e.target.value })}
                  aria-label={t("lineName")}
                  placeholder={t("lineName")}
                  className={cn(CLEAR_INPUT_CLASS, "min-w-0 flex-1")}
                  autoComplete="off"
                />
                <input
                  value={line.quantity}
                  onChange={(e) => setLine(i, { quantity: e.target.value })}
                  inputMode="decimal"
                  aria-label={parent("quantity")}
                  className={cn(CLEAR_INPUT_CLASS, "w-20 shrink-0 text-right")}
                  autoComplete="off"
                />
                <MoneyCell id={`${ids}-unit-${i}`} value={line.unitValue} onChange={(value) => setLine(i, { unitValue: value })} label={parent("unitValue")} />
                <MoneyCell id={`${ids}-earned-${i}`} value={line.earned} onChange={(value) => setLine(i, { earned: value })} label={parent("earned")} />
                <MoneyCell id={`${ids}-deducted-${i}`} value={line.deducted} onChange={(value) => setLine(i, { deducted: value })} label={parent("deducted")} />
                <button
                  type="button"
                  aria-label={t("removeLine")}
                  onClick={() => setLines((cur) => (cur.length > 1 ? cur.filter((_, j) => j !== i) : cur))}
                  disabled={lines.length <= 1}
                  className={cn(clearButtonVariants({ variant: "ghost", size: "icon" }))}
                >
                  <IconTrash aria-hidden />
                </button>
              </div>
            ))}
            <button type="button" onClick={() => setLines((cur) => [...cur, emptyDraftLine()])} className={cn(clearButtonVariants({ variant: "surface", size: "sm" }), "self-start")}>
              <IconPlus aria-hidden />
              {t("addLine")}
            </button>
          </div>

          <div className="flex flex-wrap gap-x-6 gap-y-1 border-t border-clear-line pt-3 text-sm font-semibold">
            <span>
              {parent("totalEarned")}: <MoneyInline value={totalEarned} />
            </span>
            <span>
              {parent("totalDeducted")}: <MoneyInline value={totalDeducted} />
            </span>
            <span className="text-base font-extrabold">
              {parent("net")}: <MoneyInline value={net} />
            </span>
          </div>
          <p className="m-0 text-[13px] text-clear-muted">{t("totalsNote")}</p>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A money cell of the manual form: the shared formatting, read back by parseMoneyInput. */
function MoneyCell({ id, value, onChange, label }: { id: string; value: string; onChange: (value: string) => void; label: string }) {
  return (
    <div className="w-32 shrink-0" aria-hidden>
      <MoneyClearInput id={id} aria-label={label} value={value} onChange={onChange} allowNegative={false} className="h-12 text-right" />
    </div>
  );
}

function numberFrom(raw: string): number | null {
  const value = parseMoneyInput(raw, { allowExpressions: false, allowNegative: false });
  return value == null ? null : Math.round(value * 100) / 100;
}

function roundSum(values: Array<number | null>): number {
  const sum = values.reduce<number>((acc, v) => acc + (v ?? 0), 0);
  return Math.round(sum * 100) / 100;
}
