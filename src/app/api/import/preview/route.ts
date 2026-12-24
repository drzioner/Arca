import { NextRequest, NextResponse } from "next/server";
import { buildImportPreview, mappingRequest, resolveImport } from "@/lib/import-preview";
import { findMatchingProfile } from "@/lib/import-profiles";
import { buildStatementPreviewForRawId, buildStatementPreview, buildSavingsStatementPreview } from "@/lib/statement-preview";
import { extractPdfText, PdfPasswordError } from "@/lib/pdf-text";
import { isCardStatementText } from "@/lib/card-statement";
import { parseSavingsStatementFromXlsx, parseSavingsStatementPdf } from "@/lib/savings-statement";
import { MAX_XLSX_BYTES, XlsxError } from "@/lib/xlsx";
import { requireAuth } from "@/lib/auth";

/**
 * The Import page's first step: read the uploaded file and say what importing it would
 * do — nothing is written. Answers with an ImportPreview (then POST ./confirm with its
 * rawId), a card or savings statement preview for a statement PDF (then POST ./confirm
 * with its rawId and the account, re-askable here with rawId + bankId after picking
 * one), a column-mapping request for a file nothing recognises, or `{ error: code }`.
 *
 * A savings statement XLSX is read directly (ZIP + XML, guarded by size limits); a
 * savings statement PDF is read from its extracted text by the same parser rules
 * (year resolution, columns, summary and running-balance checks). Both share one
 * statement preview.
 *
 * `map=1` skips recognition and always asks for a mapping ("Map columns" for a bank
 * that is recognised wrongly or not at all), prefilled with a saved profile's mapping
 * when one matches the file.
 */
export async function POST(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;

  const formData = await req.formData();

  // A card statement re-check: the user picked an account, so matching can run. The
  // statement's text is still cached by its rawId — no re-upload needed.
  const rawId = typeof formData.get("rawId") === "string" ? (formData.get("rawId") as string) : null;
  const bankId = Number(formData.get("bankId"));
  if (rawId && Number.isInteger(bankId) && bankId > 0) {
    const preview = await buildStatementPreviewForRawId(rawId, bankId);
    if (!preview) return NextResponse.json({ error: "expired" }, { status: 410 });
    return NextResponse.json(preview);
  }

  const file = formData.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "noFile" }, { status: 400 });
  }

  // A card statement PDF or a savings statement PDF: extract its text and review it
  // — nothing here writes.
  if (file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf")) {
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
      return NextResponse.json({ error: "pdfUnrecognised" }, { status: 422 });
    }
    // A printed or scanned copy holds pictures of the pages and no text to read.
    if (text.trim().length < 50) {
      return NextResponse.json({ error: "pdfNoText" }, { status: 422 });
    }
    const cardPreview = isCardStatementText(text) ? await buildStatementPreview(text, null) : null;
    if (cardPreview) return NextResponse.json(cardPreview);
    const savingsStatement = parseSavingsStatementPdf(text);
    if (savingsStatement) return NextResponse.json(await buildSavingsStatementPreview(savingsStatement, null));
    return NextResponse.json({ error: "pdfUnrecognised" }, { status: 422 });
  }

  // A savings statement XLSX: read the workbook and review it — nothing here writes.
  if (
    file.name.toLowerCase().endsWith(".xlsx") ||
    file.type === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  ) {
    if (file.size > MAX_XLSX_BYTES) {
      return NextResponse.json({ error: "fileTooLarge" }, { status: 413 });
    }
    let statement;
    try {
      statement = parseSavingsStatementFromXlsx(new Uint8Array(await file.arrayBuffer()));
    } catch (err) {
      if (err instanceof XlsxError && err.code === "tooLarge") {
        return NextResponse.json({ error: "fileTooLarge" }, { status: 413 });
      }
      return NextResponse.json({ error: "xlsxUnrecognised" }, { status: 422 });
    }
    if (!statement) return NextResponse.json({ error: "xlsxUnrecognised" }, { status: 422 });
    return NextResponse.json(await buildSavingsStatementPreview(statement, null));
  }

  const text = await file.text();

  if (formData.get("map") === "1") {
    const profile = await findMatchingProfile(text);
    const request = mappingRequest(text, profile?.mapping);
    if (!request) return NextResponse.json({ error: "emptyFile" }, { status: 422 });
    return NextResponse.json(request);
  }

  let resolved;
  try {
    resolved = await resolveImport(text);
  } catch (e) {
    return NextResponse.json({ error: "parseFailed", detail: String(e) }, { status: 422 });
  }

  if (resolved.kind === "needsMapping") {
    const request = mappingRequest(text, resolved.prefill);
    if (!request) return NextResponse.json({ error: "emptyFile" }, { status: 422 });
    return NextResponse.json(request);
  }

  if (resolved.rows.length === 0) {
    return NextResponse.json({ error: "noRows" }, { status: 422 });
  }

  return NextResponse.json(await buildImportPreview(text, resolved.rows, resolved.source));
}
