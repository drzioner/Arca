// The default categories on a new database: every entry of the config, the later-added
// batches included, with its group, its rules, a stored budget part and an icon that
// exists. What an existing database gets is in upgrade-from-1-9.test.ts.
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "better-sqlite3";
import { migrateTestDb, removeTestDb } from "../helpers/test-db";
import { DEFAULT_CATEGORIES, DEFAULT_CATEGORY_BATCHES, defaultBudgetPart, defaultCategoriesFor, defaultCategoryKind } from "@/config/categories";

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

  it("add the everyday categories with their names, group, kind and budget part", () => {
    const defs = DEFAULT_CATEGORIES.filter((d) => ["Ice cream & desserts", "Fast food", "Liquor", "Online shopping", "Stationery & books", "Shipping & errands", "Interest & returns"].includes(d.key));
    expect(defs.map((d) => [d.key, d.parentKey, d.budgetType, defaultCategoryKind(d), d.nameNl, d.nameEs])).toEqual([
      ["Ice cream & desserts", "Food & Dining", "Wants", "", "IJs en desserts", "Heladerías y postres"],
      ["Fast food", "Food & Dining", "Wants", "", "Fastfood", "Comida rápida"],
      ["Liquor", "Food & Dining", "Wants", "", "Sterke drank", "Licores"],
      ["Online shopping", "Shopping", "Wants", "", "Online winkelen", "Compras en línea"],
      ["Stationery & books", "Shopping", "Wants", "", "Papierwaren en boekhandel", "Papelería y librería"],
      ["Shipping & errands", "Finance", "Needs", "", "Verzending en administratie", "Envíos y trámites"],
      ["Interest & returns", "Income", "Wants", "income", "Rente en rendementen", "Intereses y rendimientos"],
    ]);
    // The gym is the renamed Health default, and going out is already Events/Hobbies/Activities.
    expect(DEFAULT_CATEGORIES.find((d) => d.key === "Sport")).toMatchObject({ nameEs: "Gimnasio y deporte", parentKey: "Health" });
    expect(DEFAULT_CATEGORIES.some((d) => /salidas|going out|outings/i.test(`${d.key} ${d.name} ${d.nameEs}`))).toBe(false);
  });

  it("file new movements for everyday merchants and leave plain transfers alone", async () => {
    const sqlite = await handle();
    const { matchRules } = await import("@/lib/apply-rules");
    const rules = sqlite
      .prepare(`SELECT id, category_id AS categoryId, name_pattern AS namePattern, name_wildcard AS nameWildcard, name_whole_word AS nameWholeWord, amount, amount_min AS amountMin, amount_max AS amountMax, direction, bank_id AS bankId FROM category_rules ORDER BY id`)
      .all() as Parameters<typeof matchRules>[4];
    const keyFor = (text: string, direction: "income" | "expense" = "expense") => {
      const id = matchRules(text, 50000, direction, null, rules, new Map());
      return id == null ? null : (sqlite.prepare("SELECT config_key AS key FROM categories WHERE id = ?").get(id) as { key: string }).key;
    };
    expect(keyFor("SMART FIT BOGOTA")).toBe("Sport");
    expect(keyFor("BODYTECH CALLE 100")).toBe("Sport");
    expect(keyFor("POPSY ANDINO")).toBe("Ice cream & desserts");
    expect(keyFor("MCDONALDS CHAPINERO")).toBe("Fast food");
    expect(keyFor("ALIEXPRESS*COMPRA")).toBe("Online shopping");
    expect(keyFor("AMAZON MARKETPLACE")).toBe("Online shopping");
    expect(keyFor("TEMU.COM")).toBe("Online shopping");
    expect(keyFor("MERCADO LIBRE BOGOTA")).toBe("Online shopping");
    expect(keyFor("ABONO INTERESES AHORROS", "income")).toBe("Interest & returns");
    // Interest paid still belongs to Debts, not to the income category.
    expect(keyFor("INTERESES CORRIENTES", "expense")).toBe("Interest");
    // A plain transfer must not land in a shopping (or any) category.
    expect(keyFor("TRANSFERENCIA CTA SUC VIRTUAL")).toBeNull();
  });

  it("keeps everyday rules on expenses and never matches person names or transfers", async () => {
    const { normalizeMatchingPattern } = await import("@/config/categories");
    for (const def of DEFAULT_CATEGORIES.filter((d) => ["Ice cream & desserts", "Fast food", "Liquor", "Online shopping", "Stationery & books", "Shipping & errands"].includes(d.key))) {
      for (const raw of def.matchingPatterns ?? []) {
        expect(normalizeMatchingPattern(raw).direction, `${def.key}: ${JSON.stringify(raw)}`).toBe("expense");
      }
    }
    const sqlite = await handle();
    const { matchRules } = await import("@/lib/apply-rules");
    const rules = sqlite
      .prepare(`SELECT id, category_id AS categoryId, name_pattern AS namePattern, name_wildcard AS nameWildcard, name_whole_word AS nameWholeWord, amount, amount_min AS amountMin, amount_max AS amountMax, direction, bank_id AS bankId FROM category_rules ORDER BY id`)
      .all() as Parameters<typeof matchRules>[4];
    const keyFor = (text: string, direction: "income" | "expense" = "expense") => {
      const id = matchRules(text, 50000, direction, null, rules, new Map());
      return id == null ? null : (sqlite.prepare("SELECT config_key AS key FROM categories WHERE id = ?").get(id) as { key: string }).key;
    };
    for (const text of ["TRANSFERENCIA A WENDY GOMEZ", "TRANSFERENCIA A PRESTON", "PAGO A LERNER", "TRANSFERENCIA PANAMERICANA", "COMPRA VINO TINTO", "PAGO A RONALD"]) {
      expect(keyFor(text), text).toBeNull();
    }
    expect(keyFor("TRANSFERENCIA RECIBIDA WENDYS", "income")).toBeNull();
    expect(keyFor("WENDYS CALLE 100")).toBe("Fast food");
  });
});
