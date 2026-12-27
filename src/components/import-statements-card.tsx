"use client";

import { useMemo } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import {
  IconAlertTriangle,
  IconCheck,
  IconChevronDown,
  IconFileText,
  IconFileUpload,
  IconListCheck,
  IconLoader2,
  IconX,
} from "@tabler/icons-react";
import type { StatementPreview } from "@/lib/statement-preview";
import type { ManualImportResult } from "@/components/import-column-mapping";
import { reconcileBatchPreviews } from "@/lib/statement-batch";
import { PdfPasswordForm } from "@/components/pdf-password-form";
import { useAccountTypeLabels } from "@/app/settings/account-edit-dialogs";
import { formatEur } from "@/lib/format";
import { ClearChip } from "@/components/clear/chip";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { cn } from "@/lib/utils";

// The batch statement review: several PDF/XLSX statements picked at once, read one
// by one, reviewed in one list (account, period, new vs already-recorded counts, and
// any problem) and confirmed together. The server re-runs everything and processes
// the files oldest first, so a deferred purchase repeated across monthly statements
// is written once; a file that fails never stops the others.

export type BatchStatementStatus =
  | "queued"
  | "reading"
  | "matching"
  | "ready"
  | "needsPassword"
  | "wrongPassword"
  | "problem"
  | "importing"
  | "done"
  | "failed";

export interface BatchStatementItem {
  key: string;
  file: File;
  status: BatchStatementStatus;
  preview: StatementPreview | null;
  bankId: number | null;
  /** Error code from the preview or confirm call. */
  error?: string;
  /** The confirm outcome, once the file was processed. */
  result?: ManualImportResult;
}

export interface BatchPasswordPrompt {
  wrong: boolean;
  busy: boolean;
  fileName: string | null;
}

interface Props {
  items: BatchStatementItem[];
  password: BatchPasswordPrompt | null;
  variant: "page" | "panel";
  onRemove: (key: string) => void;
  onPickAccount: (key: string, bankId: number) => void;
  onRetryPassword: () => void;
  onSubmitPassword: (password: string) => void;
  onCancelPassword: () => void;
  onConfirm: () => void;
  onReset: () => void;
}

const SELECT_CLASS =
  "h-11 w-full cursor-pointer appearance-none rounded-clear-row border-[1.5px] border-transparent bg-clear-card pr-10 pl-4 font-clear text-[15px] font-semibold text-clear-ink outline-none focus:border-clear-ink disabled:cursor-default disabled:opacity-70";

const ERROR_KEYS = [
  "noFile",
  "emptyFile",
  "noRows",
  "parseFailed",
  "expired",
  "pdfUnrecognised",
  "pdfNoText",
  "xlsxUnrecognised",
  "fileTooLarge",
  "noAccount",
  "generic",
] as const;

const BUSY_STATUSES: BatchStatementStatus[] = ["queued", "reading", "matching", "importing", "needsPassword", "wrongPassword"];
const FINISHED_STATUSES: BatchStatementStatus[] = ["done", "failed", "problem"];

