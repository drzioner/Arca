// How an account is recognised in the transactions, and what money to or from it
// means. No database access, so the account dialogs (client components) share it with
// the transfer rules in lib/internal-transfers.ts.

/** Types of an account kept by hand (vermogen_accounts.type). */
export const HAND_KEPT_TYPES = ["spaarrekening", "beleggingen", "betaalrekening", "gezamenlijk", "bezitting"] as const;
export type HandKeptType = (typeof HAND_KEPT_TYPES)[number];

/** A joint account kept by hand: money into it is household spending, not a transfer. */
export const JOINT_TYPE = "gezamenlijk";

/**
 * What a transfer to a hand-kept account counts as (src/lib/transfer-types.ts). Savings
 * and investments are money put aside (Saved); a joint account is no transfer at all.
 */
export const HAND_KEPT_TRANSFER_KIND: Record<HandKeptType, string | null> = {
  spaarrekening: "savings",
  beleggingen: "investments",
  betaalrekening: "other",
  bezitting: "other",
  gezamenlijk: null,
};

/**
 * The types banks.cardType knows. The original four keep their stored values; a
 * "low_deposit" is the Colombian depósito de bajo monto (a wallet like Nequi or
 * Daviplata): under Decreto 222 de 2020 it is neither a savings nor a current account,
 * but it behaves like a debit account in every money computation. null (no type yet)
 * reads as "Sin tipo" everywhere it is shown.
 */
export const BANK_CARD_TYPES = ["debitcard", "savings", "low_deposit", "creditcard", "cash"] as const;
export type BankCardType = (typeof BANK_CARD_TYPES)[number];

export function isBankCardType(value: string | null | undefined): value is BankCardType {
  return !!value && (BANK_CARD_TYPES as readonly string[]).includes(value);
}

/**
 * What a transfer to an imported account of this card type counts as, unless the account
 * sets its own. Not type savings: the Colombian everyday account is a savings account, so
 * its owner marks the one money is set aside in (isSetAside). A low-amount deposit has no
 * entry: like a debit account, its transfers are ordinary "other" moves.
 */
export const BANK_CARD_TRANSFER_KIND: Record<string, string> = {
  creditcard: "credit_card_payment",
  cash: "cash_withdrawal",
};

/** An imported account its owner marked for savings or investments: money into it is saved. */
export function isSetAside(bank: { transferKind: string | null }) {
  return bank.transferKind === "savings" || bank.transferKind === "investments";
}

/**
 * The groups the one account list in Ajustes › Cuentas splits into, in this order. An
 * account's group follows from its type, whether it is imported or kept by hand. An
 * account without a type gets its own group: it must never read as a current account.
 */
export const BANK_GROUPS = [
  "checking",
  "savings",
  "low_deposit",
  "investments",
  "joint",
  "creditcard",
  "cash",
  "untyped",
  "possessions",
] as const;
export type BankGroup = (typeof BANK_GROUPS)[number];

/** Which group an imported account belongs to, from its cardType and transfer kind. */
export function bankGroupOf(cardType: string | null | undefined, transferKind: string | null | undefined): BankGroup {
  if (cardType === "debitcard") return "checking";
  if (cardType === "savings") return transferKind === "investments" ? "investments" : "savings";
  if (cardType === "creditcard") return "creditcard";
  if (cardType === "cash") return "cash";
  if (cardType === "low_deposit") return "low_deposit";
  return transferKind === "shared_account" ? "joint" : "untyped";
}

/** What a hand-kept account becomes once it is imported (src/lib/import-rows.ts). */
export const BANK_CARD_FOR_HAND_KEPT: Record<string, { cardType: string; transferKind: string | null }> = {
  spaarrekening: { cardType: "savings", transferKind: "savings" },
  beleggingen: { cardType: "savings", transferKind: "investments" },
  betaalrekening: { cardType: "debitcard", transferKind: null },
  gezamenlijk: { cardType: "debitcard", transferKind: "shared_account" },
  bezitting: { cardType: "debitcard", transferKind: null },
};

/** Shorter names would match half the transactions. */
export const MIN_MATCH_NAME_LENGTH = 4;

