/**
 * Creates every table, index and default row of a fresh database, and brings an older
 * one up to date. Idempotent: CREATE TABLE IF NOT EXISTS, guarded ALTERs and seeding that
 * skips existing rows. Used by `npm run db:init` (src/db/migrate.ts), the test helper and
 * the app itself on its first run (src/db/index.ts, when the database has no tables yet).
 *
 * NOTE: separate from the runtime auto-migrate block in src/db/index.ts, which patches
 * existing deployed databases on boot. Any new column MUST be added in BOTH files.
 */
import { PROVISIONAL_TEXT } from "../lib/provisional-patterns.ts";
import { catalogScopeForEan, isInStoreEan } from "../lib/receipt-items-parser.ts";
import type Database from "better-sqlite3";
import { DEFAULT_CATEGORIES, defaultBudgetPart, defaultCategoriesFor, defaultCategoryKind, normalizeMatchingPattern } from "../config/categories.ts";
import { ensureMonthLock } from "../lib/month-lock-sql.ts";
import { ensureSpendTags } from "../lib/spend-tags-sql.ts";
import { ensureUserAppLocks } from "../lib/user-app-lock-sql.ts";

/** The change log (Settings › Data health › Recent changes). Also run on boot by
 * src/db/index.ts so existing databases get it. */
export const ACTIVITY_LOG_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS activity_log (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    at             TEXT    NOT NULL DEFAULT (datetime('now')),
    user_id        INTEGER REFERENCES users(id) ON DELETE SET NULL,
    kind           TEXT    NOT NULL,
    summary        TEXT    NOT NULL,
    params         TEXT,
    affected_count INTEGER NOT NULL DEFAULT 0,
    refs           TEXT,
    undo_data      TEXT,
    undone_at      TEXT
  );
