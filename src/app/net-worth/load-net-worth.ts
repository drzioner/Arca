import { keptUntilDataChanges } from "@/lib/data-cache";
import { db } from "@/db";
import { banks, transactions, vermogenAccounts, vermogenAccountValues } from "@/db/schema";
import { and, eq, gt, inArray, sql } from "drizzle-orm";
import { owesOnCard } from "@/lib/account-names";
import { getBankBalances, signedFlow } from "@/lib/account-balances";
import { cardDebtsOnce } from "@/lib/card-debts";
import { getBillStatuses } from "@/lib/bill-status";
import { getDebtRecurringLinks } from "@/lib/debt-recurring-paid";
import { getNetWorthForecast } from "@/lib/net-worth-forecast";
import { currentFinancialMonth, financialMonthForDate, financialMonthRangeByMonth, todayStr, type FinancialMonthConfig } from "@/lib/date-range";
import {
  addDays,
  balanceSeries,
  biggestStep,
  isStale,
  manualHistory,
  monthsBack,
  rangeMonthCount,
  sampleDates,
  stackSeries,
  stepSeries,
  whatChanged,
  type AssetKind,
  type ChangeGroup,
  type NetWorthRange,
} from "@/lib/net-worth-history";
import { loadDebtsData } from "@/app/debts/load-debts";
import { getBankEstimator } from "@/lib/debt-bank-value-data";
import { debtBalance } from "@/app/debts/debt-shared";

export type AccountSource = "synced" | "entered" | "debts";

export interface NetWorthAccount {
  key: string;
  name: string;
  side: "asset" | "debt";
  kind: AssetKind;
  source: AccountSource;
  /** Which kind of row it is, for its meta line. */
  type: "bank" | "manual" | "owed" | "debt";
  icon: string | null;
  color: string | null;
  /** One value per chart date (a debt's balance owed, positive). */
  values: number[];
  start: number;
  end: number;
  /** Value at the start of the budget month (for What changed). */
  monthStart: number;
  href: string;
  group: ChangeGroup;
  // Per type, for the meta line:
  cardType?: string | null;
  /** A bank account nobody set a balance on: its figure is only its movements added up. */
  unconfirmed?: boolean;
  accountNumber?: string | null;
  manualType?: string;
  lastUpdated?: string | null;
  stale?: boolean;
  minimumPayment?: number;
  interestRate?: number | null;
  payoffDate?: string | null;
  neverPaysOff?: boolean;
  /** `end` is an estimate from the bank's payoff figure of this date. */
  bankDate?: string;
}

// The kind of value a hand-kept account holds (vermogen_accounts.type).
function manualKind(type: string): AssetKind {
  return type === "beleggingen" ? "investments" : type === "spaarrekening" || type === "betaalrekening" || type === "gezamenlijk" ? "cash" : "things";
}

/** The newest imported or synced row on these accounts ("Synced ones follow your imports · last 20 Oct"). */
async function lastImportDate(accountNumbers: string[]): Promise<string | null> {
  if (accountNumbers.length === 0) return null;
  const [row] = await db
    .select({ date: sql<string | null>`MAX(${transactions.date})` })
    .from(transactions)
    .where(and(inArray(transactions.source, ["csv_import", "bank"]), inArray(transactions.account, accountNumbers)));
  return row?.date ?? null;
}

/** The hand-kept values for Update balances, largest first, with whether each is stale. */
function toManualValues(rows: (typeof vermogenAccounts.$inferSelect)[], today: string) {
  return rows
    .map((a) => ({ id: a.id, name: a.name, value: a.value, lastUpdated: a.lastUpdated, stale: isStale(a.lastUpdated, today) }))
    .sort((a, b) => b.value - a.value);
}

/** Just what the heading's Update balances button needs, without the whole page's history. */
export async function loadManualValues() {
  const today = todayStr();
  const [rows, bankRows] = await Promise.all([
    db.select().from(vermogenAccounts).where(and(eq(vermogenAccounts.active, true), eq(vermogenAccounts.includeInNetWorth, true))),
    db.select({ accountNumber: banks.accountNumber }).from(banks).where(eq(banks.netWorthExcluded, false)),
  ]);
  const lastImport = await lastImportDate(bankRows.map((b) => b.accountNumber).filter((n): n is string => !!n));
  return { today, items: toManualValues(rows, today), lastImport };
}

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/**
 * Everything Insights › Net worth draws: every account with its value on each chart
 * date (rebuilt from transactions, entered values and the debts'
 * own maths; see lib/net-worth-history.ts), the stacked totals, what changed since the
 * budget month started, the hand-kept values and where the total is heading.
 */
export async function loadNetWorth(range: NetWorthRange, financialMonth: FinancialMonthConfig) {
  return keptUntilDataChanges(`netWorth:${range}:${JSON.stringify(financialMonth)}`, () => computeNetWorthView(range, financialMonth));
}

