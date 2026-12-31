import type { TransactionSplitRow } from "@/lib/transaction-splits";

export type TransactionRow = {
  id: number;
  date: string;
  direction: string;
  type: string | null;
  amount: number;
  description: string;
  rawDescription: string | null;
  categoryId: number | null;
  categoryName: string | null;
  categoryColor: string | null;
  categoryIcon: string | null;
  categoryBudgetType?: string | null;
  budgetTypeOverride?: string | null;
  brandIcon: string | null;
  brandIconColor: string | null;
  brandIconBgColor: string | null;
  // The linked merchant profile's icon, which outranks the category icon when set
  // (see resolveTransactionIcon in src/lib/auto-brand.ts).
  merchantIcon?: string | null;
  merchantColor?: string | null;
  /** The linked merchant profile's name (Activity's category-context bar). */
  merchantName?: string | null;
  source: string | null;
  correctedAmount: number | null;
  isReimbursement: boolean;
  /** A pending charge the bank may still change (lib/provisional-charges). */
  isProvisional?: boolean | number;
  hasLinkedReimbursement?: boolean | number;
  isManualTransfer: boolean;
  isInternalTransfer: boolean;
  transferType?: string | null;
  categoryGroup: string | null;
  account?: string | null;
  counterAccount?: string | null;
  bankName: string | null;
  /** The account's banks.cardType (null when it has no type yet). */
  bankCardType: string | null;
  isSplit: boolean;
  splitCount: number;
  splitSummary: string | null;
  splits: TransactionSplitRow[];
  notes: string | null;
  customName: string | null;
  receiptUrl: string | null;
  receiptPdfUrl: string | null;
  // Selected by the transactions page query; `boolean | number` because SQLite hands
  // flags back as 0/1. Read by the bulk bar to decide whether its button offers to
  // exclude the selection or put it back.
  excludeFromReports?: boolean | number;
  goalId: number | null;
  /** The debt it belongs to: money received on it, or a payment. */
  debtId?: number | null;
  recurringItemId?: number | null;
  recurringName?: string | null;
  recurringFriendlyName?: string | null;
  /** Optional "For" tag saying who the expense is for. */
  spendTagId?: number | null;
  spendTagManual?: boolean | number;
  spendTagName?: string | null;
  spendTagColor?: string | null;
  // The month the money is available in (income) or counts in the budget (a spending
  // expense picked by hand; lib/funding-month.ts): the label "available in January" on
  // a salary received in the last days of the month, or "counts in January" on an expense.
  fundsMonth?: string | null;
  fundsMonthManual?: boolean | number;
  /** Foreign-currency alert conversion (lib/fx-trm.ts), when this row came from one. */
  originalAmount: number | null;
  originalCurrency: string | null;
  fxRate: number | null;
  fxRateDate: string | null;
};

// Looser shape accepted by the detail dialog, so it can be reused from places that
// only have a subset of the row (e.g. the dashboard "Recent transactions" list).
// Flags are `boolean | number` because some come straight from SQLite as 0/1.
export type TransactionDetail = {
  id: number;
  date: string;
  direction: string;
  amount: number;
  correctedAmount?: number | null;
  description: string;
  rawDescription?: string | null;
  categoryId: number | null;
  categoryName?: string | null;
  categoryColor?: string | null;
  categoryIcon?: string | null;
  categoryBudgetType?: string | null;
  /** categories.group of the row's category: "savings" for money set aside. */
  categoryGroup?: string | null;
  budgetTypeOverride?: string | null;
  brandIcon?: string | null;
  brandIconColor?: string | null;
  brandIconBgColor?: string | null;
  merchantIcon?: string | null;
  merchantColor?: string | null;
  /** The linked merchant profile (Needs review groups its suggestions by it). */
  merchantId?: number | null;
  merchantName?: string | null;
  account?: string | null;
  counterAccount?: string | null;
  bankName?: string | null;
  /** The account's banks.cardType; null when the account has no type yet. */
  bankCardType: string | null;
  notes?: string | null;
  isReimbursement?: boolean | number;
  isProvisional?: boolean | number;
  notTransfer?: boolean | number;
  manuallyCategorized?: boolean | number;
  isInternalTransfer?: boolean | number;
  transferType?: string | null;
  isSplit?: boolean | number;
  splitCount?: number;
  splitSummary?: string | null;
  excludeFromReports?: boolean | number;
  customName?: string | null;
  receiptUrl?: string | null;
  receiptPdfUrl?: string | null;
  goalId?: number | null;
  debtId?: number | null;
  recurringItemId?: number | null;
  recurringName?: string | null;
  recurringFriendlyName?: string | null;
  spendTagId?: number | null;
  spendTagManual?: boolean | number;
  spendTagName?: string | null;
  spendTagColor?: string | null;
  /** The financial month an income counts in, when not the one it arrived in; or a spending expense's hand-picked budget month. */
  fundsMonth?: string | null;
  fundsMonthManual?: boolean | number;
  originalAmount: number | null;
  originalCurrency: string | null;
  fxRate: number | null;
  fxRateDate: string | null;
};
