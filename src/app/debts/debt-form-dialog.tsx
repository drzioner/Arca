"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import {
  IconChevronRight,
  IconHelpCircle,
  IconLink,
  IconReload,
  IconTrash,
  IconTrendingDown,
  IconTrendingUp,
} from "@tabler/icons-react";
import { formatEur, formatEurWhole } from "@/lib/format";
import { parseMoneyInput } from "@/lib/money-input";
import { monthlyRate, payoffMonths } from "@/lib/debt-interest";
import { capitalAndInterestPayment, firstScheduledMonth, instalmentOn, instalmentSchedule, isEstimate, remainingTerm, INSTALMENT_TYPES, type InstalmentType, type RateType } from "@/lib/debt-terms";
import { addMonths, amortizedInstalment, endMonthFromTerm, termMonthsFromEndMonth } from "@/lib/debt-rate";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { ClearDialogFooter, ClearDialogFooterDock, ClearDialogHeader } from "@/components/clear/dialog-chrome";
import { ClearField, ClearInput } from "@/components/clear/field";
import { ClearSwitch } from "@/components/clear/switch";
import { Segmented } from "@/components/clear/segmented";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { useConfirm } from "@/components/clear/confirm-dialog";
import { InfoHint } from "@/components/clear/info-hint";
import { DatePicker } from "@/components/date-picker";
import { ClearSelect } from "@/components/settings/accounts/clear-select";
import { IconChoiceRow } from "@/components/icon-picker";
import { approx, isVariableAmount } from "@/lib/amount-mode";
import { RecurringMultiPicker } from "@/components/recurring-multi-picker";
import { CategoryPickerSheet } from "@/components/category-picker";
import { ContextualTip } from "@/components/contextual-tip";
import { FormTour } from "@/components/page-tour";
import type { Category, Debt, RecurringItem } from "@/db/schema";
import { amountToExpr, linkedBillsMonthlyTotal } from "./debt-shared";
import { DebtIcon, PaymentNotice, usePaymentNotice } from "./debt-ui";
import { RateField } from "./rate-field";
import { MoneyText } from "@/components/clear/money";
import { MoneyInput } from "@/components/clear/money-input";

// The form tour's running order — the order you fill the form in. Each entry needs
// matching copy at tips.debtFormTour.steps.<anchor>.
const DEBT_TOUR_STEPS = [
  "debtDirection",
  "debtIcon",
  "debtBalanceDate",
  "debtMinPayment",
  "debtInterest",
  "debtStartDate",
  "debtOriginalAmount",
  "debtLinkedBills",
  "debtAutoBill",
  "debtNote",
  "debtHelp",
  "debtSave",
] as const;

function todayISO() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/** An amount as typed: grouped COP ("1.200,50"), plain ("420") and sums ("100+25"). */
export function parseAmountInput(raw: string): number | null {
  return parseMoneyInput(raw, { allowExpressions: true, allowNegative: false });
}

