// The salary link on saving a payslip against a throwaway database: the salary account
// and salary evidence decide which recorded deposit is the same money, reimbursements
// and transfers never link, two equal candidates ask the user instead of picking one,
// and near/out-of-window matches follow the docs/payslips.md window. Hand-computed data.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { migrateTestDb, removeTestDb, clearFixtures } from "../helpers/test-db";

beforeAll(() => migrateTestDb());
afterAll(() => removeTestDb());

import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { appSettings, banks, categories, recurringItems, transactions, users } from "@/db/schema";
import { normalizePayslipInput, savePayslip, listPayslipsForUser } from "@/lib/payslip-store";
import { registerPayslipIncome } from "@/lib/payslip-income";

const NET = 5_000_000;
const ACCOUNT_A = "0000000000A";
const ACCOUNT_B = "0000000000B";

interface Fixture {
  userId: number;
  payslipId: number;
  salaryCategoryId: number;
  otherIncomeCategoryId: number;
  salaryItemId: number;
}

async function seedAccount(name = "Acc A", accountNumber = ACCOUNT_A) {
  await db.insert(banks).values({ accountNumber, displayName: name }).onConflictDoNothing();
}

async function seedBase(name = "Ana"): Promise<Fixture> {
  const [salary] = await db
    .insert(categories)
    .values({ name: "Salario", group: "income", configKey: "Salary" })
    .returning({ id: categories.id });
  const [other] = await db
    .insert(categories)
    .values({ name: "Otros ingresos", group: "income" })
    .returning({ id: categories.id });
  const [item] = await db
    .insert(recurringItems)
    .values({ name: "Sueldo mensual", type: "income", amount: NET, frequency: "monthly", active: true, paused: false, dismissed: false, categoryId: salary.id })
    .returning({ id: recurringItems.id });
  await seedAccount("Acc A", ACCOUNT_A);
  await seedAccount("Acc B", ACCOUNT_B);
  await db.insert(appSettings).values({ key: "income_funding_since", value: "2026-01-01" }).onConflictDoUpdate({ target: appSettings.key, set: { value: "2026-01-01" } });
  const [user] = await db
    .insert(users)
    .values({ email: `${name.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.test`, name, passwordHash: "x" })
    .returning({ id: users.id });
  const payslip = await savePayslip(
    user.id,
    normalizePayslipInput({
      employer: "Empresa Ejemplo S.A.S.",
      periodFrom: "2026-12-01",
      periodTo: "2026-12-31",
      totalEarned: NET,
      totalDeducted: 0,
      netPaid: NET,
      documentType: "salary",
      payDate: null,
      source: "manual",
      fileName: null,
      lines: [{ name: "Sueldo", quantity: null, unitValue: null, earned: NET, deducted: null }],
    })!,
    { replace: false },
  );
  if (!("id" in payslip)) throw new Error("the payslip conflicted");
  return { userId: user.id, payslipId: payslip.id, salaryCategoryId: salary.id, otherIncomeCategoryId: other.id, salaryItemId: item.id };
}

async function addIncome(t: Fixture, overrides: Partial<typeof transactions.$inferInsert> = {}) {
  const [row] = await db
    .insert(transactions)
    .values({
      date: "2026-12-31",
      direction: "income",
      type: "inkomen",
      amount: NET,
      description: "ABONO NOMINA",
      categoryId: t.salaryCategoryId,
      recurringItemId: t.salaryItemId,
      account: ACCOUNT_A,
      source: "bank",
      ...overrides,
    })
    .returning({ id: transactions.id });
  return row.id;
}

async function countTransactions(): Promise<number> {
  const [row] = await db.select({ n: sql<number>`count(*)` }).from(transactions);
  return Number(row.n);
}

async function linkedTransactionId(payslipId: number): Promise<number | null> {
  const [row] = await db.select({ id: transactions.id }).from(transactions).where(eq(transactions.id, sql`(SELECT income_transaction_id FROM payslips WHERE id = ${payslipId})`));
  return row?.id ?? null;
}

beforeEach(async () => {
  await clearFixtures();
});

afterEach(async () => {
  // clearFixtures in the next test; nothing else to release here.
});

