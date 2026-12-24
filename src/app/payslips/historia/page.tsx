import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { buildPayslipsView, listPayslipsForUser } from "@/lib/payslip-store";
import { HistoryView } from "./historia-view";

/** The payslip history: every year the household has desprendibles for, browsed one
 *  year at a time and compared side by side (net, deductions, pension, health,
 *  withholding). The main view (/payslips) stays the current year only. */
export default async function PayslipsHistoryPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const rows = await listPayslipsForUser(user.id);
  return <HistoryView data={buildPayslipsView(rows)} rows={rows} />;
}
