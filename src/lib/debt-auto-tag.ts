// Ties an expense to the debt it pays, only when there is no doubt: the amount is that
// debt's instalment (±1), it is dated inside the early-payment window of its due date and
// the description names the lender. Two debts that qualify mean no tag. The owner sees
// and removes the link in the movement detail.
import { getPersonalLoans } from "@/lib/personal-loans";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/db";
import { appSettings, categories, debtPayments, debtRecurring, debts, transactions, type Debt } from "@/db/schema";
import { computeDebt, computeDebtPayoffSchedule } from "@/app/debts/debt-shared";
import { debtSettlements, upcomingDueDate } from "@/lib/debt-month-paid";
import { isInternalTransferExpr } from "@/lib/internal-transfers";
import { dateInRanges, listClosedRanges } from "@/lib/month-lock";

const BACKFILL_KEY = "debt_auto_tag_backfill";

/** Words of a debt's name that say what it is, not who lent the money. */
const GENERIC_WORDS = new Set([
  "abono", "apartamento", "banco", "bancaria", "carro", "cartera", "casa", "compra", "consumo", "credito", "cuota",
  "deuda", "hipoteca", "hipotecario", "inversion", "libranza", "libre", "moto", "prestamo", "rotativo", "tarjeta",
  "vehiculo", "vivienda", "bank", "card", "credit", "debt", "loan", "mortgage",
]);

const words = (text: string) => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().split(/[^a-z0-9]+/);

/** Whether `description` carries a distinctive word of the debt's name. */
export function namesLender(description: string, debtName: string): boolean {
  const said = new Set(words(description));
  return words(debtName).some((w) => w.length >= 4 && !GENERIC_WORDS.has(w) && said.has(w));
}

const monthOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;

async function loadOweDebts() {
  const [rows, links, payments, loans] = await Promise.all([
    db.select().from(debts),
    db.select().from(debtRecurring),
    db.select().from(debtPayments),
    getPersonalLoans(),
  ]);
  const extras = payments.filter((p) => p.kind === "extra");
  return rows
    .filter((d: Debt) => (d.direction ?? "owe") === "owe" && d.minimumPayment > 0)
    .map((debt) => {
      const computed = computeDebt(loans.debtFor(debt), null, [...extras.filter((e) => e.debtId === debt.id), ...loans.repaymentsFor(debt.id)]);
      const schedule = new Map(
        computeDebtPayoffSchedule(debt, computed.currentBalance, computed.lastRecordedMonth).map((e) => [monthOf(e.date), e.amount]),
      );
      return {
        debt,
        linked: links.some((l) => l.debtId === debt.id),
        balance: computed.currentBalance,
        lastMonth: computed.lastPaymentDate ? monthOf(computed.lastPaymentDate) : null,
        marks: payments.filter((p) => p.debtId === debt.id && p.kind === "minimum"),
        instalmentIn: (month: string) => schedule.get(month) ?? computed.instalment,
      };
    })
    .filter((d) => d.balance > 0);
}

/**
 * Tags those of `ids` that unambiguously pay a debt instalment; returns how many. Skips
 * movements in closed months, matched to a recurring bill, or between own accounts.
 */
export async function autoTagDebtPayments(ids: readonly number[]): Promise<number> {
  if (ids.length === 0) return 0;
  const open = await loadOweDebts();
  if (open.length === 0) return 0;
  const closed = await listClosedRanges();
  const rows = await db
    .select({
      id: transactions.id,
      date: transactions.date,
      amount: transactions.amount,
      description: transactions.description,
      rawDescription: transactions.rawDescription,
      manuallyCategorized: transactions.manuallyCategorized,
    })
    .from(transactions)
    .where(and(
      inArray(transactions.id, [...ids]),
      eq(transactions.direction, "expense"),
      isNull(transactions.debtId),
      isNull(transactions.recurringItemId),
      isNull(transactions.transferType),
      eq(transactions.isManualTransfer, false),
      eq(transactions.isReimbursement, false),
    ))
    .orderBy(asc(transactions.date), asc(transactions.id));
  const own = new Set(
    (await db.select({ id: transactions.id }).from(transactions).where(and(inArray(transactions.id, [...ids]), isInternalTransferExpr))).map((r) => r.id),
  );
  const [loans] = await db.select({ id: categories.id }).from(categories).where(and(eq(categories.configKey, "Loans"), eq(categories.isGroup, false)));

  let tagged = 0;
  for (const row of rows) {
    if (own.has(row.id) || dateInRanges(row.date, closed)) continue;
    const text = `${row.description} ${row.rawDescription ?? ""}`;
    const fits = open.flatMap((d) => {
      const due = upcomingDueDate(d.debt, row.date, d.lastMonth);
      const fitsIt = due != null && Math.abs(Math.abs(row.amount) - d.instalmentIn(due.slice(0, 7))) <= 1 && namesLender(text, d.debt.name);
      return fitsIt ? [{ ...d, due }] : [];
    });
    // A linked bill settles its own debt; it still counts towards ambiguity.
    if (fits.length !== 1 || fits[0].linked) continue;
    const [{ debt, due, lastMonth, marks }] = fits;
    const already = await db
      .select({ debtId: transactions.debtId, direction: transactions.direction, date: transactions.date, amount: transactions.amount })
      .from(transactions)
      .where(and(eq(transactions.debtId, debt.id), eq(transactions.direction, "expense")));
    // Only when it settles an instalment not yet paid (the oldest overdue one first).
    const before = debtSettlements(debt, marks, already, lastMonth);
    const after = debtSettlements(debt, marks, [...already, { debtId: debt.id, direction: "expense", date: row.date, amount: row.amount }], lastMonth);
    if ([...after.keys()].every((m) => before.has(m))) continue;
    // The same shape as a repayment picked in Needs review (resolve-movement.ts); a
    // category the owner chose stays.
    await db
      .update(transactions)
      .set({
        debtId: debt.id,
        notTransfer: true,
        ...(row.manuallyCategorized
          ? {}
          : { categoryId: loans?.id ?? null, budgetTypeOverride: "schulden", aiSuggestedCategoryId: null }),
      })
      .where(eq(transactions.id, row.id));
    tagged++;
  }
  return tagged;
}

/**
 * The same rule over the movements stored before it existed. Runs once, so a link the
 * owner removes afterwards is never put back.
 */
export async function autoTagExistingOnce(): Promise<number> {
  const [done] = await db.select().from(appSettings).where(eq(appSettings.key, BACKFILL_KEY));
  if (done) return 0;
  const ids = await db.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.direction, "expense"), isNull(transactions.debtId)))
    .orderBy(asc(transactions.date));
  let tagged = 0;
  // In slices: SQLite bounds the variables of one statement.
  for (let i = 0; i < ids.length; i += 500) tagged += await autoTagDebtPayments(ids.slice(i, i + 500).map((r) => r.id));
  await db.insert(appSettings).values({ key: BACKFILL_KEY, value: "done" }).onConflictDoNothing();
  return tagged;
}
