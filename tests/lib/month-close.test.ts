// Month close, the database lock, checklist and reconciliation against a throwaway
// database. Dates are pinned so the unpaired-leg window and financial months are stable.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import type Database from "better-sqlite3";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 11, 31, 12));

let db: typeof import("@/db").db;
let s: typeof import("@/db/schema");
let monthClose: typeof import("@/lib/month-close");
let lock: typeof import("@/lib/month-lock");

let sqlite: Database.Database;

async function reset() {
  sqlite.prepare("DELETE FROM month_closures").run();
  await clearFixtures();
  sqlite.prepare("DELETE FROM payslip_lines").run();
  sqlite.prepare("DELETE FROM payslips").run();
  sqlite.prepare("DELETE FROM account_reconciliations").run();
  sqlite.prepare("DELETE FROM activity_log").run();
  sqlite.prepare("DELETE FROM users").run();
}

async function addUser(email = "ana@example.test") {
  const [user] = await db.insert(s.users).values({ email, name: "Ana Ejemplo", passwordHash: "x" }).returning();
  return user;
}

async function addCategory(name: string, group = "", budgetType: string | null = "nodig") {
  const [row] = await db.insert(s.categories).values({ name, group, budgetType }).returning();
  return row;
}

async function addBank(accountNumber: string, extra: Partial<typeof s.banks.$inferInsert> = {}) {
  const [row] = await db.insert(s.banks).values({ accountNumber, displayName: accountNumber, ...extra }).returning();
  return row;
}

async function addTransaction(extra: Partial<typeof s.transactions.$inferInsert>) {
  const [row] = await db
    .insert(s.transactions)
    .values({
      date: "2026-11-15",
      direction: "expense",
      type: "variabel",
      amount: 100,
      description: "Movimiento de ejemplo",
      source: "manual",
      ...extra,
    })
    .returning();
  return row;
}

beforeAll(async () => {
  migrateTestDb();
  const database = await import("@/db");
  db = database.db;
  sqlite = (db as unknown as { $client: Database.Database }).$client;
  s = await import("@/db/schema");
  monthClose = await import("@/lib/month-close");
  lock = await import("@/lib/month-lock");
});

afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});

beforeEach(reset);