async function computeNetWorthView(range: NetWorthRange, financialMonth: FinancialMonthConfig) {
  const today = todayStr();
  const start = monthsBack(today, rangeMonthCount(range));
  const dates = sampleDates(start, today, 13);
  const current = currentFinancialMonth(financialMonth);
  const monthFrom = financialMonthRangeByMonth(current, financialMonth).from;
  const monthBase = addDays(monthFrom, -1);
  const allDates = [...new Set([...dates, monthBase])].sort();
  const earliest = allDates[0];
  const at = (values: number[]) => ({
    series: dates.map((d) => values[allDates.indexOf(d)]),
    monthStart: values[allDates.indexOf(monthBase)],
  });

  const [bankRows, manualRows, debtsData, links] = await Promise.all([
    getBankBalances(),
    db.select().from(vermogenAccounts).where(and(eq(vermogenAccounts.active, true), eq(vermogenAccounts.includeInNetWorth, true))),
    loadDebtsData(),
    getDebtRecurringLinks(financialMonth),
  ]);
  // Every account the owner didn't turn off, and a card's debt once (lib/card-debts).
  const counted = bankRows.filter((b) => !b.netWorthExcluded);
  const once = cardDebtsOnce(counted, [...debtsData.computed, ...debtsData.computedOwed].map((c) => ({ ...c.debt, currentBalance: c.owedBalance })));
  const netWorthBanks = counted.filter((b) => !once.skipAccounts.has(b.id));

  // Synced accounts: what moved per day after the earliest date (lib/account-balances).
  const bankIds = netWorthBanks.map((b) => b.id);
  const bankNumbers = netWorthBanks.map((b) => b.accountNumber).filter((n): n is string => !!n);
  const [flowRows, valueRows, lastImport] = await Promise.all([
    bankIds.length
      ? db
          .select({ bankId: banks.id, date: transactions.date, amount: sql<number>`SUM(${signedFlow})` })
          .from(transactions)
          .innerJoin(banks, eq(transactions.account, banks.accountNumber))
          .where(and(inArray(banks.id, bankIds), gt(transactions.date, earliest)))
          .groupBy(banks.id, transactions.date)
      : [],
    manualRows.length
      ? db.select().from(vermogenAccountValues).where(inArray(vermogenAccountValues.accountId, manualRows.map((a) => a.id)))
      : [],
    lastImportDate(bankNumbers),
  ]);

  const accounts: NetWorthAccount[] = [];

  for (const b of netWorthBanks) {
    const flows = flowRows.filter((f) => f.bankId === b.id).map((f) => ({ date: f.date, amount: Number(f.amount) || 0 }));
    // What is owed on a card is a debt, shown as the positive amount still to pay.
    const card = owesOnCard(b);
    const sign = card ? -1 : 1;
    const { series, monthStart } = at(balanceSeries(b.balance, flows, allDates).map((v) => sign * v));
    accounts.push({
      key: `bank-${b.id}`,
      name: b.displayName ?? b.accountNumber ?? "",
      side: card ? "debt" : "asset",
      kind: "cash",
      source: "synced",
      type: "bank",
      icon: b.icon,
      color: b.color,
      values: series,
      start: series[0],
      end: sign * b.balance,
      monthStart,
      href: b.accountNumber ? `/transactions?account=${encodeURIComponent(b.accountNumber)}` : "/settings?panel=accounts",
      group: card ? "debts" : "cash",
      cardType: b.cardType,
      unconfirmed: b.startingBalance == null,
      accountNumber: b.accountNumber,
    });
  }

  let step: { name: string; kind: AssetKind; date: string } | null = null;
  let stepSize = 0;
  for (const a of manualRows) {
    const history = manualHistory(
      valueRows.filter((v) => v.accountId === a.id).map((v) => ({ date: v.date, value: v.value })),
      { value: a.value, lastUpdated: a.lastUpdated },
      today,
    );
    const { series, monthStart } = at(stepSeries(history, allDates));
    const kind = manualKind(a.type);
    const s = biggestStep(history, start, today);
    if (s && Math.abs(s.delta) > stepSize) {
      stepSize = Math.abs(s.delta);
      step = { name: a.name, kind, date: s.date };
    }
    accounts.push({
      key: `manual-${a.id}`,
      name: a.name,
      side: "asset",
      kind,
      source: "entered",
      type: "manual",
      icon: a.icon,
      color: a.color,
      values: series,
      start: series[0],
      end: a.value,
      monthStart,
      href: "#update-balances",
      group: "manual",
      manualType: a.type,
      lastUpdated: a.lastUpdated,
      stale: isStale(a.lastUpdated, today),
    });
  }

  // Debts, both ways, with the Debts page's own balance maths at each date.
  const bankEstimate = await getBankEstimator();
  const balanceOn = (debt: (typeof debtsData.computed)[number]["debt"]) =>
    allDates.map((d) => {
      const capital = Math.max(0, debtBalance(links.debtFor(debt, d), links.paidFor(debt, financialMonthForDate(d, financialMonth)), new Date(`${d}T12:00:00`), links.extrasFor(debt.id)).currentBalance);
      return bankEstimate(debt, capital, d)?.amount ?? capital;
    });
  for (const c of debtsData.computedOwed) {
    const { series, monthStart } = at(balanceOn(c.debt));
    if (Math.max(...series, c.owedBalance) <= 0) continue;
    accounts.push({
      key: `owed-${c.debt.id}`,
      name: c.debt.name,
      side: "asset",
      kind: "cash",
      source: "debts",
      type: "owed",
      icon: c.debt.icon,
      color: c.debt.color,
      values: series,
      start: series[0],
      end: c.owedBalance,
      monthStart,
      href: "/debts",
      group: "debts",
    });
  }
  for (const c of debtsData.computed) {
    if (once.skipDebts.has(c.debt.id)) continue;
    const { series, monthStart } = at(balanceOn(c.debt));
    if (Math.max(...series, c.owedBalance) <= 0) continue;
    accounts.push({
      key: `debt-${c.debt.id}`,
      name: c.debt.name,
      side: "debt",
      kind: "cash",
      source: "debts",
      type: "debt",
      icon: c.debt.icon,
      color: c.debt.color,
      values: series,
      start: series[0],
      end: c.owedBalance,
      monthStart,
      href: "/debts",
      group: "debts",
      minimumPayment: c.instalment,
      interestRate: c.debt.interestRate,
      payoffDate: c.lastPaymentDate ? ymd(c.lastPaymentDate) : null,
      neverPaysOff: c.neverPaysOff,
      bankDate: c.bank?.date,
    });
  }

  // Today's values are the live ones, so the last point is exactly the figure above it.
  for (const a of accounts) a.values[a.values.length - 1] = a.end;
  accounts.sort((x, y) => (x.side === y.side ? y.end - x.end : x.side === "asset" ? -1 : 1));

  const stacked = stackSeries(accounts, dates.length);
  const assets = stacked.assets.at(-1) ?? 0;
  const debts = stacked.debts.at(-1) ?? 0;
  const netWorth = stacked.net.at(-1) ?? 0;

  // A debt is compared like with like. If the bank's payoff value first appears during
  // the month, its starting figure was the schedule's capital: the payment is capital to
  // capital, and the restating to the bank's value gets its own line, never "paid".
  const computedById = new Map(debtsData.computed.map((c) => [c.debt.id, c]));
  const debtChange = (a: NetWorthAccount) => {
    const c = computedById.get(Number(a.key.slice("debt-".length)));
    if (!c) return [{ key: a.key, group: a.group, start: a.monthStart, end: a.end, owed: true }];
    const capitalAt = (d: string) =>
      Math.max(0, debtBalance(links.debtFor(c.debt, d), links.paidFor(c.debt, financialMonthForDate(d, financialMonth)), new Date(`${d}T12:00:00`), links.extrasFor(c.debt.id)).currentBalance);
    const capitalStart = capitalAt(monthBase);
    const capitalEnd = capitalAt(today);
    const bankStart = bankEstimate(c.debt, capitalStart, monthBase)?.amount ?? null;
    const bankEnd = bankEstimate(c.debt, capitalEnd, today)?.amount ?? null;
    if (bankStart != null && bankEnd != null) return [{ key: a.key, group: a.group, start: bankStart, end: bankEnd, owed: true }];
    const payment = { key: a.key, group: "debts" as ChangeGroup, start: capitalStart, end: capitalEnd, owed: true };
    if (bankEnd == null || Math.abs(bankEnd - capitalEnd) < 0.5) return [payment];
    return [payment, { key: a.key, group: "revaluation" as ChangeGroup, start: capitalEnd, end: bankEnd, owed: true }];
  };
  const changes = whatChanged(accounts.flatMap((a) => (a.type === "debt" ? debtChange(a) : [{ key: a.key, group: a.group, start: a.monthStart, end: a.end, owed: a.side === "debt" }])));

  const [forecast, incomeStatuses] = await Promise.all([
    getNetWorthForecast(netWorth, today),
    getBillStatuses(current, financialMonth, ["income"]),
  ]);
  const pendingIncome = incomeStatuses
    .filter((s) => s.dueDate != null && (s.paid === false || (s.paid === null && s.dueDate >= today)))
    .sort((a, b) => a.dueDate!.localeCompare(b.dueDate!))
    .map((s) => ({ name: s.item.name, amount: s.amount ?? 0, dueDate: s.dueDate! }));

  return {
    today,
    start,
    dates,
    current,
    monthStartDate: monthFrom,
    monthTo: financialMonthRangeByMonth(current, financialMonth).to,
    accounts,
    stacked,
    assets,
    debts,
    netWorth,
    changes,
    step,
    projection: forecast.at(-1) ?? null,
    pendingIncome,
    lastImport,
    manual: toManualValues(manualRows, today),
    empty: accounts.length === 0,
  };
}

export type NetWorthData = Awaited<ReturnType<typeof loadNetWorth>>;
