// What the AI service is asked about new card purchases, with the service mocked and
// every name made up.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";

const ai = vi.hoisted(() => ({ asked: [] as string[] }));
vi.mock("@/lib/ai-provider", () => ({
  getAiSettings: async () => ({ provider: "opencode" }),
  keepsNothing: () => true,
  isAiFeatureOn: async () => true,
  generateJson: async (prompt: { user: string }) => {
    ai.asked.push(prompt.user);
    return { ok: true, value: { results: [{ id: 1, categoryId: 900 }, { id: 2, categoryId: 900 }] } };
  },
}));

const { migrateTestDb, removeTestDb } = await import("../helpers/test-db");

beforeAll(() => migrateTestDb());
afterAll(() => removeTestDb());

describe("suggestCardCategories", () => {
  it("asks only the name of unknown card purchases and keeps the answer as a suggestion", async () => {
    const { db } = await import("@/db");
    await db.run(sql`INSERT INTO banks (account_number, display_name, card_type) VALUES ('CARD1', 'Card', 'creditcard'), ('SAV1', 'Savings', 'savings')`);
    await db.run(sql`INSERT INTO categories (id, name, "group") VALUES (900, 'Books', '')`);
    for (const [id, account, description] of [[1, "CARD1", "LIBRERIA CENTRAL"], [2, "SAV1", "Ana Person"], [3, "CARD1", "VERCEL"]] as const) {
      await db.run(sql`INSERT INTO transactions (id, date, amount, direction, type, description, account, source) VALUES (${id}, date('now'), 987654, 'expense', 'variabel', ${description}, ${account}, 'bank')`);
    }
    const { suggestCardCategories } = await import("@/lib/card-category-ai");
    await suggestCardCategories();
    expect(ai.asked).toHaveLength(1);
    expect(ai.asked[0]).toContain("1 | LIBRERIA CENTRAL");
    expect(ai.asked[0]).not.toMatch(/Ana Person|VERCEL|987654/);
    const rows = db.all<{ id: number; c: number | null; ai: number | null }>(sql`SELECT id, category_id AS c, ai_suggested_category_id AS ai FROM transactions ORDER BY id`);
    expect(rows).toEqual([{ id: 1, c: null, ai: 900 }, { id: 2, c: null, ai: null }, { id: 3, c: null, ai: null }]);
  });
});
