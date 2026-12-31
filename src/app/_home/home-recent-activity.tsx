"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Amount } from "@/components/clear/amount";
import { ClearCard, ClearCardHeader, ClearCardLink } from "@/components/clear/card";
import { StatusDot } from "@/components/clear/chip";
import { Icon } from "@/components/icon";
import { resolveTransactionIcon } from "@/lib/auto-brand";
import { displayCase } from "@/lib/display-case";
import { resolveDisplayName } from "@/lib/friendly-names";
import { isSavingsCategory } from "@/lib/money-kind";
import { isTransferType } from "@/lib/transfer-types";
import { cn } from "@/lib/utils";
import { TransactionPanelSheet } from "@/app/transactions/_activity/transaction-panel-sheet";
import type { Category, Goal } from "@/db/schema";
import type { TransactionDetail } from "@/app/transactions/transaction-types";

type Status = "toReview" | "recurring" | "transfer" | "paidBack" | "booked";

const STATUS_DOT: Record<Status, string> = {
  toReview: "var(--clr-ember)",
  recurring: "var(--clr-info-fill)",
  transfer: "var(--clr-muted)",
  paidBack: "var(--clr-positive-fill)",
  booked: "var(--clr-placeholder)",
};

function statusOf(t: TransactionDetail): Status {
  if (t.isInternalTransfer) return "transfer";
  if (t.categoryId == null && !t.isSplit) return "toReview";
  if (t.isReimbursement) return "paidBack";
  if (t.recurringItemId != null) return "recurring";
  return "booked";
}

// Desktop table columns; phones show the same row as icon, name + meta, amount. The
// table follows the card, not the viewport: it only lays out once the card is wide
// enough (container query), so a half-width card never clips a column.
const COLUMNS = "@[40rem]:grid-cols-[minmax(110px,2fr)_minmax(0,1.2fr)_max-content_max-content_128px]";

/**
 * Home's recent activity: the latest transactions as a table on desktop and a list on
 * phones. A row opens the shared transaction panel in a sheet, right here.
 */
