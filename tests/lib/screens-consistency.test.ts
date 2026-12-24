// One made-up household with every trap from the real instance: an early salary that
// funds January, a card payment made before the card's starting balance, an imported
// statement, a loan with a bank payoff value and bills marked paid by hand (with and
// without a movement). Every screen's loader must give the same figures.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";
import type { ParsedRow } from "@/lib/bank-parsers";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth", () => ({ requireAuth: async () => null }));
vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2027, 0, 15, 12));

const TOKEN = "screens-consistency-token-0123456789abcdef";
const FM = { defaultStartDay: 1, overrides: {}, weekendRollback: false };
const SAVINGS = "00000000001";
const CARD = "TC0000004242";

let serial = 0;
async function arrive(date: string, account: string, direction: "income" | "expense", amount: number, text: string) {
  const { importParsedRows } = await import("@/lib/import-rows");
  const row: ParsedRow = { date, name: text, account, counterAccount: "", code: "", direction, amount, type: "", description: text, hash: `sc${++serial}` };
  return importParsedRows([row], { source: "bank", alert: true });
}

beforeAll(async () => {
  process.env.INGEST_TOKEN = TOKEN;
  migrateTestDb();
  await clearFixtures();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  for (const [key, value] of [
    ["default_currency", "COP"],
    ["budget_recurring_mode", "always"],
    ["income_funding_since", "2026-12-01"],
    ["income_funding_days", "5"],
    ["income_funding_weekend_rollback", "1"],
  ]) await db.insert(s.appSettings).values({ key, value });

  const [salary] = await db.insert(s.categories).values({ name: "Salario", group: "income", configKey: "Salary" }).returning();
  const [groceries] = await db.insert(s.categories).values({ name: "Mercado", group: "variable", budgetType: "nodig" }).returning();
  const [bills] = await db.insert(s.categories).values({ name: "Servicios", group: "variable", budgetType: "nodig" }).returning();
  await db.insert(s.categoryRules).values([
    { categoryId: salary.id, namePattern: "NOMINA" },
    { categoryId: groceries.id, namePattern: "SUPERMERCADO" },
    { categoryId: bills.id, namePattern: "PAGO LUZ" },
  ]);
  await db.insert(s.budgets).values({ amount: 3_000_000, period: "monthly", active: true });

  const [savings, card] = await db.insert(s.banks).values([
    { accountNumber: SAVINGS, displayName: "Ahorros Ejemplo", cardType: "savings" },
    { accountNumber: CARD, displayName: "Tarjeta Ejemplo", cardType: "creditcard" },
  ]).returning();

  const { POST } = await import("@/app/api/balances/route");
  await POST(new NextRequest("http://localhost/api/balances", { method: "POST", body: JSON.stringify({ date: "2026-12-01", includesDay: true, entries: [{ kind: "bank", id: savings.id, amount: 2_000_000 }] }) }));
  await POST(new NextRequest("http://localhost/api/balances", { method: "POST", body: JSON.stringify({ date: "2026-12-31", includesDay: true, entries: [{ kind: "bank", id: card.id, amount: 300_000 }] }) }));

  // Card paid (both legs) before the card's starting balance; early salary; statement rows.
  await arrive("2026-12-20", SAVINGS, "expense", 500_000, "PAGO TARJETA 4242");
  await arrive("2026-12-20", CARD, "income", 500_000, "ABONO SUCURSAL VIRTUAL");
  await arrive("2026-12-30", SAVINGS, "income", 2_800_000, "PAGO NOMINA EJEMPLO");
  await arrive("2027-01-05", SAVINGS, "expense", 200_000, "SUPERMERCADO EJEMPLO");
  await arrive("2027-01-08", SAVINGS, "expense", 100_000, "PAGO LUZ");

  await db.insert(s.transactions).values({
    date: "2027-01-10", direction: "expense", type: "variabel", amount: 100_000, description: "COMPRA TARJETA EJEMPLO",
    account: CARD, categoryId: groceries.id, source: "bank", importHash: "card-purchase",
  });

  const [internet, luz, agua] = await db.insert(s.recurringItems).values([
    { name: "Internet", type: "bill", amount: 150_000, frequency: "monthly", dueDay: 10, startDate: "2026-01-10", categoryId: bills.id, budgetType: "nodig" },
    { name: "Luz", type: "bill", amount: 100_000, frequency: "monthly", dueDay: 8, startDate: "2026-01-08", categoryId: bills.id, budgetType: "nodig" },
    { name: "Agua", type: "bill", amount: 80_000, frequency: "monthly", dueDay: 20, startDate: "2026-01-20", categoryId: bills.id, budgetType: "nodig" },
  ]).returning();
  const { eq } = await import("drizzle-orm");
  const [luzTx] = await db.select().from(s.transactions).where(eq(s.transactions.description, "PAGO LUZ"));
  // Internet: marked paid with no movement (unrecorded, still reserved). Luz: paid by hand with a movement.
  await db.insert(s.billPayments).values([
    { recurringItemId: internet.id, month: "2027-01" },
    { recurringItemId: luz.id, month: "2027-01", transactionId: luzTx.id },
  ]);

  const [loan] = await db.insert(s.debts).values({
    name: "Crédito Banco", direction: "owe", startingBalance: 2_000_000, minimumPayment: 200_000,
    startMonth: "2026-11", startDate: "2026-11-01", balanceDate: "2027-01-01", interestRate: 12,
  }).returning();
  await db.insert(s.debtBankValues).values({ debtId: loan.id, date: "2027-01-10", amount: 2_050_000 });
});

