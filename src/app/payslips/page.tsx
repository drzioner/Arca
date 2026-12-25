import { redirect } from "next/navigation";
import { asc } from "drizzle-orm";
import { db } from "@/db";
import { banks } from "@/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { buildPayslipViewSelection, listPayslipPeople, listPayslipsForUser } from "@/lib/payslip-store";
import { getSalaryIncomeContext } from "@/lib/payslip-income";
import { getIncomeFundingConfig } from "@/lib/app-settings";
import { PayslipsView } from "./payslips-view";

/**
 * "Mi nómina": the household's payroll statements. Every member sees every member's
 * payslips and original files; totals, the evolution chart and the document types are
 * shown per person (default: the signed-in user), with an explicit "Hogar" sum. The
 * main view shows the current year only; previous years are browsed in the history
 * view (/payslips/historia).
 */
export default async function PayslipsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const rows = await listPayslipsForUser(user.id);
  const year = String(new Date().getFullYear());
  const [funding, accounts, salary, people] = await Promise.all([
    getIncomeFundingConfig(),
    db
      .select({ accountNumber: banks.accountNumber, displayName: banks.displayName })
      .from(banks)
      .orderBy(asc(banks.displayName), asc(banks.accountNumber)),
    getSalaryIncomeContext(),
    listPayslipPeople(),
  ]);
  const selection = buildPayslipViewSelection(rows, people, { id: user.id, name: user.name }, year);

  return (
    <PayslipsView
      views={selection.views}
      defaultKey={selection.defaultKey}
      showSelector={selection.showSelector}
      members={selection.members}
      rows={rows}
      year={year}
      incomeFundingSince={funding.since}
      accounts={accounts.filter((a): a is { accountNumber: string; displayName: string | null } => a.accountNumber != null)}
      salary={salary}
    />
  );
}