/**
 * The other names stored in banks.matchNames / vermogenAccounts.matchNames (a JSON
 * array of strings), trimmed, blanks dropped. Bad JSON reads as no names.
 */
export function parseMatchNames(raw: string | string[] | null | undefined): string[] {
  if (raw == null) return [];
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  return value.filter((p): p is string => typeof p === "string").map((p) => p.trim()).filter(Boolean);
}

/** The value to store: names long enough to match, without repeats; null when none are left. */
export function serializeMatchNames(names: unknown): string | null {
  const list = Array.isArray(names) ? names : parseMatchNames(typeof names === "string" ? names : null);
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const name of list) {
    if (typeof name !== "string") continue;
    const trimmed = name.trim();
    const key = trimmed.toLowerCase().replace(/\s+/g, "");
    if (key.length < MIN_MATCH_NAME_LENGTH || seen.has(key)) continue;
    seen.add(key);
    kept.push(trimmed);
  }
  return kept.length ? JSON.stringify(kept) : null;
}

/**
 * A card's figure is typed and shown as what is owed, and stored like any balance: money
 * out, so below zero. Its own inverse. A low-amount deposit is not a card: its money
 * reads and stores exactly like a debit account's.
 */
export function ledgerBalance(amount: number, cardType: string | null) {
  return cardType === "creditcard" && amount !== 0 ? -amount : amount;
}

/** What bank accounts and accounts kept by hand hold together, to the cent. A card's debt
 *  is below zero, so it comes off. */
export function totalOfAccounts(banks: readonly { balance: number }[], handKept: readonly { value: number }[] = []) {
  const total = banks.reduce((s, b) => s + b.balance, 0) + handKept.reduce((s, a) => s + a.value, 0);
  return Math.round(total * 100) / 100;
}

/** A card with something left to pay: net worth shows it as a debt, not as negative cash. */
export function owesOnCard(account: { cardType: string | null; balance: number }) {
  return account.cardType === "creditcard" && account.balance < 0;
}

/** A "No balance yet" hand-kept account whose value was never entered. */
export function hasNoBalance(account: { value: number; lastUpdated: string | null }) {
  return account.value === 0 && !account.lastUpdated;
}

/** Keep digits only for a low-deposit mobile number (Nequi / Daviplata). */
export function normalizePhoneDigits(raw: string | null | undefined): string {
  return (raw ?? "").replace(/\D/g, "").slice(0, 15);
}

/** True when a matchNames entry is a full mobile phone number (7–15 digits, optional leading +). */
export function isPhoneMatchEntry(value: string): boolean {
  return /^\+?\d{7,15}$/.test(value.replace(/\s+/g, ""));
}

/** The mobile number stored in an account's matchNames, or "" when none is set. */
export function extractPhoneFromMatchNames(names: readonly string[]): string {
  const found = names.find((entry) => isPhoneMatchEntry(entry));
  return found ? normalizePhoneDigits(found) : "";
}

/** True when an entry is the "*last4" alias generated for `phone`. */
function isLastFourAliasFor(entry: string, phone: string): boolean {
  if (phone.length < 4) return false;
  return entry.trim() === `*${phone.slice(-4)}`;
}

/**
 * Sync a low-deposit account's mobile number (and its "*last4" form) inside `matchNames`
 * without touching unrelated aliases or changing `banks.accountNumber`.
 */
export function syncPhoneInMatchNames(
  names: readonly string[],
  phone: string,
  previousPhone?: string,
): string[] {
  const prev = normalizePhoneDigits(previousPhone);
  const next = normalizePhoneDigits(phone);
  const kept = names.filter((entry) => {
    const trimmed = entry.trim();
    if (!trimmed) return false;
    if (prev && (normalizePhoneDigits(trimmed) === prev && isPhoneMatchEntry(trimmed))) return false;
    if (prev && isLastFourAliasFor(trimmed, prev)) return false;
    if (next && (normalizePhoneDigits(trimmed) === next && isPhoneMatchEntry(trimmed))) return false;
    if (next && isLastFourAliasFor(trimmed, next)) return false;
    return true;
  });
  if (next.length >= 4) {
    kept.push(next);
    kept.push(`*${next.slice(-4)}`);
  }
  return kept;
}