describe("salary account and evidence", () => {
  it("links each household member to the deposit on their chosen salary account, never the other's", async () => {
    const a = await seedBase("Ana");
    // B's equal deposit comes first, so an unordered matcher would pick it for Ana.
    const bDeposit = await addIncome(a, { account: ACCOUNT_B, description: "NOMINA B" });
    const aDeposit = await addIncome(a, { account: ACCOUNT_A, description: "NOMINA A" });
    const resultA = await registerPayslipIncome({
      payslipId: a.payslipId,
      netPaid: NET,
      periodTo: "2026-12-31",
      payDate: "2026-12-31",
      employer: null,
      account: ACCOUNT_A,
    });
    expect(resultA).toMatchObject({ linked: true, transactionId: aDeposit });
    expect(await countTransactions()).toBe(2);

    // The second member's payslip links their own deposit too: no third movement.
    const [userB] = await db
      .insert(users)
      .values({ email: `bruno-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.test`, name: "Bruno", passwordHash: "x" })
      .returning({ id: users.id });
    const bPayslip = await savePayslip(
      userB.id,
      normalizePayslipInput({
        employer: "Otra Empresa S.A.S.",
        periodFrom: "2026-12-01",
        periodTo: "2026-12-31",
        totalEarned: NET,
        totalDeducted: 0,
        netPaid: NET,
        documentType: "salary",
        payDate: null,
        source: "manual",
        fileName: null,
        lines: [{ name: "Sueldo", quantity: null, unitValue: null, earned: NET, deducted: null }],
      })!,
      { replace: false },
    );
    if (!("id" in bPayslip)) throw new Error("unexpected conflict");
    const resultB = await registerPayslipIncome({
      payslipId: bPayslip.id,
      netPaid: NET,
      periodTo: "2026-12-31",
      payDate: "2026-12-31",
      employer: null,
      account: ACCOUNT_B,
    });
    expect(resultB).toMatchObject({ linked: true, transactionId: bDeposit });
    expect(await countTransactions()).toBe(2);
  });

  it.each([
    ["a reimbursement", { isReimbursement: true }],
    ["a manual transfer", { isManualTransfer: true }],
  ])("never links %s, even with salary evidence and the account", async (_name, flags) => {
    const t = await seedBase();
    await addIncome(t, flags);
    const result = await registerPayslipIncome({
      payslipId: t.payslipId,
      netPaid: NET,
      periodTo: "2026-12-31",
      payDate: "2026-12-31",
      employer: null,
      account: ACCOUNT_A,
    });
    expect(result).toMatchObject({ linked: false });
    expect(await countTransactions()).toBe(2);
  });

  it("never links an income with no salary evidence", async () => {
    const t = await seedBase();
    const other = await addIncome(t, { categoryId: t.otherIncomeCategoryId, recurringItemId: null, description: "ABONO TARJETA" });
    const result = await registerPayslipIncome({
      payslipId: t.payslipId,
      netPaid: NET,
      periodTo: "2026-12-31",
      payDate: "2026-12-31",
      employer: null,
      account: ACCOUNT_A,
    });
    expect(result).toMatchObject({ linked: false });
    expect((result as { transactionId: number }).transactionId).not.toBe(other);
    expect(await countTransactions()).toBe(2);
  });

  it("links by salary description alone when category and recurring item are absent", async () => {
    const t = await seedBase();
    const deposit = await addIncome(t, { categoryId: null, recurringItemId: null, description: "ABONO NOMINA DICIEMBRE" });
    const result = await registerPayslipIncome({
      payslipId: t.payslipId,
      netPaid: NET,
      periodTo: "2026-12-31",
      payDate: "2026-12-31",
      employer: null,
      account: ACCOUNT_A,
    });
    expect(result).toMatchObject({ linked: true, transactionId: deposit });
  });

  it("respects an explicit no-account instead of falling back to the salary context", async () => {
    const t = await seedBase();
    // A previous salary deposit on account A establishes the household's default context.
    await addIncome(t, { amount: 4_000_000, date: "2026-11-30" });
    const result = await registerPayslipIncome({
      payslipId: t.payslipId,
      netPaid: NET,
      periodTo: "2026-12-31",
      payDate: "2026-12-31",
      employer: null,
      account: null,
    });
    expect(result).toMatchObject({ linked: false });
    const [created] = await db.select({ account: transactions.account }).from(transactions).where(eq(transactions.id, (result as { transactionId: number }).transactionId));
    expect(created.account).toBe(null);
  });
});