/** A term in whole months, digits only. */
function parseTermMonths(raw: string): number | null {
  const digits = raw.replace(/[^0-9]/g, "");
  if (!digits) return null;
  const value = parseInt(digits, 10);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function sanitizeTerm(raw: string): string {
  return raw.replace(/[^0-9]/g, "").slice(0, 4);
}

// A new debt starts red; the icon picker changes it.
const DEFAULT_DEBT_COLOR = "#ef4444";

/** How many months after the start date the first payment can be picked. */
const FIRST_PAYMENT_CHOICES = 25;

const HINT = "m-0 text-[13px] leading-[1.45] text-clear-muted";
const LABEL = "text-[13px] font-bold text-clear-ink-2";
const DATE_TRIGGER =
  "mt-0 mb-0 h-12 rounded-clear-row border-[1.5px] border-transparent bg-clear-tile px-4 font-clear text-[15px] font-bold text-clear-ink focus-visible:border-clear-ink focus-visible:ring-0";

/**
 * Add or edit a debt — one form for both, a Clear sheet. Every field is on the page
 * (no sub-pages): direction, icon and name, the balance and the date it was true, the
 * monthly payment and interest (with a live read-out of what each payment does), start
 * date, original amount, linked recurring bills (or, when adding, a new bill created
 * from this debt) and a note.
 */
export function DebtFormDialog({
  open,
  onOpenChange,
  bills,
  debt,
  currentRecurringIds = [],
  initialDirection = "owe",
  onDeleted,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  bills: RecurringItem[];
  /** The debt to edit; omitted when adding one. */
  debt?: Debt | null;
  currentRecurringIds?: number[];
  initialDirection?: "owe" | "owed";
  onDeleted?: () => void;
}) {
  const t = useTranslations("debtForm");
  const title = debt ? t("editDebt") : t("addDebt");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* A set width: sized to its content, the dialog grew under the user's hands every
          time a hint or the payoff notice appeared. */}
      <DialogContent hideHeaderRow title={title} className="gap-4 pt-6" sheetClassName="lg:w-[min(92vw,720px)]">
        {/* Mounted per opening (the sheet unmounts its content once closed), so every
            opening starts from the debt as saved — or a blank form. */}
        <DebtFormBody
          bills={bills}
          debt={debt ?? null}
          currentRecurringIds={currentRecurringIds}
          initialDirection={initialDirection}
          title={title}
          open={open}
          onClose={() => onOpenChange(false)}
          onDeleted={onDeleted}
        />
      </DialogContent>
    </Dialog>
  );
}

