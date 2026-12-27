// Money lent, borrowed, paid back, given and withdrawn as cash (docs/money-semantics.md):
// balances, spending, income, what each person still owes, and undo. All data is made up.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const ACCOUNT = "CUSTOM-901";
const ids: Record<string, number> = {};

async function tools() {
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const resolve = await import("@/lib/resolve-movement");
  const { loadDebtsData } = await import("@/app/debts/load-debts");
  const { getMoneyTotals } = await import("@/lib/money-flow");
  const { getBankBalances } = await import("@/lib/account-balances");
  const { getPersonalLoans } = await import("@/lib/personal-loans");
  return { db, s, ...resolve, loadDebtsData, getMoneyTotals, getBankBalances, getPersonalLoans };
}

async function add(direction: "income" | "expense", amount: number, date: string, extra: Record<string, unknown> = {}) {
  const { db, s } = await tools();
  const [row] = await db
    .insert(s.transactions)
    .values({ date, direction, type: "variabel", amount, description: "MOVIMIENTO DE EJEMPLO", source: "bank", account: ACCOUNT, ...extra })
    .returning();
  return row.id;
}
const stored = async (id: number) => {
  const { db, s } = await tools();
  return (await db.select().from(s.transactions).where(eq(s.transactions.id, id)))[0];
};
const totals = async () => {
  const { getMoneyTotals } = await tools();
  const { income, spent } = await getMoneyTotals({ from: "2026-06-01", to: "2026-06-30" });
  return { income, spent };
};
const balance = async (accountNumber = ACCOUNT) => (await (await tools()).getBankBalances()).find((b) => b.accountNumber === accountNumber)?.balance;
/** name → still pending, as the Debts page shows it. */
async function pending(side: "computed" | "computedOwed") {
  const data = await (await tools()).loadDebtsData();
  return Object.fromEntries(data[side].map((c) => [c.debt.name, c.currentBalance]));
}

beforeAll(() => migrateTestDb());
afterAll(() => removeTestDb());

beforeEach(async () => {
  await clearFixtures();
  const { db, s } = await tools();
  await db.insert(s.banks).values({ accountNumber: ACCOUNT, displayName: "Cuenta de ejemplo", cardType: "debitcard", startingBalance: 1000 });
  const cat = async (name: string, group: string, configKey: string) =>
    (await db.insert(s.categories).values({ name, group, budgetType: "Wants", configKey }).returning())[0].id;
  ids.food = await cat("Comida de ejemplo", "", "Groceries example");
  ids.gift = await cat("Apoyo a amigos", "", "Support for friends");
  ids.received = await cat("Regalos y apoyo recibidos", "income", "Gifts & support received");
  ids.loans = await cat("Préstamos", "", "Loans");
});