describe("window, tolerance and ambiguous candidates", () => {
  it("links a deposit from the last 10 days of the period and tolerates 1 currency unit", async () => {
    const t = await seedBase();
    const deposit = await addIncome(t, { date: "2026-12-21", amount: NET + 1 });
    const result = await registerPayslipIncome({
      payslipId: t.payslipId,
      netPaid: NET,
      periodTo: "2026-12-31",
      payDate: "2026-12-31",
      employer: null,
      account: ACCOUNT_A,
    });
    expect(result).toMatchObject({ linked: true, transactionId: deposit });
  });

  it("does not link a deposit earlier than 10 days before the period end", async () => {
    const t = await seedBase();
    await addIncome(t, { date: "2026-12-20" });
    const result = await registerPayslipIncome({
      payslipId: t.payslipId,
      netPaid: NET,
      periodTo: "2026-12-31",
      payDate: "2026-12-31",
      employer: null,
      account: ACCOUNT_A,
    });
    expect(result).toMatchObject({ linked: false });
    expect(await countTransactions()).toBe(2);
  });

  it("asks instead of choosing when two exact deposits fit", async () => {
    const t = await seedBase();
    const first = await addIncome(t, { date: "2026-12-30" });
    const second = await addIncome(t, { date: "2026-12-31" });
    const result = await registerPayslipIncome({
      payslipId: t.payslipId,
      netPaid: NET,
      periodTo: "2026-12-31",
      payDate: "2026-12-31",
      employer: null,
      account: ACCOUNT_A,
    });
    expect(result).toMatchObject({ error: "ambiguous" });
    if ("candidates" in result) expect(result.candidates.map((c) => c.id).sort()).toEqual([first, second].sort());
    expect(await countTransactions()).toBe(2);
    expect(await linkedTransactionId(t.payslipId)).toBe(null);
  });

  it("offers a near match for confirmation and links only when confirmed", async () => {
    const t = await seedBase();
    // 0.86 % below the payslip's net: outside 1 unit, inside 1 %.
    const rounded = await addIncome(t, { date: "2026-12-23", amount: NET - 43_000 });
    const pending = await registerPayslipIncome({
      payslipId: t.payslipId,
      netPaid: NET,
      periodTo: "2026-12-31",
      payDate: "2026-12-31",
      employer: null,
      account: ACCOUNT_A,
    });
    expect(pending).toMatchObject({ error: "ambiguous", candidates: [{ id: rounded, strength: "near" }] });
    expect(await countTransactions()).toBe(1);
    expect(await linkedTransactionId(t.payslipId)).toBe(null);

    const linked = await registerPayslipIncome({
      payslipId: t.payslipId,
      netPaid: NET,
      periodTo: "2026-12-31",
      payDate: "2026-12-31",
      employer: null,
      account: ACCOUNT_A,
      linkTransactionId: rounded,
    });
    expect(linked).toMatchObject({ linked: true, transactionId: rounded });
    expect(await countTransactions()).toBe(1);
    const [row] = (await listPayslipsForUser(t.userId)).filter((entry) => entry.ownerId === t.userId);
    expect(row).toMatchObject({ incomeTransactionId: rounded, incomeCreated: false });
  });

  it("lets the owner confirm a new movement instead of a listed near match", async () => {
    const t = await seedBase();
    await addIncome(t, { date: "2026-12-23", amount: NET - 43_000 });
    const result = await registerPayslipIncome({
      payslipId: t.payslipId,
      netPaid: NET,
      periodTo: "2026-12-31",
      payDate: "2026-12-31",
      employer: null,
      account: ACCOUNT_A,
      createNewIncome: true,
    });
    expect(result).toMatchObject({ linked: false });
    expect(await countTransactions()).toBe(2);
  });
});

describe("invalid net and concurrency", () => {
  it.each([0, -100, null])("never creates income for a net of %s", async (net) => {
    const t = await seedBase();
    const result = await registerPayslipIncome({
      payslipId: t.payslipId,
      netPaid: net as number,
      periodTo: "2026-12-31",
      payDate: "2026-12-31",
      employer: null,
      account: ACCOUNT_A,
    });
    expect(result).toEqual({ error: "invalidNet" });
    expect(await countTransactions()).toBe(0);
  });

  it("registers the income atomically when two requests arrive at once", async () => {
    const t = await seedBase();
    const input = {
      payslipId: t.payslipId,
      netPaid: NET,
      periodTo: "2026-12-31",
      payDate: "2026-12-31",
      employer: "Empresa Ejemplo S.A.S.",
      account: ACCOUNT_A,
    };
    const [first, second] = await Promise.all([registerPayslipIncome(input), registerPayslipIncome(input)]);
    expect(await countTransactions()).toBe(1);
    expect(first).toMatchObject({ linked: false });
    expect(second).toMatchObject({ linked: false, transactionId: (first as { transactionId: number }).transactionId });
  });
});