describe("the closed-month lock triggers", () => {
  it("blocks inserts and deletes inside the closed range, allows derived updates, and locks splits", async () => {
    const user = await addUser();
    await addBank("A1");
    await addBank("A2");
    const cat1 = await addCategory("Casa");
    const cat2 = await addCategory("Ocio", "", "willen");
    const closedRow = await addTransaction({ date: "2026-11-15", account: "A1", categoryId: cat1.id });
    const openRow = await addTransaction({ date: "2026-12-05", account: "A1", categoryId: cat1.id });
    const closedSplit = await db
      .insert(s.transactionSplits)
      .values({ transactionId: closedRow.id, amount: 40, categoryId: cat1.id, position: 0 })
      .returning()
      .then((r) => r[0]);
    const openSplit = await db
      .insert(s.transactionSplits)
      .values({ transactionId: openRow.id, amount: 40, categoryId: cat1.id, position: 0 })
      .returning()
      .then((r) => r[0]);

    const closed = await monthClose.closeMonth("2026-11", user.id);
    expect(closed.ok).toBe(true);

    // INSERT: a movement dated inside is refused; outside is fine.
    await expect(addTransaction({ date: "2026-11-20" })).rejects.toThrow(/month_closed/);
    await expect(addTransaction({ date: "2026-12-10" })).resolves.toMatchObject({ id: expect.any(Number) });

    // DELETE: inside refused, outside allowed.
    await expect(db.delete(s.transactions).where(eq(s.transactions.id, closedRow.id))).rejects.toThrow(/month_closed/);
    await expect(db.delete(s.transactions).where(eq(s.transactions.id, openRow.id))).resolves.toBeDefined();

    // Protected changes on a closed row.
    for (const patch of [
      { date: "2026-11-16" },
      { amount: 999 },
      { direction: "income" },
      { account: "A2" },
      { categoryId: cat2.id },
    ]) {
      await expect(db.update(s.transactions).set(patch).where(eq(s.transactions.id, closedRow.id))).rejects.toThrow(/month_closed/);
    }
    // Moving an open row into the closed range is blocked too.
    const openAgain = await addTransaction({ date: "2026-12-12" });
    await expect(db.update(s.transactions).set({ date: "2026-12-14" }).where(eq(s.transactions.id, openAgain.id))).resolves.toBeDefined();
    await expect(db.update(s.transactions).set({ date: "2026-11-14" }).where(eq(s.transactions.id, openAgain.id))).rejects.toThrow(/month_closed/);

    // Automatic/derived fields stay writable, also when the same protected values are sent.
    const [merchant] = await db.insert(s.merchants).values({ name: "Tienda", normalizedKey: "tienda" }).returning();
    const [recurring] = await db.insert(s.recurringItems).values({ name: "Luz", type: "bill" }).returning();
    await expect(
      db
        .update(s.transactions)
        .set({
          notes: "nota nueva",
          merchantId: merchant.id,
          recurringItemId: recurring.id,
          date: "2026-11-15",
          amount: 100,
          direction: "expense",
          account: "A1",
          categoryId: cat1.id,
        })
        .where(eq(s.transactions.id, closedRow.id)),
    ).resolves.toBeDefined();
    const [stored] = await db.select().from(s.transactions).where(eq(s.transactions.id, closedRow.id));
    expect(stored).toMatchObject({ notes: "nota nueva", merchantId: merchant.id, recurringItemId: recurring.id });

    // Splits of a locked transaction: insert, delete and financial updates are refused,
    // while non-financial tag updates (and deleting a tag via ON DELETE SET NULL) succeed.
    await expect(db.insert(s.transactionSplits).values({ transactionId: closedRow.id, amount: 10, categoryId: cat1.id, position: 1 })).rejects.toThrow(/month_closed/);
    await expect(db.update(s.transactionSplits).set({ amount: 50 }).where(eq(s.transactionSplits.id, closedSplit.id))).rejects.toThrow(/month_closed/);
    await expect(db.update(s.transactionSplits).set({ categoryId: cat2.id }).where(eq(s.transactionSplits.id, closedSplit.id))).rejects.toThrow(/month_closed/);
    await expect(db.update(s.transactionSplits).set({ transactionId: openRow.id }).where(eq(s.transactionSplits.id, closedSplit.id))).rejects.toThrow(/month_closed/);
    await expect(db.delete(s.transactionSplits).where(eq(s.transactionSplits.id, closedSplit.id))).rejects.toThrow(/month_closed/);
    const [tag] = await db.insert(s.spendTags).values({ name: "Person A", color: "#3b82f6", position: 0 }).returning();
    await expect(db.update(s.transactionSplits).set({ spendTagId: tag.id }).where(eq(s.transactionSplits.id, closedSplit.id))).resolves.toBeDefined();
    await expect(db.delete(s.spendTags).where(eq(s.spendTags.id, tag.id))).resolves.toBeDefined();
    const [reloadedClosedSplit] = await db.select().from(s.transactionSplits).where(eq(s.transactionSplits.id, closedSplit.id));
    expect(reloadedClosedSplit.spendTagId).toBeNull();
    // Splits of an open transaction still work.
    await expect(db.update(s.transactionSplits).set({ amount: 45 }).where(eq(s.transactionSplits.id, openSplit.id))).resolves.toBeDefined();
    await expect(db.delete(s.transactionSplits).where(eq(s.transactionSplits.id, openSplit.id))).resolves.toBeDefined();
  });

  it("replaces an old unconditional split update trigger when ensureMonthLock runs", async () => {
    const user = await addUser();
    const cat = await addCategory("Casa");
    const closedRow = await addTransaction({ date: "2026-11-15", categoryId: cat.id });
    const [split] = await db
      .insert(s.transactionSplits)
      .values({ transactionId: closedRow.id, amount: 40, categoryId: cat.id, position: 0 })
      .returning();
    const [tag] = await db.insert(s.spendTags).values({ name: "Person B", color: "#db2777", position: 0 }).returning();
    await monthClose.closeMonth("2026-11", user.id);

    // Simulate an older DB carrying the unconditional split UPDATE trigger.
    sqlite.exec(`
      DROP TRIGGER IF EXISTS transaction_splits_month_closed_update;
      CREATE TRIGGER transaction_splits_month_closed_update
      BEFORE UPDATE ON transaction_splits
      WHEN EXISTS (
        SELECT 1 FROM transactions t
          JOIN month_closures c ON t.date >= c.period_from AND t.date <= c.period_to
         WHERE t.id = OLD.transaction_id OR t.id = NEW.transaction_id
      )
      BEGIN
        SELECT RAISE(ABORT, 'month_closed');
      END;
    `);
    await expect(db.update(s.transactionSplits).set({ spendTagId: tag.id }).where(eq(s.transactionSplits.id, split.id))).rejects.toThrow(/month_closed/);

    const { ensureMonthLock } = await import("@/lib/month-lock-sql");
    ensureMonthLock(sqlite);

    await expect(db.update(s.transactionSplits).set({ spendTagId: tag.id }).where(eq(s.transactionSplits.id, split.id))).resolves.toBeDefined();
    await expect(db.update(s.transactionSplits).set({ amount: 55 }).where(eq(s.transactionSplits.id, split.id))).rejects.toThrow(/month_closed/);
  });

  it("uses the financial month's real dates (start day other than 1)", async () => {
    const user = await addUser();
    await db.insert(s.appSettings).values({ key: "month_start_day", value: "25" });
    await addBank("A1");
    const closedRow = await addTransaction({ date: "2026-12-24" });
    const openNext = await addTransaction({ date: "2026-12-25" });

    const closed = await monthClose.closeMonth("2026-11", user.id);
    expect(closed.ok).toBe(true);
    if (!closed.ok) return;
    expect(closed.closure.from).toBe("2026-11-25");
    expect(closed.closure.to).toBe("2026-12-24");

    await expect(addTransaction({ date: "2026-12-24" })).rejects.toThrow(/month_closed/);
    await expect(addTransaction({ date: "2026-12-25" })).resolves.toBeDefined();
    await expect(addTransaction({ date: "2026-11-24" })).resolves.toBeDefined();
    await expect(addTransaction({ date: "2026-11-25" })).rejects.toThrow(/month_closed/);
    await expect(db.update(s.transactions).set({ amount: 12 }).where(eq(s.transactions.id, closedRow.id))).rejects.toThrow(/month_closed/);
    await expect(db.update(s.transactions).set({ date: "2026-12-24" }).where(eq(s.transactions.id, openNext.id))).rejects.toThrow(/month_closed/);
  });
});

