// Budget feedback and the budget notices' inputs: both read the same computation as the
// Budget page and the hint on /transactions/add (getBudgetOverview, lib/budget-overview.ts
// — the financial month, or the Monday–Sunday week for a weekly budget), so the message
// after recording an expense and the hourly job's notices always agree with those
// screens. Pure picking and validation (lib/budget-feedback.ts) and the gathering
// against a real database, with synthetic COP figures.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.useFakeTimers({ toFake: ["Date"] });

beforeAll(() => migrateTestDb());
afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});

/** A household on 15 January 2027: Mercado and Transporte (no budget) carry variable
 *  categories, and Hogar has a subcategory Renta without its own budget. */
async function setup(over: { groceriesBudget?: number; homeBudget?: number } = {}) {
  await clearFixtures();
  vi.setSystemTime(new Date(2027, 0, 15, 12));
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  for (const [key, value] of [
    ["default_currency", "COP"],
    ["budget_recurring_mode", "always"],
  ]) await db.insert(s.appSettings).values({ key, value });
  const [groceries] = await db.insert(s.categories).values({ name: "Mercado", group: "variable", budgetType: "nodig" }).returning();
  const [transport] = await db.insert(s.categories).values({ name: "Transporte", group: "variable", budgetType: "willen" }).returning();
  const [home] = await db.insert(s.categories).values({ name: "Hogar", group: "variable", budgetType: "nodig" }).returning();
  const [rent] = await db.insert(s.categories).values({ name: "Renta", group: "variable", budgetType: "nodig", parentCategoryId: home.id }).returning();
  if (over.groceriesBudget != null) await db.insert(s.budgetTargets).values({ categoryId: groceries.id, year: 0, month: 0, targetAmount: over.groceriesBudget });
  if (over.homeBudget != null) await db.insert(s.budgetTargets).values({ categoryId: home.id, year: 0, month: 0, targetAmount: over.homeBudget });
  return { db, s, groceries, transport, home, rent };
}

async function expense(
  db: Awaited<ReturnType<typeof setup>>["db"],
  s: Awaited<ReturnType<typeof setup>>["s"],
  over: { categoryId: number | null; amount: number; date?: string; excluded?: boolean; reimbursement?: boolean } = { categoryId: 0, amount: 0 },
) {
  const [row] = await db
    .insert(s.transactions)
    .values({
      date: over.date ?? "2027-01-10",
      direction: "expense",
      type: "variabel",
      amount: over.amount,
      description: "COMPRA",
      categoryId: over.categoryId,
      source: "manual",
      ...(over.excluded ? { excludeFromReports: true } : {}),
      ...(over.reimbursement ? { isReimbursement: true } : {}),
    })
    .returning();
  return row;
}

/** The Budget page's own figures for the moment, so a test can prove the feedback and
 *  the notices say the same numbers as the screen. */
async function overview() {
  const { getBudgetOverview } = await import("@/lib/budget-overview");
  const { getFinancialMonthConfig } = await import("@/lib/app-settings");
  return getBudgetOverview(await getFinancialMonthConfig());
}

describe("the pure picker", () => {
  const row = { categoryId: 3, categoryName: "Mercado", parentCategoryId: null, budget: 500_000, spent: 400_000 };

  it("says what a budgeted category still leaves, and how far over it is", async () => {
    const { pickBudgetFeedback } = await import("@/lib/budget-feedback");
    expect(pickBudgetFeedback([row], 3)).toEqual({ categoryId: 3, name: "Mercado", left: 100_000, over: 0 });
    expect(pickBudgetFeedback([{ ...row, spent: 620_000 }], 3)).toEqual({ categoryId: 3, name: "Mercado", left: 0, over: 120_000 });
  });

  it("reports the parent's budget for a subcategory without its own", async () => {
    const { pickBudgetFeedback } = await import("@/lib/budget-feedback");
    const parent = { categoryId: 9, categoryName: "Hogar", parentCategoryId: null, budget: 800_000, spent: 500_000 };
    // The child has no budget of its own, so it counts against its parent's row — the
    // one whose spent already rolls the child's spend in (getBudgetOverview's rule).
    const child = { categoryId: 12, categoryName: "Renta", parentCategoryId: 9, budget: null, spent: 500_000 };
    expect(pickBudgetFeedback([parent, child], 12)).toEqual({ categoryId: 9, name: "Hogar", left: 300_000, over: 0 });
    // A subcategory with its own budget speaks for itself; without any budget anywhere,
    // there is nothing to say.
    expect(pickBudgetFeedback([parent, { ...child, budget: 100_000 }], 12)).toEqual({ categoryId: 12, name: "Renta", left: 0, over: 400_000 });
    expect(pickBudgetFeedback([{ ...child, parentCategoryId: null }], 12)).toBeNull();
    expect(pickBudgetFeedback([{ ...parent, budget: null }], 9)).toBeNull();
    expect(pickBudgetFeedback([], 3)).toBeNull();
  });
});

