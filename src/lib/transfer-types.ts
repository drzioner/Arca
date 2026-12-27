// Sub-types for internal (own-account) transfers, plus the icon shown for each in
// transaction lists. A transaction's effective type is either a manual per-transaction
// override (transactions.transferType) or, when unset, inherited from the opposite
// account's tagged kind (banks.transferKind) — see effectiveTransferTypeExpr in
// src/lib/internal-transfers.ts. The labels are the moneyMoves.types messages.
export const TRANSFER_TYPES = [
  { value: "savings",                 icon: "IconPigMoney",        color: "#14b8a6" },
  { value: "investments",             icon: "IconChartLine",       color: "#6366f1" },
  { value: "credit_card_payment",     icon: "IconCreditCard",      color: "#a855f7" },
  { value: "cash_advance",            icon: "IconCashBanknote",    color: "#f59e0b" },
  { value: "loan_received",           icon: "IconReportMoney",     color: "#b4534b" },
  { value: "loan_given",              icon: "IconArrowUpRight",    color: "#0f766e" },
  { value: "loan_repayment_received", icon: "IconArrowDownLeft",   color: "#059669" },
  { value: "loan_repayment_paid",     icon: "IconScale",           color: "#b4534b" },
  { value: "cash_withdrawal",         icon: "IconCash",            color: "#22c55e" },
  { value: "shared_account",          icon: "IconUsers",           color: "#3b82f6" },
  { value: "other",                   icon: "IconArrowsLeftRight", color: "#64748b" },
] as const;

export type TransferType = (typeof TRANSFER_TYPES)[number]["value"];

/** A stored type that has a label (and an icon). */
export function isTransferType(value: string | null | undefined): value is TransferType {
  return TRANSFER_TYPES.some((t) => t.value === value);
}

/** Borrowed money: what it lands as is never income (docs/money-semantics.md). */
export const BORROWED_TRANSFER_TYPES: readonly TransferType[] = ["cash_advance", "loan_received"];

/** Money lent, borrowed, or principal repaid with another person (never income or spending). */
export const PERSONAL_LOAN_TRANSFER_TYPES: readonly TransferType[] = [
  "loan_given",
  "loan_repayment_received",
  "loan_received",
  "loan_repayment_paid",
];

export function isPersonalLoanTransferType(value: string | null | undefined): boolean {
  return !!value && (PERSONAL_LOAN_TRANSFER_TYPES as readonly string[]).includes(value);
}

export const TRANSFER_TYPE_ICONS: Record<string, string> = Object.fromEntries(
  TRANSFER_TYPES.map((t) => [t.value, t.icon]),
);

export const TRANSFER_TYPE_COLORS: Record<string, string> = Object.fromEntries(
  TRANSFER_TYPES.map((t) => [t.value, t.color]),
);

export const DEFAULT_TRANSFER_ICON = "IconArrowsLeftRight";
export const DEFAULT_TRANSFER_COLOR = "#64748b";
