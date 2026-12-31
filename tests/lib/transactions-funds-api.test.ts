// The funds-month fields through the transaction API (docs/money-semantics.md, lib/
// funding-month.ts): the validation, the row the PATCH answers with, what a direction
// change clears, and the change-log entry the undo restores. Real route handlers against
// a throwaway database; only the session lookup and revalidatePath are mocked.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 11, 20, 12));

let currentUserId: number | null = null;
vi.mock("@/lib/auth", () => ({
  requireAuth: async () => null,
  getCurrentUser: async () => (currentUserId === null ? null : { id: currentUserId }),
}));

const send = (method: string, body: unknown) => new NextRequest("http://arca.test/api/transactions", { method, body: JSON.stringify(body) });

async function post(body: Record<string, unknown>) {
  const { POST } = await import("@/app/api/transactions/route");
  return POST(send("POST", body));
}
async function patch(body: Record<string, unknown>) {
  const { PATCH } = await import("@/app/api/transactions/route");
  return PATCH(send("PATCH", body));
}

let salaryId = 0;

beforeAll(async () => {
  migrateTestDb();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const [user] = await db.insert(s.users).values({ email: "funds@example.test", name: "Funds", passwordHash: "x" }).returning();
  currentUserId = user.id;
  const [salary] = await db.insert(s.categories).values({ name: "Salario", group: "income", configKey: "Salary" }).returning();
  salaryId = salary.id;
});

beforeEach(async () => {
  const { db } = await import("@/db");
  const { sql } = await import("drizzle-orm");
  for (const table of ["transactions", "merchants", "activity_log"]) {
    await db.run(sql.raw(`DELETE FROM ${table}`));
  }
});

afterAll(async () => {
  currentUserId = null;
  vi.useRealTimers();
  removeTestDb();
});

const incomeBody = () => ({ date: "2026-12-05", description: "Ingreso de ejemplo", amount: 500_000, direction: "income", type: "inkomen", categoryId: salaryId });

describe("POST /api/transactions", () => {
  it("stores a hand-picked funds month for income", async () => {
    const res = await post({ ...incomeBody(), fundsMonth: "2026-12", fundsMonthManual: true });
    expect(res.status).toBe(201);
    const row = await res.json();
    expect(row).toMatchObject({ fundsMonth: "2026-12", fundsMonthManual: true });
  });

  it("stores a hand-picked funds month for a spending expense, and refuses it on transfers and reimbursements", async () => {
    const expense = { ...incomeBody(), direction: "expense" };
    const res = await post({ ...expense, fundsMonth: "2026-12", fundsMonthManual: true });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ fundsMonth: "2026-12", fundsMonthManual: true });
    const automatic = await post({ ...expense, fundsMonth: null, fundsMonthManual: false });
    expect(automatic.status).toBe(201);
    expect(await automatic.json()).toMatchObject({ fundsMonth: null, fundsMonthManual: false });
    expect((await post({ ...expense, fundsMonth: "2026-12", fundsMonthManual: true, isManualTransfer: true })).status).toBe(400);
    expect((await post({ ...incomeBody(), fundsMonth: "2026-12", fundsMonthManual: true, isReimbursement: true })).status).toBe(400);
    expect((await post({ ...expense, fundsMonth: "2026-12" })).status).toBe(400);
  });

  it("refuses a funds month without its manual flag, and the other way round", async () => {
    expect((await post({ ...incomeBody(), fundsMonth: "2026-12" })).status).toBe(400);
    expect((await post({ ...incomeBody(), fundsMonth: "2026-12", fundsMonthManual: false })).status).toBe(400);
    expect((await post({ ...incomeBody(), fundsMonthManual: true })).status).toBe(400);
    expect((await post({ ...incomeBody(), fundsMonth: null, fundsMonthManual: true })).status).toBe(400);
    // And a stored month is a whole YYYY-MM.
    expect((await post({ ...incomeBody(), fundsMonth: "2026-13", fundsMonthManual: true })).status).toBe(400);
  });

  it("keeps the 'back to automatic' pair (null month, manual false)", async () => {
    const res = await post({ ...incomeBody(), fundsMonth: null, fundsMonthManual: false });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ fundsMonth: null, fundsMonthManual: false });
  });
});

