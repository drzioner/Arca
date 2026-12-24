import type Database from "better-sqlite3";
import { ownMoneyReclassifiedEntry, type DbRow } from "@/lib/activity-log-entries";
import { loadHousehold } from "@/lib/household";
import { knownIncomeCategoryId, type IncomeCategory } from "@/lib/known-income";
import { OWN_MONEY_TRANSFER_TYPE, isThirdPersonTransfer, namesOtherAccount, ownMoneyKind, type Household, type OwnMoneyLeg } from "@/lib/own-money";
import { pairTransfers, unpairTransfer } from "@/lib/transfer-pairs";
import { UNDECIDED } from "@/lib/undecided-rows";

// 1.17.0: rows stored before the app knew the bank's words for own money (own-money.ts)
// are read again, once at boot and from Settings › Data health when the household's
// accounts changed since. Only rows nobody decided about: imported, without a category,
// never edited, split, linked or marked (undecided-rows.ts). What it changes goes in the change log as one
// entry that can be undone. Raw sqlite, like the other boot migrations.

const DONE_KEY = "own_money_reclassified_1_17";
const COLUMNS = ["category_id", "merchant_id", "is_manual_transfer", "transfer_type", "not_transfer", "transfer_pair_id"] as const;

type Row = OwnMoneyLeg & { id: number; pairId: number | null };

/** Own money among the rows nobody decided about; what each one is. */
export function findOwnMoney(sqlite: Database.Database, household: Household = loadHousehold(sqlite)) {
  const load = (where: string) =>
    sqlite
      .prepare(`SELECT t.id, t.direction, t.account, t.counter_account AS counterAccount, t.description, t.raw_description AS rawDescription, t.transfer_pair_id AS pairId FROM transactions t WHERE ${where}`)
      .all() as Row[];
  const rows = load(UNDECIDED);
  const own = rows.flatMap((r) => {
    const kind = ownMoneyKind(r, household);
    return kind ? [{ id: r.id, kind }] : [];
  });
  // Taken for own money until now: the wallet's name was in the text, or "transfer" inside
  // "transferencia" paired it. Filed or not: a category never showed, it was hidden.
  const imported = load(`t.source IN ('csv_import', 'bank') AND t.is_manual_transfer = 0 AND t.not_transfer = 0`);
  const thirdPerson = imported.filter((r) => isThirdPersonTransfer(r, household) && (r.pairId != null || namesOtherAccount(r, household)));
  // Money in without a category stopped counting as income; what the bank calls a payroll or
  // savings interest never should.
  const categories = sqlite.prepare(`SELECT id, name, "group", is_group AS isGroup, config_key AS configKey FROM categories`).all() as IncomeCategory[];
  const income = rows.flatMap((r) => {
    const categoryId = knownIncomeCategoryId(r, household, categories);
    return categoryId != null ? [{ id: r.id, categoryId }] : [];
  });
  return { own, thirdPerson, income };
}

/** Reads the undecided rows again and logs what changed. Returns how many rows did. */
export function reclassifyOwnMoney(sqlite: Database.Database): number {
  return sqlite.transaction(() => {
    const snapshot = () =>
      new Map((sqlite.prepare(`SELECT id, ${COLUMNS.join(", ")} FROM transactions`).all() as (DbRow & { id: number })[]).map((r) => [r.id, r]));
    const before = snapshot();

    const { own, thirdPerson, income } = findOwnMoney(sqlite);
    const mark = sqlite.prepare(`UPDATE transactions SET is_manual_transfer = 1, transfer_type = ?, merchant_id = NULL WHERE id = ?`);
    for (const { id, kind } of own) mark.run(OWN_MONEY_TRANSFER_TYPE[kind], id);
    const notTransfer = sqlite.prepare(`UPDATE transactions SET not_transfer = 1 WHERE id = ?`);
    for (const { id } of thirdPerson) {
      unpairTransfer(sqlite, id);
      notTransfer.run(id);
    }
    // A closed month keeps its categories even if a stale flag makes this pass run;
    // the rest of the reclassification (allowed fields) still applies.
    const hasClosures = sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'month_closures'").get();
    const file = hasClosures
      ? sqlite.prepare(
          `UPDATE transactions SET category_id = ?
            WHERE id = ? AND NOT EXISTS (
              SELECT 1 FROM month_closures c
               WHERE transactions.date >= c.period_from AND transactions.date <= c.period_to
            )`,
        )
      : sqlite.prepare(`UPDATE transactions SET category_id = ? WHERE id = ?`);
    for (const { id, categoryId } of income) file.run(categoryId, id);
    // Asked for on purpose, so also what an earlier undo gave back.
    pairTransfers(sqlite, { undone: true });

    const changes: { id: number; before: DbRow; after: DbRow }[] = [];
    for (const [id, after] of snapshot()) {
      const was = before.get(id)!;
      const changed = COLUMNS.filter((c) => was[c] !== after[c]);
      if (changed.length === 0) continue;
      changes.push({ id, before: Object.fromEntries(changed.map((c) => [c, was[c]])), after: Object.fromEntries(changed.map((c) => [c, after[c]])) });
    }
    const entry = ownMoneyReclassifiedEntry(changes, { own: own.length, others: thirdPerson.length });
    if (entry) {
      sqlite
        .prepare(`INSERT INTO activity_log (user_id, kind, summary, params, affected_count, refs, undo_data) VALUES (NULL, ?, ?, ?, ?, ?, ?)`)
        .run(entry.kind, entry.kind, JSON.stringify(entry.params), entry.affectedCount, JSON.stringify(entry.refs), JSON.stringify(entry.undoData));
    }
    return changes.length;
  })();
}

/** The boot migration: reclassifyOwnMoney, one time per database. */
export function migrateOwnMoney(sqlite: Database.Database) {
  if (sqlite.prepare("SELECT 1 FROM app_settings WHERE key = ?").get(DONE_KEY)) return;
  sqlite.transaction(() => {
    const changed = reclassifyOwnMoney(sqlite);
    sqlite.prepare("INSERT INTO app_settings (key, value) VALUES (?, ?)").run(DONE_KEY, new Date().toISOString());
    if (changed > 0) console.log(`[own-money] ${changed} stored movements read again (Settings › Data health › Recent changes)`);
  })();
}
