// Regression tests for review findings on fix/audit-waves:
// 1. bill-status skips card-linked debts only when the card actually produces an obligation
//    for the period; card-debts requires bankId or LOOKS_LIKE_CARD alongside last-4 digits.
// 2. financial-health-data keeps card-linked debt instalments in monthlyDebtPayments.
// 3. activity-amounts dailySubtotal uses signedRowValue unless the row has a linked reimbursement.
// 4. AppShell zeroes --sat below lg on content when PhoneUtilityBar is rendered.
// 5. monthly-review nets paidBack in gross mode so savingsRatePct matches Financial Health.

import fs from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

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

describe("Finding 1: bill-status and card-debts", () => {
  it("cardOfDebt requires bankId or LOOKS_LIKE_CARD alongside last-4 digits", async () => {
    const { cardOfDebt } = await import("@/lib/card-debts");
    const cards = [
      {
        id: 1,
        cardType: "creditcard",
        accountNumber: "TC-0000-2027",
        displayName: "Visa Sol",
        startingBalance: -500_000,
      },
    ];

    // Loan carrying "2027" in its name must NOT match card ending 2027.
    expect(cardOfDebt({ id: 10, name: "Crédito vehículo 2027", direction: "owe", bankId: null }, cards)).toBeNull();
    // Debt naming a card AND carrying its last 4 digits matches.
    expect(cardOfDebt({ id: 11, name: "Tarjeta 2027", direction: "owe", bankId: null }, cards)?.id).toBe(1);
    // Explicit bankId always matches regardless of name.
    expect(cardOfDebt({ id: 12, name: "Plan compras", direction: "owe", bankId: 1 }, cards)?.id).toBe(1);
  });

  it("keeps a card-linked debt instalment when the card produces no obligation for the period", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { getBillStatuses, UPCOMING_TYPES } = await import("@/lib/bill-status");

    // Card without statementDay/paymentDueDay and without imported statement.
    const [noScheduleCard] = await db
      .insert(s.banks)
      .values({
        accountNumber: "TC-4100",
        displayName: "Visa Sin Corte",
        cardType: "creditcard",
        startingBalance: -400_000,
        startingDate: "2026-10-01",
      })
      .returning();

    await db.insert(s.debts).values({
      name: "Plan sin corte",
      direction: "owe",
      bankId: noScheduleCard.id,
      startingBalance: 400_000,
      minimumPayment: 80_000,
      startMonth: "2026-09",
      startDate: "2026-09-25",
      balanceDate: "2026-10-01",
      firstPaymentMonth: "2026-10",
    });

    // Card with no account number.
    const [noAccountCard] = await db
      .insert(s.banks)
      .values({
        accountNumber: null,
        displayName: "Visa Sin Numero",
        cardType: "creditcard",
        startingBalance: -300_000,
        startingDate: "2026-10-01",
        statementDay: 15,
        paymentDueDay: 25,
      })
      .returning();

    await db.insert(s.debts).values({
      name: "Plan sin numero",
      direction: "owe",
      bankId: noAccountCard.id,
      startingBalance: 300_000,
      minimumPayment: 60_000,
      startMonth: "2026-09",
      startDate: "2026-09-26",
      balanceDate: "2026-10-01",
      firstPaymentMonth: "2026-10",
    });

    // Card with zero balance (no obligation emitted).
    const [zeroCard] = await db
      .insert(s.banks)
      .values({
        accountNumber: "TC-4200",
        displayName: "Visa Cero",
        cardType: "creditcard",
        startingBalance: 0,
        startingDate: "2026-10-01",
        statementDay: 15,
        paymentDueDay: 27,
      })
      .returning();

    await db.insert(s.debts).values({
      name: "Plan saldo cero",
      direction: "owe",
      bankId: zeroCard.id,
      startingBalance: 200_000,
      minimumPayment: 50_000,
      startMonth: "2026-09",
      startDate: "2026-09-27",
      balanceDate: "2026-10-01",
      firstPaymentMonth: "2026-10",
    });

    // Card ending 2027 that DOES emit an obligation; linked debt is skipped, loan with "2027" stays.
    const [activeCard] = await db
      .insert(s.banks)
      .values({
        accountNumber: "TC-2027",
        displayName: "Visa Activa",
        cardType: "creditcard",
        startingBalance: -500_000,
        startingDate: "2026-10-01",
        statementDay: 15,
        paymentDueDay: 28,
      })
      .returning();

    await db.insert(s.debts).values([
      {
        name: "Plan activa",
        direction: "owe",
        bankId: activeCard.id,
        startingBalance: 500_000,
        minimumPayment: 100_000,
        startMonth: "2026-09",
        startDate: "2026-09-28",
        balanceDate: "2026-10-01",
        firstPaymentMonth: "2026-10",
      },
      {
        name: "Crédito vehículo 2027",
        direction: "owe",
        bankId: null,
        startingBalance: 9_000_000,
        minimumPayment: 400_000,
        startMonth: "2026-09",
        startDate: "2026-09-22",
        balanceDate: "2026-10-01",
        firstPaymentMonth: "2026-10",
      },
    ]);

    const statuses = await getBillStatuses("2026-10", FM, UPCOMING_TYPES);
    const cardNames = statuses.filter((b) => b.source === "card").map((b) => b.item.name);
    const debtNames = statuses.filter((b) => b.source === "debt").map((b) => b.item.name).sort();

    expect(cardNames).toEqual(["Visa Activa"]);
    expect(debtNames).toEqual(["Crédito vehículo 2027", "Plan saldo cero", "Plan sin corte", "Plan sin numero"]);
  });
});

