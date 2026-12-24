// Home's loader ("lib/money-flow.ts" underneath): income that arrived in a month but
// funds the next one still shows on its real arrival day in the daily money-flow curve,
// while the period totals keep the funding month. Every name and amount is made up.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 11, 31, 12));

const FM = { defaultStartDay: 1, overrides: {}, weekendRollback: false };

beforeAll(() => migrateTestDb());
afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});
beforeEach(async () => {
  await clearFixtures();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const [salary] = await db.insert(s.categories).values({ name: "Salario", group: "income", configKey: "Salary" }).returning();
  await db.insert(s.transactions).values({
    date: "2026-12-30",
    direction: "income",
    type: "inkomen",
    amount: 4_000_000,
    description: "PAGO NOMINA EJEMPLO",
    categoryId: salary.id,
    source: "bank",
    // Automatic rule result: arrived 30 December, available in January.
    fundsMonth: "2027-01",
    fundsMonthManual: false,
  });
});

describe("Home money flow and the funding month", () => {
  it("shows a salary that funds the next month on its real arrival day in December", async () => {
    const { getHomeData } = await import("@/app/_home/load-home");
    const december = await getHomeData("2026-12-01", "2026-12-31", FM);
    // Cash curve: the money really arrived on the 30th.
    expect(december.flowDays.find((d) => d.date === "2026-12-30")?.in).toBe(4_000_000);
    expect(december.flowDays.reduce((s, d) => s + d.in, 0)).toBe(4_000_000);
    // Period totals leave it out: its money is January's.
    expect(december.income).toBe(0);
  });

  it("counts it in January's totals without putting it on a January day", async () => {
    const { getHomeData } = await import("@/app/_home/load-home");
    const january = await getHomeData("2027-01-01", "2027-01-31", FM);
    expect(january.income).toBe(4_000_000);
    // It arrived in December, so January's daily cash curve shows nothing for it.
    expect(january.flowDays.reduce((s, d) => s + d.in, 0)).toBe(0);
  });
});
