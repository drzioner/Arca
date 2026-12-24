// The payslip income against a real, throwaway database (tests/setup.ts): a salary
// payslip registers the income — the movement for the net amount, Salary category,
// salary recurring item, salary account, funds month — or LINKS the money already
// recorded (same net amount within the window), never duplicating it. A payslip that
// only linked a movement never deletes it; one that created it can. Figures hand-computed.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrateTestDb, removeTestDb, clearFixtures } from "../helpers/test-db";

beforeAll(async () => {
  migrateTestDb();
  await clearFixtures();
});

afterAll(() => removeTestDb());

import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { appSettings, banks, categories, payslipFiles, recurringItems, transactions, users } from "@/db/schema";
import { normalizePayslipInput, savePayslip, deletePayslip, listPayslipsForUser, type SaveResult } from "@/lib/payslip-store";
import { findExistingIncomeForPayslip, registerPayslipIncome, removePayslipCreatedIncome, syncPayslipCreatedIncome } from "@/lib/payslip-income";

const NET = 3_574_000;

/** A successful save always carries the row's id; a narrow helper keeps the tests flat. */
function savedId(result: SaveResult): number {
  if ("id" in result) return result.id;
  throw new Error("the save conflicted, the test did not expect it");
}

async function makeUser(name: string): Promise<number> {
  const [row] = await db
    .insert(users)
    .values({ email: `${name.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.com`, name, passwordHash: "x" })
    .returning({ id: users.id });
  return row.id;
}

async function seedSalaryContext() {
  // Idempotent: the categories' (name, group) is unique across the whole throwaway DB.
  let [category] = await db.select({ id: categories.id }).from(categories).where(eq(categories.name, "Salario"));
  if (!category) {
    [category] = await db.insert(categories).values({ name: "Salario", group: "income", configKey: "Salary" }).returning({ id: categories.id });
  }
  let [item] = await db.select({ id: recurringItems.id }).from(recurringItems).where(eq(recurringItems.name, "Sueldo mensual"));
  if (!item) {
    [item] = await db.insert(recurringItems).values({ name: "Sueldo mensual", type: "income", categoryId: category.id, active: true, paused: false, dismissed: false }).returning({ id: recurringItems.id });
  }
  await db.insert(banks).values({ accountNumber: "01234567890", displayName: "Bancolombia" }).onConflictDoNothing();
  return { categoryId: category.id, itemId: item.id, account: "01234567890" };
}

function inputFor(periodFrom: string | null, periodTo: string | null, net = NET) {
  return normalizePayslipInput({
    employer: "Industrias del Valle S.A.S.",
    periodFrom,
    periodTo,
    totalEarned: 4_900_000,
    totalDeducted: Math.round((4_900_000 - net) * 100) / 100,
    netPaid: net,
    source: "pdf",
    fileName: "desprendible.pdf",
    documentType: "salary",
    payDate: null,
    lines: [{ name: "Sueldo", quantity: 30, unitValue: 150_000, earned: 4_500_000, deducted: null }],
  })!;
}

async function setFundingSince(value: string | null) {
  if (value == null) {
    await db.delete(appSettings).where(eq(appSettings.key, "income_funding_since"));
  } else {
    await db.insert(appSettings).values({ key: "income_funding_since", value }).onConflictDoUpdate({ target: appSettings.key, set: { value } });
  }
}

async function countTransactions(): Promise<number> {
  const [row] = await db.select({ n: sql<number>`count(*)` }).from(transactions);
  return Number(row.n);
}

describe("registerPayslipIncome — link the money already recorded", () => {
  it("links an income of the same net amount inside the window, and never duplicates it", async () => {
    const { categoryId, itemId } = await seedSalaryContext();
    const userId = await makeUser("Linker");
    // The bank alert got there first: the salary of December, paid on 5 January.
    const [alert] = await db
      .insert(transactions)
      .values({ date: "2027-01-05", direction: "income", type: "inkomen", amount: NET, description: "ABONO NOMINA", categoryId, recurringItemId: itemId, source: "bank" })
      .returning({ id: transactions.id });

    const payslip = await savePayslip(userId, inputFor("2026-12-01", "2026-12-31"), { replace: false });
    const result = await registerPayslipIncome({ payslipId: savedId(payslip), netPaid: NET, periodTo: "2026-12-31", payDate: "2026-12-31", employer: "Industrias del Valle S.A.S." });
    expect(result).toMatchObject({ linked: true, transactionId: alert.id });

    // No second movement, and the payslip points at the alert's one.
    expect(await countTransactions()).toBe(1);
    const rows = (await listPayslipsForUser(userId)).filter((row) => row.ownerId === userId);
    expect(rows[0].incomeTransactionId).toBe(alert.id);
    expect(rows[0].incomeCreated).toBe(false);
  });

  it("never links a movement another payslip already owns", async () => {
    const userId = await makeUser("Second");
    const [alert] = await db
      .insert(transactions)
      .values({ date: "2027-01-05", direction: "income", type: "inkomen", amount: NET, description: "ABONO NOMINA", source: "bank" })
      .returning({ id: transactions.id });

    const first = await savePayslip(userId, inputFor("2026-12-01", "2026-12-31"), { replace: false });
    await registerPayslipIncome({ payslipId: savedId(first), netPaid: NET, periodTo: "2026-12-31", payDate: "2026-12-31", employer: null });
    expect(await findExistingIncomeForPayslip(NET, "2026-12-31")).toBe(null); // taken

    // A different document of another period (a second employer's salary) creates its own movement.
    const other = await savePayslip(userId, inputFor("2026-12-16", "2027-01-15", 1_200_000), { replace: false });
    const result = await registerPayslipIncome({ payslipId: savedId(other), netPaid: 1_200_000, periodTo: "2027-01-15", payDate: "2027-01-15", employer: "Otra S.A.S." });
    expect(result).toMatchObject({ linked: false });
    const [created] = await db.select({ amount: transactions.amount }).from(transactions).where(eq(transactions.id, (result as { transactionId: number }).transactionId));
    expect(created.amount).toBe(1_200_000);
    expect((result as { transactionId: number }).transactionId).not.toBe(alert.id);
  });

  it("answers nothing when the amount differs or the payslip has no period", async () => {
    await makeUser("Windows");
    expect(await findExistingIncomeForPayslip(NET, null)).toBe(null);
    expect(await findExistingIncomeForPayslip(9_999_999, "2026-12-31")).toBe(null);
  });
});

