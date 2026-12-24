// Health and Trends only divide by income from months with salary-like income: a month
// with a few euros of interest is "not enough data", never a tiny denominator.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 2, 20, 12));

const FM = { defaultStartDay: 1, overrides: {}, weekendRollback: false };

beforeAll(async () => {
  migrateTestDb();
  await clearFixtures();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const [needs] = await db.insert(s.categories).values({ name: "Mercado", group: "variable", budgetType: "nodig" }).returning();
  const [interest] = await db.insert(s.categories).values({ name: "Rendimientos", group: "income" }).returning();
  const add = (date: string, direction: "income" | "expense", amount: number, categoryId: number, description: string) =>
    db.insert(s.transactions).values({
      date,
      direction,
      type: direction === "income" ? "inkomen" : "variabel",
      amount,
      description,
      categoryId,
    });
  for (const month of ["2025-09", "2025-10", "2025-11", "2025-12", "2026-01", "2026-02"]) {
    await add(`${month}-10`, "expense", 1_000_000, needs.id, "TIENDA EJEMPLO");
  }
  // A few tiny non-salary incomes in the first three months: no salary recorded.
  for (const month of ["2025-09", "2025-10", "2025-11"]) {
    await add(`${month}-15`, "income", 500, interest.id, "ABONO INTERESES");
  }
  await db.insert(s.categories).values({ name: "Salario", group: "income", configKey: "Salary" });
});

afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});

describe("income ratios without salary months", () => {
  it("leaves Health ratios unmeasured and the Trends split empty", async () => {
    const { getHealthMetrics } = await import("@/lib/financial-health-data");
    const { loadTrends } = await import("@/app/trends/load-trends");
    const { metrics } = await getHealthMetrics(FM);
    expect(metrics).toMatchObject({
      savingsRate: null,
      recurringRatio: null,
      debtRatio: null,
      incomeVariation: null,
      monthsCovered: 0,
    });
    expect((await loadTrends({ range: { kind: "months", count: 6 }, financialMonth: FM })).split).toBeNull();
  });

  it("uses only the months that do have a salary-like income", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    const [salary] = await db.select().from(s.categories).where(eq(s.categories.configKey, "Salary"));
    for (const month of ["2025-12", "2026-01", "2026-02"]) {
      await db.insert(s.transactions).values({
        date: `${month}-01`,
        direction: "income",
        type: "inkomen",
        amount: 5_000_000,
        description: "PAGO NOMINA EMPRESA",
        categoryId: salary.id,
      });
    }
    const { getHealthMetrics } = await import("@/lib/financial-health-data");
    const { loadTrends } = await import("@/app/trends/load-trends");
    const { metrics } = await getHealthMetrics(FM);
    expect(metrics.monthsCovered).toBe(3);
    expect(metrics.savingsRate).toBeCloseTo((15_000_000 - 3_000_000) / 15_000_000, 10);
    expect(metrics.debtRatio).toBe(0);
    expect(metrics.incomeVariation).toBe(0);
    const trends = await loadTrends({ range: { kind: "months", count: 6 }, financialMonth: FM });
    expect(trends.split).toMatchObject({ needs: 20, commitments: 0, wants: 0, savings: 0 });
  });
});
