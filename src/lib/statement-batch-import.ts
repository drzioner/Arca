// Confirming several statements at once (the Import page's batch review): every file
// is re-read server-side from its cached upload, processed oldest first, and one
// file's failure never stops the others. Importing sequentially is what lets a deferred
// purchase printed in two monthly statements be written once: the second statement's
// classification sees the first import's hash already recorded.

import { importCardStatement } from "@/lib/card-statement-import";
import { importSavingsStatement } from "@/lib/savings-statement-import";
import { deserializeSavingsStatement } from "@/lib/savings-statement";
import { parseCardStatement } from "@/lib/card-statement";
import { peekRawStatementEntry } from "@/lib/import-raw-cache";
import type { ImportResult } from "@/lib/import-rows";

export interface BatchStatementRequest {
  rawId: string;
  bankId: number;
}

export type BatchStatementError = "expired" | "noAccount" | "parseFailed";

export type BatchStatementOutcome =
  | {
      rawId: string;
      ok: true;
      /** The transactions this file inserted (for the change log, not the client). */
      insertedIds: number[];
      result: Omit<ImportResult, "insertedIds">;
    }
  | { rawId: string; ok: false; error: BatchStatementError };

function cutDateOf(entry: { kind: "cardStatement" | "savingsStatement"; text: string }): string | null {
  try {
    if (entry.kind === "cardStatement") {
      const statement = parseCardStatement(entry.text);
      return statement ? statement.summary?.cutDate ?? statement.to : null;
    }
    return deserializeSavingsStatement(entry.text)?.to ?? null;
  } catch {
    return null;
  }
}

/**
 * Process every requested statement oldest first. A missing/expired upload, an
 * unreadable file or a database error is answered for that file alone; the rest keep
 * going. Outcomes are returned in processing order (each carries its rawId).
 */
export async function importStatementBatch(requests: BatchStatementRequest[]): Promise<BatchStatementOutcome[]> {
  const slots = requests.map((request, index) => {
    const entry = typeof request.rawId === "string" && request.rawId.length > 0 ? peekRawStatementEntry(request.rawId) : null;
    return { request, entry, date: entry ? cutDateOf(entry) : null, index };
  });
  slots.sort((a, b) => {
    if (a.date && b.date && a.date !== b.date) return a.date < b.date ? -1 : 1;
    if (a.date && !b.date) return -1;
    if (!a.date && b.date) return 1;
    return a.index - b.index;
  });

  const outcomes: BatchStatementOutcome[] = [];
  for (const { request, entry } of slots) {
    const rawId = typeof request.rawId === "string" ? request.rawId : "";
    const bankId = Number(request.bankId);
    if (!Number.isInteger(bankId) || bankId <= 0) {
      outcomes.push({ rawId, ok: false, error: "noAccount" });
      continue;
    }
    if (!entry) {
      outcomes.push({ rawId, ok: false, error: "expired" });
      continue;
    }

    try {
      let result: ImportResult | null;
      if (entry.kind === "cardStatement") {
        result = await importCardStatement(entry.text, bankId);
      } else {
        const statement = deserializeSavingsStatement(entry.text);
        if (!statement) {
          outcomes.push({ rawId, ok: false, error: "expired" });
          continue;
        }
        result = await importSavingsStatement(statement, bankId);
      }
      if (!result) {
        outcomes.push({ rawId, ok: false, error: "parseFailed" });
        continue;
      }
      const { insertedIds, ...rest } = result;
      outcomes.push({ rawId, ok: true, insertedIds, result: rest });
    } catch {
      outcomes.push({ rawId, ok: false, error: "parseFailed" });
    }
  }
  return outcomes;
}
