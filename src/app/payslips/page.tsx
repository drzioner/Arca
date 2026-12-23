import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { buildPayslipsView, listPayslipsForUser } from "@/lib/payslip-store";
import { PayslipsView } from "./payslips-view";

/** "Mi nómina": the household's payroll statements. A read-only ledger of what each
 *  desprendible says — it never creates transactions or changes income, budget or
 *  reports, because the salary's bank deposit is already counted there. */
export default async function PayslipsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const rows = await listPayslipsForUser(user.id);
  return <PayslipsView data={buildPayslipsView(rows)} />;
}