`;

export function createSchema(sqlite: Database.Database): void {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS categories (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT    NOT NULL,
      "group"     TEXT    NOT NULL,
      budget_type TEXT,
      color       TEXT,
      UNIQUE(name, "group")
    );

    CREATE TABLE IF NOT EXISTS merchants (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      name           TEXT    NOT NULL,
      normalized_key TEXT    NOT NULL UNIQUE,
      icon           TEXT,
      color          TEXT,
      deleted        INTEGER NOT NULL DEFAULT 0,
      default_category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
      created_at     TEXT    DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS merchant_patterns (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      merchant_id INTEGER NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
      pattern     TEXT    NOT NULL,
      match_type  TEXT    NOT NULL DEFAULT 'contains',
      created_at  TEXT    DEFAULT (datetime('now')),
      UNIQUE(merchant_id, pattern)
    );

    CREATE TABLE IF NOT EXISTS transactions (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      date            TEXT    NOT NULL,
      direction       TEXT    NOT NULL,
      type            TEXT    NOT NULL,
      amount          REAL    NOT NULL,
      description     TEXT    NOT NULL,
      raw_description TEXT,
      category_id     INTEGER REFERENCES categories(id) ON DELETE CASCADE,
      merchant_id     INTEGER REFERENCES merchants(id) ON DELETE SET NULL,
      source          TEXT    NOT NULL DEFAULT 'manual',
      import_hash     TEXT    UNIQUE,
      account         TEXT,
      counter_account TEXT,
      notes           TEXT,
      created_at      TEXT    DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS recurring_items (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT    NOT NULL,
      type        TEXT    NOT NULL,
      amount      REAL,
      frequency   TEXT    NOT NULL DEFAULT 'monthly',
      due_day     INTEGER,
      category_id INTEGER REFERENCES categories(id) ON DELETE CASCADE,
      budget_type TEXT,
      active      INTEGER NOT NULL DEFAULT 1,
      notes       TEXT
    );

    CREATE TABLE IF NOT EXISTS savings_goals (
      id                   INTEGER PRIMARY KEY AUTOINCREMENT,
      name                 TEXT    NOT NULL,
      target_amount        REAL    NOT NULL,
      current_amount       REAL    NOT NULL DEFAULT 0,
      monthly_contribution REAL,
      start_date           TEXT,
      end_date             TEXT,
      color                TEXT,
      active               INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS budget_targets (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      year          INTEGER NOT NULL,
      month         INTEGER NOT NULL,
      category_id   INTEGER REFERENCES categories(id) ON DELETE CASCADE,
      target_amount REAL    NOT NULL
    );

    CREATE TABLE IF NOT EXISTS category_rules (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      category_id     INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
      name_pattern    TEXT,
      name_wildcard   INTEGER NOT NULL DEFAULT 1,
      amount          REAL,
      created_at      TEXT DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_transactions_date      ON transactions(date);
    CREATE INDEX IF NOT EXISTS idx_transactions_category  ON transactions(category_id);
    CREATE INDEX IF NOT EXISTS idx_transactions_direction ON transactions(direction);
    CREATE INDEX IF NOT EXISTS idx_category_rules_cat     ON category_rules(category_id);
  `);

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS debts (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      name             TEXT    NOT NULL,
      direction        TEXT    NOT NULL DEFAULT 'owe',
      starting_balance REAL    NOT NULL,
      minimum_payment  REAL    NOT NULL DEFAULT 0,
      -- Optional annual nominal percentage; null = interest-free (lib/debt-interest.ts).
      interest_rate    REAL,
      start_month      TEXT    NOT NULL,
      -- Date starting_balance was true; null reads as start_date (debt-shared.ts).
      balance_date     TEXT,
      color            TEXT,
      notes            TEXT
    );

    CREATE TABLE IF NOT EXISTS debt_recurring (
      debt_id           INTEGER NOT NULL REFERENCES debts(id) ON DELETE CASCADE,
      recurring_item_id INTEGER NOT NULL REFERENCES recurring_items(id) ON DELETE CASCADE,
      PRIMARY KEY (debt_id, recurring_item_id)
    );
  `);

  // Add columns if they don't exist yet (safe on existing DBs)
  try {
    sqlite.exec(`ALTER TABLE transactions ADD COLUMN manually_categorized INTEGER NOT NULL DEFAULT 0`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE category_rules ADD COLUMN name_whole_word INTEGER NOT NULL DEFAULT 0`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE recurring_items ADD COLUMN match_whole_word INTEGER NOT NULL DEFAULT 0`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE category_rules ADD COLUMN direction TEXT`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE category_rules ADD COLUMN amount_min REAL`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE category_rules ADD COLUMN amount_max REAL`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE debts ADD COLUMN category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE categories ADD COLUMN icon TEXT`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE recurring_items ADD COLUMN icon TEXT`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE recurring_items ADD COLUMN icon_color TEXT`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE recurring_items ADD COLUMN match_pattern TEXT`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE recurring_items ADD COLUMN match_amount REAL`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE transactions ADD COLUMN is_reimbursement INTEGER NOT NULL DEFAULT 0`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE transactions ADD COLUMN exclude_from_reports INTEGER NOT NULL DEFAULT 0`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE transactions ADD COLUMN is_manual_transfer INTEGER NOT NULL DEFAULT 0`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE savings_goals ADD COLUMN icon TEXT`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE debts ADD COLUMN icon TEXT`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE debts ADD COLUMN end_month TEXT`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE debts ADD COLUMN start_date TEXT`);
    sqlite.exec(`UPDATE debts SET start_date = start_month || '-01' WHERE start_date IS NULL AND start_month IS NOT NULL`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE debts ADD COLUMN original_amount REAL`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE transactions ADD COLUMN custom_name TEXT`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE categories ADD COLUMN is_default INTEGER NOT NULL DEFAULT 0`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE transactions ADD COLUMN budget_type_override TEXT`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE transactions ADD COLUMN receipt_url TEXT`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE transactions ADD COLUMN receipt_pdf_url TEXT`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE transactions ADD COLUMN receipt_declared_tax REAL`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE transactions ADD COLUMN receipt_cufe TEXT`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE transactions ADD COLUMN receipt_invoice_number TEXT`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE transactions ADD COLUMN receipt_issuer_nit TEXT`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE transactions ADD COLUMN receipt_invoice_date TEXT`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_transactions_receipt_cufe ON transactions(receipt_cufe) WHERE receipt_cufe IS NOT NULL`);
  } catch { /* index already exists */ }
  try {
    sqlite.exec(`ALTER TABLE categories ADD COLUMN config_key TEXT`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE categories ADD COLUMN parent_category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE categories ADD COLUMN exclude_from_spending_row INTEGER NOT NULL DEFAULT 0`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE categories ADD COLUMN is_group INTEGER NOT NULL DEFAULT 0`);
  } catch { /* column already exists */ }
  try {
    // Balance the bank reported after this transaction, when the import mapped such a
    // column. Nullable — pre-existing rows keep no reported balance.
    sqlite.exec(`ALTER TABLE transactions ADD COLUMN reported_balance REAL`);
  } catch { /* column already exists */ }
  try {
    // The AI's category pick from Needs a category, kept until the row gets a category.
    sqlite.exec(`ALTER TABLE transactions ADD COLUMN ai_suggested_category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL`);
  } catch { /* column already exists */ }

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS reimbursements (
      id                           INTEGER PRIMARY KEY AUTOINCREMENT,
      reimbursement_transaction_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
      original_transaction_id      INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
      amount                       REAL    NOT NULL,
      created_at                   TEXT    DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_reimbursements_orig ON reimbursements(original_transaction_id);
    CREATE INDEX IF NOT EXISTS idx_reimbursements_reimb ON reimbursements(reimbursement_transaction_id);
  `);

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS transaction_splits (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      transaction_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
      amount         REAL    NOT NULL,
      category_id    INTEGER REFERENCES categories(id) ON DELETE SET NULL,
      position       INTEGER NOT NULL DEFAULT 0,
      created_at     TEXT    DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_transaction_splits_transaction ON transaction_splits(transaction_id);
    CREATE INDEX IF NOT EXISTS idx_transaction_splits_category ON transaction_splits(category_id);
  `);

  // Retroactively mark existing Tikkie income transactions as reimbursements
  sqlite.exec(`
    UPDATE transactions
    SET is_reimbursement = 1
    WHERE direction = 'income'
      AND (LOWER(description) LIKE '%tikkie%' OR LOWER(raw_description) LIKE '%tikkie%')
  `);

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS budgets (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      amount     REAL    NOT NULL,
      period     TEXT    NOT NULL DEFAULT 'monthly',
      start_day  INTEGER NOT NULL DEFAULT 1,
      active     INTEGER NOT NULL DEFAULT 1,
      created_at TEXT    DEFAULT (datetime('now'))
    );
  `);

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS app_settings (
      key   TEXT PRIMARY KEY,
      value TEXT
    );
  `);

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS financial_month_overrides (
      month      TEXT PRIMARY KEY,
      start_day  INTEGER NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );
  `);

  // ─── Seed categories ──────────────────────────────────────────────────────
  // Sourced from src/config/categories.ts, flagged is_default so the UI treats
  // them as defaults, keyed by config_key. Seeded once, for a brand-new database: after
  // that they're the user's, and src/lib/config-sync.ts never adds or restores any.
  const insertCategory = sqlite.prepare(`
    INSERT OR IGNORE INTO categories (name, "group", budget_type, color, icon, is_default, config_key, is_group)
    VALUES (@name, @kind, @budgetType, @color, @icon, 1, @key, @isGroup)
  `);

  // Seed the default categories, plus their matchingPatterns as real category_rules
  // rows (same shape a user-created rule would have) — this only runs once, for a
  // brand-new database, so later edits to matchingPatterns don't retroactively touch
  // already-seeded rules.
  const insertRule = sqlite.prepare(`
    INSERT INTO category_rules (category_id, name_pattern, name_wildcard, name_whole_word, direction)
    VALUES (?, ?, ?, ?, ?)
  `);
  const seedMany = sqlite.transaction((rows: typeof DEFAULT_CATEGORIES) => {
    for (const row of rows) {
      // An entry without a parentKey is a group.
      const res = insertCategory.run({ ...row, budgetType: defaultBudgetPart(row), kind: defaultCategoryKind(row), isGroup: row.parentKey ? 0 : 1 });
      if (res.changes === 0 || !row.matchingPatterns?.length) continue;
      const categoryId = Number(res.lastInsertRowid);
      for (const raw of row.matchingPatterns) {
        const { pattern, match, direction } = normalizeMatchingPattern(raw);
        insertRule.run(categoryId, pattern, match !== "exact" ? 1 : 0, match === "word" ? 1 : 0, direction);
      }
    }
  });

  // Only seed when the database is brand new (no categories at all), and record that the
  // first-run seed happened: config-sync never seeds defaults again after this.
  const catCount = (sqlite.prepare(`SELECT COUNT(*) as c FROM categories`).get() as { c: number }).c;
  if (catCount === 0) seedMany(defaultCategoriesFor());
  sqlite.prepare(`INSERT OR IGNORE INTO app_settings (key, value) VALUES ('default_categories_seeded', '1')`).run();

  // Link sub-categories to their parents (parentKey -> parent_category_id). config-sync
  // only sets parents for rows IT freshly creates, so when db:init seeds the categories
  // first (as it does in the Docker entrypoint) the parent links would otherwise never be
  // made and every category would render as a top-level one. Nesting is capped at 2 levels,
  // matching config-sync: a parentKey pointing at an entry that itself has a parent is skipped.
  // A category that sits in a group already stays there: the user may have moved it.
  const idByKey = new Map<string, number>();
  for (const r of sqlite.prepare(`SELECT id, config_key FROM categories WHERE config_key IS NOT NULL`).all() as { id: number; config_key: string }[]) {
    idByKey.set(r.config_key, r.id);
  }
  const setParent = sqlite.prepare(`UPDATE categories SET parent_category_id = ? WHERE id = ? AND parent_category_id IS NULL`);
  for (const def of DEFAULT_CATEGORIES) {
    if (!def.parentKey) continue;
    const parent = DEFAULT_CATEGORIES.find((d) => d.key === def.parentKey);
    if (!parent || parent.parentKey) continue;
    const childId = idByKey.get(def.key);
    const parentId = idByKey.get(def.parentKey);
    if (childId && parentId) setParent.run(parentId, childId);
  }

  // ─── Recurring items ─────────────────────────────────────────────────────
  // New users start with no recurring bills/subscriptions/debts — these are added
  // through the UI/onboarding, not seeded here.

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS variable_prognose_overrides (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      category_id     INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
      month           TEXT    NOT NULL,
      override_amount REAL    NOT NULL
    );
  `);

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS vermogen_accounts (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      name         TEXT    NOT NULL,
      type         TEXT    NOT NULL,
      value        REAL    NOT NULL DEFAULT 0,
      color        TEXT,
      notes        TEXT,
      last_updated TEXT,
      active       INTEGER NOT NULL DEFAULT 1,
      created_at   TEXT    DEFAULT (datetime('now'))
    );
  `);

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS vermogen_account_values (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id INTEGER NOT NULL REFERENCES vermogen_accounts(id) ON DELETE CASCADE,
      date       TEXT    NOT NULL,
      value      REAL    NOT NULL,
      created_at TEXT    DEFAULT (datetime('now'))
    );
  `);

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS net_worth_snapshots (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      date         TEXT    NOT NULL UNIQUE,
      net_worth    REAL    NOT NULL,
      total_assets REAL    NOT NULL,
      total_debt   REAL    NOT NULL,
      created_at   TEXT    DEFAULT (datetime('now'))
    );
  `);

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS financial_health_snapshots (
      month        TEXT PRIMARY KEY,
      score        REAL NOT NULL,
      net_worth    REAL,
      savings_rate REAL,
      breakdown    TEXT,
      updated_at   TEXT DEFAULT (datetime('now'))
    );
  `);

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      email         TEXT    NOT NULL UNIQUE,
      name          TEXT    NOT NULL,
      first_name    TEXT,
      last_name     TEXT,
      birthday      TEXT,
      password_hash TEXT    NOT NULL,
      is_admin      INTEGER NOT NULL DEFAULT 0,
      avatar_url    TEXT,
      guide_state   TEXT,
      created_at    TEXT    DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id         TEXT PRIMARY KEY,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
  `);

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS goals (
      id                   INTEGER PRIMARY KEY AUTOINCREMENT,
      goal_type            TEXT    NOT NULL,
      name                 TEXT    NOT NULL,
      target_amount        REAL    NOT NULL DEFAULT 0,
      current_amount       REAL    NOT NULL DEFAULT 0,
      monthly_contribution REAL,
      category_id          INTEGER REFERENCES categories(id) ON DELETE SET NULL,
      recurrence           TEXT    NOT NULL DEFAULT 'none',
      start_date           TEXT,
      end_date             TEXT,
      color                TEXT,
      icon                 TEXT,
      active               INTEGER NOT NULL DEFAULT 1,
      created_at           TEXT    DEFAULT (datetime('now'))
    );
  `);

  try {
    sqlite.exec(`ALTER TABLE transactions ADD COLUMN goal_id INTEGER REFERENCES goals(id) ON DELETE SET NULL`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE recurring_items ADD COLUMN friendly_name TEXT`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE transactions ADD COLUMN recurring_item_id INTEGER REFERENCES recurring_items(id) ON DELETE SET NULL`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE recurring_items ADD COLUMN match_amount_min REAL`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE recurring_items ADD COLUMN match_amount_max REAL`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE recurring_items ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE recurring_items ADD COLUMN signature TEXT`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE recurring_items ADD COLUMN dismissed INTEGER NOT NULL DEFAULT 0`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE recurring_items ADD COLUMN start_date TEXT`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE recurring_items ADD COLUMN end_date TEXT`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE recurring_items ADD COLUMN shared_reimbursed_amount REAL`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE recurring_items ADD COLUMN shared_with_count INTEGER`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE transactions ADD COLUMN shared_with_count INTEGER`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE recurring_items ADD COLUMN is_reimbursement INTEGER NOT NULL DEFAULT 0`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE recurring_items ADD COLUMN plan_total REAL`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE recurring_items ADD COLUMN plan_parts INTEGER`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE recurring_items ADD COLUMN paused INTEGER NOT NULL DEFAULT 0`);
  } catch { /* column already exists */ }
  try {
    // The month a salary paid in the last days of the month is available in, and whether
    // the owner set it by hand (lib/funding-month.ts).
    sqlite.exec(`ALTER TABLE transactions ADD COLUMN funds_month TEXT`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE transactions ADD COLUMN funds_month_manual INTEGER NOT NULL DEFAULT 0`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE recurring_items ADD COLUMN funding_mode TEXT`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE recurring_items ADD COLUMN alt_match_patterns TEXT`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE users ADD COLUMN first_name TEXT`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE users ADD COLUMN last_name TEXT`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE users ADD COLUMN birthday TEXT`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE users ADD COLUMN totp_secret TEXT`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE users ADD COLUMN totp_backup_codes TEXT`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE users ADD COLUMN auth_background TEXT`);
  } catch { /* column already exists */ }
  try {
    // DEFAULT 1: existing rows (users who onboarded before this column existed) are
    // already fully onboarded — only a brand-new /api/onboarding signup explicitly
    // inserts 0, and only the wizard's "Finish" step flips it back to 1.
    sqlite.exec(`ALTER TABLE users ADD COLUMN onboarding_complete INTEGER NOT NULL DEFAULT 1`);
  } catch { /* column already exists */ }

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS mfa_challenges (
      id           TEXT PRIMARY KEY,
      user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      remember_me  INTEGER NOT NULL DEFAULT 0,
      redirect_to  TEXT,
      attempts     INTEGER NOT NULL DEFAULT 0,
      expires_at   TEXT NOT NULL,
      created_at   TEXT DEFAULT (datetime('now'))
    );
  `);

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS bill_payments (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      recurring_item_id INTEGER NOT NULL REFERENCES recurring_items(id) ON DELETE CASCADE,
      month             TEXT    NOT NULL,
      transaction_id    INTEGER REFERENCES transactions(id) ON DELETE SET NULL,
      amount            REAL,
      paid_at           TEXT DEFAULT (datetime('now')),
      UNIQUE(recurring_item_id, month)
    );
  `);

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS bill_skips (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      recurring_item_id INTEGER NOT NULL REFERENCES recurring_items(id) ON DELETE CASCADE,
      month             TEXT    NOT NULL,
      created_at        TEXT DEFAULT (datetime('now')),
      UNIQUE(recurring_item_id, month)
    );
  `);

  try {
    sqlite.exec(`ALTER TABLE banks ADD COLUMN include_in_net_worth INTEGER NOT NULL DEFAULT 0`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE banks ADD COLUMN overdraft_limit REAL`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE vermogen_accounts ADD COLUMN include_in_net_worth INTEGER NOT NULL DEFAULT 1`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE vermogen_accounts ADD COLUMN icon TEXT`);
  } catch { /* column already exists */ }

  try {
    sqlite.exec(`ALTER TABLE transactions ADD COLUMN merchant_id INTEGER REFERENCES merchants(id) ON DELETE SET NULL`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE merchants ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0`);
  } catch { /* column already exists */ }
  sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_transactions_merchant ON transactions(merchant_id)`);

  sqlite.exec(BANK_CONNECTION_TABLES_SQL);
  sqlite.exec(ACTIVITY_LOG_TABLE_SQL);
  sqlite.exec(INVITES_TABLE_SQL);
  sqlite.exec(RECURRING_SUGGESTIONS_TABLE_SQL);
  sqlite.exec(DEBT_PAYMENTS_TABLE_SQL);
  sqlite.exec(NOTIFICATION_TABLES_SQL);
  sqlite.exec(IDEMPOTENCY_KEYS_TABLE_SQL);
  try {
    sqlite.exec(`ALTER TABLE banks ADD COLUMN match_names TEXT`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE vermogen_accounts ADD COLUMN account_number TEXT`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE vermogen_accounts ADD COLUMN match_names TEXT`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE transactions ADD COLUMN transfer_pair_id INTEGER REFERENCES transactions(id) ON DELETE SET NULL`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE transactions ADD COLUMN not_transfer INTEGER NOT NULL DEFAULT 0`);
  } catch { /* column already exists */ }
  // 1.17.0: the debt a movement belongs to, and the bank alert a recorded row answers for.
  try {
    sqlite.exec(`ALTER TABLE transactions ADD COLUMN debt_id INTEGER REFERENCES debts(id) ON DELETE SET NULL`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE transactions ADD COLUMN alert_fingerprint TEXT`);
  } catch { /* column already exists */ }
  // Optional time of day (YYYY-MM-DDTHH:MM) supplied by bank alerts or future phone
  // notifications, used by lib/transfer-pairs.ts to match within a few minutes.
  try {
    sqlite.exec(`ALTER TABLE transactions ADD COLUMN occurred_at TEXT`);
  } catch { /* column already exists */ }
  // Foreign-currency alert conversion (lib/fx-trm.ts): original amount/currency and the
  // TRM that produced `amount`. Nullable; domestic rows keep NULL.
  try {
    sqlite.exec(`ALTER TABLE transactions ADD COLUMN original_amount REAL`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE transactions ADD COLUMN original_currency TEXT`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE transactions ADD COLUMN fx_rate REAL`);
  } catch { /* column already exists */ }
  try {
    sqlite.exec(`ALTER TABLE transactions ADD COLUMN fx_rate_date TEXT`);
  } catch { /* column already exists */ }
  sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_transactions_debt ON transactions(debt_id)`);
  sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_transactions_alert ON transactions(alert_fingerprint)`);
  addDebtTermAndCardColumns(sqlite);
  addBalanceColumns(sqlite);
  addBankHolderColumn(sqlite);
  addDebtLoanColumns(sqlite);
  // 1.12.0: fixed or variable amount; every existing item stays fixed (lib/amount-mode.ts).
  try {
    sqlite.exec(`ALTER TABLE recurring_items ADD COLUMN amount_mode TEXT NOT NULL DEFAULT 'fixed'`);
  } catch { /* column already exists */ }
  sqlite.exec(CARD_COSTS_TABLE_SQL);
  sqlite.exec(DEBT_BANK_VALUES_TABLE_SQL);
  sqlite.exec(CARD_STATEMENTS_TABLE_SQL);
  // 1.14.0: payroll statements ("Mi nómina"), see PAYSLIP_TABLES_SQL below.
  sqlite.exec(PAYSLIP_TABLES_SQL);
  // 1.33.0: the originals of imported statements (statement_files).
  sqlite.exec(STATEMENT_FILES_TABLE_SQL);
  // 1.36.0: dismissed proactive anomaly findings (lib/anomalies.ts).
  sqlite.exec(ANOMALY_DISMISSALS_TABLE_SQL);
  // 1.41.0: confirmed payday assistant plans per cycle (lib/payday-plan.ts).
  sqlite.exec(PAYDAY_PLANS_TABLE_SQL);
  sqlite.exec(PHONE_CAPTURE_TABLES_SQL);
  addPhoneAdColumn(sqlite);
  addBankReadColumn(sqlite);
  ensureProvisionalCharges(sqlite);
  // 1.55.0: alert fingerprints claimed by one movement (lib/recorded-alerts.ts).
  sqlite.exec(ALERT_CLAIMS_TABLE_SQL);
  // 1.57.0: optional native OIDC sign-in (lib/oidc.ts).
  sqlite.exec(OIDC_TABLES_SQL);
  // 1.59.0: receipt line items and the local product catalog.
  sqlite.exec(RECEIPT_ITEM_TABLES_SQL);
  migrateProductCatalogScope(sqlite);
  // 1.39.0: "For" spend tags (table, FK columns, indexes and single generic Household seed).
  ensureSpendTags(sqlite);
  // 1.24.0: month close and the lock triggers. After every table and backfill, so a
  // fresh database gets the tables and triggers once, idempotently.
  ensureMonthLock(sqlite);
  ensureUserAppLocks(sqlite);
}

/**
 * 1.11.0: how a debt is repaid (lib/debt-terms.ts) and a credit card's limit and days.
 * Additive only: the defaults keep every existing debt on the maths it had, and a card's
 * overdraft limit is copied to its credit limit, the original left in place. Also run on
 * boot by src/db/index.ts.
 */
export function addDebtTermAndCardColumns(sqlite: Database.Database): void {
  const columns = (table: string) => (sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
  /** True when the column was just added. A table that doesn't exist yet is skipped. */
  const add = (table: string, column: string, definition: string): boolean => {
    const existing = columns(table);
    if (existing.length === 0 || existing.includes(column)) return false;
    sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    return true;
  };
  sqlite.transaction(() => {
    add("debts", "first_payment_month", "TEXT");
    add("debts", "rate_type", "TEXT NOT NULL DEFAULT 'fixed'");
    add("debts", "rate_history", "TEXT");
    add("debts", "instalment_type", "TEXT NOT NULL DEFAULT 'fixed'");
add("debts", "from_movements", "INTEGER NOT NULL DEFAULT 0");
    add("banks", "statement_day", "INTEGER");
    add("banks", "payment_due_day", "INTEGER");
    if (add("banks", "credit_limit", "REAL")) {
      sqlite.exec(`UPDATE banks SET credit_limit = overdraft_limit WHERE card_type = 'creditcard' AND overdraft_limit > 0`);
    }
  })();
}

/**
 * What knowing real balances needs. Additive only: every new column starts at what keeps
 * the old behaviour. Also run on boot by src/db/index.ts.
 */
export function addBalanceColumns(sqlite: Database.Database): void {
  const columns = (table: string) => (sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
  const add = (table: string, column: string, definition: string) => {
    const existing = columns(table);
    if (existing.length > 0 && !existing.includes(column)) sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  };
  sqlite.transaction(() => {
    add("banks", "starting_includes_day", "INTEGER");
    add("banks", "starting_after_id", "INTEGER");
    add("banks", "net_worth_excluded", "INTEGER NOT NULL DEFAULT 0");
    add("debts", "bank_id", "INTEGER REFERENCES banks(id) ON DELETE SET NULL");
    sqlite.exec(`CREATE TABLE IF NOT EXISTS bank_reported_balances (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      bank_id    INTEGER NOT NULL REFERENCES banks(id) ON DELETE CASCADE,
      date       TEXT    NOT NULL,
      balance    REAL    NOT NULL,
      source     TEXT,
      occurred_at TEXT,
      created_at TEXT    DEFAULT (datetime('now')),
      UNIQUE(bank_id, date)
    )`);
    add("bank_reported_balances", "source", "TEXT");
    add("bank_reported_balances", "occurred_at", "TEXT");
    sqlite.exec(`CREATE TABLE IF NOT EXISTS goal_month_overrides (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      goal_id         INTEGER NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
      month           TEXT    NOT NULL,
      override_amount REAL    NOT NULL,
      UNIQUE(goal_id, month)
    )`);
  })();
}

/**
 * 1.25.0: the optional holder of a bank account (one household member, or NULL for a
 * joint account). Additive only, idempotent, and leaves the closed-month triggers in
 * place (ALTER TABLE banks never rebuilds transactions or DROP/CREATEs a trigger).
 */
export function addBankHolderColumn(sqlite: Database.Database): void {
  const existing = (sqlite.prepare("PRAGMA table_info(banks)").all() as { name: string }[]).map((c) => c.name);
  if (existing.length > 0 && !existing.includes("holder_user_id")) {
    sqlite.exec(`ALTER TABLE banks ADD COLUMN holder_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL`);
  }
}

/**
 * Loans with a contracted term, insurance/charges inside the instalment and the bank's
 * own reported payment, plus the documents attached to a debt. Additive only: existing
 * debts get term_months NULL, monthly_charges 0 and reported_payment NULL, which keeps
 * the maths they had. Also run on boot by src/db/index.ts.
 */
export function addDebtLoanColumns(sqlite: Database.Database): void {
  const columns = (table: string) => (sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
  const add = (table: string, column: string, definition: string) => {
    const existing = columns(table);
    if (existing.length > 0 && !existing.includes(column)) sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  };
  sqlite.transaction(() => {
    add("debts", "term_months", "INTEGER");
    add("debts", "monthly_charges", "REAL NOT NULL DEFAULT 0");
    add("debts", "reported_payment", "REAL");
    sqlite.exec(DEBT_DOCUMENTS_TABLE_SQL);
  })();
}

// Documents attached to a debt (contract, insurance policy, statements). Metadata in
// SQLite; the files live under the data dir next to receipts. Shared with the runtime
// auto-migrate in src/db/index.ts.
export const DEBT_DOCUMENTS_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS debt_documents (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    debt_id       INTEGER NOT NULL REFERENCES debts(id) ON DELETE CASCADE,
    filename      TEXT    NOT NULL,
    original_name TEXT    NOT NULL,
    mime_type     TEXT    NOT NULL,
    size          INTEGER NOT NULL,
    created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_debt_documents_debt ON debt_documents(debt_id);
`;

// Notifications (/notifications) and the devices that get them as a push (Settings ›
// Notifications), see src/lib/notifications.ts and src/lib/push.ts. Shared with the
// runtime auto-migrate in src/db/index.ts.
export const NOTIFICATION_TABLES_SQL = `
  CREATE TABLE IF NOT EXISTS notifications (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind       TEXT    NOT NULL,
    subject    TEXT    NOT NULL,
    day        TEXT    NOT NULL,
    title      TEXT    NOT NULL,
    body       TEXT    NOT NULL,
    params     TEXT,
    href       TEXT,
    created_at TEXT    NOT NULL DEFAULT (datetime('now')),
    read_at    TEXT,
    cleared_at TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS notifications_dedupe ON notifications(user_id, kind, subject, day);
  CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, id);
  CREATE TABLE IF NOT EXISTS push_subscriptions (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    endpoint     TEXT    NOT NULL UNIQUE,
    keys         TEXT    NOT NULL,
    label        TEXT,
    locale       TEXT,
    created_at   TEXT    NOT NULL DEFAULT (datetime('now')),
    last_used_at TEXT,
    failed_at    TEXT
  );
`;

// Payments recorded on a debt by hand (Plan › Debts): "extra" is an extra or lump-sum
// payment that lowers the balance (see debtBalance in app/debts/debt-shared.ts);
// "minimum" marks this month's minimum as paid for a debt no recurring bill pays (a
// status only: the unlinked payoff model already counts every scheduled minimum).
// Shared with the runtime auto-migrate in src/db/index.ts.
export const DEBT_PAYMENTS_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS debt_payments (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    debt_id    INTEGER NOT NULL REFERENCES debts(id) ON DELETE CASCADE,
    kind       TEXT    NOT NULL DEFAULT 'extra',
    date       TEXT    NOT NULL,
    amount     REAL    NOT NULL,
    note       TEXT,
    created_at TEXT    DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_debt_payments_debt ON debt_payments(debt_id);
`;

// The bank's own payoff figure of a loan on a date (see src/lib/debt-bank-value.ts).
// Shared with the runtime auto-migrate in src/db/index.ts.
export const DEBT_BANK_VALUES_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS debt_bank_values (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    debt_id    INTEGER NOT NULL REFERENCES debts(id) ON DELETE CASCADE,
    date       TEXT    NOT NULL,
    amount     REAL    NOT NULL,
    created_at TEXT    DEFAULT (datetime('now'))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_debt_bank_values_day ON debt_bank_values(debt_id, date);
`;

// The summary of an imported card statement, one per card and cut date; a re-import
// replaces it. `instalments` is the JSON list of its deferred purchases (card-obligation.ts).
// Shared with the runtime auto-migrate in src/db/index.ts.
export const CARD_STATEMENTS_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS card_statements (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    bank_id         INTEGER NOT NULL REFERENCES banks(id) ON DELETE CASCADE,
    cut_date        TEXT    NOT NULL,
    period_from     TEXT,
    pay_by_date     TEXT    NOT NULL,
    total_payment   REAL    NOT NULL,
    minimum_payment REAL,
    credit_limit    REAL,
    available       REAL,
    instalments     TEXT    NOT NULL DEFAULT '[]',
    created_at      TEXT    DEFAULT (datetime('now'))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_card_statements_cut ON card_statements(bank_id, cut_date);
`;

// What the recurring detector found, waiting for Accept / Not a bill (see
// src/lib/recurring-suggestions.ts). Also run on boot by src/db/index.ts.
export const RECURRING_SUGGESTIONS_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS recurring_suggestions (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    signature         TEXT    NOT NULL UNIQUE,
    group_key         TEXT    NOT NULL,
    status            TEXT    NOT NULL DEFAULT 'pending',
    name              TEXT    NOT NULL,
    type              TEXT    NOT NULL,
    frequency         TEXT    NOT NULL,
    due_day           INTEGER,
    start_date        TEXT,
    amount            REAL,
    amount_min        REAL,
    amount_max        REAL,
    match_pattern     TEXT    NOT NULL,
    match_amount      REAL,
    match_amount_min  REAL,
    match_amount_max  REAL,
    budget_type       TEXT,
    merchant_id       INTEGER REFERENCES merchants(id) ON DELETE SET NULL,
    occurrences       INTEGER NOT NULL DEFAULT 0,
    first_date        TEXT,
    last_date         TEXT,
    confidence        REAL    NOT NULL DEFAULT 0,
    curated           INTEGER NOT NULL DEFAULT 0,
    transaction_ids   TEXT,
    recurring_item_id INTEGER REFERENCES recurring_items(id) ON DELETE SET NULL,
    was_active        INTEGER NOT NULL DEFAULT 0,
    created_at        TEXT    DEFAULT (datetime('now')),
    updated_at        TEXT    DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_recurring_suggestions_status ON recurring_suggestions(status);
`;

// Invites (Settings › Users): sign-up is closed once the first user exists, so a new
// person joins through a link carrying one of these tokens (see src/lib/invites.ts).
// Also run on boot by src/db/index.ts so existing databases get it.
export const INVITES_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS invites (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    token      TEXT    NOT NULL UNIQUE,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    expires_at TEXT    NOT NULL,
    used_at    TEXT,
    used_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT    DEFAULT (datetime('now'))
  );
`;

// Idempotency keys for the offline outbox (POST /api/transactions with an
// Idempotency-Key header, see src/db/schema.ts idempotencyKeys and
// src/lib/offline-outbox.ts). Shared with the runtime auto-migrate in src/db/index.ts.
export const IDEMPOTENCY_KEYS_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS idempotency_keys (
    key           TEXT    NOT NULL,
    user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status        INTEGER NOT NULL,
    response_body TEXT    NOT NULL,
    created_at    TEXT    NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, key)
  );
  CREATE INDEX IF NOT EXISTS idx_idempotency_keys_created ON idempotency_keys(created_at);
`;

// 1.13.0: a credit card's rates and fees (src/lib/card-costs-store.ts). A new table, so
// nothing that exists is touched. Shared with the runtime auto-migrate in src/db/index.ts.
export const CARD_COSTS_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS card_costs (
    bank_id       INTEGER PRIMARY KEY REFERENCES banks(id) ON DELETE CASCADE,
    rate_single   REAL,
    rate_deferred REAL,
    rate_advance  REAL,
    rate_transfer REAL,
    rate_late     REAL,
    advance_fees  TEXT,
    monthly_fee   REAL,
    method        TEXT NOT NULL DEFAULT 'constant_capital',
    updated_on    TEXT NOT NULL
  );
`;

// Bank connection (Enable Banking): one row per bank consent, one per account it gave
// access to. Shared with the runtime auto-migrate in src/db/index.ts.
export const BANK_CONNECTION_TABLES_SQL = `  CREATE TABLE IF NOT EXISTS bank_connections (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    aspsp_name     TEXT    NOT NULL,
    aspsp_country  TEXT    NOT NULL,
    session_id     TEXT    NOT NULL UNIQUE,
    valid_until    TEXT    NOT NULL,
    status         TEXT    NOT NULL DEFAULT 'active',
    last_synced_at TEXT,
    last_result    TEXT,
    import_from    TEXT,
    created_at     TEXT    DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS bank_connection_accounts (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    connection_id    INTEGER NOT NULL REFERENCES bank_connections(id) ON DELETE CASCADE,
    account_uid      TEXT    NOT NULL,
    iban             TEXT,
    name             TEXT,
    currency         TEXT,
    cash_account_type TEXT,
    bank_id          INTEGER REFERENCES banks(id) ON DELETE SET NULL,
    mapped           INTEGER NOT NULL DEFAULT 0,
    last_synced_date TEXT,
    UNIQUE(connection_id, account_uid)
  );
`;

// 1.14.0: payroll statements ("Mi nómina"): a desprendible de nómina uploaded as a PDF
// (src/lib/payslip-parser.ts) or typed by hand, shown on the /payslips page
// (src/lib/payslip-store.ts). One payslip per user per printed period per document type
// (the unique index; a second save for the same period and type replaces the first,
// after confirmation — a prima of the same period as the salary coexists with it, 1.22.0),
// with its concept lines as printed. `shared` is false by default: the household doesn't
// see a payslip until its owner turns sharing on. No employee ID number and no account
// number are stored — only the employer's name, the period and the money concepts.
// 1.22.0 adds the document type, the pay date the income was booked on, the income
// movement this payslip registered or linked (income_created says whether it CREATED the
// movement, so deleting the payslip can offer to remove it — a merely linked movement is
// never touched), and payslip_files: the original PDF (and later attachments) under the
// data dir, served authenticated like the debt documents. Shared with the runtime
// auto-migrate in src/db/index.ts.
export const PAYSLIP_TABLES_SQL = `
  CREATE TABLE IF NOT EXISTS payslips (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    period_from     TEXT,
    period_to       TEXT,
    employer        TEXT,
    total_earned    REAL,
    total_deducted  REAL,
    net_paid        REAL,
    document_type   TEXT    NOT NULL DEFAULT 'salary',
    pay_date        TEXT,
    income_transaction_id INTEGER REFERENCES transactions(id) ON DELETE SET NULL,
    income_created  INTEGER NOT NULL DEFAULT 0,
    source          TEXT    NOT NULL DEFAULT 'pdf',
    file_name       TEXT,
    shared          INTEGER NOT NULL DEFAULT 0,
    created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at      TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS payslips_user_period_type_unique ON payslips(user_id, period_from, period_to, document_type);
  CREATE INDEX IF NOT EXISTS idx_payslips_user ON payslips(user_id);
  CREATE TABLE IF NOT EXISTS payslip_lines (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    payslip_id  INTEGER NOT NULL REFERENCES payslips(id) ON DELETE CASCADE,
    position    INTEGER NOT NULL DEFAULT 0,
    name        TEXT    NOT NULL,
    quantity    REAL,
    unit_value  REAL,
    earned      REAL,
    deducted    REAL
  );
  CREATE INDEX IF NOT EXISTS idx_payslip_lines_payslip ON payslip_lines(payslip_id);
  CREATE TABLE IF NOT EXISTS payslip_files (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    payslip_id    INTEGER NOT NULL REFERENCES payslips(id) ON DELETE CASCADE,
    filename      TEXT    NOT NULL,
    original_name TEXT    NOT NULL,
    mime_type     TEXT    NOT NULL,
    size          INTEGER NOT NULL,
    created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_payslip_files_payslip ON payslip_files(payslip_id);
`;

// 1.33.0: the original of every imported statement (bank CSV/XLSX/PDF, savings and card
// statements, multi-file import), stored under the data dir like the payslip originals
// (src/lib/statement-files.ts). Metadata only; deduplicated by content hash. Shared with
// the runtime auto-migrate in src/db/index.ts.
export const STATEMENT_FILES_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS statement_files (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id       INTEGER REFERENCES users(id) ON DELETE SET NULL,
    bank_id       INTEGER REFERENCES banks(id) ON DELETE SET NULL,
    account       TEXT,
    filename      TEXT    NOT NULL,
    original_name TEXT    NOT NULL,
    mime_type     TEXT    NOT NULL,
    size          INTEGER NOT NULL,
    sha256        TEXT    NOT NULL,
    period_from   TEXT,
    period_to     TEXT,
    added_count   INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS statement_files_sha256_unique ON statement_files(sha256);
`;

// 1.36.0: dismissed proactive review findings ("It's fine" on Home, lib/anomalies.ts).
// Shared with the runtime auto-migrate in src/db/index.ts.
export const ANOMALY_DISMISSALS_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS anomaly_dismissals (
    key          TEXT    PRIMARY KEY,
    kind         TEXT    NOT NULL,
    dismissed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    dismissed_at TEXT    NOT NULL DEFAULT (datetime('now'))
  );
`;

// 1.48.0: phones that forward their payment notifications, and what they sent. Collected
// only: nothing here is a transaction (lib/phone-capture.ts).
// Shared with the runtime auto-migrate in src/db/index.ts.
/** 1.52.0: charges not final yet. Created once, marking the recent ones an alert stored. */
export function ensureProvisionalCharges(sqlite: Database.Database): void {
  const exists = sqlite.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'provisional_charges'`).get();
  // 1.53.0 also marks what was typed in by hand; a table made before it gets that once.
  if (exists && sqlite.prepare(`SELECT 1 FROM app_settings WHERE key = 'provisional_hand_marked'`).get()) return;
  sqlite.transaction(() => {
    if (!exists) {
      sqlite.exec(`CREATE TABLE provisional_charges (
        transaction_id INTEGER PRIMARY KEY REFERENCES transactions(id) ON DELETE CASCADE,
        created_at     TEXT    NOT NULL DEFAULT (datetime('now'))
      )`);
    }
    // Not the alerts of an existing table: those were marked, and some answered since.
    const sources = exists ? `'manual'` : `'bank', 'manual'`;
    const recent = sqlite
      .prepare(`SELECT id, description FROM transactions WHERE source IN (${sources}) AND direction = 'expense' AND COALESCE(exclude_from_reports, 0) = 0 AND date >= date('now', '-30 days')`)
      .all() as { id: number; description: string }[];
    const mark = sqlite.prepare(`INSERT OR IGNORE INTO provisional_charges (transaction_id) VALUES (?)`);
    for (const row of recent) if (PROVISIONAL_TEXT.test(row.description)) mark.run(row.id);
    sqlite.prepare(`INSERT OR IGNORE INTO app_settings (key, value) VALUES ('provisional_hand_marked', '1')`).run();
  })();
}

// 1.55.0: every bank-alert fingerprint a recorded movement answers for, so one movement
// can be claimed by an e-mail and an SMS copy with different fingerprints without losing
// either. Shared with the runtime auto-migrate in src/db/index.ts.
export const ALERT_CLAIMS_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS alert_claims (
    fingerprint     TEXT    PRIMARY KEY,
    transaction_id  INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    account         TEXT,
    direction       TEXT,
    amount          REAL,
    occurred_at     TEXT,
    description     TEXT,
    counter_account TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_alert_claims_lookup ON alert_claims(account, direction, occurred_at);
  CREATE INDEX IF NOT EXISTS idx_alert_claims_tx ON alert_claims(transaction_id);
`;

// 1.57.0: optional native OIDC sign-in with PKCE (lib/oidc.ts and the routes under
// src/app/api/auth/oidc). A linked subject per user, plus single-use authorization
// states bound to the browser's oidc_bind cookie. Shared with the runtime auto-migrate
// in src/db/index.ts.
export const OIDC_TABLES_SQL = `
  CREATE TABLE IF NOT EXISTS oidc_identities (
    issuer    TEXT    NOT NULL,
    subject   TEXT    NOT NULL,
    user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email     TEXT,
    linked_at TEXT    NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (issuer, subject)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS oidc_identities_user_issuer_unique ON oidc_identities(user_id, issuer);
  CREATE TABLE IF NOT EXISTS oidc_states (
    state         TEXT PRIMARY KEY,
    mode          TEXT NOT NULL CHECK (mode IN ('login', 'link')),
    user_id       INTEGER REFERENCES users(id) ON DELETE CASCADE,
    code_verifier TEXT NOT NULL,
    nonce         TEXT NOT NULL,
    bind_hash     TEXT NOT NULL,
    redirect_to   TEXT,
    expires_at    TEXT NOT NULL,
    created_at    TEXT DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_oidc_states_expires ON oidc_states(expires_at);
`;

// 1.59.0: receipt line items and the local EAN-13 product dictionary
// (lib/receipt-items-parser.ts, lib/receipt-digitize.ts). Shared with the runtime
// auto-migrate in src/db/index.ts.
export const RECEIPT_ITEM_TABLES_SQL = `
  CREATE TABLE IF NOT EXISTS receipt_items (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    transaction_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    position       INTEGER NOT NULL DEFAULT 0,
    ean_code       TEXT,
    raw_name       TEXT    NOT NULL,
    product_name   TEXT    NOT NULL,
    quantity       REAL    NOT NULL DEFAULT 1,
    unit           TEXT,
    unit_price     REAL,
    discount       REAL    NOT NULL DEFAULT 0,
    total          REAL    NOT NULL,
    tax_rate       REAL,
    needs_review   INTEGER NOT NULL DEFAULT 0,
    review_reason  TEXT,
    created_at     TEXT    DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_receipt_items_transaction ON receipt_items(transaction_id);
  CREATE INDEX IF NOT EXISTS idx_receipt_items_ean ON receipt_items(ean_code);
  CREATE TABLE IF NOT EXISTS product_catalog (
    scope        TEXT NOT NULL DEFAULT '',
    ean_code     TEXT NOT NULL,
    product_name TEXT NOT NULL,
    brand        TEXT,
    unit         TEXT,
    size_value   REAL,
    updated_at   TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (scope, ean_code)
  );
`;

/**
 * 1.62.0: rebuilds a legacy product_catalog keyed only by ean_code into a composite
 * (scope, ean_code) key. Global EANs get scope ""; in-store EANs (200-299) get the unique
 * scope of the transactions referencing them, or "" when ambiguous or unreferenced.
 */
export function migrateProductCatalogScope(sqlite: Database.Database): void {
  const columns = sqlite.prepare(`PRAGMA table_info(product_catalog)`).all() as { name: string }[];
  if (columns.length === 0 || columns.some((c) => c.name === "scope")) return;

  const hasReceiptItems = !!sqlite
    .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'receipt_items'`)
    .get();
  const hasTransactions = !!sqlite
    .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'transactions'`)
    .get();

  sqlite.transaction(() => {
    sqlite.exec(`
      CREATE TABLE product_catalog_new (
        scope        TEXT NOT NULL DEFAULT '',
        ean_code     TEXT NOT NULL,
        product_name TEXT NOT NULL,
        brand        TEXT,
        unit         TEXT,
        size_value   REAL,
        updated_at   TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (scope, ean_code)
      )
    `);
    const rows = sqlite
      .prepare(`SELECT ean_code, product_name, brand, unit, size_value, updated_at FROM product_catalog`)
      .all() as {
        ean_code: string;
        product_name: string;
        brand: string | null;
        unit: string | null;
        size_value: number | null;
        updated_at: string;
      }[];
    const insert = sqlite.prepare(`
      INSERT INTO product_catalog_new (scope, ean_code, product_name, brand, unit, size_value, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const findReferencing = hasReceiptItems && hasTransactions
      ? sqlite.prepare(`
          SELECT DISTINCT t.description, m.name AS merchant
          FROM receipt_items ri
          JOIN transactions t ON t.id = ri.transaction_id
          LEFT JOIN merchants m ON m.id = t.merchant_id
          WHERE ri.ean_code = ?
        `)
      : null;

    for (const row of rows) {
      let scope = "";
      if (isInStoreEan(row.ean_code) && findReferencing) {
        const scopes = new Set<string>();
        for (const tx of findReferencing.all(row.ean_code) as { description: string; merchant: string | null }[]) {
          scopes.add(catalogScopeForEan(row.ean_code, { merchant: tx.merchant, description: tx.description }));
        }
        if (scopes.size === 1) scope = [...scopes][0];
      }
      insert.run(scope, row.ean_code, row.product_name, row.brand, row.unit, row.size_value, row.updated_at);
    }
    sqlite.exec(`
      DROP TABLE product_catalog;
      ALTER TABLE product_catalog_new RENAME TO product_catalog;
    `);
  })();
}

/** 1.54.0: whether the ingest service is done with a bank SMS. */
export function addBankReadColumn(sqlite: Database.Database): void {
  const columns = sqlite.prepare(`PRAGMA table_info(captured_notifications)`).all() as { name: string }[];
  if (!columns.some((column) => column.name === "bank_read")) sqlite.exec(`ALTER TABLE captured_notifications ADD COLUMN bank_read INTEGER NOT NULL DEFAULT 0`);
}

/** 1.50.0: what the model said about a notification; added to tables made before it. */
export function addPhoneAdColumn(sqlite: Database.Database): void {
  const columns = sqlite.prepare(`PRAGMA table_info(captured_notifications)`).all() as { name: string }[];
  if (!columns.some((column) => column.name === "model_ad")) sqlite.exec(`ALTER TABLE captured_notifications ADD COLUMN model_ad INTEGER`);
}

export const PHONE_CAPTURE_TABLES_SQL = `
  CREATE TABLE IF NOT EXISTS capture_devices (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash   TEXT    NOT NULL UNIQUE,
    created_at   TEXT    NOT NULL DEFAULT (datetime('now')),
    last_seen_at TEXT,
    -- Set instead of deleting the row: who paired which phone, and until when.
    revoked_at   TEXT
  );
  CREATE TABLE IF NOT EXISTS captured_notifications (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id   INTEGER NOT NULL REFERENCES capture_devices(id) ON DELETE CASCADE,
    app         TEXT    NOT NULL,
    app_label   TEXT    NOT NULL,
    title       TEXT    NOT NULL,
    body        TEXT    NOT NULL,
    model_ad    INTEGER,
    bank_read   INTEGER NOT NULL DEFAULT 0,
    posted_at   TEXT    NOT NULL,
    received_at TEXT    NOT NULL DEFAULT (datetime('now')),
    fingerprint TEXT    NOT NULL UNIQUE
  );
`;

// 1.41.0: confirmed payday assistant plans, one row per cycle (lib/payday-plan.ts).
// Shared with the runtime auto-migrate in src/db/index.ts.
export const PAYDAY_PLANS_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS payday_plans (
    cycle_since       TEXT    PRIMARY KEY,
    cycle_until       TEXT    NOT NULL,
    funds_month       TEXT    NOT NULL,
    cushion_goal_id   INTEGER REFERENCES goals(id) ON DELETE SET NULL,
    cushion_amount    REAL    NOT NULL DEFAULT 0,
    extra_debt_id     INTEGER REFERENCES debts(id) ON DELETE SET NULL,
    extra_debt_amount REAL    NOT NULL DEFAULT 0,
    confirmed_by      INTEGER REFERENCES users(id) ON DELETE SET NULL,
    confirmed_at      TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at        TEXT    NOT NULL DEFAULT (datetime('now'))
  );
`;
