import type { Database } from "better-sqlite3";
import { DEFAULT_CATEGORIES, normalizeMatchingPattern, type DefaultCategory } from "@/config/categories";
import { findNamedRow } from "@/lib/category-name-conflict";

// The raw better-sqlite3 helpers shared by what writes categories at database init
// (config-sync.ts, default-categories-upgrade.ts, extra-categories.ts), before or outside
// Drizzle.

export function getSetting(sqlite: Database, key: string): string | null {
  const row = sqlite.prepare("SELECT value FROM app_settings WHERE key = ?").get(key) as { value: string | null } | undefined;
  return row?.value ?? null;
}

export function setSetting(sqlite: Database, key: string, value: string) {
  sqlite.prepare("INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
}

export interface CategoryRow {
  id: number;
  name: string;
  /** What the money counts as: "income", "savings" or "" (spending; older kinds such as "bill" read as that). */
  group: string;
  isGroup: boolean;
  parentCategoryId: number | null;
  configKey: string | null;
  budgetType: string | null;
  color: string | null;
}

export function loadCategoryRows(sqlite: Database): CategoryRow[] {
  const rows = sqlite.prepare(`SELECT id, name, "group", is_group, parent_category_id, config_key, budget_type, color FROM categories ORDER BY id`).all() as {
    id: number; name: string; group: string; is_group: number; parent_category_id: number | null; config_key: string | null; budget_type: string | null; color: string | null;
  }[];
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    group: r.group === "income" || r.group === "savings" ? r.group : "",
    isGroup: r.is_group === 1,
    parentCategoryId: r.parent_category_id,
    configKey: r.config_key,
    budgetType: r.budget_type,
    color: r.color,
  }));
}

/** Every name a default entry goes by: English, Dutch and Spanish. */
export function defaultNames(def: DefaultCategory): string[] {
  return [def.name, def.nameNl, def.nameEs];
}

/** The category that already carries one of a default entry's names, in any language and any case. */
export function findByDefaultName(rows: readonly CategoryRow[], def: DefaultCategory, kind: string): CategoryRow | undefined {
  for (const name of defaultNames(def)) {
    const hit = findNamedRow(rows, { name, kind });
    if (hit) return hit;
  }
  return undefined;
}

/**
 * The group row a default group stands for in this database: the default itself (renamed
 * or not), else a group the household made under one of its names.
 */
export function findDefaultGroup(rows: readonly CategoryRow[], key: string): CategoryRow | undefined {
  const own = rows.find((r) => r.configKey === key);
  if (own) return own.isGroup ? own : undefined;
  const def = DEFAULT_CATEGORIES.find((d) => d.key === key);
  const named = def && findByDefaultName(rows, def, def.kind ?? "");
  return named?.isGroup ? named : undefined;
}

export interface SeedRule {
  pattern: string;
  wildcard: 0 | 1;
  wholeWord: 0 | 1;
  direction: string | null;
}

/** A default entry's matchingPatterns as category_rules rows, the shape a rule the user adds has. */
export function seedRules(def: DefaultCategory): SeedRule[] {
  return (def.matchingPatterns ?? []).map((raw) => {
    const { pattern, match, direction } = normalizeMatchingPattern(raw);
    return { pattern, wildcard: match !== "exact" ? 1 : 0, wholeWord: match === "word" ? 1 : 0, direction };
  });
}

export function insertRules(sqlite: Database, categoryId: number, rules: readonly SeedRule[]) {
  const insert = sqlite.prepare(`INSERT INTO category_rules (category_id, name_pattern, name_wildcard, name_whole_word, direction) VALUES (?, ?, ?, ?, ?)`);
  for (const r of rules) insert.run(categoryId, r.pattern, r.wildcard, r.wholeWord, r.direction);
}
