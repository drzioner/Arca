// Starting this version on a database Arca 1.9.1 left behind (tests/fixtures/db-1.9.1.sql,
// written by that version), with a household's data in it: the new default categories
// arrive, and nothing the household filed, budgeted, ruled or made changes.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Database } from "better-sqlite3";
import { addCategory, database19, idOf } from "../helpers/db-1-9";

// Every start loads the app's modules afresh, which takes a while on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

let current: ReturnType<typeof database19> | null = null;
const household = (fill?: (sqlite: Database) => void) => (current = database19(fill));
afterEach(() => {
  current?.remove();
  current = null;
  vi.unstubAllEnvs();
});

const all = (sqlite: Database, sql: string) => sqlite.prepare(sql).all() as Record<string, unknown>[];
const byKey = (sqlite: Database, key: string) =>
  sqlite.prepare(`SELECT c.*, g.config_key AS group_key, g.name AS group_name FROM categories c LEFT JOIN categories g ON g.id = c.parent_category_id WHERE c.config_key = ?`).get(key) as Record<string, unknown> | undefined;

function addTransaction(sqlite: Database, t: { description: string; categoryId?: number | null; manual?: boolean; merchantId?: number; recurringItemId?: number; direction?: string; amount?: number }) {
  return Number(
    sqlite
      .prepare(`INSERT INTO transactions (date, direction, type, amount, description, category_id, source, manually_categorized, merchant_id, recurring_item_id) VALUES ('2026-12-01', ?, 'variabel', ?, ?, ?, 'csv_import', ?, ?, ?)`)
      .run(t.direction ?? "expense", t.amount ?? 50000, t.description, t.categoryId ?? null, t.manual ? 1 : 0, t.merchantId ?? null, t.recurringItemId ?? null).lastInsertRowid,
  );
}

function addMerchant(sqlite: Database, name: string, defaultCategoryId: number) {
  return Number(sqlite.prepare("INSERT INTO merchants (name, normalized_key, default_category_id) VALUES (?, ?, ?)").run(name, name.toLowerCase(), defaultCategoryId).lastInsertRowid);
}

function addRecurring(sqlite: Database, r: { name: string; type: string; budgetType: string | null; categoryId?: number }) {
  return Number(
    sqlite
      .prepare("INSERT INTO recurring_items (name, type, amount, frequency, budget_type, category_id, match_pattern, active) VALUES (?, ?, 100000, 'monthly', ?, ?, ?, 1)")
      .run(r.name, r.type, r.budgetType, r.categoryId ?? null, r.name).lastInsertRowid,
  );
}

/** Every way a transaction gets its category, each with a text a new default rule matches. */
function fillEverything(sqlite: Database) {
  const own = addCategory(sqlite, "Gastos de prueba", idOf(sqlite, "Other"));
  const phone = idOf(sqlite, "Phone");
  const groceries = idOf(sqlite, "Groceries");

  addTransaction(sqlite, { description: "UBER VIAJE", categoryId: idOf(sqlite, "Restaurants & Bars"), manual: true });
  addTransaction(sqlite, { description: "PEAJE NORTE", categoryId: own, manual: true });
  // Filed by a merchant's default category, which a matching rule would beat.
  addTransaction(sqlite, { description: "PANADERIA LA ESQUINA", categoryId: groceries, merchantId: addMerchant(sqlite, "Panaderia La Esquina", groceries) });
  // Filed through a recurring item.
  const bill = addRecurring(sqlite, { name: "CUOTA DE ADMINISTRACION TORRE", type: "bill", budgetType: "nodig", categoryId: idOf(sqlite, "Utilities") });
  addTransaction(sqlite, { description: "CUOTA DE ADMINISTRACION TORRE", categoryId: idOf(sqlite, "Utilities"), recurringItemId: bill });
  // Filed by the user's own rule on a default category; "claro" is not a whole word here.
  sqlite.prepare("INSERT INTO category_rules (category_id, name_pattern, name_wildcard, name_whole_word) VALUES (?, 'claro', 1, 0)").run(phone);
  addTransaction(sqlite, { description: "PAGO CLAROVIDEO", categoryId: phone });
  // Learned by the importer: a default category, no rule that matches, not by hand.
  addTransaction(sqlite, { description: "COMPRA VARIOS", categoryId: idOf(sqlite, "General Shopping") });
  const split = addTransaction(sqlite, { description: "MEMBRESIA Y MERCADO", amount: 90000 });
  const share = sqlite.prepare("INSERT INTO transaction_splits (transaction_id, amount, category_id, position) VALUES (?, ?, ?, ?)");
  share.run(split, 60000, groceries, 0);
  share.run(split, 30000, own, 1);
  addTransaction(sqlite, { description: "ARRIENDO DICIEMBRE" });

  const target = sqlite.prepare("INSERT INTO budget_targets (category_id, year, month, target_amount) VALUES (?, 0, 0, ?)");
  target.run(groceries, 900000);
  target.run(own, 100000);
  target.run(idOf(sqlite, "Loans"), 400000);
}