describe("registerPayslipIncome — create the salary income", () => {
  it("creates the movement with the salary context and the funds month, once", async () => {
    const { categoryId, itemId, account } = await seedSalaryContext();
    // A fixed setting so the funds month is deterministic (the migration stores today's).
    await setFundingSince("2026-01-01");
    const userId = await makeUser("Creator");
    // A previous salary deposit tells the app which account the salary lands on.
    await db
      .insert(transactions)
      .values({ date: "2026-11-30", direction: "income", type: "inkomen", amount: 3_500_000, description: "ABONO NOMINA", categoryId, recurringItemId: itemId, account, source: "bank" });
    const payslip = await savePayslip(userId, inputFor("2026-12-01", "2026-12-31"), { replace: false });

    const result = await registerPayslipIncome({ payslipId: savedId(payslip), netPaid: NET, periodTo: "2026-12-31", payDate: "2026-12-31", employer: "Industrias del Valle S.A.S." });
    expect(result).toMatchObject({ linked: false });
    const transactionId = (result as { transactionId: number }).transactionId;

    const [movement] = await db.select().from(transactions).where(eq(transactions.id, transactionId));
    expect(movement.direction).toBe("income");
    expect(movement.type).toBe("inkomen");
    expect(movement.amount).toBe(NET);
    expect(movement.description).toBe("Nómina Industrias del Valle S.A.S.");
    expect(movement.categoryId).toBe(categoryId);
    expect(movement.recurringItemId).toBe(itemId);
    expect(movement.account).toBe(account);
    // The salary paid on the 31st funds the next month (the app's funds-month rule).
    expect(movement.fundsMonth).toBe("2027-01");
    expect(movement.fundsMonthManual).toBe(false);

    const rows = (await listPayslipsForUser(userId)).filter((row) => row.ownerId === userId);
    expect(rows[0].incomeTransactionId).toBe(transactionId);
    expect(rows[0].incomeCreated).toBe(true);

    // Calling again (the route does not, but the invariant holds): no second movement.
    const before = await countTransactions();
    await registerPayslipIncome({ payslipId: savedId(payslip), netPaid: NET, periodTo: "2026-12-31", payDate: "2026-12-31", employer: "Industrias del Valle S.A.S." });
    expect(await countTransactions()).toBe(before);
  });

  it("rejects an account the household does not have", async () => {
    const userId = await makeUser("Accounts");
    const payslip = await savePayslip(userId, inputFor("2026-12-01", "2026-12-31"), { replace: false });
    const result = await registerPayslipIncome({ payslipId: savedId(payslip), netPaid: NET, periodTo: "2026-12-31", payDate: "2026-12-31", employer: null, account: "no-existe" });
    expect(result).toEqual({ error: "unknownAccount" });
  });

  it("never applies the automatic funds month to a period older than income_funding_since", async () => {
    await setFundingSince("2027-01-01");
    const userId = await makeUser("Since");
    const payslip = await savePayslip(userId, inputFor("2026-11-01", "2026-11-30"), { replace: false });
    const result = await registerPayslipIncome({ payslipId: savedId(payslip), netPaid: NET, periodTo: "2026-11-30", payDate: "2026-11-30", employer: null });
    const [movement] = await db.select({ fundsMonth: transactions.fundsMonth }).from(transactions).where(eq(transactions.id, (result as { transactionId: number }).transactionId));
    // The row is created when the user asks (the screen's opt-in), but the automatic
    // funds-month rule never applies to it: history never moves.
    expect(movement.fundsMonth).toBe(null);
    await setFundingSince("2026-01-01");
  });
});

