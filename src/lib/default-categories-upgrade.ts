import type { Database } from "better-sqlite3";
import {
  DEFAULT_CATEGORIES,
  DEFAULT_CATEGORY_BATCHES,
  defaultBudgetPart,
  defaultCategoriesFor,
  defaultCategoryKind,
  type DefaultCategory,
} from "@/config/categories";
import type { CategoryRule } from "@/db/schema";
import { matchRules } from "@/lib/apply-rules";
import type { BudgetPart } from "@/lib/budget-parts";
import { findNameConflict } from "@/lib/category-name-conflict";
import { findByDefaultName, findDefaultGroup, defaultNames, getSetting, insertRules, loadCategoryRows, seedRules, setSetting, type CategoryRow, type SeedRule } from "@/lib/category-store";
import { defaultCategoryNames, getCategoryNamesLocale } from "@/lib/config-sync";

// What a new release brings to the default categories of a database that already exists.
// Runs at db init (src/db/index.ts) after every other migration, so budget types are in
// their stored form and groups and kinds are in place. Every step runs once, in its own
// transaction together with its flag: one that fails is logged, changes nothing and is
// tried again on the next start.
//
// The promise to a household with data: no step changes the category of a transaction or a
// split, a budget, a rule, or a category the household made, renamed or moved.

const LOANS_REGROUPED_KEY = "loans_moved_to_debts";
const BUDGET_PARTS_KEY = "default_budget_parts_four";
const GYM_RENAMED_KEY = "gym_default_renamed";

// The names the gym default went by before this release, in every language.
const OLD_GYM_NAMES = ["Sport", "Deporte"];

export function upgradeDefaultCategories(sqlite: Database, env: Record<string, string | undefined> = process.env) {
  once(sqlite, GYM_RENAMED_KEY, () => {
    renameUntouchedGym(sqlite);
    addGymRules(sqlite);
  });
  for (const { flag, entries } of DEFAULT_CATEGORY_BATCHES) {
    once(sqlite, flag, () => addBatch(sqlite, defaultCategoriesFor(entries, env)));
  }
  once(sqlite, LOANS_REGROUPED_KEY, () => regroupDefault(sqlite, "Loans", "Finance"));
  once(sqlite, BUDGET_PARTS_KEY, () => {
    moveDefaultBudgetParts(sqlite);
    moveDebtItemsToCommitments(sqlite);
  });
}

/**
 * Renames the untouched Health default "Sport"/"Deporte" to the gym name. A household
 * that renamed, moved or re-budgeted it keeps its own category as it is.
 */
function renameUntouchedGym(sqlite: Database) {
  const def = DEFAULT_CATEGORIES.find((d) => d.key === "Sport");
  const rows = loadCategoryRows(sqlite);
  const row = rows.find((r) => r.configKey === "Sport");
  const group = def?.parentKey ? findDefaultGroup(rows, def.parentKey) : undefined;
  if (!def || !row || !group || row.isGroup) return;
  if (row.parentCategoryId !== group.id || row.budgetType !== defaultBudgetPart(def)) return;
  if (!OLD_GYM_NAMES.includes(row.name)) return;
  const locale = getCategoryNamesLocale(sqlite) ?? "en";
  const target = defaultCategoryNames(def)[locale];
  if (findNameConflict(rows, { name: target, kind: row.group, excludeId: row.id })) return;
  sqlite.prepare("UPDATE categories SET name = ? WHERE id = ?").run(target, row.id);
}

/** Adds the new gym keywords to the default category, where no rule or filed row blocks them. */
function addGymRules(sqlite: Database) {
  const def = DEFAULT_CATEGORIES.find((d) => d.key === "Sport");
  const row = loadCategoryRows(sqlite).find((r) => r.configKey === "Sport");
  if (!def || !row || !keepsDefaultName(row, def)) return;
  const harmless = rulesThatRefileNothing(sqlite);
  // Only the keywords this release introduced; older rules the household deleted stay deleted.
  const added: SeedRule[] = [
    { pattern: "Smart Fit", wildcard: 1, wholeWord: 0, direction: null },
    { pattern: "Bodytech", wildcard: 1, wholeWord: 0, direction: null },
    { pattern: "Gimnasio", wildcard: 1, wholeWord: 0, direction: null },
    { pattern: "gym", wildcard: 1, wholeWord: 1, direction: null },
  ];
  insertRules(sqlite, row.id, added.filter(harmless));
}

function once(sqlite: Database, flag: string, step: () => void) {
  if (getSetting(sqlite, flag) !== null) return;
  try {
    sqlite.transaction(() => {
      step();
      setSetting(sqlite, flag, "1");
    })();
  } catch (err) {
    console.error(`[default-categories] "${flag}" failed:`, err);
  }
}

/**
 * Adds a batch's entries, groups before the categories in them. An entry is left out when
 * its key is there already, when the household has a category of the same kind under any
 * of its names (theirs wins), or when its group is not in this database.
 */
