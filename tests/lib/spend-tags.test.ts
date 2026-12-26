import Database from "better-sqlite3";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";
import { ensureSpendTags } from "@/lib/spend-tags-sql";
import type { ParsedRow } from "@/lib/bank-parsers";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const FM = { defaultStartDay: 1, overrides: {}, weekendRollback: false };
const JUNE = { from: "2026-06-01", to: "2026-06-30" };
let serial = 0;

function makeRow(overrides: Partial<ParsedRow>): ParsedRow {
  return {
    date: "2026-06-15",
    name: "Shop Example",
    account: "ACC-1",
    counterAccount: "",
    code: "",
    direction: "expense",
    amount: 100,
    type: "",
    description: "Shop Example",
    hash: `st-${++serial}`,
    ...overrides,
  };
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
  const { spendTags, appSettings } = await import("@/db/schema");
  await db.delete(spendTags);
  await db.delete(appSettings);
});

describe("spend tags migration & seeding", () => {
  it("seeds a single generic Household tag once on a fresh schema and does not re-seed after deletion", () => {
    const sqlite = new Database(":memory:");
    sqlite.pragma("foreign_keys = ON");
    sqlite.exec(`
      CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE transactions (id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL);
      CREATE TABLE transaction_splits (id INTEGER PRIMARY KEY AUTOINCREMENT, transaction_id INTEGER NOT NULL);
      CREATE TABLE recurring_items (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL);
      INSERT INTO app_settings (key, value) VALUES ('category_names_locale', 'es');
    `);

    ensureSpendTags(sqlite);
    const seeded = sqlite.prepare(`SELECT id, name, position FROM spend_tags`).all() as Array<{ id: number; name: string; position: number }>;
    expect(seeded).toHaveLength(1);
    expect(seeded[0].name).toBe("Hogar");
    expect(seeded[0].position).toBe(0);

    // Deleting the seeded tag leaves it deleted across re-runs of ensureSpendTags.
    sqlite.prepare(`DELETE FROM spend_tags`).run();
    ensureSpendTags(sqlite);
    expect(sqlite.prepare(`SELECT COUNT(*) as c FROM spend_tags`).get()).toEqual({ c: 0 });
    sqlite.close();
  });

  it("prefers ARCA_DEFAULT_LOCALE over category_names_locale and falls back to en", () => {
    const prev = process.env.ARCA_DEFAULT_LOCALE;
    const makeDb = (storedLocale?: string) => {
      const sqlite = new Database(":memory:");
      sqlite.exec(`
        CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE transactions (id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL);
        CREATE TABLE transaction_splits (id INTEGER PRIMARY KEY AUTOINCREMENT, transaction_id INTEGER NOT NULL);
        CREATE TABLE recurring_items (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL);
      `);
      if (storedLocale) {
        sqlite.prepare(`INSERT INTO app_settings (key, value) VALUES ('category_names_locale', ?)`).run(storedLocale);
      }
      return sqlite;
    };
    try {
      process.env.ARCA_DEFAULT_LOCALE = "nl";
      const dbNl = makeDb("es");
      ensureSpendTags(dbNl);
      expect(dbNl.prepare(`SELECT name FROM spend_tags`).all()).toEqual([{ name: "Huishouden" }]);
      dbNl.close();

      delete process.env.ARCA_DEFAULT_LOCALE;
      const dbEn = makeDb("fr");
      ensureSpendTags(dbEn);
      expect(dbEn.prepare(`SELECT name FROM spend_tags`).all()).toEqual([{ name: "Household" }]);
      dbEn.close();
    } finally {
      if (prev === undefined) delete process.env.ARCA_DEFAULT_LOCALE;
      else process.env.ARCA_DEFAULT_LOCALE = prev;
    }
  });

  it("upgrades an existing DB without spend_tags or FK columns and preserves rows", () => {
    const sqlite = new Database(":memory:");
    sqlite.pragma("foreign_keys = ON");
    sqlite.exec(`
      CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE transactions (id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL, amount REAL NOT NULL);
      CREATE TABLE transaction_splits (id INTEGER PRIMARY KEY AUTOINCREMENT, transaction_id INTEGER NOT NULL, amount REAL NOT NULL);
      CREATE TABLE recurring_items (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL);
      INSERT INTO transactions (date, amount) VALUES ('2026-01-10', 42.5);
    `);

    ensureSpendTags(sqlite);
    // Running again is idempotent.
    ensureSpendTags(sqlite);

    const txCols = (sqlite.prepare(`PRAGMA table_info(transactions)`).all() as Array<{ name: string }>).map((c) => c.name);
    expect(txCols).toContain("spend_tag_id");
    expect(txCols).toContain("spend_tag_manual");
    expect(txCols).toContain("spend_tag_set_at");

    const splitCols = (sqlite.prepare(`PRAGMA table_info(transaction_splits)`).all() as Array<{ name: string }>).map((c) => c.name);
    expect(splitCols).toContain("spend_tag_id");

    const recCols = (sqlite.prepare(`PRAGMA table_info(recurring_items)`).all() as Array<{ name: string }>).map((c) => c.name);
    expect(recCols).toContain("spend_tag_id");

    const existing = sqlite.prepare(`SELECT date, amount, spend_tag_id, spend_tag_manual FROM transactions`).all();
    expect(existing).toEqual([{ date: "2026-01-10", amount: 42.5, spend_tag_id: null, spend_tag_manual: 0 }]);

    const tags = sqlite.prepare(`SELECT name FROM spend_tags`).all() as Array<{ name: string }>;
    expect(tags).toEqual([{ name: "Household" }]);
    sqlite.close();
  });
});