describe("Finding 2: Health debtRatio keeps card-linked debt instalments", () => {
  it("counts monthly payments of card-linked purchase plans alongside standalone loans", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { getHealthMetrics } = await import("@/lib/financial-health-data");

    const [salary] = await db
      .insert(s.categories)
      .values({ name: "Salary", group: "income", configKey: "Salary", isDefault: true })
      .returning();

    await db.insert(s.transactions).values({
      date: "2026-09-05",
      direction: "income",
      type: "inkomen",
      amount: 1_000_000,
      description: "NOMINA",
      categoryId: salary.id,
    });

    const [card] = await db
      .insert(s.banks)
      .values({
        accountNumber: "TC-8800",
        displayName: "Visa Luna",
        cardType: "creditcard",
        startingBalance: -300_000,
        startingDate: "2026-09-01",
      })
      .returning();

    await db.insert(s.debts).values({
      name: "Plan compras Visa Luna",
      direction: "owe",
      bankId: card.id,
      startingBalance: 300_000,
      minimumPayment: 150_000,
      startMonth: "2026-08",
      balanceDate: "2026-09-01",
    });

    const { metrics } = await getHealthMetrics(FM);
    expect(metrics.debtRatio).toBeCloseTo(0.15, 4);
  });
});

describe("Finding 3: activity-amounts dailySubtotal honours correctedAmount without linked reimbursement", () => {
  it("uses signedRowValue when there is no linked reimbursement and bank amount when linked", async () => {
    const { dailySubtotal, signedRowValue } = await import("@/app/transactions/_activity/activity-amounts");

    const unlinked = { direction: "expense", amount: 100, correctedAmount: 50, isReimbursement: false, hasLinkedReimbursement: false };
    expect(signedRowValue(unlinked)).toBe(-50);
    expect(dailySubtotal([unlinked])).toBe(-50);

    const omittedFlag = { direction: "expense", amount: 100, correctedAmount: 50, isReimbursement: false };
    expect(dailySubtotal([omittedFlag])).toBe(-50);

    const linkedExpense = { direction: "expense", amount: 100, correctedAmount: 50, isReimbursement: false, hasLinkedReimbursement: true };
    const reimbursement = { direction: "income", amount: 50, correctedAmount: null, isReimbursement: true };
    expect(dailySubtotal([linkedExpense, reimbursement])).toBe(-50);
  });

  it("queries hasLinkedReimbursement in the transactions page", () => {
    const source = fs.readFileSync("src/app/transactions/page.tsx", "utf8");
    expect(source).toContain("hasLinkedReimbursement");
    expect(source).toContain("original_transaction_id");
  });
});

