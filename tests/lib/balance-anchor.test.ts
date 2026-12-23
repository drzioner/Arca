// What an account holds: the balance its owner set, plus what moved since. A movement
// counts with what the bank moved, and the day the balance was set is not dropped.
// Every account and amount is made up.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth", () => ({ requireAuth: async () => null }));

const ACCOUNT = "00000000001";
const DAY = "2026-12-31";
let bankId = 0;

async function move(date: string, amount: number, extra: { source?: string; correctedAmount?: number; direction?: string } = {}) {
  const { db } = await import("@/db");
  const { transactions } = await import("@/db/schema");
  await db.insert(transactions).values({ date, amount, direction: extra.direction ?? "expense", type: "variabel", description: "MOVIMIENTO EJEMPLO", account: ACCOUNT, source: extra.source ?? "bank", correctedAmount: extra.correctedAmount ?? null });
}

async function setBalance(body: { startingBalance: number; startingDate?: string | null; startingIncludesDay?: boolean }) {
  const { PATCH } = await import("@/app/api/banks/route");
  const { NextRequest } = await import("next/server");
  await PATCH(new NextRequest("http://localhost/api/banks", { method: "PATCH", body: JSON.stringify({ id: bankId, ...body }) }));
}

async function balance() {
  const { getBankBalance } = await import("@/lib/account-balances");
  return getBankBalance(bankId);
}

beforeAll(migrateTestDb);
afterAll(removeTestDb);

beforeEach(async () => {
  await clearFixtures();
  const { db } = await import("@/db");
  const { banks } = await import("@/db/schema");
  bankId = (await db.insert(banks).values({ accountNumber: ACCOUNT, displayName: "Ahorros Ejemplo", cardType: "debitcard" }).returning())[0].id;
});

describe("an account's balance", () => {
  // "Your share" is what reports count; the bank still moved the whole amount.
  it("takes the whole amount of a movement, whatever the owner's share of it is", async () => {
    await setBalance({ startingBalance: 1_000_000, startingDate: "2026-12-30" });
    await move(DAY, 90_000, { correctedAmount: 60_000 });
    expect(await balance()).toBe(910_000);
  });

  it("adds somebody's share back once, when it arrives", async () => {
    await setBalance({ startingBalance: 1_000_000, startingDate: "2026-12-30" });
    await move(DAY, 100_000, { correctedAmount: 40_000 });
    await move(DAY, 60_000, { direction: "income" });
    expect(await balance()).toBe(960_000);
  });

  it("holds the day's movements seen so far, and counts the ones that come after", async () => {
    await move(DAY, 100_000);
    await setBalance({ startingBalance: 1_000_000, startingDate: DAY, startingIncludesDay: true });
    expect(await balance()).toBe(1_000_000);
    await move(DAY, 40_000);
    await move(DAY, 5_000, { source: "manual" });
    expect(await balance()).toBe(955_000);
  });

  it("leaves a statement imported later out of a day the balance already holds", async () => {
    await setBalance({ startingBalance: 1_000_000, startingDate: DAY });
    await move(DAY, 40_000, { source: "csv_import" });
    await move("2026-12-30", 10_000, { source: "bank" });
    expect(await balance()).toBe(1_000_000);
  });

  it("counts the whole day when the balance was read before it", async () => {
    await move(DAY, 100_000);
    await move("2026-12-30", 70_000);
    await setBalance({ startingBalance: 1_000_000, startingDate: DAY, startingIncludesDay: false });
    await move(DAY, 40_000, { source: "csv_import" });
    expect(await balance()).toBe(860_000);
  });

  it("keeps a balance stored before this as it was: its whole day is in it", async () => {
    const { db } = await import("@/db");
    const { banks } = await import("@/db/schema");
    await move(DAY, 100_000);
    await db.update(banks).set({ startingBalance: 1_000_000, startingDate: DAY });
    await move(DAY, 40_000);
    await move("2027-01-01", 1_000);
    expect(await balance()).toBe(999_000);
  });

  it("is every movement while no balance was set, whatever date the account has", async () => {
    const { db } = await import("@/db");
    const { banks } = await import("@/db/schema");
    await db.update(banks).set({ startingDate: DAY });
    await move("2026-12-30", 70_000);
    expect(await balance()).toBe(-70_000);
  });
});