describe("spend tag deletion", () => {
  it("leaves transactions, splits and recurring items untagged without deleting them", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");

    const [tag] = await db.insert(s.spendTags).values({ name: "Person A", color: "#3b82f6", position: 0 }).returning();
    const [cat] = await db.insert(s.categories).values({ name: "Groceries", group: "", budgetType: "nodig" }).returning();
    const [rec] = await db.insert(s.recurringItems).values({ name: "Gym", type: "subscription", amount: 30, spendTagId: tag.id }).returning();
    const [tx] = await db.insert(s.transactions).values({
      date: "2026-06-05",
      direction: "expense",
      type: "variabel",
      amount: 100,
      description: "Split purchase",
      categoryId: cat.id,
      spendTagId: tag.id,
      spendTagManual: true,
    }).returning();
    await db.insert(s.transactionSplits).values([
      { transactionId: tx.id, amount: 60, categoryId: cat.id, spendTagId: tag.id, position: 0 },
      { transactionId: tx.id, amount: 40, categoryId: cat.id, spendTagId: null, position: 1 },
    ]);

    await db.delete(s.spendTags).where(eq(s.spendTags.id, tag.id));

    const [txAfter] = await db.select().from(s.transactions).where(eq(s.transactions.id, tx.id));
    expect(txAfter).toBeDefined();
    expect(txAfter.spendTagId).toBeNull();

    const splitsAfter = await db.select().from(s.transactionSplits).where(eq(s.transactionSplits.transactionId, tx.id));
    expect(splitsAfter).toHaveLength(2);
    expect(splitsAfter.every((sp) => sp.spendTagId === null)).toBe(true);

    const [recAfter] = await db.select().from(s.recurringItems).where(eq(s.recurringItems.id, rec.id));
    expect(recAfter.spendTagId).toBeNull();
  });
});

