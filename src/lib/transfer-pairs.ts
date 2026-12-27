import type Database from "better-sqlite3";
import { loadHousehold } from "@/lib/household";
import { parseMatchNames } from "@/lib/account-names";
import {
  extractMaskedNumberDigits,
  isBankWord,
  isChargeText,
  isNeutralTransferText,
  isThirdPersonTransfer,
  isWalletRechargeFromBank,
  namesAccount,
  namesOtherAccount,
  ownMoneyKind,
  type Household,
} from "@/lib/own-money";
import { isNequiHolderTransfer, NEQUI_HOLDER_SETTING_PREFIX } from "@/lib/nequi-statement";
import { isPersonalLoanTransferType } from "@/lib/transfer-types";
import { parseOccurredAtMinutes } from "@/lib/transaction-time";
import { NOT_CLAIMED, READING_NOT_UNDONE } from "@/lib/undecided-rows";

// Moves between two imported accounts: the same amount leaves one account and arrives
// in another within two days (an ING card payment to Revolut and the Revolut top-up, or
// "To EUR …" between two Revolut accounts). Both legs are linked through
// transactions.transferPairId, which makes them internal transfers
// (src/lib/internal-transfers.ts). Matching is one-to-one, so a second payment of the
// same amount on the same day is never swallowed by a pair it does not belong to.

export type PairRow = {
  id: number;
  date: string;
  /** Optional timestamp (YYYY-MM-DDTHH:MM) from bank alerts or future phone notifications. */
  occurredAt?: string | null;
  direction: string;
  amount: number;
  account: string | null;
  counterAccount: string | null;
  description: string | null;
  rawDescription: string | null;
  /** Known to be own money already, by its text, its statement or the owner; and as what. */
  isManualTransfer?: number | boolean;
  transferType?: string | null;
};

export type PairAccount = {
  accountNumber: string | null;
  displayName: string | null;
  matchNames?: string | null;
  cardType?: string | null;
};

export const PAIR_WINDOW_DAYS = 2;
/** Tighter window for wallet recharges and holder-named rows (same day or ±1 day). */
export const RECHARGE_PAIR_WINDOW_DAYS = 1;
/** When both sides carry a time, they must land within this many minutes to match. */
export const TIME_PAIR_WINDOW_MINUTES = 10;

export interface FindTransferPairsOptions {
  /** Window (minutes) when both sides carry a timestamp on a recharge or holder row. Default: 10. */
  timeWindowMinutes?: number;
  /** Normalized account numbers of savings/checking accounts evidenced as Bancolombia. */
  bancolombiaAccounts?: ReadonlySet<string>;
}

// Words that say "this is a move of my own money" in either leg's text. "transfer" only as
// a whole word: the Spanish "transferencia" is how money goes to anybody (own-money.ts).
const TRANSFER_WORDS = /top-?up|opwaarder|overboeking|overschrijving|\btransfers?\b|eigen rekening/;
// A text that reads as a move ("To EUR …"), so the same one on both legs is one move. Two
// legs that only share a person's name are money lent and paid back.
const MOVE_WORDS = /\b(to|from|naar|van)\b/;
// Name words too common to identify an account ("Revolut Main" → only "revolut" counts).
const GENERIC_NAME_WORDS = new Set([
  "main", "account", "rekening", "betaalrekening", "spaarrekening", "savings", "current", "checking",
  "card", "creditcard", "debit", "bank", "personal", "joint", "eigen", "privé", "prive",
]);

const normalizeAccount = (value: string | null | undefined) => value?.replace(/\s+/g, "").toUpperCase() ?? "";
const compact = (value: string | null | undefined) => value?.toLowerCase().replace(/\s+/g, "") ?? "";

function dayNumber(date: string) {
  return Math.round(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)) / 86_400_000);
}

