// An own account's name is found as whole words, and never a word every bank uses or a
// card network alone; what a bank charges or gives back is never the household's own
// money. Every account, name and amount is made up.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const SAVINGS = "00000000001";
const OTHER = "00000000002";

const OWN = [
  "TRANSFERENCIA A NEQUI",
  "NAAR TRADEREPUBLIC",
  "NAAR FONDO VIAJES",
];
const NOT_OWN = [
  "CUOTA DE MANEJO VISA",
  "SEGURO VISA",
  "TELEVISA",
  "FONDO DE AHORROS",
  "SEGURO NEQUI",
  "INTERESES FONDO VIAJES",
  "DEVOLUCION TRADE REPUBLIC",
  "REFUND TRADE REPUBLIC",
  "NEQUIPOS LTDA",
  "COMPRA VISA",
];

async function internal() {
  const { db } = await import("@/db");
  const { transactions } = await import("@/db/schema");
  const { isInternalTransferExpr } = await import("@/lib/internal-transfers");
  const rows = await db.select({ description: transactions.description, own: isInternalTransferExpr }).from(transactions);
  return Object.fromEntries(rows.map((r) => [r.description, !!r.own]));
}

beforeAll(async () => {
  migrateTestDb();
  await clearFixtures();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  await db.insert(s.banks).values([
    { accountNumber: SAVINGS, displayName: "Cuenta principal", cardType: "debitcard" },
    { accountNumber: OTHER, displayName: "Trade Republic", cardType: "debitcard" },
    { accountNumber: "TC0000004242", displayName: "Visa", cardType: "creditcard" },
    { accountNumber: "00000000003", displayName: "Ahorros", cardType: "savings" },
    { accountNumber: "3000000001", displayName: "Nequi", cardType: "debitcard" },
  ]);
  await db.insert(s.vermogenAccounts).values({ name: "Fondo", type: "spaarrekening", value: 0, matchNames: JSON.stringify(["Fondo Viajes"]) });
});
afterAll(removeTestDb);

describe("a text that carries an own account's name", () => {
  // Stored as they are, so only the read-time rule speaks.
  it("is own money by its whole words only", async () => {
    const { db } = await import("@/db");
    const { transactions } = await import("@/db/schema");
    await db.insert(transactions).values([...OWN, ...NOT_OWN].map((description) => ({ date: "2026-12-10", direction: "expense", type: "variabel", amount: 10_000, description, account: SAVINGS, source: "bank" })));
    expect(await internal()).toEqual(Object.fromEntries([...OWN.map((d) => [d, true]), ...NOT_OWN.map((d) => [d, false])]));
  });

  it("is read the same way when it is imported", async () => {
    const { db } = await import("@/db");
    const { transactions } = await import("@/db/schema");
    const { importParsedRows } = await import("@/lib/import-rows");
    await db.delete(transactions);
    await importParsedRows([...OWN, ...NOT_OWN].map((name, i) => ({ date: "2026-12-10", name, account: SAVINGS, counterAccount: "", code: "", direction: "expense" as const, amount: 10_000 + i, type: "", description: name, hash: `names-${i}` })), { source: "bank" });
    expect(await internal()).toEqual(Object.fromEntries([...OWN.map((d) => [d, true]), ...NOT_OWN.map((d) => [d, false])]));
  });
});