describe("Finding 4: PhoneUtilityBar zeroes --sat on content below lg", () => {
  it("shows utility bar only on secondary routes and zeroes --sat on the content wrapper below lg", async () => {
    const { showsPhoneUtilityBar } = await import("@/components/shell/app-shell");
    expect(showsPhoneUtilityBar("/")).toBe(false);
    expect(showsPhoneUtilityBar("/settings")).toBe(false);
    expect(showsPhoneUtilityBar("/settings/banks")).toBe(false);
    expect(showsPhoneUtilityBar("/notifications")).toBe(false);
    expect(showsPhoneUtilityBar("/transactions/add")).toBe(false);
    expect(showsPhoneUtilityBar("/transactions")).toBe(true);
    expect(showsPhoneUtilityBar("/reports")).toBe(true);
    expect(showsPhoneUtilityBar("/budget")).toBe(true);

    const appShell = fs.readFileSync("src/components/shell/app-shell.tsx", "utf8");
    expect(appShell).toContain("max-lg:[--sat:0px]");
  });
});

describe("Finding 5: monthly-review savingsRatePct matches Financial Health in gross mode", () => {
  it("nets paidBack in gross mode and does not double-net in net mode", async () => {
    const { buildMonthlyReviewPayload } = await import("@/lib/monthly-review");

    const base = {
      month: "2026-09",
      from: "2026-09-01",
      to: "2026-09-30",
      currency: "COP",
      locale: "es",
      categories: [],
      fixedCommitments: { monthlyTotal: 0, shareOfIncomePct: 0 },
      freeMoney: { amount: 0, basis: "cashFlow" as const },
      debts: [],
      savingsCushion: { liquidSavings: null, monthsCovered: null, targetMonths: 6 },
      pendingAnomalies: { total: 0, possibleDoubleCharge: 0, unusualAmount: 0, recurringPriceRise: 0 },
    };

    const gross = buildMonthlyReviewPayload({
      ...base,
      totals: { income: 3_000, spending: 2_100, setAside: 0, paidBack: 300 },
      sharedCostMode: "gross",
    });
    expect(gross.payload.totals.savingsRatePct).toBe(40);

    const net = buildMonthlyReviewPayload({
      ...base,
      totals: { income: 3_000, spending: 1_800, setAside: 0, paidBack: 300 },
      sharedCostMode: "net",
    });
    expect(net.payload.totals.savingsRatePct).toBe(40);
  });

  it("loadMonthlyReviewPreview matches Health savingsRate in gross mode with reimbursements", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { getHealthMetrics } = await import("@/lib/financial-health-data");
    const { loadMonthlyReviewPreview } = await import("@/lib/monthly-review-data");

    await db.insert(s.appSettings).values({ key: "shared_cost_mode", value: "gross" });
    const [salary] = await db
      .insert(s.categories)
      .values({ name: "Salary", group: "income", configKey: "Salary", isDefault: true })
      .returning();
    const [dining] = await db
      .insert(s.categories)
      .values({ name: "Dining", group: "", budgetType: "willen" })
      .returning();

    await db.insert(s.transactions).values([
      { date: "2026-09-05", direction: "income", type: "inkomen", amount: 3_000, description: "NOMINA", categoryId: salary.id },
      { date: "2026-09-10", direction: "expense", type: "variabel", amount: 2_100, description: "Cena grupo", categoryId: dining.id },
      { date: "2026-09-12", direction: "income", type: "inkomen", amount: 300, description: "Pago compartido", isReimbursement: true },
    ]);

    const health = await getHealthMetrics(FM);
    const preview = await loadMonthlyReviewPreview("2026-09", "es");

    expect(health.metrics.savingsRate).toBeCloseTo(0.4, 4);
    expect(preview.payload.totals.savingsRatePct).toBe(Math.round(health.metrics.savingsRate! * 100));
  });
});
