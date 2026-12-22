// The default categories on a new database: every entry of the config, the later-added
// batches included, with its group, its rules, a stored budget part and an icon that
// exists. What an existing database gets is in upgrade-from-1-9.test.ts.
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "better-sqlite3";
import { migrateTestDb, removeTestDb } from "../helpers/test-db";
import { DEFAULT_CATEGORIES, DEFAULT_CATEGORY_BATCHES, defaultBudgetPart, defaultCategoriesFor } from "@/config/categories";

beforeAll(() => migrateTestDb());
afterAll(() => removeTestDb());

async function handle(): Promise<Database> {
  const { db } = await import("@/db");
  return (db as unknown as { $client: Database }).$client;
}

const seeded = (sqlite: Database) =>
  sqlite.prepare(`
    SELECT c.config_key AS key, c.name, c.budget_type AS part, c.is_group AS isGroup, g.config_key AS parentKey,
      (SELECT COUNT(*) FROM category_rules r WHERE r.category_id = c.id) AS rules
    FROM categories c LEFT JOIN categories g ON g.id = c.parent_category_id ORDER BY c.id
  `).all() as { key: string; name: string; part: string; isGroup: number; parentKey: string | null; rules: number }[];

describe("the default categories", () => {
  it("are all on a new database, as the config has them", async () => {
    const rows = seeded(await handle());
    expect(rows).toEqual(
      DEFAULT_CATEGORIES.map((d) => ({
        key: d.key, name: d.name, part: defaultBudgetPart(d), isGroup: d.parentKey ? 0 : 1, parentKey: d.parentKey ?? null, rules: d.matchingPatterns?.length ?? 0,
      })),
    );
  });

  it("don't change on a later start", async () => {
    const sqlite = await handle();
    const before = seeded(sqlite);
    const { runConfigSync } = await import("@/lib/config-sync");
    const { upgradeDefaultCategories } = await import("@/lib/default-categories-upgrade");
    runConfigSync(sqlite);
    upgradeDefaultCategories(sqlite);
    expect(seeded(sqlite)).toEqual(before);
  });

  it("have a unique key, a group that exists and an icon that exists", () => {
    const icons = path.join("node_modules", "@tabler", "icons-react", "dist", "esm", "icons");
    const groups = new Set(DEFAULT_CATEGORIES.filter((d) => !d.parentKey).map((d) => d.key));
    expect(new Set(DEFAULT_CATEGORIES.map((d) => d.key)).size).toBe(DEFAULT_CATEGORIES.length);
    for (const d of DEFAULT_CATEGORIES) {
      if (d.parentKey) expect(groups.has(d.parentKey), d.key).toBe(true);
      expect(fs.existsSync(path.join(icons, `${d.icon}.mjs`)), `${d.key}: ${d.icon}`).toBe(true);
    }
  });

  it("puts exactly the debts in the commitments part", () => {
    const commitments = DEFAULT_CATEGORIES.filter((d) => d.budgetType === "Commitments").map((d) => d.key);
    expect(commitments.sort()).toEqual(["Credit cards", "Debts", "Interest", "Loans", "Mortgage payment"]);
  });

  it("leaves the numbered personal money out when the install names its own", () => {
    const dropped = (env: Record<string, string>) => {
      const kept = new Set(defaultCategoriesFor(DEFAULT_CATEGORIES, env));
      return DEFAULT_CATEGORIES.filter((d) => !kept.has(d)).map((d) => d.key);
    };
    expect(dropped({})).toEqual([]);
    expect(dropped({ ARCA_EXTRA_CATEGORIES: "[]" })).toEqual(["Personal money", "Personal money 1", "Personal money 2"]);
  });

  it("reach existing databases in batches with a flag each", () => {
    const flags = DEFAULT_CATEGORY_BATCHES.map((b) => b.flag);
    expect(new Set(flags).size).toBe(flags.length);
  });
});
