"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { IconCircleCheck, IconScale } from "@tabler/icons-react";
import { rereadOwnMoneyAction } from "@/app/actions/money-moves";
import { SettingsNotice } from "@/components/settings/settings-ui";
import { Amount } from "@/components/clear/amount";
import { ClearButton } from "@/components/clear/button";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { IconTile } from "@/components/clear/icon-tile";
import { MoneyText } from "@/components/clear/money";
import { formatEur } from "@/lib/format";
import type { MoneyFinding, MoneyHealth, MoneyHealthRow } from "@/lib/money-health";

/**
 * Data health › Money that needs a look: movements nobody explained, transfers with one
 * side, own money that still counts and bills marked paid with no movement. Each with
 * the way to settle it; it is worked out when the panel opens (lib/money-health.ts).
 */
export function MoneyHealthCard({ health }: { health: MoneyHealth }) {
  const t = useTranslations("dataHealth.money");
  const locale = useLocale();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [notice, setNotice] = useState<{ tone: "success" | "info" | "error"; text: string } | null>(null);
  const day = (date: string) => new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).format(new Date(`${date}T12:00:00`));

  function reread() {
    setNotice(null);
    startTransition(async () => {
      const result = await rereadOwnMoneyAction().catch(() => ({ error: "failed" as const }));
      if ("error" in result) setNotice({ tone: "error", text: result.error === "month_closed" ? t("monthClosed") : t("error") });
      else setNotice({ tone: result.changed > 0 ? "success" : "info", text: t("misfiled.done", { count: result.changed }) });
      router.refresh();
    });
  }

  function record(recurringItemId: number, month: string) {
    setNotice(null);
    startTransition(async () => {
      const res = await fetch("/api/recurring/payments/record", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recurringItemId, month }),
      }).catch(() => null);
      if (!res?.ok) setNotice({ tone: "error", text: t("error") });
      router.refresh();
    });
  }

  const { unresolved, unpaired, misfiled, unrecordedBills, noBalance, differences, untiedCardDebts } = health;
  const clear = unresolved.count + unpaired.count + misfiled.count + unrecordedBills.length + noBalance.length + differences.length + untiedCardDebts.length === 0;

  return (
    <section aria-labelledby="money-health-title" className="flex flex-col gap-4 rounded-clear-tile bg-clear-tile p-4">
      <div className="flex items-start gap-3.5">
        <IconTile tone={clear ? "mint" : "peach"} size="md">{clear ? <IconCircleCheck stroke={1.9} /> : <IconScale stroke={1.9} />}</IconTile>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h3 id="money-health-title" className="m-0 text-[17px] font-extrabold">{t("title")}</h3>
          <p className="m-0 text-sm text-clear-ink-2">{clear ? t("clear") : t("body")}</p>
        </div>
      </div>

      {unresolved.count > 0 && (
        <Finding title={t("unresolved.title", { count: unresolved.count })} body={t("unresolved.body")} finding={unresolved} day={day}>
          <Link href="/transactions/needs-review" className={clearButtonVariants({ variant: "surface", size: "sm" })}>{t("unresolved.action")}</Link>
        </Finding>
      )}
      {unpaired.count > 0 && <Finding title={t("unpaired.title", { count: unpaired.count })} body={t("unpaired.body")} finding={unpaired} day={day} />}
      {misfiled.count > 0 && (
        <Finding title={t("misfiled.title", { count: misfiled.count })} body={t("misfiled.body")} finding={misfiled} day={day}>
          <ClearButton variant="surface" size="sm" onClick={reread} disabled={pending}>{t("misfiled.action")}</ClearButton>
        </Finding>
      )}
      {unrecordedBills.length > 0 && (
        <div className="flex flex-col gap-2 border-t border-clear-line pt-3.5">
          <h4 className="m-0 text-[15px] font-bold">{t("bills.title", { count: unrecordedBills.length })}</h4>
          <p className="m-0 text-[13px] text-clear-ink-2">{t("bills.body")}</p>
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {unrecordedBills.map((b) => (
              <li key={`${b.recurringItemId}-${b.month}`} className="flex min-h-12 items-center gap-3 rounded-clear-row bg-clear-card px-3">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm font-bold">{b.name}</span>
                  <span className="truncate text-[13px] text-clear-muted">{[day(b.date), b.account?.label].filter(Boolean).join(" · ")}</span>
                </span>
                <Amount value={-b.amount} sign="always" splitCents={false} className="shrink-0 text-sm" />
                <ClearButton variant="secondary" size="sm" disabled={pending} aria-label={t("bills.actionLabel", { name: b.name })} onClick={() => record(b.recurringItemId, b.month)}>
                  {t("bills.action")}
                </ClearButton>
              </li>
            ))}
          </ul>
        </div>
      )}
      {noBalance.length > 0 && (
        <Note title={t("noBalance.title", { count: noBalance.length })} body={t("noBalance.body")} rows={noBalance.map((a) => ({ key: a.key, name: a.name }))}>
          <Link href="/settings?panel=accounts&balances=1" className={clearButtonVariants({ variant: "surface", size: "sm" })}>{t("noBalance.action")}</Link>
        </Note>
      )}
      {differences.length > 0 && (
        <Note
          title={t("differences.title", { count: differences.length })}
          body={t("differences.body")}
          rows={differences.map((d) => ({ key: String(d.bankId), name: d.name, detail: t("differences.row", { date: day(d.date), reported: formatEur(d.reported), computed: formatEur(d.computed) }) }))}
        />
      )}
      {untiedCardDebts.length > 0 && (
        <Note title={t("cardDebts.title", { count: untiedCardDebts.length })} body={t("cardDebts.body")} rows={untiedCardDebts.map((d) => ({ key: String(d.id), name: d.name }))}>
          <Link href="/debts" className={clearButtonVariants({ variant: "surface", size: "sm" })}>{t("cardDebts.action")}</Link>
        </Note>
      )}
      {notice && <SettingsNotice tone={notice.tone}>{notice.text}</SettingsNotice>}
    </section>
  );
}

