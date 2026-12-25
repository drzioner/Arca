// One category, one merchant, one name: the figures of a detail, a settings list and an
// endpoint are the ones Home adds up (src/lib/money-flow.ts), with parts, shared costs,
// own money and everything left out. Every name and amount is made up.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth", () => ({ requireAuth: async () => null, getCurrentUser: async () => null }));
vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 5, 30, 12));

const FM = { defaultStartDay: 1, overrides: {}, weekendRollback: false };
const JUNE = { from: "2026-06-01", to: "2026-06-30" };
const id: Record<string, number> = {};

beforeAll(async () => {
  migrateTestDb();
  await clearFixtures();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  await db.insert(s.appSettings).values({ key: "shared_cost_mode", value: "net" });
  const category = async (key: string, group: string, budgetType: string | null) => {
    id[key] = (await db.insert(s.categories).values({ name: key, group, budgetType }).returning())[0].id;
  };
  await category("food", "", "nodig");
  await category("fun", "", "willen");
  await category("pay", "income", null);
  await category("pot", "savings", "sparen");
  id.shop = (await db.insert(s.merchants).values({ name: "Tienda", normalizedKey: "tienda" }).returning())[0].id;

  const add = async (day: number, amount: number, values: Partial<typeof s.transactions.$inferInsert>) =>
    (await db.insert(s.transactions).values({ date: `2026-06-${String(day).padStart(2, "0")}`, direction: "expense", type: "variabel", amount, description: "TIENDA EJEMPLO", merchantId: id.shop, ...values }).returning())[0].id;
  // Monday the 1st, 100 in two parts, nothing filed on the whole.
  const split = await add(1, 100, {});
  await db.insert(s.transactionSplits).values([{ transactionId: split, amount: 60, categoryId: id.food, position: 0 }, { transactionId: split, amount: 40, categoryId: id.fun, position: 1 }]);
  // Half of 80 comes back.
  await add(2, 80, { categoryId: id.food, sharedWithCount: 2, expectedReimbursement: 40 });
  await add(3, 7, { categoryId: id.food });
  await add(10, 9, { categoryId: id.food });
  // None of these is spent.
  await add(4, 500, { categoryId: id.food, excludeFromReports: true });
  await add(5, 600, { categoryId: id.food, isManualTransfer: true });
  await add(6, 30, { direction: "income", categoryId: id.pay, isReimbursement: true });
  await add(7, 1000, { direction: "income", categoryId: id.pay, description: "EMPRESA EJEMPLO", merchantId: null });
  await add(8, 200, { categoryId: id.pot, description: "BOLSILLO EJEMPLO", merchantId: null });
  await add(9, 50, { direction: "income", categoryId: id.pot, description: "BOLSILLO EJEMPLO", merchantId: null });
});
afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});

// food 60 + 40 + 7 + 9, fun 40.
const FOOD = 116;
const FUN = 40;

describe("one source for every figure", () => {
  it("a category filter takes the parts filed there, and only those", async () => {
    const { getMoneyTotals, loadMovements } = await import("@/lib/money-flow");
    expect((await getMoneyTotals(JUNE)).spent).toBe(FOOD + FUN);
    expect((await getMoneyTotals({ ...JUNE, categoryIds: [id.food] })).spent).toBe(FOOD);
    expect((await getMoneyTotals({ ...JUNE, categoryIds: [id.fun] })).spent).toBe(FUN);
    expect((await loadMovements({ ...JUNE, categoryIds: [id.fun] })).rows).toHaveLength(1);
  });

  it("Settings › Categories", async () => {
    const { getCategoryMonthTotals } = await import("@/lib/category-month-totals");
    expect((await getCategoryMonthTotals()).totals).toEqual({ [id.food]: FOOD, [id.fun]: FUN, [id.pay]: 1000, [id.pot]: 150 });
  });

  it("a category's detail", async () => {
    const { getCategoryDetail } = await import("@/lib/category-detail");
    const detail = async (key: string, direction: "income" | "expense" = "expense") => (await getCategoryDetail(id[key], JUNE.from, JUNE.to, 30, "month", direction))!;
    expect((await detail("food")).spent).toBe(FOOD);
    expect((await detail("food")).avgChart!.at(-1)).toEqual({ key: "2026-06", amount: FOOD });
    expect((await detail("fun")).spent).toBe(FUN);
    // Somebody paying their share back is not income.
    expect((await detail("pay", "income")).spent).toBe(1000);
    expect((await detail("pot")).spent).toBe(150);
  });

  it("a merchant's detail and the merchants list are what Insights calls spent there", async () => {
    const { getOverviewData } = await import("@/app/reports/load-overview");
    const { getMerchantDetail } = await import("@/lib/merchant-detail");
    const { listMerchants } = await import("@/lib/merchants");
    const overview = await getOverviewData(JUNE.from, JUNE.to, FM);
    const detail = (await getMerchantDetail(id.shop))!;
    expect(overview.topMerchants).toMatchObject([{ name: "Tienda", total: FOOD + FUN, visits: 4 }]);
    expect(detail).toMatchObject({ totalSpent: FOOD + FUN, visitCount: 4, largestPurchase: 100 });
    expect(detail.categories.map((c) => [c.categoryId, c.amount])).toEqual([[id.food, FOOD], [id.fun, FUN]]);
    expect(detail.recent.map((v) => v.amount)).toEqual([9, 7, 40, 100]);
    expect((await listMerchants()).map((m) => m.totalSpent)).toEqual([FOOD + FUN]);
  });

  it("/api/merchant-stats", async () => {
    const { GET } = await import("@/app/api/merchant-stats/route");
    const stats = async (query: string) => (await GET(new NextRequest(`http://localhost:3000/api/merchant-stats?${query}`))).json();
    expect((await stats("q=TIENDA&direction=expense")).total).toBe(FOOD + FUN);
    expect((await stats("q=EMPRESA&direction=income")).total).toBe(1000);
    expect((await stats("q=TIENDA&direction=income")).total).toBe(0);
    expect((await stats("q=BOLSILLO&direction=expense")).total).toBe(0);
  });

  it("Insights counts a split purchase as one: the largest, and the busiest day", async () => {
    const { getOverviewData } = await import("@/app/reports/load-overview");
    const { largest, popularDayIdx } = await getOverviewData(JUNE.from, JUNE.to, FM);
    expect(largest).toMatchObject({ amount: 100, date: "2026-06-01" });
    // Wednesday saw two purchases; Monday one, in two parts.
    expect(popularDayIdx).toBe(2);
  });
});
