"use client";

import { useEffect, useId, useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { IconCheck, IconCircleCheck, IconClock, IconWand } from "@tabler/icons-react";
import type { RecurringItem } from "@/db/schema";
import { ResponsivePopover } from "@/components/clear/responsive-popover";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { useConfirm } from "@/components/clear/confirm-dialog";
import { MoneyInput } from "@/components/clear/money-input";
import { RecurringClient } from "@/components/settings/recurring/recurring-client";
import type { BillControl } from "@/lib/bill-groups";
import { formatEur } from "@/lib/format";
import { parseMoneyInput } from "@/lib/money-input";
import type { UnrecordedBill } from "@/lib/record-bill-payment";
import { cn } from "@/lib/utils";

const PILL = "h-7 px-3 text-xs";

const send = (url: string, method: string, body: unknown) =>
  fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);

/**
 * The status on the right of a bill row, on Plan › Budget and Activity › Upcoming:
 * "auto" (Arca ticks it off from its match pattern), the black Paid pill (due or
 * overdue and no payment matched), "Paid?" for a bill Arca can't check (no pattern)
 * with Yes, paid · Not yet · Teach Arca the pattern, or a mint Paid pill for a bill
 * marked paid by hand, which takes the mark off again.
 *
 * A bill with a variable amount (`estimate` given) asks what was really paid before it
 * is marked, starting from the estimate: a paid month counts the exact amount.
 *
 * A mark is stored per financial month (bill_payments), like the old tick button. A mark
 * no movement backs offers to record the payment (lib/record-bill-payment.ts).
 * `onMark` stores it somewhere else instead (a debt with no linked bill marks its own
 * minimum, see app/debts/actions.ts); it resolves to whether the save worked.
 */
