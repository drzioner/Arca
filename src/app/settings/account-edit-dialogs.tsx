"use client";

import { useEffect, useId, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import {
  IconAlertTriangle,
  IconBuildingBank,
  IconCalculator,
  IconChartLine,
  IconCheck,
  IconHome,
  IconInfoCircle,
  IconLink,
  IconPigMoney,
  IconPlus,
  IconTrash,
  IconUsers,
  IconWallet,
  IconX,
} from "@tabler/icons-react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { ClearDialogFooter, ClearDialogFooterDock, ClearDialogHeader } from "@/components/clear/dialog-chrome";
import { ClearField, ClearInput } from "@/components/clear/field";
import { ClearSwitch } from "@/components/clear/switch";
import { IconTile } from "@/components/clear/icon-tile";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { useConfirm } from "@/components/clear/confirm-dialog";
import type { ClearTone } from "@/components/clear/tones";
import { ClearSelect } from "@/components/settings/accounts/clear-select";
import { DatePicker } from "@/components/date-picker";
import { IconPickerDialog } from "@/components/icon-picker";
import { Icon, softIconColors } from "@/components/icon";
import { parseMoneyInput } from "@/lib/money-input";
import { formatEur, getCurrentCurrency } from "@/lib/format";
import { roundToCents } from "@/lib/transaction-splits";
import { TRANSFER_TYPES } from "@/lib/transfer-types";
import {
  MIN_MATCH_NAME_LENGTH,
  BANK_CARD_TYPES,
  extractPhoneFromMatchNames,
  hasNoBalance,
  isBankCardType,
  isPhoneMatchEntry,
  ledgerBalance,
  normalizePhoneDigits,
  parseMatchNames,
  syncPhoneInMatchNames,
  type HandKeptType,
} from "@/lib/account-names";
import { cn } from "@/lib/utils";
import type { Bank, VermogenAccount } from "@/db/schema";
import { MoneyText } from "@/components/clear/money";
import { MoneyInput } from "@/components/clear/money-input";

// ─── Account vocabularies ────────────────────────────────────────────────────
// banks.cardType and vermogen_accounts.type keep their stored values; only the
// labels (accountForms.bankTypes / accountForms.assetTypes) and glyphs live here.
// "untyped" is not a stored value: it is how an account with no type yet reads
// (bankForm.untyped), and picking it clears the type.

export const BANK_TYPES = [...BANK_CARD_TYPES] as const;
type BankType = (typeof BANK_TYPES)[number];

/** The type picker's options: the five types plus "Sin tipo" for the not set one. */
export const BANK_TYPE_OPTIONS = [...BANK_TYPES, "untyped"] as const;
export type BankTypeOption = (typeof BANK_TYPE_OPTIONS)[number];

export function isBankTypeOption(v: string | null | undefined): v is BankTypeOption {
  return v === "untyped" || isBankCardType(v);
}

/** What an account type picker holds as the value to store: "untyped" is null. */
export function bankTypeToStore(v: BankTypeOption): string | null {
  return v === "untyped" ? null : v;
}

// The order the type tiles show in: accounts first, then things you own.
export const ASSET_TYPES = ["spaarrekening", "beleggingen", "betaalrekening", "gezamenlijk", "bezitting"] as const satisfies readonly HandKeptType[];
type AssetType = (typeof ASSET_TYPES)[number];

export const ASSET_TYPE_STYLE: Record<AssetType, { icon: typeof IconWallet; tone: ClearTone }> = {
  spaarrekening: { icon: IconPigMoney, tone: "sky" },
  beleggingen: { icon: IconChartLine, tone: "mint" },
  betaalrekening: { icon: IconWallet, tone: "stone" },
  gezamenlijk: { icon: IconUsers, tone: "lilac" },
  bezitting: { icon: IconHome, tone: "butter" },
};

const TRANSFER_KINDS = TRANSFER_TYPES.map((t) => t.value).filter(
  (v) => v !== "other" && v !== "cash_advance" && v !== "loan_received" && v !== "loan_given" && v !== "loan_repayment_received" && v !== "loan_repayment_paid",
);

export const DEFAULT_BANK_COLOR = "#2f7bf6";
export const DEFAULT_ASSET_COLOR = "#0f9d8c";

function isBankType(v: string | null | undefined): v is BankType {
  return !!v && (BANK_TYPES as readonly string[]).includes(v);
}

function isAssetType(v: string | null | undefined): v is AssetType {
  return !!v && (ASSET_TYPES as readonly string[]).includes(v);
}

/** Translated labels for a bank's cardType and an asset's type; unknown values pass through. */
export function useAccountTypeLabels() {
  const t = useTranslations("accountForms");
  return {
    // No type yet reads as "Sin tipo" of its own, never as a default's label.
    bankType: (v: string | null | undefined) => (isBankType(v) ? t(`bankTypes.${v}`) : v == null || v === "" ? t("bankTypes.untyped") : v),
    assetType: (v: string | null | undefined) => (isAssetType(v) ? t(`assetTypes.${v}`) : v ?? ""),
  };
}

/** The glyph of an account: its chosen icon as a soft tile, else `fallback` tinted with its colour. */
export function AccountGlyph({
  icon,
  color,
  fallback: Fallback,
  size = "md",
}: {
  icon: string | null;
  color: string;
  fallback: typeof IconWallet;
  size?: "sm" | "md";
}) {
  if (icon) return <Icon iconKey={icon} color={color} size={size} soft />;
  const tint = softIconColors(color);
  return (
    <span
      aria-hidden
      className={cn("inline-flex shrink-0 items-center justify-center rounded-clear-icon", size === "sm" ? "size-8" : "size-10")}
      style={{ background: tint.background, color: tint.foreground }}
    >
      <Fallback size={size === "sm" ? 17 : 20} stroke={2} />
    </span>
  );
}

export function assetGlyph(type: string) {
  return isAssetType(type) ? ASSET_TYPE_STYLE[type].icon : IconWallet;
}

// ─── Shared form bits ────────────────────────────────────────────────────────

function todayISO() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/** A number as the money field shows it: "1950,5" → "1950,50"-style, no float noise. */
export function moneyToExpr(n: number) {
  return String(roundToCents(n)).replace(".", ",");
}

const FIELD_BOX =
  "flex h-12 items-center gap-1.5 rounded-clear-row border-[1.5px] border-transparent bg-clear-tile px-4 transition-colors focus-within:border-clear-ink";
export const FIELD_LABEL = "text-[13px] font-bold text-clear-ink-2";
export const DATE_TRIGGER =
  "mt-0 mb-0 h-12 rounded-clear-row border-[1.5px] border-transparent bg-clear-tile px-4 font-clear text-[15px] font-bold text-clear-ink focus-visible:border-clear-ink focus-visible:ring-0";

function useDateLabel() {
  const t = useTranslations("accountForms");
  const locale = useLocale();
  const fmt = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" });
  return (date: string) => (date === todayISO() ? t("today") : fmt.format(new Date(`${date}T12:00:00`)));
}

/** Label + DatePicker, the label naming the picker's group. */
function DateField({
  label,
  value,
  onChange,
  onClear,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  onClear?: () => void;
}) {
  const t = useTranslations("accountForms");
  const dateLabel = useDateLabel();
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} className="flex flex-col gap-1.5">
      <span id={id} className={FIELD_LABEL}>{label}</span>
      <DatePicker
        value={value}
        onChange={onChange}
        onClear={onClear}
        label={value ? dateLabel(value) : t("notSet")}
        triggerClassName={DATE_TRIGGER}
      />
    </div>
  );
}

