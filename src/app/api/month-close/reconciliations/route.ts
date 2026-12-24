import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { requireAuth, getCurrentUser } from "@/lib/auth";
import { previewReconciliation, saveReconciliation } from "@/lib/month-close";

/** GET ?bankId=&date=&bankBalance= — live comparison, writes nothing. */
export async function GET(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;
  const sp = req.nextUrl.searchParams;
  const bankId = Number(sp.get("bankId"));
  const date = sp.get("date") ?? "";
  // A missing figure is an error, not a balance of zero.
  const bankBalance = sp.get("bankBalance")?.trim() ? Number(sp.get("bankBalance")) : Number.NaN;
  const result = await previewReconciliation(bankId, date, bankBalance);
  if ("error" in result) {
    return NextResponse.json({ error: result.error }, { status: result.error === "bank_not_found" ? 404 : 400 });
  }
  return NextResponse.json(result);
}

/** POST { bankId, date, bankBalance } — saves one reconciliation (bank figure as shown). */
export async function POST(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await req.json().catch(() => null)) as { bankId?: unknown; date?: unknown; bankBalance?: unknown } | null;
  const result = await saveReconciliation({
    bankId: Number(body?.bankId),
    date: typeof body?.date === "string" ? body.date : "",
    bankBalance: Number(body?.bankBalance),
    userId: user.id,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.error === "bank_not_found" ? 404 : 400 });
  }
  revalidatePath("/month-close");
  return NextResponse.json({ reconciliation: result.reconciliation, preview: result.preview }, { status: 201 });
}
