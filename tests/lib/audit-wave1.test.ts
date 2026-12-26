// Regression tests for Wave 1 audit fixes (wrong figures):
// 1. bill-status debtStatuses skips debts already represented by a credit card account.
// 2. load-overview "Week by week" excludes card payment obligations from spending bills.
// 3. load-trends excludes pending end-of-month salaries that fund the next month.
// 4. activity-list daily subtotals do not double-discount reimbursements.
// 5. needs-review excludes reimbursement rows.
// 6. monthly-review computes savingsRatePct from (income - spending) / income and renames savings -> setAside.
// 7. financial-health-data honours budget recurring mode "exclude" for budgetAdherence.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";
import { buildMonthlyReviewPayload } from "@/lib/monthly-review";

vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 9, 20, 12)); // 20 Oct 2026

const FM = { defaultStartDay: 1, overrides: {}, weekendRollback: false };

beforeAll(migrateTestDb);
afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});
beforeEach(async () => {
  await clearFixtures();
});

describe("Wave 1 item 1: bill-status skips card-linked debts", () => {
  it("does not emit both a card obligation and a debt instalment for the same credit card (via bankId or matching name)", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { getBillStatuses, UPCOMING_TYPES } = await import("@/lib/bill-status");

    const [cardById] = await db
      .insert(s.banks)
      .values({
        accountNumber: "TC-1111",
        displayName: "Visa Norte",
        cardType: "creditcard",
        startingBalance: -400_000,
        startingDate: "2026-10-01",
        statementDay: 15,
        paymentDueDay: 25,
        creditLimit: 2_000_000,
      })
      .returning();

    await db.insert(s.debts).values({
      name: "Plan Visa Norte",
      direction: "owe",
      bankId: cardById.id,
      startingBalance: 400_000,
      minimumPayment: 80_000,
      startMonth: "2026-09",
      startDate: "2026-09-25",
      balanceDate: "2026-10-01",
      firstPaymentMonth: "2026-10",
    });

    await db.insert(s.banks).values({
      accountNumber: "TC-2222",
      displayName: "Mastercard Sur",
      cardType: "creditcard",
      startingBalance: -250_000,
      startingDate: "2026-10-01",
      statementDay: 15,
      paymentDueDay: 26,
      creditLimit: 1_500_000,
    });

    // Linked only by name ("Tarjeta Mastercard Sur" matches "Mastercard Sur").
    await db.insert(s.debts).values({
      name: "Tarjeta Mastercard Sur",
      direction: "owe",
      bankId: null,
      startingBalance: 250_000,
      minimumPayment: 50_000,
      startMonth: "2026-09",
      startDate: "2026-09-26",
      balanceDate: "2026-10-01",
      firstPaymentMonth: "2026-10",
    });

    // Standalone loan: MUST still appear.
    const [loan] = await db
      .insert(s.debts)
      .values({
        name: "Crédito moto",
        direction: "owe",
        bankId: null,
        startingBalance: 1_000_000,
        minimumPayment: 100_000,
        startMonth: "2026-09",
        startDate: "2026-09-22",
        balanceDate: "2026-10-01",
        firstPaymentMonth: "2026-10",
      })
      .returning();

    const statuses = await getBillStatuses("2026-10", FM, UPCOMING_TYPES);
    const cardKeys = statuses.filter((b) => b.source === "card").map((b) => b.item.name);
    const debtNames = statuses.filter((b) => b.source === "debt").map((b) => b.item.name);

    expect(cardKeys.sort()).toEqual(["Mastercard Sur", "Visa Norte"]);
    expect(debtNames).toEqual([loan.name]);
  });
});

