import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { migrateTestDb, removeTestDb } from "../helpers/test-db";

const scheduleSpy = vi.fn();
const runSpy = vi.fn();

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth", () => ({
  requireAuth: async () => null,
  getCurrentUser: async () => ({ id: 1 }),
}));
vi.mock("@/lib/notifications", () => ({
  scheduleNotificationChecks: (...args: unknown[]) => scheduleSpy(...args),
  runNotificationChecks: (...args: unknown[]) => runSpy(...args),
}));

const send = (method: string, body: unknown) =>
  new NextRequest("http://arca.test/api/transactions", { method, body: JSON.stringify(body) });

beforeAll(async () => {
  migrateTestDb();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  await db.insert(s.users).values({ email: "triggers@example.test", name: "Tester", passwordHash: "x" });
});

afterEach(async () => {
  scheduleSpy.mockClear();
  runSpy.mockClear();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  await db.delete(s.transactionSplits);
  await db.delete(s.transactions);
  await db.delete(s.categories);
  await db.delete(s.recurringItems);
});

afterAll(() => {
  removeTestDb();
});

describe("notification check triggers", () => {
  it("schedules checks on POST, DELETE (single & bulk), and PATCH for rule-relevant fields", async () => {
    const route = await import("@/app/api/transactions/route");
    const { db } = await import("@/db");
    const s = await import("@/db/schema");

    const [cat] = await db.insert(s.categories).values({ name: "Food", group: "wants" }).returning();
    const [rec] = await db
      .insert(s.recurringItems)
      .values({ name: "Stream", type: "subscription", frequency: "monthly", active: true })
      .returning();

    // POST expense
    const postRes = await route.POST(
      send("POST", { date: "2026-12-20", description: "Cafe", amount: 12, direction: "expense", type: "variabel" }),
    );
    expect(postRes.status).toBe(201);
    const created = (await postRes.json()) as { id: number };
    expect(scheduleSpy).toHaveBeenCalledTimes(1);
    expect(runSpy).not.toHaveBeenCalled();

    // POST income (non-manual-transfer) also schedules checks
    scheduleSpy.mockClear();
    const incomeRes = await route.POST(
      send("POST", { date: "2026-12-20", description: "Salary", amount: 2500, direction: "income", type: "inkomen" }),
    );
    expect(incomeRes.status).toBe(201);
    expect(scheduleSpy).toHaveBeenCalledTimes(1);

    // POST manual transfer does not schedule checks
    scheduleSpy.mockClear();
    const transferRes = await route.POST(
      send("POST", {
        date: "2026-12-20",
        description: "Move to savings",
        amount: 200,
        direction: "expense",
        type: "variabel",
        isManualTransfer: true,
      }),
    );
    expect(transferRes.status).toBe(201);
    expect(scheduleSpy).not.toHaveBeenCalled();

    // Unrelated field (notes) does not trigger checks
    scheduleSpy.mockClear();
    expect((await route.PATCH(send("PATCH", { id: created.id, notes: "memo" }))).status).toBe(200);
    expect(scheduleSpy).not.toHaveBeenCalled();

    // Rule-relevant fields each trigger checks
    const patches: Record<string, unknown>[] = [
      { id: created.id, amount: 15 },
      { id: created.id, correctedAmount: 14 },
      { id: created.id, date: "2026-12-21" },
      { id: created.id, isManualTransfer: true },
      { id: created.id, excludeFromReports: true },
      { id: created.id, isReimbursement: true },
      { id: created.id, recurringItemId: rec.id },
      { id: created.id, categoryId: cat.id },
      {
        id: created.id,
        splits: [
          { amount: 7, categoryId: cat.id },
          { amount: 7, categoryId: cat.id },
        ],
      },
    ];
    for (const patchBody of patches) {
      scheduleSpy.mockClear();
      const res = await route.PATCH(send("PATCH", patchBody));
      expect(res.status, JSON.stringify(patchBody)).toBe(200);
      expect(scheduleSpy, JSON.stringify(patchBody)).toHaveBeenCalledTimes(1);
    }

    // Bulk PATCH with rule-relevant field
    scheduleSpy.mockClear();
    expect((await route.PATCH(send("PATCH", { ids: [created.id], excludeFromReports: false }))).status).toBe(200);
    expect(scheduleSpy).toHaveBeenCalledTimes(1);

    // Single DELETE
    scheduleSpy.mockClear();
    expect((await route.DELETE(send("DELETE", { id: created.id }))).status).toBe(200);
    expect(scheduleSpy).toHaveBeenCalledTimes(1);

    // Bulk DELETE
    const [second] = await db
      .insert(s.transactions)
      .values({ date: "2026-12-20", description: "Shop", amount: 25, direction: "expense", type: "variabel", source: "manual" })
      .returning();
    scheduleSpy.mockClear();
    expect((await route.DELETE(send("DELETE", { ids: [second.id] }))).status).toBe(200);
    expect(scheduleSpy).toHaveBeenCalledTimes(1);
  });

  it("schedules checks in resolveMovementAction", async () => {
    const { resolveMovementAction } = await import("@/app/actions/money-moves");
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const [row] = await db
      .insert(s.transactions)
      .values({ date: "2026-12-20", description: "Transfer", amount: 50, direction: "expense", type: "variabel", source: "manual" })
      .returning();

    const result = await resolveMovementAction({ id: row.id, choice: "own_account" });
    expect(result.error).toBeUndefined();
    expect(scheduleSpy).toHaveBeenCalledTimes(1);
  });
});