describe("PATCH /api/transactions", () => {
  async function insert(extra: Record<string, unknown> = {}): Promise<number> {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const [row] = await db
      .insert(s.transactions)
      .values({ date: "2026-12-30", direction: "income", type: "inkomen", amount: 4_000_000, description: "PAGO NOMINA", categoryId: salaryId, ...extra })
      .returning();
    return row.id;
  }

  it("answers with the stored, recalculated row", async () => {
    const id = await insert();
    // The date moves into the funding window: the stored month follows after the
    // update, and the response is what the server keeps, not the pre-recalc row.
    const res = await patch({ id, date: "2026-12-05" });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.fundsMonth).toBeNull();
    // An automatic salary in the window is January's money.
    const moved = await patch({ id, date: "2026-12-30" });
    expect((await moved.json()).fundsMonth).toBe("2027-01");
  });

  it("stores a manual pick and never recalculates it", async () => {
    const id = await insert();
    const res = await patch({ id, fundsMonth: "2027-01", fundsMonthManual: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ fundsMonth: "2027-01", fundsMonthManual: true });
    // An edit that would move an automatic row leaves the hand-picked one alone.
    const again = await patch({ id, date: "2026-12-05" });
    expect((await again.json()).fundsMonth).toBe("2027-01");
  });

  it("clears both fields when the row stops being income", async () => {
    const id = await insert({ fundsMonth: "2027-01", fundsMonthManual: true });
    const res = await patch({ id, direction: "expense" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ fundsMonth: null, fundsMonthManual: false });
    // The stored row agrees.
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const [row] = await db.select().from(s.transactions).where(eq(s.transactions.id, id));
    expect(row).toMatchObject({ direction: "expense", fundsMonth: null, fundsMonthManual: false });
  });

  it("stores a manual month on a spending expense, and refuses transfers, reimbursements and an inconsistent pair", async () => {
    const expense = await insert({ direction: "expense", categoryId: null });
    const stored = await patch({ id: expense, fundsMonth: "2027-01", fundsMonthManual: true });
    expect(stored.status).toBe(200);
    expect(await stored.json()).toMatchObject({ fundsMonth: "2027-01", fundsMonthManual: true });
    const transfer = await insert({ direction: "expense", isManualTransfer: true });
    expect((await patch({ id: transfer, fundsMonth: "2027-01", fundsMonthManual: true })).status).toBe(400);
    const reimbursement = await insert({ direction: "income", isReimbursement: true });
    expect((await patch({ id: reimbursement, fundsMonth: "2027-01", fundsMonthManual: true })).status).toBe(400);
    expect((await patch({ id: expense, fundsMonth: "2027-01" })).status).toBe(400);
    const income = await insert();
    expect((await patch({ id: income, fundsMonth: "2027-01" })).status).toBe(400);
    expect((await patch({ id: income, fundsMonthManual: true })).status).toBe(400);
    // Back to automatic stays allowed.
    expect((await patch({ id: income, fundsMonth: null, fundsMonthManual: false })).status).toBe(200);
  });

  it("clears the month when a row becomes a reimbursement or transfer, or income flips to expense", async () => {
    const reimbursement = await insert({ fundsMonth: "2027-01", fundsMonthManual: true });
    const res = await patch({ id: reimbursement, isReimbursement: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ isReimbursement: true, fundsMonth: null, fundsMonthManual: false });
    const transfer = await insert({ direction: "expense", fundsMonth: "2027-01", fundsMonthManual: true });
    const resTransfer = await patch({ id: transfer, isManualTransfer: true });
    expect(resTransfer.status).toBe(200);
    expect(await resTransfer.json()).toMatchObject({ isManualTransfer: true, fundsMonth: null, fundsMonthManual: false });
    const automatic = await insert({ date: "2026-12-30", fundsMonth: "2027-01", fundsMonthManual: false });
    const flipped = await patch({ id: automatic, direction: "expense" });
    expect(flipped.status).toBe(200);
    expect(await flipped.json()).toMatchObject({ direction: "expense", fundsMonth: null, fundsMonthManual: false });
  });

  it("logs a hand-picked month so the undo puts the previous one back", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { recalculateAllIncomeFundsMonths } = await import("@/lib/funding-month");
    const id = await insert();
    await recalculateAllIncomeFundsMonths();
    const [before] = await db.select().from(s.transactions).where(eq(s.transactions.id, id));
    expect(before.fundsMonth).toBe("2027-01");

    const moved = await patch({ id, fundsMonth: "2026-12", fundsMonthManual: true });
    expect(moved.status).toBe(200);
    const entries = await db.select().from(s.activityLog);
    const entry = entries.find((e) => e.kind === "fundsMonthChanged");
    expect(entry).toBeTruthy();

    const { undoActivity } = await import("@/lib/activity-log");
    const undo = await undoActivity(entry!.id);
    expect(undo.ok).toBe(true);
    const [restored] = await db.select().from(s.transactions).where(eq(s.transactions.id, id));
    // Back to what the rule had stored, manual flag included.
    expect(restored).toMatchObject({ fundsMonth: "2027-01", fundsMonthManual: false });
  });
});