describe("per-tag totals match Insights Overview", () => {
  it("matches with splits, split overrides, inheritance, refunds, transfers, excluded rows and net shared-cost mode", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { getOverviewData } = await import("@/app/reports/load-overview");
    const { getPeopleData } = await import("@/app/reports/load-people");
    const { getMoneyTotals } = await import("@/lib/money-flow");

    const [household, personA, personB] = await db.insert(s.spendTags).values([
      { name: "Household", color: "#0d9488", position: 0 },
      { name: "Person A", color: "#3b82f6", position: 1 },
      { name: "Person B", color: "#db2777", position: 2 },
    ]).returning();

    const [food, health, salary] = await db.insert(s.categories).values([
      { name: "Food", group: "", budgetType: "nodig" },
      { name: "Health", group: "", budgetType: "nodig" },
      { name: "Salary", group: "income" },
    ]).returning();

    // Income (must never count in spending)
    await db.insert(s.transactions).values({
      date: "2026-06-01",
      direction: "income",
      type: "inkomen",
      amount: 3000,
      description: "Salary",
      categoryId: salary.id,
    });
    // Regular tagged expense (Household)
    await db.insert(s.transactions).values({
      date: "2026-06-02",
      direction: "expense",
      type: "variabel",
      amount: 200,
      description: "Supermarket",
      categoryId: food.id,
      spendTagId: household.id,
    });
    // Shared expense with expected reimbursement (tests gross & net modes)
    await db.insert(s.transactions).values({
      date: "2026-06-04",
      direction: "expense",
      type: "variabel",
      amount: 120,
      description: "Shared dinner",
      categoryId: food.id,
      spendTagId: personA.id,
      sharedWithCount: 2,
      expectedReimbursement: 60,
    });
    // Split purchase: parent tag Household, part 1 overrides to Person B, part 2 inherits Household
    const [splitTx] = await db.insert(s.transactions).values({
      date: "2026-06-05",
      direction: "expense",
      type: "variabel",
      amount: 100,
      description: "Pharmacy & groceries",
      categoryId: food.id,
      spendTagId: household.id,
    }).returning();
    await db.insert(s.transactionSplits).values([
      { transactionId: splitTx.id, amount: 35, categoryId: health.id, spendTagId: personB.id, position: 0 },
      { transactionId: splitTx.id, amount: 65, categoryId: food.id, spendTagId: null, position: 1 },
    ]);
    // Untagged expense
    await db.insert(s.transactions).values({
      date: "2026-06-08",
      direction: "expense",
      type: "variabel",
      amount: 50,
      description: "Corner shop",
      categoryId: food.id,
    });
    // Reimbursement received (must never count as spending)
    await db.insert(s.transactions).values({
      date: "2026-06-09",
      direction: "income",
      type: "inkomen",
      amount: 60,
      description: "Payback",
      isReimbursement: true,
    });
    // Internal transfer (must never count as spending)
    await db.insert(s.transactions).values({
      date: "2026-06-10",
      direction: "expense",
      type: "variabel",
      amount: 500,
      description: "Move to savings",
      isManualTransfer: true,
      spendTagId: personA.id,
    });
    // Excluded row (must never count as spending)
    await db.insert(s.transactions).values({
      date: "2026-06-11",
      direction: "expense",
      type: "variabel",
      amount: 80,
      description: "Excluded item",
      excludeFromReports: true,
      spendTagId: personB.id,
    });

    // Gross mode
    const overviewGross = await getOverviewData(JUNE.from, JUNE.to, FM);
    const peopleGross = await getPeopleData(JUNE.from, JUNE.to, FM, 6);
    const totalsGross = await getMoneyTotals(JUNE);

    expect(peopleGross.totalSpent).toBe(overviewGross.expense);
    expect(peopleGross.totalSpent).toBe(totalsGross.spent);
    expect(peopleGross.totalSpent).toBe(470);

    const byNameGross = Object.fromEntries(peopleGross.tags.map((t) => [t.name, t.spent]));
    expect(byNameGross).toEqual({
      Household: 265, // 200 + 65 inherited split
      "Person A": 120,
      "Person B": 35, // override split
    });
    expect(peopleGross.untagged.spent).toBe(50);
    expect(peopleGross.tags.reduce((s, t) => s + t.spent, 0) + peopleGross.untagged.spent).toBe(overviewGross.expense);
    expect(peopleGross.months.find((m) => m.month === "2026-06")?.total).toBe(overviewGross.expense);

    // Net shared-cost mode: shared dinner counts only 60 instead of 120.
    await db.insert(s.appSettings).values({ key: "shared_cost_mode", value: "net" });
    const overviewNet = await getOverviewData(JUNE.from, JUNE.to, FM);
    const peopleNet = await getPeopleData(JUNE.from, JUNE.to, FM, 6);
    expect(peopleNet.totalSpent).toBe(overviewNet.expense);
    expect(peopleNet.totalSpent).toBe(410);
    expect(peopleNet.tags.find((t) => t.name === "Person A")?.spent).toBe(60);
    expect(peopleNet.tags.reduce((s, t) => s + t.spent, 0) + peopleNet.untagged.spent).toBe(overviewNet.expense);
  });
});

