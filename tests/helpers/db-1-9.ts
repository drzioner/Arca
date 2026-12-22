import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import BetterSqlite, { type Database } from "better-sqlite3";
import { vi } from "vitest";

const fixture = (version: string) => path.join(import.meta.dirname, "..", "fixtures", `db-${version}.sql`);

/**
 * A database as Arca 1.9.1 left it, with the household data `fill` puts in, ready to be
 * started on this version.
 */
export const database19 = (fill?: (sqlite: Database) => void) => databaseFrom("1.9.1", fill);

/** The same for any version with a fixture (tests/fixtures/db-<version>.sql). */
export function databaseFrom(version: "1.9.1" | "1.10.0", fill: (sqlite: Database) => void = () => {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "arca-upgrade-"));
  const file = path.join(dir, "finance.db");
  const old = new BetterSqlite(file);
  // A dump lists tables by age, so a row can come before the one it points to.
  old.pragma("foreign_keys = OFF");
  old.exec(fs.readFileSync(fixture(version), "utf8"));
  old.pragma("foreign_keys = ON");
  fill(old);
  old.close();

  let open: Database | null = null;
  return {
    /** Starts the app on it: a fresh module graph, so every start-up migration runs again. */
    async start(): Promise<Database> {
      open?.close();
      vi.resetModules();
      process.env.DB_PATH = file;
      const { db } = await import("@/db");
      open = (db as unknown as { $client: Database }).$client;
      return open;
    },
    remove() {
      open?.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** The id of a default category by its stable key. */
export function idOf(sqlite: Database, configKey: string): number {
  return (sqlite.prepare("SELECT id FROM categories WHERE config_key = ?").get(configKey) as { id: number }).id;
}

/** Adds a category the household made. */
export function addCategory(sqlite: Database, name: string, parentId: number | null, budgetType = "nodig"): number {
  return Number(
    sqlite
      .prepare(`INSERT INTO categories (name, "group", budget_type, color, icon, is_default, is_group, parent_category_id) VALUES (?, '', ?, '#123456', 'IconTag', 0, ?, ?)`)
      .run(name, budgetType, parentId === null ? 1 : 0, parentId).lastInsertRowid,
  );
}
