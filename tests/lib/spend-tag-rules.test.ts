import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asc, eq } from "drizzle-orm";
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

const jsonReq = (path: string, method: string, body: unknown) =>
  new NextRequest(`http://localhost${path}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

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
  await db.delete(s.spendTags);
});

/** Home (the default), Person A and Person B, two shops and one category. */
async function fixtures() {
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const { setDefaultSpendTagId } = await import("@/lib/spend-tags");
  const [home, personA, personB] = await db
    .insert(s.spendTags)
    .values([{ name: "Home", position: 0 }, { name: "Person A", position: 1 }, { name: "Person B", position: 2 }])
    .returning();
  const [food] = await db.insert(s.categories).values({ name: "Food", group: "", budgetType: "nodig" }).returning();
  const [shop, gym] = await db.insert(s.merchants).values([{ name: "Corner Shop", normalizedKey: "corner shop" }, { name: "Gym", normalizedKey: "gym" }]).returning();
  await setDefaultSpendTagId(home.id);
  let day = 0;
  const expense = async (values: Partial<typeof s.transactions.$inferInsert> = {}) => {
    day += 1;
    const [row] = await db
      .insert(s.transactions)
      .values({ date: `2026-06-${String(day).padStart(2, "0")}`, direction: "expense", type: "variabel", amount: 10, description: "Invented", ...values })
      .returning();
    return row.id;
  };
  const tagOf = async (id: number) => {
    const [row] = await db.select().from(s.transactions).where(eq(s.transactions.id, id));
    return row.spendTagId;
  };
  return { db, s, home, personA, personB, food, shop, gym, expense, tagOf };
}

async function recurringItem(spendTagId: number | null) {
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const [item] = await db.insert(s.recurringItems).values({ name: "Membership", type: "subscription", amount: 10, frequency: "monthly", spendTagId }).returning();
  return item;
}

describe("inferred tags", () => {
  it("follows the recurring item of the same merchant when the charge is not linked", async () => {
    const f = await fixtures();
    const { autoTagSpendFor } = await import("@/lib/spend-tags");
    const item = await recurringItem(f.personB.id);
    await f.expense({ recurringItemId: item.id, merchantId: f.gym.id });
    const unlinked = await f.expense({ merchantId: f.gym.id, amount: 999 });
    const elsewhere = await f.expense({ merchantId: f.shop.id });
    await autoTagSpendFor([unlinked, elsewhere]);
    expect(await f.tagOf(unlinked)).toBe(f.personB.id);
    expect(await f.tagOf(elsewhere)).toBe(f.home.id);
  });

  it("reads the person from a category name, only as a whole word and only one", async () => {
    const f = await fixtures();
    const { autoTagSpendFor } = await import("@/lib/spend-tags");
    const [mine, both, part] = await f.db.insert(f.s.categories).values([
      { name: "Pocket money: Person A", group: "", budgetType: "nodig" },
      { name: "Person A and Person B", group: "", budgetType: "nodig" },
      { name: "Homework", group: "", budgetType: "nodig" },
    ]).returning();
    const ids = [await f.expense({ categoryId: mine.id }), await f.expense({ categoryId: both.id }), await f.expense({ categoryId: part.id })];
    await autoTagSpendFor(ids);
    expect(await Promise.all(ids.map(f.tagOf))).toEqual([f.personA.id, f.home.id, f.home.id]);
  });
});

describe("automatic tag precedence", () => {
  it("takes recurring, then merchant, then category, then the default, and never a choice made by hand", async () => {
    const f = await fixtures();
    const { autoTagSpendFor } = await import("@/lib/spend-tags");
    const item = await recurringItem(f.personB.id);
    await f.db.update(f.s.categories).set({ spendTagId: f.personA.id }).where(eq(f.s.categories.id, f.food.id));
    await f.expense({ merchantId: f.shop.id, spendTagId: f.personB.id, spendTagManual: true });

    const viaRecurring = await f.expense({ recurringItemId: item.id, merchantId: f.shop.id, categoryId: f.food.id });
    const viaMerchant = await f.expense({ merchantId: f.shop.id, categoryId: f.food.id });
    const viaCategory = await f.expense({ merchantId: f.gym.id, categoryId: f.food.id });
    const viaDefault = await f.expense();
    const cleared = await f.expense({ recurringItemId: item.id, spendTagManual: true });
    const income = await f.expense({ direction: "income" });
    const refund = await f.expense({ isReimbursement: true });
    const transfer = await f.expense({ isManualTransfer: true });
    const all = [viaRecurring, viaMerchant, viaCategory, viaDefault, cleared, income, refund, transfer];
    await autoTagSpendFor(all);

    expect(await Promise.all(all.map(f.tagOf))).toEqual([f.personB.id, f.personB.id, f.personA.id, f.home.id, null, null, null, null]);
  });

  it("lets a later merchant or category rule replace an automatic default", async () => {
    const f = await fixtures();
    const { autoTagSpendFor } = await import("@/lib/spend-tags");
    const { setCategorySpendTag } = await import("@/lib/spend-tag-assign");
    const byShop = await f.expense({ merchantId: f.shop.id });
    const byCategory = await f.expense({ categoryId: f.food.id });
    const clearedByHand = await f.expense({ categoryId: f.food.id, spendTagManual: true });
    await autoTagSpendFor([byShop, byCategory]);
    expect(await f.tagOf(byShop)).toBe(f.home.id);

    await f.expense({ merchantId: f.shop.id, spendTagId: f.personA.id, spendTagManual: true });
    await autoTagSpendFor([byShop]);
    await setCategorySpendTag(f.food.id, f.personB.id);
    expect(await f.tagOf(byShop)).toBe(f.personA.id);
    expect(await f.tagOf(byCategory)).toBe(f.personB.id);
    expect(await f.tagOf(clearedByHand)).toBeNull();

    await setCategorySpendTag(f.food.id, null);
    expect(await f.tagOf(byCategory)).toBe(f.home.id);
  });
});

describe("recurring item tags", () => {
  it("applies a set, changed or removed tag to linked expenses, leaving hand choices", async () => {
    const f = await fixtures();
    const { PATCH } = await import("@/app/api/recurring/route");
    const item = await recurringItem(null);
    const item_ = { name: "Membership", matchPattern: "membership" };
    await f.db.update(f.s.recurringItems).set(item_).where(eq(f.s.recurringItems.id, item.id));
    const linked = await f.expense({ description: "Membership", recurringItemId: item.id });
    const byHand = await f.expense({ description: "Membership", recurringItemId: item.id, spendTagId: f.personB.id, spendTagManual: true });
    const clearedByHand = await f.expense({ description: "Membership", recurringItemId: item.id, spendTagManual: true });
    const patch = async (spendTagId: number | null) => expect((await PATCH(jsonReq("/api/recurring", "PATCH", { id: item.id, spendTagId }))).status).toBe(200);
    const tags = () => Promise.all([linked, byHand, clearedByHand].map(f.tagOf));

    await patch(f.personA.id);
    expect(await tags()).toEqual([f.personA.id, f.personB.id, null]);
    await patch(f.personB.id);
    expect(await tags()).toEqual([f.personB.id, f.personB.id, null]);
    await patch(null);
    expect(await tags()).toEqual([f.home.id, f.personB.id, null]);
  });
});

describe("boot backfill", () => {
  it("tags past expenses once, by the same precedence", async () => {
    const f = await fixtures();
    const { runSpendTagBackfill } = await import("@/lib/spend-tag-rules");
    const item = await recurringItem(f.personA.id);
    const linked = await f.expense({ recurringItemId: item.id });
    const loose = await f.expense();
    const cleared = await f.expense({ spendTagManual: true });
    const income = await f.expense({ direction: "income" });
    await f.db.delete(f.s.appSettings).where(eq(f.s.appSettings.key, "spend_tags_backfill_1_40_1"));

    runSpendTagBackfill(f.db);
    expect(await Promise.all([linked, loose, cleared, income].map(f.tagOf))).toEqual([f.personA.id, f.home.id, null, null]);

    const later = await f.expense();
    runSpendTagBackfill(f.db);
    expect(await f.tagOf(later)).toBeNull();
    expect(await f.tagOf(linked)).toBe(f.personA.id);
  });
});

describe("default tag", () => {
  it("moves automatic defaults when it changes, and leaves none behind when it goes", async () => {
    const f = await fixtures();
    const { autoTagSpendFor, getDefaultSpendTagId } = await import("@/lib/spend-tags");
    const { PUT } = await import("@/app/api/spend-tags/default/route");
    const { DELETE } = await import("@/app/api/spend-tags/route");
    const automatic = await f.expense();
    const byHand = await f.expense({ spendTagId: f.home.id, spendTagManual: true });
    await autoTagSpendFor([automatic]);

    await PUT(jsonReq("/api/spend-tags/default", "PUT", { tagId: f.personA.id }));
    expect([await f.tagOf(automatic), await f.tagOf(byHand)]).toEqual([f.personA.id, f.home.id]);
    await PUT(jsonReq("/api/spend-tags/default", "PUT", { tagId: null }));
    expect([await f.tagOf(automatic), await f.tagOf(byHand)]).toEqual([null, f.home.id]);
    expect((await PUT(jsonReq("/api/spend-tags/default", "PUT", { tagId: 999 }))).status).toBe(400);

    await PUT(jsonReq("/api/spend-tags/default", "PUT", { tagId: f.personA.id }));
    expect((await DELETE(jsonReq("/api/spend-tags", "DELETE", { id: f.personA.id }))).status).toBe(200);
    expect(await getDefaultSpendTagId()).toBeNull();
    expect(await f.tagOf(automatic)).toBeNull();
  });

  it("reaches an expense added without a tag, and keeps a hand clear unassigned", async () => {
    const f = await fixtures();
    const { POST, PATCH } = await import("@/app/api/transactions/route");
    const res = await POST(jsonReq("/api/transactions", "POST", { date: "2026-06-20", direction: "expense", type: "variabel", amount: 5, description: "Invented" }));
    const row = await res.json();
    expect(row.spendTagId).toBe(f.home.id);
    await PATCH(jsonReq("/api/transactions", "PATCH", { id: row.id, spendTagId: null }));
    await PATCH(jsonReq("/api/transactions", "PATCH", { id: row.id, categoryId: f.food.id }));
    expect(await f.tagOf(row.id)).toBeNull();
  });
});

describe("assign what is missing", () => {
  it("offers unassigned and default-only spending, assigns a shop with undo, and keeps the totals", async () => {
    const f = await fixtures();
    const { autoTagSpendFor } = await import("@/lib/spend-tags");
    const { loadAssignGroups } = await import("@/lib/spend-tag-assign");
    const { POST, DELETE } = await import("@/app/api/spend-tags/assign/route");
    const { getPeopleData } = await import("@/app/reports/load-people");
    const first = await f.expense({ merchantId: f.shop.id, amount: 30 });
    const second = await f.expense({ merchantId: f.shop.id, amount: 20 });
    // Tagged before the shop had a choice made by hand: only the default.
    await autoTagSpendFor([first]);
    const chosen = await f.expense({ merchantId: f.shop.id, spendTagId: f.home.id, spendTagManual: true, spendTagSetAt: "2026-01-01" });
    await f.expense({ direction: "income", merchantId: f.shop.id });

    const [group] = await loadAssignGroups("merchant");
    expect(group).toMatchObject({ name: "Corner Shop", count: 2, total: 50, byDefault: 1 });
    const before = await getPeopleData("2026-06-01", "2026-06-30", FM);
    expect(before.assignable).toEqual({ count: 2, total: 50 });

    const assigned = await (await POST(jsonReq("/api/spend-tags/assign", "POST", { by: "merchant", key: group.key, tagId: f.personA.id }))).json();
    expect(assigned.count).toBe(2);
    expect(await Promise.all([first, second, chosen].map(f.tagOf))).toEqual([f.personA.id, f.personA.id, f.home.id]);
    expect(await loadAssignGroups("merchant")).toEqual([]);
    const after = await getPeopleData("2026-06-01", "2026-06-30", FM);
    expect(after.totalSpent).toBe(before.totalSpent);
    // The shop is remembered for its next expense.
    const next = await f.expense({ merchantId: f.shop.id });
    await autoTagSpendFor([next]);
    expect(await f.tagOf(next)).toBe(f.personA.id);

    expect((await DELETE(jsonReq("/api/spend-tags/assign", "DELETE", { undo: assigned.undo }))).status).toBe(200);
    expect(await Promise.all([first, second, chosen].map(f.tagOf))).toEqual([f.home.id, null, f.home.id]);
  });

  it("assigns a category, split parts included, and optionally makes it the category's default", async () => {
    const f = await fixtures();
    const { assignSpendGroup, undoSpendAssignment } = await import("@/lib/spend-tag-assign");
    const [other] = await f.db.insert(f.s.categories).values({ name: "Home goods", group: "", budgetType: "willen" }).returning();
    const whole = await f.expense({ categoryId: f.food.id });
    const mixed = await f.expense({ amount: 30 });
    await f.db.insert(f.s.transactionSplits).values([
      { transactionId: mixed, amount: 20, categoryId: f.food.id, position: 0 },
      { transactionId: mixed, amount: 10, categoryId: other.id, position: 1 },
    ]);
    const parts = async () => (await f.db.select().from(f.s.transactionSplits).orderBy(asc(f.s.transactionSplits.position))).map((p) => p.spendTagId);
    const categoryTag = async () => (await f.db.select().from(f.s.categories).where(eq(f.s.categories.id, f.food.id)))[0].spendTagId;

    const result = await assignSpendGroup({ by: "category", key: String(f.food.id), tagId: f.personB.id, remember: true });
    expect(result.count).toBe(2);
    expect(await f.tagOf(whole)).toBe(f.personB.id);
    expect(await parts()).toEqual([f.personB.id, null]);
    expect(await categoryTag()).toBe(f.personB.id);

    await undoSpendAssignment(result.undo);
    expect(await parts()).toEqual([null, null]);
    expect(await categoryTag()).toBeNull();
    // Without the category default, the automatic household tag is what is left.
    expect([null, f.home.id]).toContain(await f.tagOf(whole));
  });
});
