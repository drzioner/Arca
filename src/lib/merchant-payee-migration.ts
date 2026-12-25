import type { Database } from "better-sqlite3";
import { detectBrandIcon } from "@/lib/brand-detect";
import { deriveMerchantName, normalizeMerchantKey } from "@/lib/merchant-name";

// The merchant extractor used to read "Pago a Banco Davivienda" as three brand words
// ("Pago A Banco"), truncating the payee. New names use the payee ("Banco Davivienda",
// lib/parse-transaction-location.ts); this one-time pass moves existing auto-derived
// "Pago A …" merchants to their payee's merchant, outside closed months, and leaves
// alone anything the user renamed, restyled, patterned or filed.

const DONE_KEY = "merchant_pago_payee_names";

/** What the old fallback made of a "Pago …" description (up to three leading words). */
function legacyPagoKey(description: string | null): string | null {
  if (!description) return null;
  const tokens = description.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0 || tokens[0].toLowerCase() !== "pago") return null;
  const brand: string[] = [];
  for (const t of tokens) {
    if (/\d/.test(t) || t.endsWith(":")) {
      if (brand.length === 0) continue;
      break;
    }
    if (!/^[a-zA-Z]/.test(t)) break;
    brand.push(t);
    if (brand.length >= 3) break;
  }
  return normalizeMerchantKey(brand.join(" ")) || null;
}

export function renamePagoMerchants(sqlite: Database): number {
  sqlite.exec("CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT)");
  if (sqlite.prepare("SELECT 1 FROM app_settings WHERE key = ?").get(DONE_KEY)) return 0;

  const hasClosures = sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'month_closures'").get();
  const closedStmt = hasClosures
    ? sqlite.prepare("SELECT 1 FROM month_closures c WHERE ? >= c.period_from AND ? <= c.period_to")
    : null;
  const isClosed = (date: string | null) => !!closedStmt && !!date && !!closedStmt.get(date, date);

  const candidates = sqlite
    .prepare(`
      SELECT m.id, m.name, m.normalized_key AS key FROM merchants m
      WHERE m.deleted = 0 AND m.icon IS NULL AND m.color IS NULL AND m.default_category_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM merchant_patterns p WHERE p.merchant_id = m.id)
        AND lower(m.name) LIKE 'pago %'
    `)
    .all() as { id: number; name: string; key: string }[];
  const linked = sqlite.prepare(`SELECT id, date, description, raw_description FROM transactions WHERE merchant_id = ?`);
  const findMerchant = sqlite.prepare(`SELECT id, deleted FROM merchants WHERE normalized_key = ?`);
  const insertMerchant = sqlite.prepare(`INSERT INTO merchants (name, normalized_key, icon, color) VALUES (?, ?, ?, ?)`);
  const relink = sqlite.prepare(`UPDATE transactions SET merchant_id = ? WHERE id = ?`);
  const remove = sqlite.prepare(`DELETE FROM merchants WHERE id = ?`);

  let changed = 0;
  try {
    sqlite.transaction(() => {
      for (const m of candidates) {
        const rows = linked.all(m.id) as { id: number; date: string | null; description: string; raw_description: string | null }[];
        // Only a profile that is exactly what the old extractor derived from its rows:
        // a user's rename changes the name/key and no longer matches.
        const autoDerived = rows.length > 0 && rows.every((r) => legacyPagoKey(r.description) === m.key || legacyPagoKey(r.raw_description) === m.key);
        if (!autoDerived) continue;
        const open = rows.filter((r) => !isClosed(r.date));
        // Closed months stay as they were.
        if (open.length === 0) continue;

        for (const r of open) {
          const name = deriveMerchantName({ description: r.description, rawDescription: r.raw_description });
          const key = name ? normalizeMerchantKey(name) : "";
          if (!name || !key || key === m.key) continue;
          const found = findMerchant.get(key) as { id: number; deleted: number } | undefined;
          // A deleted profile stays deleted; never revive it from a migration.
          if (found?.deleted) continue;
          let targetId = found?.id;
          if (targetId == null) {
            const brand = detectBrandIcon(name);
            targetId = Number(insertMerchant.run(name, key, brand?.iconKey ?? null, brand?.color ?? null).lastInsertRowid);
          }
          relink.run(targetId, r.id);
          changed++;
        }
        const left = sqlite.prepare(`SELECT COUNT(*) AS n FROM transactions WHERE merchant_id = ?`).get(m.id) as { n: number };
        if (Number(left.n) === 0) remove.run(m.id);
      }
      sqlite.prepare("INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)").run(DONE_KEY, new Date().toISOString());
    })();
  } catch (err) {
    console.error("[merchant-payee] rename failed:", err);
  }
  return changed;
}