/**
 * The other names an account goes by in transactions ("MY BANK**4527"), one field each
 * with a remove button, and "Add a name". Names shorter than MIN_MATCH_NAME_LENGTH are
 * dropped on save (they would match half the transactions).
 */
function MatchNamesField({ names, onChange, label, hint }: { names: string[]; onChange: (v: string[]) => void; label: string; hint: string }) {
  const t = useTranslations("accountForms");
  const ids = useId();
  const [focusIndex, setFocusIndex] = useState<number | null>(null);
  return (
    <div className="flex flex-col gap-1.5">
      <span id={`${ids}-label`} className={FIELD_LABEL}>{label}</span>
      {names.map((name, i) => (
        <div key={i} className={cn(FIELD_BOX, "pr-1.5")}>
          <input
            type="text"
            autoComplete="off"
            aria-label={t("names.field", { number: i + 1 })}
            autoFocus={i === focusIndex}
            value={name}
            onChange={(e) => onChange(names.map((n, j) => (j === i ? e.target.value : n)))}
            placeholder={t("names.placeholder")}
            className="min-w-0 flex-1 border-none bg-transparent p-0 font-clear text-[15px] font-bold text-clear-ink outline-none placeholder:font-semibold placeholder:text-clear-placeholder"
          />
          <button
            type="button"
            onClick={() => onChange(names.filter((_, j) => j !== i))}
            aria-label={t("names.remove")}
            className={cn(clearButtonVariants({ variant: "ghost", size: "icon" }), "size-9 text-clear-muted hover:bg-clear-line hover:text-clear-ink")}
          >
            <IconX aria-hidden />
          </button>
        </div>
      ))}
      <span className="text-[13px] text-clear-muted">
        {hint}{" "}
        <button
          type="button"
          onClick={() => {
            setFocusIndex(names.length);
            onChange([...names, ""]);
          }}
          className="inline-flex cursor-pointer items-center gap-0.5 font-bold text-clear-ember-text hover:underline"
        >
          <IconPlus size={14} stroke={2.5} aria-hidden />
          {t("names.add")}
        </button>
      </span>
      {names.some((n) => n.trim() && n.replace(/\s+/g, "").length < MIN_MATCH_NAME_LENGTH) && (
        <span className="text-[13px] text-clear-ember-text">{t("names.tooShort", { count: MIN_MATCH_NAME_LENGTH })}</span>
      )}
    </div>
  );
}

/** A day of the month, 1 to 31; empty when not set. */
function MonthDayField({ id, label, hint, value, onChange }: { id: string; label: string; hint: string; value: string; onChange: (v: string) => void }) {
  return (
    <ClearField label={label} htmlFor={id} hint={hint}>
      <ClearInput
        id={id}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        value={value}
        onChange={(e) => {
          const digits = e.target.value.replace(/\D/g, "").slice(0, 2);
          onChange(digits === "" ? "" : String(Math.min(31, Math.max(1, Number(digits)))));
        }}
        placeholder="—"
        className="font-bold tabular-nums"
      />
    </ClearField>
  );
}

