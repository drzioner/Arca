import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrateTestDb, removeTestDb } from "../helpers/test-db";
import { db } from "@/db";
import { banks, billPayments, recurringItems, transactions } from "@/db/schema";
import { getUnrecordedBills, linkBillPayment } from "@/lib/record-bill-payment";
import { gapMonths } from "@/lib/statement-gaps";

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-20T12:00:00"));
  await migrateTestDb();
});
afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});

describe("a bill marked paid without a movement", () => {
  it("is offered the movement that paid it, and linking records nothing new", async () => {
    await db.insert(banks).values({ accountNumber: "A-1", cardType: "savings", displayName: "Wallet" });
    const [item] = await db.insert(recurringItems).values({ name: "Fiber Home", type: "bill", amount: 120000, frequency: "monthly", dueDay: 10 }).returning();
    await db.insert(billPayments).values({ recurringItemId: item.id, month: "2026-12" });
    const [paid] = await db.insert(transactions).values({ date: "2026-11-29", direction: "expense", type: "variabel", amount: 121398, description: "FIBER PAGO", account: "A-1" }).returning();
    await db.insert(transactions).values({ date: "2026-12-05", direction: "expense", type: "variabel", amount: 500000, description: "OTHER", account: "A-1" });
    // Close in amount but somebody else's: not offered.
    await db.insert(transactions).values({ date: "2026-12-04", direction: "expense", type: "variabel", amount: 118000, description: "PIZZA PLACE", account: "A-1" });

    const [bill] = await getUnrecordedBills("2026-12");
    expect(bill.candidates.map((c) => c.id)).toEqual([paid.id]);
    expect(await linkBillPayment(item.id, "2026-12", 999)).toBe(false);
    expect(await linkBillPayment(item.id, "2026-12", paid.id)).toBe(true);
    expect(await getUnrecordedBills("2026-12")).toEqual([]);
    expect(await db.select().from(transactions)).toHaveLength(3);
  });
});

describe("missing statement months", () => {
  it("finds the quiet months between busy ones, never the first or last", () => {
    expect(gapMonths(new Map([["2026-07", 160], ["2026-08", 150], ["2026-09", 100], ["2026-10", 1], ["2026-11", 1], ["2026-12", 8]]))).toEqual(["2026-10", "2026-11"]);
    expect(gapMonths(new Map([["2026-09", 40], ["2026-10", 30], ["2026-11", 3]]))).toEqual([]);
    expect(gapMonths(new Map([["2026-07", 2], ["2026-08", 1], ["2026-10", 3]]))).toEqual([]);
  });
});
