// What a Colombian bank's text says about the household's own money, before the other leg
// of the move is known: a card payment, a cash advance, a wallet top-up, a move between
// own accounts or a loan paid out. See docs/money-semantics.md.
//
// Pure (no database): imports, the alert endpoint, the pairing pass and the one-time
// reclassification all ask the same question here.
//
// The rule against false positives: in doubt, never hide money. A text only speaks about
// own money when every word in it is bank vocabulary or names an own account of the kind
// the move needs (a card is paid, an account is transferred to), and every number in it is
// an own account's. Anything else ("TRANSFERENCIA A NEQUI JUAN …", "PAGO TARJETA
// FALABELLA", "A NEQUI *9999") may be somebody else, so the row stays for the owner to
// decide in Needs review.

import { MIN_MATCH_NAME_LENGTH, parseMatchNames } from "@/lib/account-names";

export type OwnAccount = {
  accountNumber: string | null;
  displayName: string | null;
  matchNames?: string | null;
  /** banks.cardType; null for an account kept by hand. */
  cardType?: string | null;
};

export type Household = {
  accounts: OwnAccount[];
  /** Last digits of the household's own cards, as its statements print them. */
  cardDigits?: string[];
};

export type OwnMoneyLeg = {
  direction: string;
  account: string | null;
  /** The other side's account number, when the bank gives one: it outranks the text. */
  counterAccount?: string | null;
  description: string | null;
  rawDescription?: string | null;
};

/**
 * credit_card_payment · cash_advance (the principal, either leg) · loan_received (a lender
 * paid out) · own_account (a top-up or a move between own accounts).
 */
export type OwnMoneyKind = "credit_card_payment" | "cash_advance" | "loan_received" | "own_account";

/** The transactions.transferType a kind is stored as; null = read from the other account. */
export const OWN_MONEY_TRANSFER_TYPE: Record<OwnMoneyKind, string | null> = {
  credit_card_payment: "credit_card_payment",
  cash_advance: "cash_advance",
  loan_received: "loan_received",
  own_account: null,
};

const words = (list: string) => new Set(list.split(/\s+/).filter(Boolean));

/** Bank vocabulary: says how money moved, never whose it is. */
const NEUTRAL = words(`
  TRANSFERENCIA TRANSFERENCIAS TRANSFERISTE TRANSF TRASLADO TRASLADOS ENVIO ENVIASTE RECIBISTE RECIBIDA RECIBIDO
  RECARGA RECARGASTE ABONO ABONOS PAGO PAGOS PAGASTE AVANCE AVANCES EFECTIVO
  A AL DE DEL DESDE HACIA EN ENTRE POR PARA LA EL TU TUS SU MI MIS NO NRO NUM NUMERO CEL CELULAR
  CTA CTAS CUENTA CUENTAS AHORRO AHORROS CORRIENTE PROPIA PROPIAS BANCO BANCA
  SUC SUCURSAL VIRT VIRTUAL APP DIGITAL PSE INTERNET CANAL CAJERO CAJEROS AUTOMATICO AUTOM AUTO NAL NACIONAL
  COP PESOS USD DOLAR DOLARES
  TARJETA TARJ TC TCREDITO CREDITO CRED VISA MASTER MASTERCARD MC AMEX AMERICAN EXPRESS DINERS
`);

/** Banks and wallets: one word of an account's name that is enough to name it. */
const ISSUERS = words(`BANCOLOMBIA NEQUI DAVIPLATA DAVIVIENDA BBVA COLPATRIA SCOTIABANK NUBANK MOVII DALE LULO RAPPIPAY RAPPICARD`);

/** With the vocabulary above, the words that name no account on their own. */
const UNNAMING = words(`CARD CREDITCARD DEBIT CLUB MAESTRO`);