describe("edit and delete of a payslip with income", () => {
  it("moves the created movement's figures with an edit, and never touches a linked one", async () => {
    const userId = await makeUser("Editor");
    // Linked: an alert recorded the money already.
    const [alert] = await db
      .insert(transactions)
      .values({ date: "2027-01-05", direction: "income", type: "inkomen", amount: NET, description: "ABONO NOMINA", source: "bank" })
      .returning({ id: transactions.id });
    const linked = await savePayslip(userId, inputFor("2026-12-01", "2026-12-31"), { replace: false });
    await registerPayslipIncome({ payslipId: savedId(linked), netPaid: NET, periodTo: "2026-12-31", payDate: "2026-12-31", employer: null });

    // An edit of a linked payslip does not change the owner's own movement.
    await syncPayslipCreatedIncome(savedId(linked), 9_999_999, "2027-01-09");
    const [afterLink] = await db.select({ amount: transactions.amount, date: transactions.date }).from(transactions).where(eq(transactions.id, alert.id));
    expect(afterLink.amount).toBe(NET);
    expect(afterLink.date).toBe("2027-01-05");

    // Created: the figures follow the payslip.
    const other = await makeUser("Editor2");
    const created = await savePayslip(other, inputFor("2026-12-01", "2026-12-31"), { replace: false });
    await registerPayslipIncome({ payslipId: savedId(created), netPaid: NET, periodTo: "2026-12-31", payDate: "2026-12-31", employer: null });
    await syncPayslipCreatedIncome(savedId(created), 3_600_000, "2027-01-08");
    const [linkedId] = (await listPayslipsForUser(other)).filter((row) => row.ownerId === other);
    const [afterEdit] = await db
      .select({ amount: transactions.amount, date: transactions.date, fundsMonth: transactions.fundsMonth })
      .from(transactions)
      .where(eq(transactions.id, linkedId.incomeTransactionId!));
    expect(afterEdit.amount).toBe(3_600_000);
    expect(afterEdit.date).toBe("2027-01-08");
    // The 8th is outside the last-5-days window: it funds its own month again.
    expect(afterEdit.fundsMonth).toBe(null);
  });

  it("deletes the movement it created when asked, never one it only linked, and the files with it", async () => {
    const userId = await makeUser("Deleter");
    const [alert] = await db
      .insert(transactions)
      .values({ date: "2027-01-05", direction: "income", type: "inkomen", amount: NET, description: "ABONO NOMINA", source: "bank" })
      .returning({ id: transactions.id });
    const linked = await savePayslip(userId, inputFor("2026-12-01", "2026-12-31"), { replace: false });
    await registerPayslipIncome({ payslipId: savedId(linked), netPaid: NET, periodTo: "2026-12-31", payDate: "2026-12-31", employer: null });

    // A linked payslip is deleted; the movement stays.
    await deletePayslip(userId, savedId(linked), { removeTransaction: true });
    expect(await countTransactions()).toBeGreaterThanOrEqual(1);
    const [stillThere] = await db.select({ id: transactions.id }).from(transactions).where(eq(transactions.id, alert.id));
    expect(stillThere.id).toBe(alert.id);

    // A created payslip with a file: both go, and the file row goes with the cascade.
    // A different net amount, so the alert above (freed by the linked payslip's
    // deletion) can never be matched: this one must truly create its own movement.
    const other = await makeUser("Deleter2");
    const owned = await savePayslip(other, inputFor("2026-12-01", "2026-12-31", 2_500_000), { replace: false });
    const result = await registerPayslipIncome({ payslipId: savedId(owned), netPaid: 2_500_000, periodTo: "2026-12-31", payDate: "2026-12-31", employer: null });
    expect(result).toMatchObject({ linked: false });
    const createdId = (result as { transactionId: number }).transactionId;
    await db.insert(payslipFiles).values({ payslipId: savedId(owned), filename: "test-file.pdf", originalName: "desprendible.pdf", mimeType: "application/pdf", size: 10 });

    expect(await deletePayslip(other, savedId(owned), { removeTransaction: true })).toBe(true);
    const [gone] = await db.select({ id: transactions.id }).from(transactions).where(eq(transactions.id, createdId));
    expect(gone).toBeUndefined();
    const [noFile] = await db.select({ id: payslipFiles.id }).from(payslipFiles).where(eq(payslipFiles.payslipId, savedId(owned)));
    expect(noFile).toBeUndefined();
  });

  it("removes only the created movement through the store's own helper", async () => {
    const userId = await makeUser("Remover");
    const [alert] = await db
      .insert(transactions)
      .values({ date: "2027-01-05", direction: "income", type: "inkomen", amount: NET, description: "ABONO NOMINA", source: "bank" })
      .returning({ id: transactions.id });
    const linked = await savePayslip(userId, inputFor("2026-12-01", "2026-12-31"), { replace: false });
    await registerPayslipIncome({ payslipId: savedId(linked), netPaid: NET, periodTo: "2026-12-31", payDate: "2026-12-31", employer: null });
    expect(await removePayslipCreatedIncome(savedId(linked))).toBe(null); // only linked: nothing to remove
    const [stillThere] = await db.select({ id: transactions.id }).from(transactions).where(eq(transactions.id, alert.id));
    expect(stillThere.id).toBe(alert.id);
  });
});
