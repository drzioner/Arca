"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import {
  IconAlertTriangle,
  IconBuildingBank,
  IconCheck,
  IconChevronDown,
  IconCreditCard,
  IconFileUpload,
  IconInfoCircle,
  IconLoader2,
} from "@tabler/icons-react";
import type { StatementPreview } from "@/lib/statement-preview";
import { useAccountTypeLabels } from "@/app/settings/account-edit-dialogs";
import { formatEur } from "@/lib/format";
import { AnchoredTip } from "@/components/anchored-tip";
import { Amount } from "@/components/clear/amount";
import { ClearChip } from "@/components/clear/chip";
import { ClearField } from "@/components/clear/field";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { TONE_FILL, type ClearTone } from "@/components/clear/tones";
import { cn } from "@/lib/utils";

// The statement's Check step (card PDF or savings XLSX): a review screen before
// anything is written.
// "Already recorded" rows are matched one-to-one against the chosen account's
// transactions (same amount, date within 2 days) and are never touched; "new" rows are
// what confirming adds; the last group lists what that account already has inside the
// statement's period that the statement doesn't show. Nothing is written until the
// user confirms, and the confirm re-runs the whole classification server-side.

type StatementRow = StatementPreview["rows"][number];

interface Props {
  preview: StatementPreview;
  fileName: string;
  importing: boolean;
  matching: boolean;
  variant: "page" | "panel";
  /** The user picked the account: re-run matching against it. */
  onPickAccount: (bankId: number) => void;
  onCancel: () => void;
  /** Confirm: only the "new" rows are written, nothing else. */
  onConfirm: (bankId: number, lastFourOrPhone?: string) => void;
}

const COLUMNS = "grid grid-cols-[104px_minmax(200px,2fr)_110px_minmax(150px,1fr)] items-center gap-3 px-3.5";

/** Same native-select treatment as the rule dialog's account field. */
const SELECT_CLASS =
  "h-12 w-full cursor-pointer appearance-none rounded-clear-row border-[1.5px] border-transparent bg-clear-tile pr-10 pl-4 font-clear text-[15px] font-semibold text-clear-ink outline-none focus:border-clear-ink";

