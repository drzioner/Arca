// Cierre de mes: the checklist, per-account reconciliation, month close/reopen and the
// snapshot the lock keeps. The database triggers live in month-lock-sql.ts; this module
// is the only place that reads or writes month_closures and account_reconciliations.
import { and, asc, desc, eq, gte, lt, lte, or } from "drizzle-orm";
import type Database from "better-sqlite3";
import { db } from "@/db";
import {
  accountReconciliations,
  banks,
  debtRecurring,
  debts,
  monthClosures,
  payslips,
  transactions,
  users,
  type AccountReconciliation,
  type Bank,
} from "@/db/schema";
import { getFinancialMonthConfig } from "@/lib/app-settings";
import { getBalanceOn } from "@/lib/account-balances";
import { getBillStatuses } from "@/lib/bill-status";
import { ledgerBalance } from "@/lib/account-names";
import { currentFinancialMonth, financialMonthRangeByMonth, isValidFinancialMonth as isValidMonth, offsetFinancialMonth, shiftDate, todayStr, type FinancialMonthConfig } from "@/lib/date-range";
import { isValidISODate } from "@/lib/date-valid";
import { getMoneyTotals } from "@/lib/money-flow";
import type { MoneyTotals } from "@/lib/money-kind";
import { getNeedsReviewTransactions } from "@/lib/needs-review";
import { getUnrecordedBills } from "@/lib/record-bill-payment";
import { resolveDisplayName } from "@/lib/friendly-names";
import { loadHousehold } from "@/lib/household";
import { isUnpairedOwnMoney, loadImportedOwnCandidates, withOwnMoneyKind } from "@/lib/unpaired-own-money";
import { recordActivity } from "@/lib/activity-log";

const cents = (value: number) => Math.round(value * 100) / 100;

function sameMoney(a: number | null, b: number | null): boolean {
  if (a == null || b == null) return a === b;
  return Math.abs(a - b) < 0.005;
}

// ─── Snapshot of a month ─────────────────────────────────────────────────────

export interface MonthSnapshotAccount {
  id: number;
  name: string;
  card: boolean;
  balance: number | null;
}

/** What closing a month records: the period's income and expense (money-semantics)
 *  and each bank account's balance at the period's end. */
export interface MonthSnapshot {
  version: 1;
  month: string;
  from: string;
  to: string;
  income: number;
  expense: number;
  totals: MoneyTotals;
  accounts: MonthSnapshotAccount[];
}

export interface SnapshotComparison {
  differs: boolean;
  income: { snapshot: number; live: number; differs: boolean };
  expense: { snapshot: number; live: number; differs: boolean };
  accounts: Array<{
    id: number;
    name: string;
    snapshot: number | null;
    live: number | null;
    differs: boolean;
    state: "changed" | "added" | "removed";
  }>;
}

function bankName(bank: Bank): string {
  return bank.displayName ?? bank.accountNumber ?? "";
}

/** Builds the month's snapshot with the one shared totals source (lib/money-flow.ts)
 *  and the account balance rule (getBalanceOn in lib/account-balances.ts). */
export async function buildMonthSnapshot(month: string, config?: FinancialMonthConfig): Promise<MonthSnapshot> {
  const fm = config ?? (await getFinancialMonthConfig());
  const { from, to } = financialMonthRangeByMonth(month, fm);
  const [totals, accounts] = await Promise.all([
    getMoneyTotals({ from, to }),
    db.select().from(banks).orderBy(asc(banks.displayName), asc(banks.accountNumber)),
  ]);
  const balances = await Promise.all(
    accounts.map(async (b) => {
      const balance = await getBalanceOn(b.id, to);
      return {
        id: b.id,
        name: bankName(b),
        card: b.cardType === "creditcard",
        balance: balance == null ? null : cents(balance),
      } satisfies MonthSnapshotAccount;
    }),
  );
  return {
    version: 1,
    month,
    from,
    to,
    income: cents(totals.income),
    expense: cents(totals.spent),
    totals,
    accounts: balances,
  };
}

