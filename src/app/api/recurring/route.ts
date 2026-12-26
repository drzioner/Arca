import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { debts, debtRecurring, recurringItems } from "@/db/schema";
import { eq, asc, inArray } from "drizzle-orm";
import { recurringPeriodStatus } from "@/lib/recurring-status";
import { getCurrentUser, requireAuth } from "@/lib/auth";
import { onboardingInvitee } from "@/lib/onboarding-access";
import { applyAllRules } from "@/lib/apply-rules";
import { withConsistentAmount } from "@/lib/amount-mode";
import { toBudgetPart } from "@/lib/budget-parts";
import { loadRecurringEstimates, withEstimates } from "@/lib/recurring-estimate";
import { findRecurringItemByName } from "@/lib/recurring-dedupe";
import { debtBillPeriod } from "@/app/debts/debt-shared";
import { firstPaymentDate } from "@/lib/debt-terms";
import { syncLinkedBillsPeriod } from "@/lib/debt-bill-sync";
import { normalizeMatchPatterns } from "@/lib/recurring-patterns";
import { FUNDING_MODES, recalculateFundsMonths } from "@/lib/funding-month";
import { applyRecurringSpendTag, spendTagExists } from "@/lib/spend-tags";
import { transactions } from "@/db/schema";

// When a bill linked to a debt has its start date changed, mirror it back onto the debt
// (start date + month), then re-project the debt's last-payment date onto every one of
// that debt's linked bills — so start dates sync both ways and the end date stays led by
// the debt's own computation.
async function syncDebtFromBill(billId: number, newStartDate: string | null) {
  if (!newStartDate) return;
  const links = await db.select({ debtId: debtRecurring.debtId }).from(debtRecurring).where(eq(debtRecurring.recurringItemId, billId));
  for (const { debtId } of links) {
    const [debt] = await db.select().from(debts).where(eq(debts.id, debtId));
    if (!debt) continue;
    if (debt.firstPaymentMonth) {
      // The bill starts on the first payment, not on the debt's start: move that, and the
      // payment day with it (the start date keeps its own month).
      const month = debt.startDate?.slice(0, 7) ?? debt.startMonth;
      const [y, m] = month.split("-").map(Number);
      const day = Math.min(Number(newStartDate.slice(8, 10)) || 1, new Date(y, m, 0).getDate());
      const unchanged = newStartDate === firstPaymentDate(debt);
      const [moved] = await db
        .update(debts)
        .set({
          firstPaymentMonth: newStartDate.slice(0, 7),
          startDate: unchanged ? debt.startDate : `${month}-${String(day).padStart(2, "0")}`,
        })
        .where(eq(debts.id, debtId))
        .returning();
      await syncLinkedBillsPeriod(moved);
      continue;
    }
    const startMonth = newStartDate.slice(0, 7);
    if (debt.instalmentType !== "fixed") {
      const [moved] = await db.update(debts).set({ startDate: newStartDate, startMonth }).where(eq(debts.id, debtId)).returning();
      await syncLinkedBillsPeriod(moved);
      continue;
    }
    await db.update(debts).set({ startDate: newStartDate, startMonth }).where(eq(debts.id, debtId));
    const dueDay = Number(newStartDate.slice(8, 10)) || 1;
    const endDate = debtBillPeriod({ ...debt, startDate: newStartDate, startMonth, balanceDate: newStartDate }).endDate;
    const billLinks = await db.select({ rid: debtRecurring.recurringItemId }).from(debtRecurring).where(eq(debtRecurring.debtId, debtId));
    await db.update(recurringItems).set({ startDate: newStartDate, dueDay, endDate }).where(inArray(recurringItems.id, billLinks.map((b) => b.rid)));
  }
}

// The editor sends altMatchPatterns as a list of names (or null); the column holds them
// as JSON text. Blank names are dropped, and an empty main pattern takes the first one.
function withStoredPatterns<T extends Record<string, unknown>>(data: T): T {
  if (!("altMatchPatterns" in data)) return data;
  // A PATCH that leaves the main pattern alone keeps it; only the extra names change.
  if (!("matchPattern" in data)) {
    return { ...data, altMatchPatterns: normalizeMatchPatterns(null, data.altMatchPatterns, { promote: false }).altMatchPatterns };
  }
  const main = typeof data.matchPattern === "string" ? data.matchPattern : null;
  return { ...data, ...normalizeMatchPatterns(main, data.altMatchPatterns) };
}

/** The body with its budget type in the stored form, or null when it names one that doesn't exist. */
function withStoredBudgetType<T extends Record<string, unknown>>(data: T): T | null {
  if (!("budgetType" in data)) return data;
  const budgetType = toBudgetPart(data.budgetType);
  return budgetType === undefined ? null : { ...data, budgetType };
}