describe("close, snapshot and reopen", () => {
  it("stores who/when and the totals snapshot, reports a later divergence, and switches locked writes off on reopen", async () => {
    const user = await addUser();
    await addBank("A1", { startingBalance: 1000, startingDate: "2026-11-01", startingIncludesDay: true });
    const spend = await addCategory("Gastos");
    const income = await addCategory("Salarios", "income", null);
    await addTransaction({ date: "2026-11-10", amount: 200, direction: "expense", account: "A1", categoryId: spend.id });
    await addTransaction({ date: "2026-11-12", amount: 500, direction: "income", type: "inkomen", account: "A1", categoryId: income.id });
    const lockedRow = await addTransaction({ date: "2026-11-13", amount: 25, account: "A1", categoryId: spend.id });

    const result = await monthClose.closeMonth("2026-11", user.id);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.alreadyClosed).toBe(false);
    expect(result.closure.closedBy).toBe(user.id);
    expect(result.closure.closedAt).toBeTruthy();
    expect(result.closure.snapshot).toMatchObject({ income: 500, expense: 225 });
    expect(result.closure.snapshot?.accounts).toEqual([expect.objectContaining({ id: expect.any(Number), balance: 1275 })]);

    // Closing again is idempotent and keeps the snapshot.
    const again = await monthClose.closeMonth("2026-11", user.id);
    expect(again).toMatchObject({ ok: true, alreadyClosed: true });

    // Live totals diverge when a category's kind changes and when a starting balance changes.
    await db.update(s.categories).set({ group: "savings" }).where(eq(s.categories.id, spend.id));
    await db.update(s.banks).set({ startingBalance: 1100 }).where(eq(s.banks.accountNumber, "A1"));
    const data = await monthClose.getMonthClosePageData("2026-11", user.id);
    expect(data.comparison?.differs).toBe(true);
    expect(data.comparison?.expense.differs).toBe(true);
    expect(data.comparison?.accounts.some((a) => a.state === "changed" && a.differs)).toBe(true);

    const reopened = await monthClose.reopenMonth("2026-11", user.id);
    expect(reopened).toEqual({ ok: true, month: "2026-11" });
    await expect(monthClose.reopenMonth("2026-11", user.id)).resolves.toEqual({ ok: false, error: "not_closed" });
    const log = await db.select().from(s.activityLog).where(eq(s.activityLog.kind, "monthReopened"));
    expect(log).toHaveLength(1);
    expect(log[0].params).toContain("2026-11");
    expect(log[0].userId).toBe(user.id);
    await expect(db.update(s.transactions).set({ amount: 30 }).where(eq(s.transactions.id, lockedRow.id))).resolves.toBeDefined();
  });
});

