import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { normalizePayslipInput, savePayslip } from "@/lib/payslip-store";
import {
  clearPayslipIncomeForNonSalary,
  lastBusinessDayOfPeriod,
  registerPayslipIncome,
  syncPayslipCreatedIncome,
  type PayslipIncomeMatch,
} from "@/lib/payslip-income";

type IncomeResponse =
  | { linked: boolean; transactionId: number }
  | { error: string; candidates?: PayslipIncomeMatch[] };

/**
 * Saves a parsed (or hand-typed) payslip for the signed-in user. When the user already
 * has a payslip of the same period and document type, the first save answers
 * `{ conflict }` with the stored one and writes nothing; the review screen confirms
 * with the user and repeats the call with `replace: true`, which then replaces it.
 * `id` replaces a specific row (edit).
 *
 * `registerIncome: true` (salary documents only, with a positive net and a pay date)
 * registers the income: the movement for the net amount is created (Salary category,
 * salary recurring item, salary account, the funds month the app computes) or LINKED
 * when the money is already recorded on the chosen account with salary evidence inside
 * the period's window — never duplicated. Near or ambiguous candidates are returned as
 * `{ error: "ambiguous", candidates }` for the user to choose; `linkTransactionId` and
 * `createNewIncome` carry that choice. The answer carries `income` so the review screen
 * can say what happened (or show the error instead of saving silently).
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
  // Explicit null means "no account", not "use the salary context's default account".
  const hasAccount = Object.prototype.hasOwnProperty.call(record, "account");
  const account: string | null | undefined = hasAccount
    ? typeof record.account === "string" && record.account.trim()
      ? record.account.trim()
      : null
    : undefined;
  const linkTransactionId =
    typeof record.linkTransactionId === "number" && Number.isInteger(record.linkTransactionId) && record.linkTransactionId > 0
      ? record.linkTransactionId
      : undefined;
  const createNewIncome = record.createNewIncome === true;

  const result = await savePayslip(user.id, input, { replace, id });
  if ("conflict" in result) return NextResponse.json({ conflict: result.conflict });

  // The income side (salary documents only): link to the money already recorded, or
  // create the movement once. A save (edit or upload replace) moves a movement the
  // payslip CREATED with the new figures, never a merely linked one. Switching to a
  // non-salary type removes only the movement it created and clears the link.
  let income: IncomeResponse | null = null;
  if (input.documentType !== "salary") {
    await clearPayslipIncomeForNonSalary(result.id);
  } else {
    const payDate = input.payDate ?? lastBusinessDayOfPeriod(input.periodTo);
    if (payDate != null) {
      await syncPayslipCreatedIncome(result.id, input.netPaid, payDate);
      if (registerIncome) {
        income = await registerFor(result.id, input, payDate, account, linkTransactionId, createNewIncome);
      }
    }
  }

  revalidatePath("/payslips");
  revalidatePath("/payslips/historia");
  revalidatePath("/", "layout");
  return NextResponse.json({ id: result.id, replaced: result.replaced, income });
}

async function registerFor(
  payslipId: number,
  input: ReturnType<typeof normalizePayslipInput> & object,
  payDate: string,
  account: string | null | undefined,
  linkTransactionId?: number,
  createNewIncome?: boolean,
): Promise<IncomeResponse> {
  const outcome = await registerPayslipIncome({
    payslipId,
    netPaid: input.netPaid,
    periodTo: input.periodTo,
    payDate,
    employer: input.employer,
    account,
    linkTransactionId,
    createNewIncome,
  });
  if ("error" in outcome) {
    return outcome.error === "ambiguous"
      ? { error: outcome.error, candidates: outcome.candidates }
      : { error: outcome.error };
  }
  return { linked: outcome.linked, transactionId: outcome.transactionId };
}