describe("lending to a person", () => {
  it("is neither spending nor income; repayments lower what is pending", async () => {
    const { resolveMovement, loadDebtsData } = await tools();
    const lent = await add("expense", 500, "2026-06-01");
    expect(await totals()).toEqual({ income: 0, spent: 500 });
    const { debtId } = await resolveMovement({ id: lent, choice: "loan_given", newDebtName: "Persona Ejemplo" });
    expect(await totals()).toEqual({ income: 0, spent: 0 });
    expect(await balance()).toBe(500);
    expect(await pending("computedOwed")).toEqual({ "Persona Ejemplo": 500 });

    const back = await add("income", 200, "2026-06-05");
    expect(await resolveMovement({ id: back, choice: "loan_repayment_received", debtId })).toEqual({});
    expect(await totals()).toEqual({ income: 0, spent: 0 });
    expect(await balance()).toBe(700);
    expect(await pending("computedOwed")).toEqual({ "Persona Ejemplo": 300 });
    const [person] = (await loadDebtsData()).computedOwed;
    expect(person.trail.map((t) => [t.kind, t.amount])).toEqual([["received", 500], ["payment", 200]]);
    expect(person.balanceDebt.originalAmount).toBe(500);
  });

  it("gives the same pending figure whichever movement is filed first", async () => {
    const { resolveMovement, loadDebtsData } = await tools();
    const lent = await add("expense", 500, "2026-06-01");
    const back = await add("income", 200, "2026-06-05");
    const { debtId } = await resolveMovement({ id: back, choice: "loan_repayment_received", newDebtName: "Persona Ejemplo" });
    expect(await pending("computedOwed")).toEqual({ "Persona Ejemplo": 0 });
    const [only] = (await loadDebtsData()).computedOwed;
    expect(only.balanceDebt.originalAmount).toBe(200);
    await resolveMovement({ id: lent, choice: "loan_given", debtId });
    expect(await pending("computedOwed")).toEqual({ "Persona Ejemplo": 300 });
  });

  it("reuses the person's entry by name, ignoring case and accents", async () => {
    const { resolveMovement, db, s } = await tools();
    await resolveMovement({ id: await add("expense", 100, "2026-06-01"), choice: "loan_given", newDebtName: "Persona Ejémplo" });
    await resolveMovement({ id: await add("expense", 50, "2026-06-02"), choice: "loan_given", newDebtName: "  persona ejemplo " });
    expect(await db.select().from(s.debts)).toHaveLength(1);
    expect(await pending("computedOwed")).toEqual({ "Persona Ejémplo": 150 });
  });

  it("does not add again what a balance typed by hand already holds", async () => {
    const { resolveMovement, db, s } = await tools();
    const [hand] = await db
      .insert(s.debts)
      .values({ name: "Anotada a mano", direction: "owed", startingBalance: 500, startMonth: "2026-06", startDate: "2026-06-10", balanceDate: "2026-06-10", instalmentType: "irregular" })
      .returning();
    await resolveMovement({ id: await add("expense", 500, "2026-06-10"), choice: "loan_given", debtId: hand.id });
    expect(await pending("computedOwed")).toEqual({ "Anotada a mano": 500 });
    await resolveMovement({ id: await add("expense", 80, "2026-06-12"), choice: "loan_given", debtId: hand.id });
    await resolveMovement({ id: await add("income", 100, "2026-06-15"), choice: "loan_repayment_received", debtId: hand.id });
    expect(await pending("computedOwed")).toEqual({ "Anotada a mano": 480 });
    // Paid back before the typed balance: already inside it.
    await resolveMovement({ id: await add("income", 40, "2026-06-02"), choice: "loan_repayment_received", debtId: hand.id });
    expect(await pending("computedOwed")).toEqual({ "Anotada a mano": 480 });
  });

  it("is undone by reverting the movement, which also removes an entry left empty", async () => {
    const { resolveMovement, revertInternalTransfer, db, s } = await tools();
    const lent = await add("expense", 500, "2026-06-01");
    const { debtId } = await resolveMovement({ id: lent, choice: "loan_given", newDebtName: "Persona Ejemplo" });
    const back = await add("income", 200, "2026-06-05");
    await resolveMovement({ id: back, choice: "loan_repayment_received", debtId });

    await revertInternalTransfer(back);
    expect(await pending("computedOwed")).toEqual({ "Persona Ejemplo": 500 });
    // Money in waiting for a category is shown apart, never as income.
    expect(await totals()).toEqual({ income: 0, spent: 0 });
    await revertInternalTransfer(lent);
    expect(await db.select().from(s.debts)).toEqual([]);
    expect(await totals()).toEqual({ income: 0, spent: 500 });
    expect(await stored(lent)).toMatchObject({ debtId: null, transferType: null, isManualTransfer: false, manuallyCategorized: false });
    expect(await balance()).toBe(700);
  });

  it("is counted on the date it happened in past balances", async () => {
    const { resolveMovement, getPersonalLoans, db, s } = await tools();
    await resolveMovement({ id: await add("expense", 500, "2026-06-10"), choice: "loan_given", newDebtName: "Persona Ejemplo" });
    const [debt] = await db.select().from(s.debts);
    const loans = await getPersonalLoans();
    expect(loans.debtFor(debt, "2026-06-09").startingBalance).toBe(0);
    expect(loans.debtFor(debt, "2026-06-10").startingBalance).toBe(500);
  });
});

