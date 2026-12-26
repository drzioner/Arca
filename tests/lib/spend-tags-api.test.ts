import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import type Database from "better-sqlite3";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth", () => ({
  requireAuth: async () => null,
  getCurrentUser: async () => ({ id: 1, isAdmin: true, onboardingComplete: true }),
}));
vi.mock("@/lib/notifications", () => ({ scheduleNotificationChecks: () => {} }));
vi.mock("next-intl/server", () => ({
  getLocale: async () => "en",
  getTranslations: async () => (key: string) => key,
}));

const FM = { defaultStartDay: 1, overrides: {}, weekendRollback: false };

function jsonReq(url: string, method: string, body: unknown) {
  return new NextRequest(url, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeAll(() => {
  migrateTestDb();
});

afterAll(() => {
  removeTestDb();
});

beforeEach(async () => {
  await clearFixtures();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const sqlite = (db as unknown as { $client: Database.Database }).$client;
  sqlite.prepare("DELETE FROM month_closures").run();
  await db.delete(s.spendTags);
  await db.delete(s.appSettings);
});

describe("DELETE /api/spend-tags with closed month splits", () => {
  it("succeeds and clears the tag on a split in a closed month, and maps month_closed to 409", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { DELETE } = await import("@/app/api/spend-tags/route");
    const { ensureMonthLock } = await import("@/lib/month-lock-sql");
    const sqlite = (db as unknown as { $client: Database.Database }).$client;

    const [tag] = await db.insert(s.spendTags).values({ name: "Person A", color: "#3b82f6", position: 0 }).returning();
    const [cat] = await db.insert(s.categories).values({ name: "Food", group: "", budgetType: "nodig" }).returning();
    const [tx] = await db.insert(s.transactions).values({
      date: "2026-06-10",
      direction: "expense",
      type: "variabel",
      amount: 100,
      description: "Split purchase",
      categoryId: cat.id,
      spendTagId: tag.id,
    }).returning();
    const [split] = await db.insert(s.transactionSplits).values({
      transactionId: tx.id,
      amount: 100,
      categoryId: cat.id,
      spendTagId: tag.id,
      position: 0,
    }).returning();

    await db.insert(s.monthClosures).values({
      month: "2026-06",
      periodFrom: "2026-06-01",
      periodTo: "2026-06-30",
    });

    // Simulate an old unconditional trigger to confirm DELETE handles month_closed as 409.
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
    const blocked = await DELETE(jsonReq("http://localhost/api/spend-tags", "DELETE", { id: tag.id }));
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toEqual({ error: "month_closed" });

    // Restore current trigger: DELETE succeeds and leaves split untagged.
    ensureMonthLock(sqlite);
    const ok = await DELETE(jsonReq("http://localhost/api/spend-tags", "DELETE", { id: tag.id }));
    expect(ok.status).toBe(200);
    const [splitAfter] = await db.select().from(s.transactionSplits).where(eq(s.transactionSplits.id, split.id));
    expect(splitAfter.spendTagId).toBeNull();
  });
});

describe("transactions API spend tag enforcement", () => {
  it("allows tagging only real expenses on POST, single PATCH, bulk PATCH and splits, while always allowing clearing", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { PATCH, POST } = await import("@/app/api/transactions/route");

    const [tag] = await db.insert(s.spendTags).values({ name: "Person A", color: "#3b82f6", position: 0 }).returning();
    const [cat] = await db.insert(s.categories).values({ name: "Food", group: "", budgetType: "nodig" }).returning();
    const [expense, income, reimbursement, transfer] = await db.insert(s.transactions).values([
      { date: "2026-06-01", direction: "expense", type: "variabel", amount: 50, description: "Shop", categoryId: cat.id },
      { date: "2026-06-02", direction: "income", type: "inkomen", amount: 1000, description: "Salary", categoryId: cat.id },
      { date: "2026-06-03", direction: "expense", type: "variabel", amount: 20, description: "Refunded", isReimbursement: true, categoryId: cat.id },
      { date: "2026-06-04", direction: "expense", type: "variabel", amount: 200, description: "Own transfer", isManualTransfer: true, spendTagId: tag.id },
    ]).returning();

    // POST rejects tagging income, reimbursement and manual transfer.
    expect((await POST(jsonReq("http://localhost/api/transactions", "POST", {
      date: "2026-06-05", description: "Bonus", amount: 500, direction: "income", type: "inkomen", spendTagId: tag.id,
    }))).status).toBe(400);
    expect((await POST(jsonReq("http://localhost/api/transactions", "POST", {
      date: "2026-06-05", description: "Payback", amount: 30, direction: "expense", type: "variabel", isReimbursement: true, spendTagId: tag.id,
    }))).status).toBe(400);
    expect((await POST(jsonReq("http://localhost/api/transactions", "POST", {
      date: "2026-06-05", description: "Move", amount: 100, direction: "expense", type: "variabel", isManualTransfer: true, spendTagId: tag.id,
    }))).status).toBe(400);

    // Single PATCH rejects tagging non-expenses.
    for (const nonExpense of [income, reimbursement, transfer]) {
      expect((await PATCH(jsonReq("http://localhost/api/transactions", "PATCH", {
        id: nonExpense.id, spendTagId: tag.id,
      }))).status).toBe(400);
    }

    // Clearing is always allowed (even on a transfer that had a stale tag).
    expect((await PATCH(jsonReq("http://localhost/api/transactions", "PATCH", {
      id: transfer.id, spendTagId: null,
    }))).status).toBe(200);
    const [clearedTransfer] = await db.select().from(s.transactions).where(eq(s.transactions.id, transfer.id));
    expect(clearedTransfer.spendTagId).toBeNull();

    // Bulk PATCH rejects when any row is not a real expense, and allows expenses.
    expect((await PATCH(jsonReq("http://localhost/api/transactions", "PATCH", {
      ids: [expense.id, income.id], spendTagId: tag.id,
    }))).status).toBe(400);
    expect((await PATCH(jsonReq("http://localhost/api/transactions", "PATCH", {
      ids: [expense.id], spendTagId: tag.id,
    }))).status).toBe(200);

    // Turning a tagged expense into a transfer clears its tag.
    expect((await PATCH(jsonReq("http://localhost/api/transactions", "PATCH", {
      id: expense.id, isManualTransfer: true,
    }))).status).toBe(200);
    const [nowTransfer] = await db.select().from(s.transactions).where(eq(s.transactions.id, expense.id));
    expect(nowTransfer.spendTagId).toBeNull();

    // Splits reject tagging on income.
    expect((await PATCH(jsonReq("http://localhost/api/transactions", "PATCH", {
      id: income.id,
      splits: [
        { amount: 500, categoryId: cat.id, spendTagId: tag.id },
        { amount: 500, categoryId: cat.id, spendTagId: null },
      ],
    }))).status).toBe(400);
  });
});

