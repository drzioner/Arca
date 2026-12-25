// What the owner says an unclear movement was (src/lib/resolve-movement.ts), and the trail
// it leaves on a debt (src/lib/debt-trail.ts). Every name and amount is made up.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const ids: Record<string, number> = {};

const tools = async () => {
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const { resolveMovement } = await import("@/lib/resolve-movement");
  const { getNeedsReviewTransactions } = await import("@/lib/needs-review");
  return { db, s, resolveMovement, waiting: async () => (await getNeedsReviewTransactions()).map((r) => r.id) };
};

async function movement(direction: "income" | "expense", amount: number, description: string, date = "2026-06-10") {
  const { db, s } = await tools();
  const [row] = await db.insert(s.transactions).values({ date, direction, type: "variabel", amount, description, source: "bank" }).returning();
  return row.id;
}
async function stored(id: number) {
  const { db, s } = await tools();
  return (await db.select().from(s.transactions).where(eq(s.transactions.id, id)))[0];
}

beforeAll(() => migrateTestDb());
afterAll(() => removeTestDb());

beforeEach(async () => {
  await clearFixtures();
  const { db, s } = await tools();
  ids.loans = (await db.insert(s.categories).values({ name: "Mis préstamos", group: "", budgetType: "schulden", configKey: "Loans" }).returning())[0].id;
  ids.debt = (await db.insert(s.debts).values({ name: "Préstamo de ejemplo", startingBalance: 1000000, startMonth: "2026-06", startDate: "2026-06-10" }).returning())[0].id;
  ids.owed = (await db.insert(s.debts).values({ name: "Me deben", direction: "owed", startingBalance: 50000, startMonth: "2026-06" }).returning())[0].id;
});

describe("resolveMovement", () => {
  it("a cheque that was a loan leaves income for good and keeps its debt and its why", async () => {
    const { resolveMovement, waiting } = await tools();
    const id = await movement("income", 1000000, "ABONO EN CHEQUE");
    expect(await waiting()).toEqual([id]);
    expect(await resolveMovement({ id, choice: "loan_received", debtId: ids.debt, note: "  Para el arreglo del techo " })).toEqual({});
    expect(await stored(id)).toMatchObject({ isManualTransfer: true, transferType: "loan_received", debtId: ids.debt, notes: "Para el arreglo del techo", categoryId: null });
    expect(await waiting()).toEqual([]);
  });

  it("a repayment to a person is a commitment, in the Loans category", async () => {
    const { resolveMovement, waiting } = await tools();
    const id = await movement("expense", 200000, "TRANSFERENCIA A PERSONA EJEMPLO");
    expect(await resolveMovement({ id, choice: "debt_repayment", debtId: ids.debt })).toEqual({});
    expect(await stored(id)).toMatchObject({ isManualTransfer: false, categoryId: ids.loans, manuallyCategorized: true, budgetTypeOverride: "schulden", debtId: ids.debt });
    expect(await waiting()).toEqual([]);
  });

  it("is a commitment by itself in a household without that category", async () => {
    const { db, s, resolveMovement, waiting } = await tools();
    await db.delete(s.categories);
    const id = await movement("expense", 200000, "TRANSFERENCIA A PERSONA EJEMPLO");
    await resolveMovement({ id, choice: "debt_repayment" });
    expect(await stored(id)).toMatchObject({ categoryId: null, budgetTypeOverride: "schulden" });
    expect(await waiting()).toEqual([]);
  });

  it("own accounts and a card payment are transfers, and keep a note that isn't mentioned", async () => {
    const { db, s, resolveMovement } = await tools();
    const own = await movement("expense", 1, "A");
    const card = await movement("expense", 2, "B");
    await db.update(s.transactions).set({ notes: "de antes" }).where(eq(s.transactions.id, own));
    await resolveMovement({ id: own, choice: "own_account" });
    await resolveMovement({ id: card, choice: "credit_card_payment", debtId: ids.debt });
    expect(await stored(own)).toMatchObject({ isManualTransfer: true, transferType: null, notes: "de antes" });
    expect(await stored(card)).toMatchObject({ isManualTransfer: true, transferType: "credit_card_payment", debtId: null });
  });

  it("refuses what can't be: the wrong direction, an unknown debt, money owed to the household", async () => {
    const { resolveMovement } = await tools();
    const out = await movement("expense", 1, "A");
    const inc = await movement("income", 1, "B");
    expect(await resolveMovement({ id: out, choice: "loan_received" })).toEqual({ error: "wrongDirection" });
    expect(await resolveMovement({ id: inc, choice: "debt_repayment" })).toEqual({ error: "wrongDirection" });
    expect(await resolveMovement({ id: inc, choice: "loan_received", debtId: 9999 })).toEqual({ error: "debtNotFound" });
    expect(await resolveMovement({ id: inc, choice: "loan_received", debtId: ids.owed })).toEqual({ error: "debtNotFound" });
    expect(await resolveMovement({ id: 9999, choice: "own_account" })).toEqual({ error: "notFound" });
    expect(await resolveMovement({ id: inc, choice: "salary" as never })).toEqual({ error: "invalid" });
    expect(await stored(inc)).toMatchObject({ isManualTransfer: false, debtId: null });
  });
});

describe("getDebtTrails", () => {
  it("lists the money received and every payment with its note, oldest first", async () => {
    const { db, s, resolveMovement } = await tools();
    const [bill] = await db.insert(s.recurringItems).values({ name: "Cuota", type: "debt", amount: 100000 }).returning();
    await db.insert(s.debtRecurring).values({ debtId: ids.debt, recurringItemId: bill.id });
    const cheque = await movement("income", 1000000, "ABONO EN CHEQUE", "2026-06-10");
    const back = await movement("expense", 200000, "TRANSFERENCIA A PERSONA EJEMPLO", "2026-07-10");
    const instalment = await movement("expense", 100000, "CUOTA CREDITO", "2026-08-10");
    await db.update(s.transactions).set({ recurringItemId: bill.id }).where(eq(s.transactions.id, instalment));
    await db.insert(s.debtPayments).values({ debtId: ids.debt, kind: "extra", date: "2026-07-20", amount: 50000, note: "En efectivo" });
    await resolveMovement({ id: cheque, choice: "loan_received", debtId: ids.debt, note: "Para el techo" });
    await resolveMovement({ id: back, choice: "debt_repayment", debtId: ids.debt, note: "Primera parte" });

    const { getDebtTrails } = await import("@/lib/debt-trail");
    const trail = (await getDebtTrails()).get(ids.debt)!;
    expect(trail.map((e) => [e.kind, e.date, e.amount, e.note])).toEqual([
      ["received", "2026-06-10", 1000000, "Para el techo"],
      ["payment", "2026-07-10", 200000, "Primera parte"],
      ["logged", "2026-07-20", 50000, "En efectivo"],
      ["payment", "2026-08-10", 100000, null],
    ]);
    // The Debts page carries it, and the balance is the one it had.
    const { loadDebtsData } = await import("@/app/debts/load-debts");
    const { computed } = await loadDebtsData();
    expect(computed.find((c) => c.debt.id === ids.debt)!.trail).toHaveLength(4);
  });
});
