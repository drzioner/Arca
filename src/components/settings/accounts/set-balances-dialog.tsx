"use client";

import { useEffect, useId, useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { ClearDialogFooter, ClearDialogFooterDock, ClearDialogHeader } from "@/components/clear/dialog-chrome";
import { Segmented } from "@/components/clear/segmented";
import { MoneyInput } from "@/components/clear/money-input";
import { MoneyText } from "@/components/clear/money";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { DatePicker } from "@/components/date-picker";
import { DATE_TRIGGER, useAccountTypeLabels } from "@/app/settings/account-edit-dialogs";
import { formatEur } from "@/lib/format";
import { parseMoneyInput } from "@/lib/money-input";
import { todayStr } from "@/lib/date-range";
import type { BalanceAccount } from "@/lib/set-balances";

/**
 * Settings › Accounts, "Set today's balances": every account on one screen, as of one
 * date, a card as what is owed. A field left empty keeps what the account has.
 */
export function SetBalancesDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useTranslations("setBalances");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent hideHeaderRow title={t("title")} className="gap-[18px] pt-6 font-clear text-clear-ink" sheetClassName="lg:w-[560px]">
        {/* Mounted per opening, so it starts from the accounts as they are. */}
        <SetBalancesBody onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function SetBalancesBody({ onClose }: { onClose: () => void }) {
  const t = useTranslations("setBalances");
  const labels = useAccountTypeLabels();
  const locale = useLocale();
  const router = useRouter();
  const ids = useId();
  const [accounts, setAccounts] = useState<BalanceAccount[] | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [date, setDate] = useState(todayStr());
  const [day, setDay] = useState<"included" | "missing">("included");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    fetch("/api/balances")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((data: { accounts: BalanceAccount[] }) => setAccounts(data.accounts))
      .catch(() => setFailed(true));
  }, []);

  const keyOf = (a: BalanceAccount) => `${a.kind}-${a.id}`;
  const entries = (accounts ?? []).flatMap((a) => {
    const amount = parseMoneyInput(values[keyOf(a)] ?? "");
    return amount == null ? [] : [{ kind: a.kind, id: a.id, amount }];
  });
  const dateLabel = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" }).format(new Date(`${date}T12:00:00`));

  async function save() {
    setBusy(true);
    setFailed(false);
    const res = await fetch("/api/balances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ date, includesDay: day === "included", entries }),
    }).catch(() => null);
    setBusy(false);
    if (!res?.ok) return setFailed(true);
    onClose();
    router.refresh();
  }

  return (
    <>
      <ClearDialogHeader title={t("title")} subtitle={t("subtitle")} onClose={onClose} closeLabel={t("close")} />
      <div role="group" aria-labelledby={`${ids}-date`} className="flex flex-col gap-1.5">
        <span id={`${ids}-date`} className="text-[13px] font-bold text-clear-ink-2">{t("asOf")}</span>
        <DatePicker value={date} onChange={(v) => setDate(v > todayStr() ? todayStr() : v)} label={dateLabel} triggerClassName={DATE_TRIGGER} />
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-[13px] font-bold text-clear-ink-2" aria-hidden>{t("dayQuestion")}</span>
        <Segmented
          label={t("dayQuestion")}
          surface="tile"
          value={day}
          onChange={setDay}
          className="w-full [&>button]:flex-1"
          items={[{ value: "included", label: t("included") }, { value: "missing", label: t("missing") }]}
        />
        <p className="m-0 text-[13px] text-clear-muted">{t(day === "included" ? "includedHint" : "missingHint")}</p>
      </div>
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {accounts?.map((a) => (
          <li key={keyOf(a)} className="flex flex-col gap-1.5">
            <label htmlFor={`${ids}-${keyOf(a)}`} className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="flex min-w-0 flex-col">
                <span className="text-[15px] font-bold">{a.card ? t("owedOn", { name: a.name }) : a.name}</span>
                <span className="text-[13px] text-clear-muted">
                  {a.kind === "bank" ? labels.bankType(a.type) : labels.assetType(a.type)}
                </span>
              </span>
              <span className="text-[13px] text-clear-muted">
                <MoneyText>{a.balance == null ? t("unknown") : t("now", { amount: formatEur(a.balance) })}</MoneyText>
              </span>
            </label>
            <MoneyInput id={`${ids}-${keyOf(a)}`} value={values[keyOf(a)] ?? ""} onChange={(v) => setValues((all) => ({ ...all, [keyOf(a)]: v }))} />
          </li>
        ))}
      </ul>
      {accounts?.length === 0 && <p className="m-0 text-sm text-clear-muted">{t("none")}</p>}
      {failed && <p role="alert" className="m-0 text-sm font-semibold text-clear-negative">{t("failed")}</p>}
      <ClearDialogFooterDock className="pb-1">
        <ClearDialogFooter>
          <button type="button" onClick={onClose} disabled={busy} className={clearButtonVariants({ variant: "secondary" })}>{t("cancel")}</button>
          <button type="button" onClick={save} disabled={busy || entries.length === 0} className={clearButtonVariants()}>{t("save", { count: entries.length })}</button>
        </ClearDialogFooter>
      </ClearDialogFooterDock>
    </>
  );
}
