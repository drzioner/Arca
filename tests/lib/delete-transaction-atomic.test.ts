// Deleting a movement must be atomic (all or nothing): goal balance adjustments,
// generated manual counterparts, transfer pair links, splits/links and month-close
// triggers all succeed or roll back together in one database transaction.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import type Database from "better-sqlite3";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";
import { COUNTERPART_SOURCE } from "@/lib/manual-transfer-counterpart";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth", () => ({
  requireAuth: async () => null,
  getCurrentUser: async () => ({ id: userId, name: "Tester" }),
}));

let db: typeof import("@/db").db;
let s: typeof import("@/db/schema");
let sqlite: Database.Database;
let userId = 0;

const SAVINGS = "DEMO-SAVINGS-01";
const WALLET = "DEMO-WALLET-02";

const deleteReq = (body: unknown) =>
  new NextRequest("http://arca.test/api/transactions", {
    method: "DELETE",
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
  sqlite.exec("DROP TRIGGER IF EXISTS test_abort_goal_update");
  sqlite.prepare("DELETE FROM month_closures").run();
  await clearFixtures();
  sqlite.prepare("DELETE FROM payslips").run();
  sqlite.prepare("DELETE FROM users").run();
  const [user] = await db.insert(s.users).values({ email: "atomic-del@example.test", name: "Tester", passwordHash: "x" }).returning();
  userId = user.id;
  await db.insert(s.banks).values([
    { accountNumber: SAVINGS, displayName: "Ahorros Demo", cardType: "savings", startingBalance: 1000, startingDate: "2026-01-01" },
    { accountNumber: WALLET, displayName: "Billetera Demo", cardType: "debitcard", startingBalance: 500, startingDate: "2026-01-01" },
  ]);
});

function closeNovember() {
  sqlite
    .prepare("INSERT INTO month_closures (month, period_from, period_to, closed_by) VALUES ('2026-11', '2026-11-01', '2026-11-30', ?)")
    .run(userId);
}