export function HomeRecentActivity({
  recent,
  categories,
  savingsGoals,
}: {
  recent: TransactionDetail[];
  categories: Category[];
  savingsGoals: Goal[];
}) {
  const t = useTranslations("home.activity");
  const tTypes = useTranslations("moneyMoves.types");
  const tTags = useTranslations("activity.tags");
  const locale = useLocale();
  const [detailRow, setDetailRow] = useState<TransactionDetail | null>(null);
  // Category changes made in the panel show here at once, before the page refreshes.
  const [categoryOverrides, setCategoryOverrides] = useState<Map<number, number | null>>(new Map());

  function resolveRow(row: TransactionDetail): TransactionDetail {
    if (!categoryOverrides.has(row.id)) return row;
    const overrideId = categoryOverrides.get(row.id) ?? null;
    const cat = categories.find((c) => c.id === overrideId);
    return {
      ...row,
      categoryId: overrideId,
      categoryName: cat?.name ?? null,
      categoryColor: cat?.color ?? null,
      categoryIcon: cat?.icon ?? null,
      categoryBudgetType: cat?.budgetType ?? null,
      categoryGroup: cat?.group ?? null,
    };
  }

  const shortDate = (d: string) => new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).format(new Date(`${d}T12:00:00`));
  const rows = recent.map(resolveRow);

  return (
    <ClearCard aria-labelledby="home-activity-title" className="@container">
      <ClearCardHeader
        title={<span id="home-activity-title">{t("title")}</span>}
        action={<ClearCardLink href="/transactions">{t("all")}</ClearCardLink>}
      />

      {rows.length === 0 ? (
        <p className="m-0 text-sm text-clear-muted">{t("empty")}</p>
      ) : (
        <div className="overflow-x-auto">
          <div className="flex flex-col @[40rem]:min-w-[524px]">
            <div aria-hidden className={cn("hidden h-11 items-center gap-2.5 rounded-clear-row bg-clear-tile px-3.5 text-[13px] font-bold whitespace-nowrap text-clear-ink-2 @[40rem]:grid", COLUMNS)}>
              <span>{t("transaction")}</span>
              <span>{t("category")}</span>
              <span>{t("statusColumn")}</span>
              <span>{t("date")}</span>
              <span className="text-right">{t("amount")}</span>
            </div>
            {rows.map((row) => {
              const icon = resolveTransactionIcon(row);
              const status = statusOf(row);
              const category = row.isInternalTransfer
                ? isTransferType(row.transferType) ? tTypes(row.transferType) : t("status.transfer")
                : row.categoryName ?? t("noCategory");
              const income = row.direction === "income";
              // A savings row is money set aside, not spent: it never shows a month.
              const budgetMonth =
                (income || (row.direction === "expense" && !!row.fundsMonthManual)) &&
                !row.isInternalTransfer &&
                !row.isReimbursement &&
                !isSavingsCategory(row.categoryGroup)
                  ? row.fundsMonth
                  : null;
              return (
                <button
                  key={row.id}
                  type="button"
                  onClick={() => setDetailRow(row)}
                  className={cn(
                    "grid min-h-16 w-full cursor-pointer grid-cols-[1fr_auto] items-center gap-3 border-b @max-[21rem]:grid-cols-1 @max-[21rem]:gap-0.5 @max-[21rem]:py-2 border-clear-ground px-2 text-left font-clear text-clear-ink transition-colors last:border-b-0 hover:rounded-clear-row hover:bg-clear-tile @[40rem]:gap-2.5 @[40rem]:px-3.5",
                    COLUMNS,
                  )}
                >
                  <span className="flex min-w-0 items-center gap-3">
                    <Icon iconKey={icon.iconKey} color={icon.color} background={icon.background} initials={icon.initials} size="md" soft />
                    <span className="flex min-w-0 flex-col">
                      <span className="text-[15px] leading-snug font-bold break-words whitespace-normal">{displayCase(resolveDisplayName(row))}</span>
                      <span className="text-[13px] leading-snug break-words whitespace-normal text-clear-muted">
                        <span className="@[40rem]:hidden">{category} · {shortDate(row.date)}</span>
                        {!!row.isProvisional && <span className="font-bold text-clear-butter-ink"> · {tTags("provisional")}</span>}
                        {budgetMonth && (
                          <span className="font-bold text-clear-butter-ink"> · {t(income ? "countsIn" : "countsInBudget", { month: new Intl.DateTimeFormat(locale, { month: "long" }).format(new Date(`${budgetMonth}-01T12:00:00`)) })}</span>
                        )}
                        <span className="hidden @[40rem]:inline">{row.bankName ?? ""}</span>
                      </span>
                    </span>
                  </span>
                  <span className={cn("hidden truncate text-sm font-semibold @[40rem]:block", status === "toReview" ? "text-clear-ember-text" : "text-clear-ink-2")}>
                    {category}
                  </span>
                  <span className="hidden whitespace-nowrap @[40rem]:block">
                    <StatusDot color={STATUS_DOT[status]}>{t(`status.${status}`)}</StatusDot>
                  </span>
                  <span className="hidden text-sm whitespace-nowrap text-clear-ink-2 @[40rem]:block">{shortDate(row.date)}</span>
                  <span className="text-right @max-[21rem]:pl-[3.25rem] @max-[21rem]:text-left">
                    <Amount
                      value={income ? row.amount : -row.amount}
                      sign="always"
                      splitCents={false}
                      className={cn("text-[15px] tracking-[-0.01em]", income && "text-clear-positive")}
                    />
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <TransactionPanelSheet
        row={detailRow}
        categories={categories}
        savingsGoals={savingsGoals}
        onClose={() => setDetailRow(null)}
        onCategorized={(_prev, _name, newId) => {
          if (detailRow) setCategoryOverrides((m) => new Map(m).set(detailRow.id, newId));
        }}
      />
    </ClearCard>
  );
}
