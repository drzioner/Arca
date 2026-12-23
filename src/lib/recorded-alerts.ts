import { and, between, eq, isNull, or } from "drizzle-orm";
import { db } from "@/db";
import { billPayments, recurringItems, transactions } from "@/db/schema";
import { shiftDate } from "@/lib/date-range";
import type { ParsedRow } from "@/lib/bank-parsers";
import { isBankWord } from "@/lib/own-money";

/** A statement posts a movement on its own day or up to this many days later. */
const STATEMENT_DAYS = 2;
/** A bill recorded by hand is dated from memory. */
export const BILL_DAYS = 5;

/** The movement of a bill somebody marked paid and recorded by hand (record-bill-payment.ts). */
export interface RecordedBill {
  date: string;
  /** Null when nobody knows which account paid it: then any account's row can be it. */
  account: string | null;
  itemId: number;
  itemName: string;
}

/** One row the bank reports: an e-mail or a statement line. */
export interface BankRow {
  date: string;
  account: string | null;
  text: string;
  /** The recurring item its text matches. */
  recurringItemId: number | null;
  /** It moves the household's own money, so it pays no bill. */
  ownMoney: boolean;
}

const wordsOf = (value: string) =>
  value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toUpperCase().split(/[^A-Z0-9]+/).filter((w) => /^[A-Z]{4,}/.test(w) && !isBankWord(w));

/**
 * How well a recorded bill explains a bank row of the same amount: "named" when the row is
 * that bill's or carries its name, within the days a date from memory can be off; "near"
 * when it only fits by date; null when it is something else.
 */
export function billAnswers(bill: RecordedBill, row: BankRow): "named" | "near" | null {
  if (bill.account != null && bill.account !== row.account) return null;
  const within = (days: number) => bill.date >= shiftDate(row.date, -days) && bill.date <= shiftDate(row.date, days);
  if (row.recurringItemId === bill.itemId) return within(BILL_DAYS) ? "named" : null;
  if (row.recurringItemId != null || row.ownMoney) return null;
  const words = new Set(wordsOf(row.text));
  if (within(BILL_DAYS) && wordsOf(bill.itemName).some((w) => words.has(w))) return "named";
  return within(STATEMENT_DAYS) ? "near" : null;
}

/**
 * Whether the money a bank alert reports is recorded already, by a statement import or by
 * a bill marked paid with its movement. The recorded row takes the alert's fingerprint, so
 * it answers for one alert only: a second equal purchase still becomes its own row, and
 * the same alert sent twice stays one. (A statement that arrives after the alert is
 * matched the other way round, in src/lib/statement-preview.ts.)
 */
export async function claimRecorded(row: ParsedRow, account: string | null, known: Pick<BankRow, "recurringItemId" | "ownMoney">): Promise<boolean> {
  const [seen] = await db.select({ id: transactions.id }).from(transactions).where(eq(transactions.alertFingerprint, row.hash)).limit(1);
  if (seen) return true;
  const [stored] = await db.select({ id: transactions.id }).from(transactions).where(eq(transactions.importHash, row.hash)).limit(1);
  if (stored) return false;

  const candidates = await db
    .select({
      id: transactions.id,
      date: transactions.date,
      source: transactions.source,
      account: transactions.account,
      itemId: billPayments.recurringItemId,
      itemName: recurringItems.name,
    })
    .from(transactions)
    .leftJoin(billPayments, eq(billPayments.transactionId, transactions.id))
    .leftJoin(recurringItems, eq(recurringItems.id, billPayments.recurringItemId))
    .where(
      and(
        eq(transactions.direction, row.direction),
        between(transactions.amount, row.amount - 0.005, row.amount + 0.005),
        between(transactions.date, shiftDate(row.date, -BILL_DAYS), shiftDate(row.date, BILL_DAYS)),
        isNull(transactions.alertFingerprint),
        or(eq(transactions.source, "csv_import"), eq(transactions.source, "manual")),
      ),
    )
    .orderBy(transactions.date, transactions.id);

  const bankRow: BankRow = { date: row.date, account, text: `${row.name} ${row.description}`, ...known };
  const answer = (c: (typeof candidates)[number]) => {
    if (c.source === "csv_import") return c.account === account && c.date >= row.date && c.date <= shiftDate(row.date, STATEMENT_DAYS) ? "named" : null;
    return c.itemId == null ? null : billAnswers({ ...c, itemId: c.itemId, itemName: c.itemName ?? "" }, bankRow);
  };
  const claimed = candidates.find((c) => answer(c) === "named") ?? candidates.find((c) => answer(c) === "near");
  if (!claimed) return false;
  await db
    .update(transactions)
    .set({ alertFingerprint: row.hash, ...(claimed.account == null ? { account } : {}) })
    .where(eq(transactions.id, claimed.id));
  return true;
}
