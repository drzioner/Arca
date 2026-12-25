// Budget feedback and the budget notices' inputs: both read the same computation
// (lib/free-money.ts getFreeMoneyState, Home's "Libre hasta el próximo pago"), so the
// message after recording an expense and the hourly job's notices always agree with
// Home and the budget editor. Pure picking (lib/budget-feedback.ts) and the gathering
// against a real database, with synthetic COP figures.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.useFakeTimers({ toFake: ["Date"] });

const SAVINGS = "00000000009";

beforeAll(() => migrateTestDb());
afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});

/** A household with a payday cycle: a salary that landed 30 December funding January,
 *  so the cycle runs [2026-12-30, 2027-01-30). Groceries (and optionally transport)
 *  carry a default category budget. */
async function setup(over: { groceriesBudget?: number; transportBudget?: number } = {}) {
  await clearFixtures();
  vi.setSystemTime(new Date(2027, 0, 15, 12));
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  for (const [key, value] of [
    ["default_currency", "COP"],
    ["budget_recurring_mode", "always"],
    ["income_funding_since", "2025-01-01"],
    ["income_funding_days", "5"],
    ["income_funding_weekend_rollback", "1"],
  ]) await db.insert(s.appSettings).values({ key, value });
  const [salary] = await db.insert(s.categories).values({ name: "Salario", group: "income", configKey: "Salary" }).returning();
  const [groceries] = await db.insert(s.categories).values({ name: "Mercado", group: "variable", budgetType: "nodig" }).returning();
  const [transport] = await db.insert(s.categories).values({ name: "Transporte", group: "variable", budgetType: "willen" }).returning();
  await db.insert(s.banks).values({
    accountNumber: SAVINGS, displayName: "Ahorros", cardType: "savings",
    startingBalance: 1_000_000, startingDate: "2026-12-01", startingIncludesDay: true,
  });
  await db.insert(s.recurringItems).values({
    name: "Nómina", type: "income", amount: 2_000_000, frequency: "monthly", dueDay: 30,
    startDate: "2026-01-30", categoryId: salary.id,
  });
  await db.insert(s.transactions).values({
    date: "2026-12-30", direction: "income", type: "variabel", amount: 2_000_000, description: "PAGO NOMINA",
    account: SAVINGS, categoryId: salary.id, source: "bank", importHash: "salary-dec", fundsMonth: "2027-01",
  });
  if (over.groceriesBudget != null) await db.insert(s.budgetTargets).values({ categoryId: groceries.id, year: 0, month: 0, targetAmount: over.groceriesBudget });
  if (over.transportBudget != null) await db.insert(s.budgetTargets).values({ categoryId: transport.id, year: 0, month: 0, targetAmount: over.transportBudget });
  return { db, s, salary, groceries, transport };
}

async function expense(db: Awaited<ReturnType<typeof setup>>["db"], s: Awaited<ReturnType<typeof setup>>["s"], over: { categoryId: number | null; amount: number; date?: string } = { categoryId: 0, amount: 0 }) {
  const [row] = await db
    .insert(s.transactions)
    .values({ date: over.date ?? "2027-01-10", direction: "expense", type: "variabel", amount: over.amount, description: "COMPRA", account: SAVINGS, categoryId: over.categoryId, source: "manual" })
    .returning();
  return row;
}

describe("the pure picker", () => {
  it("says what a budgeted category still leaves, and how many days the cycle has", async () => {
    const { pickBudgetFeedback } = await import("@/lib/budget-feedback");
    expect(
      pickBudgetFeedback([{ categoryId: 3, categoryName: "Mercado", limit: 500_000, spent: 400_000 }], { categoryIds: [3], until: "2027-01-30", today: "2027-01-15" }),
    ).toEqual({ until: "2027-01-30", days: 15, splitSkipped: false, categories: [{ categoryId: 3, name: "Mercado", left: 100_000, over: 0 }] });
  });

  it("says nothing without a budget, and how far over it is", async () => {
    const { pickBudgetFeedback } = await import("@/lib/budget-feedback");
    expect(pickBudgetFeedback([{ categoryId: 3, categoryName: "Mercado", limit: 0, spent: 400_000 }], { categoryIds: [3], until: "2027-01-30", today: "2027-01-15" })).toBeNull();
    expect(pickBudgetFeedback([], { categoryIds: [3], until: "2027-01-30", today: "2027-01-15" })).toBeNull();
    expect(
      pickBudgetFeedback([{ categoryId: 3, categoryName: "Mercado", limit: 500_000, spent: 600_000 }], { categoryIds: [3], until: "2027-01-30", today: "2027-01-15" })?.categories[0],
    ).toEqual({ categoryId: 3, name: "Mercado", left: 0, over: 100_000 });
  });

  it("lists each budgeted category of a split, or only says it is a split beyond two", async () => {
    const { pickBudgetFeedback, MAX_SPLIT_FEEDBACK } = await import("@/lib/budget-feedback");
    const rows = [1, 2, 3].map((id) => ({ categoryId: id, categoryName: `Cat ${id}`, limit: 100_000, spent: 50_000 }));
    expect(pickBudgetFeedback(rows, { categoryIds: [1, 2], until: "2027-01-30", today: "2027-01-15" })?.categories).toHaveLength(2);
    expect(MAX_SPLIT_FEEDBACK).toBe(2);
    const skipped = pickBudgetFeedback(rows, { categoryIds: [1, 2, 3], until: "2027-01-30", today: "2027-01-15" });
    expect(skipped?.splitSkipped).toBe(true);
    expect(skipped?.categories).toEqual([]);
  });
});

