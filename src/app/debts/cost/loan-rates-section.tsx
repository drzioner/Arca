"use client";

import { useState } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { IconAlertTriangle, IconBuildingBank, IconInfoCircle } from "@tabler/icons-react";
import { Amount } from "@/components/clear/amount";
import { ClearButton } from "@/components/clear/button";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { ClearCard, ClearCardHeader, ClearTile } from "@/components/clear/card";
import { ClearChip } from "@/components/clear/chip";
import { IconTile } from "@/components/clear/icon-tile";
import { MoneyText } from "@/components/clear/money";
import { Segmented } from "@/components/clear/segmented";
import { ClearSelect } from "@/components/settings/accounts/clear-select";
import {
  BANK_RATES_DATASET_ID,
  BANK_RATES_LICENSE,
  availableProducts,
  compareLoanToBankRates,
  type BankRatesSnapshot,
  type ComparableLoan,
  type RefinanceProduct,
} from "@/lib/bank-rates";
import { formatRate } from "@/lib/debt-rate";
import { formatEurWhole } from "@/lib/format";
import { cn } from "@/lib/utils";

const LABEL = "text-[13px] font-bold text-clear-ink-2";
const LOWEST_VISIBLE = 5;

function useDayLabel() {
  const fmt = new Intl.DateTimeFormat(useLocale(), { day: "numeric", month: "short", year: "numeric" });
  return (day: string) => fmt.format(new Date(`${day}T12:00:00`));
}

/**
 * Compares a loan's E.A. against observed bank lending rates from Superintendencia
 * Financiera (datos.gov.co dataset qzsc-9esp) and estimates refinancing savings for the
 * remaining balance and term. Shows no saving when observed data is missing or stale.
 */