describe("auto-tag precedence and never overwrite", () => {
  it("prefers recurring item tag over merchant's last manual tag, and respects manual sets and clears", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    const { autoTagSpendFor } = await import("@/lib/spend-tags");
    const { importParsedRows } = await import("@/lib/import-rows");

    const [household, personA, personB] = await db.insert(s.spendTags).values([
      { name: "Household", color: "#0d9488", position: 0 },
      { name: "Person A", color: "#3b82f6", position: 1 },
      { name: "Person B", color: "#db2777", position: 2 },
    ]).returning();

    const [merchant] = await db.insert(s.merchants).values({
      name: "Corner Cafe",
      normalizedKey: "cornercafe",
    }).returning();

    // User manually chose Person A for Corner Cafe.
    await db.insert(s.transactions).values({
      date: "2026-06-01",
      direction: "expense",
      type: "variabel",
      amount: 12,
      description: "Corner Cafe",
      merchantId: merchant.id,
      spendTagId: personA.id,
      spendTagManual: true,
      spendTagSetAt: "2026-06-01T10:00:00.000Z",
    });

    // User cleared a later transaction manually — must stick and NOT wipe merchant memory.
    const [clearedTx] = await db.insert(s.transactions).values({
      date: "2026-06-02",
      direction: "expense",
      type: "variabel",
      amount: 15,
      description: "Corner Cafe",
      merchantId: merchant.id,
      spendTagId: null,
      spendTagManual: true,
      spendTagSetAt: "2026-06-02T10:00:00.000Z",
    }).returning();

    // New unlinked expense at Corner Cafe gets Person A from merchant history.
    const [autoMerchantTx] = await db.insert(s.transactions).values({
      date: "2026-06-03",
      direction: "expense",
      type: "variabel",
      amount: 18,
      description: "Corner Cafe",
      merchantId: merchant.id,
    }).returning();

    // Recurring item with Household tag takes precedence over Corner Cafe's Person A history.
    const [rec] = await db.insert(s.recurringItems).values({
      name: "Cafe Plan",
      type: "subscription",
      amount: 50,
      matchPattern: "CAFE PLAN",
      spendTagId: household.id,
    }).returning();

    const [autoRecurringTx] = await db.insert(s.transactions).values({
      date: "2026-06-04",
      direction: "expense",
      type: "variabel",
      amount: 50,
      description: "CAFE PLAN",
      merchantId: merchant.id,
      recurringItemId: rec.id,
    }).returning();

    await autoTagSpendFor([clearedTx.id, autoMerchantTx.id, autoRecurringTx.id]);

    const getTag = async (id: number) =>
      (await db.select({ spendTagId: s.transactions.spendTagId, spendTagManual: s.transactions.spendTagManual }).from(s.transactions).where(eq(s.transactions.id, id)))[0];

    expect(await getTag(clearedTx.id)).toEqual({ spendTagId: null, spendTagManual: true });
    expect(await getTag(autoMerchantTx.id)).toEqual({ spendTagId: personA.id, spendTagManual: false });
    expect(await getTag(autoRecurringTx.id)).toEqual({ spendTagId: household.id, spendTagManual: false });

    // User explicitly chose Person B on a recurring-linked movement — never overwrite.
    const [manualOverrideTx] = await db.insert(s.transactions).values({
      date: "2026-06-05",
      direction: "expense",
      type: "variabel",
      amount: 50,
      description: "CAFE PLAN",
      merchantId: merchant.id,
      recurringItemId: rec.id,
      spendTagId: personB.id,
      spendTagManual: true,
      spendTagSetAt: "2026-06-05T10:00:00.000Z",
    }).returning();

    await autoTagSpendFor([manualOverrideTx.id]);
    expect(await getTag(manualOverrideTx.id)).toEqual({ spendTagId: personB.id, spendTagManual: true });

    // Import / ingest path (importParsedRows) also auto-tags: recurring still beats
    // merchant (household), while a plain Corner Cafe gets the user's latest manual
    // choice for that merchant (personB), and income is never tagged.
    await db.insert(s.banks).values({ accountNumber: "ACC-1", displayName: "Main", cardType: "debitcard" });
    const imported = await importParsedRows([
      makeRow({ date: "2026-06-10", name: "CAFE PLAN", description: "CAFE PLAN", amount: 50 }),
      makeRow({ date: "2026-06-11", name: "Corner Cafe", description: "Corner Cafe", amount: 14 }),
      makeRow({ date: "2026-06-12", name: "Corner Cafe", description: "Corner Cafe", direction: "income", amount: 14 }),
    ], { source: "bank", alert: true });

    expect(imported.imported).toBe(3);
    const [impRec, impMerch, impIncome] = imported.insertedIds;
    expect(await getTag(impRec)).toEqual({ spendTagId: household.id, spendTagManual: false });
    expect(await getTag(impMerch)).toEqual({ spendTagId: personB.id, spendTagManual: false });
    expect(await getTag(impIncome)).toEqual({ spendTagId: null, spendTagManual: false });
  });

  it("ignores non-expense rows in merchant memory and clears tag on own-money transfer reclassification", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    const { autoTagSpendFor } = await import("@/lib/spend-tags");
    const { ownMoneyPatch } = await import("@/lib/household");
    const { explainMatchedRows } = await import("@/lib/statement-own-money");

    const [personA, personB] = await db.insert(s.spendTags).values([
      { name: "Person A", color: "#3b82f6", position: 0 },
      { name: "Person B", color: "#db2777", position: 1 },
    ]).returning();
    const [merchant] = await db.insert(s.merchants).values({ name: "Transfer Bank", normalizedKey: "transferbank" }).returning();

    // Real expense sets merchant memory to Person A.
    await db.insert(s.transactions).values({
      date: "2026-06-01",
      direction: "expense",
      type: "variabel",
      amount: 20,
      description: "Transfer Bank",
      merchantId: merchant.id,
      spendTagId: personA.id,
      spendTagManual: true,
      spendTagSetAt: "2026-06-01T10:00:00.000Z",
    });
    // Later manual tags on income, reimbursement and transfer must NOT override merchant memory.
    await db.insert(s.transactions).values([
      { date: "2026-06-02", direction: "income", type: "inkomen", amount: 20, description: "Transfer Bank", merchantId: merchant.id, spendTagId: personB.id, spendTagManual: true, spendTagSetAt: "2026-06-02T10:00:00.000Z" },
      { date: "2026-06-03", direction: "expense", type: "variabel", amount: 20, description: "Transfer Bank", merchantId: merchant.id, isReimbursement: true, spendTagId: personB.id, spendTagManual: true, spendTagSetAt: "2026-06-03T10:00:00.000Z" },
      { date: "2026-06-04", direction: "expense", type: "variabel", amount: 20, description: "Transfer Bank", merchantId: merchant.id, isManualTransfer: true, spendTagId: personB.id, spendTagManual: true, spendTagSetAt: "2026-06-04T10:00:00.000Z" },
    ]);

    const [candidate] = await db.insert(s.transactions).values({
      date: "2026-06-05",
      direction: "expense",
      type: "variabel",
      amount: 25,
      description: "Transfer Bank",
      merchantId: merchant.id,
    }).returning();

    await autoTagSpendFor([candidate.id]);
    const [tagged] = await db.select({ spendTagId: s.transactions.spendTagId }).from(s.transactions).where(eq(s.transactions.id, candidate.id));
    expect(tagged.spendTagId).toBe(personA.id);

    // ownMoneyPatch explicitly clears spendTagId.
    expect(ownMoneyPatch("credit_card_payment")).toMatchObject({ isManualTransfer: true, spendTagId: null });

    // explainMatchedRows clears spend_tag_id when statement turns an alert row into a transfer.
    await db.insert(s.banks).values({ accountNumber: "TC-1", displayName: "Card Example", cardType: "creditcard" });
    const [alertRow] = await db.insert(s.transactions).values({
      date: "2026-06-10",
      direction: "expense",
      type: "variabel",
      amount: 300,
      description: "Operacion en sucursal",
      source: "bank",
      account: "TC-1",
      spendTagId: personA.id,
    }).returning();
    await explainMatchedRows({
      accountNumber: "TC-1",
      matchMap: new Map([[0, alertRow.id]]),
      hashToId: new Map(),
      rowsMeta: [
        {
          kind: "advance",
          notes: null,
          parsed: makeRow({ date: "2026-06-10", name: "AVANCE SUCURSAL VIRTUAL", description: "AVANCE SUCURSAL VIRTUAL", amount: 300, account: "TC-1" }),
        },
      ],
    } as never);
    const [reloaded] = await db
      .select({ isManualTransfer: s.transactions.isManualTransfer, spendTagId: s.transactions.spendTagId })
      .from(s.transactions)
      .where(eq(s.transactions.id, alertRow.id));
    expect(reloaded.isManualTransfer).toBe(true);
    expect(reloaded.spendTagId).toBeNull();
  });
});