/** The "Include in net worth" tile. */
function NetWorthSwitch(props: { checked: boolean; onChange: (v: boolean) => void; hint: string }) {
  const t = useTranslations("accountForms");
  return <SwitchTile label={t("includeInNetWorth")} {...props} />;
}

function SwitchTile({ label, checked, onChange, hint }: { label: string; checked: boolean; onChange: (v: boolean) => void; hint: string }) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-4 rounded-clear-tile bg-clear-tile px-4 py-3.5">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span id={`${id}-label`} className="text-[15px] font-bold">{label}</span>
        <span id={`${id}-hint`} className="text-[13px] text-clear-muted">{hint}</span>
      </div>
      <ClearSwitch checked={checked} onCheckedChange={onChange} labelledBy={`${id}-label`} />
    </div>
  );
}

/** Name field with the account glyph inside it; the glyph opens the icon & colour sheet. */
function NameField({
  id,
  label,
  value,
  onChange,
  placeholder,
  glyph,
  onGlyphClick,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  glyph: React.ReactNode;
  onGlyphClick: () => void;
}) {
  const t = useTranslations("accountForms");
  return (
    <ClearField label={label} htmlFor={id}>
      <div className={cn(FIELD_BOX, "gap-2.5 pl-2")}>
        <button
          type="button"
          onClick={onGlyphClick}
          aria-label={t("chooseIconColor")}
          title={t("chooseIconColor")}
          className="shrink-0 cursor-pointer rounded-clear-icon outline-none transition-transform focus-visible:ring-3 focus-visible:ring-clear-ember/50 active:scale-[0.94]"
        >
          {glyph}
        </button>
        <input
          id={id}
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          autoComplete="off"
          className="min-w-0 w-full flex-1 border-none bg-transparent p-0 font-clear text-[15px] font-bold text-clear-ink outline-none placeholder:font-semibold placeholder:text-clear-placeholder"
        />
      </div>
    </ClearField>
  );
}

/** The nested "Icon & colour" picker for an account. */
function IconColorDialog({
  open,
  onOpenChange,
  name,
  icon,
  onIconChange,
  color,
  onColorChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  name: string;
  icon: string | null;
  onIconChange: (v: string | null) => void;
  color: string;
  onColorChange: (v: string) => void;
}) {
  return (
    <IconPickerDialog
      open={open}
      onOpenChange={onOpenChange}
      subject={{ kind: "account", name: name.trim() }}
      value={{ icon, color }}
      onApply={(c) => {
        onIconChange(c.icon);
        if (c.color) onColorChange(c.color);
      }}
    />
  );
}

function FormFooter({
  busy,
  canSave,
  primaryLabel,
  onCancel,
  onSave,
  onDelete,
}: {
  busy: boolean;
  canSave: boolean;
  primaryLabel: string;
  onCancel: () => void;
  onSave: () => void;
  onDelete?: () => void;
}) {
  const t = useTranslations("accountForms");
  return (
    <ClearDialogFooterDock className="border-t border-clear-ground pt-[18px] pb-1">
      <ClearDialogFooter
        destructive={
          onDelete && (
            <button type="button" onClick={onDelete} disabled={busy} className={clearButtonVariants({ variant: "danger" })}>
              <IconTrash aria-hidden />
              {t("delete")}
            </button>
          )
        }
      >
        <button type="button" onClick={onCancel} className={clearButtonVariants({ variant: "secondary" })}>
          {t("cancel")}
        </button>
        <button type="button" onClick={onSave} disabled={!canSave} className={clearButtonVariants()}>
          {busy ? t("saving") : primaryLabel}
        </button>
      </ClearDialogFooter>
    </ClearDialogFooterDock>
  );
}

// ─── Bank account: add or edit ───────────────────────────────────────────────

/**
 * Add a bank account (`bank` null) or edit one. Adding sets the IBAN that imported
 * rows are matched on, a starting balance and the date it was true, and the transfer
 * type; editing corrects the live, transaction-derived balance instead (recomputing
 * startingBalance — never a fake transaction). The caller owns open/close and gets
 * the saved row back.
 */
export function BankFormDialog({
  bank,
  members,
  open,
  onOpenChange,
  onSaved,
  onDeleted,
}: {
  bank: Bank | null;
  /** Household members, for the optional holder of the account. */
  members: { id: number; name: string }[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: (bank: Bank) => void;
  onDeleted?: (id: number) => void;
}) {
  const t = useTranslations("accountForms");
  // The caller clears `bank` as the sheet closes; keep showing the last one while it
  // animates out, so the form never flips to "add" on its way down.
  const [shown, setShown] = useState(bank);
  if (bank && bank !== shown) setShown(bank);
  const current = bank ?? (open ? null : shown);
  const title = current ? t("bank.editTitle") : t("bank.addTitle");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent hideHeaderRow title={title} className="gap-[18px] pt-6 font-clear text-clear-ink" sheetClassName="lg:w-[560px]">
        {/* Mounted per opening (the sheet unmounts its content once closed), so every
            opening starts from the account as saved — or a blank form. */}
        <BankFormBody bank={current} members={members} title={title} onClose={() => onOpenChange(false)} onSaved={onSaved} onDeleted={onDeleted} />
      </DialogContent>
    </Dialog>
  );
}

