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

  it("creates a missing subscription and narrows an existing one to a range", async () => {
    const { db } = await import("@/db");
    const { recurringItems, transactions } = await import("@/db/schema");
    const { applyRecurringPatterns } = await import("@/lib/recurring-bank-patterns");
    const [host] = await db
      .insert(recurringItems)
      .values({ name: "Alojamiento web", amount: 17000, frequency: "monthly", type: "subscription", matchPattern: "NUBEX" })
      .returning();
    const tx = { date: "2026-12-07", direction: "expense", type: "variabel", account: "CUSTOM-1" } as const;
    const rows = await db
      .insert(transactions)
      .values([
        { ...tx, amount: 17763, description: "NUBEX", importHash: "c" },
        { ...tx, amount: 14874, description: "NUBEX", importHash: "d" },
        { ...tx, amount: 39900, description: "KS*CANAL DEPORTES", importHash: "e" },
      ])
      .returning();

    await applyRecurringPatterns(
      JSON.stringify([
        { name: "alojamiento", pattern: "NUBEX", min: 16000, max: 19500, replace: true },
        { name: "Canal de deportes", pattern: "CANAL DEPORTES", create: { amount: 39900, startDate: "2026-12-27" } },
      ]),
    );

    const linked = (await db.select().from(transactions)).filter((r) => rows.some((x) => x.id === r.id));
    const byAmount = new Map(linked.map((r) => [r.amount, r.recurringItemId]));
    expect(byAmount.get(17763)).toBe(host.id);
    expect(byAmount.get(14874)).toBeNull();
    const [created] = await db.select().from(recurringItems).where(eq(recurringItems.name, "Canal de deportes"));
    expect([created.dueDay, byAmount.get(39900)]).toEqual([27, created.id]);
  });

  it("refuses an entry without a pattern", async () => {
    const { applyRecurringPatterns } = await import("@/lib/recurring-bank-patterns");
    await expect(applyRecurringPatterns('[{"name":"x"}]')).rejects.toThrow("pattern");
  });
});
