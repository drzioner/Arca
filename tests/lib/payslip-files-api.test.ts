// Payslip upload/preview and file API against a throwaway database and data folder:
// shared size limit, magic-byte checks, income matches in the preview, and rows kept
// when removing a file from disk fails.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { eq, sql } from "drizzle-orm";

let currentUser: { id: number } | null = null;
vi.mock("@/lib/auth", () => ({
  requireAuth: async () => null,
  getCurrentUser: async () => currentUser,
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const { migrateTestDb, removeTestDb, clearFixtures } = await import("../helpers/test-db");
const PASSWORD = "clave-inventada" + "-2026";
const ENCRYPTED_PDF = fs.readFileSync("tests/fixtures/pdf-encrypted.pdf");

beforeAll(() => migrateTestDb());
afterAll(() => {
  removeTestDb();
  const dir = process.env.DB_PATH ? path.dirname(process.env.DB_PATH) : null;
  if (dir && dir.includes("arca-test-")) fs.rmSync(path.join(dir, "payslip-documents"), { recursive: true, force: true });
});

beforeEach(async () => {
  await clearFixtures();
  const { db } = await import("@/db");
  for (const table of ["payslip_files", "payslip_lines", "payslips", "users"]) {
    await db.run(sql.raw(`DELETE FROM ${table}`));
  }
  currentUser = null;
});

afterEach(() => {
  vi.restoreAllMocks();
});

const params = (id: number) => ({ params: Promise.resolve({ id: String(id) }) });

function previewForm(bytes: Uint8Array, name = "desprendible.pdf", type = "application/pdf", password?: string) {
  const form = new FormData();
  form.append("file", new File([bytes as BlobPart], name, { type }));
  if (password) form.append("password", password);
  return form;
}

async function postPreview(bytes: Uint8Array, opts: { name?: string; type?: string; password?: string } = {}) {
  const { POST } = await import("@/app/api/payslips/preview/route");
  return POST(
    new NextRequest("http://arca.test/api/payslips/preview", {
      method: "POST",
      body: previewForm(bytes, opts.name, opts.type, opts.password),
    }),
  );
}

function validPdfBytes() {
  return new Uint8Array(Buffer.from("%PDF-1.4 fictional payroll file"));
}

async function seedPayslip(): Promise<{ userId: number; payslipId: number }> {
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const [user] = await db
    .insert(s.users)
    .values({ email: `files-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.test`, name: "Ana", passwordHash: "x" })
    .returning({ id: s.users.id });
  const [payslip] = await db
    .insert(s.payslips)
    .values({
      userId: user.id,
      periodFrom: "2026-12-01",
      periodTo: "2026-12-31",
      employer: "Empresa Ejemplo S.A.S.",
      totalEarned: 4_500_000,
      totalDeducted: 405_000,
      netPaid: 4_095_000,
      documentType: "salary",
      source: "pdf",
    })
    .returning({ id: s.payslips.id });
  currentUser = { id: user.id };
  return { userId: user.id, payslipId: payslip.id };
}

async function postFile(payslipId: number, bytes: Uint8Array, name = "desprendible.pdf", type = "application/pdf") {
  const form = new FormData();
  form.append("payslipId", String(payslipId));
  form.append("file", new File([bytes as BlobPart], name, { type }));
  const { POST } = await import("@/app/api/payslips/files/route");
  return POST(
    new NextRequest("http://arca.test/api/payslips/files", {
      method: "POST",
      body: form,
    }),
  );
}

async function deleteFile(id: number) {
  const { DELETE } = await import("@/app/api/payslips/files/[id]/route");
  return DELETE(new NextRequest(`http://arca.test/api/payslips/files/${id}`, { method: "DELETE" }), params(id));
}

describe("payslip preview upload guards", () => {
  it("uses the same 10 MB limit as storage", async () => {
    const { MAX_PAYSLIP_FILE_BYTES } = await import("@/lib/payslip-documents");
    const res = await postPreview(new Uint8Array(MAX_PAYSLIP_FILE_BYTES + 1));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "tooLarge" });
  });

  it("checks the PDF magic bytes, not only the MIME type and extension", async () => {
    const res = await postPreview(new Uint8Array(Buffer.from("this is not a PDF at all")));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: "notPdf" });
  });

  it("returns the same income match rule in the preview", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const [salary] = await db.insert(s.categories).values({ name: "Salario", group: "income", configKey: "Salary" }).returning({ id: s.categories.id });
    const [item] = await db
      .insert(s.recurringItems)
      .values({ name: "Sueldo", type: "income", amount: 4_095_000, frequency: "monthly", active: true, paused: false, dismissed: false, categoryId: salary.id })
      .returning({ id: s.recurringItems.id });
    await db.insert(s.banks).values({ accountNumber: "00000000001", displayName: "Cuenta" });
    const [deposit] = await db
      .insert(s.transactions)
      .values({
        date: "2026-12-10", // 6 days before the fixture's period end (2026-12-16)
        direction: "income",
        type: "inkomen",
        amount: 4_095_000,
        description: "ABONO NOMINA",
        categoryId: salary.id,
        recurringItemId: item.id,
        account: "00000000001",
        source: "bank",
      })
      .returning({ id: s.transactions.id });

    const res = await postPreview(new Uint8Array(ENCRYPTED_PDF), { password: PASSWORD });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { type: string; incomeMatches?: Array<{ id: number; strength: string }> };
    expect(json.type).toBe("salary");
    expect(json.incomeMatches).toMatchObject([{ id: deposit.id, strength: "exact" }]);
  });
});