function DebtFormBody({
  bills,
  debt,
  currentRecurringIds,
  initialDirection,
  title,
  open,
  onClose,
  onDeleted,
}: {
  bills: RecurringItem[];
  debt: Debt | null;
  currentRecurringIds: number[];
  initialDirection: "owe" | "owed";
  title: string;
  open: boolean;
  onClose: () => void;
  onDeleted?: () => void;
}) {
  const router = useRouter();
  const t = useTranslations("debtForm");
  const locale = useLocale();
  const confirm = useConfirm();
  const notice = usePaymentNotice();
  const isEdit = debt != null;
  const dateFmt = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" });
  const dateLabel = (date: string) => dateFmt.format(new Date(`${date}T12:00:00`));

  const [busy, setBusy] = useState(false);
  const [direction, setDirection] = useState<"owe" | "owed">((debt?.direction as "owe" | "owed" | undefined) ?? initialDirection);
  const [name, setName] = useState(debt?.name ?? "");
  const [balanceExpr, setBalanceExpr] = useState(debt ? amountToExpr(debt.startingBalance) : "");
  const [startDate, setStartDate] = useState(debt ? debt.startDate ?? `${debt.startMonth}-01` : todayISO());
  // When the balance was true. New debts default to today, so entering a debt that began
  // years ago doesn't make the app assume years of repayments nobody recorded. Existing
  // debts were migrated to balanceDate = startDate (see src/db/index.ts).
  const [balanceDate, setBalanceDate] = useState(debt ? debt.balanceDate ?? debt.startDate ?? `${debt.startMonth}-01` : todayISO());
  const [paymentExpr, setPaymentExpr] = useState(debt?.minimumPayment ? amountToExpr(debt.minimumPayment) : "");
  const [chargesExpr, setChargesExpr] = useState(debt?.monthlyCharges ? amountToExpr(debt.monthlyCharges) : "");
  const [reportedExpr, setReportedExpr] = useState(debt?.reportedPayment ? amountToExpr(debt.reportedPayment) : "");
  // Linking a recurring bill fills the payment from that bill's monthly cost. Typing a
  // figure by hand switches this on and stops the link from overwriting it again — the
  // "Use linked bill amount" button hands control back. Opening the form never rewrites
  // a saved payment on its own: the derivation runs when bills are applied.
  const [paymentOverridden, setPaymentOverridden] = useState(false);
  // True while the payment is filled from the term's instalment rather than typed or
  // linked; typing or picking a linked bill turns it off so it is never overwritten.
  const [paymentAuto, setPaymentAuto] = useState(!debt?.minimumPayment);
  // Optional true original amount, when it is larger than the balance because tracking
  // started after some of the debt was already paid off.
  const [originalExpr, setOriginalExpr] = useState(debt?.originalAmount != null ? amountToExpr(debt.originalAmount) : "");
  // Annual nominal, as stored; the field quotes it (see RateField). Null = interest-free.
  const [rate, setRate] = useState<number | null>(debt?.interestRate != null && debt.interestRate > 0 ? debt.interestRate : null);
  const [rateType, setRateType] = useState<RateType>((debt?.rateType as RateType | undefined) ?? "fixed");
  const [instalmentType, setInstalmentType] = useState<InstalmentType>((debt?.instalmentType as InstalmentType | undefined) ?? "fixed");
  // Null keeps the usual convention: the month after the balance date.
  const [firstPaymentMonth, setFirstPaymentMonth] = useState<string | null>(debt?.firstPaymentMonth ?? null);
  const startMonthForTerm = startDate.slice(0, 7);
  const [termInput, setTermInput] = useState(() => {
    const term = debt?.termMonths ?? (debt?.endMonth ? termMonthsFromEndMonth(debt.firstPaymentMonth ?? debt.startDate ?? `${debt.startMonth}-01`, debt.endMonth) : null);
    return term ? String(term) : "";
  });
  const [notes, setNotes] = useState(debt?.notes ?? "");
  const [icon, setIcon] = useState<string | null>(debt?.icon ?? null);
  const [color, setColor] = useState<string>(debt?.color ?? DEFAULT_DEBT_COLOR);
  const [iconOpen, setIconOpen] = useState(false);
  // The credit card account this debt stands for, so net worth counts it once.
  const [cardId, setCardId] = useState(debt?.bankId ? String(debt.bankId) : "");
  const [cards, setCards] = useState<{ id: number; displayName: string | null; accountNumber: string | null; cardType: string | null }[]>([]);
  useEffect(() => {
    fetch("/api/banks")
      .then((r) => r.json())
      .then((rows) => setCards(Array.isArray(rows) ? rows.filter((b) => b.cardType === "creditcard") : []))
      .catch(() => {});
  }, []);
  const [recurringIds, setRecurringIds] = useState<number[]>(currentRecurringIds);
  const [recurringOpen, setRecurringOpen] = useState(false);
  // Adding only: saving also creates a monthly recurring bill from this debt's name,
  // payment, start date and note, and links it. A category is mandatory before it can
  // be turned on (picked in the category sheet).
  const [autoCreateBill, setAutoCreateBill] = useState(false);
  const [recurringCategoryId, setRecurringCategoryId] = useState("");
  const [recurringCatOpen, setRecurringCatOpen] = useState(false);
  const [categories, setCategories] = useState<Category[]>([]);
  const recurringCategory = categories.find((c) => String(c.id) === recurringCategoryId) ?? null;
  // Bumped by the help button to replay the form tour.
  const [tourToken, setTourToken] = useState(0);

  useEffect(() => {
    if (!recurringCatOpen || categories.length) return;
    fetch("/api/categories")
      .then((r) => r.json())
      .then((c) => setCategories(Array.isArray(c) ? c : []))
      .catch(() => {});
  }, [recurringCatOpen, categories.length]);

  const balance = parseAmountInput(balanceExpr);
  const original = parseAmountInput(originalExpr);
  const charges = parseAmountInput(chargesExpr) ?? 0;
  const reported = parseAmountInput(reportedExpr);
  const termMonths = parseTermMonths(termInput);
  const endMonth = termMonths != null ? endMonthFromTerm(firstPaymentMonth ?? startDate, termMonths) : null;
  const constant = instalmentType === "constant_capital";
  // The debt as it would be saved, for the figures the form works out.
  const draft = {
    startingBalance: balance ?? 0,
    minimumPayment: 0,
    interestRate: rate,
    startMonth: startMonthForTerm,
    startDate,
    balanceDate,
    endMonth,
    termMonths,
    monthlyCharges: charges,
    firstPaymentMonth,
    rateType,
    rateHistory: null,
    instalmentType,
  };
  // With a first payment month, payments already in the balance are not paid again.
  const paymentsLeft = remainingTerm(draft);
  const installment = balance != null && balance > 0 && paymentsLeft != null ? amortizedInstalment(balance, paymentsLeft, rate) : null;
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const payment = constant
    ? balance != null && balance > 0 && paymentsLeft != null ? instalmentOn(draft, balance) : null
    : paymentAuto ? (installment != null ? round2(installment + charges) : null) : parseAmountInput(paymentExpr);
  const paymentDisplay = paymentAuto ? (payment != null ? amountToExpr(payment) : "") : paymentExpr;
  const selectedBills = recurringIds.map((id) => bills.find((b) => b.id === id)).filter((b): b is RecurringItem => !!b);
  const linkedMonthly = linkedBillsMonthlyTotal(selectedBills);
  const owed = direction === "owed";
  const canSave = !busy && !!name.trim() && balance != null && (isEdit ? balance >= 0 : balance > 0) && (!constant || paymentsLeft != null);
  const savedDraft = { ...draft, minimumPayment: payment ?? 0 };
  const schedule = balance != null && balance > 0 ? instalmentSchedule(savedDraft, balance, { termMonths: paymentsLeft }) : [];
  const preview = notice({
    balance: balance ?? 0,
    payment: payment ?? 0,
    charges,
    rate,
    owed,
    payoffMonth: schedule.length > 0 ? addMonths(firstScheduledMonth(draft), schedule.length - 1) : undefined,
    estimated: isEstimate(draft),
  });
  const servicePayment = capitalAndInterestPayment({ minimumPayment: payment ?? 0, monthlyCharges: charges });
  const payoffAtPayment =
    balance != null && balance > 0 && payment != null && payment > charges && servicePayment > 0
      ? payoffMonths(balance, servicePayment, monthlyRate(rate))
      : null;
  const monthYearFmt = new Intl.DateTimeFormat(locale, { month: "short", year: "numeric" });
  const endMonthLabel = endMonth ? monthYearFmt.format(new Date(`${endMonth}-01T12:00:00`)) : null;
  const firstPaymentOptions = Array.from({ length: FIRST_PAYMENT_CHOICES }, (_, i) => addMonths(startMonthForTerm, i));
  if (firstPaymentMonth && !firstPaymentOptions.includes(firstPaymentMonth)) firstPaymentOptions.unshift(firstPaymentMonth);
  const monthLabel = (month: string) => monthYearFmt.format(new Date(`${month}-01T12:00:00`));
  const showPaymentMonths =
    !constant && !paymentAuto && termMonths == null && balance != null && balance > 0 && payment != null && payment > 0;
  const termPayment = installment != null ? round2(installment + charges) : null;
  const showPaymentMismatch =
    !constant && !paymentAuto && termMonths != null && termPayment != null && payment != null && payment > 0 && Math.abs(payment - termPayment) >= 0.01;

  function applyRecurringIds(ids: number[]) {
    setRecurringIds(ids);
    if (paymentOverridden) return;
    const linked = ids.map((id) => bills.find((b) => b.id === id)).filter((b): b is RecurringItem => !!b);
    setPaymentAuto(false);
    setPaymentExpr(amountToExpr(linkedBillsMonthlyTotal(linked)));
  }

  function applyLinkedPayment() {
    setPaymentAuto(false);
    setPaymentExpr(amountToExpr(linkedMonthly));
    setPaymentOverridden(false);
  }

  function toggleAutoBill(on: boolean) {
    if (on) {
      // A category is mandatory: open the picker; it only turns on once one is chosen.
      setRecurringCatOpen(true);
    } else {
      setAutoCreateBill(false);
      setRecurringCategoryId("");
    }
  }

  async function save() {
    if (!canSave || balance == null) return;
    setBusy(true);
    const body = {
      name: name.trim(),
      direction,
      startingBalance: balance,
      originalAmount: original || null,
      minimumPayment: payment || 0,
      interestRate: rate,
      rateType,
      instalmentType,
      firstPaymentMonth,
      startDate,
      startMonth: startMonthForTerm,
      endMonth,
      termMonths,
      monthlyCharges: charges,
      reportedPayment: reported,
      balanceDate,
      color: color || null,
      icon: icon || null,
      notes: notes.trim() || null,
      bankId: direction === "owe" && cardId ? Number(cardId) : null,
      recurringIds,
    };
    await fetch("/api/debts", {
      method: isEdit ? "PATCH" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        isEdit
          ? { id: debt.id, ...body }
          : {
              ...body,
              createRecurringBill: autoCreateBill,
              recurringCategoryId: autoCreateBill ? recurringCategory?.id ?? null : null,
            },
      ),
    });
    setBusy(false);
    onClose();
    router.refresh();
  }

  async function remove() {
    if (!debt) return;
    const ok = await confirm({
      title: t("confirmDelete", { name: debt.name }),
      body: t("confirmDeleteBody"),
      confirmLabel: t("confirmDeleteLabel"),
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    await fetch("/api/debts", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: debt.id }),
    });
    setBusy(false);
    onClose();
    onDeleted?.();
    router.refresh();
  }

  const subDialogOpen = iconOpen || recurringOpen || recurringCatOpen;

  return (
    <>
      <ClearDialogHeader title={title} subtitle={t("subtitle")} onClose={onClose} closeLabel={t("close")} />

      <div data-tip-anchor="debtDirection" className="flex">
        <Segmented
          label={t("type")}
          surface="tile"
          value={direction}
          onChange={setDirection}
          className="w-full [&>button]:flex-1 [&>button]:gap-2"
          items={[
            { value: "owe", label: <><IconTrendingDown aria-hidden size={18} stroke={2} />{t("owe")}</> },
            { value: "owed", label: <><IconTrendingUp aria-hidden size={18} stroke={2} />{t("owed")}</> },
          ]}
        />
      </div>

      <IconChoiceRow
        anchor="debtIcon"
        label={t("iconColor")}
        tile={<DebtIcon icon={icon} color={color} owed={owed} size="xxl" />}
        subject={{ kind: "debt", name: name.trim() }}
        value={{ icon, color }}
        onChange={(c) => {
          setIcon(c.icon);
          if (c.color) setColor(c.color);
        }}
        open={iconOpen}
        onOpenChange={setIconOpen}
      />

      <ClearField label={t("name")} htmlFor="debt-name">
        <ClearInput
          id="debt-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={owed ? t("namePlaceholderOwed") : t("namePlaceholderOwe")}
          className="font-bold"
        />
      </ClearField>

      <div className="grid gap-3 sm:grid-cols-2">
        <ClearField label={t("balance")} htmlFor="debt-balance">
          <MoneyInput id="debt-balance" value={balanceExpr} onChange={setBalanceExpr} allowNegative={false} />
        </ClearField>

        <div data-tip-anchor="debtBalanceDate" role="group" aria-labelledby="debt-balance-date" className="flex flex-col gap-1.5">
          <span className="flex items-center gap-1.5">
            <span id="debt-balance-date" className={LABEL}>{t("balanceAsOf")}</span>
            <InfoHint label={t("balanceDateInfo")}>{t("balanceDateHint")}</InfoHint>
          </span>
          <DatePicker
            value={balanceDate}
            onChange={setBalanceDate}
            label={balanceDate === todayISO() ? t("today") : dateLabel(balanceDate)}
            triggerClassName={DATE_TRIGGER}
          />
        </div>

        <div role="group" aria-labelledby="debt-instalment-type" className="flex flex-col gap-1.5 sm:col-span-2">
          <span id="debt-instalment-type" className={LABEL}>{t("instalmentType")}</span>
          <Segmented
            label={t("instalmentType")}
            surface="tile"
            value={instalmentType}
            onChange={setInstalmentType}
            className="w-full [&>button]:min-w-0 [&>button]:flex-1 [&>button]:px-2"
            items={INSTALMENT_TYPES.map((value) => ({ value, label: <span className="truncate">{t(`instalmentTypes.${value}.label`)}</span> }))}
          />
          <p className={HINT}>{t(`instalmentTypes.${instalmentType}.hint`)}</p>
        </div>

        <div data-tip-anchor="debtMinPayment" className="flex flex-col gap-1.5">
          {constant ? (
            <>
              <span className={LABEL}>{t("firstInstalment")}</span>
              <output htmlFor="debt-balance debt-rate debt-term" className="flex h-12 items-center rounded-clear-row border-[1.5px] border-clear-line px-4 text-[15px] font-extrabold tabular-nums">
                <MoneyText>{payment != null ? formatEur(payment) : "—"}</MoneyText>
              </output>
              <p className={HINT}>{paymentsLeft == null ? t("constantNeedsTerm") : t("constantDecreases")}</p>
            </>
          ) : (
          <ClearField label={instalmentType === "irregular" ? t("minPaymentEstimate") : t("minPayment")} htmlFor="debt-payment">
            <MoneyInput
              allowNegative={false}
              id="debt-payment"
              value={paymentDisplay}
              onChange={(v) => {
                setPaymentExpr(v);
                setPaymentAuto(false);
                setPaymentOverridden(true);
              }}
              trailing={<span className="shrink-0 text-[13px] font-semibold whitespace-nowrap text-clear-muted">{t("perMonth")}</span>}
            />
          </ClearField>
          )}
          {showPaymentMonths && (
            <p className="m-0 text-[13px] leading-[1.45] text-clear-muted">
              <MoneyText>
                {payoffAtPayment == null ? t("neverAtPayment") : t("monthsAtPayment", { count: payoffAtPayment })}
              </MoneyText>
            </p>
          )}
          {showPaymentMismatch && termPayment != null && payment != null && (
            <p className="m-0 text-[13px] leading-[1.45] text-clear-muted">
              <MoneyText>
                {t("termNeedsPayment", { amount: formatEur(termPayment), payment: formatEur(payment) })}
              </MoneyText>
            </p>
          )}
          {!constant && linkedMonthly > 0 && selectedBills.length > 0 && (
            <p className="m-0 text-[13px] leading-[1.45] text-clear-muted">
              <MoneyText>{paymentOverridden
                ? t("paymentOverridden", { amount: approx(formatEur(linkedMonthly), selectedBills.some(isVariableAmount)), count: selectedBills.length })
                : t("paymentFromLinked", { amount: approx(formatEur(linkedMonthly), selectedBills.some(isVariableAmount)), count: selectedBills.length })}</MoneyText>
              {paymentOverridden && (
                <>
                  {" "}
                  <button type="button" onClick={applyLinkedPayment} className="cursor-pointer font-bold text-clear-ember-text hover:underline">
                    {t("useLinkedAmount")}
                  </button>
                </>
              )}
            </p>
          )}
        </div>

        <div data-tip-anchor="debtInterest" className="flex flex-col gap-1.5">
          <RateField id="debt-rate" initial={debt?.interestRate ?? null} value={rate} onChange={setRate}>
            <Segmented
              label={t("rateType")}
              size="sm"
              surface="tile"
              value={rateType}
              onChange={setRateType}
              items={[
                { value: "fixed", label: t("rateFixed") },
                { value: "variable", label: t("rateVariable") },
              ]}
            />
          </RateField>
          {rateType === "variable" && <p className={HINT}>{t("rateVariableHint")}</p>}
        </div>

        <ClearField
          label={t("termMonths")}
          htmlFor="debt-term"
          hint={endMonthLabel ? t("termHint", { date: endMonthLabel }) : undefined}
        >
          <ClearInput
            id="debt-term"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            value={termInput}
            onChange={(e) => setTermInput(sanitizeTerm(e.target.value))}
            placeholder="—"
            className="font-bold tabular-nums"
          />
        </ClearField>

        <ClearField
          label={t("monthlyCharges")}
          htmlFor="debt-charges"
          hint={t("monthlyChargesHint")}
        >
          <MoneyInput
            allowNegative={false}
            id="debt-charges"
            value={chargesExpr}
            onChange={setChargesExpr}
            trailing={<span className="shrink-0 text-[13px] font-semibold whitespace-nowrap text-clear-muted">{t("perMonth")}</span>}
          />
        </ClearField>

        <ClearField
          label={t("reportedPayment")}
          htmlFor="debt-reported-payment"
          hint={reported != null && payment != null && Math.abs(reported - payment) >= 0.01
            ? t("reportedPaymentDiff", { amount: formatEur(Math.abs(reported - payment)) })
            : t("reportedPaymentHint")}
        >
          <MoneyInput
            allowNegative={false}
            id="debt-reported-payment"
            value={reportedExpr}
            onChange={setReportedExpr}
          />
        </ClearField>

        <div role="group" aria-labelledby="debt-first-payment" className="flex flex-col gap-1.5">
          <span className="flex items-center gap-1.5">
            <span id="debt-first-payment" className={LABEL}>{t("firstPayment")}</span>
            <InfoHint label={t("firstPaymentInfo")}>{t("firstPaymentHint")}</InfoHint>
          </span>
          <ClearSelect
            value={firstPaymentMonth}
            onChange={setFirstPaymentMonth}
            ariaLabelledBy="debt-first-payment"
            className="font-bold"
            options={[{ value: null, label: t("firstPaymentAuto") }, ...firstPaymentOptions.map((month) => ({ value: month, label: monthLabel(month) }))]}
          />
        </div>

        {direction === "owe" && cards.length > 0 && (
          <div role="group" aria-labelledby="debt-card" className="flex flex-col gap-1.5">
            <span className="flex items-center gap-1.5">
              <span id="debt-card" className={LABEL}>{t("card")}</span>
              <InfoHint label={t("card")}>{t("cardHint")}</InfoHint>
            </span>
            <ClearSelect
              value={cardId}
              onChange={setCardId}
              ariaLabelledBy="debt-card"
              className="font-bold"
              options={[{ value: "", label: t("cardNone") }, ...cards.map((c) => ({ value: String(c.id), label: c.displayName ?? c.accountNumber ?? "" }))]}
            />
          </div>
        )}

        <div data-tip-anchor="debtStartDate" role="group" aria-labelledby="debt-start-date" className="flex flex-col gap-1.5">
          <span id="debt-start-date" className={LABEL}>{t("startDate")}</span>
          <DatePicker value={startDate} onChange={setStartDate} label={dateLabel(startDate)} triggerClassName={DATE_TRIGGER} />
        </div>

        <div data-tip-anchor="debtOriginalAmount" className="flex flex-col gap-1.5">
          {/* Not a ClearField: the "?" button can't sit inside a <label>. */}
          <span className="flex items-center gap-1.5">
            <label htmlFor="debt-original" className={LABEL}>
              {t("originalAmount")}
            </label>
            <InfoHint label={t("originalInfo")}>{t("originalHint")}</InfoHint>
          </span>
          <MoneyInput
            allowNegative={false}
            id="debt-original"
            value={originalExpr}
            onChange={setOriginalExpr}
          />
          {original != null && balance != null && original > balance && (
            <p className={HINT}>
              <MoneyText>{owed ? t("receivedSoFar", { amount: formatEurWhole(original - balance) }) : t("paidSoFar", { amount: formatEurWhole(original - balance) })}</MoneyText>
            </p>
          )}
        </div>
      </div>

      <PaymentNotice notice={preview} />

      <div className="flex flex-col gap-2 rounded-clear-tile bg-clear-tile p-2">
        <button
          type="button"
          data-tip-anchor="debtLinkedBills"
          onClick={() => setRecurringOpen(true)}
          disabled={autoCreateBill}
          className="flex min-h-14 w-full cursor-pointer items-center gap-3 rounded-clear-row px-2 text-left transition-colors hover:bg-clear-card disabled:cursor-default disabled:opacity-45 disabled:hover:bg-transparent"
        >
          <span aria-hidden className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-clear-sky text-clear-sky-ink">
            <IconLink size={16} stroke={2.2} />
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-[15px] font-bold">{t("linkedBills")}</span>
            <span className="truncate text-[13px] text-clear-muted">
              {autoCreateBill
                ? t("linkedDisabled")
                : selectedBills.length === 0
                  ? t("linkedNone")
                  : selectedBills.length === 1
                    ? selectedBills[0].friendlyName ?? selectedBills[0].name
                    : t("billsCount", { count: selectedBills.length })}
            </span>
          </span>
          <IconChevronRight aria-hidden size={18} stroke={2.2} className="shrink-0 text-clear-muted" />
        </button>

        {!isEdit && (
          <div data-tip-anchor="debtAutoBill" className="flex flex-col gap-1 px-2 pt-1 pb-2">
            <div className="flex min-h-11 items-center gap-3">
              <span aria-hidden className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-clear-mint text-clear-mint-ink">
                <IconReload size={16} stroke={2.2} />
              </span>
              <span id="debt-autobill-label" className="flex-1 text-[15px] font-bold">{t("autoBill")}</span>
              <ClearSwitch checked={autoCreateBill} onCheckedChange={toggleAutoBill} labelledBy="debt-autobill-label" />
            </div>
            {autoCreateBill && (
              <p className="m-0 pl-11 text-[13px] leading-[1.5] text-clear-ink-2">
                <MoneyText>{recurringCategory
                  ? t.rich("autoBillSummaryIn", {
                      name: name.trim() || "…",
                      amount: payment ? formatEur(payment) : t("minPaymentFallback"),
                      category: recurringCategory.name,
                      cat: (chunks) => (
                        <button type="button" onClick={() => setRecurringCatOpen(true)} className="cursor-pointer font-bold text-clear-ink underline underline-offset-2">
                          <MoneyText>{chunks}</MoneyText>
                        </button>
                      ),
                    })
                  : t("autoBillSummary", { name: name.trim() || "…", amount: payment ? formatEur(payment) : t("minPaymentFallback") })}</MoneyText>
              </p>
            )}
          </div>
        )}
      </div>

      <div data-tip-anchor="debtNote">
        <ClearField label={t("note")} htmlFor="debt-note">
          <textarea
            id="debt-note"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={t("notePlaceholder")}
            rows={2}
            className="w-full resize-none rounded-clear-row border-[1.5px] border-transparent bg-clear-tile px-4 py-3 font-clear text-[15px] text-clear-ink outline-none transition-colors placeholder:text-clear-placeholder focus:border-clear-ink"
          />
        </ClearField>
      </div>

      <ClearDialogFooterDock className="pb-1">
        <ClearDialogFooter
          destructive={
            <>
              {isEdit && (
                <button type="button" onClick={remove} disabled={busy} className={clearButtonVariants({ variant: "danger" })}>
                  <IconTrash aria-hidden />
                  {t("delete")}
                </button>
              )}
              <button
                type="button"
                data-tip-anchor="debtHelp"
                onClick={() => setTourToken((n) => n + 1)}
                aria-label={t("whatDoFieldsDo")}
                title={t("whatDoFieldsDo")}
                className={clearButtonVariants({ variant: "ghost", size: "icon" })}
              >
                <IconHelpCircle aria-hidden />
              </button>
            </>
          }
        >
          <button type="button" onClick={onClose} className={clearButtonVariants({ variant: "secondary" })}>
            {t("cancel")}
          </button>
          <button type="button" data-tip-anchor="debtSave" onClick={save} disabled={!canSave} className={clearButtonVariants()}>
            {busy ? t("saving") : t("save")}
          </button>
        </ClearDialogFooter>
      </ClearDialogFooterDock>

      <RecurringMultiPicker bills={bills} selected={recurringIds} open={recurringOpen} onOpenChange={setRecurringOpen} onApply={applyRecurringIds} />

      {/* The one category picker; choosing one turns "also create a recurring bill" on,
          cancelling (or clearing) leaves it off. */}
      <CategoryPickerSheet
        categories={categories}
        current={recurringCategoryId || undefined}
        open={recurringCatOpen}
        onOpenChange={setRecurringCatOpen}
        onChange={(v) => {
          setRecurringCategoryId(v);
          setAutoCreateBill(!!v);
          if (v) setRecurringIds([]);
        }}
      />

      {/* Explains that linking a bill also sets the payment — shown the first time the
          picker is opened, and exempt from "Don't show again" (see tips.ts). */}
      <ContextualTip inDialog id="debtLinkedPayment" active={recurringOpen} />

      {/* Every field once, in the order you fill them in — automatically the first time
          a debt is added, and replayable from the help button. Paused while a sub-sheet
          is up so a card never points at a field hidden behind it. */}
      <FormTour id="debtFormTour" steps={DEBT_TOUR_STEPS} active={open && !isEdit && !subDialogOpen} replayToken={tourToken} />
    </>
  );
}
