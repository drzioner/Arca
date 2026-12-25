// The bank's figure reaches every place that shows money owed today; capital stays put.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.useFakeTimers({ toFake: ["Date"] });

beforeAll(() => migrateTestDb());
afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});
beforeEach(async () => {
  vi.setSystemTime(new Date(2026, 11, 24, 12)); // 2026-12-24
  await clearFixtures();
});

describe("a debt with a bank value", () => {
  it("shows the estimate in Debts and net worth, and keeps capital for the schedule", async () => {
    const { db } = await import("@/db");
    const { debts, debtBankValues, transactions } = await import("@/db/schema");
    const { loadDebtsData } = await import("@/app/debts/load-debts");
    const { computeNetWorth } = await import("@/lib/net-worth-snapshots");
    const { loadNetWorth } = await import("@/app/net-worth/load-net-worth");
    const [debt] = await db
      .insert(debts)
      .values({ name: "Libre inversión", startingBalance: 70_000_000, minimumPayment: 0, startMonth: "2026-12", startDate: "2026-12-01", balanceDate: "2026-12-01" })
      .returning();
    await db.insert(debtBankValues).values({ debtId: debt.id, date: "2026-12-20", amount: 71_000_000 });
    await db.insert(transactions).values({ date: "2026-12-22", direction: "expense", type: "vast", amount: 2_000_000, description: "Abono", debtId: debt.id, source: "manual" });

    const data = await loadDebtsData();
    expect(data.computed[0]).toMatchObject({ currentBalance: 70_000_000, owedBalance: 69_000_000 });
    expect(data.totalDebt).toBe(69_000_000);
    expect((await computeNetWorth()).totalDebt).toBe(69_000_000);
    expect((await loadNetWorth("6m", { defaultStartDay: 1, overrides: {}, weekendRollback: false })).debts).toBe(69_000_000);
  });
});
