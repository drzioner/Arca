"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { formatEur } from "@/lib/format";
import { todayStr } from "@/lib/date-range";
import { parseMoneyInput } from "@/lib/money-input";
import { ClearField } from "@/components/clear/field";
import { MoneyInput } from "@/components/clear/money-input";
import { MoneyText } from "@/components/clear/money";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { DatePicker } from "@/components/date-picker";
import type { ComputedDebt } from "./debt-shared";
import { deleteDebtBankValueAction, setDebtBankValueAction } from "./actions";

function useDay() {
  const format = new Intl.DateTimeFormat(useLocale(), { day: "numeric", month: "short", year: "numeric" });
  return (date: string) => format.format(new Date(`${date}T12:00:00`));
}

/** Under an estimated balance: where it comes from, and the schedule's capital. */
export function BankBalanceNote({ computed }: { computed: ComputedDebt }) {
  const t = useTranslations("plan.debts.bank");
  const day = useDay();
  if (!computed.bank) return null;
  return (
    <span className="flex flex-col text-[13px] leading-[1.4] text-clear-muted">
      <span>{t("note", { date: day(computed.bank.date) })}</span>
      <span><MoneyText>{t("capital", { amount: formatEur(computed.currentBalance) })}</MoneyText></span>
    </span>
  );
}

/** "Saldo según el banco" on the debt's detail: the estimate and the field to record it. */
export function BankValueSection({ computed }: { computed: ComputedDebt }) {
  const t = useTranslations("plan.debts.bank");
  const day = useDay();
  const { bank, debt } = computed;
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(todayStr());
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const value = parseMoneyInput(amount, { allowExpressions: true, allowNegative: false });
  const amountOk = value != null && value > 0;
  const dateOk = date <= todayStr();
  const fieldId = `bank-value-${debt.id}`;

  async function run(action: () => Promise<{ error?: string }>) {
    setBusy(true);
    setFailed(false);
    const res = await action().catch(() => ({ error: "invalid" }));
    setBusy(false);
    setFailed(!!res.error);
    return !res.error;
  }

  async function save() {
    setTouched(true);
    if (!amountOk || !dateOk) return;
    if (await run(() => setDebtBankValueAction({ debtId: debt.id, amount: value, date }))) {
      setAmount("");
      setTouched(false);
    }
  }

  return (
    <section aria-label={t("title")} className="flex min-w-0 flex-col gap-2.5 rounded-clear-tile bg-clear-butter px-3.5 py-3">
      <h3 className="m-0 text-[13px] font-bold text-clear-butter-ink">{t("title")}</h3>
      {bank ? (
        <div className="flex flex-col gap-0.5 text-[13px] leading-[1.45] text-clear-ink-2">
          <BankBalanceNote computed={computed} />
          <span><MoneyText>{t("shown", { amount: formatEur(bank.value), date: day(bank.date) })}</MoneyText></span>
          <span>
            <MoneyText>{t(bank.accrualSource === "history" ? "dailyHistory" : "dailyRate", { amount: formatEur(bank.dailyAccrual), days: bank.days })}</MoneyText>
          </span>
          {bank.paid > 0 && <span><MoneyText>{t("paidSince", { amount: formatEur(bank.paid) })}</MoneyText></span>}
          {bank.sameDayPayments > 0 && <span>{t("sameDay")}</span>}
          <button type="button" disabled={busy} onClick={() => run(() => deleteDebtBankValueAction(bank.valueId))} className="cursor-pointer self-start py-1 font-semibold underline">
            {t("remove")}
          </button>
        </div>
      ) : (
        <p className="m-0 text-[13px] leading-[1.45] text-clear-ink-2">{t("hint")}</p>
      )}
      <div className="grid gap-2.5 sm:grid-cols-2">
        <ClearField label={t("amount")} htmlFor={fieldId} error={touched && !amountOk ? t("invalidAmount") : undefined}>
          <MoneyInput id={fieldId} value={amount} onChange={setAmount} allowNegative={false} />
        </ClearField>
        <div className="flex flex-col gap-1.5">
          <span className="text-[13px] font-semibold text-clear-ink-2">{t("date")}</span>
          <DatePicker value={date} onChange={setDate} triggerClassName="mt-0 mb-0 h-12 w-full rounded-clear-row bg-clear-card px-4 font-clear text-[15px] font-semibold text-clear-ink" />
          {!dateOk && <span role="alert" className="text-[13px] font-semibold text-clear-negative">{t("futureDate")}</span>}
        </div>
      </div>
      <button type="button" onClick={save} disabled={busy} className={clearButtonVariants({ variant: "secondary" })}>
        {t("save")}
      </button>
      {failed && <span role="alert" className="text-[13px] font-semibold text-clear-negative">{t("error")}</span>}
    </section>
  );
}
