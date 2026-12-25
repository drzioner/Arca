import { NextRequest, NextResponse } from "next/server";
import { readFile, unlink } from "fs/promises";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { debtDocuments } from "@/db/schema";
import { requireAuth } from "@/lib/auth";
import { debtDocumentContentType, debtDocumentPath } from "@/lib/debt-documents";

/** Serves one debt document to a signed-in user: inline to view, attachment to download. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAuth();
  if (denied) return denied;

  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "Invalid document" }, { status: 400 });
  const [doc] = await db.select().from(debtDocuments).where(eq(debtDocuments.id, id));
  if (!doc) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const full = debtDocumentPath(doc.filename);
  const contentType = debtDocumentContentType(doc.filename);
  if (!full || !contentType) return NextResponse.json({ error: "Unsupported file" }, { status: 400 });

  let buffer: Buffer;
  try {
    buffer = await readFile(/*turbopackIgnore: true*/ full);
  } catch {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const download = req.nextUrl.searchParams.get("download") === "1";
  const asciiName = doc.originalName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      "Content-Type": contentType,
      "Content-Length": String(buffer.length),
      "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(doc.originalName)}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, max-age=60",
    },
  });
}

/** Deletes one document and its file. */
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAuth();
  if (denied) return denied;

  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "Invalid document" }, { status: 400 });
  const [doc] = await db.select().from(debtDocuments).where(eq(debtDocuments.id, id));
  if (!doc) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const full = debtDocumentPath(doc.filename);
  if (full) {
    try {
      await unlink(full);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") {
        console.error("debt document: delete failed", { id, error });
        return NextResponse.json({ error: "Could not delete file" }, { status: 500 });
      }
    }
  }
  await db.delete(debtDocuments).where(eq(debtDocuments.id, id));
  return NextResponse.json({ ok: true });
}
