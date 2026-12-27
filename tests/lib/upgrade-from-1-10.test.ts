// Starting this version on a 1.10.0 database: every debt and account keeps every value,
// the new columns start at what keeps the old behaviour, and later starts change nothing.
import { afterEach, describe, expect, it } from "vitest";
import type { Database } from "better-sqlite3";
import { databaseFrom } from "../helpers/db-1-9";

let household: ReturnType<typeof databaseFrom> | null = null;
afterEach(() => {
  household?.remove();
  household = null;
});

const NEW_COLUMNS = ["first_payment_month", "rate_type", "rate_history", "instalment_type", "term_months", "monthly_charges", "reported_payment", "credit_limit", "statement_day", "payment_due_day", "starting_includes_day", "starting_after_id", "net_worth_excluded", "bank_id", "holder_user_id", "from_movements"];
const rows = (sqlite: Database, table: string) => sqlite.prepare(`SELECT * FROM ${table} ORDER BY id`).all() as Record<string, unknown>[];
const withoutNew = (list: Record<string, unknown>[]) => list.map((row) => Object.fromEntries(Object.entries(row).filter(([k]) => !NEW_COLUMNS.includes(k))));

function fill(sqlite: Database) {
  sqlite.exec(`
    INSERT INTO debts (name, direction, starting_balance, original_amount, minimum_payment, interest_rate, start_month, start_date, balance_date, end_month, color, icon, notes) VALUES
      ('Car loan', 'owe', 71084337.89, 80000000, 2042000, 17.0934567891, '2025-03', '2025-03-05', '2026-12-01', '2030-02', '#ef4444', 'IconCar', 'at the bank'),
      ('No interest', 'owe', 1200000, NULL, 100000, NULL, '2026-01', '2026-01-31', '2026-01-31', NULL, NULL, NULL, NULL),
      ('Lent to Ana', 'owed', 500000, NULL, 0, NULL, '2026-05', '2026-05-10', '2026-05-10', NULL, NULL, NULL, NULL);
    INSERT INTO debt_payments (debt_id, kind, date, amount, note) VALUES (1, 'extra', '2026-12-10', 500000, 'bonus');
    INSERT INTO banks (account_number, display_name, card_type, expiration_date, starting_balance, starting_date, overdraft_limit, include_in_net_worth) VALUES
      ('CUSTOM-1', 'Card with a limit', 'creditcard', '2029-05-31', -350000.5, '2026-11-01', 5000000, 1),
      ('CUSTOM-2', 'Card without', 'creditcard', NULL, NULL, NULL, NULL, 0),
      ('CUSTOM-3', 'Checking', 'debitcard', NULL, 1000, '2026-11-01', 250, 1);
  `);
}

describe("upgrading from 1.10.0", () => {
  it("keeps every value of every debt, payment and account", async () => {
    let before: Record<string, Record<string, unknown>[]> = {};
    household = databaseFrom("1.10.0", (sqlite) => {
      fill(sqlite);
      before = { debts: rows(sqlite, "debts"), debt_payments: rows(sqlite, "debt_payments"), banks: rows(sqlite, "banks") };
    });
    expect(Object.keys(before.debts[0])).not.toContain("instalment_type");
    const sqlite = await household.start();
    for (const table of Object.keys(before)) expect(withoutNew(rows(sqlite, table)), table).toEqual(before[table]);
  });

  it("puts existing debts on the behaviour they had and copies a card's limit", async () => {
    household = databaseFrom("1.10.0", fill);
    const sqlite = await household.start();
    for (const debt of rows(sqlite, "debts")) {
      expect(debt).toMatchObject({ first_payment_month: null, rate_type: "fixed", rate_history: null, instalment_type: "fixed", term_months: null, monthly_charges: 0, reported_payment: null });
    }
    expect(rows(sqlite, "banks").map((b) => [b.overdraft_limit, b.credit_limit, b.statement_day, b.payment_due_day])).toEqual([
      [5000000, 5000000, null, null],
      [null, null, null, null],
      [250, null, null, null],
    ]);
  });

  it("copies the limit once: a later start leaves a cleared one cleared", async () => {
    household = databaseFrom("1.10.0", fill);
    (await household.start()).exec("UPDATE banks SET credit_limit = NULL WHERE id = 1");
    expect(rows(await household.start(), "banks")[0]).toMatchObject({ credit_limit: null, overdraft_limit: 5000000 });
  });
});