export function LoanRatesSection({
  loans,
  bankRates,
  today,
  initialLoanId,
}: {
  loans: ComparableLoan[];
  bankRates: BankRatesSnapshot | null;
  /** Today in Colombia, YYYY-MM-DD. */
  today: string;
  initialLoanId: number | null;
}) {
  const t = useTranslations("cardCost.loanRates");
  const locale = useLocale();
  const dayLabel = useDayLabel();
  const products = availableProducts(bankRates);
  const [loanId, setLoanId] = useState<number | null>(initialLoanId ?? loans[0]?.id ?? null);
  const [selectedProduct, setSelectedProduct] = useState<RefinanceProduct>(products[0] ?? "free_investment");
  const [showAll, setShowAll] = useState(false);

  const loan = loans.find((item) => item.id === loanId) ?? loans[0] ?? null;
  const activeProduct = products.includes(selectedProduct) ? selectedProduct : (products[0] ?? "free_investment");
  const percent = (rate: number) => formatRate(rate, locale, 2);

  if (!loan) {
    return (
      <ClearCard className="items-start">
        <IconTile tone="sky">
          <IconBuildingBank stroke={1.9} />
        </IconTile>
        <ClearCardHeader title={t("title")} subtitle={t("emptyLoans")} />
        <Link href="/debts" className={cn(clearButtonVariants({ variant: "surface" }), "no-underline")}>
          {t("goToDebts")}
        </Link>
      </ClearCard>
    );
  }

  const comparison = compareLoanToBankRates(loan, bankRates, activeProduct, today);
  const visibleRows = showAll ? comparison.rows : comparison.rows.slice(0, LOWEST_VISIBLE);

  return (
    <ClearCard aria-label={t("title")}>
      <ClearCardHeader title={t("title")} subtitle={t("subtitle")} />

      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5 lg:max-w-md">
          <span id="loan-rates-select" className={LABEL}>
            {t("loanLabel")}
          </span>
          {loans.length > 1 ? (
            <ClearSelect
              value={loan.id}
              onChange={(next) => {
                setLoanId(next);
                setShowAll(false);
              }}
              ariaLabelledBy="loan-rates-select"
              options={loans.map((item) => ({ value: item.id, label: `${item.name} (${percent(item.ea)}% E.A.)` }))}
            />
          ) : (
            <div className="flex min-h-12 items-center rounded-clear-row bg-clear-tile px-4 text-[15px] font-bold text-clear-ink">
              {loan.name}
            </div>
          )}
        </div>

        {comparison.status === "ready" && products.length > 1 && (
          <div className="flex flex-col gap-1.5">
            <span className={LABEL}>{t("productLabel")}</span>
            <Segmented
              label={t("productLabel")}
              surface="tile"
              value={activeProduct}
              onChange={(next) => {
                setSelectedProduct(next);
                setShowAll(false);
              }}
              items={products.map((product) => ({ value: product, label: t(`products.${product}`) }))}
            />
          </div>
        )}
      </div>

      {/* Current loan baseline: E.A., remaining balance and remaining term */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
        <ClearTile className="flex flex-col gap-1">
          <span className="text-[13px] font-semibold text-clear-ink-2">{t("yourRate")}</span>
          <span className="text-lg font-extrabold tabular-nums">{t("eaValue", { rate: percent(loan.ea) })}</span>
        </ClearTile>
        <ClearTile className="flex flex-col gap-1">
          <span className="text-[13px] font-semibold text-clear-ink-2">{t("remainingBalance")}</span>
          <Amount value={loan.remainingBalance} whole sign="none" splitCents={false} className="text-lg" />
        </ClearTile>
        <ClearTile className="flex flex-col gap-1">
          <span className="text-[13px] font-semibold text-clear-ink-2">{t("remainingTerm")}</span>
          <span className="text-lg font-extrabold tabular-nums">{t("months", { count: loan.monthsRemaining })}</span>
        </ClearTile>
      </div>

      {comparison.status === "missing" && (
        <div role="note" className="flex items-start gap-3 rounded-clear-tile bg-clear-tile px-4 py-3.5 text-clear-ink-2">
          <IconInfoCircle aria-hidden size={18} stroke={2} className="mt-0.5 shrink-0 text-clear-muted" />
          <span className="text-[13px] leading-[1.5] font-semibold">{t("missing")}</span>
        </div>
      )}

      {comparison.status === "stale" && comparison.asOfDate && (
        <div role="note" className="flex items-start gap-3 rounded-clear-tile bg-clear-butter px-4 py-3.5 text-clear-butter-ink">
          <IconAlertTriangle aria-hidden size={18} stroke={2} className="mt-0.5 shrink-0" />
          <span className="text-[13px] leading-[1.5] font-semibold">
            {t("stale", { date: dayLabel(comparison.asOfDate) })}
          </span>
        </div>
      )}

      {comparison.status === "ready" && (
        <>
          {comparison.best ? (
            <div className="flex flex-col gap-3 rounded-clear-tile bg-clear-mint p-4 text-clear-mint-ink">
              <p className="m-0 text-sm leading-normal font-bold">
                {t("bestSummary", {
                  loanEa: percent(loan.ea),
                  bank: comparison.best.bank,
                  bankEa: percent(comparison.best.observedEa),
                })}
              </p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-0.5">
                  <span className="text-xs font-semibold opacity-80">{t("estimatedMonthly")}</span>
                  <div className="flex flex-wrap items-baseline gap-2">
                    <Amount value={comparison.best.estimatedMonthly} whole estimated sign="none" splitCents={false} className="text-xl" />
                    {comparison.best.monthlySaved > 0 && (
                      <span className="text-[13px] font-bold">
                        <MoneyText>{t("monthlyLess", { amount: formatEurWhole(comparison.best.monthlySaved) })}</MoneyText>
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex flex-col gap-0.5">
                  <span className="text-xs font-semibold opacity-80">{t("estimatedInterestSaved")}</span>
                  <Amount value={comparison.best.interestSaved} whole estimated sign="none" splitCents={false} className="text-xl" />
                </div>
              </div>
            </div>
          ) : comparison.rows.length > 0 ? (
            <ClearTile>
              <p className="m-0 text-sm leading-normal font-semibold text-clear-ink-2">
                {t("alreadyLowest", {
                  loanEa: percent(loan.ea),
                  bank: comparison.rows[0].bank,
                  bankEa: percent(comparison.rows[0].observedEa),
                })}
              </p>
            </ClearTile>
          ) : (
            <ClearTile>
              <p className="m-0 text-sm text-clear-ink-2">{t("noProductRows")}</p>
            </ClearTile>
          )}

          {visibleRows.length > 0 && (
            <div className="flex flex-col gap-3">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[540px] border-collapse text-left">
                  <thead>
                    <tr className="rounded-clear-row bg-clear-tile text-xs font-bold text-clear-ink-2">
                      <th scope="col" className="rounded-l-clear-row px-3.5 py-2.5">
                        {t("columns.bank")}
                      </th>
                      <th scope="col" className="px-3.5 py-2.5 text-right">
                        {t("columns.observedEa")}
                      </th>
                      <th scope="col" className="px-3.5 py-2.5 text-right">
                        {t("columns.monthlyInstalment")}
                      </th>
                      <th scope="col" className="rounded-r-clear-row px-3.5 py-2.5 text-right">
                        {t("columns.interestSaved")}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleRows.map((row) => (
                      <tr key={`${row.product}-${row.bank}`} className="border-b border-clear-ground last:border-b-0">
                        <td className="px-3.5 py-3 text-sm font-bold text-clear-ink">{row.bank}</td>
                        <td className="px-3.5 py-3 text-right">
                          <div className="inline-flex items-center justify-end gap-2">
                            <span className="text-sm font-bold tabular-nums">{t("eaValue", { rate: percent(row.observedEa) })}</span>
                            {row.hasSaving && (
                              <ClearChip tone="mint">
                                {t("rateDelta", { diff: percent(row.rateDiffEa) })}
                              </ClearChip>
                            )}
                          </div>
                        </td>
                        <td className="px-3.5 py-3 text-right">
                          <div className="flex flex-col items-end gap-0.5">
                            <Amount value={row.estimatedMonthly} whole estimated sign="none" splitCents={false} className="text-sm" />
                            {row.monthlySaved > 0 && (
                              <span className="text-xs font-semibold text-clear-positive">
                                <MoneyText>{t("monthlyLess", { amount: formatEurWhole(row.monthlySaved) })}</MoneyText>
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-3.5 py-3 text-right">
                          {row.hasSaving ? (
                            <Amount value={row.interestSaved} whole estimated sign="none" splitCents={false} className="text-sm text-clear-positive" />
                          ) : (
                            <span className="text-xs font-semibold text-clear-muted">{t("noSaving")}</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {comparison.rows.length > LOWEST_VISIBLE && (
                <div>
                  <ClearButton variant="surface" size="sm" onClick={() => setShowAll((prev) => !prev)} aria-expanded={showAll}>
                    {showAll ? t("showLowest", { count: LOWEST_VISIBLE }) : t("showAll", { count: comparison.rows.length })}
                  </ClearButton>
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* Disclaimer, source, observation dates and CC BY-SA 4.0 attribution */}
      <div className="flex items-start gap-3 rounded-clear-tile bg-clear-tile px-4 py-3.5">
        <IconInfoCircle aria-hidden size={18} stroke={2} className="mt-0.5 shrink-0 text-clear-muted" />
        <div className="flex flex-col gap-1.5 text-[13px] leading-[1.5] text-clear-ink-2">
          <span className="font-bold text-clear-ink">{t("disclaimer")}</span>
          <span>
            {comparison.fromDate && comparison.asOfDate
              ? t("sourceWithDates", {
                  dataset: BANK_RATES_DATASET_ID,
                  from: dayLabel(comparison.fromDate),
                  to: dayLabel(comparison.asOfDate),
                  license: BANK_RATES_LICENSE,
                })
              : t("sourceNoDates", { dataset: BANK_RATES_DATASET_ID, license: BANK_RATES_LICENSE })}
          </span>
        </div>
      </div>
    </ClearCard>
  );
}
