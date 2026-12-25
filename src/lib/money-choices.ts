// What the owner can say an unclear movement was, besides a category (Needs review). Free
// of the database, so the client components share it. See docs/money-semantics.md.

/**
 * own_account: moved between the household's own accounts · credit_card_payment: paid its
 * own card · loan_received: borrowed money coming in · debt_repayment: money paid back to
 * a person or a lender.
 */
export const MONEY_CHOICES = ["own_account", "credit_card_payment", "loan_received", "debt_repayment"] as const;
export type MoneyChoice = (typeof MONEY_CHOICES)[number];

export function isMoneyChoice(value: unknown): value is MoneyChoice {
  return (MONEY_CHOICES as readonly unknown[]).includes(value);
}

/** The choices that fit a movement: borrowed money comes in, a repayment goes out. */
export function moneyChoicesFor(direction: string): MoneyChoice[] {
  return MONEY_CHOICES.filter((c) => (direction === "income" ? c !== "debt_repayment" : c !== "loan_received"));
}

/** Borrowed or paid back: the choices a debt can be linked to. */
export function choiceTakesDebt(choice: MoneyChoice): boolean {
  return choice === "loan_received" || choice === "debt_repayment";
}

/** The longest "What was it for?" note. */
export const MOVEMENT_NOTE_MAX = 280;