export function compareMonthSnapshots(snapshot: MonthSnapshot, live: MonthSnapshot): SnapshotComparison {
  const incomeDiffers = !sameMoney(snapshot.income, live.income);
  const expenseDiffers = !sameMoney(snapshot.expense, live.expense);
  const snapById = new Map(snapshot.accounts.map((a) => [a.id, a]));
  const liveById = new Map(live.accounts.map((a) => [a.id, a]));
  const accounts: SnapshotComparison["accounts"] = [];
  for (const s of snapshot.accounts) {
    const l = liveById.get(s.id);
    if (!l) {
      accounts.push({ id: s.id, name: s.name, snapshot: s.balance, live: null, differs: true, state: "removed" });
    } else if (!sameMoney(s.balance, l.balance)) {
      accounts.push({ id: s.id, name: l.name, snapshot: s.balance, live: l.balance, differs: true, state: "changed" });
    }
  }
  for (const l of live.accounts) {
    if (!snapById.has(l.id)) {
      accounts.push({ id: l.id, name: l.name, snapshot: null, live: l.balance, differs: true, state: "added" });
    }
  }
  return {
    differs: incomeDiffers || expenseDiffers || accounts.length > 0,
    income: { snapshot: snapshot.income, live: live.income, differs: incomeDiffers },
    expense: { snapshot: snapshot.expense, live: live.expense, differs: expenseDiffers },
    accounts,
  };
}

export function parseMonthSnapshot(raw: string | null | undefined): MonthSnapshot | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<MonthSnapshot>;
    if (value?.version !== 1 || typeof value.income !== "number" || typeof value.expense !== "number" || !Array.isArray(value.accounts)) return null;
    return value as MonthSnapshot;
  } catch {
    return null;
  }
}

// ─── Checklist ───────────────────────────────────────────────────────────────

export type ChecklistId = "needsReview" | "unrecordedBills" | "expectedIncome" | "unpairedTransfers" | "payslip";

export interface ChecklistItem {
  id: ChecklistId;
  count: number;
  href: string;
}

export interface MonthChecklist {
  items: ChecklistItem[];
  /** Items with something left to do. */
  openItems: ChecklistItem[];
}

/**
 * Everything still pending in a financial month, each with the count and where to fix it:
 * uncategorised/needs-review movements, bills marked paid without a movement, expected
 * income that did not arrive, own-money legs without their counterpart, and (only when
 * this user has any payslip) a salary payslip for the month missing. Private payslips
 * are read for `userId` only.
 */
export async function getMonthChecklist(
  month: string,
  userId: number | null,
  config?: FinancialMonthConfig,
): Promise<MonthChecklist> {
  const fm = config ?? (await getFinancialMonthConfig());
  const { from, to } = financialMonthRangeByMonth(month, fm);
  const [waiting, unrecorded, incomeStatuses, candidates, userPayslips, owedIncomeIds] = await Promise.all([
    getNeedsReviewTransactions(),
    getUnrecordedBills(month),
    getBillStatuses(month, fm, ["income"]),
    loadImportedOwnCandidates({ from, to }),
    userId == null
      ? Promise.resolve([])
      : db
          .select({ documentType: payslips.documentType, periodFrom: payslips.periodFrom, periodTo: payslips.periodTo })
          .from(payslips)
          .where(eq(payslips.userId, userId)),
    db
      .select({ id: debtRecurring.recurringItemId })
      .from(debtRecurring)
      .innerJoin(debts, eq(debts.id, debtRecurring.debtId))
      .where(eq(debts.direction, "owed")),
  ]);
  const sqlite = (db as unknown as { $client: Database.Database }).$client;
  const own = withOwnMoneyKind(candidates, loadHousehold(sqlite));
  const unpaired = own.filter((row) => isUnpairedOwnMoney(row));

  const owed = new Set(owedIncomeIds.map((row) => row.id));
  const expectedIncome = incomeStatuses.filter(
    (s) => s.paid !== true && !s.skipped && !s.item.isReimbursement && !owed.has(s.item.id),
  );
  const needsReview = waiting.filter((row) => row.date >= from && row.date <= to);

  const hasAnyPayslip = userPayslips.length > 0;
  const hasSalaryPayslip = userPayslips.some(
    (row) => row.documentType === "salary" && (row.periodTo?.slice(0, 7) ?? row.periodFrom?.slice(0, 7)) === month,
  );

  const items: ChecklistItem[] = [
    { id: "needsReview", count: needsReview.length, href: "/transactions/needs-review" },
    { id: "unrecordedBills", count: unrecorded.length, href: `/transactions/upcoming?month=${month}` },
    { id: "expectedIncome", count: expectedIncome.length, href: `/transactions/upcoming?month=${month}` },
    { id: "unpairedTransfers", count: unpaired.length, href: `/transactions?from=${from}&to=${to}` },
  ];
  if (hasAnyPayslip) items.push({ id: "payslip", count: hasSalaryPayslip ? 0 : 1, href: "/payslips" });

  return { items, openItems: items.filter((item) => item.count > 0) };
}

