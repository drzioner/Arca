"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { Amount } from "@/components/clear/amount";
import { ClearButton } from "@/components/clear/button";
import { SettingsNotice } from "@/components/settings/settings-ui";
import { shortDate } from "@/lib/format";
import type { UnrecordedBill } from "@/lib/record-bill-payment";

/** Bills marked paid with no movement. Each is tied to the movement that paid it when
 *  Arca already has one, else recorded as a new one. */
export function UnrecordedBills({ bills, className = "" }: { bills: UnrecordedBill[]; className?: string }) {
  const t = useTranslations("dataHealth.money");
  const locale = useLocale();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [failed, setFailed] = useState(false);
  if (bills.length === 0) return null;

  function send(path: "link" | "record", body: Record<string, unknown>) {
    setFailed(false);
    startTransition(async () => {
      const res = await fetch(`/api/recurring/payments/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }).catch(() => null);
      if (!res?.ok) setFailed(true);
      router.refresh();
    });
  }

  return (
    <div className={`flex flex-col gap-2 ${className}`}>
      <h4 className="m-0 text-[15px] font-bold">{t("bills.title", { count: bills.length })}</h4>
      <p className="m-0 text-[13px] text-clear-ink-2">{t("bills.body")}</p>
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
        {bills.map((b) => (
          <li key={`${b.recurringItemId}-${b.month}`} className="flex flex-col gap-2 rounded-clear-row bg-clear-card px-3 py-2.5">
            <div className="flex items-center gap-3">
              <span className="min-w-0 flex-1 text-sm font-bold break-words">{b.name}</span>
              <Amount value={-b.amount} sign="always" splitCents={false} className="shrink-0 text-sm" />
            </div>
            {b.candidates.map((c) => (
              <div key={c.id} className="flex items-center gap-3 rounded-clear-row bg-clear-tile px-2.5 py-2">
                <span className="flex min-w-0 flex-1 flex-col text-[13px]">
                  <span className="font-semibold break-words">{c.name}</span>
                  <span className="text-clear-muted">{[shortDate(c.date, locale), c.account].filter(Boolean).join(" · ")}</span>
                </span>
                <Amount value={-c.amount} sign="always" splitCents={false} className="shrink-0 text-[13px]" />
                <ClearButton variant="surface" size="sm" disabled={pending} onClick={() => send("link", { recurringItemId: b.recurringItemId, month: b.month, transactionId: c.id })}>
                  {t("bills.link")}
                </ClearButton>
              </div>
            ))}
            <ClearButton
              variant="secondary"
              size="sm"
              className="self-start"
              disabled={pending}
              aria-label={t("bills.actionLabel", { name: b.name })}
              onClick={() => send("record", { recurringItemId: b.recurringItemId, month: b.month })}
            >
              {t(b.candidates.length > 0 ? "bills.recordOther" : "bills.action")}
            </ClearButton>
          </li>
        ))}
      </ul>
      {failed && <SettingsNotice tone="error">{t("error")}</SettingsNotice>}
    </div>
  );
}
