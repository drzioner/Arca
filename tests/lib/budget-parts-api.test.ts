// The budget part at the edges: what the APIs accept and store, and what the forecast
// counts as commitments, against a throwaway database.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("@/lib/auth", () => ({ requireAuth: async () => null, getCurrentUser: async () => null }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next-intl/server", () => ({ getLocale: async () => "en", getTranslations: async () => (key: string) => key }));

beforeAll(() => migrateTestDb());
beforeEach(() => clearFixtures());
afterAll(() => removeTestDb());

const send = (method: string, body: unknown) => new NextRequest("http://arca.test/api", { method, body: JSON.stringify(body) });

async function tables() {
  const { db } = await import("@/db");
  return { db, s: await import("@/db/schema") };
}

async function addCategories() {
  const { db, s } = await tables();
  const [group] = await db.insert(s.categories).values({ name: "T Debts", group: "", budgetType: "schulden", isGroup: true }).returning();
  const [loans] = await db.insert(s.categories).values({ name: "T Loans", group: "", budgetType: "schulden", parentCategoryId: group.id }).returning();
  return { group, loans };
}

describe("POST /api/settings budget_strategy", () => {
  async function save(value: unknown) {
    const { POST } = await import("@/app/api/settings/route");
    return (await POST(send("POST", { key: "budget_strategy", value }))).status;
  }

  it("stores the four parts and nothing else", async () => {
    expect(await save('{ "sparen": 10, "extra": 1, "nodig": 50, "willen": 30, "schulden": 10 }')).toBe(200);
    const { db, s } = await tables();
    const [row] = await db.select().from(s.appSettings).where(eq(s.appSettings.key, "budget_strategy"));
    expect(row.value).toBe('{"nodig":50,"schulden":10,"willen":30,"sparen":10}');
  });

  it("refuses fractions, a wrong total and what isn't a strategy", async () => {
    expect(await save('{"nodig":50.5,"schulden":9.5,"willen":30,"sparen":10}')).toBe(400);
    expect(await save('{"nodig":50,"schulden":10,"willen":30,"sparen":20}')).toBe(400);
    expect(await save("nope")).toBe(400);
  });
});

describe("a budget type in a request", () => {
  it("is checked and stored in its canonical form on a category", async () => {
    const { group, loans } = await addCategories();
    const { POST, PATCH } = await import("@/app/api/categories/route");
    const created = await POST(send("POST", { name: "T New", parentCategoryId: group.id, budgetType: "Commitments" }));
    expect((await created.json()).budgetType).toBe("schulden");
    expect((await POST(send("POST", { name: "T Bad", parentCategoryId: group.id, budgetType: "luxury" }))).status).toBe(400);
    expect((await PATCH(send("PATCH", { id: loans.id, budgetType: "luxury" }))).status).toBe(400);
    expect((await PATCH(send("PATCH", { ids: [loans.id], budgetType: "luxury" }))).status).toBe(400);
    // Another field alone leaves it as it was.
    expect((await (await PATCH(send("PATCH", { id: loans.id, icon: "IconTag" }))).json()).budgetType).toBe("schulden");
  });

  it("is checked on a recurring item", async () => {
    const { POST, PATCH } = await import("@/app/api/recurring/route");
    const item = { name: "T Loan", type: "debt", amount: 100, frequency: "monthly" };
    const row = await (await POST(send("POST", { ...item, budgetType: "commitments" }))).json();
    expect(row.budgetType).toBe("schulden");
    expect((await POST(send("POST", { ...item, name: "T Bad", budgetType: "luxury" }))).status).toBe(400);
    expect((await PATCH(send("PATCH", { id: row.id, budgetType: "luxury" }))).status).toBe(400);
    expect((await (await PATCH(send("PATCH", { id: row.id, amount: 120 }))).json()).budgetType).toBe("schulden");
  });

  it("is checked on a transaction's override", async () => {
    const { db, s } = await tables();
    const [tx] = await db.insert(s.transactions).values({ date: "2026-12-01", direction: "expense", type: "variabel", amount: 10, description: "T" }).returning();
    const { PATCH } = await import("@/app/api/transactions/route");
    const override = async (budgetTypeOverride: unknown) => {
      const { status } = await PATCH(send("PATCH", { id: tx.id, budgetTypeOverride }));
      const [row] = await db.select().from(s.transactions).where(eq(s.transactions.id, tx.id));
      return [status, row.budgetTypeOverride];
    };
    expect(await override("schulden")).toEqual([200, "schulden"]);
    expect(await override("luxury")).toEqual([400, "schulden"]);
    expect(await override(null)).toEqual([200, null]);
  });
});

describe("the bill made with a debt", () => {
  it("is a commitment for a debt you owe, income for one owed to you", async () => {
    const { POST } = await import("@/app/api/debts/route");
    const debt = { startingBalance: 500, minimumPayment: 50, startMonth: "2026-12", startDate: "2026-12-01", createRecurringBill: true };
    await POST(send("POST", { ...debt, name: "T Owe", direction: "owe" }));
    await POST(send("POST", { ...debt, name: "T Owed", direction: "owed" }));
    const { db, s } = await tables();
    const bills = await db.select().from(s.recurringItems).orderBy(s.recurringItems.id);
    expect(bills.map((b) => [b.name, b.type, b.budgetType])).toEqual([["T Owe", "debt", "schulden"], ["T Owed", "income", null]]);
  });
});

describe("the forecast's commitments", () => {
  /** A 300 loan paid by a bill, a 200 loan without one, and a 100 repayment from a friend. */
  async function plan({ budget, overall }: { budget?: number; overall?: number }) {
    const { db, s } = await tables();
    const { loans } = await addCategories();
    const addItem = async (name: string, type: string, amount: number, categoryId: number | null = null) =>
      (await db.insert(s.recurringItems).values({ name, type, amount, frequency: "monthly", budgetType: type === "income" ? null : "schulden", categoryId, active: true }).returning())[0].id;
    await addItem("T Salary", "income", 3000);
    const bill = await addItem("T Loan bill", "debt", 300, loans.id);
    const back = await addItem("T Friend", "debt", 100);
    const start = { startMonth: "2020-01", startDate: "2020-01-01", balanceDate: new Date().toISOString().slice(0, 10) };
    const [a, , c] = await db.insert(s.debts).values([
      { name: "T Loan", direction: "owe", startingBalance: 9000, minimumPayment: 300, ...start },
      { name: "T Card", direction: "owe", startingBalance: 9000, minimumPayment: 200, ...start },
      { name: "T Friend", direction: "owed", startingBalance: 9000, minimumPayment: 100, ...start },
    ]).returning();
    await db.insert(s.debtRecurring).values([{ debtId: a.id, recurringItemId: bill }, { debtId: c.id, recurringItemId: back }]);
    if (budget) await db.insert(s.budgetTargets).values({ categoryId: loans.id, year: 0, month: 0, targetAmount: budget });
    if (overall) await db.insert(s.budgets).values({ amount: overall, period: "monthly", active: true });
    const { loadForecast } = await import("@/app/forecast/load-forecast");
    return (await loadForecast()).plan;
  }

  it("are the bills and the debts without one, not what is owed to you", async () => {
    expect((await plan({})).commitments).toBe(500);
  });

  it("keep the debts without a bill under an overall budget", async () => {
    const p = await plan({ overall: 2000 });
    expect(p.commitments).toBe(500);
    expect(p.debts).toBe(0); // free to spend: the overall budget pays them
  });

  it("don't count a bill again in the category budget that pays it", async () => {
    expect((await plan({ budget: 500 })).commitments).toBe(500);
  });
});
