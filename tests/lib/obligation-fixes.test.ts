// Review findings on upcoming obligations (card statements, unlinked loans), against a real
// temporary database with invented data.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.useFakeTimers({ toFake: ["Date"] });

const FM = { defaultStartDay: 1, overrides: {}, weekendRollback: false };

beforeAll(() => migrateTestDb());
afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});
beforeEach(async () => {
  vi.setSystemTime(new Date(2026, 11, 24, 12)); // 2026-12-24
  await clearFixtures();
});

async function seedCard(extra: Record<string, unknown> = {}) {
  const { db } = await import("@/db");
  const { banks } = await import("@/db/schema");
  const [card] = await db
    .insert(banks)
    .values({
      accountNumber: "TC0000004242",
      displayName: "Visa",
      cardType: "creditcard",
      startingBalance: -600_000,
      startingDate: "2026-12-01",
      statementDay: 20,
      paymentDueDay: 28,
      ...extra,
    })
    .returning();
  return card;
}

async function cardObligations(month: string) {
  const { getBillStatuses, UPCOMING_TYPES } = await import("@/lib/bill-status");
  return (await getBillStatuses(month, FM, UPCOMING_TYPES)).filter((s) => s.source === "card");
}

describe("card statement obligations", () => {
  it("lists one statement once, never again for months whose statement is still open", async () => {
    await seedCard();
    expect((await cardObligations("2026-12")).map((s) => [s.dueDate, s.amount])).toEqual([["2026-12-28", 600_000]]);
    expect(await cardObligations("2027-01")).toEqual([]);
    expect(await cardObligations("2027-02")).toEqual([]);
  });

  it("drops a past due date once a newer statement carries the balance", async () => {
    vi.setSystemTime(new Date(2026, 11, 24, 12));
    await seedCard({ paymentDueDay: 5 });
    // 5 December collected the November statement, replaced by the one of 20 December.
    expect(await cardObligations("2026-12")).toEqual([]);
    expect((await cardObligations("2027-01")).map((s) => s.dueDate)).toEqual(["2027-01-05"]);
  });
});

describe("money flow expected lines", () => {
  it("leaves the card payment out, since its purchases are already money out", async () => {
    const { expectedFlowByDay } = await import("@/lib/expected-flow");
    const row = (source: "card" | "debt", amount: number) => ({ source, dueDate: "2026-12-28", amount, item: { type: "debt", categoryId: null } });
    expect(expectedFlowByDay([row("card", 600_000), row("debt", 100_000)], "2026-12-24", "2026-12-31", new Set())).toEqual([
      { date: "2026-12-28", in: 0, out: 100_000 },
    ]);
  });
});

describe("card payment notices", () => {
  it("follows the unpaid statement: none when nothing is owed, withdrawn once paid", async () => {
    const { db } = await import("@/db");
    const { users, transactions, notifications } = await import("@/db/schema");
    const { runNotificationChecks, listNotifications } = await import("@/lib/notifications");
    await db.delete(notifications);
    const [existing] = await db.select().from(users);
    const user = existing ?? (await db.insert(users).values({ email: "cards@example.test", name: "Cards", passwordHash: "x", onboardingComplete: true }).returning())[0];
    const cardNotes = async () => (await listNotifications(user.id, "en")).items.filter((n) => n.kind === "cardPaymentDue");
    vi.setSystemTime(new Date(2026, 11, 26, 12)); // two days before the 28th

    await seedCard({ accountNumber: "TC0000009999", startingBalance: 0 });
    await runNotificationChecks();
    expect(await cardNotes()).toEqual([]);

    await clearFixtures();
    await seedCard();
    await runNotificationChecks();
    expect(await cardNotes()).toHaveLength(1);

    await db.insert(transactions).values({
      date: "2026-12-26", direction: "income", type: "variabel", amount: 600_000, description: "Pago tarjeta",
      account: "TC0000004242", source: "manual", isManualTransfer: true, transferType: "credit_card_payment",
    });
    await runNotificationChecks();
    expect(await cardNotes()).toEqual([]);
  });
});

async function seedDebt(extra: Record<string, unknown> = {}) {
  const { db } = await import("@/db");
  const { debts } = await import("@/db/schema");
  const [debt] = await db
    .insert(debts)
    .values({
      name: "Crédito inventado",
      direction: "owe",
      startingBalance: 500_000,
      minimumPayment: 100_000,
      startMonth: "2026-01",
      startDate: "2026-01-15",
      balanceDate: "2026-12-24",
      ...extra,
    })
    .returning();
  return debt;
}