const unknownBudgetType = () => NextResponse.json({ error: "Unknown budget type" }, { status: 400 });
const invalidRange = () => NextResponse.json({ error: "A variable amount needs a minimum and a maximum" }, { status: 400 });

/** The body with its funding mode in the stored form, or null when it isn't one: a
 * recurring item's choice is "automatic"/"same_month"/"next_month" or null (automatic);
 * anything else (a number, a boolean, an unknown word) is rejected with a 400. */
function storedFundingMode<T extends Record<string, unknown>>(data: T): T | null {
  if (!("fundingMode" in data)) return data;
  const value = data.fundingMode;
  if (value === null || value === undefined) return { ...data, fundingMode: null };
  if (typeof value === "string" && FUNDING_MODES.includes(value as never)) return data;
  return null;
}

/**
 * The item's choice and category re-flow to its movements: their automatic funds months
 * follow (lib/funding-month.ts). `previousLinkedIds` are rows linked before the change,
 * so a row the item just stopped matching is recalculated too.
 */
async function recalcItemFundsMonths(itemId: number, previousLinkedIds: number[] = []) {
  const linked = await db.select({ id: transactions.id }).from(transactions).where(eq(transactions.recurringItemId, itemId));
  const ids = [...new Set([...linked.map((r) => r.id), ...previousLinkedIds])];
  if (ids.length > 0) await recalculateFundsMonths(ids);
}

export async function GET() {
  const denied = await requireAuth();
  if (denied) return denied;

  const rows = await db
    .select({
      id: recurringItems.id,
      name: recurringItems.name,
      type: recurringItems.type,
      amount: recurringItems.amount,
      amountMode: recurringItems.amountMode,
      frequency: recurringItems.frequency,
      dueDay: recurringItems.dueDay,
      budgetType: recurringItems.budgetType,
      active: recurringItems.active,
      paused: recurringItems.paused,
      notes: recurringItems.notes,
      matchPattern: recurringItems.matchPattern,
      altMatchPatterns: recurringItems.altMatchPatterns,
      matchWholeWord: recurringItems.matchWholeWord,
      matchAmount: recurringItems.matchAmount,
      matchAmountMin: recurringItems.matchAmountMin,
      matchAmountMax: recurringItems.matchAmountMax,
      categoryId: recurringItems.categoryId,
      friendlyName: recurringItems.friendlyName,
      icon: recurringItems.icon,
      iconColor: recurringItems.iconColor,
      source: recurringItems.source,
      // Included so a row from here is a complete RecurringItem — clients (the
      // transaction sheet's recurrence card) hand it straight to RecurringDetailDialog.
      signature: recurringItems.signature,
      dismissed: recurringItems.dismissed,
      startDate: recurringItems.startDate,
      endDate: recurringItems.endDate,
      sharedReimbursedAmount: recurringItems.sharedReimbursedAmount,
      sharedWithCount: recurringItems.sharedWithCount,
      isReimbursement: recurringItems.isReimbursement,
      fundingMode: recurringItems.fundingMode,
      spendTagId: recurringItems.spendTagId,
      planTotal: recurringItems.planTotal,
      planParts: recurringItems.planParts,
    })
    .from(recurringItems)
    .orderBy(asc(recurringItems.type), asc(recurringItems.name));
  // A variable item shows its estimate, like everywhere else.
  return NextResponse.json(withEstimates(rows, await loadRecurringEstimates()));
}

const householdOnly = () => NextResponse.json({ error: "Household settings belong to the household." }, { status: 403 });

async function denyOnboardingInvitee() {
  const user = await getCurrentUser();
  return user && onboardingInvitee(user) ? householdOnly() : null;
}

export async function POST(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;
  const inviteeDenied = await denyOnboardingInvitee();
  if (inviteeDenied) return inviteeDenied;

  const parsed = withStoredBudgetType(await req.json());
  if (!parsed) return unknownBudgetType();
  const validated = storedFundingMode(parsed);
  if (!validated) return NextResponse.json({ error: "Unknown funding mode" }, { status: 400 });
  if ("spendTagId" in validated && validated.spendTagId !== null && validated.spendTagId !== undefined) {
    const tagId = Number(validated.spendTagId);
    if (!Number.isInteger(tagId) || tagId <= 0 || !(await spendTagExists(tagId))) {
      return NextResponse.json({ error: "Unknown spend tag" }, { status: 400 });
    }
    validated.spendTagId = tagId;
  }
  const body = withConsistentAmount(validated);
  if (!body) return invalidRange();
  const existing = await findRecurringItemByName(body.name ?? "");
  if (existing) {
    return NextResponse.json(
      { error: "duplicate", message: `A recurring item named "${existing.name}" already exists.`, existing },
      { status: 409 },
    );
  }
  const [row] = await db.insert(recurringItems).values(withStoredPatterns(body)).returning();
  // Backfill existing transactions so the new item's category/link/friendly name apply.
  await applyAllRules();
  await recalcItemFundsMonths(row.id);
  if (row.spendTagId != null) await applyRecurringSpendTag(row.id, null);
  return NextResponse.json(row, { status: 201 });
}

