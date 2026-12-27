// One made-up household with every trap from the real instance: an early salary that
// funds January, a card payment made before the card's starting balance, an imported
// statement, a loan with a bank payoff value and bills marked paid by hand (with and
// without a movement). Every screen's loader must give the same figures.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";
import type { ParsedRow } from "@/lib/bank-parsers";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth", () => ({
  requireAuth: async () => null,
  getCurrentUser: async () => ({ id: testUserId, name: "Persona Ejemplo", firstName: "Persona" }),
}));
vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2027, 0, 15, 12));

const TOKEN = "screens-consistency-token-0123456789abcdef";
const FM = { defaultStartDay: 1, overrides: {}, weekendRollback: false };
const SAVINGS = "00000000001";
const CARD = "TC0000004242";
let testUserId = 1;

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
  const [owner] = await db.insert(s.users).values({ email: "persona@example.test", name: "Persona Ejemplo", passwordHash: "x" }).returning();
  testUserId = owner.id;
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

  const [internet, luz] = await db.insert(s.recurringItems).values([
    { name: "Internet", type: "bill", amount: 150_000, frequency: "monthly", dueDay: 10, startDate: "2026-01-10", categoryId: bills.id, budgetType: "nodig" },
    { name: "Luz", type: "bill", amount: 100_000, frequency: "monthly", dueDay: 8, startDate: "2026-01-08", categoryId: bills.id, budgetType: "nodig" },
    { name: "Agua", type: "bill", amount: 80_000, frequency: "monthly", dueDay: 20, startDate: "2026-01-20", categoryId: bills.id, budgetType: "nodig" },
  ]).returning();
  // The salary recurrence gives the next payday (30 Jan); the category budgets give
  // "Libre hasta el próximo pago" its per-category limits.
  await db.insert(s.recurringItems).values({
    name: "Nómina", type: "income", amount: 2_800_000, frequency: "monthly", dueDay: 30,
    startDate: "2026-01-30", categoryId: salary.id, matchPattern: "NOMINA",
  });
  await db.insert(s.budgetTargets).values([
    { year: 0, month: 0, categoryId: groceries.id, targetAmount: 500_000 },
    { year: 0, month: 0, categoryId: bills.id, targetAmount: 150_000 },
  ]);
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
  it("available to spend: Home's Libre in Insights › Overview, the budget's remainder beside it", async () => {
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
    // What is left to spend is Home's Libre, never a second figure from the budgets.
    const { getFreeMoneyState } = await import("@/lib/free-money");
    const { libreNow } = await import("@/lib/libre-now");
    const libre = libreNow(await getFreeMoneyState(FM), "2027-01-15")!;
    expect(libre.status).toBe("free");
    expect(data.hint).toMatchObject({ amount: libre.amount, until: libre.until, reserved: available.reserved, reservedUnrecorded: 150_000 });
    expect(data.periodDaysLeft).toBe(17);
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

  it("libre hasta el próximo pago: one figure for Home, its breakdown and the budget editor", async () => {
    const { getFreeMoneyState } = await import("@/lib/free-money");
    const { computeFreeBreakdown } = await import("@/lib/free-money-calc");
    const state = (await getFreeMoneyState(FM))!;
    expect(state).not.toBeNull();
    // Cycle: the salary arrived 30 Dec (funds January), the next one is due 30 Jan.
    expect(state.since).toBe("2026-12-30");
    expect(state.until).toBe("2027-01-30");
    expect(state.accounts).toBe(3_600_000);
    // The forecast's list before payday: Agua (80.000 on 20 Jan); plus Internet
    // (150.000, marked paid with no movement, due 10 Jan after the card balance Dec 31).
    expect(state.bills).toBe(230_000);
    // Mercado: 500.000 limit − 300.000 spent (200.000 supermarket + 100.000 card purchase) = 200.000 left.
    // Servicios: 150.000 − 100.000 (Luz) = 50.000 left, with Agua + Internet 230.000 pending → reserves 230.000.
    const mercado = state.breakdown.categories.find((c) => c.categoryName === "Mercado")!;
    const servicios = state.breakdown.categories.find((c) => c.categoryName === "Servicios")!;
    expect(mercado).toMatchObject({ limit: 500_000, spent: 300_000, left: 200_000, pendingBills: 0, reserve: 200_000 });
    expect(servicios).toMatchObject({ limit: 150_000, spent: 100_000, left: 50_000, pendingBills: 230_000, reserve: 230_000 });
    // 3.600.000 − 230.000 bills − (200.000 + max(0, 50.000 − 230.000)) = 3.170.000.
    expect(state.breakdown.amount).toBe(3_170_000);
    expect(state.breakdown.shortfall).toBe(0);

    // The dialog's live preview uses the same calculation with the draft limits.
    const preview = computeFreeBreakdown({
      categories: state.categories,
      limits: { [mercado.categoryId]: 400_000, [servicios.categoryId]: 250_000 },
      accounts: state.accounts,
      bills: state.bills,
      hasOverall: state.hasOverall,
      recurringMode: state.recurringMode,
    });
    // 3.600.000 − 230.000 − (100.000 left + max(0, 150.000 left − 230.000 pending)) = 3.270.000.
    expect(preview.amount).toBe(3_270_000);
  });

  it("edit all budgets: one save stores every target and records the change", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { and, eq } = await import("drizzle-orm");
    const { saveAllCategoryBudgetsAction } = await import("@/app/actions/budget-settings");
    const cats = await db.select().from(s.categories);
    const groceries = cats.find((c) => c.name === "Mercado")!;
    const bills = cats.find((c) => c.name === "Servicios")!;
    const result = await saveAllCategoryBudgetsAction([
      { categoryId: groceries.id, amount: 450_000 },
      { categoryId: bills.id, amount: 0 },
    ]);
    expect(result).toEqual({});
    const targets = await db
      .select()
      .from(s.budgetTargets)
      .where(and(eq(s.budgetTargets.year, 0), eq(s.budgetTargets.month, 0)));
    expect(targets.map((t) => [t.categoryId, t.targetAmount])).toEqual([[groceries.id, 450_000]]);
    const log = await db.select().from(s.activityLog).orderBy(s.activityLog.id);
    expect(log.at(-1)?.kind).toBe("budgetsEdited");
    // Put the fixture's budgets back for any later test.
    await db.insert(s.budgetTargets).values({ year: 0, month: 0, categoryId: bills.id, targetAmount: 150_000 });
    await db.update(s.budgetTargets).set({ targetAmount: 500_000 }).where(eq(s.budgetTargets.id, targets[0].id));
  });

  it("no known next payday: Home keeps its current hero (no Libre figure)", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    const [salary] = await db.select().from(s.recurringItems).where(eq(s.recurringItems.name, "Nómina"));
    await db.update(s.recurringItems).set({ active: false, paused: true }).where(eq(s.recurringItems.id, salary.id));
    try {
      const { getFreeMoneyState } = await import("@/lib/free-money");
      expect(await getFreeMoneyState(FM)).toBeNull();
    } finally {
      await db.update(s.recurringItems).set({ active: true, paused: false }).where(eq(s.recurringItems.id, salary.id));
    }
  });
});
