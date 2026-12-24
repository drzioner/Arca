import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { requireAuth, getCurrentUser } from "@/lib/auth";
import { reopenMonth } from "@/lib/month-close";
import { isValidFinancialMonth } from "@/lib/date-range";

/** Reopen a closed month; the change is recorded in the activity log. */
export async function POST(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await req.json().catch(() => null)) as { month?: unknown } | null;
  if (!isValidFinancialMonth(body?.month)) return NextResponse.json({ error: "invalid_month" }, { status: 400 });
  const result = await reopenMonth(body.month, user.id);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.error === "not_closed" ? 404 : 400 });
  }
  revalidatePath("/", "layout");
  revalidatePath("/month-close");
  return NextResponse.json({ ok: true, month: result.month });
}