const householdData = (sqlite: Database) => ({
  transactions: all(sqlite, "SELECT id, category_id, manually_categorized, recurring_item_id, budget_type_override, is_reimbursement FROM transactions ORDER BY id"),
  splits: all(sqlite, "SELECT id, transaction_id, amount, category_id, position, created_at FROM transaction_splits ORDER BY id"),
  targets: all(sqlite, "SELECT * FROM budget_targets ORDER BY id"),
  // Without the columns a newer version adds, which start empty.
  ownCategories: all(sqlite, "SELECT * FROM categories WHERE is_default = 0 ORDER BY id").map(({ spend_tag_id: _added, ...category }) => category),
  // The rules that existed, the user's and the seeded ones alike.
  rules: all(sqlite, "SELECT * FROM category_rules WHERE id <= (SELECT value FROM app_settings WHERE key = 'test_last_rule') ORDER BY id"),
});
const rememberRules = (sqlite: Database) => sqlite.exec("INSERT INTO app_settings (key, value) SELECT 'test_last_rule', MAX(id) FROM category_rules");

describe("a household's data", () => {
  it("is the same after two starts on the new version", async () => {
    let before: ReturnType<typeof householdData>;
    const h = household((sqlite) => {
      fillEverything(sqlite);
      rememberRules(sqlite);
      before = householdData(sqlite);
    });
    expect(before!.rules.length).toBeGreaterThan(300);
    expect(householdData(await h.start())).toEqual(before!);
    expect(householdData(await h.start())).toEqual(before!);
  });

  it("keeps its categories through the rule pass of the next import", async () => {
    const h = household(fillEverything);
    const sqlite = await h.start();
    const filed = () => all(sqlite, "SELECT id, description, category_id FROM transactions WHERE category_id IS NOT NULL AND description <> 'ARRIENDO DICIEMBRE' ORDER BY id");
    const before = filed();
    expect(before).toHaveLength(6);
    const { applyAllRules } = await import("@/lib/apply-rules");
    await applyAllRules();
    expect(filed()).toEqual(before);
    // One without a category is filed by the new rules then, like any new rule would.
    const rent = sqlite.prepare("SELECT category_id FROM transactions WHERE description = 'ARRIENDO DICIEMBRE'").get() as { category_id: number };
    expect(rent.category_id).toBe(idOf(sqlite, "Rent"));
  });

  it("gets no new rule that matches what is filed already", async () => {
    const sqlite = await household(fillEverything).start();
    const patterns = (key: string) => all(sqlite, `SELECT r.name_pattern AS p FROM category_rules r JOIN categories c ON c.id = r.category_id WHERE c.config_key = '${key}'`).map((r) => r.p);
    expect(patterns("Taxi & ride apps")).not.toContain("uber");
    expect(patterns("Taxi & ride apps")).toContain("cabify");
    expect(patterns("Corner shop & bakery")).not.toContain("panaderia");
    expect(patterns("Rent")).toEqual(["arriendo", "arrendamiento"]);
  });
});

