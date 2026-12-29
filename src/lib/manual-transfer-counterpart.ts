import type Database from "better-sqlite3";
import { and, between, eq, inArray, isNull, isNotNull, ne, or } from "drizzle-orm";
import { db } from "@/db";
import { banks, transactions } from "@/db/schema";
import { shiftDate } from "@/lib/date-range";
import { normalizeAccountNumber } from "@/lib/internal-transfers";
import { PAIR_WINDOW_DAYS } from "@/lib/transfer-pairs";
import { isDateMonthClosed, isTransactionMonthClosed } from "@/lib/month-lock";

// A manual transfer marked on one leg (card payment or between own accounts) can name the
// other account. We then keep both balances right: if the other account's real movement
// is already there it is paired; otherwise a clearly marked counterpart row is created
// (source "manual_counterpart"). When the bank's real leg arrives later, by e-mail alert,
// CSV or statement, the import replaces the counterpart and pairs the two real rows, so
// the money is never counted twice.

export const COUNTERPART_SOURCE = "manual_counterpart";
/** Same window as the automatic pairer (lib/transfer-pairs.ts): a real leg close to its mate. */
export const COUNTERPART_WINDOW_DAYS = PAIR_WINDOW_DAYS;
export const ALERT_COUNTERPART_BACKFILL_KEY = "alert_counterparts_backfilled_1_54_1";

const DAY_MS = 86_400_000;
const dayNumber = (date: string) => Math.round(Date.parse(`${date}T12:00:00Z`) / DAY_MS);
const cents = (amount: number) => Math.round(Math.abs(amount) * 100);
const dayDiff = (a: string, b: string) => Math.abs(dayNumber(a) - dayNumber(b));

export type CounterpartLinkError = "invalid" | "notFound" | "accountNotFound" | "sameAccount" | "month_closed";

export interface CounterpartLinkResult {
  error?: CounterpartLinkError;
  counterpartId?: number;
  created?: boolean;
}

export type BackfillBank = {
  startingBalance: number | null;
  startingDate: string | null;
  startingIncludesDay: number | null;
  startingAfterId: number | null;
};

type BackfillAlertRow = {
  id: number;
  date: string;
  direction: string;
  amount: number;
  account: string | null;
  counterAccount: string | null;
  transferType: string | null;
};

type BackfillCandidateRow = {
  id: number;
  date: string;
  amount: number;
  transferType: string | null;
  categoryId: number | null;
  manuallyCategorized: number;
  counterAccount: string | null;
};

/** Whether a movement dated `date` with id `rowId` came after the account's starting
 *  balance, following the same anchor rule as account-balances.ts. Judging by the alert's
 *  `rowId` rather than its generated counterpart's is deliberate: an alert predating
 *  `startingAfterId` means the destination's starting balance already holds that move. */
export function isAfterBalanceAnchor(date: string, rowId: number, bank: BackfillBank): boolean {
  if (bank.startingBalance == null || !bank.startingDate || date > bank.startingDate) return true;
  if (date < bank.startingDate) return false;
  if (bank.startingIncludesDay === 0) return true;
  return bank.startingAfterId != null && rowId > bank.startingAfterId;
}

/** One-time boot backfill: links bank alerts already recorded that name an own account as
 *  destination, pairing a real destination leg or creating a generated counterpart. */