describe("atomic movement deletion", () => {
  it("rolls back counterpart, pair links, and goal balance when a mid-delete failure occurs", async () => {
    const [goal] = await db
      .insert(s.goals)
      .values({ goalType: "savings", name: "Fondo Demo", targetAmount: 2000, currentAmount: 500 })
      .returning();
    const [cat] = await db.insert(s.categories).values({ name: "Otros", group: "" }).returning();

    const [original] = await db
      .insert(s.transactions)
      .values({
        date: "2026-12-05",
        direction: "expense",
        type: "variabel",
        amount: 150,
        description: "Aporte demo",
        account: SAVINGS,
        counterAccount: WALLET,
        goalId: goal.id,
        isManualTransfer: true,
      })
      .returning();
    const [counterpart] = await db
      .insert(s.transactions)
      .values({
        date: "2026-12-05",
        direction: "income",
        type: "inkomen",
        amount: 150,
        description: "Transferencia entre cuentas propias",
        account: WALLET,
        counterAccount: SAVINGS,
        source: COUNTERPART_SOURCE,
        isManualTransfer: true,
        transferPairId: original.id,
      })
      .returning();
    await db.update(s.transactions).set({ transferPairId: counterpart.id }).where(eq(s.transactions.id, original.id));
    await db.insert(s.transactionSplits).values([
      { transactionId: original.id, amount: 100, categoryId: cat.id, position: 0 },
      { transactionId: original.id, amount: 50, categoryId: cat.id, position: 1 },
    ]);

    // Abort when updating goals to prove every earlier write rolls back together.
    sqlite.exec(`
      CREATE TRIGGER test_abort_goal_update
      BEFORE UPDATE ON goals
      BEGIN
        SELECT RAISE(ABORT, 'simulated_goal_failure');
      END;
    `);

    const { DELETE } = await import("@/app/api/transactions/route");
    await expect(DELETE(deleteReq({ id: original.id }))).rejects.toThrow(/simulated_goal_failure/);

    // Nothing was partially deleted or altered.
    const remainingTx = await db.select().from(s.transactions).orderBy(s.transactions.id);
    expect(remainingTx.map((r) => r.id)).toEqual([original.id, counterpart.id]);
    expect(remainingTx[0].transferPairId).toBe(counterpart.id);
    expect(remainingTx[1].transferPairId).toBe(original.id);
    expect(await db.select().from(s.transactionSplits)).toHaveLength(2);
    const [goalAfterFail] = await db.select().from(s.goals).where(eq(s.goals.id, goal.id));
    expect(goalAfterFail.currentAmount).toBe(500);

    // Once the failure is gone, deleting removes both legs, splits, and reverses the goal.
    sqlite.exec("DROP TRIGGER test_abort_goal_update");
    const ok = await DELETE(deleteReq({ id: original.id }));
    expect(ok.status).toBe(200);
    expect(await db.select().from(s.transactions)).toHaveLength(0);
    expect(await db.select().from(s.transactionSplits)).toHaveLength(0);
    const [goalAfterDelete] = await db.select().from(s.goals).where(eq(s.goals.id, goal.id));
    expect(goalAfterDelete.currentAmount).toBe(350);
  });

  it("rolls back a bulk delete when a linked manual counterpart is inside a closed month", async () => {
    const [goal] = await db
      .insert(s.goals)
      .values({ goalType: "savings", name: "Reserva Demo", targetAmount: 5000, currentAmount: 1000 })
      .returning();

    // Pair 1: open movement + open generated counterpart + goal contribution.
    const [open1] = await db
      .insert(s.transactions)
      .values({ date: "2026-12-03", direction: "expense", type: "variabel", amount: 200, description: "Movimiento 1", account: SAVINGS, goalId: goal.id, isManualTransfer: true })
      .returning();
    const [openCp1] = await db
      .insert(s.transactions)
      .values({ date: "2026-12-03", direction: "income", type: "inkomen", amount: 200, description: "Contrapartida 1", account: WALLET, source: COUNTERPART_SOURCE, isManualTransfer: true, transferPairId: open1.id })
      .returning();
    await db.update(s.transactions).set({ transferPairId: openCp1.id }).where(eq(s.transactions.id, open1.id));

    // Pair 2: real paired movements (not a generated counterpart).
    const [realA] = await db
      .insert(s.transactions)
      .values({ date: "2026-12-04", direction: "expense", type: "variabel", amount: 80, description: "Transfer A", account: SAVINGS, source: "csv_import" })
      .returning();
    const [realB] = await db
      .insert(s.transactions)
      .values({ date: "2026-12-04", direction: "income", type: "inkomen", amount: 80, description: "Transfer B", account: WALLET, source: "csv_import", transferPairId: realA.id })
      .returning();
    await db.update(s.transactions).set({ transferPairId: realB.id }).where(eq(s.transactions.id, realA.id));

    // Pair 3: open movement whose generated counterpart sits in closed November.
    const [openWithLockedCp] = await db
      .insert(s.transactions)
      .values({ date: "2026-12-01", direction: "expense", type: "variabel", amount: 300, description: "Cruce mes", account: SAVINGS, goalId: goal.id, isManualTransfer: true })
      .returning();
    const [lockedCp] = await db
      .insert(s.transactions)
      .values({ date: "2026-11-30", direction: "income", type: "inkomen", amount: 300, description: "Contrapartida cerrada", account: WALLET, source: COUNTERPART_SOURCE, isManualTransfer: true, transferPairId: openWithLockedCp.id })
      .returning();
    await db.update(s.transactions).set({ transferPairId: lockedCp.id }).where(eq(s.transactions.id, openWithLockedCp.id));

    closeNovember();

    const { DELETE } = await import("@/app/api/transactions/route");
    const res = await DELETE(deleteReq({ ids: [open1.id, realA.id, openWithLockedCp.id] }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "month_closed" });

    // Every single row, link, counterpart, and goal balance survived untouched.
    const rows = await db.select().from(s.transactions).orderBy(s.transactions.id);
    expect(rows.map((r) => r.id)).toEqual([open1.id, openCp1.id, realA.id, realB.id, openWithLockedCp.id, lockedCp.id]);
    expect(rows.find((r) => r.id === realB.id)?.transferPairId).toBe(realA.id);
    const [goalAfter] = await db.select().from(s.goals).where(eq(s.goals.id, goal.id));
    expect(goalAfter.currentAmount).toBe(1000);

    // Deleting only the unlocked ones clears realB's pair link, removes openCp1, and updates goal.
    const ok = await DELETE(deleteReq({ ids: [open1.id, realA.id] }));
    expect(ok.status).toBe(200);
    const remaining = await db.select().from(s.transactions).orderBy(s.transactions.id);
    expect(remaining.map((r) => r.id)).toEqual([realB.id, openWithLockedCp.id, lockedCp.id]);
    expect(remaining.find((r) => r.id === realB.id)?.transferPairId).toBeNull();
    const [goalFinal] = await db.select().from(s.goals).where(eq(s.goals.id, goal.id));
    expect(goalFinal.currentAmount).toBe(800);
  });

  it("rolls back removePayslipCreatedIncome when a linked counterpart is in a closed month", async () => {
    const [goal] = await db
      .insert(s.goals)
      .values({ goalType: "savings", name: "Ahorro Nómina", targetAmount: 4000, currentAmount: 500 })
      .returning();
    const [incomeTx] = await db
      .insert(s.transactions)
      .values({ date: "2026-12-01", direction: "income", type: "inkomen", amount: 1200, description: "Nómina demo", account: SAVINGS, source: "payslip", goalId: goal.id, isManualTransfer: true })
      .returning();
    const [lockedCp] = await db
      .insert(s.transactions)
      .values({ date: "2026-11-30", direction: "expense", type: "variabel", amount: 1200, description: "Contrapartida nómina", account: WALLET, source: COUNTERPART_SOURCE, isManualTransfer: true, transferPairId: incomeTx.id })
      .returning();
    await db.update(s.transactions).set({ transferPairId: lockedCp.id }).where(eq(s.transactions.id, incomeTx.id));
    const [payslip] = await db
      .insert(s.payslips)
      .values({
        userId,
        periodFrom: "2026-11-16",
        periodTo: "2026-11-30",
        employer: "Empresa Demo",
        netPaid: 1200,
        documentType: "salary",
        payDate: "2026-12-01",
        incomeTransactionId: incomeTx.id,
        incomeCreated: true,
        source: "manual",
      })
      .returning();

    closeNovember();

    const { removePayslipCreatedIncome } = await import("@/lib/payslip-income");
    await expect(removePayslipCreatedIncome(payslip.id)).rejects.toThrow(/month_closed/);

    // Goal balance was NOT mutated before the locked counterpart failed.
    const [goalAfter] = await db.select().from(s.goals).where(eq(s.goals.id, goal.id));
    expect(goalAfter.currentAmount).toBe(500);
    expect(await db.select().from(s.transactions)).toHaveLength(2);
  });
});
