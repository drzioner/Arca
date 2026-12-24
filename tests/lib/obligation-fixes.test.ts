// Review findings on upcoming obligations (card statements, unlinked loans), against a real
// temporary database with invented data.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.useFakeTimers({ toFake: ["Date"] });

const FM = { defaultStartDay: 1, overrides: {}, weekendRollback: false };

beforeAll(() => migrateTestDb());
afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});
beforeEach(async () => {
  vi.setSystemTime(new Date(2026, 11, 24, 12)); // 2026-12-24
  await clearFixtures();
});

async function seedCard(extra: Record<string, unknown> = {}) {
  const { db } = await import("@/db");
  const { banks } = await import("@/db/schema");
  const [card] = await db
    .insert(banks)
    .values({
      accountNumber: "TC0000004242",
      displayName: "Visa",
      cardType: "creditcard",
      startingBalance: -600_000,
      startingDate: "2026-12-01",
      statementDay: 20,
      paymentDueDay: 28,
      ...extra,
    })
    .returning();
  return card;
}

async function cardObligations(month: string) {
  const { getBillStatuses, UPCOMING_TYPES } = await import("@/lib/bill-status");
  return (await getBillStatuses(month, FM, UPCOMING_TYPES)).filter((s) => s.source === "card");
}

describe("card statement obligations", () => {
  it("lists one statement once, never again for months whose statement is still open", async () => {
    await seedCard();
    expect((await cardObligations("2026-12")).map((s) => [s.dueDate, s.amount])).toEqual([["2026-12-28", 600_000]]);
    expect(await cardObligations("2027-01")).toEqual([]);
    expect(await cardObligations("2027-02")).toEqual([]);
  });

  it("drops a past due date once a newer statement carries the balance", async () => {
    vi.setSystemTime(new Date(2026, 11, 24, 12));
    await seedCard({ paymentDueDay: 5 });
    // 5 December collected the November statement, replaced by the one of 20 December.
    expect(await cardObligations("2026-12")).toEqual([]);
    expect((await cardObligations("2027-01")).map((s) => s.dueDate)).toEqual(["2027-01-05"]);
  });
});

describe("money flow expected lines", () => {
  it("leaves the card payment out, since its purchases are already money out", async () => {
    const { expectedFlowByDay } = await import("@/lib/expected-flow");
    const row = (source: "card" | "debt", amount: number) => ({ source, dueDate: "2026-12-28", amount, item: { type: "debt", categoryId: null } });
    expect(expectedFlowByDay([row("card", 600_000), row("debt", 100_000)], "2026-12-24", "2026-12-31", new Set())).toEqual([
      { date: "2026-12-28", in: 0, out: 100_000 },
    ]);
  });
});
