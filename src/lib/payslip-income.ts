// Saving a salary payslip registers its income (1.22.0): one movement for the net
// amount, filed in the Salary category, linked to the salary recurring item, on the
// salary account, with the funds month the app already computes (a salary paid at the
// month's end funds the next month). When the money is already recorded — a bank
// e-mail alert, a statement import or a manual entry on the chosen salary account with
// salary evidence inside the period's window (periodEnd-10 to periodEnd+7, tolerance of
// one currency unit) — the payslip LINKS to that movement instead of creating a second
// one: the same money is never counted twice. Near matches (within 1%) or two equal
// candidates are returned for the owner's confirmation instead of guessed. Every other
// document type (prima, cesantías) stays a record only: a bonus is not the salary, and
// budget/report totals read movements, not payslips.
//
// Payroll concepts' rules live in docs/money-semantics.md and docs/payslips.md.
import { and, asc, eq, gte, inArray, isNotNull, isNull, lte, ne, notInArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { banks, categories, payslips, recurringItems, transactions } from "@/db/schema";
import { recalculateFundsMonths, resolveFundsMonthForWrite, SALARY_CONFIG_KEYS } from "@/lib/funding-month";
import { adjustGoalAmount, goalDeltaForTransaction } from "@/lib/goal-contributions";
import { isSalaryLikeText } from "@/lib/income-basis";
import { notInternalTransferCondition, normalizeAccountNumber } from "@/lib/internal-transfers";
import { removeManualCounterparts, COUNTERPART_SOURCE } from "@/lib/manual-transfer-counterpart";
import { roundToCents } from "@/lib/transaction-splits";
import { payslipIncomeMatchStrength, payslipIncomeWindow, type PayslipIncomeMatchStrength } from "@/lib/payslip-dates";
import { isTransactionMonthClosed } from "@/lib/month-lock";

export {
  addDays,
  canRegisterPayslipIncome,
  incomeRegistrationDisabledBefore,
  lastBusinessDayOfPeriod,
  payslipIncomeMatches,
  payslipIncomeMatchStrength,
  payslipIncomeWindow,
  PAYSLIP_INCOME_AMOUNT_TOLERANCE,
  PAYSLIP_INCOME_NEAR_RATIO,
  PAYSLIP_INCOME_WINDOW_DAYS,
  PAYSLIP_INCOME_WINDOW_DAYS_AFTER,
  PAYSLIP_INCOME_WINDOW_DAYS_BEFORE,
} from "@/lib/payslip-dates";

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
      sql`(${salaryItemId != null ? eq(transactions.recurringItemId, salaryItemId) : sql`0`} OR ${salaryCategoryId != null ? eq(transactions.categoryId, salaryCategoryId) : sql`0`})`,
    ))
    .orderBy(sql`${transactions.date} desc`, sql`${transactions.id} desc`)
    .limit(1);
  return row?.account ?? null;
}

/** Whether an account number is a real account (the balances match on banks.accountNumber). */
export async function isKnownAccount(account: string | null): Promise<boolean> {
  if (account == null) return true;
  const [row] = await db.select({ id: banks.id }).from(banks).where(eq(banks.accountNumber, account)).limit(1);
  return row != null;
}

// ─── Matching recorded income ───────────────────────────────────────────────

export interface PayslipIncomeMatch {
  id: number;
  date: string;
  amount: number;
  description: string;
  account: string | null;
  strength: PayslipIncomeMatchStrength;
}

export interface FindIncomeMatchesOptions {
  /** The chosen salary account (null = explicitly none; undefined = the household context's). */
  account?: string | null;
  exceptPayslipId?: number;
  context?: SalaryIncomeContext;
}

/**
 * Every recorded income that could be this payslip's salary: same chosen account,
 * salary evidence (the Salary category, the salary recurring item, or a payroll
 * description), not a reimbursement or a transfer, inside the period's window, and
 * within the exact tolerance (1 unit) or the near band (1%). Movements already spoken
 * for by another payslip are excluded. Exact matches sort before near matches.
 */
