// A spending expense can be filed in another budget month by hand (docs/money-semantics.md,
// lib/funding-month.ts): it counts in that month's budget and totals while its real date
// keeps balances and reconciliations right. Automatic recalculation never moves it.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth", () => ({
  requireAuth: async () => null,
  getCurrentUser: async () => ({ id: 1 }),
}));

vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 11, 30, 12));

const ACCOUNT = "00000000001";
const FM = { defaultStartDay: 1, overrides: {}, weekendRollback: false };
const DECEMBER = { from: "2026-12-01", to: "2026-12-31" };
const JANUARY = { from: "2027-01-01", to: "2027-01-31" };
const AMOUNT = 50_000;

let foodId = 0;
let salaryId = 0;
let savingsId = 0;

const send = (method: "POST" | "PATCH", body: unknown) =>
  new NextRequest("http://arca.test/api/transactions", { method, body: JSON.stringify(body) });

beforeAll(() => migrateTestDb());
beforeEach(async () => {
  await clearFixtures();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const { sql } = await import("drizzle-orm");
  await db.run(sql.raw("DELETE FROM activity_log"));
  // The mocked session is user 1: the change log's rows point at it.
  await db.insert(s.users).values({ id: 1, email: "owner@example.test", name: "Owner", passwordHash: "x" }).onConflictDoNothing();
  await db.insert(s.banks).values({ accountNumber: ACCOUNT, displayName: "Ahorros Ejemplo", cardType: "debitcard" });
  const [food, salary, savings] = await db
    .insert(s.categories)
    .values([
      { name: "Mercado", group: "", budgetType: "nodig" },
      { name: "Salario", group: "income", configKey: "Salary" },
      { name: "Ahorro", group: "savings", budgetType: "sparen" },
    ])
    .returning();
  foodId = food.id;
  salaryId = salary.id;
  savingsId = savings.id;
});
afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});

async function insertExpense(extra: Record<string, unknown> = {}): Promise<number> {
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const [row] = await db
    .insert(s.transactions)
    .values({
      date: "2026-12-30",
      direction: "expense",
      type: "variabel",
      amount: AMOUNT,
      description: "SUPERMERCADO EJEMPLO",
      categoryId: foodId,
      account: ACCOUNT,
      source: "manual",
      ...extra,
    })
    .returning();
  return row.id;
}

async function insertIncome(extra: Record<string, unknown> = {}): Promise<number> {
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const [row] = await db
    .insert(s.transactions)
    .values({
      date: "2026-12-30",
      direction: "income",
      type: "inkomen",
      amount: AMOUNT,
      description: "INGRESO EJEMPLO",
      categoryId: salaryId,
      account: ACCOUNT,
      source: "manual",
      ...extra,
    })
    .returning();
  return row.id;
}

async function stored(id: number) {
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const { eq } = await import("drizzle-orm");
  return (await db.select().from(s.transactions).where(eq(s.transactions.id, id)))[0];
}