export function BillStatusControl({
  state,
  recurringItemId,
  month,
  item,
  estimate,
  onMark,
  income = false,
  onIncomeRow = false,
  tipAnchor = false,
}: {
  state: BillControl;
  /** The bill the mark is for; not needed with `onMark`. */
  recurringItemId?: number;
  /** The financial month (YYYY-MM) the mark is for. */
  month: string;
  /** Saves the mark instead of /api/recurring/payments. */
  onMark?: (paid: boolean) => Promise<boolean>;
  /** The item itself, for "Teach Arca the pattern" (only needed for "ask"). */
  item?: RecurringItem | null;
  /** Only for a variable amount: what to suggest as the exact one. Undefined marks in one tap. */
  estimate?: number | null;
  /** Money coming in: "Received" instead of "Paid". */
  income?: boolean;
  /** Sits on a mint income row: the auto chip turns white. */
  onIncomeRow?: boolean;
  /** Carries the billStatusControl tip's anchor. */
  tipAnchor?: boolean;
}) {
  const t = useTranslations("billStatus");
  const locale = useLocale();
  const router = useRouter();
  const confirm = useConfirm();
  // A mark in flight: shown (and the control disabled) until the refreshed page brings
  // a different state, so there is no flash back to the old one in between.
  const [optimistic, setOptimistic] = useState<{ from: BillControl; to: BillControl } | null>(null);
  const [askOpen, setAskOpen] = useState(false);
  const [teachOpen, setTeachOpen] = useState(false);
  // The second step of marking a variable bill: the popover asks for the exact amount.
  const [amountStep, setAmountStep] = useState(false);
  const variable = estimate !== undefined;
  const waiting = optimistic != null && optimistic.from === state;
  const shown = waiting ? optimistic.to : state;
  const pending = waiting;
  const anchor = tipAnchor ? { "data-tip-anchor": "billStatusControl" } : {};

  async function mark(paid: boolean, amount?: number) {
    setOptimistic({ from: state, to: paid ? "paid" : state });
    if (onMark) {
      if (!(await onMark(paid).catch(() => false))) setOptimistic(null);
      router.refresh();
      return;
    }
    const res = await send("/api/recurring/payments", paid ? "POST" : "DELETE", { recurringItemId, month, ...(paid && amount != null ? { amount } : {}) });
    if (!res?.ok) setOptimistic(null);
    const missing: UnrecordedBill | null = paid && res?.ok ? ((await res.json().catch(() => null))?.unrecorded ?? null) : null;
    // No movement shows this payment, so its money would be neither available nor spent:
    // offer to record it. The dialog is the app's own, so it outlives this row.
    if (missing) {
      const record = await confirm({
        title: t("record.title", { name: missing.name }),
        body: t("record.body", { amount: formatEur(missing.amount), date: new Intl.DateTimeFormat(locale, { day: "numeric", month: "long" }).format(new Date(`${missing.date}T12:00:00`)), account: missing.account?.label ?? "none" }),
        confirmLabel: t("record.confirm"),
        cancelLabel: t("record.cancel"),
      });
      if (record) await send("/api/recurring/payments/record", "POST", { recurringItemId, month });
    }
    router.refresh();
  }

  if (shown === "auto") {
    return (
      <span
        {...anchor}
        title={income ? t("autoIncomeHint") : t("autoHint")}
        className={cn(
          "inline-flex h-7 shrink-0 items-center rounded-full px-3 font-clear text-xs font-extrabold",
          onIncomeRow ? "bg-clear-card text-clear-mint-ink" : "bg-clear-stone text-clear-stone-ink",
        )}
      >
        {t("auto")}
      </span>
    );
  }

  if (shown === "paid") {
    return (
      <button
        {...anchor}
        type="button"
        disabled={pending}
        onClick={() => mark(false)}
        aria-label={income ? t("undoReceived") : t("undoPaid")}
        title={income ? t("undoReceived") : t("undoPaid")}
        className={cn(clearButtonVariants({ size: "sm" }), PILL, "bg-clear-mint text-clear-mint-ink hover:opacity-80")}
      >
        <IconCheck stroke={3} className="size-3.5" aria-hidden />
        {income ? t("received") : t("paid")}
      </button>
    );
  }

  const exactAmount = (
    <ExactAmountForm
      estimate={estimate ?? null}
      income={income}
      onSave={(amount) => {
        setAskOpen(false);
        void mark(true, amount);
      }}
    />
  );

  if (shown === "pay" && variable) {
    return (
      <ResponsivePopover
        open={askOpen}
        onOpenChange={setAskOpen}
        title={income ? t("exactIncomeTitle") : t("exactTitle")}
        className="w-72"
        trigger={
          <button
            {...anchor}
            type="button"
            disabled={pending}
            aria-haspopup="dialog"
            aria-label={income ? t("markReceived") : t("markPaid")}
            className={cn(clearButtonVariants({ size: "sm" }), PILL)}
          >
            {income ? t("received") : t("paid")}
          </button>
        }
      >
        {exactAmount}
      </ResponsivePopover>
    );
  }

  if (shown === "pay") {
    return (
      <button
        {...anchor}
        type="button"
        disabled={pending}
        onClick={() => mark(true)}
        aria-label={income ? t("markReceived") : t("markPaid")}
        className={cn(clearButtonVariants({ size: "sm" }), PILL)}
      >
        {income ? t("received") : t("paid")}
      </button>
    );
  }

  // "ask": Arca has no pattern for this bill, so the user says whether it is paid.
  const option =
    "flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-clear-row px-3 text-left text-[15px] font-bold text-clear-ink transition-colors hover:bg-clear-tile disabled:opacity-45";
  return (
    <>
      <ResponsivePopover
        open={askOpen}
        onOpenChange={(open) => {
          setAskOpen(open);
          if (open) setAmountStep(false);
        }}
        title={amountStep ? (income ? t("exactIncomeTitle") : t("exactTitle")) : income ? t("askIncomeTitle") : t("askTitle")}
        className={amountStep ? "w-72" : "w-64"}
        trigger={
          <button
            {...anchor}
            type="button"
            disabled={pending}
            aria-haspopup="dialog"
            className={cn(clearButtonVariants({ variant: "secondary", size: "sm" }), PILL, onIncomeRow && "bg-clear-card")}
          >
            {income ? t("askReceived") : t("ask")}
          </button>
        }
      >
        {amountStep ? exactAmount : <div className="flex flex-col gap-0.5">
          <button
            type="button"
            className={option}
            onClick={() => {
              if (variable) {
                setAmountStep(true);
                return;
              }
              setAskOpen(false);
              void mark(true);
            }}
          >
            <IconCircleCheck size={20} stroke={2} aria-hidden className="text-clear-positive" />
            {income ? t("yesReceived") : t("yesPaid")}
          </button>
          <button type="button" className={option} onClick={() => setAskOpen(false)}>
            <IconClock size={20} stroke={2} aria-hidden className="text-clear-muted" />
            {t("notYet")}
          </button>
          {item && (
            <button
              type="button"
              className={option}
              onClick={() => {
                setAskOpen(false);
                setTeachOpen(true);
              }}
            >
              <IconWand size={20} stroke={2} aria-hidden className="text-clear-ember-text" />
              <span className="flex min-w-0 flex-col">
                {t("teach")}
                <span className="text-[13px] font-semibold text-clear-muted">{t("teachHint")}</span>
              </span>
            </button>
          )}
        </div>}
      </ResponsivePopover>
      {item && teachOpen && (
        <RecurringClient action="edit" item={item} open focusField="matchPattern" onOpenChange={(v) => setTeachOpen(v)} />
      )}
    </>
  );
}

/** "How much was it?": the exact amount of a variable bill, starting from its estimate. */
function ExactAmountForm({ estimate, income, onSave }: { estimate: number | null; income: boolean; onSave: (amount: number) => void }) {
  const t = useTranslations("billStatus");
  const id = useId();
  const [value, setValue] = useState(estimate != null ? String(estimate).replace(".", ",") : "");
  const amount = parseMoneyInput(value, { allowExpressions: true, allowNegative: false });
  // The "Yes, paid" button this step replaces had the focus; hand it to the amount.
  useEffect(() => {
    const input = document.getElementById(id);
    if (input instanceof HTMLInputElement) {
      input.focus();
      input.select();
    }
  }, [id]);
  return (
    <form
      className="flex flex-col gap-2.5 p-2 font-clear"
      onSubmit={(e) => {
        e.preventDefault();
        if (amount != null) onSave(amount);
      }}
    >
      <label htmlFor={id} className="text-[15px] font-bold text-clear-ink">{income ? t("exactIncomeTitle") : t("exactTitle")}</label>
      <MoneyInput id={id} value={value} onChange={setValue} allowNegative={false} describedBy={`${id}-hint`} />
      <span id={`${id}-hint`} className="text-[13px] text-clear-muted">{t("exactHint")}</span>
      <button type="submit" disabled={amount == null} className={clearButtonVariants()}>
        <IconCheck stroke={3} aria-hidden />
        {income ? t("exactSaveIncome") : t("exactSave")}
      </button>
    </form>
  );
}
