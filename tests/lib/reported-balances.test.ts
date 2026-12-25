// What the bank says an account holds (statements, alerts) beside what Arca computes for
// that day. Every account, name and amount is made up.
import fs from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 11, 31, 12));

const TOKEN = "reported-balance-token-0123456789abcdef";
const SAVINGS = "00000000001";
const CARD = "TC0000004321";
let ids = { savings: 0, card: 0 };

async function alert(extra: object) {
  const { POST } = await import("@/app/api/ingest/route");
  const res = await POST(new NextRequest("http://localhost/api/ingest", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ account: SAVINGS, occurredAt: "2026-12-30T09:00", amount: 100_000, currency: "COP", direction: "expense", merchant: "TIENDA EJEMPLO", fingerprint: "1".padStart(64, "0"), ...extra }),
  }));
  return (await res.json()).status as string;
}

async function compared() {
  const { getReportedBalances } = await import("@/lib/reported-balances");
  return (await getReportedBalances()).map(({ name, date, reported, computed, difference }) => ({ name, date, reported, computed, difference }));
}

beforeAll(() => {
  process.env.INGEST_TOKEN = TOKEN;
  migrateTestDb();
});
afterAll(() => {
  delete process.env.INGEST_TOKEN;
  vi.useRealTimers();
  removeTestDb();
});

beforeEach(async () => {
  await clearFixtures();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  await db.insert(s.appSettings).values({ key: "default_currency", value: "COP" });
  const [savings, card] = await db.insert(s.banks).values([
    { accountNumber: SAVINGS, displayName: "Ahorros Ejemplo", cardType: "debitcard", startingBalance: 1_000_000, startingDate: "2026-12-01" },
    { accountNumber: CARD, displayName: "Visa", cardType: "creditcard", startingBalance: -3_844_010, startingDate: "2026-11-04" },
  ]).returning();
  ids = { savings: savings.id, card: card.id };
});

describe("the bank's figure beside Arca's", () => {
  it("is compared for the day the alert gave it", async () => {
    expect(await alert({ balance: 850_000 })).toBe("created");
    // Something recorded for a later day is not part of that day's balance.
    const { db } = await import("@/db");
    const { transactions } = await import("@/db/schema");
    await db.insert(transactions).values({ date: "2026-12-31", direction: "expense", type: "variabel", amount: 7_000, description: "DESPUES", account: SAVINGS });
    expect(await compared()).toEqual([{ name: "Ahorros Ejemplo", date: "2026-12-30", reported: 850_000, computed: 900_000, difference: -50_000 }]);
  });

  it("takes a card's alert figure as what is owed", async () => {
    await alert({ account: CARD, balance: 3_944_010 });
    expect((await compared())[0]).toMatchObject({ reported: -3_944_010, computed: -3_944_010, difference: 0 });
  });

  it("works back from a balance set after the day", async () => {
    await alert({ balance: 990_000, occurredAt: "2026-11-30T09:00" });
    expect((await compared())[0]).toMatchObject({ date: "2026-11-30", computed: 1_000_000, difference: -10_000 });
  });

  it("is the closing balance of a savings statement and the total to pay of a card's", async () => {
    const { parseSavingsStatementFromXlsx } = await import("@/lib/savings-statement");
    const { importSavingsStatement } = await import("@/lib/savings-statement-import");
    const { importCardStatement } = await import("@/lib/card-statement-import");
    const statement = parseSavingsStatementFromXlsx(new Uint8Array(fs.readFileSync("tests/fixtures/bancolombia-savings.xlsx")))!;
    await importSavingsStatement(statement, ids.savings);
    await importCardStatement(fs.readFileSync("tests/fixtures/bancolombia-statement.txt", "utf8"), ids.card);
    expect((await compared()).map((c) => [c.name, c.date, c.reported])).toEqual([
      ["Ahorros Ejemplo", statement.to, 1_940_000],
      ["Visa", expect.any(String), -4_529_910],
    ]);
  });

  it("says nothing about an account whose balance nobody set", async () => {
    const { db } = await import("@/db");
    const { banks } = await import("@/db/schema");
    await db.update(banks).set({ startingBalance: null });
    await alert({ balance: 850_000 });
    expect(await compared()).toEqual([]);
  });

  it("refuses an alert whose balance is not a number", async () => {
    expect(await alert({ balance: "850000" })).toBe("rejected");
  });
});

describe("which figure of a day stays", () => {
  const fp = (n: number) => String(n).padStart(64, "0");
  const at = (time: string, balance: number, n: number) => alert({ occurredAt: `2026-12-30T${time}`, balance, fingerprint: fp(n), merchant: `TIENDA EJEMPLO ${n}` });
  const reported = async () => (await compared())[0]?.reported;

  it("is the later alert's, in whichever order they arrive", async () => {
    await at("18:00", 700_000, 1);
    await at("09:00", 900_000, 2);
    expect(await reported()).toBe(700_000);
    await at("19:00", 600_000, 3);
    expect(await reported()).toBe(600_000);
  });

  it("is not touched by an alert that records nothing", async () => {
    await at("09:00", 900_000, 1);
    await at("18:00", 700_000, 2);
    expect(await at("09:00", 900_000, 1)).toBe("duplicate");
    expect(await reported()).toBe(700_000);
  });

  it("is the statement's, over any alert of that day", async () => {
    const { db } = await import("@/db");
    const { bankReportedBalances } = await import("@/db/schema");
    const { recordReportedBalance } = await import("@/lib/reported-balances");
    await at("09:00", 900_000, 1);
    await recordReportedBalance(ids.savings, "2026-12-30", 812_000);
    expect(await reported()).toBe(812_000);
    await at("23:59", 600_000, 2);
    expect(await reported()).toBe(812_000);
    expect(await db.select().from(bankReportedBalances)).toHaveLength(1);
  });
});
