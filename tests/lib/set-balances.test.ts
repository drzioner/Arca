// Setting the real balances of every account at once, as of one date, with a card given
// as what is owed on it. Every account and amount is made up.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth", () => ({ requireAuth: async () => null }));
vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 11, 31, 12));

const DAY = "2026-12-31";
let ids = { savings: 0, card: 0, car: 0 };

async function post(body: unknown) {
  const { POST } = await import("@/app/api/balances/route");
  return POST(new NextRequest("http://localhost/api/balances", { method: "POST", body: JSON.stringify(body) }));
}

async function balances() {
  const { getBankBalances } = await import("@/lib/account-balances");
  return new Map((await getBankBalances()).map((b) => [b.id, b.balance]));
}

beforeAll(migrateTestDb);
afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});

beforeEach(async () => {
  await clearFixtures();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const [savings, card] = await db.insert(s.banks).values([
    { accountNumber: "00000000001", displayName: "Ahorros Ejemplo", cardType: "debitcard" },
    { accountNumber: "TC0000004242", displayName: "Visa", cardType: "creditcard" },
  ]).returning();
  const [car] = await db.insert(s.vermogenAccounts).values({ name: "Carro", type: "bezitting", value: 30_000_000, lastUpdated: "2026-06-01" }).returning();
  ids = { savings: savings.id, card: card.id, car: car.id };
  await db.insert(s.transactions).values({ date: DAY, direction: "expense", type: "variabel", amount: 50_000, description: "COMPRA EJEMPLO", account: "TC0000004242", source: "bank" });
});

describe("today's balances", () => {
  it("lists every account, a balance nobody set as unknown", async () => {
    const { GET } = await import("@/app/api/balances/route");
    const { accounts } = await (await GET()).json();
    expect(accounts.map((a: { name: string; card: boolean; balance: number | null }) => [a.name, a.card, a.balance])).toEqual([
      ["Ahorros Ejemplo", false, null],
      ["Visa", true, null],
      ["Carro", false, 30_000_000],
    ]);
  });

  it("stores each one as of the date, a card as a debt", async () => {
    const res = await post({ date: DAY, includesDay: true, entries: [{ kind: "bank", id: ids.savings, amount: 8_000_000 }, { kind: "bank", id: ids.card, amount: 1_500_000 }, { kind: "asset", id: ids.car, amount: 28_000_000 }] });
    expect(await res.json()).toEqual({ saved: 3 });
    expect(await balances()).toEqual(new Map([[ids.savings, 8_000_000], [ids.card, -1_500_000]]));
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    expect((await db.select().from(s.vermogenAccounts))[0]).toMatchObject({ value: 28_000_000, lastUpdated: DAY });
    expect((await db.select().from(s.vermogenAccountValues)).map((v) => [v.date, v.value])).toEqual([["2026-06-01", 30_000_000], [DAY, 28_000_000]]);
  });

  it("adds the day's movements on top when they are not in the balance yet", async () => {
    await post({ date: DAY, includesDay: false, entries: [{ kind: "bank", id: ids.card, amount: 1_500_000 }] });
    expect((await balances()).get(ids.card)).toBe(-1_550_000);
  });

  it.each([
    [{ date: "2027-01-01", includesDay: true, entries: [] }],
    [{ date: "31/12/2026", includesDay: true, entries: [] }],
    [{ date: DAY, entries: [] }],
    [{ date: DAY, includesDay: true, entries: [{ kind: "bank", id: 1, amount: "8" }] }],
  ])("refuses %j and changes nothing", async (body) => {
    expect((await post(body)).status).toBe(400);
    expect((await balances()).get(ids.savings)).toBe(0);
  });
});