function nameTokens(name: string | null) {
  return (name ?? "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 4 && !GENERIC_NAME_WORDS.has(w) && !isBankWord(w));
}

/** The same, for a leg that is stored as own money: what it is stored as, not its text. */
function storedPointsAtOther(type: string | null, self: PairAccount | undefined, other: PairAccount | undefined): 0 | 2 {
  const oneCard = (self?.cardType === "creditcard") !== (other?.cardType === "creditcard");
  if (type === "credit_card_payment" || type === "cash_advance") return oneCard ? 2 : 0;
  if (type === "cash_withdrawal") return self?.cardType === "cash" || other?.cardType === "cash" ? 2 : 0;
  // Loans with another person or a lender have no other own-account leg here.
  if (isPersonalLoanTransferType(type)) return 0;
  return 2;
}

/**
 * How clearly a leg points at the other side. 2: it is stored as own money that fits, the
 * same move on both legs, the other account as counter account or in the text, a
 * distinctive word of the other account's name ("revolut"), a transfer word, what a
 * Colombian bank calls a card payment, an advance or a top-up, or a mark by hand on a text
 * that says nothing. 1: bank vocabulary that names nobody ("ABONO SUCURSAL VIRTUAL").
 * 0: anything else, a charge, and always a transfer that carries somebody else's name.
 */
function pointsAtOther(
  leg: PairRow,
  other: PairRow,
  self: PairAccount | undefined,
  otherAccount: PairAccount | undefined,
  household: Household,
  holderNames: ReadonlyMap<string, string>,
  bancolombiaAccounts: ReadonlySet<string>,
): 0 | 1 | 2 {
  if (leg.isManualTransfer && leg.transferType) return storedPointsAtOther(leg.transferType, self, otherAccount);
  const text = `${leg.description ?? ""} ${leg.rawDescription ?? ""}`.toLowerCase();
  if (/\bcheque\b/.test(text)) return 0;
  // A wallet recharge from a bank (e.g. "Recarga desde Bancolombia") pairs only with an
  // outgoing movement on a household account at that bank, never with a card or shop.
  if (isWalletRechargeFromBank(leg) && otherAccount && otherAccount.cardType !== "creditcard") {
    if (!isThirdPersonTransfer(leg, household) && namesOtherAccount(leg, { accounts: [otherAccount] })) return 2;
    const isRealBankAccount = otherAccount.cardType === "savings" || otherAccount.cardType === "debitcard";
    const mentionsBancolombia = /\bbancolombia\b/.test(text);
    if (isRealBankAccount && mentionsBancolombia && bancolombiaAccounts.has(normalizeAccount(otherAccount.accountNumber))) {
      // Treat this evidenced Bancolombia account as naming Bancolombia for the foreign-word
      // check so a renamed account ("Cuenta principal") pairs, while "Bancolombia JUAN" does not.
      const augmented: Household = {
        ...household,
        accounts: household.accounts.map((a) =>
          normalizeAccount(a.accountNumber) === normalizeAccount(otherAccount.accountNumber)
            ? { ...a, displayName: `${a.displayName ?? ""} Bancolombia`.trim() }
            : a,
        ),
      };
      if (!isThirdPersonTransfer(leg, augmented)) return 2;
    }
    return 0;
  }
  // A row named like the account holder (recorded from that account's Nequi statement)
  // pairs only when a matching opposite movement exists on another non-card own account.
  const selfHolder = holderNames.get(normalizeAccount(self?.accountNumber));
  if (selfHolder && otherAccount?.cardType !== "creditcard" && isNequiHolderTransfer(leg.description ?? "", selfHolder)) {
    return 2;
  }
  if (isThirdPersonTransfer(leg, household)) return 0;
  const kind = ownMoneyKind(leg, household);
  if (kind === "loan_received") return 0;
  if (kind === "credit_card_payment" || kind === "cash_advance") return storedPointsAtOther(kind, self, otherAccount);
  if (kind === "own_account") {
    // "TRANSFERENCIA A NEQUI" is half of a move to Nequi, not to a card or another bank.
    const [between, everywhere] = [[self, otherAccount].filter((a) => a !== undefined), household.accounts].map((accounts) => namesOtherAccount(leg, { accounts }));
    return otherAccount?.cardType !== "creditcard" && (between || !everywhere) ? 2 : 0;
  }
  const number = normalizeAccount(otherAccount?.accountNumber);
  if (number && normalizeAccount(leg.counterAccount) === number) return 2;
  if (number && compact(text).includes(number.toLowerCase())) return 2;
  // A fee or money given back is half of no move, whatever it names.
  if (isChargeText(leg)) return leg.isManualTransfer ? 2 : 0;
  if (isNeutralTransferText(leg, household)) return leg.isManualTransfer ? 2 : 1;
  const textWords = new Set(text.split(/[^\p{L}\p{N}]+/u));
  if (nameTokens(otherAccount?.displayName ?? null).some((w) => textWords.has(w))) return 2;
  if (TRANSFER_WORDS.test(text)) return 2;
  if (MOVE_WORDS.test(text) && compact(leg.description) && compact(leg.description) === compact(other.description)) return 2;
  // Marked as own money by the owner, whatever it says.
  return leg.isManualTransfer ? 2 : 0;
}

/** True when `leg` explicitly names a masked suffix like "*0000", "****0000" or "••0000". */
function maskedSuffixes(text: string): string[] {
  return extractMaskedNumberDigits(text).map((digits) => digits.slice(-4));
}

/** True when `leg` explicitly names `target` by counter account, account number, masked last-4 digits or matchNames. */
function namesExactAccount(leg: PairRow, target: PairAccount | undefined): boolean {
  if (!target) return false;
  const text = `${leg.description ?? ""} ${leg.rawDescription ?? ""}`;
  const number = normalizeAccount(target.accountNumber);
  const hasRealNumber = number.length >= 4 && !/^CUSTOM-\d+$/.test(number);
  if (hasRealNumber) {
    if (normalizeAccount(leg.counterAccount) === number) return true;
    const digitsOnly = number.replace(/\D/g, "");
    const textDigits = text.replace(/\D/g, "");
    if (digitsOnly.length >= 6 && textDigits.includes(digitsOnly)) return true;
    if (compact(text).includes(number.toLowerCase())) return true;
    if (digitsOnly.length >= 4 && maskedSuffixes(text).includes(digitsOnly.slice(-4))) return true;
  }
  const matchNames = parseMatchNames(target.matchNames);
  if (matchNames.length > 0) {
    const suffixes = maskedSuffixes(text);
    for (const alias of matchNames) {
      if (namesAccount(text, alias)) return true;
      const aliasDigits = alias.replace(/\D/g, "");
      if (aliasDigits.length >= 4 && suffixes.includes(aliasDigits.slice(-4))) return true;
    }
  }
  return false;
}

/** True when `leg` explicitly names a different household account than `otherAccount`. */
function targetsDifferentOwnAccount(
  leg: PairRow,
  selfAccount: PairAccount | undefined,
  otherAccount: PairAccount | undefined,
  accounts: PairAccount[],
): boolean {
  if (namesExactAccount(leg, otherAccount)) return false;
  const selfNum = normalizeAccount(selfAccount?.accountNumber);
  const otherNum = normalizeAccount(otherAccount?.accountNumber);
  return accounts.some((candidate) => {
    const num = normalizeAccount(candidate.accountNumber);
    if (!num || num === selfNum || num === otherNum) return false;
    return namesExactAccount(leg, candidate);
  });
}

/** The pairs among `rows` as [expense id, income id], each row in at most one pair. */
export function findTransferPairs(
  rows: PairRow[],
  accounts: PairAccount[],
  household: Household = { accounts },
  holderNames: ReadonlyMap<string, string> = new Map(),
  options: FindTransferPairsOptions = {},
): [number, number][] {
  const timeWindowMinutes = options.timeWindowMinutes ?? TIME_PAIR_WINDOW_MINUTES;
  const bancolombiaAccounts = options.bancolombiaAccounts ?? new Set<string>();
  const accountByNumber = new Map(accounts.map((a) => [normalizeAccount(a.accountNumber), a]));
  accountByNumber.delete("");
  const own = (r: PairRow) => accountByNumber.has(normalizeAccount(r.account));

  const minutesById = new Map<number, number | null>();
  for (const r of rows) {
    minutesById.set(r.id, parseOccurredAtMinutes(r.occurredAt, r.date, r.rawDescription ?? r.description));
  }

  const incomeByCents = new Map<number, PairRow[]>();
  for (const r of rows) {
    if (r.direction !== "income" || !own(r)) continue;
    const cents = Math.round(r.amount * 100);
    const list = incomeByCents.get(cents) ?? [];
    list.push(r);
    incomeByCents.set(cents, list);
  }

  type Edge = {
    out: PairRow;
    in: PairRow;
    accountMatch: 0 | 1;
    timeMatch: 0 | 1;
    sameText: 0 | 1;
    dayDistance: number;
    /** Minute delta when both sides carry a time (used to break day ties), else null. */
    minuteDistance: number | null;
    /** Tie-sensitive edges (recharges, holder-named rows) stay unpaired on a tie. */
    strictTie: boolean;
  };
  const edges: Edge[] = [];
  for (const out of rows) {
    if (out.direction !== "expense" || !own(out)) continue;
    const outAccount = normalizeAccount(out.account);
    const outHolder = holderNames.get(outAccount);
    const outIsHolder = !!(outHolder && isNequiHolderTransfer(out.description ?? "", outHolder));
    const outMinutes = minutesById.get(out.id) ?? null;
    for (const inc of incomeByCents.get(Math.round(out.amount * 100)) ?? []) {
      const inAccount = normalizeAccount(inc.account);
      if (inAccount === outAccount) continue;
      const inHolder = holderNames.get(inAccount);
      const inIsHolder = !!(inHolder && isNequiHolderTransfer(inc.description ?? "", inHolder));
      const inMinutes = minutesById.get(inc.id) ?? null;
      const isRecharge = isWalletRechargeFromBank(inc);
      const isStrictRechargeOrHolder = isRecharge || outIsHolder || inIsHolder;

      const outAccountRef = accountByNumber.get(outAccount);
      const inAccountRef = accountByNumber.get(inAccount);
      const isCardMove = outAccountRef?.cardType === "creditcard" || inAccountRef?.cardType === "creditcard";

      const days = Math.abs(dayNumber(out.date) - dayNumber(inc.date));
      const minuteDiff = outMinutes != null && inMinutes != null ? Math.abs(outMinutes - inMinutes) : null;
      let timeMatch: 0 | 1 = 0;
      if (isStrictRechargeOrHolder && minuteDiff != null && !isCardMove) {
        // Both sides carry a time on a wallet recharge or holder-named move:
        // enforce the minute window strictly, never fall back to date-only.
        if (minuteDiff > timeWindowMinutes) continue;
        timeMatch = 1;
      } else {
        const maxDays = isStrictRechargeOrHolder ? RECHARGE_PAIR_WINDOW_DAYS : PAIR_WINDOW_DAYS;
        if (days > maxDays) continue;
      }

      // A leg paid to someone else (a counter account that is not the other side) is a
      // payment, not half of a move.
      const outCounter = normalizeAccount(out.counterAccount);
      const inCounter = normalizeAccount(inc.counterAccount);
      if (outCounter && outCounter !== inAccount) continue;
      if (inCounter && inCounter !== outAccount) continue;
      // A transfer explicitly naming another household account (e.g. the other person's
      // Nequi "*0002") must never pair with a recharge of this account ("*0001").
      if (
        targetsDifferentOwnAccount(out, outAccountRef, inAccountRef, accounts) ||
        targetsDifferentOwnAccount(inc, inAccountRef, outAccountRef, accounts)
      ) {
        continue;
      }
      // Both legs have to fit, and at least one has to say it: a pair needs this on both,
      // so a card payment at a shop never pairs with a top-up of the same amount.
      const outPoints = pointsAtOther(out, inc, outAccountRef, inAccountRef, household, holderNames, bancolombiaAccounts);
      const inPoints = pointsAtOther(inc, out, inAccountRef, outAccountRef, household, holderNames, bancolombiaAccounts);
      if (!outPoints || !inPoints || outPoints + inPoints < 3) continue;
      const accountMatch: 0 | 1 =
        namesExactAccount(out, inAccountRef) || namesExactAccount(inc, outAccountRef) ? 1 : 0;
      const sameText: 0 | 1 = compact(out.description) === compact(inc.description) ? 1 : 0;
      edges.push({
        out,
        in: inc,
        accountMatch,
        timeMatch,
        sameText,
        dayDistance: days,
        minuteDistance: minuteDiff,
        strictTie: isStrictRechargeOrHolder,
      });
    }
  }

  const minuteTie = (a: number | null, b: number | null) =>
    a === b ? 0 : (a ?? Number.POSITIVE_INFINITY) - (b ?? Number.POSITIVE_INFINITY);

  const compareEdges = (a: Edge, b: Edge) =>
    b.accountMatch - a.accountMatch ||
    b.timeMatch - a.timeMatch ||
    b.sameText - a.sameText ||
    a.dayDistance - b.dayDistance ||
    minuteTie(a.minuteDistance, b.minuteDistance);

  // Strongest evidence first: exact destination account/number, then time-window match
  // (preferring within minutes over date-only), then same text, then closest distance.
  edges.sort((a, b) => compareEdges(a, b) || a.out.id - b.out.id || a.in.id - b.in.id);

  const used = new Set<number>();
  const ambiguous = new Set<number>();
  const pairs: [number, number][] = [];
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    if (used.has(e.out.id) || used.has(e.in.id) || ambiguous.has(e.out.id) || ambiguous.has(e.in.id)) continue;
    if (e.strictTie) {
      // If another unused edge shares either endpoint with the exact same strength,
      // leave both sides for the user rather than guessing.
      const tied = edges.some(
        (other, j) =>
          j !== i &&
          !used.has(other.out.id) &&
          !used.has(other.in.id) &&
          (other.out.id === e.out.id || other.in.id === e.in.id) &&
          compareEdges(other, e) === 0,
      );
      if (tied) {
        ambiguous.add(e.out.id);
        ambiguous.add(e.in.id);
        continue;
      }
    }
    used.add(e.out.id);
    used.add(e.in.id);
    pairs.push([e.out.id, e.in.id]);
  }
  return pairs;
}

