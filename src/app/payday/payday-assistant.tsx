"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import {
  IconAlertTriangle,
  IconArrowLeft,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconClock,
  IconExternalLink,
  IconPlus,
  IconShieldCheck,
  IconTrash,
  IconTrendingDown,
} from "@tabler/icons-react";
import { Amount } from "@/components/clear/amount";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { ClearCard } from "@/components/clear/card";
import { ClearChip } from "@/components/clear/chip";
import { useConfirm } from "@/components/clear/confirm-dialog";
import { MoneyText } from "@/components/clear/money";
import { MoneyTextInput } from "@/components/clear/money-input";
import { ClearProgress } from "@/components/clear/progress";
import { Icon } from "@/components/icon";
import { approx } from "@/lib/amount-mode";
import { debtExtraStep } from "@/lib/debt-simulate";
import { currencySymbol, formatEur, formatEurWhole } from "@/lib/format";
import { computeFreeBreakdown } from "@/lib/free-money-calc";
import { parseMoneyInput } from "@/lib/money-input";
import {
  buildShortfallLevers,
  collectChangedBudgetTargets,
  computePlannedReservation,
  perDayAmount,
  resolvePaydayExtras,
  roundForCurrency,
  simulatePaydayExtraDebt,
  type PaydayBillGroupKey,
  type PaydayItemStatus,
} from "@/lib/payday-plan-calc";
import type { PaydayAssistantData, PaydayCushionGoal } from "@/lib/payday-plan";
import { cn } from "@/lib/utils";
import {
  createEmergencyFundGoalAction,
  deletePaydayPlanAction,
  savePaydayPlanAction,
} from "@/app/actions/payday";

function parseAmount(raw: string): number {
  if (!raw.trim()) return 0;
  return parseMoneyInput(raw, { allowExpressions: false, allowNegative: false }) ?? 0;
}

function formatInput(amount: number, currency: string): string {
  const rounded = roundForCurrency(amount, currency);
  return rounded > 0 ? String(rounded) : "";
}

function StepBadge({ number }: { number: number }) {
  return (
    <span
      aria-hidden
      className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-clear-primary text-sm font-extrabold text-clear-primary-ink"
    >
      {number}
    </span>
  );
}

function StatusChip({ status, label }: { status: PaydayItemStatus; label: string }) {
  if (status === "none") return null;
  const tone = status === "done" ? "mint" : status === "partial" ? "butter" : "stone";
  const IconEl = status === "done" ? IconCheck : IconClock;
  return (
    <ClearChip tone={tone} icon={<IconEl size={13} stroke={2.6} aria-hidden />}>
      {label}
    </ClearChip>
  );
}

