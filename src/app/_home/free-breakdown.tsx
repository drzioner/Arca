"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { IconChevronDown } from "@tabler/icons-react";
import { ResponsivePopover } from "@/components/clear/responsive-popover";
import { MoneyText } from "@/components/clear/money";
import { Amount } from "@/components/clear/amount";
import { approx } from "@/lib/amount-mode";
import { formatEur, formatEurWhole } from "@/lib/format";
import type { FreeCategoryRow } from "@/lib/free-money-calc";

/** The breakdown behind "Libre hasta el próximo pago": what is in the accounts, the bills
 *  the forecast still pays before payday, each category's limit/spent/left and the figure. */
export function FreeBreakdown({
  accounts,
  bills,
  billsEstimated,
  planReserved = 0,
  amount,
  categories,
}: {
  accounts: number;
  bills: number;
  billsEstimated: boolean;
  planReserved?: number;
  amount: number;
  categories: FreeCategoryRow[];
}) {
  const t = useTranslations("home.hero.free");
  const [open, setOpen] = useState(false);
  const row = "flex items-start justify-between gap-3 text-sm";

  return (
    <ResponsivePopover
      open={open}
      onOpenChange={setOpen}
      title={t("breakdownTitle")}
      trigger={
        <button
          type="button"
          className="inline-flex cursor-pointer items-center gap-0.5 rounded-full text-[13px] font-bold text-clear-hero-ink-2 hover:text-clear-hero-ink"
        >
          {t("showBreakdown")}
          <IconChevronDown size={14} stroke={2.4} aria-hidden />
        </button>
      }
    >
      <div className="flex flex-col gap-3 p-2.5 font-clear text-clear-ink">
        <span className="text-sm font-bold">{t("breakdownTitle")}</span>
        <div className="flex flex-col gap-1.5">
          <div className={row}>
            <span className="text-clear-ink-2">{t("accounts")}</span>
            <span className="font-bold tabular-nums"><MoneyText>{formatEur(accounts)}</MoneyText></span>
          </div>
          <div className={row}>
            <span className="text-clear-ink-2">{t("bills")}</span>
            <span className="font-bold tabular-nums"><MoneyText>{approx(formatEur(bills), billsEstimated)}</MoneyText></span>
          </div>
          {planReserved > 0 && (
            <div className={row}>
              <span className="text-clear-ink-2">{t("planReserved")}</span>
              <span className="font-bold tabular-nums"><MoneyText>{formatEur(planReserved)}</MoneyText></span>
            </div>
          )}
        </div>
        {categories.length > 0 && (
          <div className="flex flex-col gap-1.5 border-t border-clear-line pt-2.5">
            <span className="text-xs font-bold text-clear-ink-2">{t("categories")}</span>
            {categories.map((c) => (
              <div key={c.categoryId} className="flex flex-col gap-0.5 rounded-clear-row bg-clear-tile px-2.5 py-2">
                <div className={row}>
                  <span className="truncate font-bold">{c.categoryName}</span>
                  <span className="shrink-0 font-bold tabular-nums"><MoneyText>{formatEurWhole(c.extra)}</MoneyText></span>
                </div>
                <span className="text-xs tabular-nums text-clear-ink-2">
                  <MoneyText>{t("categoryLine", { limit: formatEurWhole(c.limit), spent: formatEurWhole(c.spent), left: formatEurWhole(c.left) })}</MoneyText>
                </span>
                {c.left - c.extra > 0 && (
                  <span className="text-xs text-clear-ink-2">
                    <MoneyText>{t("inBills", { amount: formatEurWhole(c.left - c.extra) })}</MoneyText>
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
        <div className="flex items-center justify-between gap-3 border-t border-clear-line pt-2.5">
          <span className="text-sm font-bold">{t("total")}</span>
          <Amount value={amount} sign="auto" className="text-base" />
        </div>
      </div>
    </ResponsivePopover>
  );
}