function BankFormBody({
  bank,
  members,
  title,
  onClose,
  onSaved,
  onDeleted,
}: {
  bank: Bank | null;
  members: { id: number; name: string }[];
  title: string;
  onClose: () => void;
  onSaved: (bank: Bank) => void;
  onDeleted?: (id: number) => void;
}) {
  const t = useTranslations("accountForms");
  const tCost = useTranslations("cardCost");
  const router = useRouter();
  const confirm = useConfirm();
  const isEdit = bank != null;
  const ids = useId();

  const [busy, setBusy] = useState(false);
  const [name, setName] = useState(bank?.displayName ?? "");
  const [icon, setIcon] = useState<string | null>(bank?.icon ?? null);
  const [color, setColor] = useState(bank?.color ?? DEFAULT_BANK_COLOR);
  const [iconColorOpen, setIconColorOpen] = useState(false);
  const savedType = bank?.cardType;
  // Editing keeps whatever the account has, including no type at all ("Sin tipo");
  // adding starts on the current account.
  const [cardType, setCardType] = useState<BankTypeOption>(bank && !isBankType(savedType) ? "untyped" : isBankType(savedType) ? savedType : "debitcard");
  const [expiration, setExpiration] = useState(bank?.expirationDate ?? "");
  const [includeInNetWorth, setIncludeInNetWorth] = useState(!(bank?.netWorthExcluded ?? false));
  const [holderUserId, setHolderUserId] = useState(bank?.holderUserId != null ? String(bank.holderUserId) : "");
  const [overdraftExpr, setOverdraftExpr] = useState(bank?.overdraftLimit ? moneyToExpr(bank.overdraftLimit) : "");
  // Credit cards have a credit limit instead. One saved as an overdraft (from before, or
  // before the account became a card) is what the field starts from.
  const storedCreditLimit = bank?.creditLimit ?? bank?.overdraftLimit;
  const [creditLimitExpr, setCreditLimitExpr] = useState(storedCreditLimit ? moneyToExpr(storedCreditLimit) : "");
  const [statementDay, setStatementDay] = useState(bank?.statementDay ? String(bank.statementDay) : "");
  const [paymentDueDay, setPaymentDueDay] = useState(bank?.paymentDueDay ? String(bank.paymentDueDay) : "");
  const isCard = cardType === "creditcard";
  // Only what the chosen type shows is sent: what the other type had stays stored.
  const limits = isCard
    ? { creditLimit: parseMoneyInput(creditLimitExpr), statementDay: statementDay || null, paymentDueDay: paymentDueDay || null }
    : { overdraftLimit: parseMoneyInput(overdraftExpr) };
  const initialMatchNames = parseMatchNames(bank?.matchNames);
  const initialPhone = extractPhoneFromMatchNames(initialMatchNames);
  const [phone, setPhone] = useState(initialPhone);
  const [matchNames, setMatchNames] = useState(() =>
    initialPhone
      ? initialMatchNames.filter((entry) => !isPhoneMatchEntry(entry) && entry.trim() !== `*${initialPhone.slice(-4)}`)
      : initialMatchNames,
  );
  const isLowDeposit = cardType === "low_deposit";
  // Edited here for a savings account only (asksSetAside); the whole list when adding.
  const [transferKind, setTransferKind] = useState(bank?.transferKind ?? "");
  // A savings account may be the everyday one: only its owner knows if money is set aside in it.
  const asksSetAside = cardType === "savings" && (transferKind === "" || transferKind === "savings");
  // Adding only.
  const [accountNumber, setAccountNumber] = useState("");
  const [startingExpr, setStartingExpr] = useState("");
  const [startingDate, setStartingDate] = useState(todayISO());

  // Editing only: the live balance (transactions + starting balance). The field shows
  // it until the user types; a changed amount is a balance correction (see save()).
  const [liveBalance, setLiveBalance] = useState<number | null>(null);
  const [balanceExpr, setBalanceExpr] = useState<string | null>(null);

  useEffect(() => {
    if (!bank) return;
    let cancelled = false;
    fetch(`/api/banks/${bank.id}/balance`)
      .then((r) => r.json())
      .then((data: { balance?: number }) => {
        if (!cancelled && data.balance != null) setLiveBalance(data.balance);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [bank]);

  // A card's field holds what is owed; the balance stored and compared is the account's own.
  const shownBalance = balanceExpr ?? (liveBalance != null ? moneyToExpr(ledgerBalance(liveBalance, cardType)) : "");
  const typedBalance = balanceExpr != null ? parseMoneyInput(balanceExpr) : null;
  const enteredBalance = typedBalance != null ? ledgerBalance(typedBalance, cardType) : null;
  // With no balance set yet, typing one states it, even when it equals the movements' sum.
  const balanceChanged = enteredBalance != null && liveBalance != null && (bank?.startingBalance == null || Math.abs(enteredBalance - liveBalance) >= 0.005);

  const startingBalance = parseMoneyInput(startingExpr);

  // A real IBAN (not the CUSTOM-<id> placeholder a manual account gets) is shown on edit.
  const iban = bank?.accountNumber && !bank.accountNumber.startsWith("CUSTOM-") ? bank.accountNumber : null;
  const canSave = !busy && (!!name.trim() || (!isEdit && !!accountNumber.trim()));

  async function save() {
    if (!canSave) return;
    if (bank) {
      if (
        balanceChanged &&
        !(await confirm({
          title: t("bank.balanceConfirm"),
          body: t("bank.balanceConfirmBody"),
          confirmLabel: t("bank.balanceConfirmLabel"),
        }))
      )
        return;
      // startingBalance + (existing transaction sum) must equal the confirmed balance. With
      // none set yet there is nothing to correct: what was typed is today's balance.
      let nextStartingBalance = bank.startingBalance ?? null;
      if (balanceChanged && enteredBalance != null && liveBalance != null) {
        nextStartingBalance = bank.startingBalance == null ? enteredBalance : roundToCents(enteredBalance - (liveBalance - bank.startingBalance));
      }
      setBusy(true);
      const res = await fetch("/api/banks", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: bank.id,
          displayName: name.trim() || null,
          icon: icon || null,
          color: color || null,
          cardType: bankTypeToStore(cardType),
          expirationDate: expiration || null,
          holderUserId: holderUserId ? Number(holderUserId) : null,
          startingBalance: nextStartingBalance,
          ...(asksSetAside ? { transferKind: transferKind || null } : {}),
          includeInNetWorth,
          ...limits,
          matchNames: isLowDeposit || initialPhone ? syncPhoneInMatchNames(matchNames, phone, initialPhone) : matchNames,
        }),
      });
      onSaved(await res.json());
    } else {
      setBusy(true);
      const res = await fetch("/api/banks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accountNumber: accountNumber.trim() || null,
          displayName: name.trim() || null,
          icon: icon || null,
          color: color || null,
          cardType: bankTypeToStore(cardType),
          expirationDate: expiration || null,
          holderUserId: holderUserId ? Number(holderUserId) : null,
          startingBalance: startingBalance == null ? null : ledgerBalance(startingBalance, cardType),
          startingDate: startingDate || null,
          transferKind: transferKind || null,
          includeInNetWorth,
          ...limits,
          matchNames: isLowDeposit ? syncPhoneInMatchNames(matchNames, phone) : matchNames,
        }),
      });
      onSaved(await res.json());
    }
    setBusy(false);
    onClose();
    router.refresh();
  }

  async function remove() {
    if (!bank) return;
    const ok = await confirm({
      title: t("bank.confirmDelete"),
      body: t("bank.confirmDeleteBody"),
      confirmLabel: t("bank.confirmDeleteLabel"),
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    await fetch("/api/banks", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: bank.id }) });
    setBusy(false);
    onDeleted?.(bank.id);
    onClose();
    router.refresh();
  }

  return (
    <>
      <ClearDialogHeader
        title={title}
        subtitle={isEdit ? t("bank.editSubtitle") : t("bank.addSubtitle")}
        onClose={onClose}
        closeLabel={t("close")}
      />

      <NameField
        id={`${ids}-name`}
        label={t("bank.name")}
        value={name}
        onChange={setName}
        placeholder={t("bank.namePlaceholder")}
        glyph={<AccountGlyph icon={icon} color={color} fallback={IconBuildingBank} size="sm" />}
        onGlyphClick={() => setIconColorOpen(true)}
      />

      {isEdit ? (
        iban && (
          <p className="m-0 -mt-2 inline-flex items-center gap-1.5 text-[13px] text-clear-muted">
            <IconLink aria-hidden size={14} stroke={2} />
            <span className="tabular-nums">{t("bank.ibanReadOnly", { iban })}</span>
          </p>
        )
      ) : (
        <ClearField
          label={t("bank.iban")}
          htmlFor={`${ids}-iban`}
          hint={
            <span className="inline-flex items-center gap-1.5">
              <IconLink aria-hidden size={14} stroke={2} />
              {t("bank.ibanHint")}
            </span>
          }
        >
          <ClearInput
            id={`${ids}-iban`}
            value={accountNumber}
            onChange={(e) => setAccountNumber(e.target.value)}
            placeholder="NL00 BANK 0000 0000 00"
            autoComplete="off"
            className="font-bold tracking-[0.02em] tabular-nums"
          />
        </ClearField>
      )}

      {isLowDeposit && (
        <ClearField
          label={t("bank.phoneLabel")}
          htmlFor={`${ids}-phone`}
          hint={t("bank.phoneHint")}
        >
          <div className={cn(FIELD_BOX, "pr-1.5")}>
            <input
              id={`${ids}-phone`}
              type="tel"
              inputMode="numeric"
              autoComplete="off"
              maxLength={15}
              value={phone}
              onChange={(e) => setPhone(normalizePhoneDigits(e.target.value))}
              placeholder={t("bank.phonePlaceholder")}
              className="min-w-0 flex-1 border-none bg-transparent p-0 font-clear text-[15px] font-bold tracking-[0.02em] text-clear-ink tabular-nums outline-none placeholder:font-semibold placeholder:text-clear-placeholder"
            />
            {phone && (
              <button
                type="button"
                onClick={() => setPhone("")}
                aria-label={t("bank.phoneClear")}
                className={cn(clearButtonVariants({ variant: "ghost", size: "icon" }), "size-9 text-clear-muted hover:bg-clear-line hover:text-clear-ink")}
              >
                <IconX aria-hidden />
              </button>
            )}
          </div>
        </ClearField>
      )}

      <MatchNamesField names={matchNames} onChange={setMatchNames} label={t("names.label")} hint={t("bank.namesHint")} />

      <div className="flex flex-col gap-1.5">
        <span id={`${ids}-holder`} className={FIELD_LABEL}>{t("bank.holder")}</span>
        <ClearSelect
          value={holderUserId}
          onChange={setHolderUserId}
          ariaLabelledBy={`${ids}-holder`}
          options={[
            { value: "", label: t("bank.holderJoint") },
            ...members.map((member) => ({ value: String(member.id), label: member.name })),
          ]}
        />
        <span className="text-[13px] text-clear-muted">{t("bank.holderHint")}</span>
      </div>

      <div className="flex flex-col gap-1.5">
        <span id={`${ids}-type`} className={FIELD_LABEL}>{t("bank.type")}</span>
        <ClearSelect
          value={cardType}
          onChange={setCardType}
          ariaLabelledBy={`${ids}-type`}
          options={BANK_TYPE_OPTIONS.map((v) => ({
            value: v,
            label: v === "untyped" ? t("bankTypes.untyped") : t(`bankTypes.${v}`),
          }))}
        />
        <p className="m-0 text-[13px] text-clear-muted">{cardType === "low_deposit" ? t("bank.lowDepositHint") : cardType === "untyped" ? t("bank.untypedHint") : t("bank.typeHint")}</p>
      </div>

      {asksSetAside && (
        <SwitchTile label={t("bank.setAside")} hint={t("bank.setAsideHint")} checked={transferKind === "savings"} onChange={(on) => setTransferKind(on ? "savings" : "")} />
      )}

      {isEdit ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <ClearField label={isCard ? t("bank.owed") : t("bank.balance")} htmlFor={`${ids}-balance`} hint={isCard ? t("bank.owedHint") : t("bank.balanceHint")}>
            <MoneyInput id={`${ids}-balance`} value={shownBalance} onChange={setBalanceExpr} />
          </ClearField>
          <DateField label={t("bank.expiry")} value={expiration} onChange={setExpiration} />
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <ClearField label={isCard ? t("bank.owed") : t("bank.startingBalance")} htmlFor={`${ids}-start`}>
            <MoneyInput id={`${ids}-start`} value={startingExpr} onChange={setStartingExpr} describedBy={`${ids}-start-hint`} />
          </ClearField>
          <DateField label={t("bank.balanceAsOf")} value={startingDate} onChange={setStartingDate} />
          <p id={`${ids}-start-hint`} className="m-0 -mt-1.5 text-[13px] text-clear-muted sm:col-span-2">{t("bank.startingBalanceHint")}</p>
          <DateField label={t("bank.expiry")} value={expiration} onChange={setExpiration} onClear={() => setExpiration("")} />
          <div className="flex flex-col gap-1.5">
            <span id={`${ids}-kind`} className={FIELD_LABEL}>{t("bank.transferKind")}</span>
            <ClearSelect
              value={transferKind}
              onChange={setTransferKind}
              ariaLabelledBy={`${ids}-kind`}
              options={[{ value: "", label: t("transferKinds.none") }, ...TRANSFER_KINDS.map((v) => ({ value: v, label: t(`transferKinds.${v}`) }))]}
            />
          </div>
          <p className="m-0 -mt-1.5 text-[13px] text-clear-muted sm:col-span-2">{t("bank.transferKindHint")}</p>
        </div>
      )}

      {isEdit && balanceChanged && (
        <div role="note" className="flex items-start gap-3 rounded-clear-tile bg-clear-butter px-4 py-3.5 text-clear-butter-ink">
          <IconAlertTriangle aria-hidden size={18} stroke={2} className="mt-0.5 shrink-0" />
          <span className="text-[13px] leading-[1.5] font-semibold">{t("bank.balanceWarning")}</span>
        </div>
      )}

      {isCard ? (
        <>
          <ClearField label={t("bank.creditLimit")} htmlFor={`${ids}-credit-limit`} hint={t("bank.creditLimitHint")}>
            <MoneyInput id={`${ids}-credit-limit`} value={creditLimitExpr} onChange={setCreditLimitExpr} allowNegative={false} />
          </ClearField>
          <div className="grid gap-3 sm:grid-cols-2">
            <MonthDayField id={`${ids}-statement-day`} label={t("bank.statementDay")} hint={t("bank.statementDayHint")} value={statementDay} onChange={setStatementDay} />
            <MonthDayField id={`${ids}-payment-day`} label={t("bank.paymentDueDay")} hint={t("bank.paymentDueDayHint")} value={paymentDueDay} onChange={setPaymentDueDay} />
          </div>
          {bank?.cardType === "creditcard" && getCurrentCurrency() === "COP" && (
            <Link href={`/debts/cost?card=${bank.id}`} onClick={onClose} className={clearButtonVariants({ variant: "secondary", className: "self-start no-underline" })}>
              <IconCalculator aria-hidden />
              {tCost("open")}
            </Link>
          )}
        </>
      ) : (
        /* Stored positive whatever sign is typed: 500 means the account may reach −500. */
        <ClearField label={t("bank.overdraft")} htmlFor={`${ids}-overdraft`} hint={t("bank.overdraftHint")}>
          <MoneyInput id={`${ids}-overdraft`} value={overdraftExpr} onChange={setOverdraftExpr} />
        </ClearField>
      )}

      <NetWorthSwitch checked={includeInNetWorth} onChange={setIncludeInNetWorth} hint={t("bank.netWorthHint")} />

      <FormFooter
        busy={busy}
        canSave={canSave}
        primaryLabel={isEdit ? t("save") : t("bank.add")}
        onCancel={onClose}
        onSave={save}
        onDelete={isEdit ? remove : undefined}
      />

      <IconColorDialog open={iconColorOpen} onOpenChange={setIconColorOpen} name={name} icon={icon} onIconChange={setIcon} color={color} onColorChange={setColor} />
    </>
  );
}

