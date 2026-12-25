// A card's payment taken from its imported statement, against a real temporary database:
// the bank's total less what was paid since, on its pay-by date, and never also the
// estimate for the same cycle. Invented figures.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrateTestDb, clearFixtures, removeTestDb } from "../helpers/test-db";
import { deferredPurchases, futureInstalments } from "@/lib/card-obligation";

const statement = [
  "x Periodo facturado Pago Total:",
  "31 oct - 30 nov. 2026   $ 900.000,00$ 900.000,00",
  "Pagar antes de:   Pago mínimo:",
  "Cupo total:   $ 5.000.000,00",
  "dic. 16, 2026dic. 16, 2026   $ 120.000,00$ 120.000,00",
  "Disponible:   $ 4.100.000,00",
  "Número de Movimientos % Interés",
  "200001   03/11/2026   TIENDA ANDINA   $ 600.000,00   2/6   $ 100.000,00   $ 400.000,00",
  "200002   05/11/2026   CAFE CENTRAL   $ 20.000,00   1/1   $ 20.000,00   $ 0,00",
].join("\n");

let card = 0;

const cardBills = async (month: string) => {
  const { getBillStatuses } = await import("@/lib/bill-status");
  return (await getBillStatuses(month)).filter((s) => s.source === "card");
};

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-05T12:00:00"));
  migrateTestDb();
  await clearFixtures();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const [row] = await db
    .insert(s.banks)
    .values({ accountNumber: "CC-OBLIGATION", displayName: "Tarjeta Andina", cardType: "creditcard", statementDay: 30, paymentDueDay: 15, startingBalance: -500000, startingDate: "2026-11-01" })
    .returning();
  card = row.id;
});

afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});

describe("card payment from its statement", () => {
  it("estimates from the balance while there is no statement", async () => {
    const bills = await cardBills("2026-12");
    expect(bills).toMatchObject([{ dueDate: "2026-12-15", estimated: true }]);
  });

  it("uses the statement's total, minimum and pay-by date, once, and updates on re-import", async () => {
    const { importCardStatement } = await import("@/lib/card-statement-import");
    await importCardStatement(statement, card);
    await importCardStatement(statement, card);
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    expect(await db.select().from(s.cardStatements)).toHaveLength(1);

    const bills = await cardBills("2026-12");
    expect(bills).toMatchObject([{ dueDate: "2026-12-16", amount: 900000, minimumPayment: 120000, estimated: false }]);
    expect(bills).toHaveLength(1);
  });

  it("takes off the payments since the cut date", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    await db.insert(s.transactions).values({
      date: "2026-12-02", direction: "income", type: "inkomen", amount: 200000, description: "ABONO SUCURSAL VIRTUAL",
      source: "bank", account: "CC-OBLIGATION", isManualTransfer: true, transferType: "credit_card_payment",
    });
    const bills = await cardBills("2026-12");
    expect(bills).toMatchObject([{ amount: 700000 }]);
    expect(bills[0].minimumPayment).toBeUndefined();
  });
});

describe("future instalments", () => {
  const row = (current: number, total: number, pendingBalance: number) => ({
    name: "X", date: "2026-11-03", amount: -600000, instalment: { current, total }, instalmentValue: 100000, monthlyRate: null, annualRate: null, pendingBalance,
  });

  it("spreads what is left over the months after the pay-by month", () => {
    const purchases = deferredPurchases([row(2, 4, 200000), row(1, 1, 0), row(1, 3, 0), row(2, 3, 100000)]);
    expect(purchases).toHaveLength(2);
    expect(futureInstalments(purchases, "2026-12-16", "2026-12")).toEqual([
      { month: "2027-01", amount: 200000 },
      { month: "2027-02", amount: 100000 },
    ]);
    expect(futureInstalments(purchases, "2026-12-16", "2027-02")).toEqual([{ month: "2027-02", amount: 100000 }]);
  });

  it("never asks for more than the card owes today", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    // Paid outside the records: only the balance shows it.
    await db.update(s.banks).set({ startingBalance: -50000, startingDate: "2026-12-05", startingIncludesDay: true });
    expect(await cardBills("2026-12")).toMatchObject([{ amount: 50000 }]);
    await db.update(s.banks).set({ startingBalance: 0 });
    expect(await cardBills("2026-12")).toHaveLength(0);
  });
});
