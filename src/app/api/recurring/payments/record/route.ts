import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { requireAuth } from "@/lib/auth";
import { recordBillPayment } from "@/lib/record-bill-payment";

/** Records the movement of a bill marked paid without one (lib/record-bill-payment.ts). */
export async function POST(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;

  const { recurringItemId, month } = await req.json();
  if (!Number.isInteger(recurringItemId) || typeof month !== "string" || !/^\d{4}-\d{2}$/.test(month)) {
    return NextResponse.json({ error: "Missing recurringItemId or month" }, { status: 400 });
  }
  const recorded = await recordBillPayment(recurringItemId, month);
  if (!recorded) return NextResponse.json({ error: "Nothing to record" }, { status: 409 });
  revalidatePath("/", "layout");
  return NextResponse.json(recorded, { status: 201 });
}
