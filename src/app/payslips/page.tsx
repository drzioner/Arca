import { redirect } from "next/navigation";
import { asc } from "drizzle-orm";
import { db } from "@/db";
import { banks } from "@/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { buildPayslipsView, listPayslipsForUser, rowsForYear } from "@/lib/payslip-store";
import { getSalaryIncomeContext } from "@/lib/payslip-income";
import { getIncomeFundingConfig } from "@/lib/app-settings";
import { PayslipsView } from "./payslips-view";

/**
 * "Mi nómina": the household's payroll statements. The figures, concepts and totals of
 * what each desprendible says, plus (1.22.0) the income movement a salary payslip
 * registers or links, and the original PDF kept under the data dir. The main view
 * shows the current year only; previous years are browsed in the history view
 * (/payslips/historia).
 */
export default async function PayslipsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const rows = await listPayslipsForUser(user.id);
  const year = String(new Date().getFullYear());
  const [funding, accounts, salary] = await Promise.all([
    getIncomeFundingConfig(),
    db
      .select({ accountNumber: banks.accountNumber, displayName: banks.displayName })
      .from(banks)
      .orderBy(asc(banks.displayName), asc(banks.accountNumber)),
    getSalaryIncomeContext(),
  ]);

  const current = rowsForYear(rows, year);
  const olderYears = rows.some((row) => {
    const rowYear = (row.periodTo ?? row.periodFrom)?.slice(0, 4) ?? null;
    return rowYear != null && rowYear !== year;
  });

  return (
    <PayslipsView
      data={buildPayslipsView(current)}
      allRows={rows}
      year={year}
      totalCount={rows.length}
      hasOlderYears={olderYears}
      incomeFundingSince={funding.since}
      accounts={accounts.filter((a): a is { accountNumber: string; displayName: string | null } => a.accountNumber != null)}
      salary={salary}
    />
  );
}
