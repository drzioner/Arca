import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { deletePayslip, setEmployerForUser, setPayslipShared } from "@/lib/payslip-store";
import { isMonthClosedError } from "@/lib/month-closed";
import { monthClosedResponse } from "@/lib/month-closed-response";

/**
 * The owner's controls on their payslips: `PATCH` turns household sharing on or off for
 * one row (`{ id, shared }`) or corrects the employer on all their rows at once
 * (`{ employer }`); `DELETE` removes one payslip and its concept lines. Both answer 404
 * when the id is not one of the caller's own payslips — a shared payslip stays its
 * owner's to manage, so a household member who can see it still cannot change it.
 */
export async function PATCH(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body: unknown = await req.json().catch(() => null);
  const { id, shared, employer } = (body ?? {}) as { id?: unknown; shared?: unknown; employer?: unknown };
  if (id === undefined && shared === undefined && (typeof employer === "string" || employer === null)) {
    const updated = await setEmployerForUser(user.id, employer === null ? null : employer.trim() || null);
    revalidatePath("/payslips");
    return NextResponse.json({ updated });
  }
  if (typeof id !== "number" || !Number.isInteger(id) || id <= 0 || typeof shared !== "boolean") {
    return NextResponse.json({ error: "invalid" }, { status: 422 });
  }

  const changed = await setPayslipShared(user.id, id, shared);
  if (!changed) return NextResponse.json({ error: "notFound" }, { status: 404 });

  revalidatePath("/payslips");
  return NextResponse.json({ shared });
}

export async function DELETE(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body: unknown = await req.json().catch(() => null);
  const { id, removeTransaction } = (body ?? {}) as { id?: unknown; removeTransaction?: unknown };
  if (typeof id !== "number" || !Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ error: "invalid" }, { status: 422 });
  }

  // removeTransaction: the owner's answer to "this payslip created its income
  // movement — remove it too?". A payslip that only linked a movement never removes
  // one, whatever the flag says (payslip-store checks incomeCreated itself).
  try {
    const deleted = await deletePayslip(user.id, id, { removeTransaction: removeTransaction === true });
    if (!deleted) return NextResponse.json({ error: "notFound" }, { status: 404 });
  } catch (error) {
    if (isMonthClosedError(error)) return monthClosedResponse();
    console.error("payslip: delete failed before removing the row", { id, error });
    return NextResponse.json({ error: "Could not delete file" }, { status: 500 });
  }

  revalidatePath("/payslips");
  revalidatePath("/payslips/historia");
  revalidatePath("/", "layout");
  return NextResponse.json({ deleted: true });
}
