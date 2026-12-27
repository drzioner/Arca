"use client";

import { useId, useState } from "react";
import { useTranslations } from "next-intl";
import {
  IconArrowDownLeft,
  IconArrowUpRight,
  IconArrowsLeftRight,
  IconCash,
  IconCheck,
  IconGift,
  IconPlus,
  IconReceiptRefund,
  IconReportMoney,
  IconScale,
  IconTag,
  IconUsers,
} from "@tabler/icons-react";
import type { Category } from "@/db/schema";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { ClearDialogFooter, ClearDialogHeader } from "@/components/clear/dialog-chrome";
import { ClearField, ClearInput } from "@/components/clear/field";
import { ClearSwitch } from "@/components/clear/switch";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { ClearSelect } from "@/components/settings/accounts/clear-select";
import { useAccountTypeLabels } from "@/app/settings/account-edit-dialogs";
import { Icon } from "@/components/icon";
import {
  MOVEMENT_NOTE_MAX,
  debtDirectionForChoice,
  peopleChoicesFor,
  pickGiftCategories,
  type PeopleChoice,
} from "@/lib/money-choices";
import { resolveGroupDecisionAction } from "@/app/actions/money-moves";
import { cn } from "@/lib/utils";

export interface DebtOption {
  id: number;
  name: string;
  direction?: string;
}

export interface AccountOption {
  accountNumber: string;
  displayName: string | null;
  cardType: string | null;
}

const CHOICE_ICONS: Record<PeopleChoice, typeof IconTag> = {
  expense: IconTag,
  income: IconTag,
  gift_sent: IconGift,
  gift_received: IconGift,
  loan_given: IconArrowUpRight,
  loan_repayment_received: IconArrowDownLeft,
  loan_received: IconReportMoney,
  loan_repayment_paid: IconScale,
  reimbursement: IconReceiptRefund,
  own_account: IconArrowsLeftRight,
};

/**
 * Picks an existing debt matching `direction` ("owed" = Me deben, "owe" = Debo), or
 * types a new person's name to create one in a single step.
 */
export function PersonDebtPicker({
  direction,
  debts,
  debtId,
  newDebtName,
  onChange,
  idPrefix,
}: {
  direction: "owe" | "owed";
  debts: readonly DebtOption[];
  debtId: string;
  newDebtName: string;
  onChange: (next: { debtId: string; newDebtName: string }) => void;
  idPrefix: string;
}) {
  const t = useTranslations("moneyMoves");
  const filtered = debts.filter((d) => (d.direction ?? "owe") === direction);
  const creating = debtId === "__new__" || (filtered.length === 0 && debtId === "");

  return (
    <div className="flex flex-col gap-2.5">
      {filtered.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <span id={`${idPrefix}-person`} className="text-[13px] font-bold text-clear-ink-2">
            {t(direction === "owed" ? "personOwed" : "personOwe")}
          </span>
          <ClearSelect
            value={creating ? "__new__" : debtId}
            onChange={(value) => {
              if (value === "__new__") {
                onChange({ debtId: "__new__", newDebtName });
              } else {
                onChange({ debtId: value, newDebtName: "" });
              }
            }}
            ariaLabelledBy={`${idPrefix}-person`}
            options={[
              { value: "__new__", label: t(direction === "owed" ? "newPersonOwed" : "newPersonOwe") },
              ...filtered.map((d) => ({ value: String(d.id), label: d.name })),
            ]}
          />
        </div>
      )}
      {creating && (
        <ClearField
          label={t(direction === "owed" ? "newPersonOwedLabel" : "newPersonOweLabel")}
          htmlFor={`${idPrefix}-new-person`}
          hint={t(direction === "owed" ? "newPersonOwedHint" : "newPersonOweHint")}
        >
          <div className="relative flex items-center">
            <IconPlus size={16} aria-hidden className="pointer-events-none absolute left-3.5 text-clear-muted" />
            <ClearInput
              id={`${idPrefix}-new-person`}
              value={newDebtName}
              maxLength={120}
              placeholder={t("personNamePlaceholder")}
              onChange={(e) => onChange({ debtId: "__new__", newDebtName: e.target.value })}
              className="pl-9"
            />
          </div>
        </ClearField>
      )}
      <p className="m-0 text-[13px] text-clear-muted">{t("loanNeverRemembered")}</p>
    </div>
  );
}

