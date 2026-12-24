import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { debtBankValues, debtPayments, type Debt } from "@/db/schema";
import { todayStr } from "@/lib/date-range";
import { getDebtTrails, type DebtTrailEntry } from "@/lib/debt-trail";
import { estimatePayoff, uniqueDebtPayments, type BankEstimate, type BankPayment, type BankValue } from "@/lib/debt-bank-value";

export type BankEstimator = (
  debt: Pick<Debt, "id" | "direction" | "interestRate">,
  capital: number,
  asOf?: string,
) => BankEstimate | null;

/** Loads bank values and payments once; the returned function answers per debt and date.
 *  Only money you owe has a bank payoff figure. */
export async function getBankEstimator(trails?: Map<number, DebtTrailEntry[]>): Promise<BankEstimator> {
  const rows = await db.select().from(debtBankValues).orderBy(asc(debtBankValues.date), asc(debtBankValues.id));
  if (rows.length === 0) return () => null;

  const [allTrails, marks] = await Promise.all([
    trails ?? getDebtTrails(),
    db.select().from(debtPayments).where(eq(debtPayments.kind, "minimum")),
  ]);
  const values = new Map<number, BankValue[]>();
  for (const r of rows) values.set(r.debtId, [...(values.get(r.debtId) ?? []), { id: r.id, date: r.date, amount: r.amount }]);
  const payments = new Map<number, BankPayment[]>();
  for (const debtId of values.keys()) {
    const trail = allTrails.get(debtId) ?? [];
    payments.set(
      debtId,
      uniqueDebtPayments(
        trail.filter((e) => e.kind === "payment"),
        trail.filter((e) => e.kind === "logged"),
        marks.filter((m) => m.debtId === debtId),
      ),
    );
  }

  return (debt, capital, asOf = todayStr()) =>
    debt.direction === "owed"
      ? null
      : estimatePayoff({
          values: values.get(debt.id) ?? [],
          payments: payments.get(debt.id) ?? [],
          capital,
          annualNominal: debt.interestRate,
          today: asOf,
        });
}