describe("the action input (parseBudgetFeedbackInput)", () => {
  it("keeps only an object with finite positive integer ids and a real date", async () => {
    const { parseBudgetFeedbackInput } = await import("@/lib/budget-feedback");
    expect(parseBudgetFeedbackInput({ categoryId: 3, date: "2027-01-15" })).toEqual({ categoryId: 3, date: "2027-01-15" });
    expect(parseBudgetFeedbackInput({ transactionId: 8 })).toEqual({ transactionId: 8 });
    expect(parseBudgetFeedbackInput(null)).toBeNull();
    expect(parseBudgetFeedbackInput("x")).toBeNull();
    expect(parseBudgetFeedbackInput([3])).toBeNull();
    expect(parseBudgetFeedbackInput({})).toBeNull();
    expect(parseBudgetFeedbackInput({ categoryId: "3" })).toBeNull();
    expect(parseBudgetFeedbackInput({ categoryId: 0 })).toBeNull();
    expect(parseBudgetFeedbackInput({ categoryId: -1 })).toBeNull();
    expect(parseBudgetFeedbackInput({ categoryId: 2.5 })).toBeNull();
    expect(parseBudgetFeedbackInput({ categoryId: Number.NaN })).toBeNull();
    expect(parseBudgetFeedbackInput({ categoryId: Number.POSITIVE_INFINITY })).toBeNull();
    expect(parseBudgetFeedbackInput({ transactionId: 0 })).toBeNull();
    expect(parseBudgetFeedbackInput({ categoryId: 3, date: "2027-1-5" })).toBeNull();
    expect(parseBudgetFeedbackInput({ categoryId: 3, date: "not a date" })).toBeNull();
    // A date alone says nothing: the flows always name the expense somehow.
    expect(parseBudgetFeedbackInput({ date: "2027-01-15" })).toBeNull();
  });
});

describe("the feedback after recording (loadBudgetFeedback), monthly", () => {
  it("tells what the just-recorded category still leaves, on the Budget page's own figures", async () => {
    const ctx = await setup({ groceriesBudget: 500_000 });
    await expense(ctx.db, ctx.s, { categoryId: ctx.groceries.id, amount: 250_000 });
    await expense(ctx.db, ctx.s, { categoryId: ctx.groceries.id, amount: 150_000 });
    const page = await overview();
    // The Budget page's row for the category — what the feedback must agree with.
    expect(page.categories.find((c) => c.categoryId === ctx.groceries.id)).toMatchObject({ budget: 500_000, spent: 400_000 });
    expect(page).toMatchObject({ from: "2027-01-01", to: "2027-01-31", daysLeft: 17 });
    const { loadBudgetFeedback } = await import("@/lib/budget-feedback");
    expect(await loadBudgetFeedback(ctx.groceries.id, { date: "2027-01-15" })).toEqual({
      categoryId: ctx.groceries.id,
      name: "Mercado",
      left: 100_000,
      over: 0,
      until: page.to,
      days: page.daysLeft,
    });
  });

  it("says by how much the category is over, and nothing without a budget", async () => {
    const ctx = await setup({ groceriesBudget: 500_000 });
    await expense(ctx.db, ctx.s, { categoryId: ctx.groceries.id, amount: 620_000 });
    const { loadBudgetFeedback } = await import("@/lib/budget-feedback");
    expect(await loadBudgetFeedback(ctx.groceries.id, { date: "2027-01-15" })).toMatchObject({ left: 0, over: 120_000 });
    expect(await loadBudgetFeedback(ctx.transport.id, { date: "2027-01-15" })).toBeNull();
  });

  it("reports the parent's budget for a subcategory without its own", async () => {
    const ctx = await setup({ homeBudget: 800_000 });
    await expense(ctx.db, ctx.s, { categoryId: ctx.rent.id, amount: 200_000 });
    const page = await overview();
    // The parent's row rolled the child's spend in, exactly as the Budget page shows it.
    expect(page.categories.find((c) => c.categoryId === ctx.home.id)).toMatchObject({ budget: 800_000, spent: 200_000 });
    const { loadBudgetFeedback } = await import("@/lib/budget-feedback");
    expect(await loadBudgetFeedback(ctx.rent.id, { date: "2027-01-15" })).toEqual({
      categoryId: ctx.home.id,
      name: "Hogar",
      left: 600_000,
      over: 0,
      until: page.to,
      days: page.daysLeft,
    });
  });

  it("says nothing for an expense outside the period, excluded from reports, or a reimbursement", async () => {
    const ctx = await setup({ groceriesBudget: 500_000 });
    const { loadBudgetFeedback, loadBudgetFeedbackForTransaction } = await import("@/lib/budget-feedback");
    // Outside the current financial month: a past or a future date changed no budget.
    expect(await loadBudgetFeedback(ctx.groceries.id, { date: "2026-12-20" })).toBeNull();
    expect(await loadBudgetFeedback(ctx.groceries.id, { date: "2027-02-05" })).toBeNull();
    // Excluded from reports and reimbursements never touched the budget either.
    expect(await loadBudgetFeedback(ctx.groceries.id, { date: "2027-01-15", excluded: true })).toBeNull();
    expect(await loadBudgetFeedback(ctx.groceries.id, { date: "2027-01-15", reimbursement: true })).toBeNull();
    // The Needs review path loads the row itself: same rules, straight from the row.
    const excluded = await expense(ctx.db, ctx.s, { categoryId: ctx.groceries.id, amount: 100_000, excluded: true });
    expect(await loadBudgetFeedbackForTransaction(excluded.id)).toBeNull();
    const back = await expense(ctx.db, ctx.s, { categoryId: ctx.groceries.id, amount: 100_000, reimbursement: true });
    expect(await loadBudgetFeedbackForTransaction(back.id)).toBeNull();
    const outside = await expense(ctx.db, ctx.s, { categoryId: ctx.groceries.id, amount: 100_000, date: "2026-12-20" });
    expect(await loadBudgetFeedbackForTransaction(outside.id)).toBeNull();
    const inPeriod = await expense(ctx.db, ctx.s, { categoryId: ctx.groceries.id, amount: 100_000 });
    expect(await loadBudgetFeedbackForTransaction(inPeriod.id)).toMatchObject({ left: 400_000, days: 17 });
  });
});

