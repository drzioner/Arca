// The database-side lock of a closed financial month. Pure SQLite: it runs from
// createSchema (fresh databases), the runtime auto-migrate on every boot (existing
// databases) and the tests. Nothing here imports the app's database module, so the
// boot path can load it without a cycle.
import type Database from "better-sqlite3";

/** Error text SQLite raises from the month lock triggers. */
export const MONTH_CLOSED_ERROR = "month_closed";

export const MONTH_TABLES_SQL = `
  CREATE TABLE IF NOT EXISTS month_closures (
    month       TEXT    PRIMARY KEY,
    period_from TEXT    NOT NULL,
    period_to   TEXT    NOT NULL,
    closed_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
    closed_at   TEXT    NOT NULL DEFAULT (datetime('now')),
    snapshot    TEXT
  );
  CREATE TABLE IF NOT EXISTS account_reconciliations (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    bank_id      INTEGER NOT NULL REFERENCES banks(id) ON DELETE CASCADE,
    date         TEXT    NOT NULL,
    bank_balance REAL    NOT NULL,
    app_balance  REAL,
    user_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at   TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_account_reconciliations_bank_date
    ON account_reconciliations(bank_id, date, id);
`;

/**
 * No write path may bypass a closed month. A closed month stores its real date range
 * (financial months need not start on the 1st), so the triggers compare plain dates:
 *   - transactions: INSERT and DELETE are refused inside any closed range; UPDATE is
 *     refused only when date, amount, direction, account, category really changes, or
 *     when the row moves into or out of a closed range. Notes, merchant, recurring link,
 *     pairing, alerts and derived months stay writable.
 *   - transaction_splits: INSERT and DELETE of a split whose transaction is in a closed
 *     range are refused; UPDATE is refused only when transaction_id, amount or
 *     category_id really changes, or when the split moves into or out of a closed range.
 *     Non-financial annotations (such as spend_tag_id) stay writable.
 * RAISE(ABORT) makes SQLite report the message `month_closed`, which the API maps to 409.
 */
export const MONTH_TRIGGERS_SQL = `
  CREATE TRIGGER IF NOT EXISTS transactions_month_closed_insert
  BEFORE INSERT ON transactions
  WHEN EXISTS (
    SELECT 1 FROM month_closures
     WHERE NEW.date >= period_from AND NEW.date <= period_to
  )
  BEGIN
    SELECT RAISE(ABORT, 'month_closed');
  END;

  CREATE TRIGGER IF NOT EXISTS transactions_month_closed_delete
  BEFORE DELETE ON transactions
  WHEN EXISTS (
    SELECT 1 FROM month_closures
     WHERE OLD.date >= period_from AND OLD.date <= period_to
  )
  BEGIN
    SELECT RAISE(ABORT, 'month_closed');
  END;

  CREATE TRIGGER IF NOT EXISTS transactions_month_closed_update
  BEFORE UPDATE ON transactions
  WHEN (
    EXISTS (SELECT 1 FROM month_closures WHERE OLD.date >= period_from AND OLD.date <= period_to)
    OR EXISTS (SELECT 1 FROM month_closures WHERE NEW.date >= period_from AND NEW.date <= period_to)
  ) AND (
    OLD.date IS NOT NEW.date
    OR OLD.amount IS NOT NEW.amount
    OR OLD.direction IS NOT NEW.direction
    OR OLD.account IS NOT NEW.account
    OR OLD.category_id IS NOT NEW.category_id
  )
  BEGIN
    SELECT RAISE(ABORT, 'month_closed');
  END;

  CREATE TRIGGER IF NOT EXISTS transaction_splits_month_closed_insert
  BEFORE INSERT ON transaction_splits
  WHEN EXISTS (
    SELECT 1 FROM transactions t
      JOIN month_closures c ON t.date >= c.period_from AND t.date <= c.period_to
     WHERE t.id = NEW.transaction_id
  )
  BEGIN
    SELECT RAISE(ABORT, 'month_closed');
  END;

  CREATE TRIGGER IF NOT EXISTS transaction_splits_month_closed_delete
  BEFORE DELETE ON transaction_splits
  WHEN EXISTS (
    SELECT 1 FROM transactions t
      JOIN month_closures c ON t.date >= c.period_from AND t.date <= c.period_to
     WHERE t.id = OLD.transaction_id
  )
  BEGIN
    SELECT RAISE(ABORT, 'month_closed');
  END;

  CREATE TRIGGER IF NOT EXISTS transaction_splits_month_closed_update
  BEFORE UPDATE ON transaction_splits
  WHEN EXISTS (
    SELECT 1 FROM transactions t
      JOIN month_closures c ON t.date >= c.period_from AND t.date <= c.period_to
     WHERE t.id = OLD.transaction_id OR t.id = NEW.transaction_id
  ) AND (
    OLD.transaction_id IS NOT NEW.transaction_id
    OR OLD.amount IS NOT NEW.amount
    OR OLD.category_id IS NOT NEW.category_id
  )
  BEGIN
    SELECT RAISE(ABORT, 'month_closed');
  END;
`;

/** Creates the closure and reconciliation tables and the lock triggers, idempotently. */
export function ensureMonthLock(sqlite: Database.Database): void {
  sqlite.exec(MONTH_TABLES_SQL);
  // Dropped first so a changed or broken definition (a table rebuild leaves triggers
  // pointing at a dropped table) is replaced, in one transaction.
  // Invariant: never INSERT OR REPLACE / ON CONFLICT REPLACE on transactions or their
  // splits — SQLite replaces the row without firing the delete trigger.
  const names = [...MONTH_TRIGGERS_SQL.matchAll(/CREATE TRIGGER IF NOT EXISTS (\w+)/g)].map((m) => m[1]);
  sqlite.transaction(() => {
    for (const name of names) sqlite.exec(`DROP TRIGGER IF EXISTS ${name}`);
    sqlite.exec(MONTH_TRIGGERS_SQL);
  })();
}