// ─── Close / reopen ──────────────────────────────────────────────────────────

export interface MonthClosureView {
  month: string;
  from: string;
  to: string;
  closedBy: number | null;
  closedByName: string | null;
  closedAt: string;
  snapshot: MonthSnapshot | null;
}

export type CloseMonthResult =
  | { ok: true; closure: MonthClosureView; alreadyClosed: boolean }
  | { ok: false; error: "invalid_month" }
  | { ok: false; error: "month_not_ended"; closesFrom: string };

export type ReopenMonthResult =
  | { ok: true; month: string }
  | { ok: false; error: "invalid_month" | "not_closed" };

async function readClosure(month: string): Promise<MonthClosureView | null> {
  const [row] = await db
    .select({ closure: monthClosures, userName: users.name })
    .from(monthClosures)
    .leftJoin(users, eq(users.id, monthClosures.closedBy))
    .where(eq(monthClosures.month, month))
    .limit(1);
  if (!row) return null;
  return {
    month: row.closure.month,
    from: row.closure.periodFrom,
    to: row.closure.periodTo,
    closedBy: row.closure.closedBy,
    closedByName: row.userName,
    closedAt: row.closure.closedAt,
    snapshot: parseMonthSnapshot(row.closure.snapshot),
  };
}

export async function getMonthClosure(month: string): Promise<MonthClosureView | null> {
  if (!isValidMonth(month)) return null;
  return readClosure(month);
}

/**
 * Closes a financial month: records its real date range, who closed it, when, and the
 * snapshot of its income, expense and account balances. A month whose period has not
 * ended (period_to >= today) cannot be closed: the page disables the action and the
 * server refuses with month_not_ended. Closing is allowed with open checklist items
 * (the UI confirms listing them); the caller decides whether to close.
 */
export async function closeMonth(month: string, userId: number | null): Promise<CloseMonthResult> {
  if (!isValidMonth(month)) return { ok: false, error: "invalid_month" };
  const existing = await readClosure(month);
  if (existing) return { ok: true, closure: existing, alreadyClosed: true };

  const config = await getFinancialMonthConfig();
  const { from, to } = financialMonthRangeByMonth(month, config);
  if (to >= todayStr()) return { ok: false, error: "month_not_ended", closesFrom: shiftDate(to, 1) };
  const snapshot = await buildMonthSnapshot(month, config);
  const inserted = await db
    .insert(monthClosures)
    .values({
      month,
      periodFrom: from,
      periodTo: to,
      closedBy: userId,
      snapshot: JSON.stringify(snapshot),
    })
    .onConflictDoNothing()
    .returning();
  if (inserted.length === 0) {
    const raced = await readClosure(month);
    if (raced) return { ok: true, closure: raced, alreadyClosed: true };
    return { ok: false, error: "invalid_month" };
  }
  const closure = await readClosure(month);
  if (!closure) return { ok: false, error: "invalid_month" };
  await recordActivity(
    {
      kind: "monthClosed",
      params: { month, from, to, income: snapshot.income, expense: snapshot.expense },
      affectedCount: 1,
      refs: {},
      undoData: null,
    },
    userId,
  );
  return { ok: true, closure, alreadyClosed: false };
}

