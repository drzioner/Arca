// Upgrading a deployed database that already carries a closed month: the lock triggers
// are created after the startup migrations/backfills, booting twice is a no-op, and the
// closed month stays locked on the second boot too.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Database } from "better-sqlite3";
import { databaseFrom } from "../helpers/db-1-9";

vi.setConfig({ testTimeout: 30_000 });

let current: ReturnType<typeof databaseFrom> | null = null;
afterEach(() => {
  current?.remove();
  current = null;
});

const TRIGGERS = [
  "transactions_month_closed_insert",
  "transactions_month_closed_delete",
  "transactions_month_closed_update",
  "transaction_splits_month_closed_insert",
  "transaction_splits_month_closed_delete",
  "transaction_splits_month_closed_update",
];

const triggerNames = (sqlite: Database) =>
  (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name").all() as { name: string }[])
    .map((r) => r.name)
    .filter((name) => TRIGGERS.includes(name))
    .sort();

function fillClosedMonth(sqlite: Database) {
  const userId = Number(
    sqlite.prepare("INSERT INTO users (email, name, password_hash, is_admin) VALUES (?, ?, ?, 0)").run("closed@example.test", "Closed Month", "x").lastInsertRowid,
  );
  sqlite
    .prepare(
      `INSERT INTO transactions (date, direction, type, amount, description, category_id, source, account, budget_type_override)
       VALUES ('2026-11-10', 'expense', 'variabel', 120, 'COMPRA EJEMPLO', NULL, 'csv_import', 'A1', 'inkomen')`,
    )
    .run();
  sqlite
    .prepare(
      `INSERT INTO transactions (date, direction, type, amount, description, category_id, source, account)
       VALUES ('2026-12-05', 'expense', 'variabel', 80, 'OTRA COMPRA', NULL, 'csv_import', 'A1')`,
    )
    .run();
  // The closure table may already be present in a database upgraded from a build that
  // had the table but not the triggers; the boot must still create them.
  sqlite.exec(`
    CREATE TABLE month_closures (
      month       TEXT    PRIMARY KEY,
      period_from TEXT    NOT NULL,
      period_to   TEXT    NOT NULL,
      closed_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
      closed_at   TEXT    NOT NULL DEFAULT (datetime('now')),
      snapshot    TEXT
    );
  `);
  sqlite
    .prepare("INSERT INTO month_closures (month, period_from, period_to, closed_by, snapshot) VALUES ('2026-11', '2026-11-01', '2026-11-30', ?, NULL)")
    .run(userId);
  return { userId };
}

describe("upgrading a database with a closed month", () => {
  it("installs the triggers after the old-row backfills and boots twice with the month still locked", async () => {
    let ids: { userId: number } | null = null;
    current = databaseFrom("1.21.0", (sqlite) => {
      ids = fillClosedMonth(sqlite);
    });

    const first = await current.start();
    expect(triggerNames(first)).toEqual([...TRIGGERS].sort());
    expect(first.prepare("SELECT month, period_from, period_to, closed_by FROM month_closures").all()).toEqual([
      { month: "2026-11", period_from: "2026-11-01", period_to: "2026-11-30", closed_by: ids!.userId },
    ]);
    // The old-row backfill ran before the triggers existed: the closed row kept its data.
    expect(first.prepare("SELECT date, amount, budget_type_override FROM transactions ORDER BY id").all()).toEqual([
      { date: "2026-11-10", amount: 120, budget_type_override: null },
      { date: "2026-12-05", amount: 80, budget_type_override: null },
    ]);
    expect(() =>
      first
        .prepare("INSERT INTO transactions (date, direction, type, amount, description) VALUES ('2026-11-20', 'expense', 'variabel', 1, 'NUEVO')")
        .run(),
    ).toThrow(/month_closed/);
    // An open month still accepts writes.
    first
      .prepare("INSERT INTO transactions (date, direction, type, amount, description) VALUES ('2026-12-20', 'expense', 'variabel', 1, 'NUEVO')")
      .run();

    // Second boot: all startup migrations run again with the triggers already present.
    const second = await current.start();
    expect(triggerNames(second)).toEqual([...TRIGGERS].sort());
    expect(second.prepare("SELECT COUNT(*) AS n FROM transactions").get()).toEqual({ n: 3 });
    expect(second.prepare("SELECT COUNT(*) AS n FROM month_closures").get()).toEqual({ n: 1 });
    expect(() =>
      second.prepare("DELETE FROM transactions WHERE date = '2026-11-10'").run(),
    ).toThrow(/month_closed/);
    expect(() =>
      second.prepare("UPDATE transactions SET amount = 999 WHERE date = '2026-11-10'").run(),
    ).toThrow(/month_closed/);
    expect(() =>
      second.prepare("UPDATE transactions SET notes = 'permitido' WHERE date = '2026-11-10'").run(),
    ).not.toThrow();
  });
});
