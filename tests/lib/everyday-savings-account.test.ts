// The Colombian everyday account is a cuenta de ahorros: with type Savings it works like a
// checking account on every screen, and only an account marked for money set aside counts
// as saved. Every account, name and amount is made up.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 5, 30, 12));

const EVERYDAY = "00000000001";
const WALLET = "3000000001";
const POT = "00000000055";
let serial = 0;

async function arrive(account: string, direction: "income" | "expense", amount: number, name: string, date = "2026-06-10") {
  const { importParsedRows } = await import("@/lib/import-rows");
  await importParsedRows([{ date, name, account, counterAccount: "", code: "", direction, amount, type: "", description: name, hash: `h${++serial}` }], { source: "bank", alert: true });
}

async function june() {
  const { getMoneyTotals } = await import("@/lib/money-flow");
  return getMoneyTotals({ from: "2026-06-01", to: "2026-06-30" });
}

beforeAll(() => migrateTestDb());
afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});
beforeEach(async () => {
  await clearFixtures();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  await db.insert(s.banks).values([
    { accountNumber: EVERYDAY, displayName: "Ahorros Bancolombia", cardType: "savings", startingBalance: 1000 },
    { accountNumber: WALLET, displayName: "Nequi", cardType: "debitcard", startingBalance: 0 },
    { accountNumber: POT, displayName: "Bolsillo Davivienda", cardType: "savings", transferKind: "savings", startingBalance: 7000 },
  ]);
});

describe("an everyday account of type savings", () => {
  it("topping up the wallet from it, or sending money back, is neither saved nor taken from savings", async () => {
    await arrive(EVERYDAY, "expense", 200, "TRANSFERENCIA A NEQUI");
    await arrive(WALLET, "income", 200, "RECARGA DESDE BANCOLOMBIA");
    await arrive(WALLET, "expense", 50, "TRANSFERENCIA A BANCOLOMBIA");
    expect(await june()).toMatchObject({ income: 0, spent: 0, saved: 0, unresolved: 0 });
  });

  it("money to the account marked for it is saved once both legs are in, and taken back the same way", async () => {
    await arrive(EVERYDAY, "expense", 300, "TRANSFERENCIA A DAVIVIENDA");
    expect(await june()).toMatchObject({ spent: 0, unresolved: 0 });
    await arrive(POT, "income", 300, "TRANSFERENCIA DESDE BANCOLOMBIA");
    expect(await june()).toMatchObject({ saved: 300, spent: 0, unresolved: 0 });
    await arrive(EVERYDAY, "income", 100, "TRANSFERENCIA DESDE DAVIVIENDA", "2026-06-20");
    await arrive(POT, "expense", 100, "TRANSFERENCIA A BANCOLOMBIA", "2026-06-20");
    expect(await june()).toMatchObject({ saved: 200, spent: 0, unresolved: 0 });
  });

  it("a pair's kind reads the same in a query over transactions alone", async () => {
    await arrive(EVERYDAY, "expense", 300, "TRANSFERENCIA A DAVIVIENDA");
    await arrive(POT, "income", 300, "TRANSFERENCIA DESDE BANCOLOMBIA");
    const { db } = await import("@/db");
    const { transactions } = await import("@/db/schema");
    const { effectiveTransferTypeExpr, savedTransferExpr } = await import("@/lib/internal-transfers");
    const rows = await db.select({ kind: effectiveTransferTypeExpr, saved: savedTransferExpr }).from(transactions).orderBy(transactions.id);
    expect(rows).toEqual([{ kind: "savings", saved: 1 }, { kind: null, saved: 0 }]);
  });

  it("is what Upcoming's balance starts from; the marked one isn't", async () => {
    await arrive(EVERYDAY, "expense", 40, "TIENDA EJEMPLO");
    const { getCheckingBalance } = await import("@/lib/account-balances");
    const balance = await getCheckingBalance("2026-06-01", "2026-06-30");
    expect(balance).toMatchObject({ count: 2, balance: 960 });
    expect(balance.flows.get("2026-06-10")).toBe(-40);
  });

  it("the forecast moves no money for a top-up between the two", async () => {
    const { getCashFlowForecast } = await import("@/lib/cash-flow-forecast");
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    await db.insert(s.transactions).values({ date: "2026-07-05", direction: "expense", type: "variabel", amount: 200, description: "TRANSFERENCIA A NEQUI", account: EVERYDAY, source: "bank" });
    expect((await getCashFlowForecast({ defaultStartDay: 1, overrides: {}, weekendRollback: false })).events).toEqual([]);
  });

  it("pays a bill marked paid when it is the only everyday account", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    await db.delete(s.banks).where(eq(s.banks.accountNumber, WALLET));
    const [gym] = await db.insert(s.recurringItems).values({ name: "Gimnasio", type: "bill", amount: 90, frequency: "monthly", dueDay: 25, startDate: "2026-01-25" }).returning();
    await db.insert(s.billPayments).values({ recurringItemId: gym.id, month: "2026-06" });
    const { getUnrecordedBills } = await import("@/lib/record-bill-payment");
    expect(await getUnrecordedBills("2026-06")).toMatchObject([{ account: { number: EVERYDAY } }]);
  });

  it("is no emergency fund; the marked one is", async () => {
    await arrive(EVERYDAY, "expense", 700, "TIENDA EJEMPLO", "2026-05-10");
    const { getHealthMetrics } = await import("@/lib/financial-health-data");
    expect((await getHealthMetrics({ defaultStartDay: 1, overrides: {}, weekendRollback: false })).metrics.emergencyFundMonths).toBe(10);
  });
});