export function backfillAlertTransferCounterparts(sqlite: Database.Database): number {
  if (sqlite.prepare("SELECT 1 FROM app_settings WHERE key = ?").get(ALERT_COUNTERPART_BACKFILL_KEY)) return 0;
  const updated = sqlite.transaction(() => {
    const bankRows = sqlite
      .prepare(
        `SELECT account_number AS accountNumber,
                starting_balance AS startingBalance,
                starting_date AS startingDate,
                starting_includes_day AS startingIncludesDay,
                starting_after_id AS startingAfterId
           FROM banks
          WHERE account_number IS NOT NULL`,
      )
      .all() as Array<BackfillBank & { accountNumber: string | null }>;
    const bankByNorm = new Map<string, BackfillBank>();
    for (const row of bankRows) {
      const norm = normalizeAccountNumber(row.accountNumber);
      if (norm) bankByNorm.set(norm, row);
    }

    const hasClosures = sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'month_closures'").get();
    const closedRanges = hasClosures
      ? (sqlite.prepare(`SELECT period_from AS "from", period_to AS "to" FROM month_closures`).all() as Array<{ from: string; to: string }>)
      : [];
    const inClosedMonth = (date: string) => closedRanges.some((range) => date >= range.from && date <= range.to);

    const alertRows = sqlite
      .prepare(
        `SELECT id, date, direction, amount, account, counter_account AS counterAccount, transfer_type AS transferType
           FROM transactions
          WHERE source = 'bank'
            AND transfer_pair_id IS NULL
            AND not_transfer = 0
            AND account IS NOT NULL AND TRIM(account) <> ''
            AND counter_account IS NOT NULL AND TRIM(counter_account) <> ''
          ORDER BY date, id`,
      )
      .all() as BackfillAlertRow[];

    const currentPair = sqlite.prepare("SELECT transfer_pair_id AS pairId FROM transactions WHERE id = ?");
    const candidatesStmt = sqlite.prepare(
      `SELECT id, date, amount, transfer_type AS transferType, category_id AS categoryId,
              manually_categorized AS manuallyCategorized, counter_account AS counterAccount
         FROM transactions
        WHERE account = ?
          AND direction = ?
          AND source IN ('csv_import', 'bank')
          AND not_transfer = 0
          AND transfer_pair_id IS NULL
          AND date BETWEEN ? AND ?`,
    );
    const updateOriginal = sqlite.prepare(
      `UPDATE transactions
          SET transfer_pair_id = ?, is_manual_transfer = 1, not_transfer = 0, counter_account = ?
        WHERE id = ?`,
    );
    const pairExisting = sqlite.prepare(
      `UPDATE transactions
          SET transfer_pair_id = ?, is_manual_transfer = 1, not_transfer = 0, transfer_type = ?
        WHERE id = ?`,
    );
    const insertCounterpart = sqlite.prepare(
      `INSERT INTO transactions (
         date, direction, type, amount, description, category_id, merchant_id,
         manually_categorized, source, is_manual_transfer, not_transfer,
         transfer_type, transfer_pair_id, account, counter_account
       ) VALUES (?, ?, ?, ?, ?, NULL, NULL, 1, ?, 1, 0, ?, ?, ?, ?)`,
    );

    let count = 0;
    for (const row of alertRows) {
      if (inClosedMonth(row.date)) continue;
      const current = currentPair.get(row.id) as { pairId: number | null } | undefined;
      if (!current || current.pairId != null) continue;
      const sourceNorm = normalizeAccountNumber(row.account);
      const destNorm = normalizeAccountNumber(row.counterAccount);
      if (!sourceNorm || !destNorm || sourceNorm === destNorm) continue;
      const destBank = bankByNorm.get(destNorm);
      if (!destBank) continue;
      const opposite = row.direction === "income" ? "expense" : "income";
      const from = shiftDate(row.date, -COUNTERPART_WINDOW_DAYS);
      const to = shiftDate(row.date, COUNTERPART_WINDOW_DAYS);
      const candidates = candidatesStmt.all(destNorm, opposite, from, to) as BackfillCandidateRow[];
      const existing = candidates
        .filter((c) => {
          if (c.id === row.id || cents(c.amount) !== cents(row.amount) || inClosedMonth(c.date)) return false;
          const pointsAtSource = normalizeAccountNumber(c.counterAccount) === sourceNorm;
          const plain = c.categoryId == null && c.manuallyCategorized === 0;
          return pointsAtSource || plain;
        })
        .sort((a, b) => dayDiff(a.date, row.date) - dayDiff(b.date, row.date) || a.id - b.id)[0];

      if (existing) {
        updateOriginal.run(existing.id, destNorm, row.id);
        pairExisting.run(row.id, existing.transferType ?? row.transferType ?? null, existing.id);
        count++;
        continue;
      }
      if (!isAfterBalanceAnchor(row.date, row.id, destBank)) continue;
      const inserted = insertCounterpart.run(
        row.date,
        opposite,
        opposite === "income" ? "inkomen" : "variabel",
        row.amount,
        "Transferencia entre cuentas propias",
        COUNTERPART_SOURCE,
        row.transferType ?? null,
        row.id,
        destNorm,
        sourceNorm,
      );
      updateOriginal.run(Number(inserted.lastInsertRowid), destNorm, row.id);
      count++;
    }

    sqlite.prepare("INSERT INTO app_settings (key, value) VALUES (?, ?)").run(ALERT_COUNTERPART_BACKFILL_KEY, new Date().toISOString());
    return count;
  })();
  if (updated > 0) console.log(`[own-money] ${updated} alert transfers linked to their destination account`);
  return updated;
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
  if (!Number.isInteger(input.transactionId) || input.transactionId <= 0 || typeof input.account !== "string") {
    return { error: "invalid" };
  }
  const account = normalizeAccountNumber(input.account);
  if (!account) return { error: "invalid" };
  const [original] = await db.select().from(transactions).where(eq(transactions.id, input.transactionId));
  if (!original) return { error: "notFound" };
  if (await isTransactionMonthClosed(original.id)) return { error: "month_closed" };
  const bankRows = await db.select({ accountNumber: banks.accountNumber }).from(banks);
  if (!bankRows.some((b) => normalizeAccountNumber(b.accountNumber) === account)) return { error: "accountNotFound" };
  const sourceAccount = normalizeAccountNumber(original.account);
  if (sourceAccount === account) return { error: "sameAccount" };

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
        eq(transactions.account, account),
        eq(transactions.direction, opposite),
        ne(transactions.source, COUNTERPART_SOURCE),
        eq(transactions.notTransfer, false),
        isNull(transactions.transferPairId),
        inArray(transactions.source, ["csv_import", "bank"]),
        between(transactions.date, from, to),
      ),
    );
  // A real movement is the other leg only when it points at this source account, or when
  // it is plain uncategorised money nobody has decided about. A categorised refund with
  // the same amount is not a transfer and must keep its category and merchant.
  const existing = candidates
    .filter((c) => {
      if (c.id === original.id || cents(c.amount) !== cents(original.amount)) return false;
      const pointsAtSource = sourceAccount != null && normalizeAccountNumber(c.counterAccount) === sourceAccount;
      const plain = c.categoryId == null && !c.manuallyCategorized;
      return pointsAtSource || plain;
    })
    .sort((a, b) => dayDiff(a.date, original.date) - dayDiff(b.date, original.date) || a.id - b.id)[0];

  const originalType = input.transferType !== undefined ? input.transferType : original.transferType;
  const originalPatch = {
    isManualTransfer: true,
    notTransfer: false,
    counterAccount: account,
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
      account,
      counterAccount: original.account ?? null,
    })
    .returning({ id: transactions.id });
  await db.update(transactions).set({ ...originalPatch, transferPairId: synthetic.id }).where(eq(transactions.id, original.id));
  return { counterpartId: synthetic.id, created: true };
}

