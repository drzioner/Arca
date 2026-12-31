// Server-side lookup for duplicate DIAN CUFE values across transactions.

import { and, eq, ne } from "drizzle-orm";
import { db } from "@/db";
import { transactions } from "@/db/schema";

const CUFE_RE = /^[a-f0-9]{32,128}$/i;

/** Returns another transaction's id when the same invoice CUFE is already attached. */
export function findDuplicateCufe(cufe: string | null, excludeTransactionId: number): number | null {
  if (!cufe || !CUFE_RE.test(cufe)) return null;
  const [row] = db
    .select({ id: transactions.id })
    .from(transactions)
    .where(and(eq(transactions.receiptCufe, cufe.toLowerCase()), ne(transactions.id, excludeTransactionId)))
    .limit(1)
    .all();
  return row?.id ?? null;
}
