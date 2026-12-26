import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth", () => ({
  getCurrentUser: async () => ({ id: userId, email: "couple@example.test", name: "Pareja", isAdmin: true }),
}));
vi.useFakeTimers({ toFake: ["Date"] });

const FM = { defaultStartDay: 1, overrides: {}, weekendRollback: false };
const CHECKING = "00000000101";
const SAVINGS_ACC = "00000000202";
let userId = 0;

beforeAll(() => migrateTestDb());
afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});

async function setup() {
  await clearFixtures();
  vi.setSystemTime(new Date(2027, 0, 5, 12));
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const { eq } = await import("drizzle-orm");
  await db.delete(s.paydayPlans);
  let [user] = await db.select().from(s.users).where(eq(s.users.email, "couple@example.test"));
  if (!user) {
    [user] = await db
      .insert(s.users)
      .values({ email: "couple@example.test", name: "Pareja", passwordHash: "x", isAdmin: true, onboardingComplete: true })
      .returning();
  }
  userId = user.id;

  for (const [key, value] of [
    ["default_currency", "COP"],
    ["budget_recurring_mode", "always"],
    ["income_funding_since", "2025-01-01"],
    ["income_funding_days", "5"],
    ["income_funding_weekend_rollback", "1"],
  ]) {
    await db.insert(s.appSettings).values({ key, value });
  }

  const [salary] = await db.insert(s.categories).values({ name: "Salario", group: "income", configKey: "Salary" }).returning();
  const [groceries] = await db.insert(s.categories).values({ name: "Mercado", group: "", budgetType: "nodig" }).returning();
  const [rent] = await db.insert(s.categories).values({ name: "Arriendo", group: "", budgetType: "nodig", configKey: "Housing" }).returning();
  const [savingsCat] = await db.insert(s.categories).values({ name: "Ahorro", group: "savings", budgetType: "sparen" }).returning();
  const [loans] = await db.insert(s.categories).values({ name: "Préstamos", group: "", budgetType: "schulden", configKey: "Loans" }).returning();

  await db.insert(s.banks).values([
    {
      accountNumber: CHECKING,
      displayName: "Bancolombia Ahorros",
      cardType: "debitcard",
      startingBalance: 4_000_000,
      startingDate: "2026-12-30",
      startingIncludesDay: true,
    },
    {
      accountNumber: SAVINGS_ACC,
      displayName: "Cajita Emergencia",
      cardType: "savings",
      transferKind: "savings",
      startingBalance: 500_000,
      startingDate: "2026-12-30",
      startingIncludesDay: true,
    },
  ]);

  const [salaryItem] = await db.insert(s.recurringItems).values({
    name: "Nómina",
    type: "income",
    amount: 4_000_000,
    frequency: "monthly",
    dueDay: 30,
    startDate: "2026-01-30",
    categoryId: salary.id,
    matchPattern: "NOMINA",
  }).returning();

  await db.insert(s.recurringItems).values([
    { name: "Arriendo", type: "bill", amount: 1_200_000, frequency: "monthly", dueDay: 10, startDate: "2026-01-10", categoryId: rent.id },
    { name: "Apoyo padres", type: "bill", amount: 400_000, frequency: "monthly", dueDay: 15, startDate: "2026-01-15" },
    { name: "Streaming Plus", type: "subscription", amount: 45_000, frequency: "monthly", dueDay: 20, startDate: "2026-01-20" },
  ]);

  // Salary arrived Dec 30, funding January 2027.
  await db.insert(s.transactions).values({
    date: "2026-12-30",
    direction: "income",
    type: "inkomen",
    amount: 4_000_000,
    description: "PAGO NOMINA",
    account: CHECKING,
    categoryId: salary.id,
    recurringItemId: salaryItem.id,
    source: "bank",
    importHash: "salary-dec-30",
    fundsMonth: "2027-01",
    fundsMonthManual: false,
  });

  await db.insert(s.budgetTargets).values({ year: 0, month: 0, categoryId: groceries.id, targetAmount: 800_000 });

  const [goal] = await db.insert(s.goals).values({
    goalType: "savings",
    name: "Fondo de emergencia",
    targetAmount: 6_000_000,
    currentAmount: 500_000,
    active: true,
  }).returning();

  const [debt] = await db.insert(s.debts).values({
    name: "Préstamo libre inversión",
    direction: "owe",
    startingBalance: 3_000_000,
    minimumPayment: 300_000,
    interestRate: 24,
    startMonth: "2026-10",
    startDate: "2026-10-15",
    balanceDate: "2026-12-01",
  }).returning();

  return { db, s, salary, groceries, rent, savingsCat, loans, goal, debt };
}

