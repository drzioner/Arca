import type { Database } from "better-sqlite3";
import { DEFAULT_CATEGORIES } from "@/config/categories";
import { toBudgetPart, type BudgetPart } from "@/lib/budget-parts";
import { findNamedRow } from "@/lib/category-name-conflict";
import { findDefaultGroup, defaultNames, getSetting, loadCategoryRows, setSetting, type CategoryRow } from "@/lib/category-store";

// Categories of one household that don't belong in the public defaults (support for a
// particular relative, each partner's own money): the operator lists them in
// ARCA_EXTRA_CATEGORIES, a JSON array of {"name", "group", "budgetPart"}.
//
// Each one is added once, to a new or an existing database, and is the household's own
// from then on: renaming or deleting it in the app is final. A category added to the list
// later is added on the next start.

/** The entries added so far, so none comes back: a JSON array of "kind|name". */
const APPLIED_KEY = "extra_categories_applied";

const GROUP_COLOR = "#8a8a96";

export interface ExtraCategory {
  name: string;
  group: string;
  budgetPart: BudgetPart;
}

/** Reads ARCA_EXTRA_CATEGORIES; throws on anything it can't use, without repeating its content. */
export function parseExtraCategories(value: string): ExtraCategory[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error("ARCA_EXTRA_CATEGORIES: not valid JSON");
  }
  if (!Array.isArray(parsed)) throw new Error("ARCA_EXTRA_CATEGORIES: expected a JSON array");
  return parsed.map((entry: { name?: unknown; group?: unknown; budgetPart?: unknown } | null, i) => {
    const text = (field: unknown) => (typeof field === "string" ? field.trim() : "");
    const name = text(entry?.name);
    const group = text(entry?.group);
    const budgetPart = toBudgetPart(entry?.budgetPart);
    if (!name || !group) throw new Error(`ARCA_EXTRA_CATEGORIES: entry ${i + 1} needs a name and a group`);
    if (!budgetPart) throw new Error(`ARCA_EXTRA_CATEGORIES: entry ${i + 1} needs a budgetPart: needs, commitments, wants or savings`);
    return { name, group, budgetPart };
  });
}

/**
 * Adds the listed categories that were never added before, making their group when there
 * is none by that name. A category the household already has under the same name is left
 * as it is. With `again` (after "reset to defaults" emptied the categories) all of them.
 */
export function applyExtraCategories(sqlite: Database, value: string | undefined, { again = false }: { again?: boolean } = {}) {
  if (!value?.trim()) return;
  const extras = parseExtraCategories(value.trim());

  sqlite.transaction(() => {
    const applied = new Set<string>(again ? [] : JSON.parse(getSetting(sqlite, APPLIED_KEY) ?? "[]"));
    const insert = sqlite.prepare(`
      INSERT INTO categories (name, "group", budget_type, color, icon, is_default, is_group, parent_category_id)
      VALUES (?, ?, ?, ?, ?, 0, ?, ?)
    `);
    const rows = loadCategoryRows(sqlite);
    const add = (row: Omit<CategoryRow, "id" | "configKey">, icon: string): CategoryRow => {
      const id = Number(insert.run(row.name, row.group, row.budgetType, row.color, icon, row.isGroup ? 1 : 0, row.parentCategoryId).lastInsertRowid);
      const added = { id, configKey: null, ...row };
      rows.push(added);
      return added;
    };

    for (const extra of extras) {
      const kind = extra.budgetPart === "sparen" ? "savings" : "";
      const identity = `${kind}|${extra.name.toLocaleLowerCase()}`;
      if (applied.has(identity)) continue;
      if (!findNamedRow(rows, { name: extra.name, kind })) {
        let group = findGroup(rows, extra.group, kind);
        if (!group && findNamedRow(rows, { name: extra.group, kind })) {
          // Tried again on the next start: the household may rename that category.
          console.warn("[extra-categories] an entry of ARCA_EXTRA_CATEGORIES was not added: its group has the name of an existing category");
          continue;
        }
        group ??= add({ name: extra.group, group: kind, isGroup: true, parentCategoryId: null, budgetType: extra.budgetPart, color: GROUP_COLOR }, "IconCategoryFilled");
        add({ name: extra.name, group: kind, isGroup: false, parentCategoryId: group.id, budgetType: extra.budgetPart, color: group.color }, "IconUserFilled");
      }
      applied.add(identity);
    }
    setSetting(sqlite, APPLIED_KEY, JSON.stringify([...applied]));
  })();
}

/** A group by its name here, or by the name of a default group in any language. */
function findGroup(rows: readonly CategoryRow[], name: string, kind: string): CategoryRow | undefined {
  const wanted = name.toLocaleLowerCase();
  const byName = (k: string) => rows.find((r) => r.isGroup && r.group === k && r.name.trim().toLocaleLowerCase() === wanted);
  // A savings category may sit in a spending group, as the default ones do.
  const named = byName(kind) ?? byName("");
  if (named) return named;
  const def = DEFAULT_CATEGORIES.find((d) => !d.parentKey && d.kind !== "income" && defaultNames(d).some((n) => n.toLocaleLowerCase() === wanted));
  return def && findDefaultGroup(rows, def.key);
}
