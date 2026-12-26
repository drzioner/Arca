// Net worth is every account the household has, a credit card as what is owed on it, and
// that debt once even when Plan › Debts has it too. Every account and amount is made up.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth", () => ({ requireAuth: async () => null }));
vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 11, 15, 12));

const FM = { defaultStartDay: 1, overrides: {}, weekendRollback: false };
const SINCE = "2026-12-01";
let cardId = 0;

async function seed(cardBalance: number | null = -1_500_000, debtName = "Tarjeta Visa 4242") {
  await clearFixtures();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  // As imports and alerts create them: nobody touched "Include in net worth".
  await db.insert(s.banks).values([
    { accountNumber: "00000000001", displayName: "Ahorros Ejemplo", cardType: "debitcard", startingBalance: 8_000_000, startingDate: SINCE },
    { accountNumber: "3000000001", displayName: "Nequi", cardType: "debitcard", startingBalance: 200_000, startingDate: SINCE },
  ]);
  cardId = (await db.insert(s.banks).values({ accountNumber: "TC0000004242", displayName: "Visa", cardType: "creditcard", startingBalance: cardBalance, startingDate: SINCE }).returning())[0].id;
  const [debt] = await db.insert(s.debts).values({ name: debtName, startingBalance: 1_500_000, minimumPayment: 300_000, startMonth: "2026-12", startDate: "2026-12-01", balanceDate: "2026-12-14" }).returning();
  return debt;
}

async function netWorth() {
  const [{ loadNetWorth }, { computeNetWorth }] = await Promise.all([import("@/app/net-worth/load-net-worth"), import("@/lib/net-worth-snapshots")]);
  const page = await loadNetWorth("6m", FM);
  const snapshot = await computeNetWorth();
  expect({ assets: snapshot.totalAssets, debts: snapshot.totalDebt, net: snapshot.netWorth }).toEqual({ assets: page.assets, debts: page.debts, net: page.netWorth });
  return page;
}

beforeAll(migrateTestDb);
afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});

describe("net worth", () => {
  beforeEach(async () => {
    await seed();
  });

  it("counts every account, with the card as a debt and only once", async () => {
    const page = await netWorth();
    expect({ assets: page.assets, debts: page.debts, net: page.netWorth }).toEqual({ assets: 8_200_000, debts: 1_500_000, net: 6_700_000 });
    expect(page.accounts.filter((a) => a.side === "debt").map((a) => [a.name, a.type, a.end])).toEqual([["Visa", "bank", 1_500_000]]);
  });

  it("leaves out an account only when its owner turned it off", async () => {
    const { PATCH } = await import("@/app/api/banks/route");
    const { NextRequest } = await import("next/server");
    const { db } = await import("@/db");
    const { banks } = await import("@/db/schema");
    const [savings] = await db.select().from(banks).orderBy(banks.id);
    await PATCH(new NextRequest("http://localhost/api/banks", { method: "PATCH", body: JSON.stringify({ id: savings.id, includeInNetWorth: false }) }));
    expect((await netWorth()).assets).toBe(200_000);
  });

  it("takes a debt tied to the card by hand, whatever it is called", async () => {
    const debt = await seed(-1_500_000, "Compra del televisor");
    expect((await netWorth()).debts).toBe(3_000_000);
    const { db } = await import("@/db");
    const { debts } = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    await db.update(debts).set({ bankId: cardId }).where(eq(debts.id, debt.id));
    expect((await netWorth()).debts).toBe(1_500_000);
  });

  it("goes by the debt while the card's own balance is not known", async () => {
    await seed(null);
    const page = await netWorth();
    expect({ assets: page.assets, debts: page.debts }).toEqual({ assets: 8_200_000, debts: 1_500_000 });
    expect(page.accounts.filter((a) => a.side === "debt").map((a) => a.type)).toEqual(["debt"]);
  });
});

describe("the forecast, with the card's debt in its starting point", () => {
  it("does not take the card's payment off a second time", async () => {
    const debt = await seed();
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const [bill] = await db.insert(s.recurringItems).values({ name: "Pago tarjeta", type: "debt", amount: 300_000, frequency: "monthly", dueDay: 20, startDate: "2026-12-20" }).returning();
    await db.insert(s.debtRecurring).values({ debtId: debt.id, recurringItemId: bill.id });
    const { getCashFlowForecast } = await import("@/lib/cash-flow-forecast");
    const forecast = await getCashFlowForecast(FM);
    expect(forecast.current).toBe(6_700_000);
    expect(forecast.events).toEqual([]);
  });
});

describe("which debts are a card's", () => {
  const card = (displayName: string) => [{ id: 1, cardType: "creditcard", accountNumber: "TC0000004242", displayName, startingBalance: -1 }];
  const tied = async (name: string, displayName = "Tarjeta Ejemplobank") => {
    const { cardOfDebt } = await import("@/lib/card-debts");
    return cardOfDebt({ id: 1, name, direction: "owe", bankId: null }, card(displayName)) != null;
  };

  it("never takes a loan at the same bank for the card", async () => {
    expect(await tied("Crédito Ejemplobank")).toBe(false);
    expect(await tied("Ejemplobank")).toBe(false);
    expect(await tied("Préstamo Ejemplobank")).toBe(false);
  });

  it("takes a debt that names a card, including its last digits only when it looks like a card", async () => {
    expect(await tied("Tarjeta Ejemplobank")).toBe(true);
    expect(await tied("TC Ejemplobank")).toBe(true);
    expect(await tied("Tarjeta de crédito Ejemplobank")).toBe(true);
    expect(await tied("Visa", "Visa")).toBe(true);
    expect(await tied("Tarjeta 4242")).toBe(true);
    expect(await tied("Crédito 4242")).toBe(false);
  });
});

describe("a paid-off debt on a card whose balance nobody set", () => {
  async function onCard(direction: "income" | "expense", amount: number) {
    const debt = await seed(null);
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    await db.update(s.debts).set({ startingBalance: 0 }).where(eq(s.debts.id, debt.id));
    await db.insert(s.transactions).values({ date: "2026-12-10", direction, type: "variabel", amount, description: "MOVIMIENTO EJEMPLO", account: "TC0000004242", source: "bank" });
    return netWorth();
  }

  it("does not hide what the card's movements owe", async () => {
    const page = await onCard("expense", 50_000);
    expect({ assets: page.assets, debts: page.debts }).toEqual({ assets: 8_200_000, debts: 50_000 });
  });

  // Payments imported without the purchases they paid: that is no money the household has.
  it("makes no money out of payments", async () => {
    const page = await onCard("income", 200_000);
    expect({ assets: page.assets, debts: page.debts }).toEqual({ assets: 8_200_000, debts: 0 });
  });
});
