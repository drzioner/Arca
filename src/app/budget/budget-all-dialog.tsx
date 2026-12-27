"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { IconSearch } from "@tabler/icons-react";
import { cn } from "@/lib/utils";
import { currencySymbol, formatEurWhole } from "@/lib/format";
import { parseMoneyInput } from "@/lib/money-input";
import type { BudgetOverview } from "@/lib/budget-overview";
import type { FreeMoneyState } from "@/lib/free-money";
import { computeFreeBreakdown } from "@/lib/free-money-calc";
import { saveAllCategoryBudgetsAction } from "@/app/actions/budget-settings";
import { Icon } from "@/components/icon";
import { ClearDialogHeader } from "@/components/clear/dialog-chrome";
import { ClearInput } from "@/components/clear/field";
import { MoneyTextInput } from "@/components/clear/money-input";
import { MoneyText } from "@/components/clear/money";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { BudgetDialog } from "./budget-dialog";

const parseAmount = (value: string) => parseMoneyInput(value, { allowExpressions: false, allowNegative: false }) ?? 0;

function normalize(value: string) {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
}

/** Plan › Budget: edit every category budget on one screen — the budgeted categories
 *  first, the rest searchable, one input each. One Save writes them all (existing
 *  budget_targets storage through the server action), with a live total and the
 *  resulting "Libre hasta el próximo pago"; each category also offers its three-month
 *  average in one tap. */
