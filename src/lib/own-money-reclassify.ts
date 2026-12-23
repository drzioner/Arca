import type Database from "better-sqlite3";
import { ownMoneyReclassifiedEntry, type DbRow } from "@/lib/activity-log-entries";
import { loadHousehold } from "@/lib/household";
import { OWN_MONEY_TRANSFER_TYPE, isSalaryText, isThirdPersonTransfer, namesOtherAccount, ownMoneyKind, type Household, type OwnMoneyLeg } from "@/lib/own-money";
import { pairTransfers, unpairTransfer } from "@/lib/transfer-pairs";

// 1.17.0: rows stored before the app knew the bank's words for own money (own-money.ts)
// are read again, once at boot and from Settings › Data health when the household's
// accounts changed since. Only rows nobody decided about: imported, without a category,
// never edited, split, linked or marked. What it changes goes in the change log as one
// entry that can be undone. Raw sqlite, like the other boot migrations.

const DONE_KEY = "own_money_reclassified_1_17";
const COLUMNS = ["category_id", "merchant_id", "is_manual_transfer", "transfer_type", "not_transfer", "transfer_pair_id"] as const;

/** Rows nobody decided about, still open to be read again. */
const UNDECIDED = `t.source IN ('csv_import', 'bank') AND t.category_id IS NULL AND t.manually_categorized = 0
  AND t.is_manual_transfer = 0 AND t.not_transfer = 0 AND t.is_reimbursement = 0 AND t.exclude_from_reports = 0
  AND t.goal_id IS NULL AND t.debt_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM transaction_splits s WHERE s.transaction_id = t.id)
  AND NOT EXISTS (SELECT 1 FROM recurring_items r WHERE r.id = t.recurring_item_id AND r.type = 'income')`;

type Row = OwnMoneyLeg & { id: number; pairId: number | null };

/** Own money among the rows nobody decided about; what each one is. */
export function findOwnMoney(sqlite: Database.Database, household: Household = loadHousehold(sqlite)) {
  const rows = sqlite
    .prepare(`SELECT t.id, t.direction, t.account, t.description, t.raw_description AS rawDescription, t.transfer_pair_id AS pairId FROM transactions t WHERE ${UNDECIDED}`)
    .all() as Row[];
  const own = rows.flatMap((r) => {
    const kind = ownMoneyKind(r, household);
    return kind ? [{ id: r.id, kind }] : [];
  });
  // Taken for own money until now: the wallet's name was in the text, or "transfer" inside
  // "transferencia" paired it.
  const thirdPerson = rows.filter((r) => isThirdPersonTransfer(r, household) && (r.pairId != null || namesOtherAccount(r, household)));
  // Money in without a category stopped counting as income, a payroll never should.
  const salary = rows.filter((r) => isSalaryText(r));
  return { own, thirdPerson, salary };
}

/** Reads the undecided rows again and logs what changed. Returns how many rows did. */
export function reclassifyOwnMoney(sqlite: Database.Database): number {
  return sqlite.transaction(() => {
    const snapshot = () =>
      new Map((sqlite.prepare(`SELECT id, ${COLUMNS.join(", ")} FROM transactions`).all() as (DbRow & { id: number })[]).map((r) => [r.id, r]));
    const before = snapshot();

    const { own, thirdPerson, salary } = findOwnMoney(sqlite);
    const mark = sqlite.prepare(`UPDATE transactions SET is_manual_transfer = 1, transfer_type = ?, merchant_id = NULL WHERE id = ?`);
    for (const { id, kind } of own) mark.run(OWN_MONEY_TRANSFER_TYPE[kind], id);
    const notTransfer = sqlite.prepare(`UPDATE transactions SET not_transfer = 1 WHERE id = ?`);
    for (const { id } of thirdPerson) {
      unpairTransfer(sqlite, id);
      notTransfer.run(id);
    }
    const file = sqlite.prepare(`UPDATE transactions SET category_id = (SELECT id FROM categories WHERE config_key = 'Salary' AND is_group = 0) WHERE id = ?`);
    for (const { id } of salary) file.run(id);
    pairTransfers(sqlite);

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
