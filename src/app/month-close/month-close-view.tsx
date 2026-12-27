"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import {
  IconAlertTriangle,
  IconCheck,
  IconChevronLeft,
  IconChevronRight,
  IconCreditCard,
  IconFileText,
  IconListCheck,
  IconLock,
  IconLockOpen,
  IconReceipt,
  IconRepeat,
  IconSparkles,
  IconTransfer,
} from "@tabler/icons-react";
import { Amount } from "@/components/clear/amount";
import { ClearCard, ClearCardHeader, ClearTile } from "@/components/clear/card";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { ClearChip } from "@/components/clear/chip";
import { ClearField } from "@/components/clear/field";
import { IconTile } from "@/components/clear/icon-tile";
import { ListRow } from "@/components/clear/list-row";
import { MoneyInput } from "@/components/clear/money-input";
import { MoneyText } from "@/components/clear/money";
import { StatTile } from "@/components/clear/stat-tile";
import { useConfirm } from "@/components/clear/confirm-dialog";
import { DatePicker } from "@/components/date-picker";
import { PageTour } from "@/components/page-tour";
import { DATE_TRIGGER, useAccountTypeLabels } from "@/app/settings/account-edit-dialogs";
import { formatEur } from "@/lib/format";
import { shiftDate } from "@/lib/date-range";
import { parseMoneyInput } from "@/lib/money-input";
import type { ChecklistItem, MonthClosePageData, ReconciliationPreview, SavedReconciliationView } from "@/lib/month-close";
import type { Bank } from "@/db/schema";

const CHECKLIST_ICON: Record<ChecklistItem["id"], React.ComponentType<{ size?: number; stroke?: number }>> = {
  needsReview: IconListCheck,
  unrecordedBills: IconReceipt,
  expectedIncome: IconRepeat,
  unpairedTransfers: IconTransfer,
  payslip: IconFileText,
};

function monthLabel(month: string, locale: string) {
  return new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(new Date(`${month}-01T12:00:00`));
}

function dayLabel(date: string, locale: string) {
  if (!date) return "";
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" }).format(new Date(`${date}T12:00:00`));
}