export function PaydayAssistant({ data }: { data: PaydayAssistantData }) {
  const t = useTranslations("payday");
  const locale = useLocale();
  const router = useRouter();
  const confirm = useConfirm();
  const { freeState, currency } = data;
  const existingPlan = freeState.plan;

  const shortDate = (date: string) =>
    new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).format(new Date(`${date}T12:00:00`));
  const fundsMonthName = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(
    new Date(`${freeState.fundsMonth}-15T12:00:00`),
  );

  // Step 1 & 2 collapsibles (bills start collapsed except when user opens them).
  const [showAccounts, setShowAccounts] = useState(false);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});

  // Step 3: category budgets (cycle override or default).
  const [budgetScope, setBudgetScope] = useState<"cycle" | "default">("cycle");
  const [showAllCategories, setShowAllCategories] = useState(false);
  const initialDraft = useMemo(() => {
    const map: Record<number, string> = {};
    for (const c of freeState.categories) {
      const effective = c.monthBudget ?? c.defaultBudget;
      map[c.categoryId] = effective > 0 ? String(roundForCurrency(effective, currency)) : "";
    }
    return map;
  }, [freeState.categories, currency]);
  const [budgetDraft, setBudgetDraft] = useState<Record<number, string>>(initialDraft);
  const [editedCategoryIds, setEditedCategoryIds] = useState<Set<number>>(() => new Set());

  function updateCategoryDraft(categoryId: number, value: string) {
    setBudgetDraft((d) => ({ ...d, [categoryId]: value }));
    setEditedCategoryIds((prev) => {
      if (prev.has(categoryId)) return prev;
      const next = new Set(prev);
      next.add(categoryId);
      return next;
    });
  }

  // Step 4: cushion goal + amount.
  const [goalsList, setGoalsList] = useState<PaydayCushionGoal[]>(data.savingsGoals);
  const [cushionGoalId, setCushionGoalId] = useState<number | null>(
    existingPlan?.cushionGoalId ?? data.defaultGoalId,
  );
  const [cushionEdited, setCushionEdited] = useState<boolean>(existingPlan != null);
  const [cushionText, setCushionText] = useState<string>(
    existingPlan
      ? formatInput(existingPlan.cushionAmount, currency)
      : formatInput(data.suggestedCushion, currency),
  );
  const [creatingGoal, setCreatingGoal] = useState(false);

  // Step 5: extra debt payment.
  const [extraDebtId, setExtraDebtId] = useState<number | null>(
    existingPlan?.extraDebtId ?? data.suggestedDebtId,
  );
  const [extraDebtEdited, setExtraDebtEdited] = useState<boolean>(existingPlan != null);
  const [extraDebtText, setExtraDebtText] = useState<string>(
    existingPlan
      ? formatInput(existingPlan.extraDebtAmount, currency)
      : formatInput(data.suggestedExtraDebt, currency),
  );

  // Save/delete state.
  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const typedCushionAmount = roundForCurrency(parseAmount(cushionText), currency);
  const typedExtraDebtAmount = roundForCurrency(parseAmount(extraDebtText), currency);

  // Live preview of Libre using the exact shared computeFreeBreakdown function.
  const draftLimits = useMemo(() => {
    const limits: Record<number, number> = {};
    for (const c of freeState.categories) {
      limits[c.categoryId] = roundForCurrency(parseAmount(budgetDraft[c.categoryId] ?? ""), currency);
    }
    return limits;
  }, [freeState.categories, budgetDraft, currency]);

  const draftMonthLimits = useMemo(() => {
    if (budgetScope !== "cycle") return undefined;
    const map: Record<number, number | null> = {};
    for (const c of freeState.categories) {
      map[c.categoryId] = draftLimits[c.categoryId];
    }
    return map;
  }, [budgetScope, freeState.categories, draftLimits]);

  // Base Libre before this cycle's new allocations (still excludes carried earlier-cycle goal balances).
  const baseBreakdown = useMemo(
    () =>
      computeFreeBreakdown({
        categories: freeState.categories,
        limits: draftLimits,
        monthLimits: draftMonthLimits,
        accounts: freeState.accounts,
        bills: freeState.bills,
        planReservation: freeState.carriedCushionReserved,
        hasOverall: freeState.hasOverall,
        recurringMode: freeState.recurringMode,
      }),
    [
      freeState.categories,
      draftLimits,
      draftMonthLimits,
      freeState.accounts,
      freeState.bills,
      freeState.carriedCushionReserved,
      freeState.hasOverall,
      freeState.recurringMode,
    ],
  );

  // Unedited suggestions automatically drop to 0 whenever Libre would be <= 0.
  const { cushionAmount, extraDebtAmount } = useMemo(
    () =>
      resolvePaydayExtras({
        baseFree: baseBreakdown.amount,
        suggestedCushion: data.suggestedCushion,
        suggestedExtraDebt: data.suggestedExtraDebt,
        cushionEdited,
        extraDebtEdited,
        typedCushion: typedCushionAmount,
        typedExtraDebt: typedExtraDebtAmount,
      }),
    [
      baseBreakdown.amount,
      data.suggestedCushion,
      data.suggestedExtraDebt,
      cushionEdited,
      extraDebtEdited,
      typedCushionAmount,
      typedExtraDebtAmount,
    ],
  );

  const displayedCushionText = cushionEdited ? cushionText : formatInput(cushionAmount, currency);
  const displayedExtraDebtText = extraDebtEdited ? extraDebtText : formatInput(extraDebtAmount, currency);

  // Match progress for the selected goal/debt even BEFORE a plan exists so preview equals saved.
  const cushionMatch =
    cushionGoalId != null
      ? (data.previewMatches.cushionByGoal[cushionGoalId] ?? data.previewMatches.cushionNoGoal)
      : data.previewMatches.cushionNoGoal;
  const matchedCushionDone = cushionMatch.done;
  const unlinkedHeldCapped =
    cushionAmount > 0
      ? Math.min(
          Math.max(0, data.previewMatches.unlinkedHeldInCycle),
          Math.max(0, cushionAmount - Math.max(0, cushionMatch.goalDoneInCycle)),
        )
      : 0;
  const matchedCushionHeld = roundForCurrency(cushionMatch.held + unlinkedHeldCapped, currency);
  const matchedExtraDone = extraDebtId != null ? (data.previewMatches.extraDebtById[extraDebtId] ?? 0) : 0;
  const matchedExtraLogged = extraDebtId != null ? (data.previewMatches.extraDebtLoggedById[extraDebtId] ?? 0) : 0;
  const extraDebtUnrecorded = matchedExtraLogged > matchedExtraDone + 0.005;

  const reservation = useMemo(
    () =>
      computePlannedReservation({
        cushionAmount,
        cushionDone: cushionAmount > 0 ? matchedCushionDone : 0,
        cushionHeldInAccounts: matchedCushionHeld,
        extraDebtAmount,
        extraDebtDone: extraDebtAmount > 0 ? matchedExtraDone : 0,
      }),
    [cushionAmount, matchedCushionDone, matchedCushionHeld, extraDebtAmount, matchedExtraDone],
  );

  const liveBreakdown = useMemo(
    () =>
      computeFreeBreakdown({
        categories: freeState.categories,
        limits: draftLimits,
        monthLimits: draftMonthLimits,
        accounts: freeState.accounts,
        bills: freeState.bills,
        planReservation: reservation.totalReserved,
        hasOverall: freeState.hasOverall,
        recurringMode: freeState.recurringMode,
      }),
    [
      freeState.categories,
      draftLimits,
      draftMonthLimits,
      freeState.accounts,
      freeState.bills,
      reservation.totalReserved,
      freeState.hasOverall,
      freeState.recurringMode,
    ],
  );

  const dailyFree = perDayAmount(liveBreakdown.amount, data.daysLeft, currency);
  const isShort = liveBreakdown.amount < 0;

  // Dynamic shortfall levers based on the user's current draft budgets & live bills.
  const levers = useMemo(
    () =>
      buildShortfallLevers({
        bills: data.allBills,
        categories: freeState.categories.map((c) => ({
          categoryId: c.categoryId,
          categoryName: c.categoryName,
          limit: draftMonthLimits ? (draftMonthLimits[c.categoryId] ?? 0) : (c.monthBudget ?? draftLimits[c.categoryId] ?? 0),
          avg3: c.avg3,
          configKey: data.categoryConfigKeys[c.categoryId] ?? null,
          hasRecurringBills: c.pendingBills > 0 || c.recurring > 0,
        })),
        freeContext: {
          categories: freeState.categories,
          limits: draftLimits,
          monthLimits: draftMonthLimits,
          accounts: freeState.accounts,
          bills: freeState.bills,
          planReservation: reservation.totalReserved,
          hasOverall: freeState.hasOverall,
          recurringMode: freeState.recurringMode,
        },
      }),
    [
      data.allBills,
      data.categoryConfigKeys,
      freeState.categories,
      freeState.accounts,
      freeState.bills,
      freeState.hasOverall,
      freeState.recurringMode,
      draftLimits,
      draftMonthLimits,
      reservation.totalReserved,
    ],
  );

  // Extra-debt simulation using the same rollover mode for base and scenario.
  const selectedDebt = data.debts.find((d) => d.id === extraDebtId) ?? null;
  const simResult = useMemo(
    () =>
      simulatePaydayExtraDebt({
        simDebts: data.simDebts,
        selectedDebtId: selectedDebt?.id ?? null,
        extraDebtAmount,
        currency,
      }),
    [selectedDebt, data.simDebts, extraDebtAmount, currency],
  );

  // Emergency cushion months covered before and after the planned addition.
  const cushionPreview = useMemo(() => {
    const concept = data.emergencyCushion;
    if (!concept || !(concept.monthlySpending > 0)) return null;
    const projectedSavings = concept.liquidSavings + cushionAmount;
    const projectedMonths = Math.round((projectedSavings / concept.monthlySpending) * 10) / 10;
    return {
      ...concept,
      projectedSavings,
      projectedMonths,
    };
  }, [data.emergencyCushion, cushionAmount]);

  // Category display list: budgeted or spent or changed first, others hidden under toggle.
  const { primaryCategories, extraCategories } = useMemo(() => {
    const primary = freeState.categories.filter(
      (c) =>
        (c.monthBudget ?? c.defaultBudget) > 0 ||
        c.nonRecurring + c.recurring > 0 ||
        draftLimits[c.categoryId] > 0,
    );
    const primaryIds = new Set(primary.map((c) => c.categoryId));
    const extra = freeState.categories.filter((c) => !primaryIds.has(c.categoryId));
    return { primaryCategories: primary, extraCategories: extra };
  }, [freeState.categories, draftLimits]);

  const visibleCategories = showAllCategories
    ? [...primaryCategories, ...extraCategories]
    : primaryCategories;

  const totalBills = freeState.bills;
  const billsEstimated = freeState.billsEstimated;
  const totalBudgetDraft = freeState.categories.reduce((s, c) => s + (draftLimits[c.categoryId] ?? 0), 0);
  const step = debtExtraStep(currency);

  async function handleCreateEmergencyGoal() {
    if (creatingGoal) return;
    setCreatingGoal(true);
    setError(null);
    const targetAmount =
      data.emergencyCushion && data.emergencyCushion.targetAmount > 0
        ? roundForCurrency(data.emergencyCushion.targetAmount, currency)
        : step * 100;
    const res = await createEmergencyFundGoalAction({
      name: t("cushion.defaultGoalName"),
      targetAmount,
    });
    setCreatingGoal(false);
    if (res.error || !res.goal) {
      setError(t("errors.createGoal"));
      return;
    }
    const created: PaydayCushionGoal = {
      id: res.goal.id,
      name: res.goal.name,
      targetAmount: res.goal.targetAmount,
      currentAmount: res.goal.currentAmount,
      monthlyContribution: null,
      isEmergency: true,
    };
    setGoalsList((prev) => [created, ...prev]);
    setCushionGoalId(created.id);
    router.refresh();
  }

  async function handleSave() {
    if (saving) return;
    setSaving(true);
    setSavedToast(false);
    setError(null);

    if (isShort && (cushionAmount > 0 || extraDebtAmount > 0)) {
      setSaving(false);
      setError(t("errors.shortfall"));
      return;
    }

    for (const c of freeState.categories) {
      if (!editedCategoryIds.has(c.categoryId)) continue;
      const raw = budgetDraft[c.categoryId] ?? "";
      if (raw.trim() !== "" && parseMoneyInput(raw, { allowExpressions: false, allowNegative: false }) == null) {
        setSaving(false);
        setError(t("errors.invalidAmount"));
        return;
      }
    }

    const changedTargets = collectChangedBudgetTargets({
      categories: freeState.categories,
      draftLimits,
      budgetScope,
      editedCategoryIds,
    });

    const res = await savePaydayPlanAction({
      cycleSince: freeState.since,
      cycleUntil: freeState.until,
      fundsMonth: freeState.fundsMonth,
      budgetScope,
      categoryTargets: changedTargets,
      cushionGoalId: cushionAmount > 0 ? cushionGoalId : null,
      cushionAmount,
      extraDebtId: extraDebtAmount > 0 ? extraDebtId : null,
      extraDebtAmount,
    });

    setSaving(false);
    if (res.error) {
      setError(
        res.error === "month_closed"
          ? t("errors.monthClosed")
          : res.error === "shortfall"
            ? t("errors.shortfall")
            : t("errors.save"),
      );
      return;
    }
    setEditedCategoryIds(new Set());
    setSavedToast(true);
    router.refresh();
  }

  async function handleDelete() {
    if (!existingPlan || saving) return;
    const ok = await confirm({
      title: t("confirmRemove.title"),
      body: t("confirmRemove.body"),
      confirmLabel: t("confirmRemove.confirm"),
      cancelLabel: t("confirmRemove.cancel"),
      destructive: true,
    });
    if (!ok) return;
    setSaving(true);
    setError(null);
    const res = await deletePaydayPlanAction(freeState.since);
    setSaving(false);
    if (res.error) {
      setError(t("errors.remove"));
      return;
    }
    setCushionEdited(true);
    setCushionText("");
    setExtraDebtEdited(true);
    setExtraDebtText("");
    setSavedToast(false);
    router.refresh();
  }

  const groupLabel = (key: PaydayBillGroupKey) => t(`bills.groups.${key}`);
  const statusLabel = (s: PaydayItemStatus) =>
    s === "done" ? t("status.done") : s === "partial" ? t("status.partial") : t("status.pending");

  return (
    <div className="flex flex-col gap-5 px-4 pt-[calc(var(--sat)+16px)] pb-32 font-clear text-clear-ink lg:gap-6 lg:px-8 lg:pt-7 lg:pb-12">
      {/* Header */}
      <div className="flex flex-col gap-2">
        <Link
          href="/"
          className="inline-flex w-fit items-center gap-1.5 text-sm font-bold text-clear-ink-2 no-underline hover:text-clear-ink"
        >
          <IconArrowLeft size={16} stroke={2.2} aria-hidden />
          {t("backHome")}
        </Link>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-col gap-1">
            <h1 className="m-0 text-[26px] font-extrabold tracking-[-0.03em] lg:text-[40px]">{t("title")}</h1>
            <p className="m-0 text-[15px] text-clear-ink-2">
              {t("subtitle", {
                from: shortDate(freeState.since),
                to: shortDate(freeState.until),
                days: data.cycleDays,
              })}
            </p>
          </div>
          {existingPlan && (
            <ClearChip tone="mint" icon={<IconCheck size={14} stroke={2.8} aria-hidden />}>
              {t("planSavedBadge")}
            </ClearChip>
          )}
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-clear-tile bg-clear-peach px-4 py-3 text-sm font-semibold text-clear-peach-ink">
          {error}
        </div>
      )}

      {savedToast && (
        <div role="status" className="flex items-center gap-2 rounded-clear-tile bg-clear-mint px-4 py-3 text-sm font-semibold text-clear-mint-ink">
          <IconCheck size={18} stroke={2.8} aria-hidden />
          <span>{t("savedNotice")}</span>
        </div>
      )}

      <div className="grid gap-5 xl:grid-cols-3">
        <div className="flex min-w-0 flex-col gap-5 xl:col-span-2">
          {/* Step 1: What you have */}
          <ClearCard className="gap-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="flex items-start gap-3">
                <StepBadge number={1} />
                <div className="flex min-w-0 flex-col gap-0.5">
                  <h2 className="m-0 text-[18px] font-bold">{t("have.title")}</h2>
                  <p className="m-0 text-sm text-clear-ink-2">{t("have.subtitle")}</p>
                </div>
              </div>
              <Amount value={freeState.accounts} sign="auto" className="pl-11 text-[24px] sm:pl-0 lg:text-[26px]" />
            </div>

            <button
              type="button"
              onClick={() => setShowAccounts((v) => !v)}
              className="flex cursor-pointer items-center justify-between gap-2 rounded-clear-tile bg-clear-tile px-3.5 py-2.5 text-sm font-bold text-clear-ink"
            >
              <span>{t("have.accountsCount", { count: data.accounts.length })}</span>
              <IconChevronDown
                size={18}
                stroke={2.2}
                aria-hidden
                className={cn("transition-transform", showAccounts && "rotate-180")}
              />
            </button>

            {showAccounts && (
              <div className="flex flex-col gap-2">
                {data.accounts.map((acc) => (
                  <div
                    key={acc.id}
                    className="flex items-center justify-between gap-3 rounded-clear-row bg-clear-card px-3.5 py-2.5 ring-1 ring-clear-line"
                  >
                    <div className="flex min-w-0 flex-col">
                      <span className="truncate text-sm font-bold">{acc.name}</span>
                      {acc.suffix && <span className="text-xs text-clear-muted">••{acc.suffix}</span>}
                    </div>
                    <span className="shrink-0 text-sm font-extrabold tabular-nums">
                      <MoneyText>{formatEurWhole(acc.balance)}</MoneyText>
                    </span>
                  </div>
                ))}
                <Link
                  href="/settings?panel=accounts"
                  className="mt-1 inline-flex w-fit items-center gap-1 text-xs font-bold text-clear-ink-2 no-underline hover:text-clear-ink"
                >
                  {t("have.editAccounts")}
                  <IconExternalLink size={13} stroke={2} aria-hidden />
                </Link>
              </div>
            )}
          </ClearCard>

          {/* Step 2: Already committed until the next payday */}
          <ClearCard className="gap-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="flex items-start gap-3">
                <StepBadge number={2} />
                <div className="flex min-w-0 flex-col gap-0.5">
                  <h2 className="m-0 text-[18px] font-bold">{t("bills.title")}</h2>
                  <p className="m-0 text-sm text-clear-ink-2">{t("bills.subtitle", { date: shortDate(freeState.until) })}</p>
                </div>
              </div>
              <span className="shrink-0 pl-11 text-[22px] font-extrabold tabular-nums sm:pl-0 lg:text-[24px]">
                <MoneyText>{approx(formatEurWhole(totalBills), billsEstimated)}</MoneyText>
              </span>
            </div>

            {data.billGroups.length === 0 ? (
              <p className="m-0 rounded-clear-tile bg-clear-tile px-4 py-3 text-sm text-clear-ink-2">
                {t("bills.empty")}
              </p>
            ) : (
              <div className="flex flex-col gap-2.5">
                {data.billGroups.map((group) => {
                  const open = !!openGroups[group.key];
                  return (
                    <div key={group.key} className="overflow-hidden rounded-clear-tile bg-clear-tile">
                      <button
                        type="button"
                        onClick={() => setOpenGroups((prev) => ({ ...prev, [group.key]: !prev[group.key] }))}
                        aria-expanded={open}
                        className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="truncate text-[15px] font-bold">{groupLabel(group.key)}</span>
                          <span className="text-xs font-semibold text-clear-muted">{group.bills.length}</span>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <span className="text-[15px] font-extrabold tabular-nums">
                            <MoneyText>{approx(formatEurWhole(group.total), group.estimated)}</MoneyText>
                          </span>
                          <IconChevronDown
                            size={18}
                            stroke={2.2}
                            aria-hidden
                            className={cn("text-clear-ink-2 transition-transform", open && "rotate-180")}
                          />
                        </div>
                      </button>

                      {open && (
                        <div className="flex flex-col gap-1.5 border-t border-clear-line bg-clear-card/60 px-3 py-2.5">
                          {group.bills.map((bill) => (
                            <div
                              key={bill.key}
                              className="flex items-center justify-between gap-3 rounded-clear-row bg-clear-card px-3 py-2"
                            >
                              <div className="flex min-w-0 items-center gap-2.5">
                                <Icon iconKey={bill.icon} color={bill.iconColor} size="sm" soft />
                                <div className="flex min-w-0 flex-col">
                                  <span className="truncate text-sm font-bold">{bill.name}</span>
                                  <span className="text-xs text-clear-muted">
                                    {bill.dueDate ? shortDate(bill.dueDate) : t("bills.thisCycle")}
                                    {bill.unrecorded ? ` · ${t("bills.unrecorded")}` : ""}
                                  </span>
                                </div>
                              </div>
                              <div className="flex shrink-0 items-center gap-2">
                                <span className="text-sm font-extrabold tabular-nums">
                                  <MoneyText>{approx(formatEurWhole(bill.amount), bill.estimated)}</MoneyText>
                                </span>
                                <Link
                                  href={bill.source === "debt" ? "/debts" : "/settings?panel=recurring"}
                                  aria-label={t("bills.editItem", { name: bill.name })}
                                  className="inline-flex size-8 items-center justify-center rounded-full bg-clear-tile text-clear-ink-2 hover:text-clear-ink"
                                >
                                  <IconExternalLink size={14} stroke={2} aria-hidden />
                                </Link>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <div className="flex flex-wrap gap-3 text-xs font-bold text-clear-ink-2">
              <Link href="/transactions/upcoming" className="inline-flex items-center gap-1 no-underline hover:text-clear-ink">
                {t("bills.openUpcoming")}
                <IconChevronRight size={14} stroke={2.2} aria-hidden />
              </Link>
              <Link href="/settings?panel=recurring" className="inline-flex items-center gap-1 no-underline hover:text-clear-ink">
                {t("bills.editBills")}
                <IconExternalLink size={13} stroke={2} aria-hidden />
              </Link>
            </div>
          </ClearCard>

          {/* Step 3: Day-to-day category budgets */}
          <ClearCard className="gap-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="flex items-start gap-3">
                <StepBadge number={3} />
                <div className="flex min-w-0 flex-col gap-0.5">
                  <h2 className="m-0 text-[18px] font-bold">{t("budgets.title")}</h2>
                  <p className="m-0 text-sm text-clear-ink-2">{t("budgets.subtitle", { days: data.cycleDays })}</p>
                </div>
              </div>
              <span className="shrink-0 pl-11 text-[20px] font-extrabold tabular-nums sm:pl-0">
                <MoneyText>{formatEurWhole(totalBudgetDraft)}</MoneyText>
              </span>
            </div>

            {data.longCycle && (
              <div className="flex items-start gap-2.5 rounded-clear-tile bg-clear-butter px-3.5 py-3 text-sm text-clear-butter-ink">
                <IconAlertTriangle size={18} stroke={2.2} aria-hidden className="mt-0.5 shrink-0" />
                <span>{t("budgets.longCycleNote", { days: data.cycleDays, month: fundsMonthName })}</span>
              </div>
            )}

            {/* Scope toggle: this cycle only vs every month */}
            <div className="inline-flex w-fit max-w-full flex-wrap gap-1 rounded-clear-tile bg-clear-tile p-1">
              <button
                type="button"
                onClick={() => setBudgetScope("cycle")}
                className={cn(
                  "cursor-pointer rounded-full px-3.5 py-1.5 text-xs font-bold transition-colors",
                  budgetScope === "cycle" ? "bg-clear-primary text-clear-primary-ink" : "text-clear-ink-2 hover:text-clear-ink",
                )}
              >
                {t("budgets.scopeCycle", { month: fundsMonthName })}
              </button>
              <button
                type="button"
                onClick={() => setBudgetScope("default")}
                className={cn(
                  "cursor-pointer rounded-full px-3.5 py-1.5 text-xs font-bold transition-colors",
                  budgetScope === "default" ? "bg-clear-primary text-clear-primary-ink" : "text-clear-ink-2 hover:text-clear-ink",
                )}
              >
                {t("budgets.scopeDefault")}
              </button>
            </div>

            <div className="flex flex-col gap-2">
              {visibleCategories.map((cat) => {
                const spent = Math.round(cat.nonRecurring + cat.recurring);
                const id = `payday-cat-${cat.categoryId}`;
                return (
                  <div
                    key={cat.categoryId}
                    className="flex flex-col gap-2 rounded-clear-row bg-clear-card p-3 ring-1 ring-clear-line"
                  >
                    <div className="flex items-center gap-3">
                      <Icon iconKey={cat.icon} color={cat.color} size="md" soft />
                      <label htmlFor={id} className="min-w-0 flex-1 truncate text-sm font-bold">{cat.categoryName}</label>
                      <span className="flex h-11 w-[150px] shrink-0 items-center gap-1 rounded-clear-row border-[1.5px] border-transparent bg-clear-tile px-3 focus-within:border-clear-ink">
                        <span aria-hidden className="text-sm font-bold text-clear-muted">{currencySymbol()}</span>
                        <MoneyTextInput
                          id={id}
                          placeholder="0"
                          value={budgetDraft[cat.categoryId] ?? ""}
                          onChange={(next) => updateCategoryDraft(cat.categoryId, next)}
                          allowExpressions={false}
                          allowNegative={false}
                          className="w-full min-w-0 border-none bg-transparent p-0 text-right text-[15px] font-extrabold tabular-nums text-clear-ink outline-none placeholder:text-clear-placeholder"
                        />
                      </span>
                    </div>
                    {(spent > 0 || cat.avg3 > 0) && (
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 pl-12 text-xs text-clear-muted">
                        {spent > 0 && (
                          <span><MoneyText>{t("budgets.spent", { amount: formatEurWhole(spent) })}</MoneyText></span>
                        )}
                        {cat.avg3 > 0 && (
                          <>
                            <span><MoneyText>{t("budgets.avg3", { amount: formatEurWhole(cat.avg3) })}</MoneyText></span>
                            {/* A category the bills or a loan already pay must not be reserved again. */}
                            {cat.pendingBills > 0 || cat.recurring > 0 || data.categoryConfigKeys[cat.categoryId] === "Loans" ? (
                              <span>{t("budgets.paidByBills")}</span>
                            ) : (
                              <button
                                type="button"
                                onClick={() =>
                                  updateCategoryDraft(cat.categoryId, String(roundForCurrency(cat.avg3, currency)))
                                }
                                className="inline-flex cursor-pointer items-center rounded-full bg-clear-mint px-2.5 py-0.5 text-xs font-extrabold text-clear-mint-ink hover:opacity-85"
                              >
                                {t("budgets.useAverage")}
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {extraCategories.length > 0 && (
              <button
                type="button"
                onClick={() => setShowAllCategories((v) => !v)}
                className="inline-flex w-fit cursor-pointer items-center gap-1 text-xs font-bold text-clear-ink-2 hover:text-clear-ink"
              >
                {showAllCategories
                  ? t("budgets.hideOtherCategories")
                  : t("budgets.showOtherCategories", { count: extraCategories.length })}
                <IconChevronDown
                  size={14}
                  stroke={2.2}
                  aria-hidden
                  className={cn("transition-transform", showAllCategories && "rotate-180")}
                />
              </button>
            )}
          </ClearCard>

          {/* Step 4: Emergency cushion */}
          <ClearCard className="gap-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <StepBadge number={4} />
                <div className="flex flex-col gap-0.5">
                  <h2 className="m-0 text-[18px] font-bold">{t("cushion.title")}</h2>
                  <p className="m-0 text-sm text-clear-ink-2">{t("cushion.subtitle")}</p>
                </div>
              </div>
              {existingPlan && existingPlan.cushionAmount > 0 && (
                <StatusChip status={reservation.cushionStatus} label={statusLabel(reservation.cushionStatus)} />
              )}
            </div>

            {cushionPreview && (
              <div className="flex flex-col gap-2 rounded-clear-tile bg-clear-tile p-3.5">
                <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                  <span className="font-bold">
                    {cushionPreview.basis === "essential"
                      ? t("cushion.monthsCoveredEssential", { months: cushionPreview.monthsCovered })
                      : t("cushion.monthsCoveredAll", { months: cushionPreview.monthsCovered })}
                  </span>
                  <span className="text-xs font-semibold text-clear-ink-2">
                    {t("cushion.targetMonths", { target: cushionPreview.targetMonths })}
                  </span>
                </div>
                <ClearProgress value={Math.min(1, cushionPreview.projectedMonths / cushionPreview.targetMonths)} />
                <span className="text-xs text-clear-ink-2">
                  <MoneyText>
                    {cushionAmount > 0
                      ? t("cushion.afterThisCycle", {
                          months: cushionPreview.projectedMonths,
                          monthly: formatEurWhole(cushionPreview.monthlySpending),
                        })
                      : t("cushion.monthlyBaseline", {
                          monthly: formatEurWhole(cushionPreview.monthlySpending),
                        })}
                  </MoneyText>
                </span>
              </div>
            )}

            {goalsList.length === 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-clear-tile bg-clear-sky/60 p-3.5 text-sm text-clear-sky-ink">
                <div className="flex min-w-0 items-center gap-2.5">
                  <IconShieldCheck size={20} stroke={2} aria-hidden className="shrink-0" />
                  <span>{t("cushion.noGoalYet")}</span>
                </div>
                <button
                  type="button"
                  disabled={creatingGoal}
                  onClick={() => void handleCreateEmergencyGoal()}
                  className={cn(clearButtonVariants({ size: "sm" }))}
                >
                  <IconPlus size={15} stroke={2.4} aria-hidden />
                  {creatingGoal ? t("cushion.creatingGoal") : t("cushion.createGoal")}
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                {goalsList.map((goal) => {
                  const selected = cushionGoalId === goal.id;
                  return (
                    <button
                      key={goal.id}
                      type="button"
                      onClick={() => setCushionGoalId(goal.id)}
                      className={cn(
                        "cursor-pointer rounded-full px-3.5 py-2 text-xs font-bold transition-colors",
                        selected ? "bg-clear-primary text-clear-primary-ink" : "bg-clear-tile text-clear-ink hover:bg-clear-line",
                      )}
                    >
                      {goal.name}
                    </button>
                  );
                })}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3">
              <label htmlFor="payday-cushion" className="text-sm font-bold text-clear-ink">
                {t("cushion.amountLabel")}
              </label>
              <span className="flex h-12 w-[150px] items-center gap-1.5 rounded-clear-row border-[1.5px] border-transparent bg-clear-tile px-3.5 focus-within:border-clear-ink">
                <span aria-hidden className="text-sm font-bold text-clear-muted">{currencySymbol()}</span>
                <MoneyTextInput
                  id="payday-cushion"
                  placeholder="0"
                  value={displayedCushionText}
                  onChange={(next) => {
                    setCushionEdited(true);
                    setCushionText(next);
                  }}
                  allowExpressions={false}
                  allowNegative={false}
                  className="w-full min-w-0 border-none bg-transparent p-0 text-right text-[16px] font-extrabold tabular-nums text-clear-ink outline-none placeholder:text-clear-placeholder"
                />
              </span>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setCushionEdited(true);
                    setCushionText("");
                  }}
                  className="cursor-pointer rounded-full bg-clear-tile px-3 py-1.5 text-xs font-bold text-clear-ink-2 hover:text-clear-ink"
                >
                  {formatEurWhole(0)}
                </button>
                {data.suggestedCushion > 0 && baseBreakdown.amount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setCushionEdited(true);
                      setCushionText(String(data.suggestedCushion));
                    }}
                    className="cursor-pointer rounded-full bg-clear-mint px-3 py-1.5 text-xs font-bold text-clear-mint-ink"
                  >
                    <MoneyText>{t("suggestedPreset", { amount: formatEurWhole(data.suggestedCushion) })}</MoneyText>
                  </button>
                )}
              </div>
            </div>

            {cushionAmount > 0 && matchedCushionDone > 0 && (
              <p className="m-0 text-xs font-semibold text-clear-positive">
                <MoneyText>{t("cushion.alreadyMoved", { amount: formatEurWhole(matchedCushionDone) })}</MoneyText>
              </p>
            )}
          </ClearCard>

          {/* Step 5: Extra to the debt */}
          <ClearCard className="gap-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <StepBadge number={5} />
                <div className="flex flex-col gap-0.5">
                  <h2 className="m-0 text-[18px] font-bold">{t("debt.title")}</h2>
                  <p className="m-0 text-sm text-clear-ink-2">{t("debt.subtitle")}</p>
                </div>
              </div>
              {existingPlan && existingPlan.extraDebtAmount > 0 && (
                <StatusChip status={reservation.extraDebtStatus} label={statusLabel(reservation.extraDebtStatus)} />
              )}
            </div>

            {data.debts.length === 0 ? (
              <p className="m-0 rounded-clear-tile bg-clear-tile px-4 py-3 text-sm text-clear-ink-2">
                {data.cardDebts.length > 0 ? t("debt.onlyCards") : t("debt.noDebts")}
              </p>
            ) : (
              <>
                <div className="flex flex-col gap-2">
                  {data.debts.map((debt, idx) => {
                    const selected = extraDebtId === debt.id;
                    return (
                      <button
                        key={debt.id}
                        type="button"
                        onClick={() => setExtraDebtId(debt.id)}
                        className={cn(
                          "flex w-full cursor-pointer items-center justify-between gap-3 rounded-clear-row p-3 text-left transition-colors",
                          selected ? "bg-clear-primary text-clear-primary-ink" : "bg-clear-tile text-clear-ink hover:bg-clear-line",
                        )}
                      >
                        <div className="flex min-w-0 flex-col gap-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="truncate text-sm font-bold">{debt.name}</span>
                            {idx === 0 && (debt.interestRate ?? 0) > 0 && (
                              <ClearChip tone={selected ? "mint" : "butter"}>
                                {t("debt.highestRate")}
                              </ClearChip>
                            )}
                          </div>
                          <span className={cn("text-xs", selected ? "text-clear-primary-ink/80" : "text-clear-ink-2")}>
                            <MoneyText>
                              {t("debt.line", {
                                balance: formatEurWhole(debt.balance),
                                payment: formatEurWhole(debt.instalment),
                              })}
                              {debt.interestRate != null && debt.interestRate > 0 ? ` · ${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(debt.interestRate)} %` : ""}
                            </MoneyText>
                          </span>
                        </div>
                        <IconCheck
                          size={18}
                          stroke={2.8}
                          aria-hidden
                          className={cn("shrink-0", selected ? "opacity-100" : "opacity-0")}
                        />
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <label htmlFor="payday-extra-debt" className="text-sm font-bold text-clear-ink">
                    {t("debt.amountLabel")}
                  </label>
                  <span className="flex h-12 w-[150px] items-center gap-1.5 rounded-clear-row border-[1.5px] border-transparent bg-clear-tile px-3.5 focus-within:border-clear-ink">
                    <span aria-hidden className="text-sm font-bold text-clear-muted">{currencySymbol()}</span>
                    <MoneyTextInput
                      id="payday-extra-debt"
                      placeholder="0"
                      value={displayedExtraDebtText}
                      onChange={(next) => {
                        setExtraDebtEdited(true);
                        setExtraDebtText(next);
                      }}
                      allowExpressions={false}
                      allowNegative={false}
                      className="w-full min-w-0 border-none bg-transparent p-0 text-right text-[16px] font-extrabold tabular-nums text-clear-ink outline-none placeholder:text-clear-placeholder"
                    />
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setExtraDebtEdited(true);
                        setExtraDebtText("");
                      }}
                      className="cursor-pointer rounded-full bg-clear-tile px-3 py-1.5 text-xs font-bold text-clear-ink-2 hover:text-clear-ink"
                    >
                      {formatEurWhole(0)}
                    </button>
                    {data.suggestedExtraDebt > 0 && baseBreakdown.amount > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setExtraDebtEdited(true);
                          setExtraDebtText(String(data.suggestedExtraDebt));
                        }}
                        className="cursor-pointer rounded-full bg-clear-mint px-3 py-1.5 text-xs font-bold text-clear-mint-ink"
                      >
                        <MoneyText>{t("suggestedPreset", { amount: formatEurWhole(data.suggestedExtraDebt) })}</MoneyText>
                      </button>
                    )}
                  </div>
                </div>

                {simResult && extraDebtAmount > 0 && (
                  <div className="rounded-clear-tile bg-clear-mint/60 px-4 py-3 text-sm text-clear-mint-ink">
                    {simResult.neverClears ? (
                      <span>{t("debt.simNeverClears")}</span>
                    ) : (
                      <span className="font-bold">
                        <MoneyText>
                          {t("debt.simSaved", {
                            months: simResult.monthsSaved,
                            interest: formatEurWhole(simResult.interestSaved),
                          })}
                        </MoneyText>
                      </span>
                    )}
                  </div>
                )}

                {extraDebtAmount > 0 && extraDebtUnrecorded && (
                  <p className="m-0 rounded-clear-tile bg-clear-butter px-3.5 py-2.5 text-xs font-semibold text-clear-butter-ink">
                    <MoneyText>{t("debt.unrecordedNotice", { amount: formatEurWhole(matchedExtraLogged) })}</MoneyText>
                  </p>
                )}

                {extraDebtAmount > 0 && matchedExtraDone > 0 && (
                  <p className="m-0 text-xs font-semibold text-clear-positive">
                    <MoneyText>{t("debt.alreadyPaid", { amount: formatEurWhole(matchedExtraDone) })}</MoneyText>
                  </p>
                )}
              </>
            )}

            {data.cardDebts.length > 0 && data.debts.length > 0 && (
              <p className="m-0 text-xs text-clear-muted">
                <MoneyText>
                  {t("debt.cardsNote", {
                    count: data.cardDebts.length,
                    total: formatEurWhole(data.cardDebts.reduce((s, c) => s + c.owed, 0)),
                  })}
                </MoneyText>
              </p>
            )}
          </ClearCard>
        </div>

        {/* Step 6: Result & Confirm (sticky on desktop) */}
        <div className="flex min-w-0 flex-col gap-5 xl:sticky xl:top-7 xl:self-start">
          <ClearCard hero className="gap-4">
            <div className="flex items-center gap-3">
              <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-clear-hero-ink text-sm font-extrabold text-clear-hero">
                6
              </span>
              <h2 className="m-0 text-[18px] font-bold">{t("result.title", { date: shortDate(freeState.until) })}</h2>
            </div>

            <div className="flex flex-col gap-1">
              {liveBreakdown.amount >= 0 ? (
                <div className="fit-container">
                  <Amount value={liveBreakdown.amount} fit className="text-[42px] lg:text-[46px]" />
                </div>
              ) : (
                <span className="clear-amount text-[34px] tracking-[-0.03em] lg:text-[38px]">
                  <MoneyText>{t("result.missing", { amount: formatEurWhole(liveBreakdown.shortfall) })}</MoneyText>
                </span>
              )}
              <span className="text-sm text-clear-hero-ink-2">
                <MoneyText>
                  {liveBreakdown.amount >= 0
                    ? t("result.perDay", { amount: formatEurWhole(dailyFree), days: data.daysLeft })
                    : t("result.missingHint")}
                </MoneyText>
              </span>
            </div>

            <div className="flex flex-col gap-1.5 border-t border-clear-hero-ink/15 pt-3 text-sm text-clear-hero-ink-2">
              <div className="flex items-baseline justify-between gap-3">
                <span>{t("result.accounts")}</span>
                <span className="shrink-0 whitespace-nowrap font-bold text-clear-hero-ink tabular-nums"><MoneyText>{formatEurWhole(freeState.accounts)}</MoneyText></span>
              </div>
              <div className="flex items-baseline justify-between gap-3">
                <span>{t("result.bills")}</span>
                <span className="shrink-0 whitespace-nowrap font-bold text-clear-hero-ink tabular-nums"><MoneyText>{approx(`−${formatEurWhole(freeState.bills)}`, freeState.billsEstimated)}</MoneyText></span>
              </div>
              <div className="flex items-baseline justify-between gap-3">
                <span>{t("result.budgetsLeft")}</span>
                <span className="shrink-0 whitespace-nowrap font-bold text-clear-hero-ink tabular-nums"><MoneyText>{`−${formatEurWhole(liveBreakdown.categoryExtra)}`}</MoneyText></span>
              </div>
              {reservation.totalReserved > 0 && (
                <div className="flex items-baseline justify-between gap-3">
                  <span>{t("result.planReserved")}</span>
                  <span className="shrink-0 whitespace-nowrap font-bold text-clear-hero-ink tabular-nums"><MoneyText>{`−${formatEurWhole(reservation.totalReserved)}`}</MoneyText></span>
                </div>
              )}
              {existingPlan && reservation.totalReserved === 0 && (cushionAmount > 0 || extraDebtAmount > 0) && (
                <span className="pt-1 text-xs text-clear-hero-positive">
                  {t("result.allExecuted")}
                </span>
              )}
            </div>

            {isShort && (cushionAmount > 0 || extraDebtAmount > 0) && (
              <p role="alert" className="m-0 rounded-clear-tile bg-clear-peach px-3 py-2 text-xs font-semibold text-clear-peach-ink">
                {t("errors.shortfall")}
              </p>
            )}

            <div className="flex flex-col gap-2 pt-1">
              <button
                type="button"
                disabled={saving || (isShort && (cushionAmount > 0 || extraDebtAmount > 0))}
                onClick={() => void handleSave()}
                className={cn(
                  clearButtonVariants({ size: "lg" }),
                  "w-full bg-clear-hero-ink text-clear-hero hover:opacity-90",
                )}
              >
                <IconCheck size={18} stroke={2.6} aria-hidden />
                {saving
                  ? t("result.saving")
                  : existingPlan
                    ? t("result.update")
                    : t("result.confirm")}
              </button>

              {existingPlan && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleDelete()}
                  className={cn(
                    clearButtonVariants({ variant: "outline", size: "md" }),
                    "w-full",
                  )}
                >
                  <IconTrash size={16} stroke={2.2} aria-hidden />
                  {t("result.remove")}
                </button>
              )}
            </div>

            <p className="m-0 text-xs text-clear-hero-ink-2">{t("result.noMoneyMoved")}</p>
          </ClearCard>

          {/* Shortfall levers (only shown when Libre < 0) */}
          {isShort && (
            <ClearCard className="gap-4 bg-clear-rose/40">
              <div className="flex items-start gap-2.5">
                <IconTrendingDown size={20} stroke={2.2} aria-hidden className="mt-0.5 shrink-0 text-clear-rose-ink" />
                <div className="flex flex-col gap-0.5">
                  <h3 className="m-0 text-[16px] font-bold text-clear-rose-ink">{t("levers.title")}</h3>
                  <p className="m-0 text-sm text-clear-ink-2">{t("levers.subtitle")}</p>
                </div>
              </div>

              {(cushionAmount > 0 || extraDebtAmount > 0) && (
                <button
                  type="button"
                  onClick={() => {
                    setCushionEdited(true);
                    setCushionText("");
                    setExtraDebtEdited(true);
                    setExtraDebtText("");
                  }}
                  className={cn(clearButtonVariants({ variant: "secondary", size: "sm" }), "w-fit")}
                >
                  {t("levers.zeroExtras")}
                </button>
              )}

              {levers.budgetsAboveAverage.length > 0 && (
                <div className="flex flex-col gap-2">
                  <span className="text-xs font-bold text-clear-ink-2">{t("levers.budgetsTitle")}</span>
                  {levers.budgetsAboveAverage.map((b) => (
                    <div
                      key={b.categoryId}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-clear-row bg-clear-card px-3 py-2.5"
                    >
                      <div className="flex min-w-0 flex-col">
                        <span className="truncate text-sm font-bold">{b.categoryName}</span>
                        <span className="text-xs text-clear-ink-2">
                          <MoneyText>
                            {t("levers.budgetLine", {
                              limit: formatEurWhole(b.limit),
                              avg: formatEurWhole(b.avg3),
                              saving: formatEur(b.saving),
                            })}
                          </MoneyText>
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          updateCategoryDraft(b.categoryId, String(roundForCurrency(b.avg3, currency)))
                        }
                        className="cursor-pointer rounded-full bg-clear-mint px-3 py-1 text-xs font-extrabold text-clear-mint-ink"
                      >
                        {t("levers.useAvg")}
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {levers.subscriptions.length > 0 && (
                <div className="flex flex-col gap-2">
                  <span className="text-xs font-bold text-clear-ink-2">{t("levers.subsTitle")}</span>
                  {levers.subscriptions.map((sub) => (
                    <Link
                      key={sub.recurringItemId}
                      href="/settings?panel=recurring"
                      className="flex items-center justify-between gap-3 rounded-clear-row bg-clear-card px-3 py-2.5 text-clear-ink no-underline hover:bg-clear-tile"
                    >
                      <span className="truncate text-sm font-bold">{sub.name}</span>
                      <span className="shrink-0 text-sm font-extrabold tabular-nums">
                        <MoneyText>{approx(formatEurWhole(sub.amount), sub.estimated)}</MoneyText>
                      </span>
                    </Link>
                  ))}
                </div>
              )}

              {levers.budgetsAboveAverage.length === 0 && levers.subscriptions.length === 0 && (
                <p className="m-0 text-sm text-clear-ink-2">{t("levers.none")}</p>
              )}
            </ClearCard>
          )}
        </div>
      </div>
    </div>
  );
}
