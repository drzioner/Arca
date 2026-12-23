import type Database from "better-sqlite3";
import { loadHousehold } from "@/lib/household";
import { isBankWord, isChargeText, isNeutralTransferText, isThirdPersonTransfer, namesOtherAccount, ownMoneyKind, type Household } from "@/lib/own-money";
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
  // A lender's money has no other leg here.
  return type === "loan_received" ? 0 : 2;
}

/**
 * How clearly a leg points at the other side. 2: it is stored as own money that fits, the
 * same move on both legs, the other account as counter account or in the text, a
 * distinctive word of the other account's name ("revolut"), a transfer word, what a
 * Colombian bank calls a card payment, an advance or a top-up, or a mark by hand on a text
 * that says nothing. 1: bank vocabulary that names nobody ("ABONO SUCURSAL VIRTUAL").
 * 0: anything else, a charge, and always a transfer that carries somebody else's name.
 */
function pointsAtOther(leg: PairRow, other: PairRow, self: PairAccount | undefined, otherAccount: PairAccount | undefined, household: Household): 0 | 1 | 2 {
  if (leg.isManualTransfer && leg.transferType) return storedPointsAtOther(leg.transferType, self, otherAccount);
  const text = `${leg.description ?? ""} ${leg.rawDescription ?? ""}`.toLowerCase();
  if (/\bcheque\b/.test(text) || isThirdPersonTransfer(leg, household)) return 0;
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

/** The pairs among `rows` as [expense id, income id], each row in at most one pair. */
export function findTransferPairs(rows: PairRow[], accounts: PairAccount[], household: Household = { accounts }): [number, number][] {
  const accountByNumber = new Map(accounts.map((a) => [normalizeAccount(a.accountNumber), a]));
  accountByNumber.delete("");
  const own = (r: PairRow) => accountByNumber.has(normalizeAccount(r.account));

  const incomeByCents = new Map<number, PairRow[]>();
  for (const r of rows) {
    if (r.direction !== "income" || !own(r)) continue;
    const cents = Math.round(r.amount * 100);
    const list = incomeByCents.get(cents) ?? [];
    list.push(r);
    incomeByCents.set(cents, list);
  }

  type Edge = { out: PairRow; in: PairRow; days: number; score: number };
  const edges: Edge[] = [];
  for (const out of rows) {
    if (out.direction !== "expense" || !own(out)) continue;
    const outAccount = normalizeAccount(out.account);
    for (const inc of incomeByCents.get(Math.round(out.amount * 100)) ?? []) {
      const inAccount = normalizeAccount(inc.account);
      if (inAccount === outAccount) continue;
      const days = Math.abs(dayNumber(out.date) - dayNumber(inc.date));
      if (days > PAIR_WINDOW_DAYS) continue;
      // A leg paid to someone else (a counter account that is not the other side) is a
      // payment, not half of a move.
      const outCounter = normalizeAccount(out.counterAccount);
      const inCounter = normalizeAccount(inc.counterAccount);
      if (outCounter && outCounter !== inAccount) continue;
      if (inCounter && inCounter !== outAccount) continue;
      // Both legs have to fit, and at least one has to say it: a pair needs this on both,
      // so a card payment at a shop never pairs with a top-up of the same amount.
      const outPoints = pointsAtOther(out, inc, accountByNumber.get(outAccount), accountByNumber.get(inAccount), household);
      const inPoints = pointsAtOther(inc, out, accountByNumber.get(inAccount), accountByNumber.get(outAccount), household);
      if (!outPoints || !inPoints || outPoints + inPoints < 3) continue;
      const sameText = compact(out.description) === compact(inc.description);
      edges.push({ out, in: inc, days, score: (sameText ? 2 : 0) - days });
    }
  }

  // Strongest first: the same text, then the closest dates, then the oldest rows.
  edges.sort((a, b) => b.score - a.score || a.days - b.days || a.out.id - b.out.id || a.in.id - b.in.id);
  const used = new Set<number>();
  const pairs: [number, number][] = [];
  for (const e of edges) {
    if (used.has(e.out.id) || used.has(e.in.id)) continue;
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
export function pairTransfers(sqlite: Database.Database, { undone = false } = {}): number {
  const accounts = sqlite.prepare(`SELECT account_number AS accountNumber, display_name AS displayName, match_names AS matchNames, card_type AS cardType FROM banks`).all() as PairAccount[];
  const rows = sqlite
    .prepare(
      `SELECT t.id, t.date, t.direction, t.amount, t.account, t.counter_account AS counterAccount,
              t.description, t.raw_description AS rawDescription,
              t.is_manual_transfer AS isManualTransfer, t.transfer_type AS transferType
         FROM transactions t
        WHERE t.source IN ('csv_import', 'bank') AND t.transfer_pair_id IS NULL
          AND (t.manually_categorized = 0 OR t.is_manual_transfer = 1) AND ${NOT_CLAIMED}
          ${undone ? "" : `AND ${READING_NOT_UNDONE}`}`,
    )
    .all() as PairRow[];
  const pairs = findTransferPairs(rows, accounts, loadHousehold(sqlite));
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
