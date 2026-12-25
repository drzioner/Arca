import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.useFakeTimers({ toFake: ["Date"] });

const FM = { defaultStartDay: 1, overrides: {}, weekendRollback: false };
const SAVINGS = "00000000009";

beforeAll(() => migrateTestDb());
afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});

async function setup() {
  await clearFixtures();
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
  const [benefits] = await db.insert(s.categories).values({ name: "Beneficios", group: "income", configKey: "Benefits" }).returning();
  const [groceries] = await db.insert(s.categories).values({ name: "Mercado", group: "variable", budgetType: "nodig" }).returning();
  const [loans] = await db.insert(s.categories).values({ name: "Préstamos", group: "variable", budgetType: "schulden", configKey: "Loans" }).returning();
  const [bank] = await db.insert(s.banks).values({
    accountNumber: SAVINGS, displayName: "Ahorros", cardType: "savings",
    startingBalance: 1_000_000, startingDate: "2026-12-01", startingIncludesDay: true,
  }).returning();
  return { db, s, salary, benefits, groceries, loans, bank };
}

describe("free money review fixes", () => {
  beforeEach(() => vi.setSystemTime(new Date(2027, 0, 15, 12)));

  it("returns null when the forecast has no starting balance", async () => {
    const { db, s, salary } = await setup();
    await db.update(s.banks).set({ startingBalance: null });
    await db.insert(s.recurringItems).values({
      name: "Nómina", type: "income", amount: 2_000_000, frequency: "monthly", dueDay: 30,
      startDate: "2026-01-30", categoryId: salary.id, matchPattern: "NOMINA",
    });
    const { getFreeMoneyState } = await import("@/lib/free-money");
    expect(await getFreeMoneyState(FM)).toBeNull();
  });

  it("keeps a salary that funds the next month when finding the last payday", async () => {
    vi.setSystemTime(new Date(2026, 11, 31, 12));
    const { db, s, salary } = await setup();
    await db.update(s.banks).set({ startingDate: "2026-12-01" });
    await db.insert(s.recurringItems).values({
      name: "Nómina", type: "income", amount: 2_000_000, frequency: "monthly", dueDay: 30,
      startDate: "2026-01-30", categoryId: salary.id, matchPattern: "NOMINA",
    });
    await db.insert(s.transactions).values({
      date: "2026-12-30", direction: "income", type: "variabel", amount: 2_000_000, description: "PAGO NOMINA",
      account: SAVINGS, categoryId: salary.id, source: "bank", importHash: "salary-dec",
      fundsMonth: "2027-01", fundsMonthManual: false,
    });
    const { getFreeMoneyState } = await import("@/lib/free-money");
    const state = (await getFreeMoneyState(FM))!;
    expect(state.since).toBe("2026-12-30");
    expect(state.until).toBe("2027-01-30");
  });

  it("treats an unpaid salary overdue by up to 10 days as the next payday tomorrow", async () => {
    vi.setSystemTime(new Date(2027, 0, 5, 12));
    const { db, s, salary } = await setup();
    await db.insert(s.recurringItems).values({
      name: "Nómina", type: "income", amount: 2_000_000, frequency: "monthly", dueDay: 30,
      startDate: "2026-01-30", categoryId: salary.id, matchPattern: "NOMINA",
    });
    await db.insert(s.transactions).values({
      date: "2026-11-30", direction: "income", type: "variabel", amount: 2_000_000, description: "PAGO NOMINA",
      account: SAVINGS, categoryId: salary.id, source: "bank", importHash: "salary-nov",
    });
    const { getFreeMoneyState } = await import("@/lib/free-money");
    const state = (await getFreeMoneyState(FM))!;
    expect(state.since).toBe("2026-11-30");
    expect(state.until).toBe("2027-01-06");
  });

  it("uses only Salary-category income for the last payday", async () => {
    const { db, s, salary, benefits } = await setup();
    await db.insert(s.recurringItems).values([
      { name: "Nómina", type: "income", amount: 2_000_000, frequency: "monthly", dueDay: 30, startDate: "2026-01-30", categoryId: salary.id, matchPattern: "NOMINA" },
      { name: "Beneficio", type: "income", amount: 200_000, frequency: "monthly", dueDay: 10, startDate: "2026-01-10", categoryId: benefits.id, matchPattern: "BENEFICIO" },
    ]);
    await db.insert(s.transactions).values([
      { date: "2026-12-30", direction: "income", type: "variabel", amount: 2_000_000, description: "PAGO NOMINA", account: SAVINGS, categoryId: salary.id, source: "bank", importHash: "s1" },
      { date: "2027-01-10", direction: "income", type: "variabel", amount: 200_000, description: "BENEFICIO", account: SAVINGS, categoryId: benefits.id, source: "bank", importHash: "b1" },
    ]);
    const { getFreeMoneyState } = await import("@/lib/free-money");
    const state = (await getFreeMoneyState(FM))!;
    expect(state.since).toBe("2026-12-30");
  });

  it("counts today's spending when today is the payday date and salary has not arrived", async () => {
    vi.setSystemTime(new Date(2027, 0, 30, 12));
    const { db, s, salary, groceries } = await setup();
    await db.insert(s.recurringItems).values({
      name: "Nómina", type: "income", amount: 2_000_000, frequency: "monthly", dueDay: 30,
      startDate: "2026-01-30", categoryId: salary.id, matchPattern: "NOMINA",
    });
    await db.insert(s.transactions).values([
      { date: "2026-12-30", direction: "income", type: "variabel", amount: 2_000_000, description: "PAGO NOMINA", account: SAVINGS, categoryId: salary.id, source: "bank", importHash: "s1" },
      { date: "2027-01-30", direction: "expense", type: "variabel", amount: 50_000, description: "SUPERMERCADO", account: SAVINGS, categoryId: groceries.id, source: "bank", importHash: "g1" },
    ]);
    await db.insert(s.budgetTargets).values({ year: 0, month: 0, categoryId: groceries.id, targetAmount: 500_000 });
    const { getFreeMoneyState } = await import("@/lib/free-money");
    const state = (await getFreeMoneyState(FM))!;
    expect(state.until).toBe("2027-01-30");
    expect(state.breakdown.categories.find((c) => c.categoryId === groceries.id)).toMatchObject({ spent: 50_000, left: 450_000 });
  });

  it("includes overdue/unrecorded bills in the cycle, with unrecorded only after the balance date", async () => {
    const { db, s, salary } = await setup();
    await db.update(s.banks).set({ startingDate: "2027-01-12" });
    await db.insert(s.recurringItems).values({
      name: "Nómina", type: "income", amount: 2_000_000, frequency: "monthly", dueDay: 30,
      startDate: "2026-01-30", categoryId: salary.id, matchPattern: "NOMINA",
    });
    await db.insert(s.transactions).values({
      date: "2026-12-30", direction: "income", type: "variabel", amount: 2_000_000, description: "PAGO NOMINA",
      account: SAVINGS, categoryId: salary.id, source: "bank", importHash: "s1",
    });
    const [oldUnrecorded, recentUnrecorded, overdueUnpaid] = await db.insert(s.recurringItems).values([
      { name: "Viejo", type: "bill", amount: 100_000, frequency: "monthly", dueDay: 10, startDate: "2026-01-10" },
      { name: "Reciente", type: "bill", amount: 200_000, frequency: "monthly", dueDay: 14, startDate: "2026-01-14" },
      { name: "Atrasado", type: "bill", amount: 300_000, frequency: "monthly", dueDay: 13, startDate: "2026-01-13", matchPattern: "ATRASADO" },
    ]).returning();
    await db.insert(s.billPayments).values([
      { recurringItemId: oldUnrecorded.id, month: "2027-01" },
      { recurringItemId: recentUnrecorded.id, month: "2027-01" },
    ]);
    expect(overdueUnpaid.id).toBeGreaterThan(0);
    const { getFreeMoneyState } = await import("@/lib/free-money");
    const state = (await getFreeMoneyState(FM))!;
    expect(state.bills).toBe(300_000 + 200_000);
  });

  it("attributes an unlinked loan instalment to the Loans category", async () => {
    const { db, s, loans } = await setup();
    await db.insert(s.debts).values({
      name: "Crédito", direction: "owe", startingBalance: 1_000_000, minimumPayment: 100_000,
      startMonth: "2026-11", startDate: "2026-11-01", balanceDate: "2026-12-01", interestRate: 12,
    });
    const { getBillStatuses, UPCOMING_TYPES } = await import("@/lib/bill-status");
    const statuses = await getBillStatuses("2027-01", FM, UPCOMING_TYPES);
    const debt = statuses.find((x) => x.source === "debt")!;
    expect(debt.item.categoryId).toBe(loans.id);
  });
});
