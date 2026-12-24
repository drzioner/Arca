import { NextRequest, NextResponse } from "next/server";
import { extractPdfText, PdfPasswordError } from "@/lib/pdf-text";
import { detectPayslipDocumentType, isPayslipText, parsePayslipText } from "@/lib/payslip-parser";
import { requireAuth } from "@/lib/auth";

/** A payslip PDF is read, never stored: the bytes go in, the parsed figures come out,
 *  and nothing is written. The review screen (the /payslips page) shows the parse and
 *  only POSTs its own save when the user confirms. The answer carries the document
 *  type the text suggests (salary, prima, cesantías…), which the review screen keeps
 *  unless the owner changes it. */
export async function POST(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;

  const formData = await req.formData();
  const file = formData.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "noFile" }, { status: 400 });
  }
  if (file.size > MAX_PDF_BYTES) {
    return NextResponse.json({ error: "tooLarge" }, { status: 413 });
  }
  if (!(file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf"))) {
    return NextResponse.json({ error: "notPdf" }, { status: 422 });
  }

  const passwordField = formData.get("password");
  const password = typeof passwordField === "string" ? passwordField : undefined;
  let text: string;
  try {
    text = await extractPdfText(new Uint8Array(await file.arrayBuffer()), password || undefined);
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
  return NextResponse.json({ payslip, type: detectPayslipDocumentType(text) });
}

const MAX_PDF_BYTES = 15 * 1024 * 1024;
