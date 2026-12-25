// One source of truth for obligations: unlinked loan instalments, credit cards derived
// from their account balances, card payments on their due date, and a salary that
// arrived before its due date. All dates and amounts are made up and pinned.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("@/lib/auth", () => ({ requireAuth: async () => null, getCurrentUser: async () => ({ id: 1 }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 11, 24, 12));

const FM = { defaultStartDay: 1, overrides: {}, weekendRollback: false };
const SAVINGS = "00000000001";
const CARD = "TC0000004242";

beforeAll(migrateTestDb);
afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});
beforeEach(async () => {
  await clearFixtures();
});

async function seedBank(extra: Record<string, unknown> = {}) {
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const [bank] = await db
    .insert(s.banks)
    .values({ accountNumber: SAVINGS, displayName: "Ahorros Ejemplo", cardType: "debitcard", startingBalance: 1_000_000, startingDate: "2026-12-01", ...extra })
    .returning();
  return bank;
}

async function seedCard(extra: Record<string, unknown> = {}) {
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const [card] = await db
    .insert(s.banks)
    .values({
      accountNumber: CARD,
      displayName: "Tarjeta Ejemplo",
      cardType: "creditcard",
      startingBalance: -500_000,
      startingDate: "2026-12-01",
      statementDay: 20,
      paymentDueDay: 28,
      creditLimit: 2_000_000,
      ...extra,
    })
    .returning();
  return card;
}

describe("unlinked loan instalments", () => {
  it("appear from the first payment month until paid off, once per month", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { getBillStatuses, UPCOMING_TYPES } = await import("@/lib/bill-status");
    const [debt] = await db
      .insert(s.debts)
      .values({
        name: "Crédito moto",
        direction: "owe",
        startingBalance: 250,
        minimumPayment: 100,
        interestRate: null,
        startMonth: "2026-12",
        startDate: "2026-12-28",
        balanceDate: "2026-12-24",
        firstPaymentMonth: "2027-01",
      })
      .returning();

    expect((await getBillStatuses("2026-12", FM, UPCOMING_TYPES)).filter((b) => b.source === "debt")).toEqual([]);
    const jan = (await getBillStatuses("2027-01", FM, UPCOMING_TYPES)).find((b) => b.source === "debt" && b.debtId === debt.id);
    expect(jan).toMatchObject({ dueDate: "2027-01-28", amount: 100, paid: false, estimated: false, source: "debt" });
    expect((await getBillStatuses("2027-02", FM, UPCOMING_TYPES)).find((b) => b.debtId === debt.id)).toMatchObject({ dueDate: "2027-02-28", amount: 100 });
    expect((await getBillStatuses("2027-03", FM, UPCOMING_TYPES)).find((b) => b.debtId === debt.id)).toMatchObject({ dueDate: "2027-03-28", amount: 50 });
    expect((await getBillStatuses("2027-04", FM, UPCOMING_TYPES)).some((b) => b.source === "debt" && b.debtId === debt.id)).toBe(false);

    // Marking it paid in January stops it being pending; February stays open.
    const { setDebtMinimumPaidForMonthAction } = await import("@/app/debts/actions");
    expect(await setDebtMinimumPaidForMonthAction(debt.id, true, "2027-01")).toEqual({});
    expect((await getBillStatuses("2027-01", FM, UPCOMING_TYPES)).find((b) => b.debtId === debt.id)).toMatchObject({ paid: true });
    expect((await getBillStatuses("2027-02", FM, UPCOMING_TYPES)).find((b) => b.debtId === debt.id)).toMatchObject({ paid: false });

    // A bank movement recorded for the debt in February also settles that month.
    await db.insert(s.transactions).values({
      date: "2027-02-27",
      direction: "expense",
      type: "variabel",
      amount: 100,
      description: "Pago crédito moto",
      debtId: debt.id,
    });
    expect((await getBillStatuses("2027-02", FM, UPCOMING_TYPES)).find((b) => b.debtId === debt.id)).toMatchObject({ paid: true, paidSource: "match" });
  });

  it("does not duplicate a debt whose recurring bill is linked", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { getBillStatuses, UPCOMING_TYPES } = await import("@/lib/bill-status");
    const [debt] = await db
      .insert(s.debts)
      .values({ name: "Crédito cocina", direction: "owe", startingBalance: 500, minimumPayment: 100, startMonth: "2026-12", startDate: "2026-12-28", balanceDate: "2026-12-24", firstPaymentMonth: "2027-01" })
      .returning();
    const [bill] = await db
      .insert(s.recurringItems)
      .values({ name: "Cuota cocina", type: "debt", amount: 100, frequency: "monthly", dueDay: 28, startDate: "2027-01-28", endDate: "2027-05-28", matchPattern: "cocina" })
      .returning();
    await db.insert(s.debtRecurring).values({ debtId: debt.id, recurringItemId: bill.id });

    const jan = await getBillStatuses("2027-01", FM, UPCOMING_TYPES);
    expect(jan.filter((b) => b.source === "debt" && b.debtId === debt.id)).toEqual([]);
    expect(jan.filter((b) => b.source === "recurring" && b.recurringItemId === bill.id)).toHaveLength(1);
  });

  it("is in the plan's debt minimums from its first payment and stops once paid off", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { loadDebtsData, unlinkedDebtMinimums } = await import("@/app/debts/load-debts");
    await db
      .insert(s.debts)
      .values({ name: "Crédito moto", direction: "owe", startingBalance: 250, minimumPayment: 100, startMonth: "2026-12", startDate: "2026-12-28", balanceDate: "2026-12-24", firstPaymentMonth: "2027-01" })
      .returning();
    const data = await loadDebtsData();
    expect(unlinkedDebtMinimums(data.computed, "2026-12-31")).toBe(0);
    expect(unlinkedDebtMinimums(data.computed, "2027-01-31")).toBe(100);
    expect(unlinkedDebtMinimums(data.computed, "2027-03-31")).toBe(100);
    expect(unlinkedDebtMinimums(data.computed, "2027-04-30")).toBe(0);
  });
});

