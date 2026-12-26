// The "who is this expense for?" tags table, columns, indexes and first-run seed.
// Pure SQLite so both boot paths (create-schema.ts for fresh DBs and src/db/index.ts
// for upgrading existing DBs) run it without importing the app's `db`.
import type Database from "better-sqlite3";

const SPEND_TAGS_SEEDED_KEY = "spend_tags_seeded";

/** app_settings key of the default "For" tag: a tag id, or "" for none. */
export const DEFAULT_SPEND_TAG_KEY = "spend_tag_default_id";

/** Default single household tag name by UI locale (never real personal names). */
export const DEFAULT_HOUSEHOLD_TAG_NAME: Record<string, string> = {
  es: "Hogar",
  en: "Household",
  nl: "Huishouden",
};

export const DEFAULT_HOUSEHOLD_TAG_COLOR = "#0d9488";

export const SPEND_TAGS_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS spend_tags (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT    NOT NULL,
    color      TEXT,
    position   INTEGER NOT NULL DEFAULT 0,
    created_at TEXT    NOT NULL DEFAULT (datetime('now'))
  );
`;

function addColumnIfMissing(sqlite: Database.Database, table: string, column: string, definition: string): void {
  const cols = sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (cols.length === 0 || cols.some((c) => c.name === column)) return;
  sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

function defaultLocaleForSeed(sqlite: Database.Database): string {
  const envLocale = process.env.ARCA_DEFAULT_LOCALE?.trim().toLowerCase();
  if (envLocale && envLocale in DEFAULT_HOUSEHOLD_TAG_NAME) return envLocale;
  const row = sqlite
    .prepare(`SELECT value FROM app_settings WHERE key = 'category_names_locale'`)
    .get() as { value: string | null } | undefined;
  const stored = row?.value?.trim().toLowerCase();
  if (stored && stored in DEFAULT_HOUSEHOLD_TAG_NAME) return stored;
  return "en";
}

/**
 * Ensures the `spend_tags` table, optional foreign-key columns on `transactions`,
 * `transaction_splits` and `recurring_items`, and the single first-run generic
 * "Household" tag exist. Safe to run repeatedly and never re-seeds after deletion.
 */
export function ensureSpendTags(sqlite: Database.Database): void {
  sqlite.exec(SPEND_TAGS_TABLE_SQL);
  addColumnIfMissing(sqlite, "transactions", "spend_tag_id", "INTEGER REFERENCES spend_tags(id) ON DELETE SET NULL");
  addColumnIfMissing(sqlite, "transactions", "spend_tag_manual", "INTEGER NOT NULL DEFAULT 0");
  addColumnIfMissing(sqlite, "transactions", "spend_tag_set_at", "TEXT");
  addColumnIfMissing(sqlite, "transaction_splits", "spend_tag_id", "INTEGER REFERENCES spend_tags(id) ON DELETE SET NULL");
  addColumnIfMissing(sqlite, "transactions", "spend_tag_source", "TEXT");
  addColumnIfMissing(sqlite, "categories", "spend_tag_id", "INTEGER REFERENCES spend_tags(id) ON DELETE SET NULL");
  addColumnIfMissing(sqlite, "recurring_items", "spend_tag_id", "INTEGER REFERENCES spend_tags(id) ON DELETE SET NULL");
  sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_transactions_spend_tag ON transactions(spend_tag_id)`);
  sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_transaction_splits_spend_tag ON transaction_splits(spend_tag_id)`);

  sqlite.transaction(() => {
    const seeded = sqlite
      .prepare(`SELECT value FROM app_settings WHERE key = ?`)
      .get(SPEND_TAGS_SEEDED_KEY) as { value: string | null } | undefined;
    if (!seeded) seedHouseholdTag(sqlite);
    // Every expense belongs to the household's first tag until someone says otherwise.
    const first = sqlite.prepare(`SELECT id FROM spend_tags ORDER BY position, id LIMIT 1`).get() as { id: number } | undefined;
    sqlite
      .prepare(`INSERT OR IGNORE INTO app_settings (key, value) VALUES (?, ?)`)
      .run(DEFAULT_SPEND_TAG_KEY, first ? String(first.id) : "");
  })();
}

function seedHouseholdTag(sqlite: Database.Database): void {
  const count = (sqlite.prepare(`SELECT COUNT(*) as c FROM spend_tags`).get() as { c: number }).c;
  if (count === 0) {
    const name = DEFAULT_HOUSEHOLD_TAG_NAME[defaultLocaleForSeed(sqlite)] ?? DEFAULT_HOUSEHOLD_TAG_NAME.en;
    sqlite
      .prepare(`INSERT INTO spend_tags (name, color, position) VALUES (?, ?, 0)`)
      .run(name, DEFAULT_HOUSEHOLD_TAG_COLOR);
  }
  sqlite
    .prepare(`INSERT OR IGNORE INTO app_settings (key, value) VALUES (?, '1')`)
    .run(SPEND_TAGS_SEEDED_KEY);
}
