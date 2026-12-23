// The golden month: one made-up Colombian household, June 2026, every movement arriving
// the way it does in real life (alerts through POST /api/ingest, and what the owner says
// in Needs review). The figures below were added up by hand from the list; every screen's
// own loader has to show them to the peso. When one of these numbers moves, a screen
// stopped agreeing with docs/money-semantics.md.
//
// No real person, account or amount is in here.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth", () => ({ requireAuth: async () => null, getCurrentUser: async () => null }));
vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 5, 30, 12));

const TOKEN = "golden-month-token-0123456789abcdef0123";
const FM = { defaultStartDay: 1, overrides: {}, weekendRollback: false };
const JUNE = { from: "2026-06-01", to: "2026-06-30" };
const SAVINGS = "00000000001";
const CARD = "TC0000004242";
const WALLET = "3000000001";

// Added up by hand from MOVEMENTS and the decisions below.
const GOLDEN = {
  income: 10_000_000, // the salary, and nothing else that came in
  needs: 2_272_700, // rent 1.800.000 + groceries 450.000 + advance fee 7.900 + 4x1000 14.800
  commitments: 435_600, // paid back to a person 400.000 + card interest 35.600
  wants: 300_000, // restaurant 120.000 + shared dinner 100.000 of 200.000 + shop without a category 80.000
  spent: 3_008_300,
  saved: 500_000,
  unresolved: 150_000, // the transfer from a person nobody explained
  largest: 1_800_000,
};
const BUDGET = 5_000_000;
const GYM = 90_000; // a bill marked paid, with no movement

type Alert = [account: string, day: number, direction: "income" | "expense", amount: number, merchant: string];
const MOVEMENTS: Alert[] = [
  [SAVINGS, 1, "income", 10_000_000, "PAGO NOMINA EMPRESA EJEMPLO"],
  [SAVINGS, 2, "expense", 1_800_000, "ARRIENDO EJEMPLO"],
  [CARD, 3, "expense", 450_000, "SUPERMERCADO EJEMPLO"],
  [CARD, 5, "expense", 120_000, "RESTAURANTE EJEMPLO"],
  [CARD, 6, "expense", 200_000, "RESTAURANTE COMPARTIDO"],
  // Paying the card.
  [SAVINGS, 8, "expense", 3_000_000, "PAGO SUC VIRT TC VISA"],
  [CARD, 9, "income", 3_000_000, "ABONO SUCURSAL VIRTUAL"],
  // A cash advance: the principal on both sides, and its fee.
  [SAVINGS, 10, "income", 2_000_000, "ABONO SUCURSAL VIRTUAL"],
  [CARD, 10, "expense", 2_000_000, "AVANCE SUCURSAL VIRTUAL"],
  [CARD, 10, "expense", 7_900, "COMISION AVANCE SUCURSA"],
  // Topping up the wallet, and spending from it.
  [SAVINGS, 12, "expense", 300_000, "TRANSFERENCIA A NEQUI"],
  [WALLET, 12, "income", 300_000, "RECARGA DESDE BANCOLOMBIA"],
  [WALLET, 13, "expense", 80_000, "TIENDA DE BARRIO EJEMPLO"],
  // What the bank's text can't explain.
  [SAVINGS, 15, "income", 5_000_000, "ABONO EN CHEQUE"],
  [SAVINGS, 16, "income", 150_000, "TRANSFERENCIA DE PERSONA EJEMPLO"],
  [SAVINGS, 18, "expense", 400_000, "TRANSFERENCIA A PERSONA PRESTAMISTA"],
  [SAVINGS, 20, "expense", 500_000, "AHORRO PROGRAMADO EJEMPLO"],
  [SAVINGS, 21, "expense", 14_800, "IMPTO GOBIERNO 4X1000"],
  [CARD, 28, "expense", 35_600, "INTERESES CORRIENTES"],
];