export async function findIncomeMatchesForPayslip(
  netPaid: number | null,
  periodTo: string | null,
  opts: FindIncomeMatchesOptions = {},
): Promise<PayslipIncomeMatch[]> {
  if (netPaid == null || !Number.isFinite(netPaid) || netPaid <= 0) return [];
  const window = payslipIncomeWindow(periodTo);
  if (!window) return [];
  const context = opts.context ?? (await getSalaryIncomeContext());
  const chosenAccount = normalizeAccountNumber(opts.account !== undefined ? opts.account : context.salaryAccount);

  const spokenWhere = opts.exceptPayslipId != null
    ? and(isNotNull(payslips.incomeTransactionId), sql`${payslips.id} <> ${opts.exceptPayslipId}`)
    : isNotNull(payslips.incomeTransactionId);
  const spoken = await db.select({ id: payslips.incomeTransactionId }).from(payslips).where(spokenWhere);
  const spokenIds = spoken.map((row) => row.id).filter((id): id is number => id != null);

  const rows = await db
    .select({
      id: transactions.id,
      date: transactions.date,
      amount: transactions.amount,
      description: transactions.description,
      rawDescription: transactions.rawDescription,
      account: transactions.account,
      categoryId: transactions.categoryId,
      recurringItemId: transactions.recurringItemId,
    })
    .from(transactions)
    .where(
      and(
        eq(transactions.direction, "income"),
        gte(transactions.date, window.from),
        lte(transactions.date, window.to),
        eq(transactions.isReimbursement, false),
        notInternalTransferCondition,
        ne(transactions.source, COUNTERPART_SOURCE),
        spokenIds.length > 0 ? notInArray(transactions.id, spokenIds) : sql`1`,
      ),
    )
    .orderBy(asc(transactions.date), asc(transactions.id));

  const matches: PayslipIncomeMatch[] = [];
  for (const row of rows) {
    // A movement filed on another account belongs to somebody else's salary; one with
    // no account recorded yet may be this salary (the owner can enter it by hand).
    const rowAccount = normalizeAccountNumber(row.account);
    if (rowAccount != null && rowAccount !== chosenAccount) continue;
    const hasSalaryEvidence =
      (context.salaryCategoryId != null && row.categoryId === context.salaryCategoryId) ||
      (context.salaryItemId != null && row.recurringItemId === context.salaryItemId) ||
      isSalaryLikeText(row.description) ||
      isSalaryLikeText(row.rawDescription);
    if (!hasSalaryEvidence) continue;
    const strength = payslipIncomeMatchStrength({ date: row.date, amount: row.amount }, periodTo, netPaid);
    if (strength == null) continue;
    matches.push({
      id: row.id,
      date: row.date,
      amount: row.amount,
      description: row.description,
      account: row.account,
      strength,
    });
  }
  return matches.sort((a, b) => {
    if (a.strength !== b.strength) return a.strength === "exact" ? -1 : 1;
    return a.date.localeCompare(b.date) || a.id - b.id;
  });
}

/**
 * The income movement that could be this payslip's salary when there is exactly one
 * exact candidate. Ambiguous or near candidates return null so nothing is picked or
 * duplicated without the owner's confirmation.
 */
export async function findExistingIncomeForPayslip(
  netPaid: number | null,
  periodTo: string | null,
  opts: { windowDays?: number; exceptPayslipId?: number; account?: string | null } = {},
): Promise<number | null> {
  const matches = await findIncomeMatchesForPayslip(netPaid, periodTo, {
    account: opts.account,
    exceptPayslipId: opts.exceptPayslipId,
  });
  const exact = matches.filter((match) => match.strength === "exact");
  return exact.length === 1 ? exact[0].id : null;
}

// ─── Link or create ─────────────────────────────────────────────────────────

export type PayslipIncomeResult = { linked: boolean; transactionId: number };
export type PayslipIncomeFailure =
  | { error: "unknownAccount" }
  | { error: "invalidNet" }
  | { error: "ambiguous"; candidates: PayslipIncomeMatch[] };

const incomeLockState = globalThis as typeof globalThis & { __payslipIncomeLock?: Promise<void> };

/** Serializes the link/create decision in this process so a double submit can never
 *  create two movements; the insert + payslip link below are also one SQLite transaction. */
async function withIncomeLock<T>(fn: () => Promise<T>): Promise<T> {
  const previous = incomeLockState.__payslipIncomeLock ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  incomeLockState.__payslipIncomeLock = previous.then(() => gate);
  await previous;
  try {
    return await fn();
  } finally {
    release();
  }
}

class AlreadyLinkedError extends Error {}

export interface RegisterPayslipIncomeInput {
  payslipId: number;
  netPaid: number | null;
  periodTo: string | null;
  /** The pay date (default: the period's last business day, which the client suggests). */
  payDate: string;
  employer: string | null;
  /** The chosen salary account; explicit null = no account, omitted = the salary context's. */
  account?: string | null;
  /** The owner chose one of the candidates (near match or ambiguous list) to link. */
  linkTransactionId?: number;
  /** The owner confirmed a new movement even when near matches were listed. */
  createNewIncome?: boolean;
}

/**
 * Links the payslip's salary to an existing movement, or creates one. Returns which
 * happened, and the movement's id. Exact matches link automatically when unique; near
 * or multiple candidates return { error: "ambiguous", candidates } for the owner to
 * decide instead of guessing. Atomic: a double submit never creates two movements.
 */
