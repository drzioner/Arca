// API behaviour when a month is closed: transaction routes answer 409 month_closed,
// bulk notes stay allowed, imports skip and report locked rows, ingest rejects with its
// own distinct reason, and destructive routes roll back instead of answering 500.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import type Database from "better-sqlite3";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
let currentUser: { id: number; name: string } | null = null;
vi.mock("@/lib/auth", () => ({
  requireAuth: async () => null,
  getCurrentUser: async () => currentUser,
}));
vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 11, 31, 12));

const TOKEN = "month-close-api-token-0123456789abcdef";

let db: typeof import("@/db").db;
let s: typeof import("@/db/schema");
let sqlite: Database.Database;
let closeMonth: typeof import("@/lib/month-close").closeMonth;
let userId = 0;
let catId = 0;

const jsonReq = (url: string, method: string, body: unknown) =>
  new NextRequest(`http://arca.test${url}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

beforeAll(async () => {
  process.env.INGEST_TOKEN = TOKEN;
  migrateTestDb();
  const database = await import("@/db");
  db = database.db;
  sqlite = (db as unknown as { $client: Database.Database }).$client;
  s = await import("@/db/schema");
  const mc = await import("@/lib/month-close");
  closeMonth = mc.closeMonth;
});

afterAll(() => {
  delete process.env.INGEST_TOKEN;
  vi.useRealTimers();
  removeTestDb();
});

beforeEach(async () => {
  sqlite.prepare("DELETE FROM month_closures").run();
  await clearFixtures();
  sqlite.prepare("DELETE FROM account_reconciliations").run();
  sqlite.prepare("DELETE FROM activity_log").run();
  sqlite.prepare("DELETE FROM users").run();
  const [user] = await db.insert(s.users).values({ email: "api@example.test", name: "API", passwordHash: "x" }).returning();
  currentUser = { id: user.id, name: user.name };
  userId = user.id;
  const [cat] = await db.insert(s.categories).values({ name: "Casa", group: "", budgetType: "nodig" }).returning();
  catId = cat.id;
  await db.insert(s.banks).values({ accountNumber: "A1", displayName: "Ahorros" });
});

async function closeNovember() {
  const result = await closeMonth("2026-11", userId);
  expect(result.ok).toBe(true);
}

async function addTx(date: string, extra: Partial<typeof s.transactions.$inferInsert> = {}) {
  const [row] = await db
    .insert(s.transactions)
    .values({ date, direction: "expense", type: "variabel", amount: 100, description: "Compra", categoryId: catId, ...extra })
    .returning();
  return row;
}

describe("transaction API under the lock", () => {
  it("answers 409 month_closed for create, protected updates, splits and delete, but allows derived updates", async () => {
    const closedRow = await addTx("2026-11-15");
    await closeNovember();
    const tx = await import("@/app/api/transactions/route");

    const create = await tx.POST(jsonReq("/api/transactions", "POST", {
      date: "2026-11-20", description: "Nueva", amount: 10, direction: "expense", type: "variabel",
    }));
    expect(create.status).toBe(409);
    expect(await create.json()).toEqual({ error: "month_closed" });

    for (const patch of [{ amount: 200 }, { date: "2026-12-02" }, { direction: "income" }, { account: "A1" }, { categoryId: null }]) {
      const res = await tx.PATCH(jsonReq("/api/transactions", "PATCH", { id: closedRow.id, ...patch }));
      expect(res.status, JSON.stringify(patch)).toBe(409);
      expect(await res.json()).toEqual({ error: "month_closed" });
    }

    const notes = await tx.PATCH(jsonReq("/api/transactions", "PATCH", { id: closedRow.id, notes: "nota" }));
    expect(notes.status).toBe(200);
    expect(await notes.json()).toMatchObject({ notes: "nota" });

    const split = await tx.PATCH(jsonReq("/api/transactions", "PATCH", {
      id: closedRow.id,
      splits: [{ amount: 50, categoryId: catId }, { amount: 50, categoryId: catId }],
    }));
    expect(split.status).toBe(409);
    expect(await split.json()).toEqual({ error: "month_closed" });

    const bulkCategory = await tx.PATCH(jsonReq("/api/transactions", "PATCH", { ids: [closedRow.id], categoryId: catId }));
    expect(bulkCategory.status).toBe(409);
    const bulkNotes = await tx.PATCH(jsonReq("/api/transactions", "PATCH", { ids: [closedRow.id], notes: "en bloque" }));
    expect(bulkNotes.status).toBe(200);

    const remove = await tx.DELETE(jsonReq("/api/transactions", "DELETE", { id: closedRow.id }));
    expect(remove.status).toBe(409);
    expect(await remove.json()).toEqual({ error: "month_closed" });
    const [still] = await db.select().from(s.transactions);
    expect(still).toMatchObject({ id: closedRow.id, amount: 100, notes: "en bloque" });
  });

  it("rejects deleting a category used by a closed month with 409 and keeps it", async () => {
    await addTx("2026-11-15");
    await closeNovember();
    const route = await import("@/app/api/categories/route");
    const res = await route.DELETE(jsonReq("/api/categories", "DELETE", { id: catId }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "month_closed" });
    const [cat] = await db.select().from(s.categories).where(eq(s.categories.id, catId));
    expect(cat.id).toBe(catId);
  });

  it("rejects recording a paid bill's movement in a closed month with 409", async () => {
    const [bill] = await db
      .insert(s.recurringItems)
      .values({ name: "Internet", type: "bill", amount: 80, frequency: "monthly", dueDay: 10, startDate: "2026-01-10", active: true })
      .returning();
    await db.insert(s.billPayments).values({ recurringItemId: bill.id, month: "2026-11", amount: 80 });
    await closeNovember();
    const route = await import("@/app/api/recurring/payments/record/route");
    const res = await route.POST(jsonReq("/api/recurring/payments/record", "POST", { recurringItemId: bill.id, month: "2026-11" }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "month_closed" });
    expect(await db.select().from(s.transactions)).toHaveLength(0);
  });
});

describe("closing the current month", () => {
  it("answers 409 month_not_ended before writing a closure, while reconciliation stays available", async () => {
    const route = await import("@/app/api/month-close/close/route");
    const res = await route.POST(jsonReq("/api/month-close/close", "POST", { month: "2026-12" }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "month_not_ended", closesFrom: "2027-01-01" });
    expect(await db.select().from(s.monthClosures)).toHaveLength(0);

    const [bank] = await db.select().from(s.banks);
    const recRoute = await import("@/app/api/month-close/reconciliations/route");
    const preview = await recRoute.GET(new NextRequest(`http://arca.test/api/month-close/reconciliations?bankId=${bank.id}&date=2026-12-31&bankBalance=100`));
    expect(preview.status).toBe(200);
    expect(await preview.json()).toMatchObject({ date: "2026-12-31", bankBalance: 100 });
  });
});

