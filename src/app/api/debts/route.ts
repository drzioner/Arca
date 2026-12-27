import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { debts, debtRecurring, recurringItems } from "@/db/schema";
import { removeDebtDocumentFiles } from "@/lib/debt-documents";
import { and, asc, eq, gt, inArray, isNull, or } from "drizzle-orm";
import { requireAuth } from "@/lib/auth";
import { findRecurringItemByName } from "@/lib/recurring-dedupe";
import { getFinancialMonthConfig } from "@/lib/app-settings";
import { defaultRecurringPart } from "@/lib/budget-parts";
import { getDebtRecurringLinks } from "@/lib/debt-recurring-paid";
import { debtTermsProblem, withNewRate } from "@/lib/debt-terms";
import { syncLinkedBillsPeriod } from "@/lib/debt-bill-sync";
import { todayStr } from "@/lib/date-range";
import { computeDebt, debtBillPeriod, debtEffectivePaid } from "@/app/debts/debt-shared";

/**
 * Mark a debt as settled: whatever hasn't been paid back by now isn't expected any more —
 * the same rule as settling an advance. The total drops to what was received (so it reads
 * as fully settled without claiming money that never arrived), the balance to zero from
 * today, and the linked recurring bills end today so the forecast stops expecting them.
 */
async function settleDebt(id: number) {
  const [debt] = await db.select().from(debts).where(eq(debts.id, id));
  if (!debt) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const { linkMap, paidFor, extrasFor, debtFor } = await getDebtRecurringLinks(await getFinancialMonthConfig());
  const effective = debtFor(debt);
  const { amountPaid, currentBalance } = computeDebt(effective, paidFor(effective), extrasFor(debt.id));
  const received = Math.max(0, Math.round(debtEffectivePaid(effective, amountPaid, currentBalance) * 100) / 100);
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

  const [row] = await db
    .update(debts)
    .set({ startingBalance: 0, originalAmount: received > 0 ? received : null, balanceDate: today, fromMovements: false })
    .where(eq(debts.id, id))
    .returning();
  const billIds = linkMap.get(id) ?? [];
  if (billIds.length > 0) {
    await db
      .update(recurringItems)
      .set({ endDate: today })
      .where(and(inArray(recurringItems.id, billIds), or(isNull(recurringItems.endDate), gt(recurringItems.endDate, today))));
  }
  return NextResponse.json(row);
}

export async function GET() {
  const denied = await requireAuth();
  if (denied) return denied;

  const rows = await db.select().from(debts).orderBy(asc(debts.name));
  return NextResponse.json(rows);
}

export async function POST(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;

  const { recurringIds, createRecurringBill, recurringCategoryId, ...data } = await req.json();
  const problem = debtTermsProblem(data);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  delete data.rateHistory;
  delete data.fromMovements;
  const [row] = await db.insert(debts).values(data).returning();

  const linkIds: number[] = Array.isArray(recurringIds) ? [...recurringIds] : [];
  if (createRecurringBill) {
    // Reuse an existing bill with the same name instead of creating a duplicate
    // (see recurring-dedupe.ts) — otherwise create one from the debt's own fields.
    const existing = await findRecurringItemByName(data.name ?? "");
    if (existing) {
      if (!linkIds.includes(existing.id)) linkIds.push(existing.id);
    } else {
      // syncLinkedBillsPeriod below is what keeps every linked bill aligned with the
      // debt, but the period is written here too so the row is never briefly (or, if
      // linking fails, permanently) left without the start date the user just entered.
      const { startDate, dueDay } = debtBillPeriod(row);
      // Someone paying the household back is money coming in: no debt payment, and no part
      // of the budget.
      const type = row.direction === "owed" ? "income" : "debt";
      const [bill] = await db
        .insert(recurringItems)
        .values({
          name: data.name,
          type,
          amount: data.minimumPayment || 0,
          frequency: "monthly",
          budgetType: type === "income" ? null : defaultRecurringPart(type),
          categoryId: recurringCategoryId ?? null,
          notes: data.notes ?? null,
          startDate,
          dueDay,
          active: true,
          source: "manual",
        })
        .returning();
      linkIds.push(bill.id);
    }
  }
  if (linkIds.length > 0) {
    await db.insert(debtRecurring).values(linkIds.map((rid) => ({ debtId: row.id, recurringItemId: rid })));
    await syncLinkedBillsPeriod(row, linkIds);
  }
  return NextResponse.json(row, { status: 201 });
}

export async function PATCH(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;

  const body = await req.json();
  // { id, settle: true } settles the debt — see settleDebt.
  if (body.settle === true) return settleDebt(Number(body.id));
  const { id, recurringIds, recurringCategoryId, createRecurringBill, ...data } = body;
  void recurringCategoryId; void createRecurringBill;
  const problem = debtTermsProblem(data);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  delete data.rateHistory;
  delete data.fromMovements;
  if (Number(data.startingBalance) > 0) data.fromMovements = false;
  const [before] = await db.select().from(debts).where(eq(debts.id, id));
  if (!before) return NextResponse.json({ error: "Not found" }, { status: 404 });
  // A new rate on a debt whose rate moves applies from this month; the months before it
  // keep the rate they had. On a fixed rate it is a correction, as it always was.
  if (before.rateType === "variable" && data.rateType === "variable" && data.interestRate !== undefined && (data.interestRate ?? 0) !== (before.interestRate ?? 0)) {
    Object.assign(data, withNewRate({ ...before, balanceDate: data.balanceDate ?? before.balanceDate }, data.interestRate, todayStr().slice(0, 7)));
  }
  const [row] = await db.update(debts).set(data).where(eq(debts.id, id)).returning();
  // Replace the recurring-bill links
  await db.delete(debtRecurring).where(eq(debtRecurring.debtId, id));
  if (Array.isArray(recurringIds) && recurringIds.length > 0) {
    await db.insert(debtRecurring).values(recurringIds.map((rid: number) => ({ debtId: id, recurringItemId: rid })));
    // Keep the linked bills' start/end dates in sync with the (possibly changed) debt.
    await syncLinkedBillsPeriod(row, recurringIds);
  }
  return NextResponse.json(row);
}

export async function DELETE(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;

  const { id } = await req.json();
  if (Number.isInteger(Number(id))) await removeDebtDocumentFiles(Number(id));
  await db.delete(debts).where(eq(debts.id, id));
  return NextResponse.json({ ok: true });
}
