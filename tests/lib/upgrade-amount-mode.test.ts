// Starting this version on a database from before amounts could be variable: every
// recurring item stays fixed and keeps each value it had, one with a match range included.
import { afterEach, expect, it, vi } from "vitest";
import type { Database } from "better-sqlite3";
import { databaseFrom } from "../helpers/db-1-9";

vi.setConfig({ testTimeout: 30_000 });

let current: ReturnType<typeof databaseFrom> | null = null;
afterEach(() => {
  current?.remove();
  current = null;
});

const items = (sqlite: Database) => sqlite.prepare("SELECT * FROM recurring_items ORDER BY id").all() as Record<string, unknown>[];
const marks = (sqlite: Database) => sqlite.prepare("SELECT * FROM bill_payments ORDER BY id").all();

it.each(["1.9.1", "1.10.0"] as const)("keeps every recurring item of %s as it was", async (version) => {
  let before: Record<string, unknown>[] = [];
  let marked: unknown[] = [];
  current = databaseFrom(version, (sqlite) => {
    const add = sqlite.prepare(
      `INSERT INTO recurring_items (name, type, amount, frequency, due_day, start_date, budget_type, match_pattern, match_amount, match_amount_min, match_amount_max, active)
       VALUES (?, ?, ?, 'monthly', 5, '2026-01-05', 'nodig', ?, ?, ?, ?, 1)`,
    );
    const energy = add.run("Energía", "bill", 180000, "enel", null, 120000, 260000).lastInsertRowid;
    add.run("Arriendo", "bill", 1500000, "arriendo", 1500000, null, null);
    add.run("Agua", "bill", null, null, null, null, 90000);
    sqlite.prepare("INSERT INTO bill_payments (recurring_item_id, month, amount) VALUES (?, '2026-11', NULL)").run(energy);
    before = items(sqlite);
    marked = marks(sqlite);
  });

  const sqlite = await current.start();
  expect(items(sqlite)).toEqual(before.map((row) => ({ ...items(sqlite).find((r) => r.id === row.id), ...row, amount_mode: "fixed" })));
  expect(marks(sqlite)).toEqual(marked);

  // A second start changes nothing, and a choice made since stays.
  sqlite.prepare("UPDATE recurring_items SET amount_mode = 'variable' WHERE name = 'Energía'").run();
  const chosen = items(sqlite);
  expect(items(await current.start())).toEqual(chosen);
});
