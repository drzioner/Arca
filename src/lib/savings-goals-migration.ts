// The goals of the old savings page (savings_goals) become goals of Plan › Goals, the one
// table everything reads. Once; the old rows stay where they are. A goal Plan already has
// under the same name is taken to be the same one.

import type Database from "better-sqlite3";

const DONE_KEY = "savings_goals_moved";

export function moveSavingsGoals(sqlite: Database.Database): void {
  if (sqlite.prepare("SELECT 1 FROM app_settings WHERE key = ?").get(DONE_KEY)) return;
  const old = sqlite.prepare("SELECT id, name FROM savings_goals").all() as { id: number; name: string }[];
  const same = sqlite.prepare("SELECT 1 FROM goals WHERE goal_type = 'savings' AND lower(name) = lower(?)");
  const copy = sqlite.prepare(`INSERT INTO goals (goal_type, name, target_amount, current_amount, monthly_contribution, start_date, end_date, color, icon, active)
    SELECT 'savings', name, target_amount, current_amount, monthly_contribution, start_date, end_date, color, icon, active FROM savings_goals WHERE id = ?`);
  // A database that never changed a goal for one month may not have the old table.
  const overrides = sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'savings_month_overrides'").get()
    ? sqlite.prepare(`INSERT OR IGNORE INTO goal_month_overrides (goal_id, month, override_amount)
        SELECT ?, month, override_amount FROM savings_month_overrides WHERE goal_id = ?`)
    : null;
  sqlite.transaction(() => {
    for (const goal of old) {
      if (same.get(goal.name)) continue;
      const moved = copy.run(goal.id).lastInsertRowid;
      overrides?.run(moved, goal.id);
    }
    sqlite.prepare("INSERT INTO app_settings (key, value) VALUES (?, '1')").run(DONE_KEY);
  })();
}