// ─── Asset: add or edit ──────────────────────────────────────────────────────

/** A new hand-kept account filled in from "Found in your transactions". */
export type AccountDraft = { name: string; type: HandKeptType; accountNumber: string | null; matchNames: string[] };

/**
 * Add an account kept by hand (`account` null, optionally from a `draft`) or edit one —
 * a vermogen_accounts row: savings, investments, a checking or joint account Arca
 * doesn't import, or something you own. Its value is typed in (or not yet); an account
 * is also recognised in the imported transactions by its number and other names.
 */
export function AssetFormDialog({
  account,
  draft,
  open,
  onOpenChange,
  onSaved,
  onDeleted,
}: {
  account: VermogenAccount | null;
  draft?: AccountDraft | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: (account: VermogenAccount) => void;
  onDeleted?: (id: number) => void;
}) {
  const t = useTranslations("accountForms");
  // Keeps the last account while the sheet animates out (see BankFormDialog).
  const [shown, setShown] = useState(account);
  if (account && account !== shown) setShown(account);
  const current = account ?? (open ? null : shown);
  const title = current ? t("asset.editTitle") : t("asset.addTitle");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent hideHeaderRow title={title} className="gap-5 pt-6 font-clear text-clear-ink" sheetClassName="lg:w-[560px]">
        <AssetFormBody account={current} draft={current ? null : draft ?? null} title={title} onClose={() => onOpenChange(false)} onSaved={onSaved} onDeleted={onDeleted} />
      </DialogContent>
    </Dialog>
  );
}