describe("payday plan reservation and release", () => {
  it("keeps Libre identical when no plan exists for the cycle", async () => {
    await setup();
    const { getFreeMoneyState } = await import("@/lib/free-money");
    const state = (await getFreeMoneyState(FM))!;
    expect(state.plan).toBeNull();
    expect(state.breakdown.planReservation).toBe(0);
    expect(state.salaryArrived).toBe(true);
    expect(state.fundsMonth).toBe("2027-01");
    // Accounts: 4.500.000
    // Bills before Jan 30: 1.200.000 (Arriendo) + 400.000 (Apoyo padres) + 45.000 (Streaming) + 300.000 (unlinked debt instalment) = 1.945.000
    // Budget extra: 800.000 (Mercado)
    expect(state.accounts).toBe(4_500_000);
    expect(state.bills).toBe(1_945_000);
    expect(state.breakdown.amount).toBe(4_500_000 - 1_945_000 - 800_000);
  });

  it("reserves planned cushion and extra debt in Libre and releases each once matched", async () => {
    const { db, s, goal, debt, savingsCat } = await setup();
    const { getFreeMoneyState } = await import("@/lib/free-money");
    const { savePaydayPlanAction, deletePaydayPlanAction } = await import("@/app/actions/payday");

    const before = (await getFreeMoneyState(FM))!;
    const saved = await savePaydayPlanAction({
      cycleSince: before.since,
      cycleUntil: before.until,
      fundsMonth: before.fundsMonth,
      budgetScope: "cycle",
      categoryTargets: [],
      cushionGoalId: goal.id,
      cushionAmount: 300_000,
      extraDebtId: debt.id,
      extraDebtAmount: 200_000,
    });
    expect(saved).toEqual({});

    const reserved = (await getFreeMoneyState(FM))!;
    expect(reserved.plan).toMatchObject({
      cushionAmount: 300_000,
      cushionDone: 0,
      cushionReserved: 300_000,
      cushionStatus: "pending",
      extraDebtAmount: 200_000,
      extraDebtDone: 0,
      extraDebtReserved: 200_000,
      extraDebtStatus: "pending",
      totalReserved: 500_000,
    });
    expect(reserved.breakdown.amount).toBe(before.breakdown.amount - 500_000);

    // Matching savings transfer linked to the goal releases the cushion reservation.
    await db.insert(s.transactions).values({
      date: "2027-01-03",
      direction: "expense",
      type: "sparen",
      amount: 300_000,
      description: "Aporte colchón",
      account: CHECKING,
      categoryId: savingsCat.id,
      goalId: goal.id,
      source: "manual",
    });

    const afterCushion = (await getFreeMoneyState(FM))!;
    expect(afterCushion.plan).toMatchObject({
      cushionDone: 300_000,
      cushionReserved: 0,
      cushionStatus: "done",
      extraDebtReserved: 200_000,
      totalReserved: 200_000,
    });
    // Checking dropped 300k; cushion reservation dropped 300k -> no double subtraction!
    expect(afterCushion.accounts).toBe(4_200_000);
    expect(afterCushion.breakdown.amount).toBe(before.breakdown.amount - 500_000);

    // Extra debt payment logged releases the extra debt reservation.
    await db.insert(s.debtPayments).values({
      debtId: debt.id,
      kind: "extra",
      date: "2027-01-04",
      amount: 200_000,
      note: "Abono extra enero",
    });

    const afterBoth = (await getFreeMoneyState(FM))!;
    expect(afterBoth.plan).toMatchObject({
      extraDebtDone: 200_000,
      extraDebtReserved: 0,
      extraDebtStatus: "done",
      totalReserved: 0,
    });

    // Removing the plan leaves Libre cleanly without any reservation.
    expect(await deletePaydayPlanAction(before.since)).toEqual({});
    const afterRemove = (await getFreeMoneyState(FM))!;
    expect(afterRemove.plan).toBeNull();
    expect(afterRemove.breakdown.planReservation).toBe(0);
  });

  it("releases cushion reservation on an unlinked transfer into a savings account (transfer_kind='savings')", async () => {
    const { db, s, goal } = await setup();
    const { getFreeMoneyState } = await import("@/lib/free-money");
    const { savePaydayPlanAction } = await import("@/app/actions/payday");

    const before = (await getFreeMoneyState(FM))!;
    await savePaydayPlanAction({
      cycleSince: before.since,
      cycleUntil: before.until,
      fundsMonth: before.fundsMonth,
      budgetScope: "cycle",
      categoryTargets: [],
      cushionGoalId: goal.id,
      cushionAmount: 300_000,
      extraDebtId: null,
      extraDebtAmount: 0,
    });

    // Two-leg bank transfer into the savings account (no goalId set on the rows).
    const [outLeg] = await db
      .insert(s.transactions)
      .values({
        date: "2027-01-03",
        direction: "expense",
        type: "sparen",
        amount: 300_000,
        description: "TRANSFERENCIA A CAJITA",
        account: CHECKING,
        counterAccount: SAVINGS_ACC,
        transferType: "savings",
        source: "bank",
      })
      .returning();
    const [inLeg] = await db
      .insert(s.transactions)
      .values({
        date: "2027-01-03",
        direction: "income",
        type: "sparen",
        amount: 300_000,
        description: "ABONO DESDE AHORROS",
        account: SAVINGS_ACC,
        counterAccount: CHECKING,
        transferType: "savings",
        transferPairId: outLeg.id,
        source: "bank",
      })
      .returning();
    const { eq } = await import("drizzle-orm");
    await db.update(s.transactions).set({ transferPairId: inLeg.id }).where(eq(s.transactions.id, outLeg.id));

    const after = (await getFreeMoneyState(FM))!;
    expect(after.plan?.cushionDone).toBe(300_000);
    expect(after.plan?.cushionReserved).toBe(0);
    expect(after.plan?.cushionStatus).toBe("done");
    expect(after.plan?.totalReserved).toBe(0);
  });

  it("releases extra debt reservation only for non-instalment tagged movements", async () => {
    const { db, s, debt, loans } = await setup();
    const { getFreeMoneyState } = await import("@/lib/free-money");
    const { savePaydayPlanAction } = await import("@/app/actions/payday");

    const before = (await getFreeMoneyState(FM))!;
    await savePaydayPlanAction({
      cycleSince: before.since,
      cycleUntil: before.until,
      fundsMonth: before.fundsMonth,
      budgetScope: "cycle",
      categoryTargets: [],
      cushionGoalId: null,
      cushionAmount: 0,
      extraDebtId: debt.id,
      extraDebtAmount: 200_000,
    });

    // First tagged expense in the month is the regular instalment: must NOT release extra.
    await db.insert(s.transactions).values({
      date: "2027-01-02",
      direction: "expense",
      type: "schuld",
      amount: 300_000,
      description: "Cuota préstamo",
      account: CHECKING,
      categoryId: loans.id,
      debtId: debt.id,
      source: "manual",
    });
    const afterInstalment = (await getFreeMoneyState(FM))!;
    expect(afterInstalment.plan?.extraDebtDone).toBe(0);
    expect(afterInstalment.plan?.extraDebtReserved).toBe(200_000);

    // Second tagged expense in the same month IS the extra payment: releases it.
    await db.insert(s.transactions).values({
      date: "2027-01-04",
      direction: "expense",
      type: "schuld",
      amount: 200_000,
      description: "Abono extra",
      account: CHECKING,
      categoryId: loans.id,
      debtId: debt.id,
      source: "manual",
    });
    const afterExtra = (await getFreeMoneyState(FM))!;
    expect(afterExtra.plan?.extraDebtDone).toBe(200_000);
    expect(afterExtra.plan?.extraDebtReserved).toBe(0);
    expect(afterExtra.plan?.extraDebtStatus).toBe("done");
  });

  it("saves cycle-only budget targets without altering defaults and creates emergency goal on tap", async () => {
    const { db, s, groceries } = await setup();
    const { eq, and } = await import("drizzle-orm");
    const { savePaydayPlanAction, createEmergencyFundGoalAction } = await import("@/app/actions/payday");
    const { getFreeMoneyState } = await import("@/lib/free-money");

    const before = (await getFreeMoneyState(FM))!;
    await savePaydayPlanAction({
      cycleSince: before.since,
      cycleUntil: before.until,
      fundsMonth: before.fundsMonth,
      budgetScope: "cycle",
      categoryTargets: [{ categoryId: groceries.id, amount: 950_000 }],
      cushionGoalId: null,
      cushionAmount: 0,
      extraDebtId: null,
      extraDebtAmount: 0,
    });

    const [defaultRow] = await db
      .select()
      .from(s.budgetTargets)
      .where(and(eq(s.budgetTargets.year, 0), eq(s.budgetTargets.month, 0), eq(s.budgetTargets.categoryId, groceries.id)));
    const [cycleRow] = await db
      .select()
      .from(s.budgetTargets)
      .where(and(eq(s.budgetTargets.year, 2027), eq(s.budgetTargets.month, 1), eq(s.budgetTargets.categoryId, groceries.id)));
    expect(defaultRow.targetAmount).toBe(800_000);
    expect(cycleRow.targetAmount).toBe(950_000);

    const created = await createEmergencyFundGoalAction({ name: "Colchón pareja", targetAmount: 9_000_000 });
    expect(created.goal).toMatchObject({ name: "Colchón pareja", targetAmount: 9_000_000, currentAmount: 0 });
  });

  it("returns setup-required states when balance or salary is missing", async () => {
    const { db, s } = await setup();
    const { loadPaydayAssistantData } = await import("@/lib/payday-plan");

    await db.update(s.recurringItems).set({ active: false, paused: true });
    const noSalary = await loadPaydayAssistantData(FM);
    expect(noSalary.ready).toBe(false);
    if (!noSalary.ready) expect(noSalary.reason).toBe("noSalaryItem");

    await db.update(s.banks).set({ startingBalance: null });
    const noBalance = await loadPaydayAssistantData(FM);
    expect(noBalance.ready).toBe(false);
    if (!noBalance.ready) expect(noBalance.reason).toBe("noStartingBalance");
  });
});
