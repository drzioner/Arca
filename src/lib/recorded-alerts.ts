import { and, between, eq, isNull, or } from "drizzle-orm";
import { db } from "@/db";
import { billPayments, payslips, recurringItems, transactions } from "@/db/schema";
import { shiftDate } from "@/lib/date-range";
import type { ParsedRow } from "@/lib/bank-parsers";
import { isBankWord } from "@/lib/own-money";
import { normalizeAccountNumber } from "@/lib/internal-transfers";
import { payslipIncomeMatchStrength } from "@/lib/payslip-dates";
import { isDateMonthClosed } from "@/lib/month-lock";
import { dayDiff, FX_AMOUNT_TOLERANCE, fxNamesMatch } from "@/lib/card-statement";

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

  // A converted alert's amount is an estimate, so a statement row is found by
  // tolerance and name instead (claimFxStatementRow).
  if (row.originalCurrency && (await claimFxStatementRow(row, account))) return true;

  const bankRow: BankRow = { date: row.date, account, text: `${row.name} ${row.description}`, ...known };
  const answer = (c: (typeof candidates)[number]) => {
    if (c.source === "csv_import") return !row.originalCurrency && c.account === account && c.date >= row.date && c.date <= shiftDate(row.date, STATEMENT_DAYS) ? "named" : null;
    return c.itemId == null ? null : billAnswers({ ...c, itemId: c.itemId, itemName: c.itemName ?? "" }, bankRow);
  };
  const claimed = candidates.find((c) => answer(c) === "named") ?? candidates.find((c) => answer(c) === "near");
  if (claimed) {
    // Account is a locked column in a closed month; the fingerprint is not, so the
    // alert is still claimed without touching the closed row's account.
    const fillAccount = claimed.account == null && !(await isDateMonthClosed(claimed.date));
    await db
      .update(transactions)
      .set({ alertFingerprint: row.hash, ...(fillAccount ? { account } : {}) })
      .where(eq(transactions.id, claimed.id));
    return true;
  }

  // A salary payslip saved before this alert already recorded the movement
  // (source "payslip"): it answers for the alert when the same money fits the payslip's
  // period window and tolerance, so the salary is never counted twice.
  if (await claimPayslipIncome(row, account)) return true;
  return false;
}

/** The statement imported before a foreign-currency alert arrived: the same account and
 *  ±2 days, then either the same original-currency amount (the statement's "VR MONEDA
 *  ORIG") or ±5 % in pesos with a compatible name. The row keeps the bank's own amount
 *  and gains what the alert knew: its fingerprint and the original currency. */
async function claimFxStatementRow(row: ParsedRow, account: string | null): Promise<boolean> {
  if (account == null) return false;
  const rows = await db
    .select({
      id: transactions.id,
      date: transactions.date,
      amount: transactions.amount,
      description: transactions.description,
      originalAmount: transactions.originalAmount,
      originalCurrency: transactions.originalCurrency,
    })
    .from(transactions)
    .where(
      and(
        eq(transactions.source, "csv_import"),
        eq(transactions.account, account),
        eq(transactions.direction, row.direction),
        between(transactions.date, shiftDate(row.date, -STATEMENT_DAYS), shiftDate(row.date, STATEMENT_DAYS)),
        isNull(transactions.alertFingerprint),
      ),
    );
  const sameOriginal = (c: (typeof rows)[number]) =>
    c.originalCurrency === row.originalCurrency && c.originalAmount != null && row.originalAmount != null && Math.abs(c.originalAmount - row.originalAmount) < 0.005;
  const near = (c: (typeof rows)[number]) =>
    c.originalCurrency == null && Math.abs(c.amount - row.amount) <= row.amount * FX_AMOUNT_TOLERANCE && fxNamesMatch(row.name, c.description);
  const distance = (c: (typeof rows)[number]) => [sameOriginal(c) ? 0 : 1, Math.abs(c.amount - row.amount), Math.abs(dayDiff(row.date, c.date) ?? 0), c.id];
  const [match] = rows
    .filter((c) => sameOriginal(c) || near(c))
    .sort((a, b) => {
      const [left, right] = [distance(a), distance(b)];
      return left[0] - right[0] || left[1] - right[1] || left[2] - right[2] || left[3] - right[3];
    });
  if (!match) return false;
  // A closed month's row only takes the fingerprint.
  const original = (await isDateMonthClosed(match.date))
    ? {}
    : { originalAmount: row.originalAmount, originalCurrency: row.originalCurrency, fxRate: row.fxRate, fxRateDate: row.fxRateDate };
  await db.update(transactions).set({ alertFingerprint: row.hash, ...original }).where(eq(transactions.id, match.id));
  return true;
}

async function claimPayslipIncome(row: ParsedRow, account: string | null): Promise<boolean> {
  if (row.direction !== "income") return false;
  const rows = await db
    .select({
      id: transactions.id,
      date: transactions.date,
      amount: transactions.amount,
      account: transactions.account,
      periodTo: payslips.periodTo,
    })
    .from(transactions)
    .leftJoin(payslips, eq(payslips.incomeTransactionId, transactions.id))
    .where(
      and(
        eq(transactions.source, "payslip"),
        eq(transactions.direction, "income"),
        isNull(transactions.alertFingerprint),
        eq(transactions.isReimbursement, false),
      ),
    )
    .orderBy(transactions.date, transactions.id);

  const wallet = normalizeAccountNumber(account);
  const match = rows.find((candidate) => {
    const candidateAccount = normalizeAccountNumber(candidate.account);
    if (candidateAccount != null && candidateAccount !== wallet) return false;
    const strength = payslipIncomeMatchStrength(
      { date: row.date, amount: row.amount },
      candidate.periodTo ?? candidate.date,
      candidate.amount,
    );
    return strength === "exact";
  });
  if (!match) return false;
  const fillAccount = match.account == null && !(await isDateMonthClosed(match.date));
  await db
    .update(transactions)
    .set({ alertFingerprint: row.hash, ...(fillAccount ? { account } : {}) })
    .where(eq(transactions.id, match.id));
  return true;
}
