// The app lock belongs to a person, not to the household: its table, and the one-time
// move of the old household-wide passcode to the person who set it. Plain SQL so both
// boot paths can run it without the app's `db`.
import type Database from "better-sqlite3";

export const USER_APP_LOCKS_SQL = `
  CREATE TABLE IF NOT EXISTS user_app_locks (
    user_id             INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    enabled             INTEGER NOT NULL DEFAULT 0,
    pin_hash            TEXT,
    pin_length          INTEGER,
    webauthn_credential TEXT,
    webauthn_challenge  TEXT
  );
`;

/**
 * Creates the table and, once, hands the household-wide lock to the first administrator
 * (only an established member could set it). Everyone else starts with no passcode.
 */
export function ensureUserAppLocks(sqlite: Database.Database): void {
  sqlite.exec(USER_APP_LOCKS_SQL);
  sqlite.transaction(() => {
    const legacy = new Map(
      (sqlite.prepare("SELECT key, value FROM app_settings WHERE key LIKE 'app\\_lock\\_%' ESCAPE '\\'").all() as { key: string; value: string }[]).map((r) => [r.key, r.value]),
    );
    if (legacy.size === 0) return;
    const owner = sqlite.prepare("SELECT id FROM users ORDER BY is_admin DESC, id ASC LIMIT 1").get() as { id: number } | undefined;
    // No account yet: keep the rows for the boot that has one.
    if (!owner) return;
    const length = Number(legacy.get("app_lock_pin_length"));
    sqlite
      .prepare("INSERT OR IGNORE INTO user_app_locks (user_id, enabled, pin_hash, pin_length, webauthn_credential) VALUES (?, ?, ?, ?, ?)")
      .run(owner.id, legacy.get("app_lock_enabled") === "1" ? 1 : 0, legacy.get("app_lock_pin_hash") ?? null, length >= 4 && length <= 6 ? length : null, legacy.get("app_lock_webauthn_credential") ?? null);
    sqlite.prepare("DELETE FROM app_settings WHERE key LIKE 'app\\_lock\\_%' ESCAPE '\\'").run();
  })();
}