afterAll(() => {
  delete process.env.INGEST_TOKEN;
  vi.useRealTimers();
  removeTestDb();
});

describe("every screen agrees on one household", () => {
  it("available to spend: Home, Budget and Insights › Overview", async () => {
    const { getBudgetOverview } = await import("@/lib/budget-overview");
    const { getBillStatuses, UPCOMING_TYPES } = await import("@/lib/bill-status");
    const { budgetBills, safeToSpend } = await import("@/lib/safe-to-spend");
    const { getOverviewData } = await import("@/app/reports/load-overview");
    const overview = await getBudgetOverview(FM);
    const statuses = await getBillStatuses("2027-01", FM, UPCOMING_TYPES);
    const available = safeToSpend(overview, budgetBills(statuses), "always", "2027-01-15")!;
    // 3.000.000 budget − 400.000 spent − (150.000 internet unrecorded + 80.000 water) reserved
    expect(available).toMatchObject({ target: 3_000_000, spent: 400_000, reserved: 230_000, amount: 2_370_000 });

    const data = await getOverviewData("2027-01-01", "2027-01-31", FM);
    expect(data.hint).toMatchObject({ amount: available.amount, reserved: available.reserved, reservedUnrecorded: 150_000 });
    // The hero sentence's "left for everything else" (budget − committed) is the same figure.
    expect(data.budgetTarget! - data.totals.committed!).toBe(available.amount);
  });

  it("month spending: Home, Overview and money totals", async () => {
    const { getHomeData } = await import("@/app/_home/load-home");
    const { getOverviewData } = await import("@/app/reports/load-overview");
    const { getMoneyTotals } = await import("@/lib/money-flow");
    const home = await getHomeData("2027-01-01", "2027-01-31", FM);
    const overview = await getOverviewData("2027-01-01", "2027-01-31", FM);
    const totals = await getMoneyTotals({ from: "2027-01-01", to: "2027-01-31" });
    expect(home.spent).toBe(400_000);
    expect(home.income).toBe(2_800_000);
    expect(overview.expense).toBe(home.spent);
    expect(totals.spent).toBe(home.spent);
    expect(totals.income).toBe(home.income);
  });

  it("owed and net worth: Debts, Net worth, Home's card and the snapshot", async () => {
    const { loadDebtsData } = await import("@/app/debts/load-debts");
    const { loadNetWorth } = await import("@/app/net-worth/load-net-worth");
    const { computeNetWorth } = await import("@/lib/net-worth-snapshots");
    const debts = await loadDebtsData();
    const worth = await loadNetWorth("6m", FM);
    const snapshot = await computeNetWorth();
    expect(worth.debts).toBe(debts.totalDebt);
    expect(snapshot.totalDebt).toBe(debts.totalDebt);
    expect(snapshot.netWorth).toBe(worth.netWorth);
    expect(snapshot.totalAssets).toBe(worth.assets);
    // Card account owes 400.000 (300.000 starting − 100.000) and the loan is at the bank's value.
    expect(debts.cardDebts.reduce((s, c) => s + c.owed, 0)).toBe(400_000);
    expect(debts.totalDebt).toBeGreaterThanOrEqual(2_400_000);
    // A basis change is never reported as debt paid in What changed.
    const loanRowInDebts = worth.changes.groups.find((g) => g.group === "debts")?.rows.find((r) => r.key.startsWith("debt-"));
    expect(loanRowInDebts).toBeUndefined();
    expect(worth.changes.groups.find((g) => g.group === "revaluation")?.rows.length).toBeGreaterThan(0);
  });

  it("accounts total: Home, Accounts history and the forecast start", async () => {
    const { getBankBalances, getAccountBalanceHistory } = await import("@/lib/account-balances");
    const { totalOfAccounts } = await import("@/lib/account-names");
    const { getCashFlowForecast } = await import("@/lib/cash-flow-forecast");
    const total = totalOfAccounts(await getBankBalances());
    // 2.000.000 + (−500.000 card payment) + 2.800.000 salary − 200.000 − 100.000, card −400.000
    expect(total).toBe(3_600_000);
    expect((await getAccountBalanceHistory()).at(-1)!.balance).toBe(total);
    expect((await getCashFlowForecast(FM)).current).toBe(total);
  });
});