describe("Wave 1 item 2: load-overview excludes card payments from week-by-week bills", () => {
  it("keeps credit card payment obligations out of flow[].bills and running total billsDue", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { getOverviewData } = await import("@/app/reports/load-overview");

    await db.insert(s.banks).values({
      accountNumber: "TC-3333",
      displayName: "Visa Centro",
      cardType: "creditcard",
      startingBalance: -300_000,
      startingDate: "2026-10-01",
      statementDay: 10,
      paymentDueDay: 25,
      creditLimit: 1_000_000,
    });

    const [utilities] = await db.insert(s.categories).values({ name: "Servicios", group: "", budgetType: "nodig" }).returning();
    await db.insert(s.recurringItems).values({
      name: "Internet",
      type: "bill",
      amount: 90_000,
      frequency: "monthly",
      dueDay: 25,
      categoryId: utilities.id,
      active: true,
      matchPattern: "INTERNET",
    });

    const data = await getOverviewData("2026-10-01", "2026-10-31", FM);
    const totalBillsInFlow = data.flow.reduce((sum, f) => sum + f.bills, 0);
    expect(totalBillsInFlow).toBe(90_000);
  });
});

describe("Wave 1 item 3: load-trends ignores pending end-of-month salaries funding next month", () => {
  it("does not add a pending October salary that funds November to October's pendingIncome", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { loadTrends } = await import("@/app/trends/load-trends");

    await db.insert(s.appSettings).values([
      { key: "income_funding_days", value: "5" },
      { key: "income_funding_weekend_rollback", value: "0" },
      { key: "income_funding_since", value: "2026-09-01" },
    ]);

    const [salaryCat] = await db
      .insert(s.categories)
      .values({ name: "Salary", group: "income", configKey: "Salary", isDefault: true })
      .returning();

    const [salaryItem] = await db
      .insert(s.recurringItems)
      .values({
        name: "Sueldo mensual",
        type: "income",
        amount: 3_000_000,
        frequency: "monthly",
        dueDay: 30,
        categoryId: salaryCat.id,
        active: true,
        matchPattern: "NOMINA",
        fundingMode: "automatic",
      })
      .returning();

    // September 30 salary funds October (already arrived!).
    await db.insert(s.transactions).values({
      date: "2026-09-30",
      direction: "income",
      type: "inkomen",
      amount: 3_000_000,
      description: "NOMINA SEP",
      categoryId: salaryCat.id,
      recurringItemId: salaryItem.id,
      fundsMonth: "2026-10",
    });

    const data = await loadTrends({ range: { kind: "months", count: 3 }, financialMonth: FM });
    // October already has 3,000,000 from Sep 30; Oct 30's pending salary funds November, not October.
    expect(data.flows.at(-1)?.income).toBe(3_000_000);
    expect(data.pendingIncome).toEqual([]);
  });

  it("still includes a pending income item whose funding mode is same_month", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { loadTrends } = await import("@/app/trends/load-trends");

    await db.insert(s.appSettings).values([
      { key: "income_funding_days", value: "5" },
      { key: "income_funding_weekend_rollback", value: "0" },
      { key: "income_funding_since", value: "2026-09-01" },
    ]);

    const [salaryCat] = await db
      .insert(s.categories)
      .values({ name: "Salary", group: "income", configKey: "Salary", isDefault: true })
      .returning();

    await db.insert(s.recurringItems).values({
      name: "Bono",
      type: "income",
      amount: 500_000,
      frequency: "monthly",
      dueDay: 30,
      categoryId: salaryCat.id,
      active: true,
      matchPattern: "BONO",
      fundingMode: "same_month",
    });

    const data = await loadTrends({ range: { kind: "months", count: 3 }, financialMonth: FM });
    expect(data.pendingIncome).toEqual([{ name: "Bono", amount: 500_000, dueDate: "2026-10-30" }]);
  });
});

describe("Wave 1 item 4: activity-list daily subtotal does not double-discount reimbursements", () => {
  it("uses raw bank amounts so a corrected shared expense plus its linked reimbursement net to the real cash flow", async () => {
    const { dailySubtotal } = await import("@/app/transactions/_activity/activity-amounts");
    const rows = [
      { direction: "expense", amount: 100, correctedAmount: 50, isReimbursement: false, hasLinkedReimbursement: true },
      { direction: "income", amount: 50, correctedAmount: null, isReimbursement: true },
    ];
    // Real bank net: -100 + 50 = -50 (NOT -50 + 50 = 0).
    expect(dailySubtotal(rows)).toBe(-50);
  });
});