export function ImportStatementsCard({
  items,
  password,
  variant,
  onRemove,
  onPickAccount,
  onRetryPassword,
  onSubmitPassword,
  onCancelPassword,
  onConfirm,
  onReset,
}: Props) {
  const t = useTranslations("importPage.batch");
  const tErrors = useTranslations("importPage.errors");
  const tStatement = useTranslations("importPage.statement");
  const tDone = useTranslations("importPage.done");
  const tPassword = useTranslations("pdfPassword");
  const typeLabels = useAccountTypeLabels();
  const locale = useLocale();

  const dateFmt = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" });
  const shortFmt = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" });
  const asDate = (iso: string) => new Date(`${iso}T12:00:00`);
  const short = (iso: string) => {
    const d = asDate(iso);
    return Number.isNaN(d.getTime()) ? iso : shortFmt.format(d);
  };
  const long = (iso: string) => {
    const d = asDate(iso);
    return Number.isNaN(d.getTime()) ? iso : dateFmt.format(d);
  };
  const periodText = (preview: StatementPreview) => {
    const from = preview.periodFrom ?? preview.from;
    const to = preview.cutDate ?? preview.to;
    if (!from && !to) return null;
    if (from && to) {
      if (from === to) return long(from);
      return `${from.slice(0, 4) === to.slice(0, 4) ? short(from) : long(from)} – ${long(to)}`;
    }
    return long((to ?? from)!);
  };

  const counts = useMemo(() => {
    const entries = items
      .filter((item): item is BatchStatementItem & { preview: StatementPreview } => item.preview != null)
      .map((item) => ({ key: item.key, preview: item.preview }));
    return reconcileBatchPreviews(entries);
  }, [items]);

  const importing = items.some((item) => item.status === "importing");
  const readingNow = items.some((item) => item.status === "queued" || item.status === "reading");
  const readDone = items.filter((item) => item.status !== "queued" && item.status !== "reading").length;
  const readyItems = items.filter((item) => item.status === "ready" && item.preview != null && item.bankId != null);
  const totalNew = readyItems.reduce((sum, item) => sum + (counts.get(item.key)?.newCount ?? 0), 0);
  const hasUnassigned = items.some((item) => item.status === "ready" && item.bankId == null);
  const blocked = items.some((item) => BUSY_STATUSES.includes(item.status)) || hasUnassigned;
  const canConfirm = readyItems.length > 0 && !blocked && !importing;
  const finished =
    items.length > 0 &&
    items.some((item) => item.status === "done" || item.status === "failed") &&
    items.every((item) => FINISHED_STATUSES.includes(item.status));
  const removeDisabled = busyOrImporting(items, password);
  const importedTotal = items.reduce((sum, item) => sum + (item.status === "done" ? item.result?.imported ?? 0 : 0), 0);
  const uncategorised = items.reduce(
    (sum, item) =>
      sum + (item.status === "done" && item.result ? Math.max(0, item.result.imported - item.result.autoCategorised) : 0),
    0,
  );
  const failedCount = items.filter((item) => item.status === "failed" || item.status === "problem").length;

  const problemText = (code: string | undefined) => {
    if (code === "csvAlone") return t("problems.csvAlone");
    const known = ERROR_KEYS.find((key) => key === code);
    return known ? tErrors(known) : tErrors("generic");
  };

  const toText = (value: number | undefined) => formatEur(value ?? 0);
  const warningText = (warning: StatementPreview["warnings"][number]) => {
    switch (warning.code) {
      case "creditsMismatch":
        return tStatement("warnings.creditsMismatch", { expected: toText(warning.expected), actual: toText(warning.actual) });
      case "debitsMismatch":
        return tStatement("warnings.debitsMismatch", { expected: toText(warning.expected), actual: toText(warning.actual) });
      case "closingMismatch":
        return tStatement("warnings.closingMismatch", { expected: toText(warning.expected), actual: toText(warning.actual) });
      case "runningBalanceMismatch":
        return tStatement("warnings.runningBalanceMismatch", {
          date: warning.date ? short(warning.date) : "",
          expected: toText(warning.expected),
          actual: toText(warning.actual),
        });
      case "summaryMissing":
        return tStatement("warnings.summaryMissing", {
          fields: (warning.missing ?? []).map((field) => tStatement(`summaryFields.${field}`)).join(", "),
        });
      case "unparsedRow":
        return tStatement("warnings.unparsedRow", {
          date: warning.date ? short(warning.date) : "—",
          text: warning.rawText ?? "",
        });
    }
  };

  const heading = finished ? tDone("title", { count: importedTotal }) : t("title");
  const subtitle = finished
    ? t("finishedMeta", { files: items.length })
    : readingNow
      ? t("progress", { done: readDone, total: items.length })
      : t("subtitle");

  return (
    <section
      aria-label={t("title")}
      className={cn("flex min-w-0 flex-col gap-5 font-clear text-clear-ink", variant === "page" && "rounded-clear-card bg-clear-card p-5 lg:p-6")}
    >
      <div className="flex flex-wrap items-center gap-3.5 rounded-clear-tile bg-clear-tile px-4 py-3.5">
        <span aria-hidden className="inline-flex size-11 shrink-0 items-center justify-center rounded-clear-icon bg-clear-card [&_svg]:size-5">
          {finished ? <IconCheck stroke={2.2} /> : <IconFileText stroke={1.9} />}
        </span>
        <span className="flex min-w-0 flex-[1_1_240px] flex-col gap-1">
          <span className="min-w-0 break-words text-[15px] font-bold">{heading}</span>
          <span className="text-[13px] text-clear-ink-2" aria-live="polite">{subtitle}</span>
        </span>
      </div>

      {finished && failedCount > 0 && (
        <div role="alert" className="flex items-start gap-3 rounded-clear-tile bg-clear-rose p-4 text-clear-rose-ink">
          <IconAlertTriangle className="mt-0.5 size-[18px] shrink-0" stroke={2.2} aria-hidden />
          <span className="min-w-0 text-sm font-semibold">{t("someFailed", { count: failedCount })}</span>
        </div>
      )}

      {password && (
        <PdfPasswordForm
          fileName={password.fileName ?? ""}
          wrong={password.wrong}
          busy={password.busy}
          className="rounded-clear-tile bg-clear-tile p-4"
          labels={{
            title: t("password.title"),
            body: t("password.body"),
            label: tPassword("label"),
            show: tPassword("show"),
            hide: tPassword("hide"),
            submit: tPassword("submit"),
            submitting: tPassword("submitting"),
            cancel: tPassword("cancel"),
            wrong: tPassword("wrong"),
          }}
          onSubmit={onSubmitPassword}
          onCancel={onCancelPassword}
        />
      )}

      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {items.map((item) => {
          const preview = item.preview;
          const count = counts.get(item.key);
          const matched = preview != null && preview.matching === "done" && item.bankId != null;
          const cardOrAccount = preview?.cardDigits
            ? tStatement("card", { digits: preview.cardDigits })
            : preview?.savingsStatement && preview.accountNumber
              ? tStatement("savings.account", { digits: preview.accountNumber.slice(-4) })
              : null;
          const period = preview ? periodText(preview) : null;
          const meta = [cardOrAccount, period].filter(Boolean).join(" · ");
          const editable = item.status === "ready" && preview != null && !importing && !readingNow && !password?.busy;
          const selectedAccount = preview?.accounts.find((account) => account.id === item.bankId) ?? null;
          return (
            <li key={item.key} className="flex min-w-0 flex-col gap-3 rounded-clear-tile bg-clear-tile p-3.5">
              <div className="flex min-w-0 items-start gap-3">
                <span aria-hidden className="inline-flex size-10 shrink-0 items-center justify-center rounded-clear-icon bg-clear-card text-clear-ink-2 [&_svg]:size-[18px]">
                  <IconFileText stroke={1.9} />
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="min-w-0 break-words text-sm font-bold">{item.file.name}</span>
                    {item.status === "queued" && <ClearChip tone="stone" className="h-6 px-2 text-xs">{t("status.queued")}</ClearChip>}
                    {(item.status === "reading" || item.status === "matching") && (
                      <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-clear-ink-2" aria-live="polite">
                        <IconLoader2 className="size-4 shrink-0 animate-spin" stroke={1.9} aria-hidden />
                        {item.status === "reading" ? t("status.reading") : tStatement("matching")}
                      </span>
                    )}
                    {item.status === "needsPassword" && <ClearChip tone="butter" className="h-6 px-2 text-xs">{t("status.needsPassword")}</ClearChip>}
                    {item.status === "wrongPassword" && <ClearChip tone="rose" className="h-6 px-2 text-xs">{t("status.wrongPassword")}</ClearChip>}
                    {item.status === "problem" && <ClearChip tone="rose" className="h-6 px-2 text-xs">{t("status.problem")}</ClearChip>}
                    {item.status === "importing" && (
                      <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-clear-ink-2" aria-live="polite">
                        <IconLoader2 className="size-4 shrink-0 animate-spin" stroke={1.9} aria-hidden />
                        {t("status.importing")}
                      </span>
                    )}
                    {item.status === "failed" && <ClearChip tone="rose" className="h-6 px-2 text-xs">{t("status.failed")}</ClearChip>}
                  </div>
                  {meta && <span className="text-[13px] text-clear-ink-2">{meta}</span>}
                </div>
                <button
                  type="button"
                  onClick={() => onRemove(item.key)}
                  disabled={removeDisabled}
                  aria-label={t("removeFile", { file: item.file.name })}
                  className="inline-flex size-9 shrink-0 items-center justify-center rounded-full text-clear-ink-2 transition-colors hover:bg-clear-card hover:text-clear-ink disabled:cursor-default disabled:opacity-40"
                >
                  <IconX size={17} stroke={2.2} aria-hidden />
                </button>
              </div>

              {item.status === "ready" && preview && (
                <div className="flex min-w-0 flex-col gap-2.5">
                  <label className="flex min-w-0 flex-col gap-1">
                    <span className="text-xs font-bold text-clear-ink-2">{t("accountLabel")}</span>
                    <span className="relative block">
                      <select
                        value={item.bankId != null ? String(item.bankId) : ""}
                        onChange={(e) => {
                          const id = Number(e.target.value);
                          if (Number.isInteger(id) && id > 0) onPickAccount(item.key, id);
                        }}
                        disabled={!editable}
                        className={SELECT_CLASS}
                      >
                        <option value="">{t("accountPlaceholder")}</option>
                        {preview.accounts.map((account) => (
                          <option key={account.id} value={String(account.id)}>
                            {account.label}
                          </option>
                        ))}
                      </select>
                      <IconChevronDown className="pointer-events-none absolute top-1/2 right-3.5 size-4 -translate-y-1/2 text-clear-muted" stroke={2.2} aria-hidden />
                    </span>
                    {selectedAccount && (
                      <span className="text-xs text-clear-muted">{typeLabels.bankType(selectedAccount.cardType)}</span>
                    )}
                  </label>
                  {matched && count && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <ClearChip tone={count.newCount > 0 ? "mint" : "butter"} className="h-6 px-2 text-xs">
                        {t("counts.new", { count: count.newCount })}
                      </ClearChip>
                      <ClearChip tone="butter" className="h-6 px-2 text-xs">
                        {t("counts.matched", { count: count.matchedCount })}
                      </ClearChip>
                      {count.repeatedCount > 0 && (
                        <ClearChip tone="stone" className="h-6 px-2 text-xs">
                          {t("counts.repeated", { count: count.repeatedCount })}
                        </ClearChip>
                      )}
                    </div>
                  )}
                  {!matched && (
                    <p className="m-0 text-[13px] font-semibold text-clear-ember-text">{t("pickAccount")}</p>
                  )}
                  {matched && preview.warnings.length > 0 && (
                    <div role="alert" className="flex items-start gap-3 rounded-clear-row bg-clear-rose p-3 text-clear-rose-ink">
                      <IconAlertTriangle className="mt-0.5 size-[18px] shrink-0" stroke={2.2} aria-hidden />
                      <div className="flex min-w-0 flex-col gap-1">
                        <span className="text-[13px] font-extrabold">{tStatement("warnings.title")}</span>
                        <ul className="m-0 flex list-disc flex-col gap-0.5 pl-4 text-[13px] font-semibold">
                          {preview.warnings.map((warning, index) => (
                            <li key={`${warning.code}-${warning.rowIndex ?? index}`} className="break-words">{warningText(warning)}</li>
                          ))}
                        </ul>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {(item.status === "needsPassword" || item.status === "wrongPassword") && !password && (
                <button type="button" onClick={onRetryPassword} className={cn(clearButtonVariants({ variant: "ghost", size: "sm" }), "self-start")}>
                  {t("retryPassword")}
                </button>
              )}

              {(item.status === "problem" || item.status === "failed") && (
                <div role="alert" className="flex items-start gap-2.5 rounded-clear-row bg-clear-rose px-3 py-2.5 text-[13px] font-semibold text-clear-rose-ink">
                  <IconAlertTriangle className="mt-0.5 size-4 shrink-0" stroke={2.2} aria-hidden />
                  <span className="min-w-0 break-words">{problemText(item.error)}</span>
                </div>
              )}

              {item.status === "done" && item.result && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <ClearChip tone={item.result.imported > 0 ? "mint" : "butter"} className="h-6 px-2 text-xs">
                    {t("result.imported", { count: item.result.imported })}
                  </ClearChip>
                  {item.result.skipped > 0 && (
                    <ClearChip tone="sky" className="h-6 px-2 text-xs">{t("result.skipped", { count: item.result.skipped })}</ClearChip>
                  )}
                  {item.result.locked > 0 && (
                    <ClearChip tone="butter" className="h-6 px-2 text-xs">{t("result.locked", { count: item.result.locked })}</ClearChip>
                  )}
                  {item.result.invalidDates > 0 && (
                    <ClearChip tone="rose" className="h-6 px-2 text-xs">{t("result.invalidDates", { count: item.result.invalidDates })}</ClearChip>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>

      {finished ? (
        <div className="flex flex-wrap items-center justify-end gap-2.5 pt-1">
          <button type="button" onClick={onReset} className={clearButtonVariants({ variant: "secondary" })}>
            {t("importAnother")}
          </button>
          {uncategorised > 0 ? (
            <Link href="/transactions/needs-review" className={clearButtonVariants()}>
              <IconListCheck aria-hidden />
              {tDone("review", { count: uncategorised })}
            </Link>
          ) : importedTotal > 0 ? (
            <Link href="/transactions" className={clearButtonVariants()}>
              {tDone("openActivity")}
            </Link>
          ) : null}
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-end gap-2.5 pt-1">
          <button type="button" onClick={onReset} disabled={importing} className={clearButtonVariants({ variant: "secondary" })}>
            {t("cancel")}
          </button>
          <button type="button" onClick={onConfirm} disabled={!canConfirm} className={clearButtonVariants()}>
            {importing ? <IconLoader2 className="animate-spin" aria-hidden /> : <IconFileUpload aria-hidden />}
            {importing ? t("confirming") : t("confirm", { count: totalNew })}
          </button>
        </div>
      )}
    </section>
  );
}

function busyOrImporting(items: BatchStatementItem[], password: BatchPasswordPrompt | null): boolean {
  return (
    password?.busy === true ||
    items.some((item) => item.status === "queued" || item.status === "reading" || item.status === "importing")
  );
}