describe("combined for + category filter and grouped bar geometry", () => {
  it("matches the same split part when filtering by for and category together", async () => {
    const { matchesForAndCategory } = await import("@/lib/spend-tag-shared");

    const splitRow = {
      direction: "expense",
      isReimbursement: false,
      isInternalTransfer: false,
      categoryId: null,
      spendTagId: 1, // parent tag: Household
      splits: [
        { categoryId: 10, spendTagId: 2 }, // Food for Person A
        { categoryId: 20, spendTagId: null }, // Health inheriting Household (1)
      ],
    };

    // Person A (2) + Health (20) must NOT match because they live on different split parts.
    expect(matchesForAndCategory(splitRow, { forTagIds: new Set([2]), wantsUntaggedFor: false, categoryNone: false, categoryIds: new Set([20]) })).toBe(false);
    // Person A (2) + Food (10) matches part 0.
    expect(matchesForAndCategory(splitRow, { forTagIds: new Set([2]), wantsUntaggedFor: false, categoryNone: false, categoryIds: new Set([10]) })).toBe(true);
    // Household (1, inherited) + Health (20) matches part 1.
    expect(matchesForAndCategory(splitRow, { forTagIds: new Set([1]), wantsUntaggedFor: false, categoryNone: false, categoryIds: new Set([20]) })).toBe(true);
    // Reimbursements never match a `for` filter.
    expect(
      matchesForAndCategory(
        { direction: "expense", isReimbursement: true, isInternalTransfer: false, categoryId: 10, spendTagId: 2, splits: [] },
        { forTagIds: new Set([2]), wantsUntaggedFor: false, categoryNone: false, categoryIds: null },
      ),
    ).toBe(false);
    // Uncategorized split part with matching tag matches `category=none`.
    expect(
      matchesForAndCategory(
        { direction: "expense", isReimbursement: false, isInternalTransfer: false, categoryId: null, spendTagId: 1, splits: [{ categoryId: null, spendTagId: 2 }, { categoryId: 10, spendTagId: 1 }] },
        { forTagIds: new Set([2]), wantsUntaggedFor: false, categoryNone: true, categoryIds: null },
      ),
    ).toBe(true);
  });

  it("sizes grouped 12-month bars on a 360px phone without overlap", async () => {
    const { computeGroupedBarMetrics } = await import("@/lib/spend-tag-shared");

    // 360px viewport - 32px gutters - 40px card padding = 288px container width.
    for (let seriesCount = 1; seriesCount <= 6; seriesCount++) {
      const m = computeGroupedBarMetrics({
        containerWidth: 288,
        padLeft: 40,
        padRight: 8,
        monthCount: 12,
        seriesCount,
      });
      expect(m.barWidth).toBeGreaterThanOrEqual(5);
      expect(m.groupWidth).toBeLessThanOrEqual(m.col);
      // Verify bars within a month and across neighboring months never overlap.
      const cx = (i: number) => 40 + (i + 0.5) * m.col;
      for (let s = 0; s < seriesCount - 1; s++) {
        const right = cx(0) - m.groupWidth / 2 + s * (m.barWidth + m.gap) + m.barWidth;
        const nextLeft = cx(0) - m.groupWidth / 2 + (s + 1) * (m.barWidth + m.gap);
        expect(nextLeft - right).toBeGreaterThanOrEqual(m.gap - 1e-9);
      }
      const lastBarRight = cx(0) - m.groupWidth / 2 + (seriesCount - 1) * (m.barWidth + m.gap) + m.barWidth;
      const nextMonthFirstLeft = cx(1) - m.groupWidth / 2;
      expect(nextMonthFirstLeft - lastBarRight).toBeGreaterThanOrEqual(6 - 1e-9);
    }
  });
});