describe("closing an unfinished month", () => {
  it("refuses to close when period_end >= today, keeps reconciliation available, and lets the next day close", async () => {
    const user = await addUser();
    const savings = await addBank("A1", { displayName: "Ahorros", startingBalance: 1000, startingDate: "2026-12-01", startingIncludesDay: true });

    // Today is 2026-12-31 (fake clock): December's period_to is today, so it has not ended.
    const blocked = await monthClose.closeMonth("2026-12", user.id);
    expect(blocked).toEqual({ ok: false, error: "month_not_ended", closesFrom: "2027-01-01" });
    expect(await db.select().from(s.monthClosures)).toHaveLength(0);

    // Reconciliation of the same month still works.
    const preview = await monthClose.previewReconciliation(savings.id, "2026-12-31", 1000);
    expect(preview).toMatchObject({ appBalance: 1000, difference: 0 });
    const saved = await monthClose.saveReconciliation({ bankId: savings.id, date: "2026-12-31", bankBalance: 1000, userId: user.id });
    expect(saved.ok).toBe(true);

    // On the next day the month has ended and can be closed.
    try {
      vi.setSystemTime(new Date(2027, 0, 1, 12));
      const closed = await monthClose.closeMonth("2026-12", user.id);
      expect(closed).toMatchObject({ ok: true, alreadyClosed: false });
    } finally {
      vi.setSystemTime(new Date(2026, 11, 31, 12));
    }
  });
});