describe("credit cards in Plan › Debts", () => {
  it("are derived from the account balance, counted once and stay out of the debt rows", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const savings = await seedBank();
    const card = await seedCard();
    await db.insert(s.transactions).values({ date: "2026-12-10", direction: "expense", type: "variabel", amount: 100_000, description: "Compra tarjeta", account: CARD, source: "manual" });
    const [typed] = await db
      .insert(s.debts)
      .values({ name: "Tarjeta Visa", direction: "owe", startingBalance: 500_000, minimumPayment: 50_000, startMonth: "2026-12", startDate: "2026-12-01", balanceDate: "2026-12-01", bankId: card.id })
      .returning();

    const { loadDebtsData } = await import("@/app/debts/load-debts");
    const data = await loadDebtsData();
    expect(data.cardDebts).toEqual([
      {
        bankId: card.id,
        name: "Tarjeta Ejemplo",
        icon: null,
        color: null,
        owed: 600_000,
        creditLimit: 2_000_000,
        available: 1_400_000,
        statementDay: 20,
        dueDay: 28,
        dueDate: "2026-12-28",
      },
    ]);
    // The typed debt tied to the card is the same debt; it is not counted a second time.
    expect(data.computed.map((c) => c.debt.id)).not.toContain(typed.id);
    expect(data.totalDebt).toBe(600_000);
    expect((await db.select().from(s.debts)).map((d) => d.id)).toEqual([typed.id]);

    // Net worth counts the card debt once too (savings 1.000.000 − card 600.000).
    const { computeNetWorth } = await import("@/lib/net-worth-snapshots");
    expect(await computeNetWorth()).toMatchObject({ totalAssets: 1_000_000, totalDebt: 600_000, netWorth: 400_000 });
    expect(savings.id).toBeGreaterThan(0);
  });

  it("has no card debt row when the card account is the only debt", async () => {
    await seedBank();
    await seedCard();
    const { loadDebtsData } = await import("@/app/debts/load-debts");
    const data = await loadDebtsData();
    expect(data.computed).toEqual([]);
    expect(data.totalDebt).toBe(500_000);
    expect(data.cardDebts[0]).toMatchObject({ owed: 500_000, available: 1_500_000, dueDate: "2026-12-28" });
  });
});

