// A salary that arrived is not projected again, linked even without a pattern; dates that
// passed are never told as "in -22 days"; income is never listed among what to pay.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTranslator } from "next-intl";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";
import en from "../../messages/en.json";
import es from "../../messages/es.json";
import nl from "../../messages/nl.json";

vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 11, 28, 12));

const FM = { defaultStartDay: 1, overrides: {}, weekendRollback: false };
const ACCOUNT = "00000000001";
const SALARY = 5_000_000;
let salaryId = 0;
let serial = 0;

async function seed(pattern: string | null = null) {
  await clearFixtures();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  await db.insert(s.banks).values({ accountNumber: ACCOUNT, displayName: "Ahorros Ejemplo", cardType: "debitcard", startingBalance: 1_000_000, startingDate: "2026-12-01" });
  salaryId = (await db.insert(s.recurringItems).values({ name: "Sueldo", type: "income", amount: SALARY, frequency: "monthly", dueDay: 30, startDate: "2026-01-30", matchPattern: pattern }).returning())[0].id;
}

async function record(amount: number, date = "2026-12-27", extra: { recurringItemId?: number; isManualTransfer?: boolean } = {}) {
  const { db } = await import("@/db");
  const { transactions } = await import("@/db/schema");
  await db.insert(transactions).values({ date, direction: "income", type: "inkomen", amount, description: "ABONO EJEMPLO", account: ACCOUNT, ...extra });
}

async function arrive(amount: number, date = "2026-12-27") {
  const { importParsedRows } = await import("@/lib/import-rows");
  const row = { date, name: "CONSIGNACION EJEMPLO", account: ACCOUNT, counterAccount: "", code: "", direction: "income" as const, amount, type: "", description: "CONSIGNACION EJEMPLO", hash: `salary-${++serial}` };
  await importParsedRows([row], { source: "bank", alert: true });
  const { db } = await import("@/db");
  const { transactions } = await import("@/db/schema");
  return (await db.select().from(transactions)).at(-1)!.recurringItemId;
}

async function projected() {
  const { getCashFlowForecast } = await import("@/lib/cash-flow-forecast");
  return (await getCashFlowForecast(FM)).events.filter((e) => e.recurringItemId === salaryId).map((e) => e.date);
}

async function paid() {
  const { getBillStatuses, UPCOMING_TYPES } = await import("@/lib/bill-status");
  return (await getBillStatuses("2026-12", FM, UPCOMING_TYPES))[0].paid;
}

beforeAll(migrateTestDb);
afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});

describe("an arrived salary", () => {
  beforeEach(async () => {
    await seed();
  });

  it("is expected until it arrives", async () => {
    expect((await projected())[0]).toBe("2026-12-30");
  });

  it("is received without a pattern, by its amount and date, and not projected again", async () => {
    await record(5_100_000);
    expect(await paid()).toBe(true);
    expect((await projected())[0]).toBe("2027-01-30");
  });

  it("is linked to its item when the bank reports it", async () => {
    expect(await arrive(SALARY)).toBe(salaryId);
    // A second one of the same amount is somebody's to explain.
    expect(await arrive(SALARY, "2026-12-28")).toBeNull();
  });

  it.each([
    ["the amount is far off", async () => record(3_500_000)],
    ["it came weeks before", async () => record(SALARY, "2026-12-10")],
    ["two movements could be it", async () => { await record(SALARY); await record(SALARY, "2026-12-28"); }],
    ["it moved the household's own money", async () => record(SALARY, "2026-12-27", { isManualTransfer: true })],
  ])("stays unknown when %s", async (_why, arrange) => {
    await arrange();
    expect(await paid()).toBeNull();
  });

  it("is not linked when two movements of the same import could be it", async () => {
    const { importParsedRows } = await import("@/lib/import-rows");
    const row = (date: string) => ({ date, name: "CONSIGNACION EJEMPLO", account: ACCOUNT, counterAccount: "", code: "", direction: "income" as const, amount: SALARY, type: "", description: "CONSIGNACION EJEMPLO", hash: `salary-${++serial}` });
    await importParsedRows([row("2026-12-27"), row("2026-12-28")], { source: "bank" });
    const { db } = await import("@/db");
    const { transactions } = await import("@/db/schema");
    expect((await db.select().from(transactions)).map((t) => t.recurringItemId)).toEqual([null, null]);
  });

  it("is not linked to a payback the household expects", async () => {
    const { db } = await import("@/db");
    const { recurringItems } = await import("@/db/schema");
    await db.update(recurringItems).set({ isReimbursement: true });
    expect(await arrive(SALARY)).toBeNull();
  });

  it("is not linked to what somebody owes the household", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const [debt] = await db.insert(s.debts).values({ name: "Préstamo a un tercero", direction: "owed", startingBalance: 20_000_000, minimumPayment: SALARY, startMonth: "2026-12" }).returning();
    await db.insert(s.debtRecurring).values({ debtId: debt.id, recurringItemId: salaryId });
    expect(await arrive(SALARY)).toBeNull();
  });

  it("is not projected again when its pattern matched it, early for next month too", async () => {
    await seed("SUELDO");
    await record(SALARY, "2026-12-27", { recurringItemId: salaryId });
    expect((await projected())[0]).toBe("2027-01-30");
  });
});

describe("a date that passed", () => {
  const LOCALES = { en, es, nl };

  it("is told as overdue or today, never as a number of days below zero", async () => {
    const { dueLabel } = await import("@/lib/relative-due");
    expect(dueLabel("2026-12-28", "2026-12-06", false)).toEqual({ key: "overdueBy", days: 22 });
    expect(dueLabel("2026-12-28", "2026-12-06", true)).toEqual({ key: "expectedAgo", days: 22 });
    expect(dueLabel("2026-12-28", "2026-12-28", false)).toEqual({ key: "inDays", days: 0 });
    for (const [locale, messages] of Object.entries(LOCALES)) {
      const t = createTranslator({ locale, messages, namespace: "home.comingUp" });
      for (let offset = -40; offset <= 40; offset++) {
        const date = new Date(Date.UTC(2026, 11, 28 + offset)).toISOString().slice(0, 10);
        for (const isIncome of [false, true]) {
          const { key, days } = dueLabel("2026-12-28", date, isIncome);
          expect(days).toBeGreaterThanOrEqual(0);
          expect(t(key, { count: days, date: "6" })).not.toMatch(/-\d|−\d/);
        }
      }
    }
  });
});

describe("what there is to pay", () => {
  const bill = (name: string, dueDate: string, extra: { isIncome?: boolean; overdue?: boolean } = {}) => ({ id: 1, name, amount: 100, dueDate, paid: false, overdue: false, isIncome: false, skipped: false, ...extra });

  it("never lists income, and a date gone by is overdue whether or not Arca can check it", async () => {
    const { groupUpcomingBills } = await import("@/lib/upcoming-plan");
    const { groups, expected } = groupUpcomingBills([bill("Sueldo", "2026-12-06", { isIncome: true }), bill("Arriendo", "2026-12-05")], "2026-12-28", "2026-12-01", "2026-12-31");
    expect(groups.map((g) => [g.key, g.items.map((b) => b.name)])).toEqual([["overdue", ["Arriendo"]]]);
    expect(expected.map((b) => b.name)).toEqual(["Sueldo"]);
  });
});
