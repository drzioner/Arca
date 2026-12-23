import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { normalizePayslipInput, savePayslip } from "@/lib/payslip-store";

/**
 * Saves a parsed (or hand-typed) payslip for the signed-in user. When the user already
 * has a payslip for exactly the same period, the first save answers `{ conflict }`
 * with the stored one and writes nothing; the review screen confirms with the user and
 * repeats the call with `replace: true`, which then replaces it. `id` replaces a
 * specific row (edit). Payroll records never create transactions or change income.
 */
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body: unknown = await req.json().catch(() => null);
  const input = normalizePayslipInput(body);
  if (!input) return NextResponse.json({ error: "invalid" }, { status: 422 });

  const record = (body ?? {}) as Record<string, unknown>;
  const id = typeof record.id === "number" && Number.isInteger(record.id) && record.id > 0 ? record.id : undefined;
  const replace = record.replace === true;

  const result = await savePayslip(user.id, input, { replace, id });
  if ("conflict" in result) return NextResponse.json({ conflict: result.conflict });

  revalidatePath("/payslips");
  return NextResponse.json({ id: result.id, replaced: result.replaced });
}