describe("the month checklist", () => {
  it("counts each pending item and keeps the payslip item private per user", async () => {
    const user = await addUser("ana@example.test");
    const other = await addUser("bea@example.test");
    await addBank("A1", { displayName: "Ahorros" });
    await addBank("TC1", { displayName: "Visa", cardType: "creditcard" });
    const spend = await addCategory("Gastos");
    const income = await addCategory("Salarios", "income", null);

    // One uncategorised movement in the month.
    await addTransaction({ date: "2026-11-08", categoryId: null });
    // A bill marked paid with no movement.
    const [bill] = await db
      .insert(s.recurringItems)
      .values({ name: "Internet", type: "bill", amount: 80, frequency: "monthly", dueDay: 10, startDate: "2026-01-10", active: true })
      .returning();
    await db.insert(s.billPayments).values({ recurringItemId: bill.id, month: "2026-11", amount: 80 });
    // Expected income that did not arrive.
    await db
      .insert(s.recurringItems)
      .values({ name: "Salario", type: "income", amount: 3000, frequency: "monthly", dueDay: 5, startDate: "2026-01-05", matchPattern: "NOMINA", categoryId: income.id, active: true });
    // An imported own-money leg without its counterpart, old enough for the pair window.
    await addTransaction({
      date: "2026-11-09",
      description: "PAGO TARJETA",
      source: "csv_import",
      isManualTransfer: true,
      manuallyCategorized: true,
      account: "A1",
      categoryId: null,
    });

    const beforePayslips = await monthClose.getMonthChecklist("2026-11", user.id);
    expect(beforePayslips.items.map((i) => i.id)).not.toContain("payslip");
    expect(Object.fromEntries(beforePayslips.items.map((i) => [i.id, i.count]))).toMatchObject({
      needsReview: 1,
      unrecordedBills: 1,
      expectedIncome: 1,
      unpairedTransfers: 1,
    });
    expect(beforePayslips.openItems).toHaveLength(4);
    for (const item of beforePayslips.items) expect(item.href).toBeTruthy();

    // A payslip for another user does not make the item appear for this user.
    await db.insert(s.payslips).values({
      userId: other.id,
      periodFrom: "2026-11-01",
      periodTo: "2026-11-30",
      documentType: "salary",
      netPaid: 3000,
      source: "manual",
    });
    expect((await monthClose.getMonthChecklist("2026-11", user.id)).items.map((i) => i.id)).not.toContain("payslip");
    expect((await monthClose.getMonthChecklist("2026-11", other.id)).items.find((i) => i.id === "payslip")?.count).toBe(0);

    // This user now has a payslip from another period: the month is missing one.
    await db.insert(s.payslips).values({
      userId: user.id,
      periodFrom: "2026-10-01",
      periodTo: "2026-10-31",
      documentType: "salary",
      netPaid: 3000,
      source: "manual",
    });
    const missing = await monthClose.getMonthChecklist("2026-11", user.id);
    expect(missing.items.find((i) => i.id === "payslip")?.count).toBe(1);

    await db.insert(s.payslips).values({
      userId: user.id,
      periodFrom: "2026-11-01",
      periodTo: "2026-11-30",
      documentType: "salary",
      netPaid: 3000,
      source: "manual",
    });
    const present = await monthClose.getMonthChecklist("2026-11", user.id);
    expect(present.items.find((i) => i.id === "payslip")?.count).toBe(0);

    // Closing is allowed while items remain open.
    const closed = await monthClose.closeMonth("2026-11", user.id);
    expect(closed.ok).toBe(true);
    await expect(db.insert(s.transactions).values({ date: "2026-11-20", direction: "expense", type: "variabel", amount: 1, description: "x" })).rejects.toThrow(/month_closed/);
    expect(spend.id).toBeGreaterThan(0);
    expect((await lock.listClosedRanges()).map((r) => r.month)).toEqual(["2026-11"]);
    expect(await lock.isDateMonthClosed("2026-11-15")).toBe(true);
    expect(await lock.isDateMonthClosed("2026-12-15")).toBe(false);
  });
});

