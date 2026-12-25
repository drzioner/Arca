// Renaming a bank account's number must move every movement and other record keyed
// by that number in the same transaction, refuse with a clear message when a closed
// month forbids it, and never use INSERT OR REPLACE on transactions.
import fs from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import type Database from "better-sqlite3";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";
import { getBankBalance } from "@/lib/account-balances";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth", () => ({ requireAuth: async () => null }));

let db: typeof import("@/db").db;
let s: typeof import("@/db/schema");
let sqlite: Database.Database;
let userId = 0;

const OLD_NUM = "DEMO-OLD-001";
const OTHER_NUM = "DEMO-OTHER-002";

const patchBank = (body: unknown) =>
  new NextRequest("http://arca.test/api/banks", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

beforeAll(async () => {
  migrateTestDb();
  const database = await import("@/db");
  db = database.db;
  sqlite = (db as unknown as { $client: Database.Database }).$client;
  s = await import("@/db/schema");
});

afterAll(() => {
  removeTestDb();
});

beforeEach(async () => {
  sqlite.exec("DROP TRIGGER IF EXISTS test_abort_statement_file_update");
  sqlite.prepare("DELETE FROM month_closures").run();
  await clearFixtures();
  sqlite.prepare("DELETE FROM statement_files").run();
  sqlite.prepare("DELETE FROM users").run();
  const [user] = await db.insert(s.users).values({ email: "rename@example.test", name: "Tester", passwordHash: "x" }).returning();
  userId = user.id;
});

async function seedAccounts() {
  const [bankA, bankB] = await db
    .insert(s.banks)
    .values([
      { accountNumber: OLD_NUM, displayName: "Ahorros Demo", cardType: "savings", startingBalance: 1000, startingDate: "2026-12-01" },
      { accountNumber: OTHER_NUM, displayName: "Billetera Demo", cardType: "debitcard", startingBalance: 500, startingDate: "2026-12-01" },
    ])
    .returning();
  return { bankA, bankB };
}

describe("bank account number rename", () => {
  it("moves transactions, counter accounts, and statement files atomically and preserves balances and row ids", async () => {
    const { bankA } = await seedAccounts();
    const [expense, transferOut, transferIn] = await db
      .insert(s.transactions)
      .values([
        { date: "2026-12-05", direction: "expense", type: "variabel", amount: 200, description: "Compra demo", account: OLD_NUM },
        { date: "2026-12-06", direction: "expense", type: "variabel", amount: 100, description: "Envio propio", account: OLD_NUM, counterAccount: OTHER_NUM, isManualTransfer: true },
        { date: "2026-12-06", direction: "income", type: "inkomen", amount: 100, description: "Recibo propio", account: OTHER_NUM, counterAccount: OLD_NUM, isManualTransfer: true },
      ])
      .returning();
    const [fileLinked, fileByAccount] = await db
      .insert(s.statementFiles)
      .values([
        { userId, bankId: bankA.id, account: OLD_NUM, filename: "f1.csv", originalName: "extracto-1.csv", mimeType: "text/csv", size: 100, sha256: "sha-rename-1" },
        { userId, bankId: null, account: OLD_NUM, filename: "f2.csv", originalName: "extracto-2.csv", mimeType: "text/csv", size: 120, sha256: "sha-rename-2" },
      ])
      .returning();

    expect(await getBankBalance(bankA.id)).toBe(700);

    const { PATCH } = await import("@/app/api/banks/route");
    const res = await PATCH(patchBank({ id: bankA.id, accountNumber: " demo-new-999 " }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: bankA.id, accountNumber: "DEMO-NEW-999" });

    // Balance stays intact — movements were moved, not orphaned.
    expect(await getBankBalance(bankA.id)).toBe(700);

    // Movements keep their original ids (updated in place, never replaced).
    const txs = await db.select().from(s.transactions).orderBy(s.transactions.id);
    expect(txs.map((t) => ({ id: t.id, account: t.account, counterAccount: t.counterAccount }))).toEqual([
      { id: expense.id, account: "DEMO-NEW-999", counterAccount: null },
      { id: transferOut.id, account: "DEMO-NEW-999", counterAccount: OTHER_NUM },
      { id: transferIn.id, account: OTHER_NUM, counterAccount: "DEMO-NEW-999" },
    ]);

    // Statement files keyed by the old account number moved too.
    const files = await db.select().from(s.statementFiles).orderBy(s.statementFiles.id);
    expect(files.map((f) => ({ id: f.id, account: f.account }))).toEqual([
      { id: fileLinked.id, account: "DEMO-NEW-999" },
      { id: fileByAccount.id, account: "DEMO-NEW-999" },
    ]);
  });

  it("refuses to rename when movements exist in a closed month, leaving every table untouched", async () => {
    const { bankA } = await seedAccounts();
    const [closedTx, openTx, counterTx] = await db
      .insert(s.transactions)
      .values([
        { date: "2026-11-15", direction: "expense", type: "variabel", amount: 50, description: "Noviembre", account: OLD_NUM },
        { date: "2026-12-05", direction: "expense", type: "variabel", amount: 80, description: "Diciembre", account: OLD_NUM },
        { date: "2026-12-05", direction: "income", type: "inkomen", amount: 80, description: "Contra", account: OTHER_NUM, counterAccount: OLD_NUM },
      ])
      .returning();
    const [file] = await db
      .insert(s.statementFiles)
      .values({ userId, bankId: bankA.id, account: OLD_NUM, filename: "nov.csv", originalName: "nov.csv", mimeType: "text/csv", size: 50, sha256: "sha-closed-1" })
      .returning();

    sqlite
      .prepare("INSERT INTO month_closures (month, period_from, period_to, closed_by) VALUES ('2026-11', '2026-11-01', '2026-11-30', ?)")
      .run(userId);

    const { PATCH } = await import("@/app/api/banks/route");
    const res = await PATCH(patchBank({ id: bankA.id, accountNumber: "DEMO-NEW-999" }));
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string; months?: string[]; message?: string };
    expect(body.error).toBe("month_closed");
    expect(body.months).toEqual(["2026-11"]);
    expect(body.message).toMatch(/2026-11/);

    // Every table remains unchanged.
    const [bankAfter] = await db.select().from(s.banks).where(eq(s.banks.id, bankA.id));
    expect(bankAfter.accountNumber).toBe(OLD_NUM);
    const txs = await db.select().from(s.transactions).orderBy(s.transactions.id);
    expect(txs.map((t) => ({ id: t.id, account: t.account, counterAccount: t.counterAccount }))).toEqual([
      { id: closedTx.id, account: OLD_NUM, counterAccount: null },
      { id: openTx.id, account: OLD_NUM, counterAccount: null },
      { id: counterTx.id, account: OTHER_NUM, counterAccount: OLD_NUM },
    ]);
    const [fileAfter] = await db.select().from(s.statementFiles).where(eq(s.statementFiles.id, file.id));
    expect(fileAfter.account).toBe(OLD_NUM);
  });

  it("rolls back the bank and transactions if a later write in the rename fails", async () => {
    const { bankA } = await seedAccounts();
    await db.insert(s.transactions).values([
      { date: "2026-12-05", direction: "expense", type: "variabel", amount: 75, description: "Compra", account: OLD_NUM },
      { date: "2026-12-05", direction: "income", type: "inkomen", amount: 75, description: "Contra", account: OTHER_NUM, counterAccount: OLD_NUM },
    ]);
    await db
      .insert(s.statementFiles)
      .values({ userId, bankId: bankA.id, account: OLD_NUM, filename: "f.csv", originalName: "f.csv", mimeType: "text/csv", size: 50, sha256: "sha-abort-1" });

    sqlite.exec(`
      CREATE TRIGGER test_abort_statement_file_update
      BEFORE UPDATE ON statement_files
      BEGIN
        SELECT RAISE(ABORT, 'simulated_rename_failure');
      END;
    `);

    const { PATCH } = await import("@/app/api/banks/route");
    await expect(PATCH(patchBank({ id: bankA.id, accountNumber: "DEMO-NEW-999" }))).rejects.toThrow(/simulated_rename_failure/);

    const [bankAfter] = await db.select().from(s.banks).where(eq(s.banks.id, bankA.id));
    expect(bankAfter.accountNumber).toBe(OLD_NUM);
    const txs = await db.select().from(s.transactions).orderBy(s.transactions.id);
    expect(txs[0].account).toBe(OLD_NUM);
    expect(txs[1].counterAccount).toBe(OLD_NUM);
  });

  it("refuses duplicate or empty account numbers and missing accounts", async () => {
    const { bankA } = await seedAccounts();
    const { PATCH } = await import("@/app/api/banks/route");

    const duplicate = await PATCH(patchBank({ id: bankA.id, accountNumber: OTHER_NUM }));
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toMatchObject({ error: "account_number_taken" });

    const blank = await PATCH(patchBank({ id: bankA.id, accountNumber: "   " }));
    expect(blank.status).toBe(400);
    expect(await blank.json()).toMatchObject({ error: "invalid_account_number" });

    const missing = await PATCH(patchBank({ id: 999_999, displayName: "Nope" }));
    expect(missing.status).toBe(404);
  });

  it("never uses INSERT OR REPLACE on transactions", () => {
    const routeSource = fs.readFileSync("src/app/api/banks/route.ts", "utf8");
    expect(routeSource).not.toMatch(/INSERT\s+OR\s+REPLACE|ON\s+CONFLICT\s+REPLACE/i);
  });
});
