import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { getFinancialMonthConfig } from "@/lib/app-settings";
import { currentFinancialMonth, offsetFinancialMonth, todayStr } from "@/lib/date-range";
import { getMonthClosePageData } from "@/lib/month-close";
import { MonthCloseView } from "./month-close-view";

export const dynamic = "force-dynamic";

/**
 * Cierre de mes: one financial month's checklist, per-account reconciliation and
 * close/reopen. Defaults to the previous financial month; ?month=YYYY-MM selects one.
 */
export default async function MonthClosePage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const sp = await searchParams;
  const config = await getFinancialMonthConfig();
  const current = currentFinancialMonth(config);
  const requested = sp.month && /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.month) ? sp.month : null;
  const month = requested ?? offsetFinancialMonth(current, -1);
  const data = await getMonthClosePageData(month, user.id);
  return <MonthCloseView data={data} today={todayStr()} />;
}