let serial = 0;
async function alert([account, day, direction, amount, merchant]: Alert) {
  const { POST } = await import("@/app/api/ingest/route");
  const res = await POST(
    new NextRequest("http://localhost:3000/api/ingest", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ account, occurredAt: `2026-06-${String(day).padStart(2, "0")}T09:00`, amount, currency: "COP", direction, merchant, fingerprint: String(++serial).padStart(64, "0") }),
    }),
  );
  return (await res.json()).status as string;
}

async function idOf(description: string) {
  const { db } = await import("@/db");
  const { transactions } = await import("@/db/schema");
  const { eq } = await import("drizzle-orm");
  return (await db.select({ id: transactions.id }).from(transactions).where(eq(transactions.description, description)))[0].id;
}

/** Every figure of the month as each screen's own loader gives it. */
async function screens() {
  const [{ getHomeData }, { getOverviewData }, { loadTrends }, { getBudgetData }, { getBudgetOverview }, { getMonthTotals }, { getMoneyTotals }, { getCurrentMonthIncome }, summary] = await Promise.all([
    import("@/app/_home/load-home"),
    import("@/app/reports/load-overview"),
    import("@/app/trends/load-trends"),
    import("@/lib/budget-data"),
    import("@/lib/budget-overview"),
    import("@/lib/financial-health-data"),
    import("@/lib/money-flow"),
    import("@/lib/income-summary"),
    import("@/app/api/transactions/summary/route"),
  ]);
  const home = await getHomeData(JUNE.from, JUNE.to, FM);
  const overview = await getOverviewData(JUNE.from, JUNE.to, FM);
  const trends = (await loadTrends({ range: { kind: "months", count: 3 }, financialMonth: FM })).flows.find((f) => f.month === "2026-06")!;
  const budget = await getBudgetData("2026-06", FM);
  const budgetOverview = await getBudgetOverview(FM);
  const [health] = await getMonthTotals(["2026-06"], FM);
  const activity = await getMoneyTotals(JUNE);
  const goals = await getCurrentMonthIncome(FM);
  const api = await (await summary.GET(new NextRequest("http://localhost:3000/api/transactions/summary?month=2026-06"))).json();
  const apiTotal = (direction: string) => api.totals.find((t: { direction: string }) => t.direction === direction).total;
  return { home, overview, trends, budget, budgetOverview, health, activity, goals, api, apiTotal };
}

const add = (list: number[]) => list.reduce((s, v) => s + v, 0);

