import { eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { appSettings, categories, merchants, transactions } from "@/db/schema";
import { resolveDisplayName } from "@/lib/friendly-names";
import { generateCheckedJson, generateJson, type AiResult } from "@/lib/ai-provider";
import { getDefaultCurrency } from "@/lib/app-settings";
import { todayStr } from "@/lib/date-range";
import { redactForAi } from "@/lib/ai-schema";
import { AI_CATEGORY_BATCH } from "@/lib/ai-shared";
import { categorySystemPrompt } from "@/lib/category-prompt";
import { isSupportedCurrency } from "@/lib/format";
import { getFreeMoneyState } from "@/lib/free-money";
import { libreNow } from "@/lib/libre-now";
import { SUMMARY_SCHEMA, buildSummaryPayload, buildSummaryPrompt, checkSummary } from "@/lib/summary-prompt";
import { toPeriodSummary, type PeriodSummary, type SummaryFacts } from "@/lib/period-facts";

export type { PeriodSummary, SummaryFacts };

// What the app asks the AI provider (Gemini or a local server) for. Each feature builds
// the smallest prompt that does the job out of data that can't identify an account (see
// redactForAi), and checks the answer before anything uses it — a model can return ids
// that don't exist.

/** Suggested category per transaction id, for the ones the model could place. */
export async function suggestCategories(ids: number[]): Promise<AiResult<Record<number, number>>> {
  const wanted = ids.slice(0, AI_CATEGORY_BATCH);
  if (wanted.length === 0) return { ok: true, value: {} };

  const [rows, cats, currency] = await Promise.all([
    db
      .select({
        id: transactions.id,
        description: transactions.description,
        customName: transactions.customName,
        merchantName: merchants.name,
        amount: transactions.amount,
        direction: transactions.direction,
      })
      .from(transactions)
      .leftJoin(merchants, eq(transactions.merchantId, merchants.id))
      .where(inArray(transactions.id, wanted)),
    db.select({ id: categories.id, name: categories.name, group: categories.group, isGroup: categories.isGroup }).from(categories),
    getDefaultCurrency(),
  ]);
  // Groups (Housing…) are never assigned; only real categories can be suggested.
  const assignable = cats.filter((c) => !c.isGroup);
  const validIds = new Set(assignable.map((c) => c.id));

  const kind = (group: string) => (group === "income" ? "income" : group === "savings" ? "savings" : "spending");
  const user = [
    "Categories (id | name | kind):",
    ...assignable.map((c) => `${c.id} | ${c.name} | ${kind(c.group)}`),
    "",
    "Transactions (id | text | money in or out | amount):",
    ...rows.map((r) => {
      const text = redactForAi([r.merchantName, resolveDisplayName(r)].filter(Boolean).join(" — "));
      return `${r.id} | ${text} | ${r.direction === "income" ? "in" : "out"} | ${r.amount.toFixed(2)}`;
    }),
  ].join("\n");

  const result = await generateJson<{ id: number; categoryId: number }[]>(
    { system: categorySystemPrompt(currency), user },
    {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: { id: { type: "INTEGER" }, categoryId: { type: "INTEGER" } },
        required: ["id", "categoryId"],
      },
    },
  );
  if (!result.ok) return result;

  const asked = new Set(rows.map((r) => r.id));
  const value: Record<number, number> = {};
  for (const pick of Array.isArray(result.value) ? result.value : []) {
    if (asked.has(pick?.id) && validIds.has(pick?.categoryId)) value[pick.id] = pick.categoryId;
  }
  return { ok: true, value };
}

// ── Period summary ──────────────────────────────────────────────────────────

const SUMMARIES_KEY = "ai_summaries";
/** Summaries kept: one per period and filter set, newest first. */
const SUMMARIES_KEPT = 24;

/** Kept summaries that have the structured shape; paragraph summaries from before are
 *  skipped (and dropped for good on the next write). */
async function readSummaries(): Promise<Record<string, PeriodSummary>> {
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, SUMMARIES_KEY)).limit(1);
  try {
    const parsed = row?.value ? JSON.parse(row.value) : {};
    if (!parsed || typeof parsed !== "object") return {};
    const kept: Record<string, PeriodSummary> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, { createdAt?: unknown } | null>)) {
      const summary = typeof value?.createdAt === "string" ? toPeriodSummary(value, value.createdAt) : null;
      if (summary) kept[key] = summary;
    }
    return kept;
  } catch {
    return {};
  }
}

/** The summary written earlier for this period and filter set, if any. */
export async function getCachedSummary(key: string): Promise<PeriodSummary | null> {
  return (await readSummaries())[key] ?? null;
}

/** Writes a fresh summary of `facts` in the user's language and keeps it under `key`. */
export async function summarizePeriod(key: string, facts: SummaryFacts, locale: string): Promise<AiResult<PeriodSummary>> {
  // Today's "Libre" goes along while the period runs, so the advice never says something
  // else than Home does.
  const [currency, freeState] = await Promise.all([getDefaultCurrency(), facts.ongoing ? getFreeMoneyState() : null]);
  const payload = buildSummaryPayload(facts, {
    currency: isSupportedCurrency(currency) ? currency : "EUR",
    locale,
    libre: libreNow(freeState, todayStr()),
  });
  const result = await generateCheckedJson(buildSummaryPrompt(payload, locale), SUMMARY_SCHEMA, (answer) =>
    checkSummary(answer, payload, locale),
  );
  if (!result.ok) return result;
  const summary = result.value;

  const all = await readSummaries();
  const kept = Object.entries({ ...all, [key]: summary })
    .sort(([, a], [, z]) => z.createdAt.localeCompare(a.createdAt))
    .slice(0, SUMMARIES_KEPT);
  const value = JSON.stringify(Object.fromEntries(kept));
  await db.insert(appSettings).values({ key: SUMMARIES_KEY, value }).onConflictDoUpdate({ target: appSettings.key, set: { value } });
  return { ok: true, value: summary };
}