/** Reopens a closed month (deletes the closure row, unlocking the triggers) and logs it. */
export async function reopenMonth(month: string, userId: number | null): Promise<ReopenMonthResult> {
  if (!isValidMonth(month)) return { ok: false, error: "invalid_month" };
  const [removed] = await db.delete(monthClosures).where(eq(monthClosures.month, month)).returning();
  if (!removed) return { ok: false, error: "not_closed" };
  await recordActivity(
    {
      kind: "monthReopened",
      params: { month, from: removed.periodFrom, to: removed.periodTo },
      affectedCount: 1,
      refs: {},
      undoData: null,
    },
    userId,
  );
  return { ok: true, month };
}

// ─── Reconciliation ──────────────────────────────────────────────────────────

export interface ReconciliationMovement {
  id: number;
  date: string;
  name: string;
  direction: string;
  amount: number;
}

export interface ReconciliationPreview {
  bank: { id: number; name: string; card: boolean; accountNumber: string | null };
  date: string;
  /** Signed in the app's convention: a credit card's debt is below zero. */
  bankBalance: number;
  /** getBalanceOn(bankId, date); null when the account has no set balance yet. */
  appBalance: number | null;
  /** bankBalance − appBalance; null without an app balance. */
  difference: number | null;
  previous: { id: number; date: string; bankBalance: number; appBalance: number | null } | null;
  /** The account's movements since the previous reconciliation, only when it differs. */
  movements: ReconciliationMovement[];
  movementCount: number;
}

export interface SavedReconciliationView extends AccountReconciliation {
  userName: string | null;
  difference: number | null;
  previous: { id: number; date: string; bankBalance: number; appBalance: number | null } | null;
  movements: ReconciliationMovement[];
  movementCount: number;
}

async function findPreviousReconciliation(bankId: number, date: string, beforeId?: number) {
  const where = beforeId != null
    ? and(
        eq(accountReconciliations.bankId, bankId),
        or(
          lt(accountReconciliations.date, date),
          and(eq(accountReconciliations.date, date), lt(accountReconciliations.id, beforeId)),
        ),
      )
    : and(eq(accountReconciliations.bankId, bankId), lte(accountReconciliations.date, date));
  const [row] = await db
    .select()
    .from(accountReconciliations)
    .where(where)
    .orderBy(desc(accountReconciliations.date), desc(accountReconciliations.id))
    .limit(1);
  return row
    ? { id: row.id, date: row.date, bankBalance: row.bankBalance, appBalance: row.appBalance }
    : null;
}

async function movementsSince(bank: Bank, fromExclusive: string | null, toInclusive: string): Promise<ReconciliationMovement[]> {
  if (!bank.accountNumber) return [];
  const rows = await db
    .select({
      id: transactions.id,
      date: transactions.date,
      description: transactions.description,
      customName: transactions.customName,
      direction: transactions.direction,
      amount: transactions.amount,
    })
    .from(transactions)
    .where(
      and(
        eq(transactions.account, bank.accountNumber),
        fromExclusive ? gte(transactions.date, fromExclusive) : undefined,
        lte(transactions.date, toInclusive),
      ),
    )
    .orderBy(asc(transactions.date), asc(transactions.id));
  // "Since the previous reconciliation" means strictly after its date; if a row exists
  // on the previous date it was part of that reconciliation's balance.
  return rows
    .filter((row) => fromExclusive == null || row.date > fromExclusive)
    .map((row) => ({
      id: row.id,
      date: row.date,
      name: resolveDisplayName(row),
      direction: row.direction,
      amount: row.amount,
    }));
}