beforeAll(async () => {
  process.env.INGEST_TOKEN = TOKEN;
  migrateTestDb();
  await clearFixtures();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const { eq } = await import("drizzle-orm");

  await db.insert(s.appSettings).values([{ key: "default_currency", value: "COP" }, { key: "shared_cost_mode", value: "net" }]);
  await db.insert(s.banks).values([
    { accountNumber: SAVINGS, displayName: "Ahorros Bancolombia", cardType: "debitcard" },
    { accountNumber: CARD, displayName: "Tarjeta Bancolombia", cardType: "creditcard" },
    { accountNumber: WALLET, displayName: "Nequi", cardType: "debitcard" },
  ]);
  const category = async (name: string, budgetType: string | null, pattern: string | null, extra: { group?: string; configKey?: string } = {}) => {
    const [row] = await db.insert(s.categories).values({ name, group: extra.group ?? "", budgetType, configKey: extra.configKey ?? null }).returning();
    if (pattern) await db.insert(s.categoryRules).values({ categoryId: row.id, namePattern: pattern });
    return row.id;
  };
  await category("Salario", null, "NOMINA", { group: "income", configKey: "Salary" });
  await category("Arriendo", "nodig", "ARRIENDO");
  await category("Mercado", "nodig", "SUPERMERCADO");
  await category("Restaurantes", "willen", "RESTAURANTE");
  await category("Comisiones bancarias", "nodig", "COMISION");
  await category("Impuesto 4x1000", "nodig", "4X1000");
  await category("Intereses", "schulden", "INTERESES", { configKey: "Interest" });
  await category("Préstamos", "schulden", null, { configKey: "Loans" });
  await category("Ahorro", "sparen", "AHORRO PROGRAMADO", { group: "savings" });
  const sport = await category("Deporte", "willen", null);
  await db.insert(s.budgets).values({ amount: BUDGET });

  for (const m of MOVEMENTS) expect(await alert(m)).toBe("created");

  // Half of the shared dinner comes back.
  await db.update(s.transactions).set({ sharedWithCount: 2, expectedReimbursement: 100_000 }).where(eq(s.transactions.id, await idOf("RESTAURANTE COMPARTIDO")));
  // What the owner says in Needs review; the transfer from a person stays unexplained.
  const [debt] = await db.insert(s.debts).values({ name: "Préstamo de ejemplo", startingBalance: 5_000_000, startMonth: "2026-06", startDate: "2026-06-15" }).returning();
  const { resolveMovement } = await import("@/lib/resolve-movement");
  await resolveMovement({ id: await idOf("ABONO EN CHEQUE"), choice: "loan_received", debtId: debt.id, note: "Préstamo para ejemplo" });
  await resolveMovement({ id: await idOf("TRANSFERENCIA A PERSONA PRESTAMISTA"), choice: "debt_repayment", debtId: debt.id });
  // A bill marked paid by hand, with no movement for it.
  const [gym] = await db.insert(s.recurringItems).values({ name: "Gimnasio", type: "bill", amount: GYM, frequency: "monthly", dueDay: 25, startDate: "2026-01-25", categoryId: sport }).returning();
  await db.insert(s.billPayments).values({ recurringItemId: gym.id, month: "2026-06" });
}, 30_000);

afterAll(() => {
  delete process.env.INGEST_TOKEN;
  vi.useRealTimers();
  removeTestDb();
});

describe("the golden month, screen by screen", () => {
  it("Home", async () => {
    const { home } = await screens();
    expect(home).toMatchObject({ income: GOLDEN.income, spent: GOLDEN.spent, commitments: GOLDEN.commitments, saved: GOLDEN.saved, unresolved: GOLDEN.unresolved });
    // The money flow chart and the month's bars are the same money.
    expect(add(home.flowDays.map((d) => d.in))).toBe(GOLDEN.income);
    expect(add(home.flowDays.map((d) => d.out))).toBe(GOLDEN.spent);
    expect(home.chartMonths.at(-1)).toMatchObject({ month: "2026-06", income: GOLDEN.income, expense: GOLDEN.spent });
  });

  it("Insights › Overview", async () => {
    const { overview } = await screens();
    expect(overview).toMatchObject({ income: GOLDEN.income, expense: GOLDEN.spent, commitments: GOLDEN.commitments, saved: GOLDEN.saved, unresolved: GOLDEN.unresolved });
    expect(overview.largest).toMatchObject({ amount: GOLDEN.largest, categoryName: "Arriendo" });
    expect(overview.uncategorised).toEqual({ count: 1, amount: 80_000 });
    // By account and by day, and by category with what has none, it is the same spending.
    expect(add(overview.accountsSpend.map((a) => a.total))).toBe(GOLDEN.spent);
    expect(add(overview.calendar.map((d) => d.spent))).toBe(GOLDEN.spent);
    expect(add(overview.spendingAll.map((c) => c.spent)) + overview.uncategorised.amount).toBe(GOLDEN.spent);
  });

  it("Insights › Trends", async () => {
    const { trends } = await screens();
    expect(trends).toEqual({ month: "2026-06", income: GOLDEN.income, needs: GOLDEN.needs, commitments: GOLDEN.commitments, wants: GOLDEN.wants, saved: GOLDEN.saved, expense: GOLDEN.spent });
  });

  it("Insights › Health, and the income Goals plans with", async () => {
    const { health, goals } = await screens();
    expect(health).toEqual({ month: "2026-06", income: GOLDEN.income, expenses: GOLDEN.spent, variableSpend: GOLDEN.spent });
    expect(goals).toBe(GOLDEN.income);
  });

  it("Plan › Budget", async () => {
    const { budget, budgetOverview } = await screens();
    expect(budget.income).toBe(GOLDEN.income);
    expect(budget.byBudgetType).toEqual({ nodig: GOLDEN.needs, schulden: GOLDEN.commitments, willen: GOLDEN.wants, sparen: GOLDEN.saved });
    expect(budgetOverview.totalSpent).toBe(GOLDEN.spent);
    expect(budgetOverview).toMatchObject({ income: GOLDEN.income, incomeSource: "received" });
  });

  it("Activity and its summary endpoint", async () => {
    const { activity, api, apiTotal } = await screens();
    expect(activity).toEqual({ income: GOLDEN.income, needs: GOLDEN.needs, commitments: GOLDEN.commitments, wants: GOLDEN.wants, spent: GOLDEN.spent, saved: GOLDEN.saved, paidBack: 0, unresolved: GOLDEN.unresolved });
    expect([apiTotal("income"), apiTotal("expense"), api.saved, api.commitments, api.unresolved]).toEqual([GOLDEN.income, GOLDEN.spent, GOLDEN.saved, GOLDEN.commitments, GOLDEN.unresolved]);
  });

  it("only the unexplained transfer and the shop wait in Needs review", async () => {
    const { getNeedsReviewTransactions } = await import("@/lib/needs-review");
    expect((await getNeedsReviewTransactions()).map((r) => r.description)).toEqual(["TRANSFERENCIA DE PERSONA EJEMPLO", "TIENDA DE BARRIO EJEMPLO"]);
  });
});

