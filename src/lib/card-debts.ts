// A credit card's debt is often in two places: the card's own account, and a debt typed in
// Plan › Debts to plan its payoff. It is one debt, counted once. Pure (no database).

type CardAccount = {
  id: number;
  cardType: string | null;
  accountNumber: string | null;
  displayName: string | null;
  startingBalance: number | null;
};
type TypedDebt = { id: number; name: string; direction: string; bankId: number | null };

const normalize = (value: string) => value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
/** A shorter card name ("Visa") would claim too many debts. */
const MIN_NAME = 6;

/**
 * The card a debt is the debt of: the one the debt says (debts.bankId), else the only card
 * whose last four digits or full name the debt's name carries. Null for anything else.
 */
export function cardOfDebt(debt: TypedDebt, accounts: readonly CardAccount[]): CardAccount | null {
  if (debt.direction === "owed") return null;
  const cards = accounts.filter((a) => a.cardType === "creditcard");
  if (debt.bankId != null) return cards.find((c) => c.id === debt.bankId) ?? null;
  const name = ` ${normalize(debt.name)} `;
  const named = cards.filter((card) => {
    const number = card.accountNumber && !card.accountNumber.startsWith("CUSTOM-") ? card.accountNumber.replace(/\D/g, "") : "";
    const display = normalize(card.displayName ?? "");
    return (number.length >= 4 && name.includes(` ${number.slice(-4)} `)) || (display.length >= MIN_NAME && name.includes(` ${display} `));
  });
  return named.length === 1 ? named[0] : null;
}

/**
 * Which side of each card and its debt to leave out of a total. The account wins while its
 * balance is known, since it moves with every purchase and payment; until then what was
 * typed in Plan is the only real figure. Pass the accounts the total counts.
 */
export function cardDebtsOnce(accounts: readonly CardAccount[], debts: readonly TypedDebt[]) {
  const skipAccounts = new Set<number>();
  const skipDebts = new Set<number>();
  for (const debt of debts) {
    const card = cardOfDebt(debt, accounts);
    if (!card) continue;
    if (card.startingBalance != null) skipDebts.add(debt.id);
    else skipAccounts.add(card.id);
  }
  return { skipAccounts, skipDebts };
}
