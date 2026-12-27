import type Database from "better-sqlite3";
import { db } from "@/db";
import { banks, categories, debts, goals } from "@/db/schema";
import { and, asc, eq } from "drizzle-orm";
import { getNeedsReviewTransactions } from "@/lib/needs-review";
import { getCategoryTransactionCounts } from "@/lib/category-counts";
import { isAiFeatureOn } from "@/lib/ai-provider";
import { shiftDate } from "@/lib/date-range";
import { listSpendTags } from "@/lib/spend-tags";
import { loadNequiHolderNames } from "@/lib/transfer-pairs";
import { todayStr } from "../periods";
import { NeedsReviewView } from "./needs-review-view";

export const dynamic = "force-dynamic";

/** How many "Most used" categories to offer, and over how long. */
const MOST_USED = 10;
const MOST_USED_DAYS = 183;

/** Activity › Needs a category: every uncategorised transaction, one at a time. */
export default async function NeedsReviewPage() {
  const [rows, cats, savingsGoals, aiReady, counts, debtRows, accountRows, spendTagRows] = await Promise.all([
    getNeedsReviewTransactions(),
    db.select().from(categories).orderBy(categories.group, categories.name),
    db.select().from(goals).where(and(eq(goals.goalType, "savings"), eq(goals.active, true))).orderBy(asc(goals.name)),
    isAiFeatureOn("categories"),
    getCategoryTransactionCounts({ since: shiftDate(todayStr(), -MOST_USED_DAYS), skipGroups: true }),
    db.select({ id: debts.id, name: debts.name }).from(debts).where(eq(debts.direction, "owe")).orderBy(asc(debts.name)),
    db.select({ accountNumber: banks.accountNumber, displayName: banks.displayName, cardType: banks.cardType }).from(banks).orderBy(asc(banks.displayName), asc(banks.accountNumber)),
    listSpendTags(),
  ]);

  const holderNames = Object.fromEntries(
    loadNequiHolderNames((db as unknown as { $client: Database.Database }).$client),
  );

  return (
    <NeedsReviewView
      rows={rows}
      categories={cats}
      savingsGoals={savingsGoals}
      aiReady={aiReady}
      mostUsedIds={counts.slice(0, MOST_USED).map((c) => c.categoryId)}
      debts={debtRows}
      accounts={accountRows.filter((b): b is { accountNumber: string; displayName: string | null; cardType: string | null } => !!b.accountNumber)}
      spendTags={spendTagRows.map(({ id, name, color, position }) => ({ id, name, color, position }))}
      holderNames={holderNames}
    />
  );
}
