// Documents on a debt: upload, list, view, download, delete, auth and safe storage. Real
// route handlers against a throwaway database and data dir; only auth is mocked.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "arca-debt-docs-"));
process.env.DB_PATH = path.join(tmpDir, "finance.db");

let denied: NextResponse | null = null;
vi.mock("@/lib/auth", () => ({
  requireAuth: async () => denied,
  getCurrentUser: async () => ({ id: 1 }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const { migrateTestDb } = await import("../helpers/test-db");

let debtId = 0;
const params = (id: number | string) => ({ params: Promise.resolve({ id: String(id) }) });

async function postDoc(form: FormData) {
  const { POST } = await import("@/app/api/debts/[id]/documents/route");
  return POST(new NextRequest(`http://arca.test/api/debts/${debtId}/documents`, { method: "POST", body: form }), params(debtId));
}
async function listDocs() {
  const { GET } = await import("@/app/api/debts/[id]/documents/route");
  return GET(new NextRequest(`http://arca.test/api/debts/${debtId}/documents`), params(debtId));
}
async function getDoc(id: number, download = false) {
  const { GET } = await import("@/app/api/debts/documents/[id]/route");
  return GET(new NextRequest(`http://arca.test/api/debts/documents/${id}${download ? "?download=1" : ""}`), params(id));
}
async function deleteDoc(id: number) {
  const { DELETE } = await import("@/app/api/debts/documents/[id]/route");
  return DELETE(new NextRequest(`http://arca.test/api/debts/documents/${id}`, { method: "DELETE" }), params(id));
}

function formWith(content: BlobPart, name: string, type: string) {
  const form = new FormData();
  form.append("file", new File([content], name, { type }));
  return form;
}

beforeAll(async () => {
  migrateTestDb();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const [debt] = await db.insert(s.debts).values({ name: "Préstamo de ejemplo", startingBalance: 1000, startMonth: "2026-12", startDate: "2026-12-01" }).returning();
  debtId = debt.id;
});

beforeEach(() => {
  denied = null;
});

afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("debt documents API", () => {
  it("uploads a PDF and an image, lists them and serves them to a signed-in user", async () => {
    const pdf = "%PDF-1.4 fictional contract";
    const first = await postDoc(formWith(pdf, "../../Contrato de ejemplo.pdf", "application/pdf"));
    expect(first.status).toBe(201);
    const doc = await first.json();
    expect(doc).toMatchObject({ debtId, originalName: "Contrato de ejemplo.pdf", mimeType: "application/pdf", size: pdf.length });
    expect(doc.url).toBe(`/api/debts/documents/${doc.id}`);

    // Stored under the data dir with a generated safe name, not the upload's path.
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const [stored] = await db.select().from(s.debtDocuments).where(eq(s.debtDocuments.id, doc.id));
    expect(stored.filename).toMatch(/^[0-9]+-[a-f0-9]+\.pdf$/);
    const onDisk = path.join(tmpDir, "debt-documents", stored.filename);
    expect(fs.readFileSync(onDisk, "utf8")).toBe(pdf);

    const png = await postDoc(formWith(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), "póliza.png", "image/png"));
    expect(png.status).toBe(201);

    const list = await (await listDocs()).json();
    expect(list.map((d: { originalName: string }) => d.originalName)).toEqual(["Contrato de ejemplo.pdf", "póliza.png"]);

    const viewed = await getDoc(doc.id);
    expect(viewed.status).toBe(200);
    expect(viewed.headers.get("content-type")).toBe("application/pdf");
    expect(viewed.headers.get("x-content-type-options")).toBe("nosniff");
    expect(viewed.headers.get("content-disposition")).toContain("inline;");
    expect(await viewed.text()).toBe(pdf);

    const downloaded = await getDoc(doc.id, true);
    expect(downloaded.headers.get("content-disposition")).toMatch(/^attachment;/);
    expect(downloaded.headers.get("content-disposition")).toContain(encodeURIComponent("Contrato de ejemplo.pdf"));
  });

  it("rejects unsupported types, empty files, files over 10 MB and traversal ids", async () => {
    expect((await postDoc(formWith("text", "nota.txt", "text/plain"))).status).toBe(400);
    expect((await postDoc(formWith("", "vacío.pdf", "application/pdf"))).status).toBe(400);
    const tooBig = new Uint8Array(10 * 1024 * 1024 + 1);
    expect((await postDoc(formWith(tooBig, "grande.pdf", "application/pdf"))).status).toBe(400);
    const { GET } = await import("@/app/api/debts/documents/[id]/route");
    expect((await GET(new NextRequest("http://arca.test/api/debts/documents/..%2F..%2Fetc%2Fpasswd"), params("../../etc/passwd"))).status).toBe(400);
    const badDebt = await import("@/app/api/debts/[id]/documents/route");
    expect((await badDebt.GET(new NextRequest("http://arca.test"), params("abc"))).status).toBe(400);
  });

  it("serves nothing without a session", async () => {
    const uploaded = await postDoc(formWith("fictional", "doc.pdf", "application/pdf"));
    const { id } = await uploaded.json();
    denied = NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    expect((await listDocs()).status).toBe(401);
    expect((await postDoc(formWith("fictional", "doc2.pdf", "application/pdf"))).status).toBe(401);
    expect((await getDoc(id)).status).toBe(401);
    expect((await deleteDoc(id)).status).toBe(401);
  });

  it("deletes a document and its file", async () => {
    const uploaded = await postDoc(formWith("fictional", "borrar.pdf", "application/pdf"));
    const doc = await uploaded.json();
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const [stored] = await db.select().from(s.debtDocuments).where(eq(s.debtDocuments.id, doc.id));
    const file = path.join(tmpDir, "debt-documents", stored.filename);
    expect(fs.existsSync(file)).toBe(true);
    expect((await deleteDoc(doc.id)).status).toBe(200);
    expect(fs.existsSync(file)).toBe(false);
    expect((await getDoc(doc.id)).status).toBe(404);
  });

  it("removes the uploaded file when saving its row fails", async () => {
    const { db } = await import("@/db");
    const { sql } = await import("drizzle-orm");
    await db.run(sql.raw("CREATE TRIGGER fail_debt_document BEFORE INSERT ON debt_documents BEGIN SELECT RAISE(FAIL, 'boom'); END"));
    const dir = path.join(tmpDir, "debt-documents");
    const before = fs.existsSync(dir) ? fs.readdirSync(dir).length : 0;
    try {
      const res = await postDoc(formWith("fictional", "falla.pdf", "application/pdf"));
      expect(res.status).toBe(500);
    } finally {
      await db.run(sql.raw("DROP TRIGGER IF EXISTS fail_debt_document"));
    }
    const after = fs.existsSync(dir) ? fs.readdirSync(dir).length : 0;
    expect(after).toBe(before);
  });

  it("removes attached files when the debt is deleted", async () => {
    const uploaded = await postDoc(formWith("fictional", "al-borrar-deuda.pdf", "application/pdf"));
    const doc = await uploaded.json();
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const [stored] = await db.select().from(s.debtDocuments).where(eq(s.debtDocuments.id, doc.id));
    const file = path.join(tmpDir, "debt-documents", stored.filename);
    expect(fs.existsSync(file)).toBe(true);
    const { DELETE } = await import("@/app/api/debts/route");
    await DELETE(new NextRequest("http://arca.test/api/debts", { method: "DELETE", body: JSON.stringify({ id: debtId }) }));
    expect(await db.select().from(s.debtDocuments).where(eq(s.debtDocuments.id, doc.id))).toHaveLength(0);
    expect(fs.existsSync(file)).toBe(false);
  });
});
