import { and, between, eq, inArray, isNull, isNotNull, ne, or } from "drizzle-orm";
import { db } from "@/db";
import { banks, transactions } from "@/db/schema";
import { shiftDate } from "@/lib/date-range";

// A manual transfer marked on one leg (card payment or between own accounts) can name the
// other account. We then keep both balances right: if the other account's real movement
// is already there it is paired; otherwise a clearly marked counterpart row is created
// (source "manual_counterpart"). When the bank's real leg arrives later, by e-mail alert,
// CSV or statement, the import replaces the counterpart and pairs the two real rows, so
// the money is never counted twice.

export const COUNTERPART_SOURCE = "manual_counterpart";
/** How far a real leg may be from the chosen leg's date and still be its other side. */
export const COUNTERPART_WINDOW_DAYS = 7;

const DAY_MS = 86_400_000;
const dayNumber = (date: string) => Math.round(Date.parse(`${date}T12:00:00Z`) / DAY_MS);
const cents = (amount: number) => Math.round(Math.abs(amount) * 100);
const dayDiff = (a: string, b: string) => Math.abs(dayNumber(a) - dayNumber(b));

export type CounterpartLinkError = "invalid" | "notFound" | "accountNotFound" | "sameAccount";

export interface CounterpartLinkResult {
  error?: CounterpartLinkError;
  counterpartId?: number;
  created?: boolean;
}

/**
 * Links a transaction (the leg the owner picked first) to its other account. The original
 * row is marked as an internal transfer with that account as its counter account.
 */
export async function linkManualTransferCounterpart(input: {
  transactionId: number;
  account: string;
  /** The transfer type the owner picked (credit_card_payment); undefined keeps it. */
  transferType?: string | null;
}): Promise<CounterpartLinkResult> {
  if (!Number.isInteger(input.transactionId) || input.transactionId <= 0 || typeof input.account !== "string" || !input.account) {
    return { error: "invalid" };
  }
  const [original] = await db.select().from(transactions).where(eq(transactions.id, input.transactionId));
  if (!original) return { error: "notFound" };
  const [bank] = await db.select({ id: banks.id }).from(banks).where(eq(banks.accountNumber, input.account));
  if (!bank) return { error: "accountNotFound" };
  if (original.account === input.account) return { error: "sameAccount" };

  // Drop an earlier counterpart/pair of this row before linking it again.
  if (original.transferPairId != null) {
    const [pair] = await db.select({ id: transactions.id, source: transactions.source }).from(transactions).where(eq(transactions.id, original.transferPairId));
    if (pair?.source === COUNTERPART_SOURCE) {
      await db.delete(transactions).where(eq(transactions.id, pair.id));
    } else if (pair) {
      await db.update(transactions).set({ transferPairId: null }).where(eq(transactions.id, pair.id));
    }
    await db.update(transactions).set({ transferPairId: null }).where(eq(transactions.id, original.id));
  }

  const opposite = original.direction === "income" ? "expense" : "income";
  const from = shiftDate(original.date, -COUNTERPART_WINDOW_DAYS);
  const to = shiftDate(original.date, COUNTERPART_WINDOW_DAYS);
  const candidates = await db
    .select()
    .from(transactions)
    .where(
      and(
        eq(transactions.account, input.account),
        eq(transactions.direction, opposite),
        ne(transactions.source, COUNTERPART_SOURCE),
        eq(transactions.notTransfer, false),
        isNull(transactions.transferPairId),
        inArray(transactions.source, ["csv_import", "bank"]),
        between(transactions.date, from, to),
      ),
    );
  const existing = candidates
    .filter((c) => c.id !== original.id && cents(c.amount) === cents(original.amount))
    .sort((a, b) => dayDiff(a.date, original.date) - dayDiff(b.date, original.date) || a.id - b.id)[0];

  const originalType = input.transferType !== undefined ? input.transferType : original.transferType;
  const originalPatch = {
    isManualTransfer: true,
    notTransfer: false,
    categoryId: null,
    merchantId: null,
    counterAccount: input.account,
    ...(input.transferType !== undefined ? { transferType: input.transferType } : {}),
  };

  if (existing) {
    await db.update(transactions).set({ ...originalPatch, transferPairId: existing.id }).where(eq(transactions.id, original.id));
    await db
      .update(transactions)
      .set({
        transferPairId: original.id,
        isManualTransfer: true,
        notTransfer: false,
        categoryId: null,
        merchantId: null,
        ...(originalType != null ? { transferType: originalType } : {}),
      })
      .where(eq(transactions.id, existing.id));
    return { counterpartId: existing.id, created: false };
  }

  const [synthetic] = await db
    .insert(transactions)
    .values({
      date: original.date,
      direction: opposite,
      type: opposite === "income" ? "inkomen" : "variabel",
      amount: original.amount,
      description: "Transferencia entre cuentas propias",
      categoryId: null,
      merchantId: null,
      manuallyCategorized: true,
      source: COUNTERPART_SOURCE,
      isManualTransfer: true,
      notTransfer: false,
      transferType: originalType ?? null,
      transferPairId: original.id,
      account: input.account,
      counterAccount: original.account ?? null,
    })
    .returning({ id: transactions.id });
  await db.update(transactions).set({ ...originalPatch, transferPairId: synthetic.id }).where(eq(transactions.id, original.id));
  return { counterpartId: synthetic.id, created: true };
}