function AssetFormBody({
  account,
  draft,
  title,
  onClose,
  onSaved,
  onDeleted,
}: {
  account: VermogenAccount | null;
  draft: AccountDraft | null;
  title: string;
  onClose: () => void;
  onSaved: (account: VermogenAccount) => void;
  onDeleted?: (id: number) => void;
}) {
  const t = useTranslations("accountForms");
  const router = useRouter();
  const confirm = useConfirm();
  const isEdit = account != null;
  const ids = useId();

  const [busy, setBusy] = useState(false);
  // An unknown stored type stays as it is until another one is picked.
  const [type, setType] = useState<string>(account?.type ?? draft?.type ?? "spaarrekening");
  const [name, setName] = useState(account?.name ?? draft?.name ?? "");
  // Empty = no balance entered yet (an account added from a suggestion often has none).
  const [valueExpr, setValueExpr] = useState(account && !hasNoBalance(account) ? moneyToExpr(account.value) : "");
  const [lastUpdated, setLastUpdated] = useState(account ? account.lastUpdated ?? "" : todayISO());
  const [accountNumber, setAccountNumber] = useState(account?.accountNumber ?? draft?.accountNumber ?? "");
  const [matchNames, setMatchNames] = useState(() => (account ? parseMatchNames(account.matchNames) : draft?.matchNames ?? []));
  // Something you own has no account number; every other type is recognised in transactions.
  const recognised = type !== "bezitting";
  const [notes, setNotes] = useState(account?.notes ?? "");
  const [icon, setIcon] = useState<string | null>(account?.icon ?? null);
  const [color, setColor] = useState(account?.color ?? DEFAULT_ASSET_COLOR);
  const [iconColorOpen, setIconColorOpen] = useState(false);
  const [includeInNetWorth, setIncludeInNetWorth] = useState(account?.includeInNetWorth ?? true);

  const value = parseMoneyInput(valueExpr);
  const canSave = !busy && !!name.trim() && !!type;

  async function save() {
    if (!canSave) return;
    setBusy(true);
    const body = {
      name: name.trim(),
      type,
      value: value ?? 0,
      icon: icon || null,
      color: color || null,
      notes: notes.trim() || null,
      lastUpdated: value == null ? null : lastUpdated || null,
      includeInNetWorth,
      accountNumber: recognised ? accountNumber.trim() || null : null,
      matchNames: recognised ? matchNames : [],
    };
    const res = await fetch("/api/vermogen", {
      method: isEdit ? "PATCH" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(account ? { id: account.id, ...body } : body),
    });
    onSaved(await res.json());
    setBusy(false);
    onClose();
    router.refresh();
  }

  async function remove() {
    if (!account) return;
    const ok = await confirm({
      title: t("asset.confirmDelete"),
      body: t("asset.confirmDeleteBody"),
      confirmLabel: t("asset.confirmDeleteLabel"),
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    await fetch("/api/vermogen", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: account.id }) });
    setBusy(false);
    onDeleted?.(account.id);
    onClose();
    router.refresh();
  }

  const bold = (chunks: React.ReactNode) => <b className="font-extrabold tabular-nums">{chunks}</b>;

  return (
    <>
      <ClearDialogHeader title={title} subtitle={t("asset.subtitle")} onClose={onClose} closeLabel={t("close")} />

      <div className="flex flex-col gap-2">
        <span id={`${ids}-type`} className={FIELD_LABEL}>{t("asset.type")}</span>
        <div role="radiogroup" aria-labelledby={`${ids}-type`} className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
          {ASSET_TYPES.map((v) => {
            const { icon: TypeIcon, tone } = ASSET_TYPE_STYLE[v];
            const selected = type === v;
            return (
              <button
                key={v}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => setType(v)}
                className={cn(
                  "relative flex h-[104px] cursor-pointer flex-col items-start justify-between rounded-clear-tile border-2 p-3 text-left font-clear text-clear-ink outline-none transition-colors focus-visible:ring-3 focus-visible:ring-clear-ember/50 sm:h-28",
                  selected ? "border-clear-ink bg-clear-card" : "border-transparent bg-clear-tile hover:bg-clear-line",
                )}
              >
                <IconTile tone={tone}>
                  <TypeIcon stroke={2} />
                </IconTile>
                <span className={cn("text-sm leading-tight", selected ? "font-extrabold" : "font-bold")}>{t(`assetTypes.${v}`)}</span>
                {selected && (
                  <span aria-hidden className="absolute top-2.5 right-2.5 inline-flex size-[22px] items-center justify-center rounded-full bg-clear-primary text-clear-primary-ink">
                    <IconCheck size={14} stroke={3} />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      <NameField
        id={`${ids}-name`}
        label={t("asset.name")}
        value={name}
        onChange={setName}
        placeholder={t("asset.namePlaceholder")}
        glyph={<AccountGlyph icon={icon} color={color} fallback={assetGlyph(type)} size="sm" />}
        onGlyphClick={() => setIconColorOpen(true)}
      />

      <div className="grid gap-3 sm:grid-cols-2">
        <ClearField label={t("asset.value")} htmlFor={`${ids}-value`}>
          <MoneyInput id={`${ids}-value`} value={valueExpr} onChange={setValueExpr} />
        </ClearField>
        <DateField label={t("asset.valueAsOf")} value={lastUpdated} onChange={setLastUpdated} />
        <p className="m-0 -mt-1.5 text-[13px] text-clear-muted sm:col-span-2">{t("asset.valueHint")}</p>
      </div>

      {recognised && (
        <div className="flex flex-col gap-3 border-t border-clear-ground pt-4">
          <div className="flex flex-col gap-1">
            <span className="text-[15px] font-bold">{t("asset.recognise")}</span>
            <span className="text-[13px] leading-[1.5] text-clear-muted">
              {t(type === "gezamenlijk" ? "asset.recogniseJoint" : type === "betaalrekening" ? "asset.recogniseTransfer" : "asset.recogniseSaved")}
            </span>
          </div>
          <ClearField label={t("asset.accountNumber")} htmlFor={`${ids}-number`} hint={t("asset.accountNumberHint")}>
            <ClearInput
              id={`${ids}-number`}
              value={accountNumber}
              onChange={(e) => setAccountNumber(e.target.value)}
              placeholder="NL00 BANK 0000 0000 00"
              autoComplete="off"
              className="font-bold tracking-[0.02em] tabular-nums"
            />
          </ClearField>
          <MatchNamesField names={matchNames} onChange={setMatchNames} label={t("names.label")} hint={t("asset.namesHint")} />
        </div>
      )}

      <ClearField label={t("asset.notes")} htmlFor={`${ids}-notes`}>
        <ClearInput id={`${ids}-notes`} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={t("asset.notesPlaceholder")} />
      </ClearField>

      <NetWorthSwitch checked={includeInNetWorth} onChange={setIncludeInNetWorth} hint={t("asset.netWorthHint")} />

      {value != null && (
        <div className={cn("flex items-center gap-3 rounded-clear-tile px-4 py-3.5", includeInNetWorth ? "bg-clear-mint" : "bg-clear-tile")}>
          <span
            aria-hidden
            className={cn(
              "inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-clear-card",
              includeInNetWorth ? "text-clear-mint-ink" : "text-clear-muted",
            )}
          >
            {includeInNetWorth ? <IconChartLine size={16} stroke={2.2} /> : <IconInfoCircle size={16} stroke={2.2} />}
          </span>
          <span className="text-[15px] leading-[1.4] font-semibold">
            <MoneyText>{!includeInNetWorth
              ? t("asset.notInNetWorth")
              : isEdit
                ? t.rich("asset.countsInNetWorth", { amount: formatEur(value), b: bold })
                : t.rich("asset.addsToNetWorth", { amount: formatEur(value), b: bold })}</MoneyText>
          </span>
        </div>
      )}

      <FormFooter
        busy={busy}
        canSave={canSave}
        primaryLabel={isEdit ? t("save") : t("asset.add")}
        onCancel={onClose}
        onSave={save}
        onDelete={isEdit ? remove : undefined}
      />

      <IconColorDialog open={iconColorOpen} onOpenChange={setIconColorOpen} name={name} icon={icon} onIconChange={setIcon} color={color} onColorChange={setColor} />
    </>
  );
}