/**
 * Pairs every unpaired imported row it can and stores the links. Rows the owner decided
 * about stay out: "Not a transfer", filed by hand, paid back, a goal's, a debt's, split or
 * a salary; and what an undone reading gave back, unless `undone`. Returns how many pairs it made. Synchronous so the boot
 * migration in src/db/index.ts can run it; imports and bank syncs call it afterwards.
 */
export function loadNequiHolderNames(sqlite: Database.Database): Map<string, string> {
  const holderRows = sqlite
    .prepare(`SELECT key, value FROM app_settings WHERE key LIKE ?`)
    .all(`${NEQUI_HOLDER_SETTING_PREFIX}%`) as Array<{ key: string; value: string }>;
  const map = new Map<string, string>();
  for (const entry of holderRows) {
    const account = normalizeAccount(entry.key.slice(NEQUI_HOLDER_SETTING_PREFIX.length));
    const name = entry.value.trim();
    if (account && name) map.set(account, name);
  }
  return map;
}

const OTHER_ISSUER_PATTERN = /\b(NEQUI|DAVIPLATA|DAVIVIENDA|BBVA|COLPATRIA|SCOTIABANK|NUBANK|MOVII|DALE|LULO|RAPPIPAY|RAPPICARD)\b/i;
const BANCOLOMBIA_TEXT_MARKER = /\b(BANCOLOMBIA|SUCURSAL\s+VIRTUAL|SUC\s+VIRT|IMPTO\s+GOBIERNO|ABONO\s+INTERESES\s+AHORROS|CREDIAGIL)\b/i;

