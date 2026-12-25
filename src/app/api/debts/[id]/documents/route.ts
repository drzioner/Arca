import { NextRequest, NextResponse } from "next/server";
import { randomBytes } from "crypto";
import { unlink, writeFile } from "fs/promises";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { debtDocuments, debts } from "@/db/schema";
import { requireAuth } from "@/lib/auth";
import { getDebtDocumentsDir } from "@/lib/data-dir";
import {
  DEBT_DOCUMENT_TYPES,
  MAX_DEBT_DOCUMENT_BYTES,
  debtDocumentUrl,
  sanitizeDocumentName,
} from "@/lib/debt-documents";

/** Lists the documents attached to one debt. Only signed-in users reach this. */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAuth();
  if (denied) return denied;

  const debtId = Number((await params).id);
  if (!Number.isInteger(debtId) || debtId <= 0) return NextResponse.json({ error: "Invalid debt" }, { status: 400 });
  const [debt] = await db.select({ id: debts.id }).from(debts).where(eq(debts.id, debtId));
  if (!debt) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const rows = await db
    .select({
      id: debtDocuments.id,
      debtId: debtDocuments.debtId,
      originalName: debtDocuments.originalName,
      mimeType: debtDocuments.mimeType,
      size: debtDocuments.size,
      createdAt: debtDocuments.createdAt,
    })
    .from(debtDocuments)
    .where(eq(debtDocuments.debtId, debtId))
    .orderBy(asc(debtDocuments.id));
  return NextResponse.json(rows.map((row) => ({ ...row, url: debtDocumentUrl(row.id) })));
}

/** Uploads one PDF or image (up to 10 MB) to a debt; the client may send several files in turn. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAuth();
  if (denied) return denied;

  const debtId = Number((await params).id);
  if (!Number.isInteger(debtId) || debtId <= 0) return NextResponse.json({ error: "Invalid debt" }, { status: 400 });
  const [debt] = await db.select({ id: debts.id }).from(debts).where(eq(debts.id, debtId));
  if (!debt) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const formData = await req.formData();
  const file = formData.get("file") as File | null;
  if (!file || typeof file.arrayBuffer !== "function") return NextResponse.json({ error: "No file" }, { status: 400 });
  const type = DEBT_DOCUMENT_TYPES[file.type];
  if (!type) return NextResponse.json({ error: "Only PDF, PNG, JPG and WEBP are allowed" }, { status: 400 });
  if (file.size <= 0) return NextResponse.json({ error: "Empty file" }, { status: 400 });
  if (file.size > MAX_DEBT_DOCUMENT_BYTES) {
    return NextResponse.json({ error: "File is too large (max 10 MB)" }, { status: 400 });
  }

  // The name on disk is generated, never taken from the upload: no traversal is possible.
  const filename = `${Date.now()}-${randomBytes(8).toString("hex")}.${type.ext}`;
  const originalName = sanitizeDocumentName(file.name);
  const buffer = Buffer.from(await file.arrayBuffer());
  const filePath = `${getDebtDocumentsDir()}/${filename}`;
  await writeFile(/*turbopackIgnore: true*/ filePath, buffer);

  try {
    const [row] = await db
      .insert(debtDocuments)
      .values({ debtId, filename, originalName, mimeType: type.mime, size: buffer.length })
      .returning({
        id: debtDocuments.id,
        debtId: debtDocuments.debtId,
        originalName: debtDocuments.originalName,
        mimeType: debtDocuments.mimeType,
        size: debtDocuments.size,
        createdAt: debtDocuments.createdAt,
      });
    return NextResponse.json({ ...row, url: debtDocumentUrl(row.id) }, { status: 201 });
  } catch (error) {
    // The DB row is the source of truth: without it, the uploaded file must not remain.
    try {
      await unlink(filePath);
    } catch (cleanupError) {
      console.error("debt document: could not remove file after failed save", { debtId, filename, cleanupError });
    }
    console.error("debt document: could not save row", { debtId, filename, error });
    return NextResponse.json({ error: "Could not save document" }, { status: 500 });
  }
}