export function ImportStatementCard({ preview, fileName, importing, matching, variant, onPickAccount, onCancel, onConfirm }: Props) {
  const t = useTranslations("importPage.statement");
  const typeLabels = useAccountTypeLabels();
  const locale = useLocale();
  const [bankId, setBankId] = useState<string>(() => (preview.suggestedBankId != null ? String(preview.suggestedBankId) : ""));
  const [phoneInput, setPhoneInput] = useState<string>(() =>
    preview.statementFormat === "nequi" && preview.accountNumber ? preview.accountNumber.replace(/\D/g, "").slice(0, 15) : "",
  );
  const isSavings = preview.savingsStatement === true;
  const isNequi = preview.statementFormat === "nequi";
  const selectedAccount = preview.accounts.find((account) => String(account.id) === bankId) ?? null;
  const numberMismatch = isNequi && selectedAccount?.numberMismatch === true;
  const askPhone = isNequi && selectedAccount != null && selectedAccount.hasMatchNames === false && !numberMismatch;

  const dateFmt = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" });
  const shortFmt = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" });
  const short = (iso: string) => {
    const d = new Date(`${iso}T12:00:00`);
    return Number.isNaN(d.getTime()) ? iso : shortFmt.format(d);
  };

  const matched = preview.rows.filter((row) => row.status === "matched");
  const fresh = preview.rows.filter((row) => row.status === "new");

  const meta = [
    t("source", { rows: preview.total }),
    preview.cardDigits
      ? t("card", { digits: preview.cardDigits })
      : isSavings && preview.accountNumber
        ? t("savings.account", { digits: preview.accountNumber.slice(-4) })
        : null,
    preview.from && preview.to
      ? preview.from === preview.to
        ? dateFmt.format(new Date(`${preview.from}T12:00:00`))
        : `${short(preview.from)} – ${short(preview.to)}`
      : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const toText = (value: number | undefined) => formatEur(value ?? 0);
  const warningText = (warning: StatementPreview["warnings"][number]) => {
    switch (warning.code) {
      case "creditsMismatch":
        return t("warnings.creditsMismatch", { expected: toText(warning.expected), actual: toText(warning.actual) });
      case "debitsMismatch":
        return t("warnings.debitsMismatch", { expected: toText(warning.expected), actual: toText(warning.actual) });
      case "closingMismatch":
        return t("warnings.closingMismatch", { expected: toText(warning.expected), actual: toText(warning.actual) });
      case "runningBalanceMismatch":
        return t("warnings.runningBalanceMismatch", {
          date: warning.date ? short(warning.date) : "",
          expected: toText(warning.expected),
          actual: toText(warning.actual),
        });
      case "summaryMissing":
        return t("warnings.summaryMissing", {
          fields: (warning.missing ?? []).map((field) => t(`summaryFields.${field}`)).join(", "),
        });
      case "unparsedRow":
        return t("warnings.unparsedRow", {
          date: warning.date ? short(warning.date) : "—",
          text: warning.rawText ?? "",
        });
    }
  };

  function pick(value: string) {
    setBankId(value);
    const id = Number(value);
    if (Number.isInteger(id) && id > 0) onPickAccount(id);
  }

  return (
    <section
      aria-label={isSavings ? t("savings.label") : t("label")}
      className={cn("flex min-w-0 flex-col gap-5 font-clear text-clear-ink", variant === "page" && "rounded-clear-card bg-clear-card p-5 lg:p-6")}
    >
      <div className="flex flex-wrap items-center gap-3.5 rounded-clear-tile bg-clear-tile px-4 py-3.5">
        <span aria-hidden className="inline-flex size-11 shrink-0 items-center justify-center rounded-clear-icon bg-clear-card [&_svg]:size-5">
          {isSavings ? <IconBuildingBank stroke={1.9} /> : <IconCreditCard stroke={1.9} />}
        </span>
        <span className="flex min-w-0 flex-[1_1_240px] flex-col gap-1">
          <span className="flex flex-wrap items-center gap-2.5">
            <span className="min-w-0 truncate text-[15px] font-bold">{fileName}</span>
            <ClearChip tone="mint" icon={<IconCheck stroke={3} aria-hidden />}>
              {isNequi ? t("nequi.recognised") : isSavings ? t("savings.recognised") : t("recognised")}
            </ClearChip>
          </span>
          <span className="text-[13px] text-clear-ink-2">{meta}</span>
        </span>
      </div>

      {preview.warnings.length > 0 && (
        <div role="alert" className="flex items-start gap-3 rounded-clear-tile bg-clear-rose p-4 text-clear-rose-ink">
          <IconAlertTriangle className="mt-0.5 size-[18px] shrink-0" stroke={2.2} aria-hidden />
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-[15px] font-extrabold">{t("warnings.title")}</span>
            <ul className="m-0 flex list-disc flex-col gap-0.5 pl-4 text-[13px] font-semibold">
              {preview.warnings.map((warning, index) => (
                <li key={`${warning.code}-${warning.rowIndex ?? index}`}>{warningText(warning)}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      <ClearField
        label={isSavings ? t("savings.accountLabel") : t("accountLabel")}
        htmlFor="import-statement-account"
        hint={bankId ? t("accountHint") : t("pickFirst")}
      >
        <div className="relative">
          <select id="import-statement-account" value={bankId} onChange={(e) => pick(e.target.value)} className={SELECT_CLASS}>
            <option value="">{t("accountPlaceholder")}</option>
            {preview.accounts.map((account) => (
              <option key={account.id} value={String(account.id)}>
                {account.label} · {typeLabels.bankType(account.cardType)}
              </option>
            ))}
          </select>
          <IconChevronDown className="pointer-events-none absolute top-1/2 right-3.5 size-4 -translate-y-1/2 text-clear-muted" stroke={2.2} aria-hidden />
        </div>
      </ClearField>

      {numberMismatch && (
        <div role="alert" className="flex items-start gap-3 rounded-clear-tile bg-clear-butter p-4 text-clear-butter-ink">
          <IconAlertTriangle className="mt-0.5 size-[18px] shrink-0" stroke={2.2} aria-hidden />
          <p className="m-0 text-[13px] font-semibold leading-[1.45]">
            {t("nequi.numberMismatch", { digits: (preview.accountNumber ?? "").slice(-4) })}
          </p>
        </div>
      )}

      {askPhone && (
        <ClearField
          label={t("nequi.lastFourLabel")}
          htmlFor="import-nequi-phone"
          hint={t("nequi.lastFourHint")}
        >
          <input
            id="import-nequi-phone"
            type="tel"
            inputMode="numeric"
            autoComplete="off"
            maxLength={15}
            placeholder="3000000000"
            value={phoneInput}
            onChange={(e) => setPhoneInput(e.target.value.replace(/\D/g, "").slice(0, 15))}
            className="h-12 w-full rounded-clear-row border-[1.5px] border-transparent bg-clear-tile px-4 font-clear text-[15px] font-semibold tracking-wider text-clear-ink tabular-nums outline-none focus:border-clear-ink sm:w-56"
          />
        </ClearField>
      )}

      {matching ? (
        <div className="flex items-center gap-2 text-sm text-clear-muted" aria-live="polite">
          <IconLoader2 className="size-4 shrink-0 animate-spin" stroke={1.9} aria-hidden />
          {t("matching")}
        </div>
      ) : (
        <>
          <StatementGroup title={t("groups.matched")} meta={t("matchedMeta", { count: matched.length })} rows={matched} short={short} t={t} />
          <StatementGroup title={t("groups.new")} meta={t("newMeta", { count: fresh.length })} rows={fresh} short={short} t={t} />
          {preview.otherRecorded.length > 0 && (
            <div className="flex flex-col gap-2.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="m-0 text-[15px] font-bold">{t("groups.other")}</h3>
                <span className="text-[13px] text-clear-muted">{t("otherMeta", { count: preview.otherRecorded.length })}</span>
              </div>
              <ul className="m-0 flex list-none flex-col rounded-clear-row bg-clear-tile p-1">
                {preview.otherRecorded.map((row) => (
                  <li key={row.id} className="flex min-h-11 items-center gap-3 rounded-clear-row px-3 py-1.5 text-sm">
                    <span className="shrink-0 text-clear-ink-2 tabular-nums">{short(row.date)}</span>
                    <span className="min-w-0 flex-1 truncate text-clear-ink-2" title={row.description}>
                      {row.description || t("noDescription")}
                    </span>
                    <Amount value={row.amount} sign="always" splitCents={false} className="text-sm" />
                  </li>
                ))}
              </ul>
              <p className="m-0 text-[13px] text-clear-muted">{t("otherBody")}</p>
            </div>
          )}
        </>
      )}

      <div data-tip-anchor="importCheck" className="grid gap-2.5 sm:grid-cols-[repeat(auto-fit,minmax(240px,1fr))]">
        <Notice tone="butter" icon={<IconCheck stroke={2.8} />} title={t("matchedTitle", { count: matched.length })} body={t("matchedBody")} />
        <Notice tone="mint" icon={<IconFileUpload stroke={2.2} />} title={t("newTitle", { count: fresh.length })} body={t("newBody")} />
        {preview.otherRecorded.length > 0 && (
          <Notice tone="stone" icon={<IconInfoCircle stroke={2.2} />} title={t("otherTitle", { count: preview.otherRecorded.length })} body={t("otherBody")} />
        )}
      </div>
      <AnchoredTip id="importCheck" anchor="importCheck" />

      <div className="flex flex-wrap items-center justify-end gap-2.5 pt-1">
        <button type="button" onClick={onCancel} disabled={importing} className={clearButtonVariants({ variant: "secondary" })}>
          {t("cancel")}
        </button>
        <button
          type="button"
          onClick={() => onConfirm(Number(bankId), askPhone && phoneInput.length >= 4 ? phoneInput : undefined)}
          disabled={importing || matching || !bankId || fresh.length === 0}
          className={clearButtonVariants()}
        >
          {importing ? <IconLoader2 className="animate-spin" aria-hidden /> : <IconFileUpload aria-hidden />}
          {importing ? t("importing") : fresh.length > 0 ? t("confirm", { count: fresh.length }) : t("confirmNone")}
        </button>
      </div>
    </section>
  );
}

function StatementGroup({
  title,
  meta,
  rows,
  short,
  t,
}: {
  title: string;
  meta: string;
  rows: StatementRow[];
  short: (iso: string) => string;
  t: ReturnType<typeof useTranslations<"importPage.statement">>;
}) {
  if (rows.length === 0) return null;
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="m-0 text-[15px] font-bold">{title}</h3>
        <span className="text-[13px] text-clear-muted">{meta}</span>
      </div>
      <div className="-mx-1 overflow-x-auto px-1">
        <div role="table" className="flex min-w-[560px] flex-col">
          <div role="row" className={cn(COLUMNS, "h-9 rounded-clear-row bg-clear-tile text-xs font-bold text-clear-ink-2")}>
            <span role="columnheader">{t("columns.date")}</span>
            <span role="columnheader">{t("columns.description")}</span>
            <span role="columnheader" className="text-right">{t("columns.amount")}</span>
            <span role="columnheader">{t("columns.result")}</span>
          </div>
          {rows.map((row) => (
            <div key={row.index} role="row" className={cn(COLUMNS, "min-h-[52px] border-b border-clear-line text-sm last:border-b-0")}>
              <span role="cell" className="whitespace-nowrap text-clear-ink-2 tabular-nums">{short(row.date)}</span>
              <span role="cell" className="flex min-w-0 flex-col gap-0.5">
                <span className="truncate font-bold" title={row.name}>{row.name}</span>
                {row.notes && <span className="truncate text-xs text-clear-muted">{row.notes}</span>}
                {row.status === "matched" && row.matchedDate && (
                  <span className="truncate text-xs text-clear-muted">{t("matchedTo", { date: short(row.matchedDate) })}</span>
                )}
              </span>
              <span role="cell" className="text-right">
                <Amount value={row.amount} sign="always" splitCents={false} className={cn("text-sm", row.amount > 0 && "text-clear-positive")} />
              </span>
              <span role="cell">
                <ClearChip
                  tone={row.status === "matched" || row.needsConfirmation ? "butter" : "mint"}
                  className="h-[26px] px-2.5 text-xs"
                >
                  {row.needsConfirmation ? t("status.toConfirm") : t(`status.${row.status}`)}
                </ClearChip>
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** A pastel notice tile: round white icon, bold line, one line of detail. */
function Notice({ tone, icon, title, body }: { tone: ClearTone; icon: React.ReactNode; title: string; body: string }) {
  return (
    <div className={cn("flex items-start gap-3 rounded-clear-tile p-4", TONE_FILL[tone])}>
      <span aria-hidden className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-clear-card [&_svg]:size-4">
        {icon}
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-[15px] font-extrabold">{title}</span>
        <span className="text-[13px] opacity-80">{body}</span>
      </span>
    </div>
  );
}