function addBatch(sqlite: Database, entries: DefaultCategory[]) {
  const locale = getCategoryNamesLocale(sqlite) ?? "en";
  const insert = sqlite.prepare(`
    INSERT INTO categories (name, "group", budget_type, color, icon, is_default, config_key, is_group, parent_category_id)
    VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)
  `);
  const rows = loadCategoryRows(sqlite);
  const harmless = rulesThatRefileNothing(sqlite);

  for (const def of [...entries.filter((d) => !d.parentKey), ...entries.filter((d) => d.parentKey)]) {
    const kind = defaultCategoryKind(def);
    if (rows.some((r) => r.configKey === def.key) || findByDefaultName(rows, def, kind)) continue;
    const group = def.parentKey ? findDefaultGroup(rows, def.parentKey) : undefined;
    if (def.parentKey && !group) {
      console.warn(`[default-categories] "${def.key}" not added: there is no "${def.parentKey}" group in this database`);
      continue;
    }
    const row: Omit<CategoryRow, "id"> = {
      name: defaultCategoryNames(def)[locale],
      group: kind,
      isGroup: !group,
      parentCategoryId: group?.id ?? null,
      configKey: def.key,
      budgetType: defaultBudgetPart(def),
      // A category shows its group's colour, which the household may have changed.
      color: group?.color ?? def.color,
    };
    const id = Number(insert.run(row.name, row.group, row.budgetType, row.color, def.icon, row.configKey, row.isGroup ? 1 : 0, row.parentCategoryId).lastInsertRowid);
    insertRules(sqlite, id, seedRules(def).filter(harmless));
    rows.push({ id, ...row });
  }
}

/**
 * A new rule doesn't run over the history here, but the rule pass at the end of every
 * import does, and there a rule beats a merchant's default category and what the importer
 * learned. So a rule that matches a transaction that already has a category is left out:
 * the household files those its own way. Neither is one whose pattern has a rule already.
 */
function rulesThatRefileNothing(sqlite: Database): (rule: SeedRule) => boolean {
  const filed = sqlite.prepare("SELECT description, amount, direction, account FROM transactions WHERE category_id IS NOT NULL").all() as
    { description: string; amount: number; direction: string; account: string | null }[];
  // Matching ignores accents, so a duplicate check must ignore them too.
  const fold = (value: string) => value.trim().normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase();
  const patterns = new Set(
    (sqlite.prepare("SELECT name_pattern AS pattern FROM category_rules WHERE name_pattern IS NOT NULL").all() as { pattern: string }[]).map((r) => fold(r.pattern)),
  );
  return (rule) => {
    if (patterns.has(fold(rule.pattern))) return false;
    const asRule = { categoryId: 1, namePattern: rule.pattern, nameWildcard: rule.wildcard === 1, nameWholeWord: rule.wholeWord === 1, direction: rule.direction } as CategoryRule;
    return !filed.some((t) => matchRules(t.description, t.amount, t.direction, t.account, [asRule], new Map()) !== null);
  };
}

/** Whether a default category still goes by one of its own names. */
function keepsDefaultName(row: CategoryRow, def: DefaultCategory): boolean {
  return defaultNames(def).includes(row.name);
}

/**
 * Moves a default category from its old default group to the one it has now, unless the
 * household renamed it, moved it, or budgets for the old group: that budget covers
 * everything in the group, so taking a category out would change what it measures.
 */
function regroupDefault(sqlite: Database, key: string, fromKey: string) {
  const def = DEFAULT_CATEGORIES.find((d) => d.key === key);
  const rows = loadCategoryRows(sqlite);
  const row = rows.find((r) => r.configKey === key);
  const from = rows.find((r) => r.configKey === fromKey);
  const to = def?.parentKey ? findDefaultGroup(rows, def.parentKey) : undefined;
  if (!def || !row || !from || !to || row.isGroup) return;
  if (row.parentCategoryId !== from.id || !keepsDefaultName(row, def)) return;
  const budgeted =
    sqlite.prepare("SELECT 1 FROM budget_targets WHERE category_id = ?").get(from.id) ??
    sqlite.prepare("SELECT 1 FROM variable_prognose_overrides WHERE category_id = ?").get(from.id);
  if (budgeted) return;
  sqlite.prepare("UPDATE categories SET parent_category_id = ?, color = ? WHERE id = ?").run(to.id, to.color, row.id);
}

/** The budget part the defaults had before the four-part taxonomy, for those that changed. */
const PREVIOUS_PARTS: Record<string, BudgetPart> = {
  Loans: "nodig",
  Finance: "willen",
  "Bank Fees": "willen",
  Taxes: "willen",
  "Life Insurance": "willen",
  Veterinary: "willen",
  Investments: "willen",
  Savings: "willen",
  "Personal Care": "nodig",
  Cosmetics: "nodig",
  "Massage & Spa": "nodig",
  Travel: "nodig",
  Accommodation: "nodig",
  Activities: "nodig",
  "Car Rentals": "nodig",
  Flights: "nodig",
  "Travel Insurance": "nodig",
};

/** Gives the defaults their new part, where the name and the part are still the old default. */
function moveDefaultBudgetParts(sqlite: Database) {
  const setPart = sqlite.prepare("UPDATE categories SET budget_type = ? WHERE id = ?");
  const defsByKey = new Map(DEFAULT_CATEGORIES.map((d) => [d.key, d]));
  for (const row of loadCategoryRows(sqlite)) {
    const previous = row.configKey ? PREVIOUS_PARTS[row.configKey] : undefined;
    const def = previous && defsByKey.get(row.configKey!);
    if (!def || row.budgetType !== previous || !keepsDefaultName(row, def)) continue;
    setPart.run(defaultBudgetPart(def), row.id);
  }
}

/**
 * Debts among the recurring items and suggestions started as needs; they are commitments
 * now. One linked to a debt owed to the household is money coming in, so it stays.
 */
function moveDebtItemsToCommitments(sqlite: Database) {
  sqlite.exec(`
    UPDATE recurring_items SET budget_type = 'schulden'
    WHERE type = 'debt' AND budget_type = 'nodig' AND id NOT IN (
      SELECT l.recurring_item_id FROM debt_recurring l JOIN debts d ON d.id = l.debt_id WHERE d.direction = 'owed'
    );
    UPDATE recurring_suggestions SET budget_type = 'schulden' WHERE type = 'debt' AND budget_type = 'nodig';
  `);
}
