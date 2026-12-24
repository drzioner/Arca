import { NextRequest, NextResponse } from "next/server";
import { extractPdfText, PdfPasswordError } from "@/lib/pdf-text";
import { detectPayslipDocumentType, isPayslipText, parsePayslipText } from "@/lib/payslip-parser";
import { requireAuth } from "@/lib/auth";
import { getSalaryIncomeContext, findIncomeMatchesForPayslip } from "@/lib/payslip-income";
import { isPdfFileMagic, MAX_PAYSLIP_FILE_BYTES } from "@/lib/payslip-documents";
import { lastBusinessDayOfPeriod } from "@/lib/payslip-dates";

/** A payslip PDF is read, never stored: the bytes go in, the parsed figures come out,
 *  and nothing is written. The review screen (the /payslips page) shows the parse and
 *  only POSTs its own save when the user confirms. The answer carries the document
 *  type the text suggests (salary, prima, cesantías…) and the recorded income matches
 *  (exact and near) using the same account/evidence/window rule the save applies. */
export async function POST(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;

  const formData = await req.formData();
  const file = formData.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "noFile" }, { status: 400 });
  }
  if (file.size > MAX_PAYSLIP_FILE_BYTES) {
    return NextResponse.json({ error: "tooLarge" }, { status: 413 });
  }
  if (!(file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf"))) {
    return NextResponse.json({ error: "notPdf" }, { status: 422 });
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!isPdfFileMagic(bytes)) {
    return NextResponse.json({ error: "notPdf" }, { status: 422 });
  }

  const passwordField = formData.get("password");
  const password = typeof passwordField === "string" ? passwordField : undefined;
  let text: string;
  try {
    text = await extractPdfText(bytes, password || undefined);
  } catch (error) {
    if (error instanceof PdfPasswordError) {
      return NextResponse.json(
        { error: error.reason === "wrongPassword" ? "pdfWrongPassword" : "pdfPassword" },
        { status: 422 },
      );
    }
    return NextResponse.json({ error: "pdfUnreadable" }, { status: 422 });
  }
  if (!isPayslipText(text)) {
    return NextResponse.json({ error: "notPayslip" }, { status: 422 });
  }
  const payslip = parsePayslipText(text);
  if (!payslip) {
    return NextResponse.json({ error: "notPayslip" }, { status: 422 });
  }
  const type = detectPayslipDocumentType(text);
  const context = await getSalaryIncomeContext();
  const incomeMatches = type === "salary"
    ? await findIncomeMatchesForPayslip(payslip.netPaid, payslip.periodTo, {
        account: context.salaryAccount,
        context,
      })
    : [];
  return NextResponse.json({
    payslip,
    type,
    salaryAccount: context.salaryAccount,
    suggestedPayDate: lastBusinessDayOfPeriod(payslip.periodTo),
    incomeMatches,
  });
}
