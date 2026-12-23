import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { deletePayslip, setPayslipShared } from "@/lib/payslip-store";

/**
 * The owner's controls on one of their payslips: `PATCH` turns household sharing on or
 * off, `DELETE` removes the payslip and its concept lines. Both answer 404 when the id
 * is not one of the caller's own payslips — a shared payslip stays its owner's to
 * manage, so a household member who can see it still cannot change or delete it.
 */
export async function PATCH(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body: unknown = await req.json().catch(() => null);
  const { id, shared } = (body ?? {}) as { id?: unknown; shared?: unknown };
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
  const { id } = (body ?? {}) as { id?: unknown };
  if (typeof id !== "number" || !Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ error: "invalid" }, { status: 422 });
  }

  const deleted = await deletePayslip(user.id, id);
  if (!deleted) return NextResponse.json({ error: "notFound" }, { status: 404 });

  revalidatePath("/payslips");
  return NextResponse.json({ deleted: true });
}