function detailFor(
  bankBalance: number,
  appBalance: number | null,
  previous: { id: number; date: string; bankBalance: number; appBalance: number | null } | null,
  movements: ReconciliationMovement[],
) {
  const difference = appBalance == null ? null : cents(bankBalance - appBalance);
  const differs = difference != null && Math.abs(difference) >= 0.005;
  return {
    difference,
    previous,
    movements: differs ? movements.slice(0, 50) : [],
    movementCount: differs ? movements.length : 0,
  };
}

/**
 * The live comparison for one account/date/input: what the bank shows is converted to
 * the app's signed convention (a credit card's "owed" becomes negative), getBalanceOn is
 * read for that date, and the movements since the previous reconciliation are listed
 * only when the difference is not zero. Nothing is written.
 */
export async function previewReconciliation(bankId: number, date: string, bankShown: number): Promise<ReconciliationPreview | { error: "invalid" | "bank_not_found" }> {
  if (!Number.isInteger(bankId) || bankId <= 0 || !isValidISODate(date) || typeof bankShown !== "number" || !Number.isFinite(bankShown)) {
    return { error: "invalid" };
  }
  const [bank] = await db.select().from(banks).where(eq(banks.id, bankId));
  if (!bank) return { error: "bank_not_found" };
  const signedBank = cents(ledgerBalance(cents(bankShown), bank.cardType));
  const [app, previous] = await Promise.all([
    getBalanceOn(bank.id, date),
    findPreviousReconciliation(bank.id, date),
  ]);
  const appBalance = app == null ? null : cents(app);
  const difference = appBalance == null ? null : cents(signedBank - appBalance);
  const differs = difference != null && Math.abs(difference) >= 0.005;
  const movements = differs ? await movementsSince(bank, previous?.date ?? null, date) : [];
  const detail = detailFor(signedBank, appBalance, previous, movements);
  return {
    bank: { id: bank.id, name: bankName(bank), card: bank.cardType === "creditcard", accountNumber: bank.accountNumber },
    date,
    bankBalance: signedBank,
    appBalance,
    ...detail,
  };
}

export interface SaveReconciliationInput {
  bankId: number;
  date: string;
  /** What the bank shows: for a credit card this is what is owed (positive). */
  bankBalance: number;
  userId: number | null;
}

export type SaveReconciliationResult =
  | { ok: true; reconciliation: SavedReconciliationView; preview: ReconciliationPreview }
  | { ok: false; error: "invalid" | "bank_not_found" | "invalid_balance" };

/**
 * Saves one reconciliation. Never creates an adjustment movement or changes a starting
 * balance: it only records the bank's figure, Arca's figure for that date and who did it.
 */
export async function saveReconciliation(input: SaveReconciliationInput): Promise<SaveReconciliationResult> {
  const { bankId, date, bankBalance, userId } = input;
  if (!Number.isInteger(bankId) || bankId <= 0 || !isValidISODate(date) || typeof bankBalance !== "number" || !Number.isFinite(bankBalance)) {
    return { ok: false, error: "invalid" };
  }
  const [bank] = await db.select().from(banks).where(eq(banks.id, bankId));
  if (!bank) return { ok: false, error: "bank_not_found" };
  if (bank.cardType === "creditcard" && bankBalance < 0) return { ok: false, error: "invalid_balance" };
  const signedBank = cents(ledgerBalance(cents(bankBalance), bank.cardType));
  const app = await getBalanceOn(bank.id, date);
  const appBalance = app == null ? null : cents(app);
  const [row] = await db
    .insert(accountReconciliations)
    .values({ bankId, date, bankBalance: signedBank, appBalance, userId })
    .returning();

  const previous = await findPreviousReconciliation(bank.id, date, row.id);
  const difference = appBalance == null ? null : cents(signedBank - appBalance);
  const differs = difference != null && Math.abs(difference) >= 0.005;
  const movements = differs ? await movementsSince(bank, previous?.date ?? null, date) : [];
  const detail = detailFor(signedBank, appBalance, previous, movements);
  return {
    ok: true,
    reconciliation: { ...row, userName: null, difference, previous: detail.previous, movements: detail.movements, movementCount: detail.movementCount },
    preview: {
      bank: { id: bank.id, name: bankName(bank), card: bank.cardType === "creditcard", accountNumber: bank.accountNumber },
      date,
      bankBalance: signedBank,
      appBalance,
      difference,
      previous: detail.previous,
      movements: detail.movements,
      movementCount: detail.movementCount,
    },
  };
}