describe("a bill marked paid without a movement", () => {
  const safe = async () => {
    const { getBudgetOverview } = await import("@/lib/budget-overview");
    const { getBillStatuses, UPCOMING_TYPES } = await import("@/lib/bill-status");
    const { budgetBills, safeToSpend } = await import("@/lib/safe-to-spend");
    return safeToSpend(await getBudgetOverview(FM), budgetBills(await getBillStatuses("2026-06", FM, UPCOMING_TYPES)), "budgeted", "2026-06-30")!;
  };

  it("stays out of what is safe to spend, and moves to spent once it is recorded", async () => {
    expect(await safe()).toMatchObject({ target: BUDGET, spent: GOLDEN.spent, reserved: GYM, amount: BUDGET - GOLDEN.spent - GYM });

    const { getUnrecordedBills, recordBillPayment } = await import("@/lib/record-bill-payment");
    const [bill] = await getUnrecordedBills("2026-06");
    expect(bill).toMatchObject({ name: "Gimnasio", amount: GYM, date: "2026-06-30", account: null });
    expect(await recordBillPayment(bill.recurringItemId, "2026-06")).not.toBeNull();
    expect(await safe()).toMatchObject({ spent: GOLDEN.spent + GYM, reserved: 0, amount: BUDGET - GOLDEN.spent - GYM });
    // Only once.
    expect(await getUnrecordedBills("2026-06")).toEqual([]);
    expect(await recordBillPayment(bill.recurringItemId, "2026-06")).toBeNull();
  });

  it("keeps its movement through the rules pass and counts the bank's alert as the same money", async () => {
    const { applyAllRules } = await import("@/lib/apply-rules");
    await applyAllRules();
    expect((await safe()).reserved).toBe(0);
    const { db } = await import("@/db");
    const { recurringItems } = await import("@/db/schema");
    await db.update(recurringItems).set({ matchPattern: "GIMNASIO" });
    expect(await alert([SAVINGS, 29, "expense", GYM, "GIMNASIO EJEMPLO"])).toBe("duplicate");
    expect((await safe()).spent).toBe(GOLDEN.spent + GYM);
  });
});
