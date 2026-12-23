// One made-up household, the card as a debt: net worth, the accounts page, Home and the
// forecast show the same money to the peso, and Data health has nothing to report.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth", () => ({ requireAuth: async () => null }));
vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 11, 31, 12));

const TOKEN = "screens-agree-token-0123456789abcdef01";
const FM = { defaultStartDay: 1, overrides: {}, weekendRollback: false };
const SAVINGS = "00000000001";
const CARD = "TC0000004242";
const WALLET = "3000000001";
// 8.000.000 in savings, 200.000 less a 30.000 purchase in the wallet (of which the
// household's share is 20.000), and 1.500.000 plus a 50.000 purchase owed on the card.
const EXPECTED = { net: 8_000_000 + 170_000 - 1_550_000, cash: 8_170_000, owed: 1_550_000 };

let serial = 0;
async function alert(account: string, amount: number, merchant: string) {
  const { POST } = await import("@/app/api/ingest/route");
  await POST(new NextRequest("http://localhost/api/ingest", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ account, occurredAt: "2026-12-31T18:00", amount, currency: "COP", direction: "expense", merchant, fingerprint: String(++serial).padStart(64, "0") }),
  }));
}

beforeAll(async () => {
  process.env.INGEST_TOKEN = TOKEN;
  migrateTestDb();
  await clearFixtures();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const { eq } = await import("drizzle-orm");
  await db.insert(s.appSettings).values({ key: "default_currency", value: "COP" });
  const [savings, card, wallet] = await db.insert(s.banks).values([
    { accountNumber: SAVINGS, displayName: "Ahorros Ejemplo", cardType: "savings" },
    { accountNumber: CARD, displayName: "Visa", cardType: "creditcard" },
    { accountNumber: WALLET, displayName: "Nequi", cardType: "debitcard" },
  ]).returning();
  const [debt] = await db.insert(s.debts).values({ name: "Tarjeta Visa", startingBalance: 1_500_000, minimumPayment: 300_000, startMonth: "2026-12", startDate: "2026-12-01", balanceDate: "2026-12-30" }).returning();
  const [bill] = await db.insert(s.recurringItems).values({ name: "Pago tarjeta", type: "debt", amount: 300_000, frequency: "monthly", dueDay: 15, startDate: "2026-01-15" }).returning();
  await db.insert(s.debtRecurring).values({ debtId: debt.id, recurringItemId: bill.id });
  await db.insert(s.goals).values({ goalType: "savings", name: "Viaje", targetAmount: 6_000_000, currentAmount: 2_000_000, monthlyContribution: 500_000 });

  const { POST } = await import("@/app/api/balances/route");
  await POST(new NextRequest("http://localhost/api/balances", { method: "POST", body: JSON.stringify({ date: "2026-12-31", includesDay: true, entries: [{ kind: "bank", id: savings.id, amount: 8_000_000 }, { kind: "bank", id: card.id, amount: 1_500_000 }, { kind: "bank", id: wallet.id, amount: 200_000 }] }) }));
  // Later the same day.
  await alert(CARD, 50_000, "COMPRA EJEMPLO");
  await alert(WALLET, 30_000, "TIENDA EJEMPLO");
  await db.update(s.transactions).set({ correctedAmount: 20_000 }).where(eq(s.transactions.description, "TIENDA EJEMPLO"));
});

afterAll(() => {
  delete process.env.INGEST_TOKEN;
  vi.useRealTimers();
  removeTestDb();
});

describe("every screen, the same money", () => {
  it("net worth, on its page, in Home's card and in the daily snapshot", async () => {
    const { loadNetWorth } = await import("@/app/net-worth/load-net-worth");
    const { computeNetWorth } = await import("@/lib/net-worth-snapshots");
    // Home's net worth card and Insights › Net worth draw this same load.
    const page = await loadNetWorth("6m", FM);
    expect({ net: page.netWorth, cash: page.assets, owed: page.debts }).toEqual(EXPECTED);
    expect(page.stacked.net.at(-1)).toBe(EXPECTED.net);
    const snapshot = await computeNetWorth();
    expect({ net: snapshot.netWorth, cash: snapshot.totalAssets, owed: snapshot.totalDebt }).toEqual(EXPECTED);
  });

  it("the accounts page, its chart and Home's accounts card", async () => {
    const { getAccountBalanceHistory, getBankBalances } = await import("@/lib/account-balances");
    const { totalOfAccounts } = await import("@/lib/account-names");
    expect(totalOfAccounts(await getBankBalances())).toBe(EXPECTED.net);
    expect((await getAccountBalanceHistory()).at(-1)!.balance).toBe(EXPECTED.net);
  });

  it("the forecast's starting point and Upcoming's checking balance", async () => {
    const { getCashFlowForecast } = await import("@/lib/cash-flow-forecast");
    const { getCheckingBalance } = await import("@/lib/account-balances");
    const forecast = await getCashFlowForecast(FM);
    expect(forecast.current).toBe(EXPECTED.net);
    expect(forecast.status).not.toBe("unknown");
    expect((await getCheckingBalance("2026-12-01", "2026-12-31")).balance).toBe(EXPECTED.cash);
  });

  it("Data health has no balance to report", async () => {
    const { getMoneyHealth } = await import("@/lib/money-health");
    expect(await getMoneyHealth()).toMatchObject({ noBalance: [], differences: [], untiedCardDebts: [] });
  });

  it("the screens add the accounts up with the same function", async () => {
    const fs = await import("node:fs");
    for (const file of ["src/app/page.tsx", "src/components/settings/accounts/accounts-overview-client.tsx"]) {
      expect(fs.readFileSync(file, "utf8"), file).toContain("totalOfAccounts(");
    }
  });
});
