// Saving a salary payslip registers its income (1.22.0): one movement for the net
// amount, filed in the Salary category, linked to the salary recurring item, on the
// salary account, with the funds month the app already computes (a salary paid at the
// month's end funds the next month). When the money is already recorded — a bank
// e-mail alert, a statement import or a manual entry with the same net amount within a
// few days of the period's end — the payslip LINKS to that movement instead of creating
// a second one: the same money is never counted twice. Every other document type
// (prima, cesantías) stays a record only: a bonus is not the salary, and budget/report
// totals read movements, not payslips.
//
// Payroll concepts' rules live in docs/money-semantics.md and docs/payslips.md.
import { and, asc, desc, eq, gte, inArray, isNotNull, notInArray, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { banks, categories, payslips, recurringItems, transactions } from "@/db/schema";
import { recalculateFundsMonths, resolveFundsMonthForWrite, SALARY_CONFIG_KEYS } from "@/lib/funding-month";
import { adjustGoalAmount, goalDeltaForTransaction } from "@/lib/goal-contributions";
import { removeManualCounterparts } from "@/lib/manual-transfer-counterpart";
import { roundToCents } from "@/lib/transaction-splits";
import { addDays, PAYSLIP_INCOME_WINDOW_DAYS } from "@/lib/payslip-dates";

export { addDays, incomeRegistrationDisabledBefore, lastBusinessDayOfPeriod, payslipIncomeMatches, PAYSLIP_INCOME_WINDOW_DAYS } from "@/lib/payslip-dates";

// ─── The salary context ─────────────────────────────────────────────────────

export interface SalaryIncomeContext {
  /** The household's Salary category (configKey Salary; Benefits is the fallback). */
  salaryCategoryId: number | null;
  /** The active salary recurring income item (the one with most movements linked). */
  salaryItemId: number | null;
  /** The account the salary lands on: the last salary deposit's account number. */
  salaryAccount: string | null;
}

export const emptySalaryIncomeContext: SalaryIncomeContext = { salaryCategoryId: null, salaryItemId: null, salaryAccount: null };

/**
 * The household's salary context, as the income form would fill it: the Salary
 * category, the salary recurring item and the account the salary usually lands on (the
 * account of the latest income filed there or linked to the item). All three can be
 * null on a fresh household — the form still saves, the movement just carries less.
 */
export async function getSalaryIncomeContext(): Promise<SalaryIncomeContext> {
  const cats = await db
    .select({ id: categories.id, configKey: categories.configKey })
    .from(categories)
    .where(and(eq(categories.group, "income"), eq(categories.isGroup, false), inArray(categories.configKey, [...SALARY_CONFIG_KEYS])))
    .orderBy(asc(categories.id));
  const salaryCategoryId = cats.find((c) => c.configKey === "Salary")?.id ?? cats[0]?.id ?? null;

  const itemIds = salaryCategoryId != null
    ? await db
        .select({ id: recurringItems.id })
        .from(recurringItems)
        .where(and(eq(recurringItems.type, "income"), eq(recurringItems.active, true), eq(recurringItems.paused, false), eq(recurringItems.dismissed, false), eq(recurringItems.categoryId, salaryCategoryId)))
        .orderBy(asc(recurringItems.id))
    : [];
  // The item with most movements linked wins (the one the household really uses);
  // a tie keeps the first created.
  let salaryItemId: number | null = null;
  let bestCount = -1;
  for (const item of itemIds) {
    const [row] = await db
      .select({ n: sql<number>`count(*)` })
      .from(transactions)
      .where(and(eq(transactions.recurringItemId, item.id), eq(transactions.direction, "income")));
    const count = Number(row?.n ?? 0);
    if (count > bestCount) {
      bestCount = count;
      salaryItemId = item.id;
    }
  }
  if (salaryItemId == null && itemIds.length > 0) salaryItemId = itemIds[0].id;

  const salaryAccount = await getSalaryAccount(salaryCategoryId, salaryItemId);
  return { salaryCategoryId, salaryItemId, salaryAccount };
}

/** The account of the latest salary deposit (the recurring item's or the Salary category's newest income with an account). */
export async function getSalaryAccount(salaryCategoryId: number | null, salaryItemId: number | null): Promise<string | null> {
  if (salaryCategoryId == null && salaryItemId == null) return null;
  const [row] = await db
    .select({ account: transactions.account })
    .from(transactions)
    .where(and(
      eq(transactions.direction, "income"),
      isNotNull(transactions.account),
      or(
        salaryItemId != null ? eq(transactions.recurringItemId, salaryItemId) : sql`0`,
        salaryCategoryId != null ? eq(transactions.categoryId, salaryCategoryId) : sql`0`,
      ),
    ))
    .orderBy(desc(transactions.date), desc(transactions.id))
    .limit(1);
  return row?.account ?? null;
}

/** Whether an account number is a real account (the balances match on banks.accountNumber). */
export async function isKnownAccount(account: string | null): Promise<boolean> {
  if (account == null) return true;
  const [row] = await db.select({ id: banks.id }).from(banks).where(eq(banks.accountNumber, account)).limit(1);
  return row != null;
}

// ─── Link or create ─────────────────────────────────────────────────────────

export type PayslipIncomeResult = { linked: boolean; transactionId: number };

/**
 * The income movements that could be this payslip's salary: same net amount inside the
 * window, income, not already spoken for by another payslip. The most deliberate
 * matches first: linked to the salary item, then filed in the Salary category, then
 * the earliest (the first deposit of the window).
 */
export async function findExistingIncomeForPayslip(
  netPaid: number,
  periodTo: string | null,
  opts: { windowDays?: number; exceptPayslipId?: number } = {},
): Promise<number | null> {
  if (periodTo == null || !Number.isFinite(netPaid) || netPaid <= 0) return null;
  const windowDays = opts.windowDays ?? PAYSLIP_INCOME_WINDOW_DAYS;
  const to = addDays(periodTo, windowDays);
  // Movements another payslip already registered or linked to are taken.
  const spoken = await db
    .select({ id: payslips.incomeTransactionId })
    .from(payslips)
    .where(opts.exceptPayslipId != null
      ? and(isNotNull(payslips.incomeTransactionId), sql`${payslips.id} <> ${opts.exceptPayslipId}`)
      : isNotNull(payslips.incomeTransactionId));
  const spokenIds = spoken.map((row) => row.id!);

  const { salaryCategoryId, salaryItemId } = await getSalaryIncomeContext();
  const rows = await db
    .select({ id: transactions.id, itemId: transactions.recurringItemId, categoryId: transactions.categoryId, date: transactions.date })
    .from(transactions)
    .where(and(
      eq(transactions.direction, "income"),
      gte(transactions.date, periodTo),
      sql`${transactions.date} <= ${to}`,
      sql`abs(${transactions.amount} - ${netPaid}) < 0.01`,
      spokenIds.length > 0 ? notInArray(transactions.id, spokenIds) : sql`1`,
    ))
    .orderBy(desc(sql`case when ${salaryItemId != null && transactions.recurringItemId != null ? sql`${transactions.recurringItemId} = ${salaryItemId}` : sql`0`} then 1 else 0 end`),
      desc(sql`case when ${salaryCategoryId != null && transactions.categoryId != null ? sql`${transactions.categoryId} = ${salaryCategoryId}` : sql`0`} then 1 else 0 end`),
      asc(transactions.date), asc(transactions.id))
    .limit(1);
  return rows[0]?.id ?? null;
}

export interface RegisterPayslipIncomeInput {
  payslipId: number;
  netPaid: number;
  periodTo: string | null;
  /** The pay date (default: the period's last business day, which the client suggests). */
  payDate: string;
  employer: string | null;
  /** The account the salary lands on; defaults to the salary context's. */
  account?: string | null;
}

/**
 * Links the payslip's salary to an existing movement, or creates one. Returns which
 * happened, and the movement's id. The caller only invokes this once per payslip (the
 * route skips it when the payslip already carries a link) so a second save can never
 * duplicate the money.
 */
export async function registerPayslipIncome(input: RegisterPayslipIncomeInput): Promise<PayslipIncomeResult | { error: "unknownAccount" }> {
  // Already linked (a repeated call, or a save that re-runs it): idempotent — the
  // payslip keeps its movement and its created/linked state, nothing is duplicated.
  const [current] = await db
    .select({ transactionId: payslips.incomeTransactionId, created: payslips.incomeCreated })
    .from(payslips)
    .where(eq(payslips.id, input.payslipId))
    .limit(1);
  if (current?.transactionId != null) {
    return { linked: !current.created, transactionId: current.transactionId };
  }

  const existingId = await findExistingIncomeForPayslip(input.netPaid, input.periodTo, { exceptPayslipId: input.payslipId });
  if (existingId != null) {
    await db.update(payslips).set({ incomeTransactionId: existingId, incomeCreated: false, payDate: input.payDate }).where(eq(payslips.id, input.payslipId));
    return { linked: true, transactionId: existingId };
  }

  const context = await getSalaryIncomeContext();
  const account = input.account ?? context.salaryAccount;
  if (!(await isKnownAccount(account))) return { error: "unknownAccount" };

  const description = input.employer ? `Nómina ${input.employer}` : "Nómina";
  const funds = await resolveFundsMonthForWrite({
    direction: "income",
    date: input.payDate,
    categoryId: context.salaryCategoryId,
    recurringItemId: context.salaryItemId,
  });
  const [row] = await db.insert(transactions).values({
    date: input.payDate,
    direction: "income",
    type: "inkomen",
    amount: roundToCents(input.netPaid),
    description,
    categoryId: context.salaryCategoryId,
    recurringItemId: context.salaryItemId,
    account,
    source: "payslip",
    fundsMonth: funds.fundsMonth,
    fundsMonthManual: funds.fundsMonthManual,
  }).returning({ id: transactions.id });
  await db.update(payslips).set({ incomeTransactionId: row.id, incomeCreated: true, payDate: input.payDate }).where(eq(payslips.id, input.payslipId));
  return { linked: false, transactionId: row.id };
}

/**
 * Keeps the movement a payslip CREATED in step with an edit of the payslip: the net
 * amount and the pay date move with it (a merely linked movement is never touched —
 * its money is the owner's own record). Runs after a replace save of a payslip that
 * has an income link and incomeCreated.
 */
export async function syncPayslipCreatedIncome(payslipId: number, netPaid: number | null, payDate: string | null): Promise<void> {
  const [payslip] = await db
    .select({ transactionId: payslips.incomeTransactionId, created: payslips.incomeCreated })
    .from(payslips)
    .where(eq(payslips.id, payslipId))
    .limit(1);
  if (!payslip?.transactionId || !payslip.created) return;
  const [movement] = await db
    .select({ id: transactions.id, amount: transactions.amount, date: transactions.date, goalId: transactions.goalId })
    .from(transactions)
    .where(eq(transactions.id, payslip.transactionId))
    .limit(1);
  if (!movement) return;

  const amount = netPaid != null && Number.isFinite(netPaid) && netPaid > 0 ? roundToCents(netPaid) : null;
  const date = payDate != null && /^\d{4}-\d{2}-\d{2}$/.test(payDate) ? payDate : null;
  const patch: { amount?: number; date?: string } = {};
  if (amount != null && Math.abs(roundToCents(movement.amount) - amount) >= 0.01) patch.amount = amount;
  if (date != null && date !== movement.date) patch.date = date;
  if (Object.keys(patch).length === 0) return;

  // The movement stays the household's; only its figures move with the payslip.
  if (movement.goalId) await adjustGoalAmount(movement.goalId, -goalDeltaForTransaction("income", movement.amount));
  await db.update(transactions).set(patch).where(eq(transactions.id, movement.id));
  if (movement.goalId) await adjustGoalAmount(movement.goalId, goalDeltaForTransaction("income", patch.amount ?? movement.amount));
  if (patch.date != null) await recalculateFundsMonths([movement.id]);
}

/**
 * Removes the movement a payslip CREATED, with the cleanup a transaction deletion
 * always does (the goal it fed, a manual counterpart it might have become). A payslip
 * that only LINKED a movement never deletes it: the owner's own record stays.
 */
export async function removePayslipCreatedIncome(payslipId: number): Promise<number | null> {
  const [payslip] = await db
    .select({ transactionId: payslips.incomeTransactionId, created: payslips.incomeCreated })
    .from(payslips)
    .where(eq(payslips.id, payslipId))
    .limit(1);
  if (!payslip?.transactionId || !payslip.created) return null;
  const id = payslip.transactionId;
  const [movement] = await db
    .select({ goalId: transactions.goalId, amount: transactions.amount, correctedAmount: transactions.correctedAmount })
    .from(transactions)
    .where(eq(transactions.id, id))
    .limit(1);
  if (movement?.goalId) {
    await adjustGoalAmount(movement.goalId, -goalDeltaForTransaction("income", movement.correctedAmount ?? movement.amount));
  }
  await removeManualCounterparts([id]);
  await db.delete(transactions).where(eq(transactions.id, id));
  return id;
}