/** Removes the generated counterpart of one leg, if it has one (leaving real pairs alone). */
export async function removeCounterpartForOriginal(transactionId: number): Promise<boolean> {
  const [original] = await db.select({ id: transactions.id, transferPairId: transactions.transferPairId }).from(transactions).where(eq(transactions.id, transactionId));
  if (!original?.transferPairId) return false;
  const [pair] = await db.select({ id: transactions.id, source: transactions.source }).from(transactions).where(eq(transactions.id, original.transferPairId));
  if (pair?.source !== COUNTERPART_SOURCE) return false;
  await db.delete(transactions).where(eq(transactions.id, pair.id));
  await db.update(transactions).set({ transferPairId: null }).where(eq(transactions.id, original.id));
  return true;
}

/** Removes the generated counterparts attached to any of these rows (or that are them). */
export async function removeManualCounterparts(ids: readonly number[]): Promise<void> {
  if (ids.length === 0) return;
  const rows = await db
    .select({ id: transactions.id })
    .from(transactions)
    .where(
      and(
        eq(transactions.source, COUNTERPART_SOURCE),
        or(inArray(transactions.id, [...ids]), inArray(transactions.transferPairId, [...ids])),
      ),
    );
  if (rows.length > 0) await db.delete(transactions).where(inArray(transactions.id, rows.map((r) => r.id)));
}

/** Keeps a generated counterpart in step when its original leg is edited (amount, date, direction). */
export async function syncManualCounterpart(row: {
  id: number;
  date: string;
  direction: string;
  amount: number;
  transferType: string | null;
  source: string;
}): Promise<void> {
  if (row.source === COUNTERPART_SOURCE) return;
  const [synthetic] = await db
    .select({ id: transactions.id })
    .from(transactions)
    .where(and(eq(transactions.source, COUNTERPART_SOURCE), eq(transactions.transferPairId, row.id)));
  if (!synthetic) return;
  const opposite = row.direction === "income" ? "expense" : "income";
  await db
    .update(transactions)
    .set({
      date: row.date,
      direction: opposite,
      type: opposite === "income" ? "inkomen" : "variabel",
      amount: row.amount,
      transferType: row.transferType,
    })
    .where(eq(transactions.id, synthetic.id));
}

/**
 * Called after an imported row is inserted: if it is the real leg of a generated
 * counterpart (same account, opposite direction, same amount, close date), the real row
 * takes the counterpart's place and is paired with the original leg.
 */
export async function mergeManualCounterpart(input: {
  id: number;
  date: string;
  direction: string;
  amount: number;
  account: string | null;
}): Promise<boolean> {
  if (!input.account) return false;
  const candidates = await db
    .select()
    .from(transactions)
    .where(
      and(
        eq(transactions.source, COUNTERPART_SOURCE),
        eq(transactions.account, input.account),
        // The generated row is the missing leg itself, so it has the incoming row's
        // direction and account (the original leg is the opposite one).
        eq(transactions.direction, input.direction),
        isNotNull(transactions.transferPairId),
        between(transactions.date, shiftDate(input.date, -COUNTERPART_WINDOW_DAYS), shiftDate(input.date, COUNTERPART_WINDOW_DAYS)),
      ),
    );
  const synthetic = candidates
    .filter((c) => cents(c.amount) === cents(input.amount))
    .sort((a, b) => dayDiff(a.date, input.date) - dayDiff(b.date, input.date) || a.id - b.id)[0];
  if (!synthetic?.transferPairId) return false;

  const [original] = await db.select().from(transactions).where(eq(transactions.id, synthetic.transferPairId));
  if (!original || original.source === COUNTERPART_SOURCE || !original.isManualTransfer || original.notTransfer) {
    await db.delete(transactions).where(eq(transactions.id, synthetic.id));
    return false;
  }
  const [incoming] = await db.select().from(transactions).where(eq(transactions.id, input.id));
  if (!incoming) return false;
  const transferType = incoming.transferType ?? original.transferType ?? null;

  await db.update(transactions).set({ transferPairId: input.id }).where(eq(transactions.id, original.id));
  await db
    .update(transactions)
    .set({
      transferPairId: original.id,
      isManualTransfer: true,
      notTransfer: false,
      categoryId: null,
      merchantId: null,
      manuallyCategorized: true,
      ...(transferType != null ? { transferType } : {}),
    })
    .where(eq(transactions.id, input.id));
  await db.delete(transactions).where(eq(transactions.id, synthetic.id));
  return true;
}
