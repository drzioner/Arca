// Debts with their own repayment terms and credit card fields through the APIs and
// loaders, against a throwaway database.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("@/lib/auth", () => ({ requireAuth: async () => null, getCurrentUser: async () => ({ id: 1 }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next-intl/server", () => ({ getLocale: async () => "en", getTranslations: async () => (key: string) => key }));

vi.useFakeTimers({ toFake: ["Date"] });

beforeAll(() => migrateTestDb());
beforeEach(async () => {
  vi.setSystemTime(new Date(2026, 11, 22, 12));
  await clearFixtures();
  const { db, s } = await tables();
  await db.delete(s.debtPayments);
});
afterAll(() => removeTestDb());

const send = (method: string, body: unknown) => new NextRequest("http://arca.test/api", { method, body: JSON.stringify(body) });

async function tables() {
  const { db } = await import("@/db");
  return { db, s: await import("@/db/schema") };
}

const LOAN = {
  name: "Loan", direction: "owe", startingBalance: 1200, minimumPayment: 100, interestRate: 12,
  startDate: "2026-12-15", startMonth: "2026-12", balanceDate: "2026-12-22", endMonth: null,
};

async function post(body: Record<string, unknown>) {
  const { POST } = await import("@/app/api/debts/route");
  return POST(send("POST", { ...LOAN, ...body }));
}
async function patch(body: Record<string, unknown>) {
  const { PATCH } = await import("@/app/api/debts/route");
  return PATCH(send("PATCH", body));
}
async function bills() {
  const { db, s } = await tables();
  return db.select().from(s.recurringItems);
}

describe("/api/debts", () => {
  it("starts the bill it creates on the first payment", async () => {
    expect((await post({ firstPaymentMonth: "2027-04", createRecurringBill: true })).status).toBe(201);
    expect((await bills())[0]).toMatchObject({ startDate: "2027-04-15", dueDay: 15, endDate: "2028-04-15" });
  });

  it("creates the same bill as before without one", async () => {
    await post({ createRecurringBill: true });
    expect((await bills())[0]).toMatchObject({ startDate: "2026-12-15", dueDay: 15, endDate: "2028-01-15" });
  });

  it("refuses repayment terms it can't use", async () => {
    expect((await post({ instalmentType: "constant_capital" })).status).toBe(400);
    expect((await post({ firstPaymentMonth: "soon" })).status).toBe(400);
    expect((await post({ termMonths: 0 })).status).toBe(400);
    expect((await post({ monthlyCharges: -1 })).status).toBe(400);
    expect((await post({ reportedPayment: -5 })).status).toBe(400);
    expect((await patch({ id: 1, rateType: "floating" })).status).toBe(400);
  });

  it("stores the contracted term, monthly charges and the bank's reported payment", async () => {
    const res = await post({ termMonths: 60, endMonth: "2031-12", monthlyCharges: 200_000, reportedPayment: 1_462_935.52 });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ termMonths: 60, endMonth: "2031-12", monthlyCharges: 200_000, reportedPayment: 1_462_935.52 });
  });

  it("keeps the first payment and start date apart when the bill's own dates are saved", async () => {
    await post({ firstPaymentMonth: "2027-04", createRecurringBill: true });
    const { db, s } = await tables();
    const { PATCH } = await import("@/app/api/recurring/route");
    const [bill] = await bills();
    await PATCH(send("PATCH", { id: bill.id, startDate: bill.startDate }));
    expect((await db.select().from(s.debts))[0]).toMatchObject({ firstPaymentMonth: "2027-04", startDate: "2026-12-15" });
    await PATCH(send("PATCH", { id: bill.id, startDate: "2027-05-20" }));
    expect((await db.select().from(s.debts))[0]).toMatchObject({ firstPaymentMonth: "2027-05", startDate: "2026-12-20", startMonth: "2026-12" });
    expect((await bills())[0]).toMatchObject({ startDate: "2027-05-20", dueDay: 20 });
  });

  it("counts the interest in the bill's end when its start date moves", async () => {
    await post({ createRecurringBill: true });
    const { PATCH } = await import("@/app/api/recurring/route");
    const [bill] = await bills();
    await PATCH(send("PATCH", { id: bill.id, startDate: "2027-01-20" }));
    // Thirteen payments with 12% interest, not the twelve that 1200 / 100 would take.
    expect((await bills())[0]).toMatchObject({ startDate: "2027-01-20", dueDay: 20, endDate: "2028-02-20" });
  });

  it("records a new rate on a variable debt and corrects it on a fixed one", async () => {
    const variable = await (await post({ rateType: "variable" })).json();
    const fixed = await (await post({ name: "Fixed" })).json();
    vi.setSystemTime(new Date(2027, 2, 10, 12));
    const { updateDebtRateAction } = await import("@/app/debts/actions");
    expect(await updateDebtRateAction(variable.id, 24)).toEqual({});
    expect(await updateDebtRateAction(fixed.id, 24)).toEqual({ error: "invalid" });
    const { db, s } = await tables();
    const [row] = await db.select().from(s.debts).where(eq(s.debts.id, variable.id));
    expect(row).toMatchObject({ interestRate: 24, rateHistory: '[{"until":"2027-02","rate":12}]' });
    expect(await (await patch({ ...LOAN, id: fixed.id, rateType: "fixed", interestRate: 24 })).json()).toMatchObject({ interestRate: 24, rateHistory: null });
    // The history can't be written from outside.
    expect(await (await patch({ ...LOAN, id: variable.id, rateType: "variable", interestRate: 24, rateHistory: null })).json()).toMatchObject({ rateHistory: row.rateHistory });
  });
});

