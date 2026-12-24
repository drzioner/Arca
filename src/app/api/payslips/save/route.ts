import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { payslips } from "@/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { normalizePayslipInput, savePayslip, type PayslipInput } from "@/lib/payslip-store";
import { lastBusinessDayOfPeriod, registerPayslipIncome, syncPayslipCreatedIncome } from "@/lib/payslip-income";

/**
 * Saves a parsed (or hand-typed) payslip for the signed-in user. When the user already
 * has a payslip of the same period and document type, the first save answers
 * `{ conflict }` with the stored one and writes nothing; the review screen confirms
 * with the user and repeats the call with `replace: true`, which then replaces it.
 * `id` replaces a specific row (edit).
 *
 * `registerIncome: true` (salary documents only, with a pay date) registers the
 * income: the movement for the net amount is created (Salary category, salary
 * recurring item, salary account, the funds month the app computes) or LINKED when the
 * money is already recorded with the same net amount within a few days of the period's
 * end — never duplicated. The answer carries `income: { linked, transactionId }` so
 * the review screen can say which happened.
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
  const registerIncome = record.registerIncome === true;
  const account = typeof record.account === "string" && record.account ? record.account : undefined;

  const result = await savePayslip(user.id, input, { replace, id });
  if ("conflict" in result) return NextResponse.json({ conflict: result.conflict });

  // The income side (salary documents only): link to the money already recorded, or
  // create the movement once. An edit of a payslip that already created its movement
  // moves that movement's figures with it; a merely linked one is never touched.
  let income: { linked: boolean; transactionId: number } | { error: string } | null = null;
  if (input.documentType === "salary") {
    const payDate = input.payDate ?? lastBusinessDayOfPeriod(input.periodTo);
    if (payDate == null) {
      income = null;
    } else if (id != null) {
      await syncPayslipCreatedIncome(id, input.netPaid, payDate);
      if (registerIncome && (await hasNoIncomeLink(id))) {
        income = await registerFor(id, input, payDate, account);
      }
    } else if (registerIncome) {
      income = await registerFor(result.id, input, payDate, account);
    }
  }

  revalidatePath("/payslips");
  revalidatePath("/payslips/historia");
  revalidatePath("/", "layout");
  return NextResponse.json({ id: result.id, replaced: result.replaced, income });
}

async function hasNoIncomeLink(payslipId: number): Promise<boolean> {
  const [row] = await db
    .select({ id: payslips.id })
    .from(payslips)
    .where(and(isNull(payslips.incomeTransactionId), eq(payslips.id, payslipId)))
    .limit(1);
  return row != null;
}

async function registerFor(payslipId: number, input: PayslipInput, payDate: string, account?: string) {
  const outcome = await registerPayslipIncome({
    payslipId,
    netPaid: input.netPaid ?? 0,
    periodTo: input.periodTo,
    payDate,
    employer: input.employer,
    account,
  });
  if ("error" in outcome) return { error: outcome.error };
  return { linked: outcome.linked, transactionId: outcome.transactionId };
}