/** A fee, insurance, interest or money given back: never the household's own money moving. */
const CHARGE_WORDS = words(`
  COMISION COMISIONES MANEJO INTERES INTERESES SEGURO SEGUROS POLIZA IMPTO IMPUESTO IVA GMF
  DEVOLUCION REVERSION REVERSO ANULACION REINTEGRO REEMBOLSO
  FEE FEES INTEREST INSURANCE REFUND RENTE KOSTEN VERZEKERING TERUGBETALING
`);

const TRANSFER_VERBS = words(`TRANSFERENCIA TRANSFERENCIAS TRANSFERISTE TRANSF TRASLADO TRASLADOS ENVIO ENVIASTE RECIBISTE RECARGA RECARGASTE`);
const PAY_VERBS = words(`PAGO PAGOS PAGASTE ABONO ABONOS`);
/** Paying for something: also through a wallet the household has one at. */
const SPEND_WORDS = words(`PAGO PAGOS PAGASTE QR COMPRA COMPRAS COMPRASTE`);
const CARD_WORDS = words(`TARJETA TARJ TC TCREDITO`);
const LOAN_WORDS = words(`PRESTAMO CREDITO CREDIAGIL LIBRANZA CARTERA CONSUMO INVERSION`);
const CARD_NETWORKS: Record<string, string> = { VISA: "VISA", MASTER: "MC", MASTERCARD: "MC", MC: "MC", AMEX: "AMEX", AMERICAN: "AMEX", DINERS: "DINERS" };

/** The same bank texts are folded over and over while pairing: kept, within a bound. */
const folded = new Map<string, string>();
const fold = (value: string) => {
  let out = folded.get(value);
  if (out === undefined) {
    out = value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toUpperCase();
    if (folded.size >= 50_000) folded.clear();
    folded.set(value, out);
  }
  return out;
};
const tokensOf = (value: string | null | undefined) => fold(value ?? "").split(/[^A-Z0-9]+/).filter(Boolean);
const compact = (value: string | null | undefined) => fold(value ?? "").replace(/[^A-Z0-9]/g, "");
const digitsOf = (value: string) => value.replace(/\D/g, "");

const textOf = (leg: OwnMoneyLeg) => `${leg.description ?? ""} | ${leg.rawDescription ?? ""}`;
const accountNames = (account: OwnAccount) => [account.displayName ?? "", ...parseMatchNames(account.matchNames)].filter(Boolean);
const isSelf = (account: OwnAccount, leg: OwnMoneyLeg) => compact(account.accountNumber) !== "" && compact(account.accountNumber) === compact(leg.account);
const isCard = (account: OwnAccount | undefined) => account?.cardType === "creditcard";
const isCounterOf = (leg: OwnMoneyLeg) => (account: OwnAccount) => compact(account.accountNumber) !== "" && compact(account.accountNumber) === compact(leg.counterAccount) && !isSelf(account, leg);
const hasAny = (tokens: string[], set: Set<string>) => tokens.some((t) => set.has(t));

/** A word every bank uses, so it names no account ("Cuenta de ahorros"). */
export const isBankWord = (word: string) => NEUTRAL.has(compact(word));

/** Whether the text is about a fee, insurance, interest or money given back. */
export const isChargeText = (leg: OwnMoneyLeg) => hasAny(readText(leg).tokens, CHARGE_WORDS);