/**
 * Quick pills for gift/support categories (defaults created for friends/family), plus a
 * button to open the full category picker for anything else.
 */
export function GiftCategoryPills({
  categories,
  direction,
  selectedCategoryId,
  onSelect,
  onOther,
}: {
  categories: readonly Category[];
  direction: string;
  selectedCategoryId: number | null;
  onSelect: (categoryId: number) => void;
  onOther?: () => void;
}) {
  const t = useTranslations("moneyMoves");
  const options = pickGiftCategories(categories, direction);
  return (
    <div className="flex flex-col gap-2">
      <span className="text-[13px] font-bold text-clear-ink-2">
        {t(direction === "income" ? "giftReceivedCategory" : "giftSentCategory")}
      </span>
      <div className="flex flex-wrap gap-2">
        {options.map((cat) => {
          const on = selectedCategoryId === cat.id;
          return (
            <button
              key={cat.id}
              type="button"
              aria-pressed={on}
              onClick={() => onSelect(cat.id)}
              className={cn(
                "inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full border-2 bg-clear-tile pr-3.5 pl-1.5 text-sm font-bold outline-none transition-colors focus-visible:ring-3 focus-visible:ring-clear-ember/50",
                on ? "border-clear-ink" : "border-transparent hover:bg-clear-line",
              )}
            >
              <span aria-hidden className="inline-flex shrink-0 [&>*]:size-8!">
                <Icon iconKey={cat.icon} color={cat.color} soft round size="xs" glyphSize={15} />
              </span>
              {cat.name}
              {on && <IconCheck size={15} stroke={3} aria-hidden />}
            </button>
          );
        })}
        {onOther && (
          <button
            type="button"
            onClick={onOther}
            className="inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full border-[1.5px] border-clear-line px-3.5 text-sm font-bold text-clear-ink outline-none transition-colors hover:bg-clear-tile focus-visible:ring-3 focus-visible:ring-clear-ember/50"
          >
            <IconUsers size={16} aria-hidden />
            {t("otherCategory")}
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * Shared dialog for plain-language money decisions: used by Needs review's grouped
 * recipient cards and by the transaction detail panel.
 */
export function PeopleMoneyDialog({
  open,
  onOpenChange,
  title,
  subtitle,
  ids,
  direction,
  categories,
  debts,
  accounts,
  isGroup = false,
  isCashWithdrawal = false,
  initialNote = "",
  onPickCategory,
  onOpenSplit,
  onDone,
  sheetClassName,
  overlayClassName,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  subtitle?: string;
  ids: number[];
  direction: "expense" | "income";
  categories: Category[];
  debts: readonly DebtOption[];
  accounts: readonly AccountOption[];
  isGroup?: boolean;
  isCashWithdrawal?: boolean;
  initialNote?: string;
  onPickCategory: () => void;
  onOpenSplit?: () => void;
  onDone: (result: { ids: number[]; debtId?: number | null; choice: PeopleChoice | "cash_to_wallet" }) => void;
  sheetClassName?: string;
  overlayClassName?: string;
}) {
  const t = useTranslations("moneyMoves");
  const typeLabels = useAccountTypeLabels();
  const uid = useId();
  const giftDefaults = pickGiftCategories(categories, direction);
  const [choice, setChoice] = useState<PeopleChoice | "cash_to_wallet" | null>(null);
  const [giftCategoryId, setGiftCategoryId] = useState<number | null>(giftDefaults[0]?.id ?? null);
  const [debtId, setDebtId] = useState<string>("__new__");
  const [newDebtName, setNewDebtName] = useState<string>("");
  const [otherAccount, setOtherAccount] = useState<string>("");
  const [note, setNote] = useState<string>(initialNote);
  // Opt-in: the next transfer to the same person may be a loan.
  const [rememberRecipient, setRememberRecipient] = useState<boolean>(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"failed" | "month_closed" | "personRequired" | null>(null);

  const debtDir = choice ? debtDirectionForChoice(choice) : null;
  const isGift = choice === "gift_sent" || choice === "gift_received";
  const choices = peopleChoicesFor(direction);

  const canSubmit = (() => {
    if (!choice || busy) return false;
    if (choice === "expense" || choice === "income") return true;
    if (isGift) return (giftCategoryId ?? giftDefaults[0]?.id) != null;
    if (debtDir) {
      const pickedExisting = debtId && debtId !== "__new__";
      return !!pickedExisting || newDebtName.trim().length > 0;
    }
    return true;
  })();

  async function submit() {
    if (!choice || busy) return;
    if (choice === "expense" || choice === "income") {
      onOpenChange(false);
      onPickCategory();
      return;
    }
    if (debtDir && (debtId === "" || debtId === "__new__") && !newDebtName.trim()) {
      setError("personRequired");
      return;
    }
    setBusy(true);
    setError(null);
    const chosenCat = giftCategoryId ?? giftDefaults[0]?.id ?? null;
    const res = await resolveGroupDecisionAction({
      ids,
      choice,
      categoryId: isGift ? chosenCat : null,
      debtId: debtDir && debtId && debtId !== "__new__" ? Number(debtId) : null,
      newDebtName: debtDir && (!debtId || debtId === "__new__") ? newDebtName.trim() : null,
      note: note.trim() ? note.trim() : undefined,
      account: choice === "own_account" || choice === "cash_to_wallet" ? otherAccount || null : null,
      defaultCashName: t("defaultCashName"),
      // Only a group of gifts or support can be remembered, never a loan.
      rememberRecipient: isGroup && isGift && rememberRecipient,
    }).catch(() => ({ updated: 0, skippedLocked: 0, error: "failed" as const }));
    setBusy(false);
    if (res.error) {
      setError(res.error === "month_closed" ? "month_closed" : "failed");
      return;
    }
    if (res.updated === 0 && res.skippedLocked > 0) {
      setError("month_closed");
      return;
    }
    onOpenChange(false);
    onDone({ ids, debtId: res.debtId, choice });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent hideHeaderRow title={title} sheetClassName={sheetClassName} overlayClassName={overlayClassName}>
        <ClearDialogHeader title={title} subtitle={subtitle} onClose={() => onOpenChange(false)} />
        <div className="flex flex-col gap-4 py-1">
          {isCashWithdrawal && direction === "expense" && (
            <div className="flex flex-col gap-2.5 rounded-clear-tile bg-clear-mint/60 p-3.5">
              <div className="flex items-center gap-2 text-sm font-bold text-clear-ink">
                <IconCash size={18} aria-hidden />
                {t("cash.title")}
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    onOpenChange(false);
                    onPickCategory();
                  }}
                  className={cn(clearButtonVariants({ variant: "secondary", size: "sm" }), "min-h-11")}
                >
                  {t("cash.spentOn")}
                </button>
                {onOpenSplit && (
                  <button
                    type="button"
                    onClick={() => {
                      onOpenChange(false);
                      onOpenSplit();
                    }}
                    className={cn(clearButtonVariants({ variant: "secondary", size: "sm" }), "min-h-11")}
                  >
                    {t("cash.splitSpent")}
                  </button>
                )}
                <button
                  type="button"
                  aria-pressed={choice === "cash_to_wallet"}
                  onClick={() => {
                    setChoice("cash_to_wallet");
                    setError(null);
                  }}
                  className={cn(
                    clearButtonVariants({ variant: choice === "cash_to_wallet" ? "primary" : "surface", size: "sm" }),
                    "min-h-11",
                  )}
                >
                  {t("cash.keepAsCash")}
                </button>
              </div>
            </div>
          )}

          <div role="group" aria-label={t("peopleTitle")} className="flex flex-wrap gap-2">
            {choices.map((item) => {
              const on = choice === item;
              const ChoiceIcon = CHOICE_ICONS[item];
              return (
                <button
                  key={item}
                  type="button"
                  aria-pressed={on}
                  onClick={() => {
                    setChoice(item);
                    setError(null);
                    if ((item === "gift_sent" || item === "gift_received") && !giftCategoryId) {
                      setGiftCategoryId(giftDefaults[0]?.id ?? null);
                    }
                  }}
                  className={cn(
                    "inline-flex min-h-12 cursor-pointer items-center gap-2 rounded-full border-2 bg-clear-tile pr-4 pl-1.5 text-left text-[15px] font-bold outline-none transition-colors focus-visible:ring-3 focus-visible:ring-clear-ember/50",
                    on ? "border-clear-ink" : "border-transparent hover:bg-clear-line",
                  )}
                >
                  <span aria-hidden className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-clear-sky text-clear-sky-ink">
                    <ChoiceIcon size={16} stroke={2.2} />
                  </span>
                  <span>{t(`people.${item}`)}</span>
                  {on && <IconCheck size={16} stroke={3} aria-hidden />}
                </button>
              );
            })}
          </div>

          {choice && <p className="m-0 text-[13px] text-clear-ink-2">{t(`peopleEffect.${choice}`)}</p>}

          {isGift && (
            <div className="flex flex-col gap-3 rounded-clear-tile bg-clear-tile p-3.5">
              <GiftCategoryPills
                categories={categories}
                direction={direction}
                selectedCategoryId={giftCategoryId ?? giftDefaults[0]?.id ?? null}
                onSelect={setGiftCategoryId}
                onOther={() => {
                  onOpenChange(false);
                  onPickCategory();
                }}
              />
              {isGroup && (
                <div className="flex items-center justify-between gap-3 pt-1">
                  <div className="flex min-w-0 flex-col">
                    <span className="text-sm font-bold">{t("rememberGiftTitle")}</span>
                    <span className="text-xs text-clear-muted">{t("rememberGiftBody")}</span>
                  </div>
                  <ClearSwitch
                    checked={rememberRecipient}
                    onCheckedChange={setRememberRecipient}
                    aria-label={t("rememberGiftTitle")}
                  />
                </div>
              )}
            </div>
          )}

          {debtDir && (
            <div className="rounded-clear-tile bg-clear-tile p-3.5">
              <PersonDebtPicker
                direction={debtDir}
                debts={debts}
                debtId={debtId}
                newDebtName={newDebtName}
                onChange={(next) => {
                  setDebtId(next.debtId);
                  setNewDebtName(next.newDebtName);
                  setError(null);
                }}
                idPrefix={uid}
              />
            </div>
          )}

          {(choice === "own_account" || choice === "cash_to_wallet") && accounts.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <span id={`${uid}-acct`} className="text-[13px] font-bold text-clear-ink-2">
                {choice === "cash_to_wallet" ? t("cash.accountLabel") : t("otherAccount")}
              </span>
              <ClearSelect
                value={otherAccount}
                onChange={setOtherAccount}
                ariaLabelledBy={`${uid}-acct`}
                options={[
                  { value: "", label: choice === "cash_to_wallet" ? t("cash.autoCreate") : t("noOtherAccount") },
                  ...accounts
                    .filter((a) => (choice === "cash_to_wallet" ? a.cardType === "cash" : true))
                    .map((a) => ({
                      value: a.accountNumber,
                      label: `${a.displayName ?? a.accountNumber} · ${typeLabels.bankType(a.cardType)}`,
                    })),
                ]}
              />
            </div>
          )}

          {choice && choice !== "expense" && choice !== "income" && (
            <ClearField label={t("note")} htmlFor={`${uid}-note`}>
              <ClearInput
                id={`${uid}-note`}
                value={note}
                maxLength={MOVEMENT_NOTE_MAX}
                placeholder={t("notePlaceholder")}
                onChange={(e) => setNote(e.target.value)}
              />
            </ClearField>
          )}

          {error && (
            <p role="alert" className="m-0 rounded-clear-tile bg-clear-peach px-3.5 py-2.5 text-[13px] font-semibold text-clear-peach-ink">
              {error === "month_closed" ? t("monthClosed") : error === "personRequired" ? t("personRequired") : t("saveFailed")}
            </p>
          )}
        </div>
        <ClearDialogFooter>
          <button type="button" onClick={() => onOpenChange(false)} className={clearButtonVariants({ variant: "secondary" })}>
            {t("cancel")}
          </button>
          <button type="button" onClick={() => void submit()} disabled={!canSubmit} className={clearButtonVariants()}>
            {busy ? t("saving") : choice === "expense" || choice === "income" ? t("pickCategory") : t("confirm")}
          </button>
        </ClearDialogFooter>
      </DialogContent>
    </Dialog>
  );
}
