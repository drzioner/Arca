// A card or savings statement over rows the bank's e-mails recorded: what the statement
// says a row was, its other leg, and what the owner decided. Every account, name and
// amount is made up.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const SAVINGS = "00000000001";
const CARD = "TC0000004242";
let cardId = 0;

/** A card statement with these movements, as the PDF text prints them. */
const statement = (rows: [day: string, text: string, amount: string][]) =>
  ["Tarjeta No.: ************4242", "Movimientos % Interés", ...rows.map(([day, text, amount]) => `${day}/06/2026 ${text} $ ${amount}`)].join("\n");

async function importStatement(rows: [string, string, string][]) {
  const { importCardStatement } = await import("@/lib/card-statement-import");
  expect(await importCardStatement(statement(rows), cardId)).not.toBeNull();
}

async function insert(values: Record<string, unknown>) {
  const { db } = await import("@/db");
  const { transactions } = await import("@/db/schema");
  const row = { type: "variabel", source: "bank", rawDescription: values.description as string, ...values } as typeof transactions.$inferInsert;
  return (await db.insert(transactions).values(row).returning())[0].id;
}

async function stored() {
  const { db } = await import("@/db");
  const { transactions } = await import("@/db/schema");
  return db.select().from(transactions).orderBy(transactions.id);
}

async function june() {
  const { getMoneyTotals } = await import("@/lib/money-flow");
  return getMoneyTotals({ from: "2026-06-01", to: "2026-06-30" });
}

beforeAll(() => migrateTestDb());
afterAll(() => removeTestDb());
beforeEach(async () => {
  await clearFixtures();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  await db.insert(s.banks).values({ accountNumber: SAVINGS, displayName: "Ahorros Bancolombia", cardType: "debitcard" });
  cardId = (await db.insert(s.banks).values({ accountNumber: CARD, displayName: "Tarjeta Bancolombia", cardType: "creditcard" }).returning())[0].id;
});

describe("a purchase whose shop name starts like a payment", () => {
  it.each(["PAGO*TRANSPORTE", "PAGO*PLATAFORMA EJEMPLO", "PAGO PSE COMERCIO EJEMPLO", "ABONO TIENDA EJEMPLO", "AVANCES EJEMPLO SAS"])("«%s» is spent", async (text) => {
    await importStatement([["10", text, "45.000,00"]]);
    expect(await june()).toMatchObject({ spent: 45000, unresolved: 0 });
  });

  it("the review shows it as a purchase, also its refund", async () => {
    const { buildStatementPreview } = await import("@/lib/statement-preview");
    const text = statement([["10", "PAGO*TRANSPORTE", "45.000,00"], ["11", "ABONO SUCURSAL VIRTUAL", "-90.000,00"], ["12", "PAGO*TRANSPORTE", "-45.000,00"], ["13", "ABONO SUCURSAL VIRTUAL", "1.000,00"]]);
    for (const bankId of [null, cardId]) {
      expect((await buildStatementPreview(text, bankId))!.rows.map((r) => r.kind)).toEqual(["purchase", "payment", "purchase", "purchase"]);
    }
  });

  it("a refund waits for the owner, a payment doesn't", async () => {
    await importStatement([["11", "ABONO SUCURSAL VIRTUAL", "-90.000,00"], ["12", "PAGO*TRANSPORTE", "-45.000,00"]]);
    expect(await june()).toMatchObject({ spent: 0, unresolved: 45000 });
  });
});

describe("a foreign-currency alert row", () => {
  it("is matched by the statement and takes its COP amount, keeping the original", async () => {
    await insert({
      account: CARD,
      date: "2026-06-10",
      direction: "expense",
      amount: 200000,
      description: "AMAZON",
      originalAmount: 50,
      originalCurrency: "USD",
      fxRate: 4000,
      fxRateDate: "2026-06-10",
    });
    await importStatement([["10", "AMAZON", "201.500,00"]]);
    const rows = await stored();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ amount: 201500, originalAmount: 50, originalCurrency: "USD", fxRate: 4000 });
  });

  it("is not matched when the statement amount is far from the estimate", async () => {
    await insert({
      account: CARD,
      date: "2026-06-10",
      direction: "expense",
      amount: 200000,
      description: "AMAZON",
      originalAmount: 50,
      originalCurrency: "USD",
      fxRate: 4000,
      fxRateDate: "2026-06-10",
    });
    await importStatement([["10", "OTRA TIENDA", "201.500,00"]]);
    expect(await stored()).toHaveLength(2);
  });
});

describe("a row the statement explains", () => {
  const advance = { account: CARD, date: "2026-06-10", direction: "expense", amount: 500000, description: "Operación en sucursal" };

  it("takes its vague other leg out of the figures with it", async () => {
    await insert({ account: SAVINGS, date: "2026-06-10", direction: "income", amount: 500000, description: "ABONO SUCURSAL VIRTUAL" });
    const id = await insert(advance);
    expect(await june()).toMatchObject({ spent: 500000, unresolved: 500000 });
    await importStatement([["10", "AVANCE SUCURSAL VIRTUAL", "500.000,00"]]);
    expect(await stored()).toMatchObject([{ transferPairId: id, transferType: "cash_advance" }, { transferType: "cash_advance" }]);
    expect(await june()).toMatchObject({ spent: 0, unresolved: 0 });
  });

  it.each([
    ["left out of reports", { excludeFromReports: true }],
    ["paid back", { isReimbursement: true }],
    ["filed by hand", { manuallyCategorized: true }],
    ["put towards a goal", { goalId: 1 }],
    ["of a debt", { debtId: 1 }],
    ["matched to a bill", { recurringItemId: 1 }],
  ])("stays as the owner has it when %s", async (_name, decided) => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    await db.insert(s.goals).values({ id: 1, name: "Meta", goalType: "savings", targetAmount: 1 });
    await db.insert(s.debts).values({ id: 1, name: "Deuda", startingBalance: 1, startMonth: "2026-06", startDate: "2026-06-01" });
    await db.insert(s.recurringItems).values({ id: 1, name: "Cuota", type: "bill", amount: 500000, matchPattern: "Operación" });
    await insert({ ...advance, ...decided });
    await importStatement([["10", "AVANCE SUCURSAL VIRTUAL", "500.000,00"]]);
    expect(await stored()).toMatchObject([{ isManualTransfer: false, transferType: null, ...decided }]);
  });
});
