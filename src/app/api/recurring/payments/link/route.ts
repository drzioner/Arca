import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { requireAuth } from "@/lib/auth";
import { linkBillPayment } from "@/lib/record-bill-payment";
import { isMonthClosedError } from "@/lib/month-closed";
import { monthClosedResponse } from "@/lib/month-closed-response";

/** Ties a bill marked paid to the movement that paid it (lib/record-bill-payment.ts). */
export async function POST(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;

  const { recurringItemId, month, transactionId } = await req.json();
  if (!Number.isInteger(recurringItemId) || !Number.isInteger(transactionId) || typeof month !== "string" || !/^\d{4}-\d{2}$/.test(month)) {
    return NextResponse.json({ error: "Missing recurringItemId, month or transactionId" }, { status: 400 });
  }
  try {
    if (!(await linkBillPayment(recurringItemId, month, transactionId))) return NextResponse.json({ error: "Nothing to link" }, { status: 409 });
  } catch (error) {
    if (isMonthClosedError(error)) return monthClosedResponse();
    throw error;
  }
  revalidatePath("/", "layout");
  return NextResponse.json({ ok: true });
}
