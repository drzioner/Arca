// 1.25.0: the optional holder of a bank account (one household member, or NULL for a
// joint account). Additive and idempotent on a database shaped like the current schema,
// preserving rows and the closed-month triggers; the fresh schema has the column too.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import BetterSqlite from "better-sqlite3";
import { addBankHolderColumn } from "@/db/create-schema";
import { ensureMonthLock } from "@/lib/month-lock-sql";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

describe("bank holder migration on an existing current-schema database", () => {
  it("adds holder_user_id once, keeps rows and leaves the closed-month triggers working", () => {
    const sqlite = new BetterSqlite(":memory:");
    sqlite.pragma("foreign_keys = ON");
    sqlite.exec(`
      CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        email TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        is_admin INTEGER NOT NULL DEFAULT 0,
        onboarding_complete INTEGER NOT NULL DEFAULT 1,
        created_at TEXT DEFAULT (datetime('now'))
      );
      CREATE TABLE banks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_number TEXT UNIQUE,
        display_name TEXT,
        icon TEXT,
        color TEXT,
        card_type TEXT,
        expiration_date TEXT,
        starting_balance REAL,
        starting_date TEXT,
        starting_includes_day INTEGER,
        starting_after_id INTEGER,
        transfer_kind TEXT,
        match_names TEXT,
        include_in_net_worth INTEGER NOT NULL DEFAULT 0,
        net_worth_excluded INTEGER NOT NULL DEFAULT 0,
        overdraft_limit REAL,
        credit_limit REAL,
        statement_day INTEGER,
        payment_due_day INTEGER,
        created_at TEXT DEFAULT (datetime('now'))
      );
      CREATE TABLE transactions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        date TEXT NOT NULL,
        direction TEXT NOT NULL,
        type TEXT NOT NULL,
        amount REAL NOT NULL,
        description TEXT NOT NULL,
        account TEXT,
        category_id INTEGER
      );
      CREATE TABLE transaction_splits (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        transaction_id INTEGER NOT NULL,
        amount REAL NOT NULL,
        category_id INTEGER
      );
    `);
    ensureMonthLock(sqlite);
    const userId = Number(
      sqlite.prepare("INSERT INTO users (email, name, password_hash) VALUES (?, ?, ?)").run("ana@example.test", "Ana Ejemplo", "x").lastInsertRowid,
    );
    sqlite
      .prepare("INSERT INTO banks (account_number, display_name, card_type) VALUES (?, ?, ?)")
      .run("A1", "Ahorros", "savings");
    sqlite
      .prepare("INSERT INTO month_closures (month, period_from, period_to, closed_by) VALUES (?, ?, ?, ?)")
      .run("2026-11", "2026-11-01", "2026-11-30", userId);

    const columns = () => (sqlite.prepare("PRAGMA table_info(banks)").all() as { name: string }[]).map((c) => c.name);
    expect(columns()).not.toContain("holder_user_id");

    addBankHolderColumn(sqlite);
    addBankHolderColumn(sqlite); // idempotent
    expect(columns()).toContain("holder_user_id");

    // Existing rows survive with the new column NULL (a joint account).
    expect(sqlite.prepare("SELECT account_number, display_name, holder_user_id FROM banks").all()).toEqual([
      { account_number: "A1", display_name: "Ahorros", holder_user_id: null },
    ]);

    // A holder can be assigned; deleting that user clears the holder instead of the bank.
    sqlite.prepare("UPDATE banks SET holder_user_id = ? WHERE account_number = ?").run(userId, "A1");
    expect(sqlite.prepare("SELECT holder_user_id FROM banks WHERE account_number = 'A1'").get()).toEqual({ holder_user_id: userId });
    sqlite.prepare("DELETE FROM users WHERE id = ?").run(userId);
    expect(sqlite.prepare("SELECT holder_user_id FROM banks WHERE account_number = 'A1'").get()).toEqual({ holder_user_id: null });

    // The closed-month triggers installed before the ALTER still refuse writes inside
    // the closed range and allow writes outside it.
    expect(() =>
      sqlite.prepare("INSERT INTO transactions (date, direction, type, amount, description) VALUES ('2026-11-15', 'expense', 'variabel', 10, 'Cerrado')").run(),
    ).toThrow(/month_closed/);
    expect(() =>
      sqlite.prepare("INSERT INTO transactions (date, direction, type, amount, description) VALUES ('2026-12-15', 'expense', 'variabel', 10, 'Abierto')").run(),
    ).not.toThrow();
    sqlite.close();
  });
});

describe("fresh database", () => {
  beforeAll(() => migrateTestDb());
  afterAll(() => removeTestDb());

  it("creates banks with the optional holder column and stores one or none", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const columns = (db as unknown as { $client: BetterSqlite.Database }).$client
      .prepare("PRAGMA table_info(banks)")
      .all() as { name: string }[];
    expect(columns.map((c) => c.name)).toContain("holder_user_id");

    await clearFixtures();
    const [user] = await db.insert(s.users).values({ email: "holder@example.test", name: "Titular Ejemplo", passwordHash: "x" }).returning();
    const [owned, joint] = await db
      .insert(s.banks)
      .values([
        { accountNumber: "H1", displayName: "Personal", holderUserId: user.id },
        { accountNumber: "H2", displayName: "Conjunta" },
      ])
      .returning();
    expect(owned.holderUserId).toBe(user.id);
    expect(joint.holderUserId).toBeNull();
  });
});
