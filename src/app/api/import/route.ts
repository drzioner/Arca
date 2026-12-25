import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { importParsedRows } from "@/lib/import-rows";
import { recordImport } from "@/lib/activity-log";
import { runNotificationChecks } from "@/lib/notifications";
import { mappingRequest, resolveImport } from "@/lib/import-preview";
import { getCurrentUser, requireAuth } from "@/lib/auth";
import { onboardingInvitee } from "@/lib/onboarding-access";
import { MAX_STATEMENT_FILE_BYTES, statementFileTypeForName } from "@/lib/statement-files";
import { saveFileOriginal } from "@/lib/statement-originals";

/**
 * One-shot import: recognise the file and import it straight away (the register
 * wizard's import step). The Import page checks the file first instead — see
 * ./preview and ./confirm.
 */
export async function POST(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;
  const user = await getCurrentUser();
  if (user && onboardingInvitee(user)) {
    return NextResponse.json({ error: "Household settings belong to the household." }, { status: 403 });
  }

  const formData = await req.formData();
  const file = formData.get("file") as File | null;

  if (!file) {
    return NextResponse.json({ error: "No file uploaded" }, { status: 400 });
  }

  if (file.size > MAX_STATEMENT_FILE_BYTES) {
    return NextResponse.json({ error: "fileTooLarge" }, { status: 413 });
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const text = new TextDecoder().decode(bytes);
  const mimeType = statementFileTypeForName(file.name)?.mime ?? "text/csv";

  let resolved;
  try {
    resolved = await resolveImport(text);
  } catch (e) {
    return NextResponse.json({ error: "Could not parse CSV: " + String(e) }, { status: 422 });
  }

  // Nothing recognised it (or a saved mapping stopped reading the dates) — ask the
  // client to collect a column mapping.
  if (resolved.kind === "needsMapping") {
    const request = mappingRequest(text, resolved.prefill, { bytes, name: file.name, mimeType });
    if (!request) return NextResponse.json({ error: "Empty file" }, { status: 422 });
    return NextResponse.json(request);
  }

  const { insertedIds, ...result } = await importParsedRows(resolved.rows);
  await recordImport(insertedIds, { skipped: result.skipped });
  try {
    await saveFileOriginal({ userId: user?.id ?? null, bytes, originalName: file.name, mimeType, rows: resolved.rows, addedCount: result.imported });
  } catch (error) {
    console.error("statement original: could not be saved", { error });
  }
  // "N new transactions, M waiting for a category" (Notifications), without waiting for it.
  if (insertedIds.length > 0) void runNotificationChecks();
  // New rows move the sidebar's account balances (root layout).
  revalidatePath("/", "layout");
  return NextResponse.json(result);
}
