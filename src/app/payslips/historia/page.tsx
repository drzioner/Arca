import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { buildPayslipViewSelection, listPayslipPeople, listPayslipsForUser } from "@/lib/payslip-store";
import { HistoryView } from "./historia-view";

/** The payslip history: every year the household has desprendibles for, browsed one
 *  year at a time and compared side by side (net, deductions, pension, health,
 *  withholding). Everything is split per person, with an explicit "Hogar" sum and no
 *  silent mixing across members; the main view (/payslips) stays the current year only. */
export default async function PayslipsHistoryPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const rows = await listPayslipsForUser(user.id);
  const people = await listPayslipPeople();
  const selection = buildPayslipViewSelection(rows, people, { id: user.id, name: user.name });
  return (
    <HistoryView
      views={selection.views}
      defaultKey={selection.defaultKey}
      showSelector={selection.showSelector}
      members={selection.members}
    />
  );
}
