// GET /api/transactions/summary?month=YYYY-MM (lib/money-flow.ts figures): the monthly
// aggregates of a year never reach into the year after — a December salary funding
// January belongs to next year's chart.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("@/lib/auth", () => ({ requireAuth: async () => null, getCurrentUser: async () => ({ id: 1 }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 11, 20, 12));

let salaryId = 0;

beforeAll(async () => {
  migrateTestDb();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const [salary] = await db.insert(s.categories).values({ name: "Salario", group: "income", configKey: "Salary" }).returning();
  salaryId = salary.id;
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

async function salaryRow(extra: Record<string, unknown> = {}) {
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  await db.insert(s.transactions).values({
    date: "2026-12-28",
    direction: "income",
    type: "inkomen",
    amount: 4_000_000,
    description: "PAGO NOMINA",
    categoryId: salaryId,
    ...extra,
  });
}

describe("GET /api/transactions/summary", () => {
  it("keeps the monthly aggregates inside the requested year", async () => {
    // A salary paid 28 December that funds January 2027: its money counts in January,
    // but "2027-01" is not a month of the 2026 chart.
    await salaryRow({ fundsMonth: "2027-01" });
    const { GET } = await import("@/app/api/transactions/summary/route");
    const res = await GET(new NextRequest("http://arca.test/api/transactions/summary?month=2026-12"));
    const body = await res.json();
    const months = body.monthly.map((m: { month: string }) => m.month);
    expect(months.filter((m: string) => !m.startsWith("2026"))).toEqual([]);
  });

  it("counts the funded salary in the year it funds", async () => {
    await salaryRow({ fundsMonth: "2027-01" });
    const { GET } = await import("@/app/api/transactions/summary/route");
    const res = await GET(new NextRequest("http://arca.test/api/transactions/summary?month=2027-01"));
    const body = await res.json();
    expect(body.monthly).toContainEqual({ month: "2027-01", direction: "income", total: 4_000_000 });
  });

  it("keeps an ordinary month's rows in their own months", async () => {
    await salaryRow();
    const { GET } = await import("@/app/api/transactions/summary/route");
    const res = await GET(new NextRequest("http://arca.test/api/transactions/summary?month=2026-12"));
    const body = await res.json();
    expect(body.monthly).toContainEqual({ month: "2026-12", direction: "income", total: 4_000_000 });
  });
});