export function BudgetAllDialog({
  open,
  onOpenChange,
  data,
  freeState,
  averages,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  data: BudgetOverview;
  freeState: FreeMoneyState | null;
  averages: Record<number, number>;
}) {
  const t = useTranslations("budget.all");
  const router = useRouter();
  const [draft, setDraft] = useState<Record<number, string>>({});
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    // Keep stored decimals as they are: saving only changed rows must not round them.
    setDraft(Object.fromEntries(data.categories.map((c) => [c.categoryId, c.budget != null && c.budget > 0 ? String(c.budget) : ""])));
    setQuery("");
    setError(null);
  }, [open, data.categories]);

  const ordered = useMemo(() => {
    const children = new Map<number, typeof data.categories>();
    for (const c of data.categories) {
      if (c.parentCategoryId == null) continue;
      children.set(c.parentCategoryId, [...(children.get(c.parentCategoryId) ?? []), c]);
    }
    const list = data.categories
      .filter((c) => c.parentCategoryId == null)
      .flatMap((c) => [c, ...(children.get(c.categoryId) ?? [])]);
    const seen = new Set(list.map((c) => c.categoryId));
    const all = [...list, ...data.categories.filter((c) => !seen.has(c.categoryId))];
    // The saved budgets decide the order, so typing in an unbudgeted category does not
    // make its row jump while the person is still typing.
    const budgeted = all.filter((c) => (c.budget ?? 0) > 0);
    const rest = all.filter((c) => !budgeted.includes(c));
    return [...budgeted, ...rest];
  }, [data.categories]);

  const matches = normalize(query.trim());
  const visible = ordered.filter((c) => !matches || normalize(c.categoryName).includes(matches));
  const total = data.categories.reduce((s, c) => s + parseAmount(draft[c.categoryId] ?? ""), 0);

  const resultingFree = useMemo(() => {
    if (!freeState) return null;
    const limits = Object.fromEntries(data.categories.map((c) => [c.categoryId, parseAmount(draft[c.categoryId] ?? "")]));
    return computeFreeBreakdown({
      categories: freeState.categories,
      limits,
      accounts: freeState.accounts,
      bills: freeState.bills,
      planReservation: freeState.breakdown.planReservation,
      hasOverall: freeState.hasOverall,
      recurringMode: freeState.recurringMode,
    });
  }, [data.categories, draft, freeState]);

  async function save() {
    if (saving) return;
    setSaving(true);
    setError(null);
    const targets: { categoryId: number; amount: number }[] = [];
    for (const c of data.categories) {
      const raw = draft[c.categoryId] ?? "";
      if (raw.trim() === "") {
        targets.push({ categoryId: c.categoryId, amount: 0 });
        continue;
      }
      const amount = parseMoneyInput(raw, { allowExpressions: false, allowNegative: false });
      // An unparseable amount is an error, never a zero that would delete the budget.
      if (amount == null) {
        setSaving(false);
        setError(t("error"));
        return;
      }
      targets.push({ categoryId: c.categoryId, amount });
    }
    const res = await saveAllCategoryBudgetsAction(targets);
    setSaving(false);
    if (res.error) {
      setError(res.error === "month_closed" ? t("monthClosed") : t("error"));
      return;
    }
    onOpenChange(false);
    router.refresh();
  }

  const field = "flex h-10 w-[110px] shrink-0 items-center gap-1 rounded-clear-row border-[1.5px] border-transparent bg-clear-tile px-2.5 transition-colors focus-within:border-clear-ink";

  return (
    <BudgetDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("title")}
      titleId="budget-all-title"
      divider
      header={
        <ClearDialogHeader
          titleId="budget-all-title"
          title={t("title")}
          subtitle={t("subtitle")}
          onClose={() => onOpenChange(false)}
          closeLabel={t("close")}
        />
      }
      footer={
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="mr-auto flex min-w-0 flex-col gap-0.5">
            <span className="text-[13px] text-clear-muted"><MoneyText>{t("total", { amount: formatEurWhole(total) })}</MoneyText></span>
            {resultingFree && (
              <span className={cn("text-[13px] font-bold tabular-nums", resultingFree.amount < 0 && "text-clear-negative")}>
                {resultingFree.amount >= 0
                  ? <MoneyText>{t("resultFree", { amount: formatEurWhole(resultingFree.amount) })}</MoneyText>
                  : <MoneyText>{t("resultShort", { amount: formatEurWhole(resultingFree.shortfall) })}</MoneyText>}
              </span>
            )}
          </div>
          <button type="button" onClick={() => onOpenChange(false)} className={clearButtonVariants({ variant: "secondary" })}>
            {t("cancel")}
          </button>
          <button type="button" disabled={saving} onClick={() => void save()} className={clearButtonVariants()}>
            {saving ? t("saving") : t("save")}
          </button>
        </div>
      }
    >
      {error && (
        <p role="alert" className="m-0 rounded-clear-tile bg-clear-peach px-4 py-3 text-[13px] font-semibold text-clear-peach-ink">
          {error}
        </p>
      )}
      <div className="relative">
        <IconSearch size={18} stroke={2} aria-hidden className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-clear-muted" />
        <ClearInput
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("search")}
          aria-label={t("search")}
          className="pl-10"
        />
      </div>
      <div className="flex flex-col gap-2">
        {visible.length === 0 ? (
          <p className="m-0 py-6 text-center text-sm text-clear-muted">{t("noMatches")}</p>
        ) : visible.map((cat) => {
          const value = draft[cat.categoryId] ?? "";
          const avg = averages[cat.categoryId] ?? 0;
          const id = `budget-all-${cat.categoryId}`;
          return (
            <div key={cat.categoryId} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-clear-row bg-clear-card p-2.5 ring-1 ring-clear-line">
              <Icon iconKey={cat.icon} color={cat.color} size="md" soft />
              <span className="flex min-w-0 flex-[1_1_8rem] flex-col gap-0.5">
                <label htmlFor={id} className={cn("text-sm leading-snug font-bold break-words", cat.parentCategoryId != null && "pl-1")}>{cat.categoryName}</label>
                {avg > 0 && (
                  <span className="flex flex-wrap items-center gap-1.5 text-xs text-clear-muted">
                    <span><MoneyText>{t("average", { amount: formatEurWhole(avg) })}</MoneyText></span>
                    <button
                      type="button"
                      onClick={() => setDraft((d) => ({ ...d, [cat.categoryId]: String(avg) }))}
                      className="inline-flex cursor-pointer items-center rounded-full bg-clear-mint px-2.5 py-0.5 text-xs font-extrabold text-clear-mint-ink hover:opacity-85"
                    >
                      <MoneyText>{t("useAverage", { amount: formatEurWhole(avg) })}</MoneyText>
                    </button>
                  </span>
                )}
              </span>
              <span className={cn(field, "ml-auto")}>
                <span aria-hidden className="text-sm font-bold text-clear-muted">{currencySymbol()}</span>
                <MoneyTextInput
                  id={id}
                  placeholder="0"
                  value={value}
                  onChange={(next) => setDraft((d) => ({ ...d, [cat.categoryId]: next }))}
                  allowExpressions={false}
                  allowNegative={false}
                  className="w-full min-w-0 border-none bg-transparent p-0 text-right text-[15px] font-extrabold tabular-nums text-clear-ink outline-none placeholder:text-clear-placeholder"
                />
              </span>
            </div>
          );
        })}
      </div>
    </BudgetDialog>
  );
}