/** Matches a masked-digits alias such as "*1234", "****1234", "••1234" or "XXXX1234". */
const MASKED_ALIAS = /^(?:[*•●·#…]+|X+)\s*(\d{4,})$/i;
/** Matches masked digits in text (e.g. "*1234", "••1234", "* 1234", "XXXX1234"), never plain "1234". */
const MASKED_NUMBER_IN_TEXT = /(?<![A-Z0-9])(?:[*•●·#…]+|X+)\s*(\d{4,})(?![A-Z0-9])/gi;

/** Return the digit strings that appear masked in `text` (e.g. "1234" for "*1234" or "••1234"). */
export function extractMaskedNumberDigits(text: string | null | undefined): string[] {
  if (!text) return [];
  const upper = fold(text);
  const digits: string[] = [];
  for (const match of upper.matchAll(MASKED_NUMBER_IN_TEXT)) {
    digits.push(match[1]);
  }
  return digits;
}

/** Fewer digits than this can be somebody else's account that merely ends the same. */
const WHOLE_NUMBER_DIGITS = 8;

/**
 * The one own account a transfer went to, from the whole destination number of a bank
 * alert. Never from the last digits of a text: that would hide a payment to somebody whose
 * account ends like one of the household's. Null when no account or more than one fits.
 */
export function ownAccountByDestination(
  destination: string | undefined,
  account: string | null,
  own: readonly { accountNumber: string | null; matchNames?: string | null }[],
): string | null {
  if (!destination || destination.length < WHOLE_NUMBER_DIGITS) return null;
  // Banks pad a number with zeros, so either may be the end of the other.
  const fits = (number: string) => number.length >= WHOLE_NUMBER_DIGITS && (number.endsWith(destination) || destination.endsWith(number));
  const matches = new Set<string>();
  for (const { accountNumber, matchNames } of own) {
    const number = accountNumber?.replace(/\s+/g, "").toUpperCase() ?? "";
    if (!number || number === account) continue;
    // A made-up "CUSTOM-1700000000000" says nothing; another name may hold the real number.
    const known = [number, ...parseMatchNames(matchNames)].map((name) => name.replace(/[\s*•●().+-]/g, ""));
    if (known.some((value) => /^\d+$/.test(value) && fits(value))) matches.add(number);
  }
  return matches.size === 1 ? [...matches][0] : null;
}

function maskedAliasDigits(name: string | null | undefined): string | null {
  if (!name) return null;
  const match = fold(name).trim().match(MASKED_ALIAS);
  return match ? match[1] : null;
}

/**
 * Whether a text names an account by `name` (its display name or one of its other names):
 * as whole words, however they are spaced ("TradeRepublic", "Trade Republic"), never
 * inside another word ("TELEVISA"). A masked alias ("*1234", "••1234") matches only
 * when those exact digits appear masked in the text — never plain "TIENDA 1234" or a year.
 * A name made only of words every bank uses or of a card network ("Visa", "Ahorros") names none.
 */
export function namesAccount(text: string | null | undefined, name: string | null | undefined): boolean {
  // Asked for the same pairs again and again while every movement is classified.
  const key = `${text ?? ""}\u0000${name ?? ""}`;
  let known = named.get(key);
  if (known === undefined) {
    known = textNames(text, name);
    if (named.size >= 50_000) named.clear();
    named.set(key, known);
  }
  return known;
}

const named = new Map<string, boolean>();

function textNames(text: string | null | undefined, name: string | null | undefined): boolean {
  const aliasDigits = maskedAliasDigits(name);
  if (aliasDigits) {
    return extractMaskedNumberDigits(text).includes(aliasDigits);
  }
  const wanted = compact(name);
  if (wanted.length < MIN_MATCH_NAME_LENGTH || tokensOf(name).every((t) => NEUTRAL.has(t) || UNNAMING.has(t))) return false;
  const tokens = tokensOf(text);
  return tokens.some((_, from) => {
    let run = "";
    for (let i = from; i < tokens.length && run.length < wanted.length; i++) run += tokens[i];
    return run === wanted;
  });
}

// ─── Numbers in a text ───────────────────────────────────────────────────────

const DATES = /(?<!\d[-/]?)(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}(?:[-/]\d{2,4})?|\d{1,2}:\d{2}(?::\d{2})?)(?![-/]?\d)/g;
// "300 999 9999", "300-999-9999", "300***9999", "XXXXXX9999": digits and masks, however
// they are separated, that are not part of a word.
const NUMBER = /(?<![A-Z0-9])[X*•●·#…\d][X*•●·#…\d.() -]*(?![A-Z0-9])/g;

/** The words and the numbers of a text apart; dates and times are neither. */
function readText(leg: OwnMoneyLeg): { tokens: string[]; numbers: string[] } {
  const numbers: string[] = [];
  const text = fold(textOf(leg))
    // The card, not a club.
    .replace(/\bDINERS CLUB\b/g, "DINERS")
    .replace(DATES, " | ")
    .replace(NUMBER, (match) => {
      if (/\d/.test(match)) numbers.push(match.trim());
      return " ";
    });
  return { tokens: tokensOf(text), numbers };
}

/** Whether a printed number, whole or by its last digits, is this account's. */
function isNumberOf(printed: string, account: OwnAccount): boolean {
  const pieces = printed.split(/[X*•●·#…]+/).map(digitsOf);
  const masked = pieces.length > 1;
  while (pieces.length > 1 && pieces.at(-1) === "") pieces.pop();
  const last = pieces.at(-1)!;
  // Too few digits say nothing about whose it is.
  if (last.length < (masked ? 3 : 4)) return false;
  return [account.accountNumber ?? "", ...accountNames(account)].some((value) => {
    // A "*NNNN" alias only matches when the printed number itself is masked.
    const aliasDigits = maskedAliasDigits(value);
    if (aliasDigits) {
      return masked && last === aliasDigits;
    }
    // The app's own placeholder for an account without a number.
    const own = /^CUSTOM-\d+$/.test(value) ? "" : digitsOf(value);
    if (own.length < 3) return false;
    // A card is known by its last digits only, whatever is printed before them.
    if (isCard(account)) {
      const shown = Math.min(4, own.length, last.length);
      return own.slice(-shown) === last.slice(-shown);
    }
    if (own.length < 4) return false;
    if (masked) return new RegExp(`^${pieces.join("\\d*")}$`).test(own);
    // "+57" is the country, not part of the number.
    const local = last.length === 12 && last.startsWith("57") ? last.slice(2) : last;
    return own.endsWith(local) || (local.length >= 8 && own.replace(/^0+/, "") === local.replace(/^0+/, ""));
  });
}

/** Whether a printed number can only be one of `accounts`; one or two digits aren't one. */
function isKnownNumber(printed: string, accounts: OwnAccount[]): boolean {
  const known = (value: string) => digitsOf(value).length < 3 || accounts.some((a) => isNumberOf(value, a));
  return known(printed) || printed.split(/\s+/).every(known);
}

// ─── Whose words they are ────────────────────────────────────────────────────

/** Whether a text carries a word or a number that is neither vocabulary nor of `accounts`. */
function hasForeign({ tokens, numbers }: ReturnType<typeof readText>, accounts: OwnAccount[]): boolean {
  const own = new Set(accounts.flatMap((a) => [...accountNames(a).flatMap(tokensOf), compact(a.accountNumber)]));
  return tokens.some((t) => !NEUTRAL.has(t) && !own.has(t)) || numbers.some((n) => !isKnownNumber(n, accounts));
}

/** The household's cards, also the ones only their statements' digits are known of. */
function cardsOf(household: Household): OwnAccount[] {
  const cards = household.accounts.filter(isCard);
  if (cards.length === 0) return [];
  return [...cards, ...(household.cardDigits ?? []).map((d) => ({ accountNumber: d, displayName: null, cardType: "creditcard" }))];
}

/** Whether the text names a card network ("VISA") none of the household's cards is on. */
function namesOtherNetwork(tokens: string[], household: Household): boolean {
  const networks = (list: string[]) => list.flatMap((t) => CARD_NETWORKS[t] ?? []);
  const printed = networks(tokens);
  const own = household.accounts.filter(isCard).map((a) => networks(accountNames(a).flatMap(tokensOf)));
  return printed.length > 0 && own.every((list) => list.length > 0 && !list.some((n) => printed.includes(n)));
}

/** Whether the text names another own account: its number, a whole name, or its bank or wallet. */
export function namesOtherAccount(leg: OwnMoneyLeg, household: Household, { cards = false } = {}): boolean {
  const { tokens, numbers } = readText(leg);
  const text = compact(textOf(leg));
  const named = (name: string) => namesAccount(leg.description, name) || namesAccount(leg.rawDescription, name);
  const self = household.accounts.find((a) => isSelf(a, leg));
  const selfTokens = new Set(self ? accountNames(self).flatMap(tokensOf) : []);
  return household.accounts.some((account) => {
    // A card is paid, not transferred to: "PAGO TARJETA" has its own rule.
    if (account === self || (isCard(account) && !cards)) return false;
    const number = compact(account.accountNumber);
    if (number.length >= 4 && text.includes(number)) return true;
    if (numbers.some((n) => isNumberOf(n, account))) return true;
    return accountNames(account).some(
      (name) =>
        named(name) ||
        // "Nequi Ana" is named by "NEQUI", never by "ANA"; a bank both accounts share names neither.
        tokensOf(name).some((t) => ISSUERS.has(t) && !selfTokens.has(t) && tokens.includes(t)),
    );
  });
}

/**
 * Incoming wallet recharge naming a bank ("RECARGA DESDE BANCOLOMBIA"). Somebody else
 * can also send from that bank, so it is never assumed to be own money on text alone:
 * transfer-pairs.ts pairs it once a matching outgoing movement exists (±1 day, 1-to-1).
 */
export function isWalletRechargeFromBank(leg: OwnMoneyLeg): boolean {
  if (leg.direction !== "income") return false;
  const tokens = readText(leg).tokens;
  return tokens.some((t) => /^RECARGAS?$/.test(t)) && tokens.includes("DESDE") && hasAny(tokens, ISSUERS);
}

/**
 * What a row says about own money on its own, or null when it doesn't, when it may be
 * somebody else's, or when the household has no account the money could have gone to.
 */
export function ownMoneyKind(leg: OwnMoneyLeg, household: Household): OwnMoneyKind | null {
  const text = readText(leg);
  const { tokens } = text;
  const has = (set: Set<string>) => hasAny(tokens, set);
  if (tokens.length === 0 || tokens.includes("CHEQUE")) return null;
  // Fees, interest and money given back are what they are, whatever they are about.
  if (has(CHARGE_WORDS)) return null;
  // A recharge from a bank may have come from somebody else's account there: confirm by match.
  if (isWalletRechargeFromBank(leg)) return null;

  const self = household.accounts.find((a) => isSelf(a, leg));
  const income = leg.direction === "income";
  const balanceTransfer = /\bCOMPRA DE CARTERA\b/.test(fold(textOf(leg)));
  const cards = cardsOf(household);
  const isAdvance = tokens.some((t) => /^AVANCES?$/.test(t));

  if (isCard(self)) {
    // Another lender paid this card off: owed there now, nothing earned.
    if (balanceTransfer) return "loan_received";
    if (hasForeign(text, [...household.accounts, ...cards])) return null;
    if (income) return PAY_VERBS.has(tokens[0]) ? "credit_card_payment" : null;
    return /^AVANCES?$/.test(tokens[0]) ? "cash_advance" : null;
  }

  if (income && ((tokens.includes("DESEMBOLSO") && has(LOAN_WORDS)) || balanceTransfer)) return "loan_received";

  if (cards.length > 0 && !hasForeign(text, self ? [...cards, { ...self, displayName: null, matchNames: null }] : cards) && !namesOtherNetwork(tokens, household)) {
    if (!income && has(PAY_VERBS) && has(CARD_WORDS)) return "credit_card_payment";
    if (income && isAdvance) return "cash_advance";
  }
  // Between accounts that aren't cards. Paying is not moving, also through an own wallet.
  if (compact(leg.counterAccount) && !household.accounts.some(isCounterOf(leg))) return null;
  if (!has(TRANSFER_VERBS) || has(SPEND_WORDS) || hasForeign(text, household.accounts.filter((a) => !isCard(a)))) return null;
  return tokens.some((t) => /^PROPIAS?$/.test(t)) || namesOtherAccount(leg, household) ? "own_account" : null;
}

/** Written the way Colombian banks do, or about a bank or wallet the household has there. */
function isColombianText(tokens: string[], household: Household): boolean {
  if (hasAny(tokens, TRANSFER_VERBS) || hasAny(tokens, PAY_VERBS) || hasAny(tokens, SPEND_WORDS)) return true;
  const issuers = new Set(household.accounts.flatMap((a) => accountNames(a).flatMap(tokensOf)).filter((t) => ISSUERS.has(t)));
  return hasAny(tokens, issuers);
}

/** A text that carries a name or number the household doesn't know: never own money. */
export function isThirdPersonTransfer(leg: OwnMoneyLeg, household: Household): boolean {
  const text = readText(leg);
  if (!isColombianText(text.tokens, household)) return false;
  const aboutCards = hasAny(text.tokens, CARD_WORDS) || isCard(household.accounts.find((a) => isSelf(a, leg)));
  return hasForeign(text, aboutCards ? [...household.accounts, ...cardsOf(household)] : household.accounts.filter((a) => !isCard(a)));
}

/**
 * Whether a text that contains an own account's name is still no proof of own money: it
 * is a charge or money given back ("SEGURO NEQUI"), it pays for something ("PAGO A NEQUI", "QR NEQUI TIENDA"), or it carries somebody else's
 * name or number ("TRANSFERENCIA A NEQUI PERSONA"). Texts of other countries' banks keep
 * the plain name match. Only the bank's own counter account outranks this.
 */
export function deniesOwnMoney(leg: OwnMoneyLeg, household: Household): boolean {
  if (household.accounts.some(isCounterOf(leg))) return false;
  const { tokens } = readText(leg);
  if (hasAny(tokens, CHARGE_WORDS)) return true;
  if (isWalletRechargeFromBank(leg)) return true;
  if (!isColombianText(tokens, household) || ownMoneyKind(leg, household)) return false;
  const pays = hasAny(tokens, SPEND_WORDS) || (hasAny(tokens, PAY_VERBS) && !hasAny(tokens, TRANSFER_VERBS));
  return pays || compact(leg.counterAccount) !== "" || isThirdPersonTransfer(leg, household) || !namesOtherAccount(leg, household, { cards: true });
}

/** Bank vocabulary only ("ABONO SUCURSAL VIRTUAL"): says nothing, and nothing against it. */
export function isNeutralTransferText(leg: OwnMoneyLeg, household: Household): boolean {
  const text = readText(leg);
  return (hasAny(text.tokens, TRANSFER_VERBS) || hasAny(text.tokens, PAY_VERBS)) && !hasForeign(text, [...household.accounts, ...cardsOf(household)]);
}

/**
 * Money in that the bank itself calls a payroll or a pension: a known salary. An advance
 * or a loan on it, or somebody passing it on, isn't.
 */
export function isSalaryText(leg: OwnMoneyLeg): boolean {
  const tokens = tokensOf(textOf(leg));
  return (
    leg.direction === "income" &&
    tokens.some((t) => /^(NOMINA|SALARIO|SUELDO|PENSION|PENSIONAL)$/.test(t)) &&
    !tokens.some((t) => TRANSFER_VERBS.has(t) || /^(AVANCE|ANTICIPO|ADELANTO|DESEMBOLSO|PRESTAMO|CREDITO|CREDIAGIL|LIBRANZA|CHEQUE)$/.test(t))
  );
}

/** Money in that the bank calls interest on the account itself ("ABONO INTERESES AHORROS"). */
export function isSavingsInterestText(leg: OwnMoneyLeg, household: Household): boolean {
  const self = household.accounts.find((a) => isSelf(a, leg));
  if (leg.direction !== "income" || isCard(self)) return false;
  const text = readText(leg);
  const earned = (t: string) => /^(INTERES|INTERESES|RENDIMIENTO|RENDIMIENTOS)$/.test(t);
  return text.tokens.some(earned) && !hasForeign({ ...text, tokens: text.tokens.filter((t) => !earned(t) && !/^(GANADOS|FINANCIEROS)$/.test(t)) }, self ? [self] : []);
}
