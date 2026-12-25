import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth", () => ({
  requireAuth: async () => null,
  getCurrentUser: async () => ({ id: 1, name: "Persona Ejemplo", firstName: "Persona" }),
}));

let groceriesId = 0;
let billsId = 0;

beforeAll(async () => {
  migrateTestDb();
  await clearFixtures();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  await db.insert(s.users).values({ id: 1, email: "persona@example.test", name: "Persona Ejemplo", passwordHash: "x" });
  const [groceries] = await db.insert(s.categories).values({ name: "Mercado", group: "variable", budgetType: "nodig" }).returning();
  const [bills] = await db.insert(s.categories).values({ name: "Servicios", group: "variable", budgetType: "nodig" }).returning();
  groceriesId = groceries.id;
  billsId = bills.id;
});

beforeEach(async () => {
  const { db } = await import("@/db");
  const { sql } = await import("drizzle-orm");
  db.run(sql.raw("DELETE FROM activity_log"));
  db.run(sql.raw("DELETE FROM budget_targets"));
});

afterAll(() => removeTestDb());

describe("saveAllCategoryBudgetsAction", () => {
  it("rejects null targets and unparseable amounts without touching budgets", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { saveAllCategoryBudgetsAction } = await import("@/app/actions/budget-settings");
    await db.insert(s.budgetTargets).values({ year: 0, month: 0, categoryId: groceriesId, targetAmount: 12.34 });
    expect(await saveAllCategoryBudgetsAction([null as unknown as { categoryId: number; amount: number }])).toEqual({ error: "invalid" });
    expect(await saveAllCategoryBudgetsAction([{ categoryId: groceriesId, amount: Number.NaN }])).toEqual({ error: "invalid" });
    expect(await saveAllCategoryBudgetsAction([{ categoryId: groceriesId, amount: "abc" as unknown as number }])).toEqual({ error: "invalid" });
    const rows = await db.select().from(s.budgetTargets);
    expect(rows.map((r) => r.targetAmount)).toEqual([12.34]);
  });

  it("logs nothing when nothing changed and keeps stored decimals", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { saveAllCategoryBudgetsAction } = await import("@/app/actions/budget-settings");
    await db.insert(s.budgetTargets).values({ year: 0, month: 0, categoryId: groceriesId, targetAmount: 123.456 });
    expect(await saveAllCategoryBudgetsAction([{ categoryId: groceriesId, amount: 123.456 }])).toEqual({});
    expect((await db.select().from(s.budgetTargets)).map((r) => r.targetAmount)).toEqual([123.456]);
    expect(await db.select().from(s.activityLog)).toHaveLength(0);
  });

  it("records a reversible entry and undo restores the previous budgets", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { saveAllCategoryBudgetsAction } = await import("@/app/actions/budget-settings");
    const { undoActivity } = await import("@/lib/activity-log");
    await db.insert(s.budgetTargets).values([
      { year: 0, month: 0, categoryId: groceriesId, targetAmount: 500_000 },
      { year: 0, month: 0, categoryId: billsId, targetAmount: 150_000 },
    ]);
    expect(await saveAllCategoryBudgetsAction([
      { categoryId: groceriesId, amount: 450_000 },
      { categoryId: billsId, amount: 0 },
    ])).toEqual({});
    const log = await db.select().from(s.activityLog);
    expect(log).toHaveLength(1);
    expect(await undoActivity(log[0]!.id)).toMatchObject({ ok: true });
    const rows = await db.select().from(s.budgetTargets);
    expect(rows.map((r) => [r.categoryId, r.targetAmount]).sort((a, z) => (a[0] ?? 0) - (z[0] ?? 0))).toEqual([
      [groceriesId, 500_000],
      [billsId, 150_000],
    ]);
  });
});
