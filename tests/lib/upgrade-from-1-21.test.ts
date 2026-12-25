// Starting this release on the database 1.21.0 (commit 36adfe6) left behind on a
// deployed install: booting must add the payslip income columns before the new unique
// index is created, keep every saved payslip, and stay a no-op on the second boot.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Database } from "better-sqlite3";
import { databaseFrom } from "../helpers/db-1-9";

vi.setConfig({ testTimeout: 30_000 });

let current: ReturnType<typeof databaseFrom> | null = null;
afterEach(() => {
  current?.remove();
  current = null;
  vi.unstubAllEnvs();
});

const columns = (sqlite: Database, table: string) =>
  (sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
const indexes = (sqlite: Database, table: string) =>
  (sqlite.prepare(`PRAGMA index_list(${table})`).all() as { name: string; unique: number }[])
    .map(({ name, unique }) => ({ name, unique }))
    .sort((a, b) => a.name.localeCompare(b.name));

function seedDeployedPayslips(sqlite: Database) {
  const userId = Number(
    sqlite.prepare("INSERT INTO users (email, name, password_hash, is_admin) VALUES (?, ?, ?, 0)").run("ana@example.test", "Ana Ejemplo", "x").lastInsertRowid,
  );
  const payslipId = Number(
    sqlite
      .prepare(
        `INSERT INTO payslips (user_id, period_from, period_to, employer, total_earned, total_deducted, net_paid, source, file_name, shared)
         VALUES (?, '2026-10-01', '2026-10-31', 'Empresa Ejemplo S.A.S.', 4900000, 1326000, 3574000, 'pdf', 'octubre.pdf', 0)`,
      )
      .run(userId).lastInsertRowid,
  );
  sqlite
    .prepare("INSERT INTO payslip_lines (payslip_id, position, name, quantity, unit_value, earned, deducted) VALUES (?, 0, 'Sueldo', 30, 150000, 4500000, NULL)")
    .run(payslipId);
  return { userId, payslipId };
}

describe("upgrading from the deployed 1.21.0 database", () => {
  it("adds the payslip columns before the new index and boots twice", async () => {
    let ids: { userId: number; payslipId: number } | null = null;
    current = databaseFrom("1.21.0", (sqlite) => {
      ids = seedDeployedPayslips(sqlite);
    });

    const first = await current.start();
    expect(columns(first, "payslips")).toEqual(expect.arrayContaining(["document_type", "pay_date", "income_transaction_id", "income_created"]));
    expect(indexes(first, "payslips")).toEqual([
      { name: "idx_payslips_user", unique: 0 },
      { name: "payslips_user_period_type_unique", unique: 1 },
    ]);
    expect(columns(first, "payslip_files")).toEqual(expect.arrayContaining(["payslip_id", "filename", "original_name", "mime_type", "size"]));
    expect(first.prepare("SELECT id, user_id, document_type, pay_date, income_transaction_id, income_created, net_paid FROM payslips").all()).toEqual([
      { id: ids!.payslipId, user_id: ids!.userId, document_type: "salary", pay_date: null, income_transaction_id: null, income_created: 0, net_paid: 3574000 },
    ]);
    expect(first.prepare("SELECT name, earned FROM payslip_lines").all()).toEqual([{ name: "Sueldo", earned: 4500000 }]);
    // The same period and type stays protected, a prima of the same period coexists.
    expect(() =>
      first
        .prepare("INSERT INTO payslips (user_id, period_from, period_to, employer, net_paid, document_type) VALUES (?, '2026-10-01', '2026-10-31', 'Otra', 1, 'salary')")
        .run(ids!.userId),
    ).toThrow(/UNIQUE/);
    first
      .prepare("INSERT INTO payslips (user_id, period_from, period_to, employer, net_paid, document_type) VALUES (?, '2026-10-01', '2026-10-31', 'Empresa Ejemplo S.A.S.', 1800000, 'prima')")
      .run(ids!.userId);

    // The second boot changes nothing and does not fail.
    const firstColumns = columns(first, "payslips");
    const firstIndexes = indexes(first, "payslips");
    const second = await current.start();
    expect(columns(second, "payslips")).toEqual(firstColumns);
    expect(indexes(second, "payslips")).toEqual(firstIndexes);
    expect(second.prepare("SELECT COUNT(*) AS n FROM payslips").get()).toEqual({ n: 2 });
  });
});
