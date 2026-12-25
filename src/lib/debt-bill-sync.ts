import { eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { debtRecurring, recurringItems } from "@/db/schema";
import type { Debt } from "@/db/schema";
import { debtBillPeriod } from "@/app/debts/debt-shared";

// Push the debt's period (first payment, due day and computed last payment) onto every
// linked recurring bill, so a debt and its bills always share one period and the bill
// reminders follow it. The debt's computed end date is leading (see debtBillPeriod), hence
// bills can't set their own end date (the recurring editor hides it for linked bills).
export async function syncLinkedBillsPeriod(debt: Debt, billIds?: number[]) {
  const ids = billIds ?? (await db.select({ id: debtRecurring.recurringItemId }).from(debtRecurring).where(eq(debtRecurring.debtId, debt.id))).map((r) => r.id);
  if (ids.length === 0) return;
  await db.update(recurringItems).set(debtBillPeriod(debt)).where(inArray(recurringItems.id, ids));
}
