// Bank alerts that reached a paired phone as SMS. The local ingest service reads them,
// parses them like the bank's e-mails and records them through /api/ingest, where the
// same alert arriving by both ways is one movement.
import { and, asc, eq, inArray, like, sql } from "drizzle-orm";
import { db } from "@/db";
import { capturedNotifications } from "@/db/schema";

/** A bank writes from a short code, which a person cannot send from. */
const SHORT_SENDER = /^\d{4,6}$/;
const BANK_PREFIX = "Bancolombia:";
const BATCH = 50;

export interface BankMessage {
  id: number;
  text: string;
}

export async function unreadBankMessages(): Promise<BankMessage[]> {
  const rows = await db
    .select({ id: capturedNotifications.id, title: capturedNotifications.title, text: capturedNotifications.body })
    .from(capturedNotifications)
    .where(
      and(
        eq(capturedNotifications.bankRead, false),
        like(capturedNotifications.body, `${BANK_PREFIX}%`),
        sql`length(${capturedNotifications.title}) BETWEEN 4 AND 6 AND ${capturedNotifications.title} NOT GLOB '*[^0-9]*'`,
      ),
    )
    .orderBy(asc(capturedNotifications.id))
    .limit(BATCH);
  return rows.filter((row) => SHORT_SENDER.test(row.title)).map(({ id, text }) => ({ id, text }));
}

export async function markBankMessagesRead(ids: readonly number[]): Promise<void> {
  if (ids.length > 0) await db.update(capturedNotifications).set({ bankRead: true }).where(inArray(capturedNotifications.id, [...ids]));
}
