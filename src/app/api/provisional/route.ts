import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { isMonthClosedError } from "@/lib/month-closed";
import { monthClosedResponse } from "@/lib/month-closed-response";
import { answerProvisional, listProvisional, setProvisional } from "@/lib/provisional-charges";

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

/** `{ id, provisional }`: marks an unpaired expense as waiting, or confirms it. */
export async function PUT(req: NextRequest) {
  if (!(await getCurrentUser())) return unauthorized();
  const body = (await req.json().catch(() => null)) as { id?: unknown; provisional?: unknown } | null;
  if (!body || !Number.isInteger(body.id) || (body.id as number) <= 0 || typeof body.provisional !== "boolean") {
    return NextResponse.json({ error: "id and provisional are required" }, { status: 400 });
  }
  try {
    const result = await setProvisional(body.id as number, body.provisional);
    if (result === "notFound") return NextResponse.json({ error: "Not found" }, { status: 404 });
    if (result === "invalid") return NextResponse.json({ error: "Only unpaired expenses can be marked provisional" }, { status: 400 });
    if (result === "month_closed") return monthClosedResponse();
  } catch (error) {
    if (isMonthClosedError(error)) return monthClosedResponse();
    throw error;
  }
  revalidatePath("/", "layout");
  return NextResponse.json({ ok: true });
}