describe("borrowing from a person", () => {
  it("is not income, and paying it back is not spending", async () => {
    const { resolveMovement, db, s } = await tools();
    const got = await add("income", 300, "2026-06-01");
    const { debtId } = await resolveMovement({ id: got, choice: "loan_received", newDebtName: "Otra Persona" });
    const paid = await add("expense", 100, "2026-06-03");
    await resolveMovement({ id: paid, choice: "loan_repayment_paid", debtId });
    expect(await totals()).toEqual({ income: 0, spent: 0 });
    expect(await balance()).toBe(1200);
    expect(await pending("computed")).toEqual({ "Otra Persona": 200 });
    const { getDebtSummary } = await import("@/lib/debt-calculations");
    expect((await getDebtSummary())?.totalBalance).toBe(200);
    // Nothing is written onto the entry itself, so there is nothing to get out of step.
    expect((await db.select().from(s.debts))[0]).toMatchObject({ startingBalance: 0, fromMovements: true });
  });

  it("counts a repayment once when a recurring bill also points at the debt", async () => {
    const { resolveMovement, db, s } = await tools();
    const [bill] = await db
      .insert(s.recurringItems)
      .values({ name: "MOVIMIENTO DE EJEMPLO", type: "debt", amount: 100, frequency: "monthly", dueDay: 3, startDate: "2026-06-01" })
      .returning();
    const [debt] = await db
      .insert(s.debts)
      .values({ name: "Con pago fijo", startingBalance: 600, minimumPayment: 100, startMonth: "2026-05", startDate: "2026-05-01", balanceDate: "2026-05-01", instalmentType: "irregular" })
      .returning();
    await db.insert(s.debtRecurring).values({ debtId: debt.id, recurringItemId: bill.id });
    const paid = await add("expense", 100, "2026-06-03", { recurringItemId: bill.id });
    // The bill's match already brought the balance down by this payment.
    const before = (await pending("computed"))["Con pago fijo"];
    await resolveMovement({ id: paid, choice: "loan_repayment_paid", debtId: debt.id });
    expect((await pending("computed"))["Con pago fijo"]).toBe(before);
  });
});

describe("gifts and support", () => {
  it("count as spending when sent and as income of their own when received", async () => {
    const { resolveGroupDecision, db, s } = await tools();
    const sent = await add("expense", 80, "2026-06-01");
    const got = await add("income", 120, "2026-06-02");
    await resolveGroupDecision({ ids: [sent], choice: "gift_sent", categoryId: ids.gift });
    await resolveGroupDecision({ ids: [got], choice: "gift_received", categoryId: ids.received });
    expect(await totals()).toEqual({ income: 120, spent: 80 });
    expect((await stored(got)).categoryId).toBe(ids.received);
    expect(await db.select().from(s.debts)).toEqual([]);
  });

  it("remember the recipient only when asked, and a loan never does", async () => {
    const { resolveGroupDecision, db, s } = await tools();
    const [merchant] = await db.insert(s.merchants).values({ name: "Persona Ejemplo", normalizedKey: "persona ejemplo" }).returning();
    const remembered = async () => (await db.select().from(s.merchants).where(eq(s.merchants.id, merchant.id)))[0].defaultCategoryId;
    const row = () => add("expense", 10, "2026-06-01", { merchantId: merchant.id });

    await resolveGroupDecision({ ids: [await row()], choice: "gift_sent", categoryId: ids.gift });
    expect(await remembered()).toBeNull();
    const group = await resolveGroupDecision({ ids: [await row(), await row()], choice: "loan_given", newDebtName: "Persona Ejemplo", rememberRecipient: true });
    expect(group).toMatchObject({ updated: 2 });
    expect(await remembered()).toBeNull();
    expect(await db.select().from(s.debts)).toHaveLength(1);
    await resolveGroupDecision({ ids: [await row()], choice: "gift_sent", categoryId: ids.gift, rememberRecipient: true });
    expect(await remembered()).toBe(ids.gift);
  });

  it("a payback of a shared expense is not income", async () => {
    const { resolveGroupDecision } = await tools();
    const id = await add("income", 60, "2026-06-01");
    await resolveGroupDecision({ ids: [id], choice: "reimbursement" });
    expect((await stored(id)).isReimbursement).toBe(true);
    expect((await totals()).income).toBe(0);
  });
});

