import { db } from "@/db";
import { netWorthSnapshots, vermogenAccounts } from "@/db/schema";
import { eq, and } from "drizzle-orm";
import { getDebtSummary } from "@/lib/debt-calculations";
import { owesOnCard } from "@/lib/account-names";
import { getBankBalances } from "@/lib/account-balances";
import { cardDebtsOnce } from "@/lib/card-debts";

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

/** Records today's net worth once per day. No-op if today already has a snapshot. */
export async function recordNetWorthSnapshot(netWorth: number, totalAssets: number, totalDebt: number) {
  const date = todayISO();
  const existing = await db.select({ id: netWorthSnapshots.id }).from(netWorthSnapshots).where(eq(netWorthSnapshots.date, date));
  if (existing.length > 0) return;
  await db.insert(netWorthSnapshots).values({ date, netWorth, totalAssets, totalDebt });
}

// Shared calc, extracted so it isn't duplicated between the Reports page and the
// daily-snapshot trigger — bank and hand-kept accounts minus outstanding debt. A goal's
// money is in one of those accounts already, so goals add nothing.
export async function computeNetWorth() {
  const [accounts, bankBalances, debtSummary] = await Promise.all([
    db.select().from(vermogenAccounts).where(and(eq(vermogenAccounts.active, true), eq(vermogenAccounts.includeInNetWorth, true))),
    getBankBalances(),
    getDebtSummary(),
  ]);
  // Every account the owner didn't turn off, and a card's debt once (lib/card-debts).
  const counted = bankBalances.filter((b) => !b.netWorthExcluded);
  const debtRows = debtSummary?.debts ?? [];
  const once = cardDebtsOnce(counted, debtRows.map((d) => ({ ...d.debt, currentBalance: d.owedBalance })));
  const onBanks = counted.filter((b) => !once.skipAccounts.has(b.id));
  const cardDebt = onBanks.filter(owesOnCard).reduce((s, b) => s - b.balance, 0);
  const totalAccounts = accounts.reduce((s, a) => s + a.value, 0)
    + onBanks.filter((b) => !owesOnCard(b)).reduce((s, b) => s + b.balance, 0);
  // Money owed to the user (direction 'owed') is a receivable asset, so it adds to net worth.
  const owedToUser = debtSummary?.totalOwed ?? 0;
  const totalAssets = totalAccounts + owedToUser;
  const onCards = debtRows.filter((d) => once.skipDebts.has(d.debt.id)).reduce((s, d) => s + d.owedBalance, 0);
  const totalDebt = (debtSummary?.totalBalance ?? 0) - onCards + cardDebt;
  // Same cent rounding as Insights › Net worth (stackSeries), so the two never differ by a float tail.
  const netWorth = Math.round((totalAssets - totalDebt) * 100) / 100;
  return { totalAccounts, totalAssets, totalDebt, netWorth };
}

// Cheap select-first check before doing the full computeNetWorth() work, and wrapped in
// try/catch so a snapshot failure can never break the page (e.g. root layout) calling it.
export async function maybeRecordDailyNetWorthSnapshot() {
  try {
    const date = todayISO();
    const existing = await db.select({ id: netWorthSnapshots.id }).from(netWorthSnapshots).where(eq(netWorthSnapshots.date, date));
    if (existing.length > 0) return;
    const { netWorth, totalAssets, totalDebt } = await computeNetWorth();
    await db.insert(netWorthSnapshots).values({ date, netWorth, totalAssets, totalDebt });
  } catch {
    // Best-effort — never let a snapshot failure surface to the user.
  }
}