describe("the new default categories", () => {
  it("arrive once, groups first, in the household's language", async () => {
    const h = household();
    let sqlite = await h.start();
    expect(byKey(sqlite, "Rent")).toMatchObject({ name: "Arriendo", group_key: "Housing", budget_type: "nodig" });
    expect(byKey(sqlite, "Debts")).toMatchObject({ name: "Deudas", is_group: 1, parent_category_id: null, budget_type: "schulden" });
    for (const key of ["Loans", "Mortgage payment", "Credit cards", "Interest"]) {
      expect(byKey(sqlite, key), key).toMatchObject({ group_key: "Debts", budget_type: "schulden", is_group: 0 });
    }
    expect(all(sqlite, "SELECT c.name FROM categories c JOIN categories g ON g.id = c.parent_category_id WHERE g.config_key = 'Family support'")).toEqual([{ name: "Otro apoyo familiar" }, { name: "Apoyo a amigos" }]);
    expect(byKey(sqlite, "Personal money 1")?.name).toBe("Dinero personal 1");

    const { DEFAULT_CATEGORIES } = await import("@/config/categories");
    expect(all(sqlite, "SELECT config_key FROM categories WHERE config_key IS NOT NULL")).toHaveLength(DEFAULT_CATEGORIES.length);

    // Deleted afterwards, they stay deleted.
    sqlite.exec("DELETE FROM categories WHERE config_key IN ('Rent', 'Credit cards')");
    sqlite = await h.start();
    expect(byKey(sqlite, "Rent")).toBeUndefined();
    expect(byKey(sqlite, "Credit cards")).toBeUndefined();
  });

  it("never double a category the household made, in any language or capitals", async () => {
    const sqlite = await household((db) => {
      const other = idOf(db, "Other");
      addCategory(db, "MÚSICA", other); // Spanish, accented capitals
      addCategory(db, "huur", other); // Dutch
      addCategory(db, "TOLLS", other); // English
      addCategory(db, "DEUDAS", null); // a group of their own
    }).start();
    for (const key of ["Music", "Rent", "Tolls", "Debts"]) expect(byKey(sqlite, key), key).toBeUndefined();
    // Their group takes the default debts.
    expect(byKey(sqlite, "Credit cards")).toMatchObject({ group_name: "DEUDAS", color: "#123456" });
    expect(byKey(sqlite, "Loans")).toMatchObject({ group_name: "DEUDAS" });
  });

  it("leave out what has no group to go in", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const sqlite = await household((db) => {
      addCategory(db, "Deudas", idOf(db, "Other")); // a category, so no group can take the name
      db.exec("DELETE FROM categories WHERE config_key IN ('Fuel', 'Public Transportation', 'Car maintenance', 'Parking')");
      db.exec("DELETE FROM categories WHERE config_key = 'Transportation'");
    }).start();
    for (const key of ["Debts", "Credit cards", "Transportation", "Tolls"]) expect(byKey(sqlite, key), key).toBeUndefined();
    expect(byKey(sqlite, "Loans")).toMatchObject({ group_key: "Finance", budget_type: "schulden" });
    vi.restoreAllMocks();
  });
});

