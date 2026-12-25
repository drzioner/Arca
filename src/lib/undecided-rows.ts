// Which stored rows the readings of own money (own-money-reclassify.ts, transfer-pairs.ts,
// statement-own-money.ts) may touch: the ones nobody decided about. Raw SQL over
// transactions as `t`, so the boot migrations can use it too.

/** Not filed as something else by the owner: paid back, left out, saved for a goal, a debt's, split, a salary. */
export const NOT_CLAIMED = `t.not_transfer = 0 AND t.is_reimbursement = 0 AND t.exclude_from_reports = 0
  AND t.goal_id IS NULL AND t.debt_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM transaction_splits s WHERE s.transaction_id = t.id)
  AND NOT EXISTS (SELECT 1 FROM recurring_items r WHERE r.id = t.recurring_item_id AND r.type = 'income')`;

/** Imported, without a category and never marked: still open to be read. */
export const UNDECIDED = `t.source IN ('csv_import', 'bank') AND t.category_id IS NULL AND t.manually_categorized = 0
  AND t.is_manual_transfer = 0 AND ${NOT_CLAIMED}`;

/**
 * Leaves out what the owner gave back by undoing a reading (Recent changes): the last
 * reading that changed the row was undone, so no later start or import repeats it.
 */
export const READING_NOT_UNDONE = `t.id NOT IN (
  SELECT read.value FROM activity_log a, json_each(a.refs, '$.transactions') read
  WHERE a.kind = 'ownMoneyReclassified'
  GROUP BY read.value
  HAVING max(CASE WHEN a.undone_at IS NULL THEN a.id ELSE 0 END) < max(a.id)
)`;
