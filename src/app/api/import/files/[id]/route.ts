import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { readFile } from "fs/promises";
import { getCurrentUser, requireAuth } from "@/lib/auth";
import {
  deleteStatementFile,
  getStatementFile,
  sanitizeStatementFileName,
  statementFileContentType,
  statementFilePath,
} from "@/lib/statement-files";
import { recordActivity } from "@/lib/activity-log";
import { statementFileDeletedEntry } from "@/lib/activity-log-entries";

/**
 * Serves one kept statement original to any signed-in household member, as a download
 * (the name is the sanitized original; the name on disk is generated, never the upload's).
 * Protected by requireAuth and path-checked inside the data dir's statement folder.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAuth();
  if (denied) return denied;

  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "Invalid file" }, { status: 400 });
  const file = await getStatementFile(id);
  if (!file) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const full = statementFilePath(file.filename);
  const contentType = statementFileContentType(file.filename);
  if (!full || !contentType) return NextResponse.json({ error: "Unsupported file" }, { status: 400 });

  let buffer: Buffer;
  try {
    buffer = await readFile(/*turbopackIgnore: true*/ full);
  } catch {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const originalName = sanitizeStatementFileName(file.originalName);
  const asciiName = originalName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      "Content-Type": contentType,
      "Content-Length": String(buffer.length),
      "Content-Disposition": `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(originalName)}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, max-age=60",
    },
  });
}

/**
 * Deletes one kept original: the file and its metadata only — the movements it added
 * stay. Owner only (the uploader), like the payslip originals; logged in the change log.
 */
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "Invalid file" }, { status: 400 });
  const file = await getStatementFile(id);
  if (!file) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const outcome = await deleteStatementFile(id, user.id);
  if (outcome === "notFound") return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (outcome === "failed") return NextResponse.json({ error: "Could not delete file" }, { status: 500 });

  await recordActivity(statementFileDeletedEntry(sanitizeStatementFileName(file.originalName)));
  revalidatePath("/", "layout");
  return NextResponse.json({ ok: true });
}