describe("the Debts page", () => {
  async function load() {
    const { loadDebtsData, loadDebtsMonthPayments, unlinkedDebtMinimums } = await import("@/app/debts/load-debts");
    const data = await loadDebtsData();
    return { data, month: await loadDebtsMonthPayments(data.computed), minimums: (to: string) => unlinkedDebtMinimums(data.computed, to) };
  }

  it("asks for nothing before the first payment", async () => {
    await post({ firstPaymentMonth: "2027-04" });
    const { month, minimums } = await load();
    expect(month.payments[0]).toMatchObject({ kind: "notDue", paid: false });
    expect(minimums("2027-03-31")).toBe(0);
    expect(minimums("2027-04-30")).toBe(100);
  });

  it("takes an irregular debt's logged payments as its instalments, not as extras", async () => {
    const row = await (await post({ instalmentType: "irregular", interestRate: null })).json();
    expect((await load()).month.payments[0]).toMatchObject({ kind: "log", paid: false, amount: 100 });
    const { logDebtPaymentAction } = await import("@/app/debts/actions");
    await logDebtPaymentAction({ debtId: row.id, amount: 37.5, date: "2026-12-22" });
    const { data, month } = await load();
    expect(month.payments[0]).toMatchObject({ kind: "log", paid: true, amount: 37.5, paidOn: "2026-12-22" });
    expect(month.extraThisYear).toBe(0);
    expect(data.computed[0].currentBalance).toBe(1162.5);
  });

  it("takes the real amounts of an irregular debt's bill", async () => {
    const { db, s } = await tables();
    await post({ instalmentType: "irregular", interestRate: null, createRecurringBill: true });
    await db.update(s.recurringItems).set({ matchPattern: "bank loan" });
    vi.setSystemTime(new Date(2027, 1, 20, 12));
    for (const [date, amount] of [["2027-01-15", 80], ["2027-02-15", 145.25]] as const) {
      await db.insert(s.transactions).values({ date, amount, direction: "expense", type: "variabel", description: "Bank loan" });
    }
    expect((await load()).data.computed[0].currentBalance).toBe(974.75);
  });
});

describe("/api/banks on a credit card", () => {
  async function save(id: number, body: Record<string, unknown>) {
    const { PATCH } = await import("@/app/api/banks/route");
    return (await PATCH(send("PATCH", { id, ...body }))).json();
  }
  async function bank(values: Record<string, unknown>) {
    const { db, s } = await tables();
    return (await db.insert(s.banks).values(values).returning())[0].id;
  }

  it("stores the limit and days without counting the limit as an overdraft", async () => {
    const id = await bank({ displayName: "Visa", cardType: "creditcard" });
    expect(await save(id, { creditLimit: 5000000, statementDay: "15", paymentDueDay: "31" })).toMatchObject({ creditLimit: 5000000, overdraftLimit: null, statementDay: 15, paymentDueDay: 31 });
    expect(await save(id, { statementDay: 32, paymentDueDay: null })).toMatchObject({ creditLimit: 5000000, statementDay: null, paymentDueDay: null });
  });

  it("keeps an overdraft from before in step with the credit limit, and out of reach of other types", async () => {
    const card = await bank({ displayName: "Old", cardType: "creditcard", overdraftLimit: 300, creditLimit: 300 });
    expect(await save(card, { creditLimit: 450 })).toMatchObject({ creditLimit: 450, overdraftLimit: 450 });
    const checking = await bank({ displayName: "Checking", cardType: "debitcard", overdraftLimit: 250 });
    expect(await save(checking, { overdraftLimit: 200 })).toMatchObject({ overdraftLimit: 200, creditLimit: null });
  });
});