export async function registerPayslipIncome(input: RegisterPayslipIncomeInput): Promise<PayslipIncomeResult | PayslipIncomeFailure> {
  return withIncomeLock(async () => {
    const [current] = await db
      .select({ transactionId: payslips.incomeTransactionId, created: payslips.incomeCreated })
      .from(payslips)
      .where(eq(payslips.id, input.payslipId))
      .limit(1);
    if (current?.transactionId != null) {
      return { linked: !current.created, transactionId: current.transactionId };
    }

    if (input.netPaid == null || !Number.isFinite(input.netPaid) || input.netPaid <= 0) {
      return { error: "invalidNet" };
    }

    const context = await getSalaryIncomeContext();
    const chosenAccount = normalizeAccountNumber(input.account !== undefined ? input.account : context.salaryAccount);
    const matches = await findIncomeMatchesForPayslip(input.netPaid, input.periodTo, {
      account: chosenAccount,
      exceptPayslipId: input.payslipId,
      context,
    });

    const link = async (transactionId: number): Promise<PayslipIncomeResult> => {
      const result = await db
        .update(payslips)
        .set({ incomeTransactionId: transactionId, incomeCreated: false, payDate: input.payDate })
        .where(and(eq(payslips.id, input.payslipId), isNull(payslips.incomeTransactionId)))
        .run();
      if (result.changes === 0) {
        const [already] = await db
          .select({ transactionId: payslips.incomeTransactionId, created: payslips.incomeCreated })
          .from(payslips)
          .where(eq(payslips.id, input.payslipId))
          .limit(1);
        if (already?.transactionId != null) return { linked: !already.created, transactionId: already.transactionId };
      }
      return { linked: true, transactionId };
    };

    if (input.linkTransactionId != null) {
      const chosen = matches.find((match) => match.id === input.linkTransactionId);
      if (!chosen) return { error: "ambiguous", candidates: matches };
      return link(chosen.id);
    }

    if (!input.createNewIncome) {
      const exact = matches.filter((match) => match.strength === "exact");
      if (exact.length === 1) return link(exact[0].id);
      if (exact.length > 1 || matches.length > 0) return { error: "ambiguous", candidates: matches };
    }

    if (!(await isKnownAccount(chosenAccount))) return { error: "unknownAccount" };

    const description = input.employer ? `Nómina ${input.employer}` : "Nómina";
    const amount = roundToCents(input.netPaid);
    const funds = await resolveFundsMonthForWrite({
      direction: "income",
      date: input.payDate,
      categoryId: context.salaryCategoryId,
      recurringItemId: context.salaryItemId,
    });
    let transactionId: number;
    try {
      transactionId = db.transaction((tx) => {
        const inserted = tx
          .insert(transactions)
          .values({
            date: input.payDate,
            direction: "income",
            type: "inkomen",
            amount,
            description,
            categoryId: context.salaryCategoryId,
            recurringItemId: context.salaryItemId,
            account: chosenAccount,
            source: "payslip",
            fundsMonth: funds.fundsMonth,
            fundsMonthManual: funds.fundsMonthManual,
          })
          .run();
        const id = Number(inserted.lastInsertRowid);
        const updated = tx
          .update(payslips)
          .set({ incomeTransactionId: id, incomeCreated: true, payDate: input.payDate })
          .where(and(eq(payslips.id, input.payslipId), isNull(payslips.incomeTransactionId)))
          .run();
        if (updated.changes === 0) throw new AlreadyLinkedError();
        return id;
      });
    } catch (error) {
      if (error instanceof AlreadyLinkedError) {
        const [already] = await db
          .select({ transactionId: payslips.incomeTransactionId, created: payslips.incomeCreated })
          .from(payslips)
          .where(eq(payslips.id, input.payslipId))
          .limit(1);
        if (already?.transactionId != null) return { linked: !already.created, transactionId: already.transactionId };
      }
      throw error;
    }
    return { linked: false, transactionId };
  });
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
  // A figure/date change is blocked inside a closed month; refuse before the goal
  // contribution is touched so the failed save leaves no partial change.
  if (await isTransactionMonthClosed(movement.id)) throw new Error("month_closed");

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
  if (await isTransactionMonthClosed(id)) throw new Error("month_closed");
  if (movement?.goalId) {
    await adjustGoalAmount(movement.goalId, -goalDeltaForTransaction("income", movement.correctedAmount ?? movement.amount));
  }
  await removeManualCounterparts([id]);
  await db.delete(transactions).where(eq(transactions.id, id));
  return id;
}

/**
 * A payslip that is no longer a salary document must not keep a link to an income
 * movement. A movement it created is removed; one it only linked is the owner's own
 * record and stays; either way the payslip's income link is cleared.
 */
export async function clearPayslipIncomeForNonSalary(payslipId: number): Promise<void> {
  await removePayslipCreatedIncome(payslipId);
  await db
    .update(payslips)
    .set({ incomeTransactionId: null, incomeCreated: false })
    .where(eq(payslips.id, payslipId));
}
