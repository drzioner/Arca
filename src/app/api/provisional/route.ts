import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { isMonthClosedError } from "@/lib/month-closed";
import { monthClosedResponse } from "@/lib/month-closed-response";
import { answerProvisional, listProvisional } from "@/lib/provisional-charges";

const unauthorized = () => NextResponse.json({ error: "Unauthorized" }, { status: 401 });

/** Charges still waiting to be confirmed. */
export async function GET() {
  if (!(await getCurrentUser())) return unauthorized();
  return NextResponse.json(await listProvisional(), { headers: { "Cache-Control": "no-store" } });
}

/** `{ id, charged }`: keeps the charge, or deletes it because it never happened. */
export async function POST(req: NextRequest) {
  if (!(await getCurrentUser())) return unauthorized();
  const body = (await req.json().catch(() => null)) as { id?: unknown; charged?: unknown } | null;
  if (!body || !Number.isInteger(body.id) || typeof body.charged !== "boolean") {
    return NextResponse.json({ error: "id and charged are required" }, { status: 400 });
  }
  try {
    if (!(await answerProvisional(body.id as number, body.charged))) return NextResponse.json({ error: "Not waiting" }, { status: 404 });
  } catch (error) {
    if (isMonthClosedError(error)) return monthClosedResponse();
    throw error;
  }
  revalidatePath("/", "layout");
  return NextResponse.json({ ok: true });
}
