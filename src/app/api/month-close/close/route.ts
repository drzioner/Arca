import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { requireAuth, getCurrentUser } from "@/lib/auth";
import { closeMonth } from "@/lib/month-close";
import { isValidFinancialMonth } from "@/lib/date-range";

/** Close one financial month: stores its snapshot and range; triggers lock its writes. */
export async function POST(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await req.json().catch(() => null)) as { month?: unknown } | null;
  if (!isValidFinancialMonth(body?.month)) return NextResponse.json({ error: "invalid_month" }, { status: 400 });
  const result = await closeMonth(body.month, user.id);
  if (!result.ok) {
    if (result.error === "month_not_ended") {
      return NextResponse.json({ error: result.error, closesFrom: result.closesFrom }, { status: 409 });
    }
    return NextResponse.json({ error: result.error }, { status: 400 });
  }
  revalidatePath("/", "layout");
  revalidatePath("/month-close");
  return NextResponse.json({ closure: result.closure, alreadyClosed: result.alreadyClosed });
}
