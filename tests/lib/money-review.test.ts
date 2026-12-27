import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrateTestDb, removeTestDb } from "../helpers/test-db";
import { db } from "@/db";
import { banks, billPayments, recurringItems, transactions } from "@/db/schema";
import { checkNoSaving } from "@/lib/ai-figures";
import { getUnrecordedBills } from "@/lib/record-bill-payment";
import { gapMonths } from "@/lib/statement-gaps";

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-10T12:00:00"));
  await migrateTestDb();
});
afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});

describe("money review findings", () => {
  it("never offers last month's payment for this month's bill", async () => {
    await db.insert(banks).values({ accountNumber: "A-1", cardType: "savings", displayName: "Wallet" });
    const [rent] = await db.insert(recurringItems).values({ name: "Rent Landlord", type: "bill", amount: 1500000, frequency: "monthly", dueDay: 28, matchPattern: "LANDLORD" }).returning();
    await db.insert(transactions).values({ date: "2026-11-27", direction: "expense", type: "variabel", amount: 1500000, description: "PAGO LANDLORD", account: "A-1" });
    await db.insert(billPayments).values({ recurringItemId: rent.id, month: "2026-12" });
    const bills = await getUnrecordedBills("2026-12");
    expect(bills.flatMap((b) => b.candidates)).toEqual([]);
  });

  it("calls quiet months after the last movement missing", () => {
    expect(gapMonths(new Map([["2026-05", 40], ["2026-06", 50], ["2026-07", 45], ["2026-08", 30]]), "2026-11")).toEqual(["2026-09", "2026-10", "2026-11"]);
  });

  it("catches saving advice written as an infinitive", () => {
    expect(checkNoSaving(["Conviene ahorrar algo"], "es")).not.toBeNull();
    expect(checkNoSaving(["No guardar plata todavía"], "es")).toBeNull();
    expect(checkNoSaving(["Hay que abonar a tiempo la cuota"], "es")).toBeNull();
  });
});