describe("server actions and payslips under the lock", () => {
  it("resolveMovementAction answers month_closed on a locked movement without changing it", async () => {
    const row = await addTx("2026-11-15");
    await closeNovember();
    const { resolveMovementAction } = await import("@/app/actions/money-moves");
    const result = await resolveMovementAction({ id: row.id, choice: "own_account" });
    expect(result).toEqual({ error: "month_closed" });
    const [stored] = await db.select().from(s.transactions).where(eq(s.transactions.id, row.id));
    expect(stored.isManualTransfer).toBe(false);
  });

  it("refuses to move or remove a payslip's created income in a closed month before touching the payslip", async () => {
    const [txRow] = await db
      .insert(s.transactions)
      .values({ date: "2026-11-30", direction: "income", type: "inkomen", amount: 1000, description: "Nómina", source: "payslip" })
      .returning();
    const [payslip] = await db
      .insert(s.payslips)
      .values({
        userId,
        periodFrom: "2026-11-01",
        periodTo: "2026-11-30",
        employer: "Empresa",
        netPaid: 1000,
        documentType: "salary",
        payDate: "2026-11-30",
        incomeTransactionId: txRow.id,
        incomeCreated: true,
        source: "manual",
      })
      .returning();
    await db.insert(s.payslipLines).values({ payslipId: payslip.id, position: 0, name: "Sueldo", earned: 1000 });
    await closeNovember();

    const save = await import("@/app/api/payslips/save/route");
    const body = {
      id: payslip.id,
      employer: "Empresa",
      periodFrom: "2026-11-01",
      periodTo: "2026-11-30",
      netPaid: 1200,
      documentType: "salary",
      payDate: "2026-11-30",
      source: "manual",
      lines: [{ name: "Sueldo", earned: 1200 }],
    };
    const changed = await save.POST(jsonReq("/api/payslips/save", "POST", body));
    expect(changed.status).toBe(409);
    expect(await changed.json()).toEqual({ error: "month_closed" });
    const [after] = await db.select().from(s.payslips).where(eq(s.payslips.id, payslip.id));
    expect(after.netPaid).toBe(1000);

    const payslipsRoute = await import("@/app/api/payslips/route");
    const removed = await payslipsRoute.DELETE(jsonReq("/api/payslips", "DELETE", { id: payslip.id, removeTransaction: true }));
    expect(removed.status).toBe(409);
    expect(await removed.json()).toEqual({ error: "month_closed" });
    expect(await db.select().from(s.payslips)).toHaveLength(1);
    expect(await db.select().from(s.transactions)).toHaveLength(1);
  });
});

describe("imports and ingest under the lock", () => {
  it("imports skip locked rows and report them instead of failing the batch", async () => {
    await closeNovember();
    const { importParsedRows } = await import("@/lib/import-rows");
    const row = (date: string, hash: string) => ({
      date, name: "Compra ejemplo", account: "A1", counterAccount: "", code: "", direction: "expense" as const,
      amount: 10, type: "", description: "Compra ejemplo", hash,
    });
    const result = await importParsedRows([row("2026-11-15", "closed-hash"), row("2026-12-05", "open-hash")]);
    expect(result).toMatchObject({ imported: 1, skipped: 1, locked: 1, invalidDates: 0, total: 2 });
    const rows = await db.select().from(s.transactions);
    expect(rows.map((r) => r.date)).toEqual(["2026-12-05"]);
  });

  it("ingest reports month_closed as a distinct rejection and keeps the alert pending", async () => {
    await closeNovember();
    const route = await import("@/app/api/ingest/route");
    const fingerprint = "c".repeat(64);
    const body = {
      account: "A1",
      occurredAt: "2026-11-15T14:30",
      amount: 19900,
      currency: "EUR",
      direction: "expense",
      merchant: "Éxito",
      fingerprint,
    };
    const post = () =>
      route.POST(new NextRequest("http://arca.test/api/ingest", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify(body),
      }));
    const rejected = await post();
    expect(rejected.status).toBe(409);
    expect(await rejected.json()).toEqual({ status: "rejected", reason: "month_closed" });
    expect(await db.select().from(s.transactions)).toHaveLength(0);

    // Reopening lets the same alert (same fingerprint) be recorded, not lost.
    const { reopenMonth } = await import("@/lib/month-close");
    await reopenMonth("2026-11", userId);
    const accepted = await post();
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({ status: "created" });
    expect(await db.select().from(s.transactions)).toHaveLength(1);
  });
});