describe("manual budget month on a spending expense", () => {
  it("counts a 30 December expense in January's budget and totals, keeping its real date", async () => {
    const id = await insertExpense();
    const { PATCH } = await import("@/app/api/transactions/route");
    const res = await PATCH(send("PATCH", { id, fundsMonth: "2027-01", fundsMonthManual: true }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ fundsMonth: "2027-01", fundsMonthManual: true, date: "2026-12-30" });

    const { getMoneyTotals, loadMovements } = await import("@/lib/money-flow");
    expect((await getMoneyTotals(DECEMBER)).spent).toBe(0);
    expect((await getMoneyTotals(JANUARY)).spent).toBe(AMOUNT);

    const decemberMovements = await loadMovements(DECEMBER);
    expect(decemberMovements.movements).toEqual([]);
    const januaryMovements = (await loadMovements(JANUARY)).movements;
    expect(januaryMovements).toHaveLength(1);
    expect(januaryMovements[0]).toMatchObject({
      transactionId: id,
      date: "2026-12-30",
      periodDate: "2027-01-01",
      fundsMonth: "2027-01",
      fundsMonthManual: true,
      kind: "needs",
    });

    const { getBudgetData } = await import("@/lib/budget-data");
    const decemberBudget = await getBudgetData("2026-12", FM);
    const januaryBudget = await getBudgetData("2027-01", FM);
    expect(decemberBudget.byBudgetType.nodig).toBe(0);
    expect(decemberBudget.targetRows.find((r) => r.categoryId === foodId)?.actual).toBe(0);
    expect(januaryBudget.byBudgetType.nodig).toBe(AMOUNT);
    expect(januaryBudget.targetRows.find((r) => r.categoryId === foodId)?.actual).toBe(AMOUNT);

    const { getHomeData } = await import("@/app/_home/load-home");
    expect((await getHomeData(DECEMBER.from, DECEMBER.to, FM)).spent).toBe(0);
    expect((await getHomeData(JANUARY.from, JANUARY.to, FM)).spent).toBe(AMOUNT);

    const { getBankBalances } = await import("@/lib/account-balances");
    const before = await getBankBalances({ through: "2026-12-29" });
    const onDate = await getBankBalances({ through: "2026-12-30" });
    expect(Number(before[0].balance)).toBe(0);
    expect(Number(onDate[0].balance)).toBe(-AMOUNT);
  });

  it("clearing the override puts the expense back in December", async () => {
    const id = await insertExpense({ fundsMonth: "2027-01", fundsMonthManual: true });
    const { PATCH } = await import("@/app/api/transactions/route");
    const res = await PATCH(send("PATCH", { id, fundsMonth: null, fundsMonthManual: false }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ fundsMonth: null, fundsMonthManual: false });
    const { getMoneyTotals } = await import("@/lib/money-flow");
    expect((await getMoneyTotals(DECEMBER)).spent).toBe(AMOUNT);
    expect((await getMoneyTotals(JANUARY)).spent).toBe(0);
  });

  it("recalculation preserves a hand-picked expense month and clears a stale non-manual one", async () => {
    const manualId = await insertExpense({ fundsMonth: "2027-01", fundsMonthManual: true });
    const staleId = await insertExpense({ date: "2026-12-29", fundsMonth: "2027-01", fundsMonthManual: false });
    const { recalculateAllIncomeFundsMonths } = await import("@/lib/funding-month");
    await recalculateAllIncomeFundsMonths();
    expect(await stored(manualId)).toMatchObject({ fundsMonth: "2027-01", fundsMonthManual: true });
    expect(await stored(staleId)).toMatchObject({ fundsMonth: null, fundsMonthManual: false });
  });

  it("refuses a funds month on internal transfers and reimbursements", async () => {
    const { PATCH, POST } = await import("@/app/api/transactions/route");
    const transferId = await insertExpense({ isManualTransfer: true });
    expect((await PATCH(send("PATCH", { id: transferId, fundsMonth: "2027-01", fundsMonthManual: true }))).status).toBe(400);
    const reimbursementId = await insertIncome({ categoryId: null, isReimbursement: true });
    expect((await PATCH(send("PATCH", { id: reimbursementId, fundsMonth: "2027-01", fundsMonthManual: true }))).status).toBe(400);
    const postTransfer = await POST(send("POST", {
      date: "2026-12-30",
      description: "Traspaso ejemplo",
      amount: AMOUNT,
      direction: "expense",
      type: "variabel",
      isManualTransfer: true,
      fundsMonth: "2027-01",
      fundsMonthManual: true,
    }));
    expect(postTransfer.status).toBe(400);
    const postReimbursement = await POST(send("POST", {
      date: "2026-12-30",
      description: "Devolución ejemplo",
      amount: AMOUNT,
      direction: "income",
      type: "inkomen",
      isReimbursement: true,
      fundsMonth: "2027-01",
      fundsMonthManual: true,
    }));
    expect(postReimbursement.status).toBe(400);
  });

  it("rejects a non-manual funds month on an expense and ignores a stale one when reading", async () => {
    const { PATCH, POST } = await import("@/app/api/transactions/route");
    const id = await insertExpense({ date: "2026-11-30" });
    expect((await PATCH(send("PATCH", { id, fundsMonth: "2027-01" }))).status).toBe(400);
    expect((await POST(send("POST", {
      date: "2026-12-30",
      description: "Compra ejemplo",
      amount: AMOUNT,
      direction: "expense",
      type: "variabel",
      fundsMonth: "2027-01",
    }))).status).toBe(400);

    const staleId = await insertExpense({ date: "2026-12-30", fundsMonth: "2027-01", fundsMonthManual: false });
    const { getMoneyTotals, loadMovements } = await import("@/lib/money-flow");
    expect((await getMoneyTotals(DECEMBER)).spent).toBe(AMOUNT);
    expect((await getMoneyTotals(JANUARY)).spent).toBe(0);
    expect((await loadMovements(JANUARY)).movements).toEqual([]);
    const december = (await loadMovements(DECEMBER)).movements;
    expect(december).toHaveLength(1);
    expect(december[0]).toMatchObject({ transactionId: staleId, fundsMonth: null, periodDate: "2026-12-30" });
  });

  it("flipping an automatic income to an expense clears the funds month instead of keeping it", async () => {
    const id = await insertIncome({ fundsMonth: "2027-01", fundsMonthManual: false });
    const { PATCH } = await import("@/app/api/transactions/route");
    const res = await PATCH(send("PATCH", { id, direction: "expense" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ direction: "expense", fundsMonth: null, fundsMonthManual: false });
    expect(await stored(id)).toMatchObject({ direction: "expense", fundsMonth: null, fundsMonthManual: false });
    const { getMoneyTotals } = await import("@/lib/money-flow");
    expect((await getMoneyTotals(DECEMBER)).spent).toBe(AMOUNT);
    expect((await getMoneyTotals(JANUARY)).spent).toBe(0);
  });

  it("rowCountsInPeriod places a manual expense in its budget month only", async () => {
    const { rowCountsInPeriod } = await import("@/lib/funding-month-rule");
    const row = { date: "2026-12-30", direction: "expense", fundsMonth: "2027-01", fundsMonthManual: true };
    expect(rowCountsInPeriod(row, DECEMBER.from, DECEMBER.to, FM)).toBe(true);
    expect(rowCountsInPeriod(row, JANUARY.from, JANUARY.to, FM)).toBe(true);
    expect(rowCountsInPeriod({ ...row, fundsMonthManual: false }, JANUARY.from, JANUARY.to, FM)).toBe(false);
    expect(rowCountsInPeriod({ ...row, isReimbursement: true }, JANUARY.from, JANUARY.to, FM)).toBe(false);
    expect(rowCountsInPeriod({ ...row, isInternalTransfer: true }, JANUARY.from, JANUARY.to, FM)).toBe(false);
  });

  it("an expense only moves to another month with the hand-picked flag", async () => {
    const { rowCountsInPeriod } = await import("@/lib/funding-month-rule");
    const row = { date: "2026-12-30", direction: "expense", fundsMonth: "2027-01" };
    // No flag at all (or false) is not a hand-pick: a stored month never moves spending.
    expect(rowCountsInPeriod(row, JANUARY.from, JANUARY.to, FM)).toBe(false);
    expect(rowCountsInPeriod({ ...row, fundsMonthManual: undefined }, JANUARY.from, JANUARY.to, FM)).toBe(false);
    expect(rowCountsInPeriod({ ...row, fundsMonthManual: false }, JANUARY.from, JANUARY.to, FM)).toBe(false);
    expect(rowCountsInPeriod({ ...row, fundsMonthManual: true }, JANUARY.from, JANUARY.to, FM)).toBe(true);
    // Income keeps its stored month, hand-picked or not.
    expect(rowCountsInPeriod({ date: "2026-12-30", direction: "income", fundsMonth: "2027-01" }, JANUARY.from, JANUARY.to, FM)).toBe(true);
  });

  it("a savings expense takes no budget month", async () => {
    const { PATCH, POST } = await import("@/app/api/transactions/route");
    const id = await insertExpense({ categoryId: savingsId });
    const res = await PATCH(send("PATCH", { id, fundsMonth: "2027-01", fundsMonthManual: true }));
    expect(res.status).toBe(400);
    expect(await stored(id)).toMatchObject({ fundsMonth: null, fundsMonthManual: false });
    const post = await POST(send("POST", {
      date: "2026-12-30",
      description: "Ahorro ejemplo",
      amount: AMOUNT,
      direction: "expense",
      type: "variabel",
      categoryId: savingsId,
      fundsMonth: "2027-01",
      fundsMonthManual: true,
    }));
    expect(post.status).toBe(400);
  });

  it("moving an expense into a savings category clears its budget month", async () => {
    const { PATCH } = await import("@/app/api/transactions/route");
    const id = await insertExpense({ fundsMonth: "2027-01", fundsMonthManual: true });
    const res = await PATCH(send("PATCH", { id, categoryId: savingsId }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ categoryId: savingsId, fundsMonth: null, fundsMonthManual: false });
    expect(await stored(id)).toMatchObject({ fundsMonth: null, fundsMonthManual: false });
    // The change goes in the log, like any other funds-month change.
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const entries = await db.select().from(s.activityLog);
    expect(entries.some((e) => e.kind === "fundsMonthChanged")).toBe(true);
  });

  it("a bulk update refuses a funds month", async () => {
    const { PATCH } = await import("@/app/api/transactions/route");
    const id = await insertExpense();
    const res = await PATCH(send("PATCH", { ids: [id], fundsMonth: "2027-01", fundsMonthManual: true }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "Funds month must be updated one transaction at a time." });
    expect(await stored(id)).toMatchObject({ fundsMonth: null, fundsMonthManual: false });
  });

  it("a bulk update that flips the direction clears the funds month of the rows that changed", async () => {
    const { PATCH } = await import("@/app/api/transactions/route");
    const income = await insertIncome({ fundsMonth: "2027-01", fundsMonthManual: true });
    const expense = await insertExpense();
    const res = await PATCH(send("PATCH", { ids: [income, expense], direction: "expense" }));
    expect(res.status).toBe(200);
    expect(await stored(income)).toMatchObject({ direction: "expense", fundsMonth: null, fundsMonthManual: false });
    expect(await stored(expense)).toMatchObject({ direction: "expense", fundsMonth: null, fundsMonthManual: false });
  });

  it("a split expense with a hand-picked month moves every spending part to it", async () => {
    const { PATCH } = await import("@/app/api/transactions/route");
    const id = await insertExpense();
    const split = await PATCH(send("PATCH", {
      id,
      splits: [
        { amount: 25_000, categoryId: foodId, position: 0 },
        { amount: 25_000, categoryId: foodId, position: 1 },
      ],
    }));
    expect(split.status).toBe(200);
    const picked = await PATCH(send("PATCH", { id, fundsMonth: "2027-01", fundsMonthManual: true }));
    expect(picked.status).toBe(200);

    const { loadMovements } = await import("@/lib/money-flow");
    expect((await loadMovements(DECEMBER)).movements).toEqual([]);
    const january = (await loadMovements(JANUARY)).movements;
    expect(january).toHaveLength(2);
    for (const movement of january) {
      expect(movement).toMatchObject({ transactionId: id, kind: "needs", fundsMonth: "2027-01", periodDate: "2027-01-01" });
    }
  });
});