describe("the gathering behind the notices (budgetInput)", () => {
  it("reports the cycle's categories with Home's own figures", async () => {
    const { db, s, groceries } = await setup({ groceriesBudget: 500_000 });
    await expense(db, s, { categoryId: groceries.id, amount: 400_000 });
    const { budgetInput } = await import("@/lib/notifications");
    const input = await budgetInput();
    expect(input?.key).toBe("2026-12-30");
    expect(input?.categories.find((c) => c.categoryId === groceries.id)).toEqual({ categoryId: groceries.id, name: "Mercado", limit: 500_000, spent: 400_000 });
    // Straight into the pure rule: 80 % is near the limit, on the same numbers.
    const { budgetNotices } = await import("@/lib/notification-rules");
    expect(budgetNotices(input).map((n) => n.kind)).toEqual(["budgetNearLimit"]);
  });

  it("says nothing without a payday cycle", async () => {
    const { db, s } = await setup();
    // No salary to come: no next payday, so no cycle to announce budgets for.
    await db.delete(s.recurringItems);
    const { budgetInput } = await import("@/lib/notifications");
    expect(await budgetInput()).toBeNull();
  });
});

describe("the feedback after recording (loadBudgetFeedback)", () => {
  it("tells what the just-recorded category still leaves, from the cycle's figures", async () => {
    const { db, s, groceries } = await setup({ groceriesBudget: 500_000 });
    await expense(db, s, { categoryId: groceries.id, amount: 400_000 });
    const { loadBudgetFeedback } = await import("@/lib/budget-feedback");
    expect(await loadBudgetFeedback([groceries.id])).toEqual({
      until: "2027-01-30",
      days: 15,
      splitSkipped: false,
      categories: [{ categoryId: groceries.id, name: "Mercado", left: 100_000, over: 0 }],
    });
  });

  it("says by how much the category is over, and nothing without a budget", async () => {
    const { db, s, groceries, transport } = await setup({ groceriesBudget: 500_000 });
    await expense(db, s, { categoryId: groceries.id, amount: 620_000 });
    const { loadBudgetFeedback } = await import("@/lib/budget-feedback");
    expect((await loadBudgetFeedback([groceries.id]))?.categories[0]).toEqual({ categoryId: groceries.id, name: "Mercado", left: 0, over: 120_000 });
    expect(await loadBudgetFeedback([transport.id])).toBeNull();
  });

  it("handles a split by its budgeted categories, and skips a disproportionate one", async () => {
    const { db, s, groceries, transport } = await setup({ groceriesBudget: 500_000, transportBudget: 300_000 });
    const row = await expense(db, s, { categoryId: null, amount: 350_000 });
    const [eatingOut] = await db.insert(s.categories).values({ name: "Restaurantes", group: "variable", budgetType: "willen" }).returning();
    await db.insert(s.budgetTargets).values({ categoryId: eatingOut.id, year: 0, month: 0, targetAmount: 200_000 });
    await db.insert(s.transactionSplits).values([
      { transactionId: row.id, amount: 200_000, categoryId: groceries.id, position: 0 },
      { transactionId: row.id, amount: 150_000, categoryId: transport.id, position: 1 },
    ]);
    const { loadBudgetFeedback } = await import("@/lib/budget-feedback");
    // The splits' categories replace the parent's; each budgeted one gets its figures.
    const two = await loadBudgetFeedback([eatingOut.id], row.id);
    expect(two?.categories.map((c) => c.name).sort()).toEqual(["Mercado", "Transporte"]);
    // Three budgeted categories is too many for a short message: only say it is a split.
    await db.update(s.transactionSplits).set({ amount: 100_000 }).where(eq(s.transactionSplits.position, 1));
    await db.insert(s.transactionSplits).values({ transactionId: row.id, amount: 50_000, categoryId: eatingOut.id, position: 2 });
    const three = await loadBudgetFeedback([eatingOut.id], row.id);
    expect(three?.splitSkipped).toBe(true);
  });
});