describe("the everyday categories upgrade", () => {
  it("renames the untouched gym default and adds the new categories in Spanish", async () => {
    const h = household();
    let sqlite = await h.start();
    expect(byKey(sqlite, "Sport")).toMatchObject({ name: "Gimnasio y deporte", group_key: "Health", budget_type: "willen" });
    expect(byKey(sqlite, "Ice cream & desserts")).toMatchObject({ name: "Heladerías y postres", group_key: "Food & Dining", budget_type: "willen" });
    expect(byKey(sqlite, "Fast food")).toMatchObject({ name: "Comida rápida", group_key: "Food & Dining" });
    expect(byKey(sqlite, "Liquor")).toMatchObject({ name: "Licores", group_key: "Food & Dining" });
    expect(byKey(sqlite, "Online shopping")).toMatchObject({ name: "Compras en línea", group_key: "Shopping" });
    expect(byKey(sqlite, "Stationery & books")).toMatchObject({ name: "Papelería y librería", group_key: "Shopping" });
    expect(byKey(sqlite, "Shipping & errands")).toMatchObject({ name: "Envíos y trámites", group_key: "Finance", budget_type: "nodig" });
    expect(byKey(sqlite, "Interest & returns")).toMatchObject({ name: "Intereses y rendimientos", group_key: "Income", group: "income" });
    expect(all(sqlite, "SELECT 1 FROM categories WHERE name LIKE '%Salidas%' OR name LIKE '%planes%'")).toEqual([]);
    expect(byKey(sqlite, "Sport")).toBeDefined();
    expect(all(sqlite, "SELECT 1 FROM categories WHERE config_key = 'Gym'")).toEqual([]);

    // The gym rules point at the renamed category, once per start.
    const sportId = idOf(sqlite, "Sport");
    const patterns = () => all(sqlite, `SELECT name_pattern AS p FROM category_rules WHERE category_id = ${sportId} ORDER BY id`).map((r) => r.p);
    expect(patterns()).toEqual(expect.arrayContaining(["Basic-Fit", "Smart Fit", "Bodytech", "Gimnasio", "gym"]));
    const before = patterns();
    sqlite = await h.start();
    expect(byKey(sqlite, "Sport")?.name).toBe("Gimnasio y deporte");
    expect(patterns()).toEqual(before);
  });

  it("leaves a gym the household renamed or moved alone", async () => {
    const sqlite = await household((db) => {
      db.exec("UPDATE categories SET name = 'Mi gimnasio' WHERE config_key = 'Sport'");
    }).start();
    expect(byKey(sqlite, "Sport")).toMatchObject({ name: "Mi gimnasio", group_key: "Health" });
    expect(all(sqlite, `SELECT 1 FROM category_rules WHERE category_id = ${idOf(sqlite, "Sport")} AND name_pattern = 'gimnasio'`)).toEqual([]);
  });

  it("never overrides a household rule or a manually filed movement", async () => {
    let own = 0;
    let manual = 0;
    let rule = 0;
    const sqlite = await household((db) => {
      own = addCategory(db, "Helados de la familia", idOf(db, "Other"));
      manual = addTransaction(db, { description: "POPSY USaquen", categoryId: own, manual: true });
      rule = Number(db.prepare("INSERT INTO category_rules (category_id, name_pattern, name_wildcard, name_whole_word) VALUES (?, 'popsy', 1, 0)").run(own).lastInsertRowid);
    }).start();
    expect(all(sqlite, `SELECT category_id FROM transactions WHERE id = ${manual}`)).toEqual([{ category_id: own }]);
    expect(all(sqlite, `SELECT category_id FROM category_rules WHERE id = ${rule}`)).toEqual([{ category_id: own }]);
    // The new ice-cream category has no rule for Popsy: the household's own rule owns it.
    const iceCream = idOf(sqlite, "Ice cream & desserts");
    expect(all(sqlite, `SELECT 1 FROM category_rules WHERE category_id = ${iceCream} AND lower(name_pattern) = 'popsy'`)).toEqual([]);
  });
});

