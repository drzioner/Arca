import { or, sql, type SQL } from "drizzle-orm";
import { categories, recurringItems, transactions } from "@/db/schema";
import { foldSearchText } from "@/lib/search-text";

/**
 * The Activity list's search condition: trimmed, case and accent insensitive, and literal
 * (`instr` instead of LIKE, so % and _ are just characters). It covers every text the row
 * can show — description, raw bank text, custom name, notes, amount, category and the
 * recurring item's friendly name. Returns undefined for an empty term.
 */
export function transactionSearchFilter(raw: string): SQL | undefined {
  const term = raw.trim();
  if (!term) return undefined;
  const needle = foldSearchText(term);
  return or(
    sql`instr(fold_text(${transactions.description}), ${needle}) > 0`,
    sql`instr(fold_text(${transactions.rawDescription}), ${needle}) > 0`,
    sql`instr(fold_text(${transactions.customName}), ${needle}) > 0`,
    sql`instr(fold_text(${transactions.notes}), ${needle}) > 0`,
    sql`instr(fold_text(CAST(${transactions.amount} AS TEXT)), ${needle}) > 0`,
    sql`instr(fold_text(${categories.name}), ${needle}) > 0`,
    sql`instr(fold_text(${recurringItems.friendlyName}), ${needle}) > 0`,
  );
}
