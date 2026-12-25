"use client";

import { useId, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { IconAlertTriangle, IconCheck, IconMail } from "@tabler/icons-react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { ClearDialogFooter, ClearDialogHeader } from "@/components/clear/dialog-chrome";
import { ClearField, ClearInput } from "@/components/clear/field";
import { Segmented } from "@/components/clear/segmented";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { formatEur } from "@/lib/format";
import { cn } from "@/lib/utils";
import { MoneyText } from "@/components/clear/money";
import { MoneyClearInput } from "@/components/clear/money-input";
import { parseMoneyInput } from "@/lib/money-input";
import type { AccountOption } from "./add-transaction-client";

// What the server answered (POST /api/transactions/parse-alert), already shaped for the
// form: every field is a suggestion the user confirms — nothing is saved from here.
/** The account number the alert named, when exactly one own account matches it. */
export interface CapturedAlert {
  direction: "income" | "expense" | null;
  amount: number | null;
  date: string | null;
  name: string | null;
  accountId: string | null;
  categoryId: number | null;
  categoryName: string | null;
  /** A stored transaction already has this amount, date and direction. */
  duplicate: boolean;
}

type ParsedAlertResponse = CapturedAlert & { parsed: boolean };

// Captures a bank e-mail alert on the add-transaction screen: a screenshot of it (read
// by tesseract.js on the server — no cloud, no AI server needed) or its pasted text.
// The result is shown for review, every field editable, and "Use these details" only
// pre-fills the form; the save is the form's own. Same rhythm as the receipt scan.
export function AlertCaptureDialog({
  open,
  onOpenChange,
  onApply,
  accounts,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onApply: (fields: CapturedAlert) => void;
  accounts: AccountOption[];
}) {
  const t = useTranslations("transactions.alert");
  const ids = useId();
  const [status, setStatus] = useState<"idle" | "parsing" | "review" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CapturedAlert | null>(null);
  const [text, setText] = useState("");
  // Typed as text so a half-typed "12," survives; parsed when applied.
  const [amountText, setAmountText] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  function reset() {
    setStatus("idle");
    setError(null);
    setResult(null);
    setText("");
    setAmountText("");
  }

  function handleOpenChange(v: boolean) {
    if (!v) reset();
    onOpenChange(v);
  }

  async function send(body: FormData) {
    setStatus("parsing");
    setError(null);
    try {
      const res = await fetch("/api/transactions/parse-alert", { method: "POST", body });
      const data = await res.json();
      if (!res.ok) {
        const code = typeof data.error === "string" ? data.error : "";
        setError(t.has(`errors.${code}`) ? t(`errors.${code}`) : t("error"));
        setStatus("error");
        return;
      }
      const parsed = data as ParsedAlertResponse;
      if (!parsed.parsed && parsed.direction == null) {
        setError(t("unreadable"));
        setStatus("error");
        return;
      }
      setResult(parsed);
      setAmountText(parsed.amount != null ? String(parsed.amount).replace(".", ",") : "");
      setStatus("review");
    } catch {
      setError(t("error"));
      setStatus("error");
    }
  }

  function scan(file: File) {
    const fd = new FormData();
    fd.append("file", file);
    void send(fd);
  }

  function readText() {
    if (!text.trim()) return;
    const fd = new FormData();
    fd.append("text", text);
    void send(fd);
  }

  function apply() {
    if (!result) return;
    const amount = parseMoneyInput(amountText, { allowExpressions: false, allowNegative: false });
    onApply({
      direction: result.direction,
      amount: amount != null && amount > 0 ? amount : null,
      date: result.date,
      name: result.name,
      accountId: result.accountId,
      categoryId: result.categoryId,
      categoryName: result.categoryName,
      duplicate: result.duplicate,
    });
    handleOpenChange(false);
  }

  const account = accounts.find((a) => a.accountNumber === result?.accountId);

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        hideHeaderRow
        title={t("title")}
        className="gap-5 pt-7 font-clear text-clear-ink"
        footer={
          status === "review" ? (
            <ClearDialogFooter>
              <button type="button" onClick={reset} className={clearButtonVariants({ variant: "secondary" })}>
                {t("another")}
              </button>
              <button type="submit" form={`${ids}-form`} className={clearButtonVariants()}>
                {t("apply")}
              </button>
            </ClearDialogFooter>
          ) : undefined
        }
      >
        <ClearDialogHeader title={t("title")} subtitle={t("subtitle")} onClose={() => handleOpenChange(false)} closeLabel={t("close")} />

        <input
          ref={inputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          capture="environment"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) scan(file);
          }}
        />

        {status === "idle" && (
          <div className="flex flex-col gap-3">
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              className="flex w-full cursor-pointer flex-col items-center justify-center gap-3 rounded-clear-tile border-2 border-dashed border-clear-line p-8 text-center transition-colors hover:bg-clear-tile"
            >
              <span aria-hidden className="inline-flex size-14 items-center justify-center rounded-full bg-clear-tile text-clear-ink">
                <IconMail className="size-6" stroke={1.9} />
              </span>
              <span className="flex flex-col gap-1">
                <span className="text-[15px] font-bold">{t("pick")}</span>
                <span className="text-[13px] text-clear-muted">{t("local")}</span>
              </span>
            </button>
            <div className="relative text-center text-[12px] text-clear-placeholder">
              <span className="bg-clear-card px-2">{t("or")}</span>
              <span aria-hidden className="absolute top-1/2 left-0 -z-10 h-px w-full bg-clear-line" />
            </div>
            <ClearField label={t("paste")} htmlFor={`${ids}-text`}>
              <textarea
                id={`${ids}-text`}
                rows={4}
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={t("pastePlaceholder")}
                className="w-full resize-none rounded-clear-row border-[1.5px] border-transparent bg-clear-tile px-4 py-3 font-clear text-[15px] text-clear-ink outline-none transition-colors placeholder:text-clear-placeholder focus:border-clear-ink"
              />
            </ClearField>
            <button type="button" onClick={readText} disabled={!text.trim()} className={cn(clearButtonVariants(), "w-full")}>
              {t("read")}
            </button>
          </div>
        )}

        {status === "parsing" && (
          <div role="status" className="flex flex-col items-center justify-center gap-3 rounded-clear-tile bg-clear-tile p-8 text-center">
            <IconMail className="size-8 animate-pulse text-clear-ink" stroke={1.9} aria-hidden />
            <span className="text-[15px] font-bold">{t("reading")}</span>
            <span className="text-[13px] text-clear-muted">{t("slow")}</span>
          </div>
        )}

        {status === "error" && (
          <div className="flex flex-col gap-3">
            <div role="alert" className="flex items-start gap-2.5 rounded-clear-tile bg-clear-negative-fill/15 p-4 text-sm font-semibold text-clear-negative">
              <IconAlertTriangle className="mt-0.5 size-[18px] shrink-0" stroke={2} aria-hidden />
              <span>{error}</span>
            </div>
            <button type="button" onClick={reset} className={cn(clearButtonVariants({ variant: "secondary" }), "w-full")}>
              {t("retry")}
            </button>
          </div>
        )}

        {status === "review" && result && (
          <form
            id={`${ids}-form`}
            onSubmit={(e) => {
              e.preventDefault();
              apply();
            }}
            className="flex flex-col gap-4"
          >
            {result.duplicate && (
              <div role="alert" className="flex items-start gap-2.5 rounded-clear-tile bg-clear-warning-fill/15 p-4 text-sm font-semibold text-clear-warning">
                <IconAlertTriangle className="mt-0.5 size-[18px] shrink-0" stroke={2} aria-hidden />
                <span>{t("duplicate")}</span>
              </div>
            )}
            <span className="inline-flex items-center gap-1.5 self-start rounded-full bg-clear-positive-fill/15 px-3 py-1 text-[13px] font-bold text-clear-positive">
              <IconCheck className="size-4" stroke={2.4} aria-hidden />
              {t("review")}
            </span>
            <div className="flex flex-col gap-2">
              <span id={`${ids}-direction`} className="text-[13px] font-bold text-clear-ink-2">{t("direction")}</span>
              <Segmented
                label={t("direction")}
                surface="tile"
                value={(result.direction ?? "") as "expense" | "income"}
                onChange={(value) => setResult({ ...result, direction: value as "expense" | "income" })}
                items={[
                  { value: "expense", label: t("expense") },
                  { value: "income", label: t("income") },
                ]}
                className="w-full [&>button]:flex-1"
              />
              {result.direction == null && <span className="text-[12px] text-clear-muted">{t("directionHint")}</span>}
            </div>
            <ClearField label={t("name")} htmlFor={`${ids}-name`}>
              <ClearInput
                id={`${ids}-name`}
                value={result.name ?? ""}
                onChange={(e) => setResult({ ...result, name: e.target.value })}
                placeholder={t("namePlaceholder")}
              />
            </ClearField>
            <div className="grid grid-cols-2 gap-3">
              <ClearField label={t("amount")} htmlFor={`${ids}-amount`}>
                <MoneyClearInput
                  id={`${ids}-amount`}
                  value={amountText}
                  onChange={setAmountText}
                  allowExpressions={false}
                  allowNegative={false}
                  placeholder="0,00"
                  className="font-extrabold tabular-nums"
                />
              </ClearField>
              <ClearField label={t("date")} htmlFor={`${ids}-date`}>
                <ClearInput id={`${ids}-date`} type="date" value={result.date ?? ""} onChange={(e) => setResult({ ...result, date: e.target.value || null })} />
              </ClearField>
            </div>
            <div className="flex flex-col gap-1 text-[13px] text-clear-muted">
              {account && (
                <span>
                  {t("accountResolved")} <b className="font-bold text-clear-ink">{account.displayName ?? account.accountNumber}</b>
                </span>
              )}
              {result.categoryName && result.categoryId != null && (
                <span>
                  {t("categoryAssigned")} <b className="font-bold text-clear-ink">{result.categoryName}</b>
                </span>
              )}
              {result.amount != null && (
                <span>
                  <MoneyText>{t("detected", { amount: formatEur(result.amount) })}</MoneyText>
                </span>
              )}
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