describe("the existing default categories", () => {
  it("take their new part and group when untouched", async () => {
    const sqlite = await household().start();
    const parts = (keys: string[]) => keys.map((k) => byKey(sqlite, k)?.budget_type);
    expect(parts(["Bank Fees", "Taxes", "Life Insurance", "Veterinary", "Finance"])).toEqual(Array(5).fill("nodig"));
    expect(parts(["Travel", "Flights", "Cosmetics", "Massage & Spa"])).toEqual(Array(4).fill("willen"));
    expect(parts(["Savings", "Investments"])).toEqual(["sparen", "sparen"]);
    expect(parts(["Groceries", "Clothing", "Beauty Services"])).toEqual(["nodig", "willen", "nodig"]);
  });

  it("stay as they are when renamed, moved, or set to another part", async () => {
    const sqlite = await household((db) => {
      db.exec("UPDATE categories SET name = 'Vacaciones' WHERE config_key = 'Travel'");
      db.exec("UPDATE categories SET budget_type = 'sparen' WHERE config_key = 'Flights'");
      db.prepare("UPDATE categories SET parent_category_id = ? WHERE config_key = 'Loans'").run(idOf(db, "Housing"));
    }).start();
    expect(byKey(sqlite, "Travel")).toMatchObject({ name: "Vacaciones", budget_type: "nodig" });
    expect(byKey(sqlite, "Flights")).toMatchObject({ budget_type: "sparen" });
    expect(byKey(sqlite, "Loans")).toMatchObject({ group_key: "Housing", budget_type: "schulden" });
  });

  it("leaves renamed loans alone", async () => {
    const sqlite = await household((db) => db.exec("UPDATE categories SET name = 'Crédito de prueba' WHERE config_key = 'Loans'")).start();
    expect(byKey(sqlite, "Loans")).toMatchObject({ group_key: "Finance", budget_type: "nodig" });
  });

  it("keeps loans in a group that has a budget, which covers them", async () => {
    const sqlite = await household((db) => {
      db.prepare("INSERT INTO budget_targets (category_id, year, month, target_amount) VALUES (?, 0, 0, 500000)").run(idOf(db, "Finance"));
    }).start();
    expect(byKey(sqlite, "Loans")).toMatchObject({ group_key: "Finance", budget_type: "schulden" });
  });

  it("are changed one time: a part set back afterwards stays", async () => {
    const h = household();
    let sqlite = await h.start();
    sqlite.exec("UPDATE categories SET budget_type = 'nodig' WHERE config_key IN ('Loans', 'Travel')");
    sqlite.prepare("UPDATE categories SET parent_category_id = ? WHERE config_key = 'Loans'").run(idOf(sqlite, "Finance"));
    sqlite = await h.start();
    expect(byKey(sqlite, "Loans")).toMatchObject({ group_key: "Finance", budget_type: "nodig" });
    expect(byKey(sqlite, "Travel")).toMatchObject({ budget_type: "nodig" });
  });
});

describe("recurring debts", () => {
  it("become commitments one time, from the old default only", async () => {
    const h = household((db) => {
      addRecurring(db, { name: "Prestamo A", type: "debt", budgetType: "nodig" });
      addRecurring(db, { name: "Prestamo B", type: "debt", budgetType: "willen" });
      addRecurring(db, { name: "Luz", type: "bill", budgetType: "nodig" });
      const back = addRecurring(db, { name: "Me deben", type: "debt", budgetType: "nodig" });
      const debt = db.prepare("INSERT INTO debts (name, direction, starting_balance, minimum_payment, start_month) VALUES ('Me deben', 'owed', 300000, 100000, '2026-12')").run();
      db.prepare("INSERT INTO debt_recurring (debt_id, recurring_item_id) VALUES (?, ?)").run(debt.lastInsertRowid, back);
      db.exec(`INSERT INTO recurring_suggestions (signature, group_key, name, type, frequency, match_pattern, budget_type) VALUES
        ('s1', 'g1', 'Cuota', 'debt', 'monthly', 'cuota', 'nodig'), ('s2', 'g2', 'Agua', 'bill', 'monthly', 'agua', 'nodig')`);
    });
    let sqlite = await h.start();
    const parts = (table: string) => Object.fromEntries(all(sqlite, `SELECT name, budget_type FROM ${table}`).map((r) => [r.name, r.budget_type]));
    expect(parts("recurring_items")).toEqual({ "Prestamo A": "schulden", "Prestamo B": "willen", Luz: "nodig", "Me deben": "nodig" });
    expect(parts("recurring_suggestions")).toEqual({ Cuota: "schulden", Agua: "nodig" });

    sqlite.exec("UPDATE recurring_items SET budget_type = 'nodig' WHERE name = 'Prestamo A'");
    sqlite = await h.start();
    expect(parts("recurring_items")["Prestamo A"]).toBe("nodig");
  });
});

