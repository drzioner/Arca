// A credit card's debt is often in two places: the card's own account, and a debt typed in
// Plan › Debts to plan its payoff. It is one debt, counted once. Pure (no database).

type CardAccount = {
  id: number;
  cardType: string | null;
  accountNumber: string | null;
  displayName: string | null;
  startingBalance: number | null;
  /** What the account adds up to; below zero is owed. */
  balance?: number;
};
type TypedDebt = { id: number; name: string; direction: string; bankId: number | null; currentBalance?: number };

const normalize = (value: string) => value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
/** Words that say "a card" without saying which one. */
const CARD_WORDS = /\b(tarjeta|de|credito|credit|card|creditcard|kaart|tc)\b/g;
const whichCard = (name: string) => normalize(name).replace(CARD_WORDS, " ").replace(/\s+/g, " ").trim();
/** Words that say a debt is a card's. "Crédito" alone doesn't: it is also a loan. */
const LOOKS_LIKE_CARD = /\b(tarjeta|card|creditcard|kaart|visa|mastercard|amex|diners|tc)\b/;

/**
 * The card a debt is the debt of: the one the debt says (debts.bankId), else the only card
 * whose last four digits the debt's name carries, or, for a debt whose name says it is a
 * card's, whose name it is, give or take the words for "card" ("Tarjeta Visa" is the
 * account "Visa"). Null for anything else ("Crédito Bancolombia" is a loan, not the card
 * "Tarjeta Bancolombia"): it could be another debt, and hiding it would be worse.
 */
export function cardOfDebt(debt: TypedDebt, accounts: readonly CardAccount[]): CardAccount | null {
  if (debt.direction === "owed") return null;
  const cards = accounts.filter((a) => a.cardType === "creditcard");
  if (debt.bankId != null) return cards.find((c) => c.id === debt.bankId) ?? null;
  const name = ` ${normalize(debt.name)} `;
  const namesACard = LOOKS_LIKE_CARD.test(name);
  const named = cards.filter((card) => {
    const number = card.accountNumber && !card.accountNumber.startsWith("CUSTOM-") ? card.accountNumber.replace(/\D/g, "") : "";
    const display = whichCard(card.displayName ?? "");
    return (number.length >= 4 && name.includes(` ${number.slice(-4)} `)) || (namesACard && display !== "" && whichCard(debt.name) === display);
  });
  return named.length === 1 ? named[0] : null;
}

/** Debts that read like a card's but are tied to none, while the household has a card
 *  account: they may be counted twice. */
export function untiedCardDebts<T extends TypedDebt>(accounts: readonly CardAccount[], debts: readonly T[]): T[] {
  if (!accounts.some((a) => a.cardType === "creditcard")) return [];
  return debts.filter((d) => d.direction !== "owed" && LOOKS_LIKE_CARD.test(normalize(d.name)) && !cardOfDebt(d, accounts));
}

/**
 * Which side of each card and its debt to leave out of a total. The account wins while its
 * balance is known, since it moves with every purchase and payment; until then what was
 * typed in Plan is the only real figure. A debt paid off doesn't hide what the card's
 * movements owe since, though what they only add up in its favour is no money anybody has.
 * Pass the accounts the total counts.
 */
export function cardDebtsOnce(accounts: readonly CardAccount[], debts: readonly TypedDebt[]) {
  const skipAccounts = new Set<number>();
  const skipDebts = new Set<number>();
  for (const debt of debts) {
    const card = cardOfDebt(debt, accounts);
    if (!card) continue;
    if (card.startingBalance != null) skipDebts.add(debt.id);
    else {
      const paidOffButOwing = debt.currentBalance !== undefined && debt.currentBalance < 0.005 && (card.balance ?? 0) < 0;
      if (!paidOffButOwing) skipAccounts.add(card.id);
    }
  }
  return { skipAccounts, skipDebts };
}
