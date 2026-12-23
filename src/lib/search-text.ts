import type Database from "better-sqlite3";

/** Lower case without accents, so "exito" finds "Éxito". */
export function foldSearchText(value: string): string {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
}

/** fold_text(text) inside SQLite for search conditions over stored rows. */
export function registerSearchFunctions(sqlite: Database.Database) {
  sqlite.function("fold_text", { deterministic: true }, (value: string | null) =>
    value == null ? null : foldSearchText(value),
  );
}