describe("ARCA_EXTRA_CATEGORIES", () => {
  const EXTRA = JSON.stringify([
    { name: "Apoyo Tía Inventada", group: "Apoyo familiar", budgetPart: "needs" },
    { name: "Dinero de Fulana", group: "Dinero personal", budgetPart: "wants" },
    { name: "Dinero de Mengano", group: "Dinero personal", budgetPart: "wants" },
  ]);

  async function start(h: ReturnType<typeof database19>, value: string) {
    vi.stubEnv("ARCA_EXTRA_CATEGORIES", value);
    const sqlite = await h.start();
    const { applyFirstRunDefaults } = await import("@/lib/first-run-defaults");
    await applyFirstRunDefaults();
    return sqlite;
  }
  const extras = (sqlite: Database) =>
    all(sqlite, "SELECT c.name, g.name AS grp, c.budget_type AS part FROM categories c JOIN categories g ON g.id = c.parent_category_id WHERE c.is_default = 0 ORDER BY c.id");

  it("adds a household's own categories to an existing database, once", async () => {
    const h = household();
    let sqlite = await start(h, EXTRA);
    const added = [
      { name: "Apoyo Tía Inventada", grp: "Apoyo familiar", part: "nodig" },
      { name: "Dinero de Fulana", grp: "Dinero personal", part: "willen" },
      { name: "Dinero de Mengano", grp: "Dinero personal", part: "willen" },
    ];
    expect(extras(sqlite)).toEqual(added);
    // They name their own personal money, so the numbered placeholders don't come.
    expect(byKey(sqlite, "Personal money 1")).toBeUndefined();
    expect(all(sqlite, "SELECT 1 FROM categories WHERE name = 'Dinero personal'")).toHaveLength(1);

    // Again: nothing twice, and what the household deleted or renamed is final.
    sqlite.exec("DELETE FROM categories WHERE name = 'Dinero de Mengano'; UPDATE categories SET name = 'Fulana' WHERE name = 'Dinero de Fulana'");
    sqlite = await start(h, EXTRA);
    expect(extras(sqlite).map((r) => r.name)).toEqual(["Apoyo Tía Inventada", "Fulana"]);

    // One added to the list later still arrives.
    sqlite = await start(h, JSON.stringify([...JSON.parse(EXTRA), { name: "Fondo", group: "Ahorros de prueba", budgetPart: "savings" }]));
    expect(extras(sqlite).at(-1)).toEqual({ name: "Fondo", grp: "Ahorros de prueba", part: "sparen" });
  });

  it("leaves a category with the same name as it is", async () => {
    const h = household((db) => void addCategory(db, "DINERO DE FULANA", idOf(db, "Other"), "sparen"));
    const sqlite = await start(h, EXTRA);
    expect(extras(sqlite)[0]).toEqual({ name: "DINERO DE FULANA", grp: "Otros", part: "sparen" });
    expect(extras(sqlite)).toHaveLength(3);
  });

  it("refuses a list it can't read, naming the entry and not its content", async () => {
    await expect(start(household(), "[{")).rejects.toThrow("not valid JSON");
    await expect(start(current!, '{"name":"x"}')).rejects.toThrow("JSON array");
    await expect(start(current!, '[{"name":"Fulana","group":"G","budgetPart":"luxury"}]')).rejects.toThrow(/^(?!.*Fulana).*entry 1/);
  });

  it("is part of a reset to defaults", async () => {
    const sqlite = await start(household(), EXTRA);
    const { resetDefaultCategories } = await import("@/lib/config-sync");
    resetDefaultCategories(sqlite, "es");
    expect(extras(sqlite)).toHaveLength(3);
    expect(byKey(sqlite, "Personal money 1")).toBeUndefined();
    // Stored parts are the canonical ones right away, not after the next start.
    expect(all(sqlite, "SELECT DISTINCT budget_type AS b FROM categories ORDER BY b").map((r) => r.b)).toEqual(["nodig", "schulden", "sparen", "willen"]);
  });
});