describe("the feedback after recording, weekly", () => {
  it("uses the Monday–Sunday week, on the Budget page's own figures", async () => {
    const ctx = await setup({ groceriesBudget: 500_000 });
    const { db, s } = ctx;
    await db.insert(s.budgets).values({ amount: 5_000_000, period: "weekly", active: true });
    await expense(db, s, { categoryId: ctx.groceries.id, amount: 150_000, date: "2027-01-13" });
    const page = await overview();
    // 15 January 2027 is a Friday: the weekly period is Monday 11 – Sunday 17.
    expect(page).toMatchObject({ from: "2027-01-11", to: "2027-01-17", daysLeft: 3 });
    expect(page.categories.find((c) => c.categoryId === ctx.groceries.id)).toMatchObject({ budget: 500_000, spent: 150_000 });
    const { loadBudgetFeedback } = await import("@/lib/budget-feedback");
    expect(await loadBudgetFeedback(ctx.groceries.id, { date: "2027-01-13" })).toEqual({
      categoryId: ctx.groceries.id,
      name: "Mercado",
      left: 350_000,
      over: 0,
      until: "2027-01-17",
      days: 3,
    });
    // Next Monday already belongs to the next week: nothing to say about this one.
    expect(await loadBudgetFeedback(ctx.groceries.id, { date: "2027-01-18" })).toBeNull();
  });
});

describe("the gathering behind the notices (budgetInput)", () => {
  it("reports the period's categories with the Budget page's own figures", async () => {
    const ctx = await setup({ groceriesBudget: 500_000, homeBudget: 800_000 });
    await expense(ctx.db, ctx.s, { categoryId: ctx.groceries.id, amount: 400_000 });
    await expense(ctx.db, ctx.s, { categoryId: ctx.rent.id, amount: 200_000 });
    const page = await overview();
    const { budgetInput } = await import("@/lib/notifications");
    const input = await budgetInput();
    expect(input?.from).toBe(page.from);
    // Only the budgeted categories, with the screen's numbers: Mercado's own budget,
    // and Hogar's row with the subcategory's spend rolled in.
    expect(input?.categories.find((c) => c.categoryId === ctx.groceries.id)).toEqual({
      categoryId: ctx.groceries.id,
      name: "Mercado",
      limit: 500_000,
      spent: 400_000,
    });
    expect(input?.categories.find((c) => c.categoryId === ctx.home.id)).toMatchObject({ limit: 800_000, spent: 200_000 });
    expect(input?.categories.some((c) => c.categoryId === ctx.transport.id)).toBe(false);
    // Straight into the pure rule: 80 % is near the limit, on the same numbers (Hogar is
    // only at 25 %, so it stays quiet).
    const { budgetNotices } = await import("@/lib/notification-rules");
    expect(budgetNotices(input).map((n) => n.kind)).toEqual(["budgetNearLimit"]);
    expect(budgetNotices(input).every((n) => n.subject.endsWith(`:${page.from}`))).toBe(true);
  });

  it("names the period the same way for a weekly budget", async () => {
    const ctx = await setup({ groceriesBudget: 500_000 });
    await ctx.db.insert(ctx.s.budgets).values({ amount: 5_000_000, period: "weekly", active: true });
    await expense(ctx.db, ctx.s, { categoryId: ctx.groceries.id, amount: 400_000, date: "2027-01-12" });
    const { budgetInput } = await import("@/lib/notifications");
    const input = await budgetInput();
    expect(input?.from).toBe("2027-01-11");
    expect(input?.categories.find((c) => c.categoryId === ctx.groceries.id)).toMatchObject({ limit: 500_000, spent: 400_000 });
  });
});