describe("reconciliation", () => {
  it("compares against getBalanceOn, converts a credit card's owed figure, and lists movements since the previous one", async () => {
    const user = await addUser();
    const savings = await addBank("A1", { displayName: "Ahorros", holderUserId: user.id, startingBalance: 1000, startingDate: "2026-11-01", startingIncludesDay: true });
    const card = await addBank("TC1", { displayName: "Visa", cardType: "creditcard", startingBalance: -500, startingDate: "2026-11-01", startingIncludesDay: true });
    const spend = await addCategory("Gastos");

    await addTransaction({ date: "2026-11-05", amount: 100, account: "A1", categoryId: spend.id, description: "Compra uno" });
    await addTransaction({ date: "2026-11-06", amount: 50, account: "TC1", categoryId: spend.id, description: "Compra tarjeta" });

    const preview = await monthClose.previewReconciliation(savings.id, "2026-11-20", 950);
    expect(preview).toMatchObject({ bankBalance: 950, appBalance: 900, difference: 50, movementCount: 1 });
    if ("error" in preview) throw new Error(preview.error);
    expect(preview.movements.map((m) => m.name)).toEqual(["Compra uno"]);

    const first = await monthClose.saveReconciliation({ bankId: savings.id, date: "2026-11-20", bankBalance: 950, userId: user.id });
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error(first.error);
    expect(first.reconciliation).toMatchObject({ bankId: savings.id, date: "2026-11-20", bankBalance: 950, appBalance: 900, userId: user.id });
    expect(first.reconciliation.difference).toBe(50);

    // Difference zero: no movement list needed.
    const zero = await monthClose.previewReconciliation(savings.id, "2026-11-20", 900);
    expect(zero).toMatchObject({ appBalance: 900, difference: 0, movements: [], movementCount: 0 });

    // Credit card: entered as what is owed, stored negative.
    const cardPreview = await monthClose.previewReconciliation(card.id, "2026-11-20", 600);
    expect(cardPreview).toMatchObject({ bankBalance: -600, appBalance: -550, difference: -50 });
    const cardSaved = await monthClose.saveReconciliation({ bankId: card.id, date: "2026-11-20", bankBalance: 600, userId: user.id });
    expect(cardSaved.ok).toBe(true);
    if (cardSaved.ok) expect(cardSaved.reconciliation).toMatchObject({ bankBalance: -600, appBalance: -550, difference: -50 });
    await expect(monthClose.saveReconciliation({ bankId: card.id, date: "2026-11-20", bankBalance: -10, userId: user.id })).resolves.toEqual({ ok: false, error: "invalid_balance" });

    // A later reconciliation lists only the movements after the previous one.
    await addTransaction({ date: "2026-11-22", amount: 50, account: "A1", categoryId: spend.id, description: "Compra dos" });
    const second = await monthClose.saveReconciliation({ bankId: savings.id, date: "2026-11-25", bankBalance: 900, userId: user.id });
    expect(second.ok).toBe(true);
    if (!second.ok) throw new Error(second.error);
    expect(second.reconciliation.appBalance).toBe(850);
    expect(second.reconciliation.difference).toBe(50);
    expect(second.reconciliation.movements.map((m) => m.name)).toEqual(["Compra dos"]);

    // Saving never creates an adjustment movement or changes a starting balance.
    const rows = await db.select().from(s.transactions);
    expect(rows).toHaveLength(3);
    const [bankAfter] = await db.select().from(s.banks).where(eq(s.banks.id, savings.id));
    expect(bankAfter.startingBalance).toBe(1000);
    const history = await monthClose.listReconciliations(savings.id);
    expect(history.map((r) => r.date)).toEqual(["2026-11-25", "2026-11-20"]);
    expect(history[1].difference).toBe(50);

    // The page data carries the latest saved reconciliation and the live snapshot.
    const page = await monthClose.getMonthClosePageData("2026-11", user.id);
    const account = page.accounts.find((a) => a.bank.id === savings.id);
    expect(account?.reconciliations[0].date).toBe("2026-11-25");
    expect(account?.holderName).toBe("Ana Ejemplo");
    expect(page.accounts.some((a) => a.bank.id === card.id && a.reconciliations[0].bankBalance === -600)).toBe(true);
    expect(page.accounts.find((a) => a.bank.id === card.id)?.holderName).toBeNull();
    const remaining = await db
      .select({ n: sql<number>`count(*)` })
      .from(s.transactions)
      .where(and(eq(s.transactions.account, "A1"), eq(s.transactions.source, "manual_counterpart")));
    expect(Number(remaining[0].n)).toBe(0);
  });
});
