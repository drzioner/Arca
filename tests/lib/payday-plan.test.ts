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

    // Extra debt payment logged WITHOUT a movement stays reserved until the movement arrives.
    await db.insert(s.debtPayments).values({
      debtId: debt.id,
      kind: "extra",
      date: "2027-01-04",
      amount: 200_000,
      note: "Abono extra enero",
    });

    const afterLogOnly = (await getFreeMoneyState(FM))!;
    expect(afterLogOnly.plan).toMatchObject({
      extraDebtDone: 0,
      extraDebtLogged: 200_000,
      extraDebtUnrecorded: true,
      extraDebtReserved: 200_000,
      extraDebtStatus: "pending",
      totalReserved: 200_000,
    });

    // Recording the regular instalment + extra movement drops the balance and releases the reservation.
    await db.insert(s.transactions).values([
      {
        date: "2027-01-02",
        direction: "expense",
        type: "schuld",
        amount: 300_000,
        description: "Cuota enero",
        account: CHECKING,
        debtId: debt.id,
        source: "manual",
      },
      {
        date: "2027-01-04",
        direction: "expense",
        type: "schuld",
        amount: 200_000,
        description: "Abono extra enero",
        account: CHECKING,
        debtId: debt.id,
        source: "manual",
      },
    ]);

    const afterBoth = (await getFreeMoneyState(FM))!;
    expect(afterBoth.plan).toMatchObject({
      extraDebtDone: 200_000,
      extraDebtUnrecorded: false,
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

  it("keeps cushion reserved in Libre when moved to another counted account (including next cycle), and releases when leaving counted accounts or removed from goal", async () => {
    const { db, s, goal, salary } = await setup();
    const { eq } = await import("drizzle-orm");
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

    // Two-leg bank transfer into the savings account (both accounts are counted in `accounts`).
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
        goalId: goal.id,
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
    await db.update(s.transactions).set({ transferPairId: inLeg.id }).where(eq(s.transactions.id, outLeg.id));

    // Accounts did NOT drop (4.500.000), so Libre MUST keep excluding the 300.000!
    const afterTransfer = (await getFreeMoneyState(FM))!;
    expect(afterTransfer.accounts).toBe(4_500_000);
    expect(afterTransfer.plan?.cushionDone).toBe(300_000);
    expect(afterTransfer.plan?.cushionStatus).toBe("done");
    expect(afterTransfer.plan?.cushionReserved).toBe(300_000);
    expect(afterTransfer.breakdown.amount).toBe(before.breakdown.amount - 300_000);

    // Move forward to next cycle (no plan saved yet for Cycle 2).
    vi.setSystemTime(new Date(2027, 1, 5, 12));
    await db.insert(s.transactions).values({
      date: "2027-01-30",
      direction: "income",
      type: "inkomen",
      amount: 4_000_000,
      description: "PAGO NOMINA ENERO",
      account: CHECKING,
      categoryId: salary.id,
      source: "bank",
      importHash: "salary-jan-30",
      fundsMonth: "2027-02",
      fundsMonthManual: false,
    });

    const cycle2 = (await getFreeMoneyState(FM))!;
    expect(cycle2.plan).toBeNull();
    // Carried emergency-fund balance built through Cycle 1's payday plan stays excluded!
    expect(cycle2.breakdown.planReservation).toBe(300_000);
    expect(cycle2.breakdown.amount).toBe(cycle2.accounts - cycle2.bills - cycle2.breakdown.categoryExtra - 300_000);

    // Removing the money from counted accounts (unpaired outflow from SAVINGS_ACC linked to goal):
    // accounts drops 300k AND reservation drops 300k -> Libre stays unchanged (no double subtraction).
    const libreBeforeOutflow = cycle2.breakdown.amount;
    await db.insert(s.transactions).values({
      date: "2027-02-02",
      direction: "expense",
      type: "sparen",
      amount: 300_000,
      description: "Salida a fondo externo",
      account: SAVINGS_ACC,
      goalId: goal.id,
      source: "manual",
    });
    const afterLeave = (await getFreeMoneyState(FM))!;
    expect(afterLeave.accounts).toBe(cycle2.accounts - 300_000);
    expect(afterLeave.breakdown.planReservation).toBe(0);
    expect(afterLeave.breakdown.amount).toBe(libreBeforeOutflow);
  });

  it("releases held cushion when unlinked savings transfer is moved back or goal link is cleared on a non-savings counted account", async () => {
    const { db, s, goal } = await setup();
    const { eq } = await import("drizzle-orm");
    const { getFreeMoneyState } = await import("@/lib/free-money");
    const { savePaydayPlanAction } = await import("@/app/actions/payday");

    // Add a second regular (non-savings) counted account.
    const SECOND = "00000000303";
    await db.insert(s.banks).values({
      accountNumber: SECOND,
      displayName: "Cuenta Dos",
      cardType: "debitcard",
      startingBalance: 0,
      startingDate: "2026-12-30",
      startingIncludesDay: true,
    });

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

    const [outLeg] = await db
      .insert(s.transactions)
      .values({
        date: "2027-01-03",
        direction: "expense",
        type: "sparen",
        amount: 300_000,
        description: "TRANSFERENCIA A CUENTA DOS",
        account: CHECKING,
        counterAccount: SECOND,
        goalId: goal.id,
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
        description: "ABONO DESDE BANCOLOMBIA",
        account: SECOND,
        counterAccount: CHECKING,
        transferPairId: outLeg.id,
        source: "bank",
      })
      .returning();
    await db.update(s.transactions).set({ transferPairId: inLeg.id }).where(eq(s.transactions.id, outLeg.id));

    const whileInGoal = (await getFreeMoneyState(FM))!;
    expect(whileInGoal.accounts).toBe(4_500_000);
    expect(whileInGoal.breakdown.amount).toBe(before.breakdown.amount - 300_000);

    // User removes the goal link -> no longer reserved in goal (and wait: cycle plan still pending 300k until fulfilled/edited).
    await db.update(s.transactions).set({ goalId: null }).where(eq(s.transactions.id, outLeg.id));
    const afterUnlink = (await getFreeMoneyState(FM))!;
    expect(afterUnlink.plan?.cushionDone).toBe(0);
    // In Cycle 1 the planned 300k is still pending; once Cycle 1 ends (Cycle 2, no plan), nothing is held.
    vi.setSystemTime(new Date(2027, 1, 5, 12));
    const cycle2 = (await getFreeMoneyState(FM))!;
    expect(cycle2.breakdown.planReservation).toBe(0);
  });

  it("keeps unlinked savings transfer reserved while inside a counted savings account", async () => {
    const { db, s, goal } = await setup();
    const { eq } = await import("drizzle-orm");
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
    await db.update(s.transactions).set({ transferPairId: inLeg.id }).where(eq(s.transactions.id, outLeg.id));

    const after = (await getFreeMoneyState(FM))!;
    expect(after.plan?.cushionDone).toBe(300_000);
    expect(after.plan?.cushionStatus).toBe("done");
    expect(after.plan?.cushionReserved).toBe(300_000);
    expect(after.plan?.totalReserved).toBe(300_000);
    expect(after.breakdown.amount).toBe(before.breakdown.amount - 300_000);
  });

  it("keeps the active plan when a bonus or second salary arrives mid-cycle and checks current cycle for salaryArrived", async () => {
    const { db, s, salary, goal } = await setup();
    const { eq } = await import("drizzle-orm");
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

    // A bonus/second salary arrives inside the cycle.
    await db.insert(s.transactions).values({
      date: "2027-01-03",
      direction: "income",
      type: "inkomen",
      amount: 500_000,
      description: "BONO ANUAL",
      account: CHECKING,
      categoryId: salary.id,
      source: "bank",
      importHash: "bonus-jan-03",
    });

    const withBonus = (await getFreeMoneyState(FM))!;
    expect(withBonus.since).toBe("2026-12-30");
    expect(withBonus.plan).not.toBeNull();
    expect(withBonus.plan?.cushionReserved).toBe(300_000);
    expect(withBonus.breakdown.amount).toBe(before.breakdown.amount + 500_000 - 300_000);

    // Clear plans and move the only salary 8 months back -> salaryArrived must be false!
    await db.delete(s.paydayPlans);
    await db.delete(s.transactions).where(eq(s.transactions.importHash, "bonus-jan-03"));
    await db
      .update(s.transactions)
      .set({ date: "2026-05-30", fundsMonth: "2026-06" })
      .where(eq(s.transactions.importHash, "salary-dec-30"));

    const stale = (await getFreeMoneyState(FM))!;
    expect(stale.salaryArrived).toBe(false);
    // Dec 30 is overdue (unpaid), so the cycle falls back to the previous scheduled salary (Nov 30).
    expect(stale.since).toBe("2026-11-30");
  });

  it("releases extra debt payment for an unlinked debt when the regular instalment was paid before the cycle", async () => {
    const { db, s, debt, loans } = await setup();
    const { eq } = await import("drizzle-orm");
    const { getFreeMoneyState } = await import("@/lib/free-money");
    const { savePaydayPlanAction } = await import("@/app/actions/payday");

    await db.update(s.debts).set({ firstPaymentMonth: "2026-10" }).where(eq(s.debts.id, debt.id));
    // Historical regular instalments for Oct, Nov, Dec, and Jan paid early on Dec 28 (before cycleSince Dec 30).
    await db.insert(s.transactions).values([
      { date: "2026-10-15", direction: "expense", type: "schuld", amount: 300_000, description: "Cuota oct", account: CHECKING, categoryId: loans.id, debtId: debt.id, source: "manual" },
      { date: "2026-11-15", direction: "expense", type: "schuld", amount: 300_000, description: "Cuota nov", account: CHECKING, categoryId: loans.id, debtId: debt.id, source: "manual" },
      { date: "2026-12-15", direction: "expense", type: "schuld", amount: 300_000, description: "Cuota dic", account: CHECKING, categoryId: loans.id, debtId: debt.id, source: "manual" },
      { date: "2026-12-28", direction: "expense", type: "schuld", amount: 300_000, description: "Cuota ene anticipada", account: CHECKING, categoryId: loans.id, debtId: debt.id, source: "manual" },
    ]);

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

    // Extra payment inside the cycle (the only tagged tx in Jan inside [since, cycleTo]).
    await db.insert(s.transactions).values({
      date: "2027-01-04",
      direction: "expense",
      type: "schuld",
      amount: 200_000,
      description: "Abono extra ene",
      account: CHECKING,
      categoryId: loans.id,
      debtId: debt.id,
      source: "manual",
    });

    const after = (await getFreeMoneyState(FM))!;
    expect(after.plan?.extraDebtDone).toBe(200_000);
    expect(after.plan?.extraDebtReserved).toBe(0);
    expect(after.plan?.extraDebtStatus).toBe("done");
    expect(after.breakdown.amount).toBe(before.breakdown.amount - 200_000);
  });

  it("does not release extra debt when an earlier instalment is overdue", async () => {
    const { db, s, debt, loans } = await setup();
    const { eq } = await import("drizzle-orm");
    const { getFreeMoneyState } = await import("@/lib/free-money");
    const { savePaydayPlanAction } = await import("@/app/actions/payday");

    await db.update(s.debts).set({ firstPaymentMonth: "2026-12" }).where(eq(s.debts.id, debt.id));
    // Dec instalment is unpaid (overdue!).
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

    await db.insert(s.transactions).values({
      date: "2027-01-04",
      direction: "expense",
      type: "schuld",
      amount: 200_000,
      description: "Pago deuda",
      account: CHECKING,
      categoryId: loans.id,
      debtId: debt.id,
      source: "manual",
    });

    const after = (await getFreeMoneyState(FM))!;
    expect(after.plan?.extraDebtDone).toBe(0);
    expect(after.plan?.extraDebtReserved).toBe(200_000);
  });

  it("persists a 0 budget override for this cycle only without falling back to the default", async () => {
    const { db, s, groceries } = await setup();
    const { and, eq } = await import("drizzle-orm");
    const { getFreeMoneyState } = await import("@/lib/free-money");
    const { savePaydayPlanAction } = await import("@/app/actions/payday");

    const before = (await getFreeMoneyState(FM))!;
    await savePaydayPlanAction({
      cycleSince: before.since,
      cycleUntil: before.until,
      fundsMonth: before.fundsMonth,
      budgetScope: "cycle",
      categoryTargets: [{ categoryId: groceries.id, amount: 0 }],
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
    expect(cycleRow).toBeDefined();
    expect(cycleRow.targetAmount).toBe(0);

    const after = (await getFreeMoneyState(FM))!;
    const groceryCat = after.categories.find((c) => c.categoryId === groceries.id)!;
    expect(groceryCat.monthBudget).toBe(0);
    expect(after.breakdown.amount).toBe(before.breakdown.amount + 800_000);
  });

  it("averages only months with data and excludes essentials and recurring-bill categories from shortfall levers", async () => {
    const { db, s, groceries, rent } = await setup();
    const { categoryAverages } = await import("@/lib/free-money");
    const { loadPaydayAssistantData } = await import("@/lib/payday-plan");

    // Only ONE of the last 3 financial months (Dec 2026) has data: 600.000 in Mercado.
    await db.insert(s.transactions).values({
      date: "2026-12-10",
      direction: "expense",
      type: "nodig",
      amount: 600_000,
      description: "Mercado diciembre",
      account: CHECKING,
      categoryId: groceries.id,
      source: "manual",
    });
    const avgs = await categoryAverages(FM, 3);
    expect(avgs.get(groceries.id)).toBe(600_000);

    // Give rent and groceries limits above avg so we verify rent is excluded while groceries is included.
    await db.insert(s.budgetTargets).values({ year: 0, month: 0, categoryId: rent.id, targetAmount: 2_000_000 });
    const data = await loadPaydayAssistantData(FM);
    expect(data.ready).toBe(true);
    if (data.ready) {
      expect(data.levers.budgetsAboveAverage.some((b) => b.categoryId === rent.id)).toBe(false);
      const groceryLever = data.levers.budgetsAboveAverage.find((b) => b.categoryId === groceries.id);
      expect(groceryLever?.avg3).toBe(600_000);
      expect(groceryLever?.saving).toBe(200_000);
    }
  });

  it("ignores recurring savings bills when releasing the planned cushion", async () => {
    const { db, s, goal, savingsCat } = await setup();
    const { getFreeMoneyState } = await import("@/lib/free-money");
    const { savePaydayPlanAction } = await import("@/app/actions/payday");

    const [recSavings] = await db
      .insert(s.recurringItems)
      .values({
        name: "Ahorro automático",
        type: "bill",
        amount: 300_000,
        frequency: "monthly",
        dueDay: 3,
        startDate: "2026-01-03",
        categoryId: savingsCat.id,
      })
      .returning();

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

    // Recurring savings bill arrives (already budgeted in bills). Must NOT release the planned cushion!
    await db.insert(s.transactions).values({
      date: "2027-01-03",
      direction: "expense",
      type: "sparen",
      amount: 300_000,
      description: "Ahorro automático enero",
      account: CHECKING,
      categoryId: savingsCat.id,
      goalId: goal.id,
      recurringItemId: recSavings.id,
      source: "bank",
    });

    const after = (await getFreeMoneyState(FM))!;
    expect(after.plan?.cushionDone).toBe(0);
    expect(after.plan?.cushionReserved).toBe(300_000);
    expect(after.plan?.cushionStatus).toBe("pending");
  });

  it("lists in Step 2 exactly the bill items summed into Libre (including booked future transactions)", async () => {
    const { db, s, groceries } = await setup();
    const { loadPaydayAssistantData } = await import("@/lib/payday-plan");

    // Add a booked future expense before next payday (Jan 30).
    await db.insert(s.transactions).values({
      date: "2027-01-18",
      direction: "expense",
      type: "nodig",
      amount: 125_000,
      description: "Compra programada",
      account: CHECKING,
      categoryId: groceries.id,
      source: "manual",
    });

    const data = await loadPaydayAssistantData(FM);
    expect(data.ready).toBe(true);
    if (data.ready) {
      const listedSum = data.allBills.reduce((sum, b) => sum + b.amount, 0);
      const groupedSum = data.billGroups.reduce((sum, g) => sum + g.total, 0);
      expect(listedSum).toBe(data.freeState.bills);
      expect(groupedSum).toBe(data.freeState.bills);
      expect(data.allBills.some((b) => b.amount === 125_000)).toBe(true);
    }
  });

  it("refuses to save cushion or extra debt when Libre would be negative, while allowing budget-only saves", async () => {
    const { groceries, goal, debt } = await setup();
    const { getFreeMoneyState } = await import("@/lib/free-money");
    const { savePaydayPlanAction } = await import("@/app/actions/payday");

    const before = (await getFreeMoneyState(FM))!;
    const rejected = await savePaydayPlanAction({
      cycleSince: before.since,
      cycleUntil: before.until,
      fundsMonth: before.fundsMonth,
      budgetScope: "cycle",
      categoryTargets: [{ categoryId: groceries.id, amount: 3_000_000 }],
      cushionGoalId: goal.id,
      cushionAmount: 200_000,
      extraDebtId: debt.id,
      extraDebtAmount: 100_000,
    });
    expect(rejected.error).toBe("shortfall");

    // Saving with extras = 0 while short IS allowed so the user can adjust budgets.
    const allowed = await savePaydayPlanAction({
      cycleSince: before.since,
      cycleUntil: before.until,
      fundsMonth: before.fundsMonth,
      budgetScope: "cycle",
      categoryTargets: [{ categoryId: groceries.id, amount: 3_000_000 }],
      cushionGoalId: null,
      cushionAmount: 0,
      extraDebtId: null,
      extraDebtAmount: 0,
    });
    expect(allowed).toEqual({});
  });

  it("includes already-done cushion and extra debt amounts in preview before a plan exists so preview equals saved", async () => {
    const { db, s, goal, debt, savingsCat, loans } = await setup();
    const { eq } = await import("drizzle-orm");
    const { loadPaydayAssistantData } = await import("@/lib/payday-plan");
    const { savePaydayPlanAction } = await import("@/app/actions/payday");
    const { computePlannedReservation } = await import("@/lib/payday-plan-calc");
    const { computeFreeBreakdown } = await import("@/lib/free-money-calc");

    await db.update(s.debts).set({ firstPaymentMonth: "2027-01" }).where(eq(s.debts.id, debt.id));
    // Already moved 300k cushion out of counted accounts AND paid Jan instalment + 200k extra.
    await db.insert(s.transactions).values([
      { date: "2027-01-02", direction: "expense", type: "sparen", amount: 300_000, description: "Aporte externo", account: CHECKING, categoryId: savingsCat.id, goalId: goal.id, source: "manual" },
      { date: "2027-01-03", direction: "expense", type: "schuld", amount: 300_000, description: "Cuota ene", account: CHECKING, categoryId: loans.id, debtId: debt.id, source: "manual" },
      { date: "2027-01-04", direction: "expense", type: "schuld", amount: 200_000, description: "Abono extra ene", account: CHECKING, categoryId: loans.id, debtId: debt.id, source: "manual" },
    ]);

    const data = await loadPaydayAssistantData(FM);
    expect(data.ready).toBe(true);
    if (!data.ready) return;
    expect(data.freeState.plan).toBeNull();

    const cushionDone = data.previewMatches.cushionByGoal[goal.id]?.done ?? 0;
    const cushionHeld = data.previewMatches.cushionByGoal[goal.id]?.held ?? 0;
    const extraDone = data.previewMatches.extraDebtById[debt.id] ?? 0;
    expect(cushionDone).toBe(300_000);
    expect(cushionHeld).toBe(0);
    expect(extraDone).toBe(200_000);

    const previewReservation = computePlannedReservation({
      cushionAmount: 300_000,
      cushionDone,
      cushionHeldInAccounts: cushionHeld,
      extraDebtAmount: 200_000,
      extraDebtDone: extraDone,
    });
    const previewFree = computeFreeBreakdown({
      categories: data.freeState.categories,
      accounts: data.freeState.accounts,
      bills: data.freeState.bills,
      planReservation: previewReservation.totalReserved,
      hasOverall: data.freeState.hasOverall,
      recurringMode: data.freeState.recurringMode,
    });

    await savePaydayPlanAction({
      cycleSince: data.freeState.since,
      cycleUntil: data.freeState.until,
      fundsMonth: data.freeState.fundsMonth,
      budgetScope: "cycle",
      categoryTargets: [],
      cushionGoalId: goal.id,
      cushionAmount: 300_000,
      extraDebtId: debt.id,
      extraDebtAmount: 200_000,
    });

    const saved = await loadPaydayAssistantData(FM);
    expect(saved.ready).toBe(true);
    if (saved.ready) {
      expect(previewFree.amount).toBe(saved.freeState.breakdown.amount);
    }
  });

  it("keeps extra debt reserved when logged in Debts without a bank movement, and releases once the movement is recorded", async () => {
    const { db, s, debt, loans } = await setup();
    const { eq } = await import("drizzle-orm");
    const { getFreeMoneyState } = await import("@/lib/free-money");
    const { savePaydayPlanAction } = await import("@/app/actions/payday");

    await db.update(s.debts).set({ firstPaymentMonth: "2027-01" }).where(eq(s.debts.id, debt.id));
    await db.insert(s.transactions).values({
      date: "2027-01-02",
      direction: "expense",
      type: "schuld",
      amount: 300_000,
      description: "Cuota ene",
      account: CHECKING,
      categoryId: loans.id,
      debtId: debt.id,
      source: "manual",
    });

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

    const reserved = (await getFreeMoneyState(FM))!;
    // Logged in debt_payments WITHOUT a movement -> account balance unchanged, so reservation MUST remain!
    await db.insert(s.debtPayments).values({
      debtId: debt.id,
      kind: "extra",
      date: "2027-01-04",
      amount: 200_000,
      note: "Abono sin movimiento",
    });

    const afterLogOnly = (await getFreeMoneyState(FM))!;
    expect(afterLogOnly.accounts).toBe(reserved.accounts);
    expect(afterLogOnly.plan?.extraDebtDone).toBe(0);
    expect(afterLogOnly.plan?.extraDebtLogged).toBe(200_000);
    expect(afterLogOnly.plan?.extraDebtUnrecorded).toBe(true);
    expect(afterLogOnly.plan?.extraDebtReserved).toBe(200_000);
    expect(afterLogOnly.breakdown.amount).toBe(reserved.breakdown.amount);

    // Once the actual bank movement arrives, balance drops 200k AND reservation drops 200k -> Libre stays exact.
    await db.insert(s.transactions).values({
      date: "2027-01-04",
      direction: "expense",
      type: "schuld",
      amount: 200_000,
      description: "Abono extra ene",
      account: CHECKING,
      categoryId: loans.id,
      debtId: debt.id,
      source: "manual",
    });
    const afterMovement = (await getFreeMoneyState(FM))!;
    expect(afterMovement.accounts).toBe(reserved.accounts - 200_000);
    expect(afterMovement.plan?.extraDebtDone).toBe(200_000);
    expect(afterMovement.plan?.extraDebtUnrecorded).toBe(false);
    expect(afterMovement.plan?.extraDebtReserved).toBe(0);
    expect(afterMovement.breakdown.amount).toBe(reserved.breakdown.amount);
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
