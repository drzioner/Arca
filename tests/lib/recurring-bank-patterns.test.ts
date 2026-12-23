import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

beforeAll(async () => {
  migrateTestDb();
  await clearFixtures();
});
afterAll(() => removeTestDb());

const ENTRIES = JSON.stringify([
  { name: "netflix", pattern: "NETFLIX" },
  { name: "nube", pattern: "PASARELA", amount: 79000 },
  { name: "nada", pattern: "NADA" },
]);

describe("applyRecurringPatterns", () => {
  it("fills empty patterns once and categorises what is already recorded", async () => {
    const { db } = await import("@/db");
    const { categories, recurringItems, transactions } = await import("@/db/schema");
    const { applyRecurringPatterns } = await import("@/lib/recurring-bank-patterns");
    const [category] = await db.insert(categories).values({ name: "Streaming de prueba", group: "" }).returning();
    const base = { amount: 1000, frequency: "monthly", type: "subscription" } as const;
    const [netflix] = await db.insert(recurringItems).values({ ...base, name: "Netflix familiar", categoryId: category.id }).returning();
    const [cloud] = await db.insert(recurringItems).values({ ...base, name: "Nube", matchPattern: "PROPIO" }).returning();
    const tx = { date: "2026-12-08", direction: "expense", type: "variabel", account: "CUSTOM-1" } as const;
    const [charge] = await db.insert(transactions).values({ ...tx, amount: 62800, description: "PAYU*NETFLIX", importHash: "a" }).returning();

    expect(await applyRecurringPatterns(ENTRIES)).toBe(1);
    expect(await applyRecurringPatterns(ENTRIES)).toBe(0);

    const [item] = await db.select().from(recurringItems).where(eq(recurringItems.id, netflix.id));
    expect(item.matchPattern).toBe("NETFLIX");
    const [other] = await db.select().from(recurringItems).where(eq(recurringItems.id, cloud.id));
    expect(other.matchPattern).toBe("PROPIO");
    const [row] = await db.select().from(transactions).where(eq(transactions.id, charge.id));
    expect([row.categoryId, row.recurringItemId]).toEqual([category.id, netflix.id]);
  });

  it("refuses an entry without a pattern", async () => {
    const { applyRecurringPatterns } = await import("@/lib/recurring-bank-patterns");
    await expect(applyRecurringPatterns('[{"name":"x"}]')).rejects.toThrow("pattern");
  });
});
