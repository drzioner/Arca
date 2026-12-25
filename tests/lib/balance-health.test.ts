// Data health names the accounts without a real balance, the ones the bank disagrees with,
// and a card's debt that may be counted twice. Every account and amount is made up.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

beforeAll(async () => {
  migrateTestDb();
  await clearFixtures();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  await db.insert(s.appSettings).values({ key: "default_currency", value: "COP" });
  const [savings] = await db.insert(s.banks).values([
    { accountNumber: "00000000001", displayName: "Ahorros Ejemplo", cardType: "debitcard", startingBalance: 1_000_000, startingDate: "2026-12-01" },
    { accountNumber: "3000000001", displayName: "Nequi", cardType: "debitcard" },
    { accountNumber: "TC0000004242", displayName: "Visa", cardType: "creditcard", startingBalance: -500_000, startingDate: "2026-12-01" },
  ]).returning();
  await db.insert(s.vermogenAccounts).values({ name: "Fiducia", type: "beleggingen" });
  await db.insert(s.bankReportedBalances).values({ bankId: savings.id, date: "2026-12-10", balance: 900_000 });
  const debt = { startingBalance: 500_000, startMonth: "2026-12" };
  await db.insert(s.debts).values([
    { ...debt, name: "Tarjeta Visa" },
    { ...debt, name: "Tarjeta de crédito" },
    { ...debt, name: "Crédito del carro" },
  ]);
});
afterAll(removeTestDb);

describe("data health, balances", () => {
  it("lists what has no real balance and where the bank differs", async () => {
    const { getMoneyHealth } = await import("@/lib/money-health");
    const health = await getMoneyHealth();
    expect(health.noBalance.map((a) => a.name)).toEqual(["Nequi", "Fiducia"]);
    expect(health.differences.map((d) => [d.name, d.difference])).toEqual([["Ahorros Ejemplo", -100_000]]);
    // "Tarjeta Visa" is read as the Visa account's debt; the unnamed one is the owner's to tie.
    expect(health.untiedCardDebts.map((d) => d.name)).toEqual(["Tarjeta de crédito"]);
  });
});