describe("Home, Forecast, recurring transactions and recordBillPayment", () => {
  it("selects spend tag fields on Home, Forecast and /api/recurring/transactions, and applies tag in recordBillPayment", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { getHomeData } = await import("@/app/_home/load-home");
    const { loadForecast } = await import("@/app/forecast/load-forecast");
    const { GET: getRecurringTransactions } = await import("@/app/api/recurring/transactions/route");
    const { recordBillPayment } = await import("@/lib/record-bill-payment");
    const { todayStr, shiftDate } = await import("@/lib/date-range");

    const today = todayStr();
    const tomorrow = shiftDate(today, 1);

    const [tag] = await db.insert(s.spendTags).values({ name: "Person B", color: "#db2777", position: 0 }).returning();
    const [cat] = await db.insert(s.categories).values({ name: "Bills", group: "", budgetType: "schulden" }).returning();
    const [rec] = await db.insert(s.recurringItems).values({
      name: "Internet",
      type: "bill",
      amount: 60,
      frequency: "monthly",
      dueDay: 15,
      categoryId: cat.id,
      spendTagId: tag.id,
      active: true,
    }).returning();
    await db.insert(s.transactions).values({
      date: tomorrow,
      direction: "expense",
      type: "variabel",
      amount: 60,
      description: "Internet",
      categoryId: cat.id,
      recurringItemId: rec.id,
      spendTagId: tag.id,
      spendTagManual: true,
    });

    const home = await getHomeData(today, tomorrow, FM);
    expect(home.recent[0]).toMatchObject({
      spendTagId: tag.id,
      spendTagManual: true,
      spendTagName: "Person B",
      spendTagColor: "#db2777",
    });

    const forecast = await loadForecast(today.slice(0, 7));
    expect(forecast.comingUp.transactions.find((t) => t.recurringItemId === rec.id)).toMatchObject({
      spendTagId: tag.id,
      spendTagManual: true,
      spendTagName: "Person B",
      spendTagColor: "#db2777",
    });

    const recRes = await getRecurringTransactions(new NextRequest(`http://localhost/api/recurring/transactions?itemId=${rec.id}`));
    expect(recRes.status).toBe(200);
    const recRows = await recRes.json();
    expect(recRows[0]).toMatchObject({
      spendTagId: tag.id,
      spendTagManual: true,
      spendTagName: "Person B",
      spendTagColor: "#db2777",
    });

    // recordBillPayment applies the recurring item's spendTagId.
    const month = "2026-06";
    const [unrecordedRec] = await db.insert(s.recurringItems).values({
      name: "Water",
      type: "bill",
      amount: 45,
      frequency: "monthly",
      dueDay: 20,
      categoryId: cat.id,
      spendTagId: tag.id,
      active: true,
    }).returning();
    await db.insert(s.billPayments).values({ recurringItemId: unrecordedRec.id, month, amount: 45 });

    const recorded = await recordBillPayment(unrecordedRec.id, month);
    expect(recorded).not.toBeNull();
    const [recordedTx] = await db.select().from(s.transactions).where(eq(s.transactions.id, recorded!.transactionId));
    expect(recordedTx.spendTagId).toBe(tag.id);
    expect(recordedTx.spendTagManual).toBe(false);
  });
});