/** A finding about accounts or debts rather than movements. */
function Note({ title, body, rows, children }: { title: string; body: string; rows: { key: string; name: string; detail?: string }[]; children?: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2 border-t border-clear-line pt-3.5">
      <h4 className="m-0 text-[15px] font-bold">{title}</h4>
      <p className="m-0 text-[13px] text-clear-ink-2">{body}</p>
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
        {rows.map((r) => (
          <li key={r.key} className="flex min-h-12 flex-col justify-center rounded-clear-row bg-clear-card px-3 py-1.5">
            <span className="truncate text-sm font-bold">{r.name}</span>
            {r.detail && <span className="text-[13px] text-clear-muted"><MoneyText>{r.detail}</MoneyText></span>}
          </li>
        ))}
      </ul>
      {children && <div className="flex">{children}</div>}
    </div>
  );
}

function Finding({ title, body, finding, day, children }: { title: string; body: string; finding: MoneyFinding; day: (date: string) => string; children?: React.ReactNode }) {
  const t = useTranslations("dataHealth.money");
  const hrefOf = (r: MoneyHealthRow) => `/transactions?${new URLSearchParams({ from: r.date, to: r.date, search: r.name })}`;
  return (
    <div className="flex flex-col gap-2 border-t border-clear-line pt-3.5">
      <h4 className="m-0 text-[15px] font-bold">{title}</h4>
      <p className="m-0 text-[13px] text-clear-ink-2">{body}</p>
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
        {finding.rows.map((r) => (
          <li key={r.id}>
            <Link href={hrefOf(r)} aria-label={t("open", { name: r.name })} className="flex min-h-12 items-center gap-3 rounded-clear-row bg-clear-card px-3 text-clear-ink no-underline transition-colors hover:bg-clear-line">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-bold">{r.name}</span>
                <span className="truncate text-[13px] text-clear-muted">{[day(r.date), r.account].filter(Boolean).join(" · ")}</span>
              </span>
              <Amount value={r.direction === "income" ? r.amount : -r.amount} sign="always" splitCents={false} className="shrink-0 text-sm" />
            </Link>
          </li>
        ))}
      </ul>
      {finding.count > finding.rows.length && <span className="text-[13px] text-clear-muted">{t("more", { count: finding.count - finding.rows.length })}</span>}
      {children && <div className="flex">{children}</div>}
    </div>
  );
}