/** The latest saved reconciliations of one account with their stored comparison. */
export async function listReconciliations(bankId: number, limit = 5): Promise<SavedReconciliationView[]> {
  const [bank] = await db.select().from(banks).where(eq(banks.id, bankId));
  if (!bank) return [];
  const rows = await db
    .select({ row: accountReconciliations, userName: users.name })
    .from(accountReconciliations)
    .leftJoin(users, eq(users.id, accountReconciliations.userId))
    .where(eq(accountReconciliations.bankId, bankId))
    .orderBy(desc(accountReconciliations.date), desc(accountReconciliations.id))
    .limit(limit);
  const out: SavedReconciliationView[] = [];
  for (const { row, userName } of rows) {
    const previous = await findPreviousReconciliation(bankId, row.date, row.id);
    const difference = row.appBalance == null ? null : cents(row.bankBalance - row.appBalance);
    const differs = difference != null && Math.abs(difference) >= 0.005;
    const movements = differs ? await movementsSince(bank, previous?.date ?? null, row.date) : [];
    const detail = detailFor(row.bankBalance, row.appBalance, previous, movements);
    out.push({ ...row, userName, ...detail });
  }
  return out;
}

// ─── Page data ───────────────────────────────────────────────────────────────

export interface ReconciliationAccountView {
  bank: Bank;
  /** Name of the account's holder, or null for a joint account (no holder). */
  holderName: string | null;
  reconciliations: SavedReconciliationView[];
}

export interface MonthClosePageData {
  month: string;
  from: string;
  to: string;
  currentMonth: string;
  monthOptions: string[];
  closure: MonthClosureView | null;
  liveSnapshot: MonthSnapshot | null;
  comparison: SnapshotComparison | null;
  checklist: MonthChecklist;
  accounts: ReconciliationAccountView[];
}

export async function getMonthClosePageData(month: string, userId: number | null): Promise<MonthClosePageData> {
  const config = await getFinancialMonthConfig();
  const selected = isValidMonth(month) ? month : "";
  const from = selected ? financialMonthRangeByMonth(selected, config).from : "";
  const to = selected ? financialMonthRangeByMonth(selected, config).to : "";
  const [closure, checklist, bankRows] = await Promise.all([
    selected ? readClosure(selected) : Promise.resolve(null),
    selected ? getMonthChecklist(selected, userId, config) : Promise.resolve({ items: [], openItems: [] }),
    db
      .select({ bank: banks, holderName: users.name })
      .from(banks)
      .leftJoin(users, eq(users.id, banks.holderUserId))
      .orderBy(asc(banks.displayName), asc(banks.accountNumber)),
  ]);
  const [liveSnapshot, reconciliations] = await Promise.all([
    closure && selected ? buildMonthSnapshot(selected, config) : Promise.resolve(null),
    Promise.all(
      bankRows.map(async ({ bank, holderName }) => ({ bank, holderName: bank.holderUserId == null ? null : holderName, reconciliations: await listReconciliations(bank.id) })),
    ),
  ]);
  const comparison = closure?.snapshot && liveSnapshot ? compareMonthSnapshots(closure.snapshot, liveSnapshot) : null;
  const current = currentFinancialMonth(config);
  const options = new Set<string>();
  for (let offset = -24; offset <= 1; offset++) options.add(offsetFinancialMonth(current, offset));
  if (selected) options.add(selected);
  if (closure) options.add(closure.month);
  const monthOptions = [...options].sort().reverse();
  return {
    month: selected,
    from,
    to,
    currentMonth: current,
    monthOptions,
    closure,
    liveSnapshot,
    comparison,
    checklist,
    accounts: reconciliations,
  };
}

export type { AccountReconciliation, Bank };