describe("Wave 1 item 5: needs-review excludes reimbursements", () => {
  it("does not include uncategorised reimbursement rows in the Needs review queue", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { getNeedsReviewTransactions } = await import("@/lib/needs-review");

    await db.insert(s.transactions).values([
      {
        date: "2026-10-10",
        direction: "income",
        type: "inkomen",
        amount: 50_000,
        description: "Pago compartido",
        categoryId: null,
        isReimbursement: true,
      },
      {
        date: "2026-10-11",
        direction: "expense",
        type: "variabel",
        amount: 20_000,
        description: "Café",
        categoryId: null,
        isReimbursement: false,
      },
    ]);

    const queue = await getNeedsReviewTransactions();
    expect(queue.map((r) => r.description)).toEqual(["Café"]);
  });
});

describe("Wave 1 item 6: monthly-review savingsRatePct and setAside rename", () => {
  it("computes savingsRatePct as (income - spending) / income and exposes setAside instead of savings", () => {
    const { payload } = buildMonthlyReviewPayload({
      month: "2026-10",
      from: "2026-10-01",
      to: "2026-10-31",
      currency: "COP",
      locale: "es",
      totals: { income: 3_000, spending: 2_100, setAside: 450 },
      categories: [],
      fixedCommitments: { monthlyTotal: 1_000, shareOfIncomePct: 33 },
      freeMoney: { amount: 450, basis: "monthlyPlan" },
      debts: [],
      savingsCushion: { liquidSavings: 6_000, monthsCovered: 2.9, targetMonths: 6 },
      pendingAnomalies: { total: 0, possibleDoubleCharge: 0, unusualAmount: 0, recurringPriceRise: 0 },
    });

    // (3000 - 2100) / 3000 = 30%, NOT 450 / 3000 = 15%.
    expect(payload.totals.savingsRatePct).toBe(30);
    expect(payload.totals.setAside).toBe(450);
    expect("savings" in payload.totals).toBe(false);
  });
});

describe("Wave 1 item 7: financial-health budgetAdherence honours exclude-recurring mode", () => {
  it("excludes recurring expenses from variableSpend when budget_recurring_mode is exclude", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { getHealthMetrics } = await import("@/lib/financial-health-data");

    await db.insert(s.appSettings).values({ key: "budget_recurring_mode", value: "exclude" });
    await db.insert(s.budgets).values({ amount: 500, period: "monthly", active: true });

    const [groceries] = await db.insert(s.categories).values({ name: "Groceries", group: "", budgetType: "nodig" }).returning();
    const [rent] = await db.insert(s.categories).values({ name: "Rent", group: "", budgetType: "nodig" }).returning();
    const [rentItem] = await db
      .insert(s.recurringItems)
      .values({ name: "Rent", type: "bill", amount: 1_000, frequency: "monthly", categoryId: rent.id, active: true })
      .returning();

    // Closed month: September 2026. Variable spend is 400 (within 500 budget); recurring rent is 1000.
    await db.insert(s.transactions).values([
      { date: "2026-09-05", direction: "expense", type: "variabel", amount: 400, description: "Market", categoryId: groceries.id },
      { date: "2026-09-01", direction: "expense", type: "rekening", amount: 1_000, description: "Rent", categoryId: rent.id, recurringItemId: rentItem.id },
    ]);

    const { metrics, monthTotals } = await getHealthMetrics(FM);
    const sep = monthTotals.find((m) => m.month === "2026-09")!;
    expect(sep.expenses).toBe(1_400);
    expect(sep.variableSpend).toBe(400);
    expect(metrics.budgetAdherence).toBe(1);
  });
});