/** Removes the generated counterpart of one leg (or deletes the counterpart itself and unlinks its original), leaving real pairs alone. */
export async function removeCounterpartForOriginal(transactionId: number): Promise<boolean> {
  return db.transaction((tx) => {
    const [row] = tx
      .select({ id: transactions.id, source: transactions.source, transferPairId: transactions.transferPairId })
      .from(transactions)
      .where(eq(transactions.id, transactionId))
      .all();
    if (!row) return false;
    if (row.source === COUNTERPART_SOURCE) {
      if (row.transferPairId != null) {
        tx.update(transactions).set({ transferPairId: null }).where(eq(transactions.id, row.transferPairId)).run();
      }
      tx.delete(transactions).where(eq(transactions.id, row.id)).run();
      return true;
    }
    if (!row.transferPairId) return false;
    const [pair] = tx
      .select({ id: transactions.id, source: transactions.source })
      .from(transactions)
      .where(eq(transactions.id, row.transferPairId))
      .all();
    if (pair?.source !== COUNTERPART_SOURCE) return false;
    tx.update(transactions).set({ transferPairId: null }).where(eq(transactions.id, row.id)).run();
    tx.delete(transactions).where(eq(transactions.id, pair.id)).run();
    return true;
  });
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
  account: string | null;
  counterAccount: string | null;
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
      // The counterpart lives on the original's counter account and points back at its account.
      ...(row.counterAccount !== undefined ? { account: row.counterAccount } : {}),
      counterAccount: row.account,
    })
    .where(eq(transactions.id, synthetic.id));
}

/** The generated counterpart an incoming row would be the real leg of, if any. */
async function findSynthetic(input: { date: string; direction: string; amount: number; account: string | null }) {
  if (!input.account) return undefined;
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
  return candidates
    .filter((c) => cents(c.amount) === cents(input.amount))
    .sort((a, b) => dayDiff(a.date, input.date) - dayDiff(b.date, input.date) || a.id - b.id)[0];
}

/**
 * Whether the row is the real leg of a transfer whose generated counterpart is inside a
 * closed month: it cannot replace it, so importing it would count the money twice.
 */
export async function isCounterpartLocked(input: { date: string; direction: string; amount: number; account: string | null }): Promise<boolean> {
  const synthetic = await findSynthetic(input);
  if (!synthetic?.transferPairId || !(await isDateMonthClosed(synthetic.date))) return false;
  const [original] = await db.select().from(transactions).where(eq(transactions.id, synthetic.transferPairId));
  return !!original && original.source !== COUNTERPART_SOURCE && original.isManualTransfer === true && !original.notTransfer;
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
  const synthetic = await findSynthetic(input);
  if (!synthetic?.transferPairId) return false;

  const [original] = await db.select().from(transactions).where(eq(transactions.id, synthetic.transferPairId));
  if (!original || original.source === COUNTERPART_SOURCE || !original.isManualTransfer || original.notTransfer) {
    if (await isDateMonthClosed(synthetic.date)) return false;
    await db.delete(transactions).where(eq(transactions.id, synthetic.id));
    return false;
  }
  // A closed month keeps its generated counterpart: merging would delete a row dated
  // inside it. Skipping keeps the import moving instead of failing the whole batch.
  if (await isDateMonthClosed(synthetic.date)) return false;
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
      manuallyCategorized: true,
      ...(transferType != null ? { transferType } : {}),
    })
    .where(eq(transactions.id, input.id));
  await db.delete(transactions).where(eq(transactions.id, synthetic.id));
  return true;
}