describe("credit-card payment obligation", () => {
  it("is the statement balance minus card payments since, marked as an estimate", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    await seedBank();
    const card = await seedCard();
    await db.insert(s.transactions).values([
      { date: "2026-12-10", direction: "expense", type: "variabel", amount: 100_000, description: "Compra tarjeta", account: CARD, source: "manual" },
      { date: "2026-12-22", direction: "income", type: "variabel", amount: 200_000, description: "Pago tarjeta", account: CARD, source: "manual", isManualTransfer: true, transferType: "credit_card_payment" },
    ]);
    const { getBillStatuses, UPCOMING_TYPES } = await import("@/lib/bill-status");
    const cardStatuses = (await getBillStatuses("2026-12", FM, UPCOMING_TYPES)).filter((b) => b.source === "card");
    expect(cardStatuses).toHaveLength(1);
    expect(cardStatuses[0]).toMatchObject({
      cardId: card.id,
      dueDate: "2026-12-28",
      amount: 400_000,
      estimated: true,
      paid: false,
      overdue: false,
      source: "card",
    });

    // Once the statement is paid off the obligation disappears.
    await db.insert(s.transactions).values({
      date: "2026-12-23",
      direction: "income",
      type: "variabel",
      amount: 400_000,
      description: "Pago restante",
      account: CARD,
      source: "manual",
      isManualTransfer: true,
      transferType: "credit_card_payment",
    });
    expect((await getBillStatuses("2026-12", FM, UPCOMING_TYPES)).filter((b) => b.source === "card")).toEqual([]);
  });

  it("does not move the all-accounts forecast total, while the cash-only balance counts it", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    await seedBank();
    await seedCard();
    // Statement on 20 Dec: card −600.000 (starting −500.000 + 100.000 purchase). On 22 Dec
    // 200.000 moved from savings to the card: savings 800.000, card −400.000, total 400.000.
    await db.insert(s.transactions).values([
      { date: "2026-12-10", direction: "expense", type: "variabel", amount: 100_000, description: "Compra tarjeta", account: CARD, source: "manual" },
      { date: "2026-12-22", direction: "expense", type: "variabel", amount: 200_000, description: "Pago tarjeta", account: SAVINGS, source: "manual", isManualTransfer: true, transferType: "credit_card_payment" },
      { date: "2026-12-22", direction: "income", type: "variabel", amount: 200_000, description: "Abono tarjeta", account: CARD, source: "manual", isManualTransfer: true, transferType: "credit_card_payment" },
    ]);

    const { getBillStatuses, UPCOMING_TYPES } = await import("@/lib/bill-status");
    const statuses = await getBillStatuses("2026-12", FM, UPCOMING_TYPES);
    const cardDue = statuses.find((b) => b.source === "card")!;
    expect(cardDue.amount).toBe(400_000);

    const { getCashFlowForecast } = await import("@/lib/cash-flow-forecast");
    const forecast = await getCashFlowForecast(FM);
    // Purchases already net the card in the starting balance: paying the statement moves
    // cash to the card and must leave the combined projection at 400.000, not 0.
    expect(forecast.current).toBe(400_000);
    expect(forecast.points.at(-1)!.amount).toBe(400_000);
    const event = forecast.events.find((e) => e.source === "card" && e.date === "2026-12-28");
    expect(event).toMatchObject({ amount: -400_000, estimated: true, affectsBalance: false });

    // The cash accounts alone start at the savings balance and do pay the card: 800.000
    // minus the 400.000 obligation due on the 28th.
    const { getCheckingBalance } = await import("@/lib/account-balances");
    const checking = await getCheckingBalance("2026-12-01", "2026-12-24");
    expect(checking.balance).toBe(800_000);
    const { runningBalance } = await import("@/lib/upcoming-plan");
    const bills = statuses
      .filter((b) => b.dueDate != null && b.paid !== true && b.source !== "recurring")
      .map((b) => ({
        id: b.item.id,
        name: b.item.name,
        amount: b.amount,
        dueDate: b.dueDate,
        paid: false,
        overdue: b.overdue,
        isIncome: false,
        skipped: b.skipped,
      }));
    const series = runningBalance({
      from: "2026-12-01",
      to: "2026-12-31",
      today: "2026-12-24",
      balanceNow: checking.balance!,
      flows: checking.flows,
      bills,
    });
    expect(series.future.find((p) => p.date === "2026-12-28")?.balance).toBe(400_000);
    expect(series.end).toBe(400_000);
  });
});

describe("a salary that arrived before its due day", () => {
  it("is settled, not the next payday, and is not announced again", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { getBillStatuses, getRecurringNextDates, isSettledEarly, UPCOMING_TYPES } = await import("@/lib/bill-status");
    const [salary] = await db
      .insert(s.recurringItems)
      .values({ name: "Sueldo", type: "income", amount: 5_000_000, frequency: "monthly", dueDay: 30, startDate: "2026-01-30", matchPattern: null })
      .returning();
    await db.insert(s.transactions).values({
      date: "2026-12-23",
      direction: "income",
      type: "inkomen",
      amount: 5_000_000,
      description: "ABONO NOMINA",
      recurringItemId: null,
    });

    const december = (await getBillStatuses("2026-12", FM, UPCOMING_TYPES)).find((b) => b.recurringItemId === salary.id);
    expect(december).toMatchObject({ dueDate: "2026-12-30", paid: true, paidSource: "match" });
    expect(isSettledEarly(december!, "2026-12-24")).toBe(true);
    expect(await getRecurringNextDates([salary], FM)).toEqual({ [salary.id]: "2027-01-30" });

    const { billNotices } = await import("@/lib/notification-rules");
    expect(
      billNotices("2026-12-27", [
        { itemId: salary.id, name: "Sueldo", amount: 5_000_000, dueDate: "2026-12-30", paid: december!.paid, skipped: false },
      ]),
    ).toEqual([]);
  });
});
