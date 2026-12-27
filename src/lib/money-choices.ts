// What the owner can say an unclear movement was, besides a category (Needs review and
// the transaction detail panel). Free of the database, so the client components share it.
// See docs/money-semantics.md.

/**
 * own_account: moved between the household's own accounts · credit_card_payment: paid its
 * own card · loan_received: borrowed money coming in · loan_given: money lent to someone
 * ("Me deben") · loan_repayment_received: someone paid back money they owed ·
 * loan_repayment_paid: principal paid back to someone ("Debo", never spending) ·
 * debt_repayment: formal debt instalment (kept as commitments for backwards compatibility).
 */
export const MONEY_CHOICES = [
  "own_account",
  "credit_card_payment",
  "loan_received",
  "loan_given",
  "loan_repayment_received",
  "loan_repayment_paid",
  "debt_repayment",
] as const;
export type MoneyChoice = (typeof MONEY_CHOICES)[number];

/** Plain-language options shown in Needs review, group decisions, and the detail panel. */
export const EXPENSE_PEOPLE_CHOICES = [
  "expense",
  "gift_sent",
  "loan_given",
  "loan_repayment_paid",
  "own_account",
] as const;
export const INCOME_PEOPLE_CHOICES = [
  "income",
  "gift_received",
  "loan_repayment_received",
  "loan_received",
  "reimbursement",
  "own_account",
] as const;
export type PeopleChoice = (typeof EXPENSE_PEOPLE_CHOICES)[number] | (typeof INCOME_PEOPLE_CHOICES)[number];

export function peopleChoicesFor(direction: string): readonly PeopleChoice[] {
  return direction === "income" ? INCOME_PEOPLE_CHOICES : EXPENSE_PEOPLE_CHOICES;
}

export function isMoneyChoice(value: unknown): value is MoneyChoice {
  return (MONEY_CHOICES as readonly unknown[]).includes(value);
}

/** The backend move choices that fit a movement direction. */
export function moneyChoicesFor(direction: string): MoneyChoice[] {
  return direction === "income"
    ? ["own_account", "credit_card_payment", "loan_received", "loan_repayment_received"]
    : ["own_account", "credit_card_payment", "loan_given", "loan_repayment_paid", "debt_repayment"];
}

/** Which debts list a choice belongs to: "owed" (Me deben), "owe" (Debo), or null. */
export function debtDirectionForChoice(choice: string): "owe" | "owed" | null {
  if (choice === "loan_given" || choice === "loan_repayment_received") return "owed";
  if (choice === "loan_received" || choice === "loan_repayment_paid" || choice === "debt_repayment") return "owe";
  return null;
}

/** Borrowed, lent, or paid back: the choices a debt can be linked to. */
export function choiceTakesDebt(choice: string): boolean {
  return debtDirectionForChoice(choice) !== null;
}

/** True for personal-loan choices that must never be remembered per recipient. */
export function isLoanChoice(choice: string): boolean {
  return (
    choice === "loan_given" ||
    choice === "loan_repayment_received" ||
    choice === "loan_received" ||
    choice === "loan_repayment_paid"
  );
}

/** Whether a movement's description looks like a cash / ATM withdrawal. */
export function isCashWithdrawalText(
  description: string | null | undefined,
  rawDescription?: string | null | undefined,
): boolean {
  const folded = `${description ?? ""} ${rawDescription ?? ""}`
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toUpperCase();
  return /\b(RETIRO(?:\s+(?:EN|DE|POR))?\s+(?:CAJERO|EFECTIVO|CORRESPONSAL|ATM)|RETIRO\s+(?:BANCOLOMBIA|NEQUI|DAVIPLATA)|CASH\s+WITHDRAWAL|ATM\s+WITHDRAWAL|GELDOPNAME)\b/.test(
    folded,
  );
}

/** Config keys used for gifts/support sent and received. */
export const GIFT_SENT_CONFIG_KEYS = ["Other family support", "Support for friends", "Gifts"] as const;
export const GIFT_RECEIVED_CONFIG_KEYS = ["Gifts & support received"] as const;

export function pickGiftCategories<T extends { id: number; configKey?: string | null; group?: string; isGroup?: boolean }>(
  categories: readonly T[],
  direction: string,
): T[] {
  const leaves = categories.filter((c) => !c.isGroup);
  if (direction === "income") {
    const matches = leaves.filter(
      (c) => c.group === "income" && c.configKey != null && (GIFT_RECEIVED_CONFIG_KEYS as readonly string[]).includes(c.configKey),
    );
    return matches.length > 0 ? matches : leaves.filter((c) => c.group === "income" && c.configKey === "Other Income");
  }
  const byOrder: T[] = [];
  for (const key of GIFT_SENT_CONFIG_KEYS) {
    const found = leaves.find((c) => c.group !== "income" && c.group !== "savings" && c.configKey === key);
    if (found) byOrder.push(found);
  }
  return byOrder;
}

/** The longest "What was it for?" note. */
export const MOVEMENT_NOTE_MAX = 280;
