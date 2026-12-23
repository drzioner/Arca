import { and, between, eq, isNull, or } from "drizzle-orm";
import { db } from "@/db";
import { billPayments, transactions } from "@/db/schema";
import { shiftDate } from "@/lib/date-range";
import type { ParsedRow } from "@/lib/bank-parsers";

/** A statement posts a movement on its own day or up to this many days later. */
const STATEMENT_DAYS = 2;
/** A bill recorded by hand is dated from memory. */
const BILL_DAYS = 5;

/**
 * Whether the money a bank alert reports is recorded already, by a statement import or by
 * a bill marked paid with its movement. The recorded row takes the alert's fingerprint, so
 * it answers for one alert only: a second equal purchase still becomes its own row, and
 * the same alert sent twice stays one. (A statement that arrives after the alert is
 * matched the other way round, in src/lib/statement-preview.ts.)
 */
export async function claimRecorded(row: ParsedRow, account: string | null, recurringItemId: number | null): Promise<boolean> {
  const [seen] = await db.select({ id: transactions.id }).from(transactions).where(eq(transactions.alertFingerprint, row.hash)).limit(1);
  if (seen) return true;
  const [known] = await db.select({ id: transactions.id }).from(transactions).where(eq(transactions.importHash, row.hash)).limit(1);
  if (known) return false;

  const candidates = await db
    .select({
      id: transactions.id,
      date: transactions.date,
      source: transactions.source,
      account: transactions.account,
      billItemId: billPayments.recurringItemId,
    })
    .from(transactions)
    .leftJoin(billPayments, eq(billPayments.transactionId, transactions.id))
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

  const claimed = candidates.find((c) => {
    if (c.source === "csv_import") return c.account === account && c.date >= row.date && c.date <= shiftDate(row.date, STATEMENT_DAYS);
    if (c.billItemId == null || (c.account != null && c.account !== account)) return false;
    return c.billItemId === recurringItemId || (c.account === account && c.date >= shiftDate(row.date, -STATEMENT_DAYS) && c.date <= shiftDate(row.date, STATEMENT_DAYS));
  });
  if (!claimed) return false;
  await db
    .update(transactions)
    .set({ alertFingerprint: row.hash, ...(claimed.account == null ? { account } : {}) })
    .where(eq(transactions.id, claimed.id));
  return true;
}
