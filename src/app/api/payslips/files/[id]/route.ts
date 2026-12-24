import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { readFile, unlink } from "fs/promises";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { payslipFiles, payslips } from "@/db/schema";
import { requireAuth, getCurrentUser } from "@/lib/auth";
import { payslipFileContentType, payslipFilePath } from "@/lib/payslip-documents";

/**
 * Serves one payslip file to a signed-in user: the payslip's owner, or any household
 * member when the owner shares the payslip (the same visibility the payslip itself
 * has). Inline to view, attachment to download (?download=1). The file carries the
 * employee's ID number — that is what the screens warn about; the app never reads it.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAuth();
  if (denied) return denied;

  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "Invalid file" }, { status: 400 });
  const [file] = await db.select().from(payslipFiles).where(eq(payslipFiles.id, id));
  if (!file) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const [payslip] = await db.select({ userId: payslips.userId, shared: payslips.shared }).from(payslips).where(eq(payslips.id, file.payslipId));
  const user = await getCurrentUser();
  // Same rule as the payslip itself: the owner, or the household when it is shared.
  if (!payslip || !user || (payslip.userId !== user.id && !payslip.shared)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const full = payslipFilePath(file.filename);
  const contentType = payslipFileContentType(file.filename);
  if (!full || !contentType) return NextResponse.json({ error: "Unsupported file" }, { status: 400 });

  let buffer: Buffer;
  try {
    buffer = await readFile(/*turbopackIgnore: true*/ full);
  } catch {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const download = req.nextUrl.searchParams.get("download") === "1";
  const asciiName = file.originalName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      "Content-Type": contentType,
      "Content-Length": String(buffer.length),
      "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(file.originalName)}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, max-age=60",
    },
  });
}

/** Deletes one file and its bytes: the payslip's owner only. */
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "Invalid file" }, { status: 400 });
  const [file] = await db
    .select({ id: payslipFiles.id, filename: payslipFiles.filename })
    .from(payslipFiles)
    .innerJoin(payslips, eq(payslips.id, payslipFiles.payslipId))
    .where(and(eq(payslipFiles.id, id), eq(payslips.userId, user.id)));
  if (!file) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const full = payslipFilePath(file.filename);
  if (full) {
    try {
      await unlink(full);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") {
        console.error("payslip file: delete failed", { id, error });
        return NextResponse.json({ error: "Could not delete file" }, { status: 500 });
      }
    }
  }
  await db.delete(payslipFiles).where(eq(payslipFiles.id, id));
  revalidatePath("/payslips");
  return NextResponse.json({ ok: true });
}
