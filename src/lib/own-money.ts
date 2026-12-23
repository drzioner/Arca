// What a Colombian bank's text says about the household's own money, before the other leg
// of the move is known: a card payment, a cash advance, a wallet top-up, a move between
// own accounts or a loan paid out. See docs/money-semantics.md.
//
// Pure (no database): imports, the alert endpoint, the pairing pass and the one-time
// reclassification all ask the same question here.
//
// The rule against false positives: a text only speaks about own money when every word in
// it is bank vocabulary or names an own account. Any other word ("TRANSFERENCIA A NEQUI
// JUAN …", "PAGO TARJETA FALABELLA") may be somebody else, so the row stays for the owner
// to decide in Needs review.

import { parseMatchNames } from "@/lib/account-names";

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
  A AL DE DEL DESDE HACIA EN ENTRE POR PARA LA EL TU TUS SU MI MIS
  CTA CTAS CUENTA CUENTAS AHORRO AHORROS CORRIENTE PROPIA PROPIAS BANCO BANCA
  SUC SUCURSAL VIRT VIRTUAL APP DIGITAL PSE INTERNET CANAL AUTOMATICO AUTOM AUTO NAL NACIONAL COP PESOS
  TARJETA TARJ TC TCREDITO CREDITO CRED VISA MASTER MASTERCARD AMEX AMERICAN EXPRESS
