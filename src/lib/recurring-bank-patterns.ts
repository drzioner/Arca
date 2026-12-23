import { eq } from "drizzle-orm";
import { db } from "@/db";
import { appSettings, categories, recurringItems } from "@/db/schema";
import { applyRulePass, planRulePass } from "@/lib/apply-rules";
import { recordActivity } from "@/lib/activity-log";
import { rulePassEntry } from "@/lib/activity-log-entries";

// The bank writes "PAYU*NETFLIX" for what a household calls "Netflix", and a recurring item
// without a match pattern never claims a transaction. ARCA_RECURRING_PATTERNS, a JSON
// array of {"name", "pattern", "amount"?, "category"?}, fills the pattern of the items
// whose name contains `name` and that have none yet, once, and then runs the rules over
// the existing transactions. It never changes a pattern someone already set.

/** The entries already used on an item, so clearing a pattern by hand stays cleared. */
const APPLIED_KEY = "recurring_patterns_applied";

export interface RecurringPattern {
  name: string;
  pattern: string;
  amount: number | null;
  category: string | null;
}

const fold = (value: string) => value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim();

export function parseRecurringPatterns(value: string): RecurringPattern[] {
  const parsed: unknown = JSON.parse(value);
  if (!Array.isArray(parsed)) throw new Error("ARCA_RECURRING_PATTERNS: expected a JSON array");
  return parsed.map((entry: { name?: unknown; pattern?: unknown; amount?: unknown; category?: unknown }) => {
    if (typeof entry?.name !== "string" || !entry.name.trim() || typeof entry.pattern !== "string" || !entry.pattern.trim()) {
      throw new Error("ARCA_RECURRING_PATTERNS: every entry needs a name and a pattern");
    }
    return {
      name: entry.name.trim(),
      pattern: entry.pattern.trim(),
      amount: typeof entry.amount === "number" && entry.amount > 0 ? entry.amount : null,
      category: typeof entry.category === "string" && entry.category.trim() ? entry.category.trim() : null,
    };
  });
}

/** Returns how many items got a pattern. */
export async function applyRecurringPatterns(value: string | undefined): Promise<number> {
  if (!value?.trim()) return 0;
  const entries = parseRecurringPatterns(value.trim());
  const [setting] = await db.select().from(appSettings).where(eq(appSettings.key, APPLIED_KEY)).limit(1);
  const applied = new Set<string>(setting ? (JSON.parse(setting.value ?? "[]") as string[]) : []);

  const items = await db.select().from(recurringItems);
  const cats = await db.select().from(categories);
  let changed = 0;
  for (const entry of entries) {
    const identity = `${fold(entry.name)}|${fold(entry.pattern)}`;
    if (applied.has(identity)) continue;
    const targets = items.filter((item) => !item.matchPattern?.trim() && fold(item.name).includes(fold(entry.name)));
    // Not used up while no item carries the name: it may be created later.
    if (targets.length === 0) continue;
    const category = entry.category ? cats.find((c) => !c.isGroup && fold(c.name) === fold(entry.category!)) : undefined;
    for (const item of targets) {
      await db
        .update(recurringItems)
        .set({
          matchPattern: entry.pattern,
          // Card charges vary (exchange rate), so only an explicit amount narrows the match.
          matchAmount: item.amountMode === "variable" ? item.matchAmount : entry.amount,
          ...(item.amountMode === "variable" ? {} : { matchAmountMin: null, matchAmountMax: null }),
          categoryId: item.categoryId ?? category?.id ?? null,
        })
        .where(eq(recurringItems.id, item.id));
      item.matchPattern = entry.pattern;
      changed++;
    }
    applied.add(identity);
  }
  if (changed === 0) return 0;

  const saved = JSON.stringify([...applied]);
  await db.insert(appSettings).values({ key: APPLIED_KEY, value: saved }).onConflictDoUpdate({ target: appSettings.key, set: { value: saved } });
  const changes = await planRulePass();
  await applyRulePass(changes);
  // In the change log, so it can be undone from the app.
  await recordActivity(rulePassEntry(changes), null);
  return changed;
}