describe("cash withdrawals", () => {
  it("kept as cash move to one cash account, created once, and revert cleanly", async () => {
    const { resolveCashToWallet, revertInternalTransfer, db, s } = await tools();
    const first = await add("expense", 200, "2026-06-01", { description: "RETIRO CAJERO" });
    const second = await add("expense", 50, "2026-06-08", { description: "RETIRO CAJERO" });
    const { account } = await resolveCashToWallet({ id: first, defaultCashName: "Efectivo" });
    expect((await resolveCashToWallet({ id: second })).account).toBe(account);
    expect(await db.select().from(s.banks).where(eq(s.banks.cardType, "cash"))).toHaveLength(1);
    expect(await totals()).toEqual({ income: 0, spent: 0 });
    expect(await balance()).toBe(750);
    expect(await balance(account)).toBe(250);

    // What the cash buys is ordinary spending from the cash account.
    await add("expense", 30, "2026-06-09", { account, categoryId: ids.food, source: "manual" });
    expect(await totals()).toEqual({ income: 0, spent: 30 });
    expect(await balance(account)).toBe(220);

    // Reverting from the original, and from the generated other side.
    await revertInternalTransfer(first);
    const counterpart = (await stored(second)).transferPairId!;
    await revertInternalTransfer(counterpart);
    expect(await balance(account)).toBe(-30);
    expect(await balance()).toBe(750);
    expect(await totals()).toEqual({ income: 0, spent: 280 });
    expect(await stored(second)).toMatchObject({ transferPairId: null, isManualTransfer: false, transferType: null });
  });

  it("can only be kept in a cash account", async () => {
    const { resolveCashToWallet, db, s } = await tools();
    await db.insert(s.banks).values({ accountNumber: "CUSTOM-902", displayName: "Ahorros de ejemplo", cardType: "savings" });
    const id = await add("expense", 200, "2026-06-01");
    expect(await resolveCashToWallet({ id, account: "CUSTOM-902" })).toEqual({ error: "accountNotFound" });
  });

  it("given a category count as spending", async () => {
    const { resolveGroupDecision } = await tools();
    const id = await add("expense", 200, "2026-06-01", { description: "RETIRO CAJERO" });
    await resolveGroupDecision({ ids: [id], choice: "expense", categoryId: ids.food });
    expect(await totals()).toEqual({ income: 0, spent: 200 });
  });

  it("are recognised by the words banks use", async () => {
    const { isCashWithdrawalText } = await import("@/lib/money-choices");
    for (const text of ["RETIRO CAJERO", "Retiro en cajero", "RETIRO EN CORRESPONSAL", "Retiro de efectivo"]) expect(isCashWithdrawalText(text), text).toBe(true);
    expect(isCashWithdrawalText("COMPRA EN RETIROS DEL PARQUE")).toBe(false);
  });
});

describe("debts that were already there", () => {
  it("are exactly as before", async () => {
    const { db, s, getPersonalLoans, resolveMovement } = await tools();
    const [old] = await db.insert(s.debts).values({ name: "Préstamo de ejemplo", startingBalance: 1000, startMonth: "2026-06", startDate: "2026-06-01", balanceDate: "2026-06-01" }).returning();
    // A formal instalment keeps counting as spending, linked or not.
    await resolveMovement({ id: await add("expense", 100, "2026-06-03"), choice: "debt_repayment", debtId: old.id });
    expect((await getPersonalLoans()).debtFor(old)).toBe(old);
    expect((await totals()).spent).toBe(100);
    expect(old.fromMovements).toBe(false);
  });
});
