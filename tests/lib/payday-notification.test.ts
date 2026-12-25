// The payday check-in (lib/notifications.ts paydayInput): the main income of the month
// is reported with the day it really arrived, also when the salary was paid at the end
// of the month before and its money funds this one (lib/funding-month.ts).

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { migrateTestDb, removeTestDb } from "../helpers/test-db";
import type { FinancialMonthConfig } from "@/lib/date-range";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2027, 0, 5, 12));

const FM = { defaultStartDay: 1, overrides: {}, weekendRollback: false } as FinancialMonthConfig;

let itemId = 0;

beforeAll(async () => {
  migrateTestDb();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const [salary] = await db.insert(s.categories).values({ name: "Salario", group: "income", configKey: "Salary" }).returning();
  const [item] = await db
    .insert(s.recurringItems)
    .values({ name: "Sueldo", type: "income", amount: 4_000_000, frequency: "monthly", dueDay: 30, startDate: "2026-01-30", categoryId: salary.id })
    .returning();
  itemId = item.id;
});

beforeEach(async () => {
  const { db } = await import("@/db");
  const { sql } = await import("drizzle-orm");
  await db.run(sql.raw("DELETE FROM transactions"));
});

afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});

const status = (paid: boolean) => ({ item: { id: itemId, type: "income" as const }, paid, amount: 4_000_000 });

describe("the payday check-in", () => {
  it("finds a linked salary paid 30 December that funds January, and reports 30 December", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    await db.insert(s.transactions).values({
      date: "2026-12-30",
      direction: "income",
      type: "inkomen",
      amount: 4_000_000,
      description: "PAGO NOMINA",
      recurringItemId: itemId,
      fundsMonth: "2027-01",
    });

    const { paydayInput } = await import("@/lib/notifications");
    const payday = await paydayInput("2027-01", FM, [status(true)] as never[], "2027-01-05");
    expect(payday?.landedOn).toBe("2026-12-30");
  });

  it("keeps finding a salary paid inside the month", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    await db.insert(s.transactions).values({
      date: "2027-01-28",
      direction: "income",
      type: "inkomen",
      amount: 4_000_000,
      description: "PAGO NOMINA",
      recurringItemId: itemId,
    });

    const { paydayInput } = await import("@/lib/notifications");
    const payday = await paydayInput("2027-01", FM, [status(true)] as never[], "2027-01-29");
    expect(payday?.landedOn).toBe("2027-01-28");
  });

  it("says nothing about an income that has not arrived", async () => {
    const { paydayInput } = await import("@/lib/notifications");
    const payday = await paydayInput("2027-01", FM, [status(false)] as never[], "2027-01-05");
    expect(payday).toMatchObject({ month: "2027-01", landedOn: null, safeToSpend: null });
  });
});