export function MonthCloseView({ data, today }: { data: MonthClosePageData; today: string }) {
  const t = useTranslations("monthClose");
  const locale = useLocale();
  const router = useRouter();
  const confirm = useConfirm();
  const [busy, setBusy] = useState<"close" | "reopen" | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  const label = monthLabel(data.month, locale);
  const period = `${dayLabel(data.from, locale)} – ${dayLabel(data.to, locale)}`;
  const closed = data.closure != null;
  // A month whose period end is today or later has not finished yet and cannot close.
  const ended = data.to !== "" && data.to < today;
  const closesFrom = data.to !== "" ? shiftDate(data.to, 1) : "";
  const index = data.monthOptions.indexOf(data.month);
  const older = index >= 0 && index < data.monthOptions.length - 1 ? data.monthOptions[index + 1] : null;
  const newer = index > 0 ? data.monthOptions[index - 1] : null;
  const openItems = data.checklist.openItems;

  function itemsText(items: ChecklistItem[]) {
    return items.map((item) => `${t(`checklist.items.${item.id}`)}: ${item.count}`).join(" · ");
  }

  async function close() {
    setFailed(null);
    const body =
      openItems.length > 0
        ? t("status.closeWithOpen", { items: itemsText(openItems) })
        : t("status.closeBody", { month: label });
    const ok = await confirm({
      title: t("status.closeTitle", { month: label }),
      body,
      confirmLabel: t("status.close"),
      cancelLabel: t("cancel"),
    });
    if (!ok) return;
    setBusy("close");
    try {
      const res = await fetch("/api/month-close/close", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ month: data.month }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string; closesFrom?: string };
        if (body.error === "month_not_ended" && body.closesFrom) {
          setFailed(t("status.notEnded", { date: dayLabel(body.closesFrom, locale) }));
          return;
        }
        throw new Error("close");
      }
      router.refresh();
    } catch {
      setFailed(t("status.actionFailed"));
    } finally {
      setBusy(null);
    }
  }

  async function reopen() {
    setFailed(null);
    const ok = await confirm({
      title: t("status.reopenTitle", { month: label }),
      body: t("status.reopenBody", { month: label }),
      confirmLabel: t("status.reopen"),
      cancelLabel: t("cancel"),
    });
    if (!ok) return;
    setBusy("reopen");
    try {
      const res = await fetch("/api/month-close/reopen", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ month: data.month }),
      });
      if (!res.ok) throw new Error("reopen");
      router.refresh();
    } catch {
      setFailed(t("status.actionFailed"));
    } finally {
      setBusy(null);
    }
  }

  const snapshot = data.closure?.snapshot ?? null;
  const comparison = data.comparison;

  return (
    <div className="flex flex-col gap-5 px-4 pt-[calc(var(--sat)+16px)] font-clear text-clear-ink lg:gap-7 lg:px-8 lg:pt-7 lg:pb-12">
      <PageTour id="monthClose" ready={data.month !== ""} />

      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="flex min-w-0 flex-col gap-1.5">
          <h1 className="m-0 text-[26px] font-extrabold tracking-[-0.03em] lg:text-[40px]">{t("title")}</h1>
          <span className="text-sm text-clear-ink-2 lg:text-base">
            <MoneyText>{t("subtitle", { period })}</MoneyText>
          </span>
        </div>
        <div data-tip-anchor="monthCloseMonth" className="flex min-w-0 items-center gap-1 lg:gap-2">
          <Link
            href={older ? `/month-close?month=${older}` : "/month-close"}
            aria-label={t("previousMonth")}
            className={clearButtonVariants({ variant: "surface", size: "icon" })}
            aria-disabled={!older}
            tabIndex={older ? undefined : -1}
          >
            <IconChevronLeft aria-hidden />
          </Link>
          <label className="sr-only" htmlFor="month-close-month">
            {t("month")}
          </label>
          <select
            id="month-close-month"
            value={data.month}
            onChange={(e) => router.push(`/month-close?month=${e.target.value}`)}
            className="h-11 min-w-0 flex-1 rounded-full lg:min-w-[170px] border border-transparent bg-clear-card px-1.5 font-clear text-sm font-bold lg:px-4 text-clear-ink outline-none focus:border-clear-ink"
          >
            {data.monthOptions.map((month) => (
              <option key={month} value={month}>
                {monthLabel(month, locale)}
              </option>
            ))}
          </select>
          <Link
            href={newer ? `/month-close?month=${newer}` : "/month-close"}
            aria-label={t("nextMonth")}
            className={clearButtonVariants({ variant: "surface", size: "icon" })}
            aria-disabled={!newer}
            tabIndex={newer ? undefined : -1}
          >
            <IconChevronRight aria-hidden />
          </Link>
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-2 xl:grid-cols-3">
        <ClearCard hero className="lg:col-span-2 xl:col-span-2" data-tip-anchor="monthCloseStatus">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex min-w-0 flex-col gap-1">
              <span className="text-sm font-semibold text-clear-hero-ink-2">{t("periodLabel")}</span>
              <h2 className="m-0 text-[26px] font-extrabold tracking-[-0.03em] lg:text-[32px]">{label}</h2>
              <span className="text-sm text-clear-hero-ink-2">{period}</span>
            </div>
            <ClearChip tone={closed ? "sky" : "mint"} icon={closed ? <IconLock aria-hidden /> : <IconLockOpen aria-hidden />}>
              {closed ? t("status.closed") : t("status.open")}
            </ClearChip>
          </div>

          {data.closure && (
            <div className="flex flex-col gap-3">
              <p className="m-0 text-sm text-clear-hero-ink-2">
                <MoneyText>
                  {t("status.closedBy", {
                    name: data.closure.closedByName ?? t("status.someone"),
                    date: dayLabel(data.closure.closedAt.slice(0, 10), locale),
                  })}
                </MoneyText>
              </p>
              {snapshot && (
                <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-2.5">
                  <StatTile
                    label={t("snapshot.income")}
                    value={<Amount value={snapshot.income} sign="none" />}
                    className="bg-white/10 text-clear-hero-ink"
                  />
                  <StatTile
                    label={t("snapshot.expense")}
                    value={<Amount value={snapshot.expense} sign="none" />}
                    className="bg-white/10 text-clear-hero-ink"
                  />
                  <StatTile
                    label={t("snapshot.accounts")}
                    value={<span className="clear-amount">{snapshot.accounts.length}</span>}
                    className="bg-white/10 text-clear-hero-ink"
                  />
                </div>
              )}
              {comparison?.differs && (
                <div className="flex items-start gap-3 rounded-clear-tile bg-clear-ember p-3.5 text-clear-ember-ink">
                  <IconAlertTriangle className="mt-0.5 size-[18px] shrink-0" stroke={2.2} aria-hidden />
                  <div className="flex min-w-0 flex-col gap-1 text-sm font-semibold">
                    <span>{t("status.snapshotDiffers")}</span>
                    <ul className="m-0 flex list-disc flex-col gap-0.5 pl-4 text-[13px]">
                      {comparison.income.differs && (
                        <li>
                          <MoneyText>
                            {t("status.incomeDiff", {
                              closed: formatEur(comparison.income.snapshot),
                              live: formatEur(comparison.income.live),
                            })}
                          </MoneyText>
                        </li>
                      )}
                      {comparison.expense.differs && (
                        <li>
                          <MoneyText>
                            {t("status.expenseDiff", {
                              closed: formatEur(comparison.expense.snapshot),
                              live: formatEur(comparison.expense.live),
                            })}
                          </MoneyText>
                        </li>
                      )}
                      {comparison.accounts.map((account) => (
                        <li key={account.id}>
                          {t("status.accountDiff", {
                            name: account.name,
                            closed: account.snapshot == null ? "—" : formatEur(account.snapshot),
                            live: account.live == null ? "—" : formatEur(account.live),
                          })}
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}
              {comparison && !comparison.differs && (
                <p className="m-0 inline-flex items-center gap-2 text-sm font-semibold text-clear-hero-ink-2">
                  <IconCheck size={18} stroke={2.6} aria-hidden />
                  {t("status.snapshotMatches")}
                </p>
              )}
            </div>
          )}

          {failed && (
            <p role="alert" className="m-0 text-sm font-semibold text-clear-ember">
              {failed}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2.5">
            {closed ? (
              <button type="button" onClick={reopen} disabled={busy !== null} className={clearButtonVariants({ variant: "outline" })}>
                <IconLockOpen aria-hidden />
                {t("status.reopen")}
              </button>
            ) : (
              <button type="button" onClick={close} disabled={busy !== null || !ended} className={clearButtonVariants({ variant: "ember" })}>
                <IconLock aria-hidden />
                {t("status.close")}
              </button>
            )}
            {closed && <span className="text-[13px] text-clear-hero-ink-2">{t("status.lockedHint")}</span>}
            {!closed && !ended && closesFrom && (
              <span className="text-[13px] font-semibold text-clear-hero-ink-2">
                {t("status.notEnded", { date: dayLabel(closesFrom, locale) })}
              </span>
            )}
            <Link
              href={`/reports?tab=rapporten&from=${data.from}&to=${data.to}#monthly-review`}
              className={clearButtonVariants({ variant: "outline", size: "sm" })}
            >
              <IconSparkles aria-hidden />
              {t("reviewLink")}
            </Link>
          </div>
        </ClearCard>

        <ClearCard className="lg:col-span-2 xl:col-span-1" data-tip-anchor="monthCloseChecklist">
          <ClearCardHeader title={t("checklist.title")} subtitle={t("checklist.subtitle")} />
          <div className="flex flex-col">
            {data.checklist.items.map((item) => {
              const Icon = CHECKLIST_ICON[item.id];
              const pending = item.count > 0;
              return (
                <ListRow
                  key={item.id}
                  href={item.href}
                  icon={
                    <IconTile tone={pending ? "peach" : "mint"} size="md">
                      {pending ? <Icon size={20} stroke={1.9} /> : <IconCheck size={20} stroke={2.4} />}
                    </IconTile>
                  }
                  title={<span className="block leading-snug whitespace-normal">{t(`checklist.items.${item.id}`)}</span>}
                  meta={t(`checklist.hints.${item.id}`)}
                  wrapMeta
                  trailing={<ClearChip tone={pending ? "peach" : "mint"}>{item.count}</ClearChip>}
                />
              );
            })}
          </div>
          {closed && openItems.length > 0 && (
            <p className="m-0 rounded-clear-tile bg-clear-tile p-3 text-[13px] font-semibold text-clear-ink-2">{t("checklist.lockedNote")}</p>
          )}
        </ClearCard>

        {data.accounts.length === 0 && (
          <ClearCard className="lg:col-span-2 xl:col-span-1">
            <ClearCardHeader title={t("reconciliation.title")} subtitle={t("reconciliation.noAccounts")} />
            <Link href="/settings?panel=accounts" className={clearButtonVariants({ variant: "surface", size: "sm" })}>
              {t("reconciliation.accountsLink")}
            </Link>
          </ClearCard>
        )}

        {data.accounts.map(({ bank, holderName, reconciliations }, i) => (
          <ReconciliationCard
            key={bank.id}
            first={i === 0}
            bank={bank}
            holderName={holderName}
            reconciliations={reconciliations}
            today={today}
            monthFrom={data.from}
            monthTo={data.to}
          />
        ))}
      </div>
    </div>
  );
}

function ReconciliationCard({
  first,
  bank,
  holderName,
  reconciliations,
  today,
  monthFrom,
  monthTo,
}: {
  first: boolean;
  bank: Bank;
  holderName: string | null;
  reconciliations: SavedReconciliationView[];
  today: string;
  monthFrom: string;
  monthTo: string;
}) {
  const t = useTranslations("monthClose.reconciliation");
  const labels = useAccountTypeLabels();
  const locale = useLocale();
  const router = useRouter();
  const uid = useId();
  const card = bank.cardType === "creditcard";
  const defaultDate = today >= monthFrom && today <= monthTo ? today : monthTo;
  const [date, setDate] = useState(defaultDate);
  const [amount, setAmount] = useState("");
  const [preview, setPreview] = useState<ReconciliationPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  const parsed = parseMoneyInput(amount, { allowExpressions: false, allowNegative: !card });
  const valid = parsed != null && parsed >= 0 && /^\d{4}-\d{2}-\d{2}$/.test(date);
  const dateLabel = useMemo(() => dayLabel(date, locale), [date, locale]);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestRef = useRef(0);

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    requestRef.current++;
  }, []);

  function schedulePreview(nextDate: string, nextAmount: string) {
    if (timerRef.current) clearTimeout(timerRef.current);
    const nextParsed = parseMoneyInput(nextAmount, { allowExpressions: false, allowNegative: !card });
    const request = ++requestRef.current;
    setSaved(false);
    setPreviewError(null);
    if (nextParsed == null || nextParsed < 0 || !/^\d{4}-\d{2}-\d{2}$/.test(nextDate)) {
      setPreview(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    timerRef.current = setTimeout(() => {
      fetch(`/api/month-close/reconciliations?bankId=${bank.id}&date=${encodeURIComponent(nextDate)}&bankBalance=${encodeURIComponent(String(nextParsed))}`)
        .then(async (res) => {
          const body = await res.json().catch(() => null);
          if (!res.ok) throw new Error(body?.error ?? "failed");
          return body as ReconciliationPreview;
        })
        .then((body) => {
          if (request !== requestRef.current) return;
          setPreview(body);
          setLoading(false);
        })
        .catch(() => {
          if (request !== requestRef.current) return;
          setPreview(null);
          setPreviewError(t("previewFailed"));
          setLoading(false);
        });
    }, 250);
  }

  async function save() {
    if (!valid || parsed == null) return;
    setSaving(true);
    setFailed(null);
    setSaved(false);
    try {
      const res = await fetch("/api/month-close/reconciliations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bankId: bank.id, date, bankBalance: parsed }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error ?? "failed");
      setSaved(true);
      setAmount("");
      setPreview(null);
      setPreviewError(null);
      setLoading(false);
      requestRef.current++;
      router.refresh();
    } catch {
      setFailed(t("saveFailed"));
    } finally {
      setSaving(false);
    }
  }

  const latest = reconciliations[0] ?? null;
  const name = bank.displayName ?? bank.accountNumber ?? t("unnamed");
  // The card keeps its own chip; every other account names its type ("Sin tipo" for one
  // without a type yet).
  const typeLabel = card ? null : labels.bankType(bank.cardType);

  return (
    <ClearCard className="col-span-full" data-tip-anchor={first ? "monthCloseReconcile" : undefined}>
      <ClearCardHeader
        title={
          <span className="inline-flex min-w-0 flex-wrap items-center gap-2">
            <span className="min-w-0 break-words">{name}</span>
            {card && <ClearChip tone="lilac" icon={<IconCreditCard aria-hidden />}>{t("creditCard")}</ClearChip>}
            {!card && <ClearChip tone="neutral">{typeLabel}</ClearChip>}
            {bank.holderUserId == null ? (
              <ClearChip tone="neutral">{t("joint")}</ClearChip>
            ) : (
              holderName && <ClearChip tone="sky">{t("holder", { name: holderName })}</ClearChip>
            )}
          </span>
        }
        subtitle={bank.startingBalance == null ? t("noStartingBalance") : t("appNow", { amount: formatEur(bank.startingBalance) })}
      />

      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))] items-end gap-3">
        <div className="flex flex-col gap-1.5">
          <span className="text-[13px] font-bold text-clear-ink-2">{t("date")}</span>
          <DatePicker value={date} onChange={(v) => { setDate(v); schedulePreview(v, amount); }} label={dateLabel} triggerClassName={DATE_TRIGGER} />
        </div>
        <ClearField
          label={card ? t("owed") : t("bankBalance")}
          htmlFor={`${uid}-amount`}
          hint={card ? t("owedHint") : undefined}
        >
          <MoneyInput
            id={`${uid}-amount`}
            value={amount}
            onChange={(v) => { setAmount(v); schedulePreview(date, v); }}
            allowExpressions={false}
            allowNegative={!card}
          />
        </ClearField>
        <button
          type="button"
          onClick={save}
          disabled={!valid || saving}
          className={clearButtonVariants({ variant: "primary" })}
        >
          {saving ? t("saving") : t("save")}
        </button>
      </div>

      {loading && <p className="m-0 text-[13px] text-clear-muted">{t("checking")}</p>}
      {previewError && <p role="alert" className="m-0 text-[13px] font-semibold text-clear-negative">{previewError}</p>}
      {saved && <p role="status" className="m-0 text-[13px] font-semibold text-clear-positive">{t("saved")}</p>}
      {failed && <p role="alert" className="m-0 text-[13px] font-semibold text-clear-negative">{failed}</p>}

      {preview && (
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-2.5">
            <ClearTile className="flex min-w-0 flex-col gap-1.5">
              <span className="text-[13px] font-bold text-clear-ink-2">{t("bank")}</span>
              <div className="fit-container text-[22px] font-extrabold">
                <Amount value={preview.bankBalance} fit />
              </div>
            </ClearTile>
            <ClearTile className="flex min-w-0 flex-col gap-1.5">
              <span className="text-[13px] font-bold text-clear-ink-2">{t("app")}</span>
              <div className="fit-container text-[22px] font-extrabold">
                {preview.appBalance == null ? <span>—</span> : <Amount value={preview.appBalance} fit />}
              </div>
            </ClearTile>
            <ClearTile className="flex min-w-0 flex-col gap-1.5">
              <span className="text-[13px] font-bold text-clear-ink-2">{t("difference")}</span>
              <div className="fit-container text-[22px] font-extrabold">
                {preview.difference == null ? (
                  <span>—</span>
                ) : (
                  <Amount value={preview.difference} sign="always" fit className={preview.difference !== 0 ? "text-clear-negative" : "text-clear-positive"} />
                )}
              </div>
            </ClearTile>
          </div>
          {preview.appBalance == null && <p className="m-0 text-[13px] text-clear-muted">{t("noAppBalance")}</p>}
          {preview.difference != null && preview.difference !== 0 && (
            <MovementsList
              title={t("movements", { count: preview.movementCount })}
              movements={preview.movements}
              empty={t("noMovements")}
              locale={locale}
            />
          )}
        </div>
      )}

      {latest && (
        <div className="flex flex-col gap-2 border-t border-clear-line pt-3.5">
          <h3 className="m-0 text-[15px] font-bold">{t("lastTitle")}</h3>
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {reconciliations.slice(0, 3).map((row) => (
              <li key={row.id} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-clear-row bg-clear-tile px-3 py-2 text-[13px]">
                <span className="shrink-0 font-bold">{dayLabel(row.date, locale)}</span>
                <span className="min-w-0 flex-[1_1_11rem] text-clear-ink-2">
                  {t("rowMeta", {
                    bank: row.bankBalance == null ? "—" : formatEur(row.bankBalance),
                    app: row.appBalance == null ? "—" : formatEur(row.appBalance),
                  })}
                </span>
                <div className="fit-container ml-auto block min-w-[88px] max-w-[45%] text-right font-bold">
                  {row.difference == null ? "—" : <Amount value={row.difference} sign="always" fit className={row.difference !== 0 ? "text-clear-negative" : "text-clear-positive"} />}
                </div>
              </li>
            ))}
          </ul>
          {latest.difference != null && latest.difference !== 0 && (
            <MovementsList
              title={t("movements", { count: latest.movementCount })}
              movements={latest.movements}
              empty={t("noMovements")}
              locale={locale}
            />
          )}
        </div>
      )}
    </ClearCard>
  );
}

function MovementsList({
  title,
  movements,
  empty,
  locale,
}: {
  title: string;
  movements: Array<{ id: number; date: string; name: string; direction: string; amount: number }>;
  empty: string;
  locale: string;
}) {
  if (movements.length === 0) return <p className="m-0 text-[13px] text-clear-muted">{empty}</p>;
  return (
    <div className="flex flex-col gap-1.5">
      <h4 className="m-0 text-[13px] font-bold text-clear-ink-2">{title}</h4>
      <ul className="m-0 flex max-h-64 list-none flex-col gap-1 overflow-y-auto p-0">
        {movements.map((row) => (
          <li key={row.id} className="flex min-h-10 min-w-0 items-center gap-2 rounded-clear-row bg-clear-tile px-2.5 py-1.5">
            <span className="shrink-0 text-xs text-clear-muted tabular-nums">{dayLabel(row.date, locale)}</span>
            <span className="min-w-0 flex-1 truncate text-[13px] font-semibold" title={row.name}>{row.name}</span>
            <div className="fit-container block min-w-[72px] max-w-[42%] text-right text-[13px]">
              <Amount value={row.direction === "income" ? row.amount : -row.amount} sign="always" splitCents={false} fit />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
