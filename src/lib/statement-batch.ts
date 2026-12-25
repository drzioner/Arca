// The batch statement review's pure helpers: several statements picked at once are
// ordered oldest first and a movement repeated in a later file (a deferred purchase
// that every monthly statement prints again) is counted once. No database here — the
// server import recomputes everything on its own (lib/statement-batch-import.ts).

import type { StatementPreview } from "@/lib/statement-preview";

export interface BatchPreviewEntry {
  key: string;
  preview: StatementPreview;
}

export interface BatchPreviewCounts {
  /** Rows confirming would add for this file (repeats in an older file excluded). */
  newCount: number;
  /** Rows already recorded (in Arca or in an older selected file). */
  matchedCount: number;
  /** Of those, how many repeat a movement in an older selected file. */
  repeatedCount: number;
}

/** A statement's cut date (or last movement day), used to order a batch oldest first. */
export function statementCutDate(preview: Pick<StatementPreview, "cutDate" | "to">): string | null {
  return preview.cutDate ?? preview.to ?? null;
}

/** Selected files oldest first; files without a readable date keep their order at the end. */
export function orderBatchPreviews<T extends { preview: StatementPreview }>(entries: T[]): T[] {
  return entries
    .map((entry, index) => ({ entry, index, date: statementCutDate(entry.preview) }))
    .sort((a, b) => {
      if (a.date && b.date && a.date !== b.date) return a.date < b.date ? -1 : 1;
      if (a.date && !b.date) return -1;
      if (!a.date && b.date) return 1;
      return a.index - b.index;
    })
    .map((entry) => entry.entry);
}

/**
 * Count each file's new and already-recorded rows across the selected batch, walking
 * the files oldest first. A row whose import hash already appeared in an older file is
 * one more copy of the same movement: it is counted as already recorded there, never
 * as new twice.
 */
export function reconcileBatchPreviews(entries: BatchPreviewEntry[]): Map<string, BatchPreviewCounts> {
  const seen = new Set<string>();
  const counts = new Map<string, BatchPreviewCounts>();
  for (const entry of orderBatchPreviews(entries)) {
    let newCount = 0;
    let matchedCount = 0;
    let repeatedCount = 0;
    for (const row of entry.preview.rows) {
      const repeated = seen.has(row.hash);
      if (row.status === "new" && !repeated) {
        newCount++;
      } else {
        matchedCount++;
        if (row.status === "new") repeatedCount++;
      }
      seen.add(row.hash);
    }
    counts.set(entry.key, { newCount, matchedCount, repeatedCount });
  }
  return counts;
}
