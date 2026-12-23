// The forecast starts from what the accounts hold today; a movement booked for a later
// day counts once, on its day. Every account and amount is made up.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 11, 15, 12));

const FM = { defaultStartDay: 1, overrides: {}, weekendRollback: false };
const ACCOUNT = "00000000001";

async function book(amount: number, extra: { correctedAmount?: number; isManualTransfer?: boolean; transferType?: string } = {}) {
  const { db } = await import("@/db");
  const { transactions } = await import("@/db/schema");
  await db.insert(transactions).values({ date: "2026-12-20", direction: "expense", type: "variabel", amount, description: "PAGO EJEMPLO", account: ACCOUNT, source: "manual", ...extra });
}

async function forecast() {
  const { getCashFlowForecast } = await import("@/lib/cash-flow-forecast");
  const f = await getCashFlowForecast(FM);
  return { current: f.current, on19: f.points.find((p) => p.date === "2026-12-19")!.amount, end: f.points.at(-1)!.amount };
}

beforeAll(migrateTestDb);
afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});

beforeEach(async () => {
  await clearFixtures();
  const { db } = await import("@/db");
  const { banks } = await import("@/db/schema");
  await db.insert(banks).values({ accountNumber: ACCOUNT, displayName: "Ahorros Ejemplo", cardType: "debitcard", startingBalance: 1_000_000, startingDate: "2026-12-01" });
});

describe("a movement booked for a later day", () => {
  it("leaves the account on its day, once, with its whole amount", async () => {
    await book(100_000, { correctedAmount: 40_000 });
    expect(await forecast()).toEqual({ current: 1_000_000, on19: 1_000_000, end: 900_000 });
  });

  it("moves nothing when it pays a card that is in the forecast", async () => {
    const { db } = await import("@/db");
    const { banks } = await import("@/db/schema");
    await db.insert(banks).values({ accountNumber: "TC0000004242", displayName: "Visa", cardType: "creditcard", startingBalance: -100_000, startingDate: "2026-12-01" });
    await book(100_000, { isManualTransfer: true, transferType: "credit_card_payment" });
    expect(await forecast()).toEqual({ current: 900_000, on19: 900_000, end: 900_000 });
  });

  // Its other leg is in an account kept by hand: the money still leaves the bank.
  it("leaves it too when it moves to an account that is not in the forecast", async () => {
    await book(100_000, { isManualTransfer: true });
    expect(await forecast()).toEqual({ current: 1_000_000, on19: 1_000_000, end: 900_000 });
  });
});