export async function PATCH(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;
  const inviteeDenied = await denyOnboardingInvitee();
  if (inviteeDenied) return inviteeDenied;

  const { id, ...raw } = await req.json();
  const parsed = withStoredBudgetType(raw);
  if (!parsed) return unknownBudgetType();
  const validated = storedFundingMode(parsed);
  if (!validated) return NextResponse.json({ error: "Unknown funding mode" }, { status: 400 });
  if ("spendTagId" in validated && validated.spendTagId !== null && validated.spendTagId !== undefined) {
    const tagId = Number(validated.spendTagId);
    if (!Number.isInteger(tagId) || tagId <= 0 || !(await spendTagExists(tagId))) {
      return NextResponse.json({ error: "Unknown spend tag" }, { status: 400 });
    }
    validated.spendTagId = tagId;
  }
  const [current] = await db.select().from(recurringItems).where(eq(recurringItems.id, id));
  if (!current) return NextResponse.json({ error: "Recurring item not found" }, { status: 404 });
  const body = withConsistentAmount(validated, current);
  if (!body) return invalidRange();
  // Rows linked now, so the ones the change unlinks are recalculated too.
  const previousLinked = await db.select({ id: transactions.id }).from(transactions).where(eq(transactions.recurringItemId, id));
  const data = withStoredPatterns(body);
  // Switching Active by hand pauses or resumes the item, which the date lifecycle then
  // respects. Only a real change counts: the editor always sends `active`, and an item
  // the lifecycle switched off (ended) must not become "paused" by saving another field.
  if (typeof data.active === "boolean" && data.paused === undefined && current.active !== data.active) {
    data.paused = !data.active;
  }
  // The pause choice also sets the switch: paused is off; resumed is on, unless the item
  // still waits for its start date (the lifecycle switches it on that day).
  if (data.paused === true) data.active = false;
  else if (data.paused === false && data.active === undefined) {
    data.active = recurringPeriodStatus({ startDate: data.startDate !== undefined ? data.startDate : current.startDate, endDate: null }) !== "future";
  }
  const [row] = await db.update(recurringItems).set(data).where(eq(recurringItems.id, id)).returning();
  if (!row) return NextResponse.json({ error: "Recurring item not found" }, { status: 404 });
  // If this bill is linked to a debt and its start date changed, sync it back to the debt.
  if (data.startDate !== undefined) await syncDebtFromBill(id, row.startDate);
  // Re-apply so pattern/amount/category edits re-flow to matching transactions.
  await applyAllRules();
  await recalcItemFundsMonths(id, previousLinked.map((r) => r.id));
  if ("spendTagId" in data) {
    await applyRecurringSpendTag(id, current.spendTagId !== row.spendTagId ? current.spendTagId : null);
  }
  return NextResponse.json(row);
}

export async function DELETE(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;
  const inviteeDenied = await denyOnboardingInvitee();
  if (inviteeDenied) return inviteeDenied;

  const { id } = await req.json();
  const [existing] = await db
    .select({ source: recurringItems.source })
    .from(recurringItems)
    .where(eq(recurringItems.id, id));
  if (!existing) return NextResponse.json({ error: "Recurring item not found" }, { status: 404 });
  const wasLinked = await db.select({ id: transactions.id }).from(transactions).where(eq(transactions.recurringItemId, id));

  if (existing.source === "auto") {
    // Soft-dismiss: keep the row (with its signature) so the detector never recreates it, but
    // deactivate it so it stops matching. Restorable via PATCH { id, dismissed: false }.
    await db
      .update(recurringItems)
      .set({ dismissed: true, active: false })
      .where(eq(recurringItems.id, id));
  } else {
    await db.delete(recurringItems).where(eq(recurringItems.id, id));
  }
  // Unlink transactions from the now-gone/inactive item (and re-flow rules).
  await applyAllRules();
  await recalcItemFundsMonths(id, wasLinked.map((r) => r.id));
  return NextResponse.json({ ok: true });
}