/** appSettings key prefix recording which savings statement format a bank account received. */
export const SAVINGS_FORMAT_SETTING_PREFIX = "savings_statement_format:";

/**
 * Normalized account numbers of savings/checking accounts evidenced as Bancolombia
 * through imported Bancolombia statements or Bancolombia-specific alerts/movements,
 * regardless of the account's display name.
 */
export function loadBancolombiaAccounts(sqlite: Database.Database): Set<string> {
  const bankRows = sqlite
    .prepare(`SELECT id, account_number AS accountNumber, display_name AS displayName, match_names AS matchNames, card_type AS cardType FROM banks WHERE card_type IN ('savings', 'debitcard')`)
    .all() as Array<{ id: number; accountNumber: string | null; displayName: string | null; matchNames: string | null; cardType: string | null }>;
  if (bankRows.length === 0) return new Set();

  const holderAccounts = loadNequiHolderNames(sqlite);
  const formatRows = sqlite
    .prepare(`SELECT key, value FROM app_settings WHERE key LIKE ?`)
    .all(`${SAVINGS_FORMAT_SETTING_PREFIX}%`) as Array<{ key: string; value: string }>;
  const formatByBankId = new Map<number, string>();
  for (const row of formatRows) {
    const id = Number(row.key.slice(SAVINGS_FORMAT_SETTING_PREFIX.length));
    if (Number.isInteger(id)) formatByBankId.set(id, row.value.trim());
  }

  const savingsSettingRows = sqlite
    .prepare(`SELECT value FROM app_settings WHERE key LIKE 'savings_statement_account:%'`)
    .all() as Array<{ value: string }>;
  const savingsStatementBankIds = new Set<number>();
  for (const row of savingsSettingRows) {
    const id = Number(row.value);
    if (Number.isInteger(id)) savingsStatementBankIds.add(id);
  }

  const txRows = sqlite
    .prepare(`SELECT account, description, raw_description AS rawDescription FROM transactions WHERE source IN ('csv_import', 'bank') AND account IS NOT NULL`)
    .all() as Array<{ account: string; description: string | null; rawDescription: string | null }>;
  const txMarkedAccounts = new Set<string>();
  for (const row of txRows) {
    const acct = normalizeAccount(row.account);
    if (!acct || txMarkedAccounts.has(acct)) continue;
    const text = `${row.description ?? ""} ${row.rawDescription ?? ""}`;
    if (BANCOLOMBIA_TEXT_MARKER.test(text)) txMarkedAccounts.add(acct);
  }

  const result = new Set<string>();
  for (const bank of bankRows) {
    const acct = normalizeAccount(bank.accountNumber);
    if (!acct || holderAccounts.has(acct)) continue;
    const format = formatByBankId.get(bank.id);
    if (format === "nequi") continue;
    const names = `${bank.displayName ?? ""} ${bank.matchNames ?? ""}`;
    if (OTHER_ISSUER_PATTERN.test(names) && !/\bBANCOLOMBIA\b/i.test(names)) continue;
    if (format === "bancolombia" || savingsStatementBankIds.has(bank.id) || txMarkedAccounts.has(acct)) {
      result.add(acct);
    }
  }
  return result;
}

