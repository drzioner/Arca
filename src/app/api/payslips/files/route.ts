import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { randomBytes } from "crypto";
import { unlink, writeFile } from "fs/promises";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { payslipFiles, payslips } from "@/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { getPayslipDocumentsDir } from "@/lib/data-dir";
import { MAX_PAYSLIP_FILE_BYTES, matchesPayslipFileMagic, PAYSLIP_FILE_TYPES, payslipFileUrl, sanitizePayslipFileName } from "@/lib/payslip-documents";

/**
 * Attaches the original PDF (or a later file) to one of the caller's own payslips:
 * multipart `{ payslipId, file }`, up to 10 MB. The client picks the payslip ("attach
 * later, match by period" — the review list matches the parsed period); the server
 * only checks the payslip is the caller's and stores the file with a generated name.
 */
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const formData = await req.formData();
  const payslipId = Number(formData.get("payslipId"));
  if (!Number.isInteger(payslipId) || payslipId <= 0) return NextResponse.json({ error: "Invalid payslip" }, { status: 400 });
  const [payslip] = await db.select({ id: payslips.id }).from(payslips).where(and(eq(payslips.id, payslipId), eq(payslips.userId, user.id))).limit(1);
  if (!payslip) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const file = formData.get("file");
  if (!(file instanceof File)) return NextResponse.json({ error: "No file" }, { status: 400 });
  const type = PAYSLIP_FILE_TYPES[file.type];
  if (!type) return NextResponse.json({ error: "Only PDF, PNG, JPG and WEBP are allowed" }, { status: 400 });
  if (file.size <= 0) return NextResponse.json({ error: "Empty file" }, { status: 400 });
  if (file.size > MAX_PAYSLIP_FILE_BYTES) return NextResponse.json({ error: "File is too large (max 10 MB)" }, { status: 413 });

  // The name on disk is generated, never taken from the upload: no traversal is possible.
  const filename = `${Date.now()}-${randomBytes(8).toString("hex")}.${type.ext}`;
  const originalName = sanitizePayslipFileName(file.name);
  const buffer = Buffer.from(await file.arrayBuffer());
  if (!matchesPayslipFileMagic(buffer, type.mime)) {
    return NextResponse.json({ error: "File contents do not match its type" }, { status: 400 });
  }
  const filePath = `${getPayslipDocumentsDir()}/${filename}`;
  await writeFile(/*turbopackIgnore: true*/ filePath, buffer);

  try {
    const [row] = await db
      .insert(payslipFiles)
      .values({ payslipId, filename, originalName, mimeType: type.mime, size: buffer.length })
      .returning({ id: payslipFiles.id, originalName: payslipFiles.originalName, mimeType: payslipFiles.mimeType, size: payslipFiles.size });
    revalidatePath("/payslips");
    return NextResponse.json({ ...row, url: payslipFileUrl(row.id) }, { status: 201 });
  } catch (error) {
    // The DB row is the source of truth: without it, the uploaded file must not remain.
    try {
      await unlink(filePath);
    } catch (cleanupError) {
      console.error("payslip file: could not remove file after failed save", { payslipId, filename, cleanupError });
    }
    console.error("payslip file: could not save row", { payslipId, filename, error });
    return NextResponse.json({ error: "Could not save file" }, { status: 500 });
  }
}