async function debtObligations(month: string) {
  const { getBillStatuses, UPCOMING_TYPES } = await import("@/lib/bill-status");
  return (await getBillStatuses(month, FM, UPCOMING_TYPES)).filter((s) => s.source === "debt");
}

describe("loan without a first payment month", () => {
  it("starts the month after the balance date, with no overdue instalment before it", async () => {
    await seedDebt();
    expect(await debtObligations("2026-12")).toEqual([]);
    expect((await debtObligations("2027-01")).map((s) => s.dueDate)).toEqual(["2027-01-15"]);
  });

  it("stays listed in the current month once later months arrive", async () => {
    await seedDebt({ balanceDate: "2026-10-01" });
    expect((await debtObligations("2026-12")).map((s) => s.dueDate)).toEqual(["2026-12-15"]);
  });
});

describe("salary without a pattern paid early", () => {
  it("pairs the exact payment first, leaving the early one for the next date", async () => {
    const { matchBillPayments, dueKey } = await import("@/lib/bill-match");
    const salary = {
      id: 1, name: "Nómina", type: "income", amount: 4_000_000, frequency: "monthly", dueDay: 20, startDate: "2026-01-20",
      endDate: null, matchPattern: null, altMatchPatterns: null, matchWholeWord: false, matchAmount: null, matchAmountMin: null, matchAmountMax: null,
    };
    const tx = (id: number, date: string) => ({ id, date, amount: 4_000_000, direction: "income", description: "Abono", rawDescription: null, recurringItemId: null });
    const { byDueDate } = matchBillPayments([salary], [tx(1, "2026-11-20"), tx(2, "2026-12-05")], "2026-12-01", "2026-12-31");
    expect(byDueDate.get(dueKey(1, "2026-11-20"))?.id).toBe(1);
    expect(byDueDate.get(dueKey(1, "2026-12-20"))?.id).toBe(2);
  });
});

describe("this month's instalment of a loan without a bill", () => {
  async function both() {
    const { loadDebtsData, loadDebtsMonthPayments } = await import("@/app/debts/load-debts");
    const [status] = await debtObligations("2026-12");
    const [plan] = (await loadDebtsMonthPayments((await loadDebtsData()).computed)).payments;
    return { status, plan };
  }

  it("is not paid by an extra payment, on either screen", async () => {
    const { db } = await import("@/db");
    const { debtPayments } = await import("@/db/schema");
    const debt = await seedDebt({ balanceDate: "2026-10-01" });
    await db.insert(debtPayments).values({ debtId: debt.id, kind: "extra", date: "2026-12-10", amount: 20_000 });
    const { status, plan } = await both();
    expect([status.paid, plan.paid]).toEqual([false, false]);
  });

  it("marked paid with no movement is unrecorded, so the money stays reserved", async () => {
    const { db } = await import("@/db");
    const { debtPayments, transactions } = await import("@/db/schema");
    const { budgetBills } = await import("@/lib/safe-to-spend");
    const debt = await seedDebt({ balanceDate: "2026-10-01" });
    await db.insert(debtPayments).values({ debtId: debt.id, kind: "minimum", date: "2026-12-15", amount: 100_000 });
    const marked = await both();
    expect([marked.status.paid, marked.plan.paid, marked.status.unrecorded]).toEqual([true, true, true]);
    expect(budgetBills([marked.status])).toHaveLength(1);

    await db.insert(transactions).values({ date: "2026-12-15", direction: "expense", type: "vast", amount: 100_000, description: "Cuota", debtId: debt.id, source: "manual" });
    expect((await both()).status.unrecorded).toBe(false);
  });

  it("is paid on both screens by a movement tagged with the debt", async () => {
    const { db } = await import("@/db");
    const { transactions } = await import("@/db/schema");
    const debt = await seedDebt({ balanceDate: "2026-10-01" });
    await db.insert(transactions).values({ date: "2026-12-15", direction: "expense", type: "vast", amount: 100_000, description: "Cuota", debtId: debt.id, source: "manual" });
    const { status, plan } = await both();
    expect([status.paidSource, plan.source, plan.paidOn]).toEqual(["match", "match", "2026-12-15"]);
  });
});

describe("a loan about to finish", () => {
  it("has no next date after its last instalment", async () => {
    const { nextOccurrence } = await import("@/lib/recurring-occurrence");
    await seedDebt({ startingBalance: 100_000, balanceDate: "2026-11-01" });
    vi.setSystemTime(new Date(2026, 10, 10, 12)); // 2026-11-10: the only instalment is December's
    const [status] = await debtObligations("2026-12");
    expect(status.dueDate).toBe("2026-12-15");
    expect(nextOccurrence(status.item, "2026-12-31")).toBeNull();
  });
});