describe("household visibility and owner-only management", () => {
  it("serves another member's payslip file, but only the owner can attach or delete files or the payslip", async () => {
    const { userId: ownerId, payslipId } = await seedPayslip();
    const bytes = validPdfBytes();
    const uploaded = await postFile(payslipId, bytes);
    expect(uploaded.status).toBe(201);
    const { id: fileId } = (await uploaded.json()) as { id: number };

    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const [member] = await db
      .insert(s.users)
      .values({ email: `member-${Date.now()}@example.test`, name: "Miembro", passwordHash: "x" })
      .returning({ id: s.users.id });
    currentUser = { id: member.id };

    // A household member who does not own the payslip can open its original file.
    const { GET } = await import("@/app/api/payslips/files/[id]/route");
    const got = await GET(new NextRequest(`http://arca.test/api/payslips/files/${fileId}`), params(fileId));
    expect(got.status).toBe(200);
    expect(Buffer.from(await got.arrayBuffer())).toEqual(Buffer.from(bytes));

    // But only the owner may attach or delete files, or delete the payslip itself.
    expect((await postFile(payslipId, bytes)).status).toBe(404);
    expect((await deleteFile(fileId)).status).toBe(404);
    expect(await db.select().from(s.payslipFiles).where(eq(s.payslipFiles.id, fileId))).toHaveLength(1);

    const { DELETE } = await import("@/app/api/payslips/route");
    const delPayslip = await DELETE(
      new NextRequest("http://arca.test/api/payslips", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: payslipId }),
      }),
    );
    expect(delPayslip.status).toBe(404);
    expect(await db.select().from(s.payslips).where(eq(s.payslips.id, payslipId))).toHaveLength(1);

    // The owner still can delete the file.
    currentUser = { id: ownerId };
    expect((await deleteFile(fileId)).status).toBe(200);
  });
});

describe("payslip file upload and delete", () => {
  it("stores a valid PDF and serves its metadata", async () => {
    const { payslipId } = await seedPayslip();
    const bytes = validPdfBytes();
    const res = await postFile(payslipId, bytes);
    expect(res.status).toBe(201);
    const json = (await res.json()) as { id: number; originalName: string; mimeType: string; size: number; url: string };
    expect(json).toMatchObject({ originalName: "desprendible.pdf", mimeType: "application/pdf", size: bytes.length });
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const [row] = await db.select().from(s.payslipFiles).where(eq(s.payslipFiles.id, json.id));
    const onDisk = path.join(path.dirname(process.env.DB_PATH!), "payslip-documents", row.filename);
    expect(fs.readFileSync(onDisk)).toEqual(Buffer.from(bytes));
  });

  it("rejects a file whose magic bytes do not match its declared type", async () => {
    const { payslipId } = await seedPayslip();
    const fakePdf = await postFile(payslipId, new Uint8Array(Buffer.from("not really a pdf")), "falso.pdf", "application/pdf");
    expect(fakePdf.status).toBe(400);
    const fakeImage = await postFile(payslipId, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), "falso.jpg", "image/jpeg");
    expect(fakeImage.status).toBe(400);
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    expect(await db.select().from(s.payslipFiles)).toHaveLength(0);
  });

  it("keeps the file row when unlinking the file fails", async () => {
    const { payslipId } = await seedPayslip();
    const res = await postFile(payslipId, validPdfBytes());
    const json = (await res.json()) as { id: number };
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const [row] = await db.select().from(s.payslipFiles).where(eq(s.payslipFiles.id, json.id));
    const onDisk = path.join(path.dirname(process.env.DB_PATH!), "payslip-documents", row.filename);
    fs.rmSync(onDisk, { force: true });
    fs.mkdirSync(onDisk); // unlink fails with EISDIR
    try {
      const del = await deleteFile(json.id);
      expect(del.status).toBe(500);
      expect(await db.select().from(s.payslipFiles).where(eq(s.payslipFiles.id, json.id))).toHaveLength(1);
    } finally {
      fs.rmSync(onDisk, { recursive: true, force: true });
    }
  });

  it("does not delete a payslip row when one of its files cannot be unlinked", async () => {
    const { userId, payslipId } = await seedPayslip();
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const dir = path.join(path.dirname(process.env.DB_PATH!), "payslip-documents");
    fs.mkdirSync(dir, { recursive: true });
    const filename = "blocked-file.pdf";
    const onDisk = path.join(dir, filename);
    fs.rmSync(onDisk, { recursive: true, force: true });
    fs.mkdirSync(onDisk);
    await db.insert(s.payslipFiles).values({ payslipId, filename, originalName: "bloqueado.pdf", mimeType: "application/pdf", size: 10 });
    try {
      const { deletePayslip } = await import("@/lib/payslip-store");
      await expect(deletePayslip(userId, payslipId)).rejects.toThrow();
      expect(await db.select().from(s.payslips).where(eq(s.payslips.id, payslipId))).toHaveLength(1);
    } finally {
      fs.rmSync(onDisk, { recursive: true, force: true });
    }
  });
});