export function pairTransfers(sqlite: Database.Database, { undone = false } = {}): number {
  const accounts = sqlite.prepare(`SELECT account_number AS accountNumber, display_name AS displayName, match_names AS matchNames, card_type AS cardType FROM banks`).all() as PairAccount[];
  const rows = sqlite
    .prepare(
      `SELECT t.id, t.date, t.occurred_at AS occurredAt, t.direction, t.amount, t.account, t.counter_account AS counterAccount,
              t.description, t.raw_description AS rawDescription,
              t.is_manual_transfer AS isManualTransfer, t.transfer_type AS transferType
         FROM transactions t
        WHERE t.source IN ('csv_import', 'bank') AND t.transfer_pair_id IS NULL
          AND (t.manually_categorized = 0 OR t.is_manual_transfer = 1) AND ${NOT_CLAIMED}
          ${undone ? "" : `AND ${READING_NOT_UNDONE}`}`,
    )
    .all() as PairRow[];
  const pairs = findTransferPairs(rows, accounts, loadHousehold(sqlite), loadNequiHolderNames(sqlite), {
    bancolombiaAccounts: loadBancolombiaAccounts(sqlite),
  });
  if (pairs.length === 0) return 0;
  const link = sqlite.prepare(`UPDATE transactions SET transfer_pair_id = ? WHERE id = ?`);
  // The savings leg of an advance is the advance too, not a card payment (which is what a
  // transfer from a card reads as when nothing is stored).
  const advance = sqlite.prepare(
    `UPDATE transactions SET transfer_type = 'cash_advance'
      WHERE id = ? AND transfer_type IS NULL AND (SELECT transfer_type FROM transactions WHERE id = ?) = 'cash_advance'`,
  );
  sqlite.transaction(() => {
    for (const [out, inc] of pairs) {
      link.run(inc, out);
      link.run(out, inc);
      advance.run(inc, out);
    }
  })();
  return pairs.length;
}

/** Breaks the pair a row is in (both legs), e.g. when the owner says it is not a transfer. */
export function unpairTransfer(sqlite: Database.Database, id: number) {
  sqlite.prepare(`UPDATE transactions SET transfer_pair_id = NULL WHERE id = ? OR transfer_pair_id = ?`).run(id, id);
}