`);

/** Banks and wallets: their name is not a person's, but it only means "own" when an own account carries it. */
const ISSUERS = words(`BANCOLOMBIA NEQUI DAVIPLATA DAVIVIENDA BBVA COLPATRIA SCOTIABANK NUBANK MOVII DALE LULO RAPPIPAY RAPPICARD`);

const TRANSFER_VERBS = words(`TRANSFERENCIA TRANSFERENCIAS TRANSFERISTE TRANSF TRASLADO TRASLADOS ENVIO ENVIASTE RECIBISTE RECARGA RECARGASTE`);
const PAY_VERBS = words(`PAGO PAGOS PAGASTE ABONO ABONOS`);
const CARD_WORDS = words(`TARJETA TARJ TC TCREDITO`);
const LOAN_WORDS = words(`PRESTAMO CREDITO CREDIAGIL LIBRANZA CARTERA CONSUMO INVERSION`);

const fold = (value: string) => value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toUpperCase();
const tokensOf = (value: string | null | undefined) => fold(value ?? "").split(/[^A-Z0-9]+/).filter(Boolean);
const compact = (value: string | null | undefined) => fold(value ?? "").replace(/[^A-Z0-9]/g, "");

const textOf = (leg: OwnMoneyLeg) => `${leg.description ?? ""} ${leg.rawDescription ?? ""}`;
const accountNames = (account: OwnAccount) => [account.displayName ?? "", ...parseMatchNames(account.matchNames)].filter(Boolean);
const isSelf = (account: OwnAccount, leg: OwnMoneyLeg) => compact(account.accountNumber) !== "" && compact(account.accountNumber) === compact(leg.account);
const isCard = (account: OwnAccount | undefined) => account?.cardType === "creditcard";

/** A number long enough to identify somebody: a Colombian mobile (a Nequi) or an account. */
const isIdentifier = (token: string) => /^\d{10,}$/.test(token);

/** The words that are neither vocabulary nor an own account's: possibly somebody else. */
function foreignWords(tokens: string[], household: Household): string[] {
  const own = new Set(household.accounts.flatMap((a) => [...accountNames(a).flatMap(tokensOf), compact(a.accountNumber)]));
  return tokens.filter((t) => {
    if (NEUTRAL.has(t) || ISSUERS.has(t) || own.has(t)) return false;
    // Shorter numbers are references, dates and card digits (those are checked apart).
    return /^\d+$/.test(t) ? isIdentifier(t) : true;
  });
}

/** Whether the text names another own account: its number, a whole name, or its bank or wallet. */
export function namesOtherAccount(leg: OwnMoneyLeg, household: Household): boolean {
  const tokens = tokensOf(textOf(leg));
  const text = compact(textOf(leg));
  const self = household.accounts.find((a) => isSelf(a, leg));
  const selfTokens = new Set(self ? accountNames(self).flatMap(tokensOf) : []);
  return household.accounts.some((account) => {
    // A card is paid, not transferred to: "PAGO TARJETA" has its own rule.
    if (account === self || isCard(account)) return false;
    const number = compact(account.accountNumber);
    if (number.length >= 4 && text.includes(number)) return true;
    return accountNames(account).some(
      (name) =>
        (compact(name).length >= 4 && text.includes(compact(name))) ||
        // "Nequi Ana" is named by "NEQUI", never by "ANA"; a bank both accounts share names neither.
        tokensOf(name).some((t) => ISSUERS.has(t) && !selfTokens.has(t) && tokens.includes(t)),
    );
  });
}

/** Card digits in the text that belong to none of the household's cards. */
function namesForeignCard(tokens: string[], household: Household): boolean {
  const known = new Set([
    ...(household.cardDigits ?? []),
    ...household.accounts.filter(isCard).flatMap((a) => {
      const digits = compact(a.accountNumber).match(/\d{4}$/)?.[0];
      return digits ? [digits] : [];
    }),
  ]);
  const printed = tokens.filter((t) => /^\d{4}$/.test(t));
  return known.size > 0 && printed.length > 0 && !printed.some((d) => known.has(d));
}

/**
 * What a row says about own money on its own, or null when it doesn't, when it may be
 * somebody else's, or when the household has no account the money could have gone to.
 */
export function ownMoneyKind(leg: OwnMoneyLeg, household: Household): OwnMoneyKind | null {
  const tokens = tokensOf(textOf(leg));
  const has = (set: Set<string>) => tokens.some((t) => set.has(t));
  if (tokens.length === 0 || tokens.includes("CHEQUE")) return null;
  // Fees, interest and money given back are what they are, whatever they are about.
  if (tokens.some((t) => /^(COMISION|INTERES|INTERESES|MANEJO|DEVOLUCION|REVERSION|REVERSO|REINTEGRO|IMPTO|IMPUESTO)$/.test(t))) return null;

  const account = household.accounts.find((a) => isSelf(a, leg));
  const income = leg.direction === "income";
  const balanceTransfer = /\bCOMPRA DE CARTERA\b/.test(fold(textOf(leg)));

  if (isCard(account)) {
    if (income) return !balanceTransfer && PAY_VERBS.has(tokens[0]) ? "credit_card_payment" : null;
    if (/^AVANCES?$/.test(tokens[0])) return "cash_advance";
    return balanceTransfer ? "loan_received" : null;
  }

  if (income && ((tokens.includes("DESEMBOLSO") && has(LOAN_WORDS)) || balanceTransfer)) return "loan_received";
  if (foreignWords(tokens, household).length > 0) return null;

  const hasCard = household.accounts.some(isCard);
  if (!income && hasCard && has(PAY_VERBS) && has(CARD_WORDS)) return namesForeignCard(tokens, household) ? null : "credit_card_payment";
  if (income && hasCard && tokens.some((t) => /^AVANCES?$/.test(t))) return "cash_advance";
  if (tokens.some((t) => /^PROPIAS?$/.test(t)) && has(TRANSFER_VERBS)) return "own_account";
  if (has(TRANSFER_VERBS) && namesOtherAccount(leg, household)) return "own_account";
  // Topping up a wallet: the money comes from an account of the same household.
  const hasSource = household.accounts.some((a) => !isSelf(a, leg) && !isCard(a));
  return income && /^RECARGA/.test(tokens[0]) && hasSource ? "own_account" : null;
}

/** A transfer whose text carries a name or number the household doesn't know: never own money. */
export function isThirdPersonTransfer(leg: OwnMoneyLeg, household: Household): boolean {
  const tokens = tokensOf(textOf(leg));
  return tokens.some((t) => TRANSFER_VERBS.has(t)) && foreignWords(tokens, household).length > 0;
}

/** Bank vocabulary only ("ABONO SUCURSAL VIRTUAL"): says nothing, and nothing against it. */
export function isNeutralTransferText(leg: OwnMoneyLeg, household: Household): boolean {
  const tokens = tokensOf(textOf(leg));
  return tokens.some((t) => TRANSFER_VERBS.has(t) || PAY_VERBS.has(t)) && foreignWords(tokens, household).length === 0;
}

/**
 * Money in that the bank itself calls a payroll or a pension: a known salary. An advance
 * on it, or somebody passing it on, isn't.
 */
export function isSalaryText(leg: OwnMoneyLeg): boolean {
  const tokens = tokensOf(textOf(leg));
  return (
    leg.direction === "income" &&
    tokens.some((t) => /^(NOMINA|SALARIO|PENSION|PENSIONAL)$/.test(t)) &&
    !tokens.some((t) => TRANSFER_VERBS.has(t) || /^(AVANCE|ANTICIPO|ADELANTO|PRESTAMO|LIBRANZA|CHEQUE)$/.test(t))
  );
}
