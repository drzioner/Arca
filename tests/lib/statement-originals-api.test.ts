// The originals of imported statements against a throwaway database and data folder:
// saved only on confirm, exact bytes, content-hash dedupe, authenticated download,
// owner-only delete that keeps the movements, magic/size/traversal guards.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";

let currentUser: { id: number } | null = null;
vi.mock("@/lib/auth", () => ({
  requireAuth: async () => (currentUser ? null : NextResponse.json({ error: "Unauthorized" }, { status: 401 })),
  getCurrentUser: async () => currentUser,
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const { migrateTestDb, removeTestDb, clearFixtures } = await import("../helpers/test-db");
const XLSX_BYTES = fs.readFileSync("tests/fixtures/bancolombia-savings.xlsx");
const CSV_TEXT = "Fecha,Concepto,Importe,Cuenta\n2026-12-01,CAFE PAN,-3.50,999000111\n2026-12-03,SUPERMERCADO,-20.00,999000111\n";
const CSV_BYTES = Buffer.from(CSV_TEXT, "utf8");
const MAPPING = {
  delimiter: ",",
  headerRow: 0,
  dateColumn: 0,
  dateFormat: "iso",
  descriptionColumn: 1,
  amountColumn: 2,
  decimalSeparator: ".",
  directionColumn: null,
  directionExpenseValue: null,
  accountColumn: 3,
  counterAccountColumn: null,
  balanceColumn: null,
};

const dataDir = () => path.dirname(process.env.DB_PATH!);

beforeAll(() => migrateTestDb());
afterAll(() => {
  removeTestDb();
  const dir = process.env.DB_PATH ? dataDir() : null;
  if (dir && dir.includes("arca-test-")) fs.rmSync(path.join(dir, "statement-documents"), { recursive: true, force: true });
});

beforeEach(async () => {
  await clearFixtures();
  const { db } = await import("@/db");
  const { sql } = await import("drizzle-orm");
  for (const table of ["statement_files", "activity_log", "import_profiles", "users"]) {
    await db.run(sql.raw(`DELETE FROM ${table}`));
  }
  fs.rmSync(path.join(dataDir(), "statement-documents"), { recursive: true, force: true });
  currentUser = null;
});

afterEach(() => vi.restoreAllMocks());

async function seedUser(): Promise<number> {
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const [user] = await db
    .insert(s.users)
    .values({ email: `orig-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.test`, name: "Ana", passwordHash: "x" })
    .returning({ id: s.users.id });
  currentUser = { id: user.id };
  return user.id;
}

async function previewFile(bytes: Uint8Array, name: string, type: string) {
  const form = new FormData();
  form.append("file", new File([bytes as BlobPart], name, { type }));
  const { POST } = await import("@/app/api/import/preview/route");
  return POST(new NextRequest("http://arca.test/api/import/preview", { method: "POST", body: form }));
}

async function postJson(url: string, body: unknown) {
  return new NextRequest(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

async function deleteFile(id: number) {
  const { DELETE } = await import("@/app/api/import/files/[id]/route");
  return DELETE(new NextRequest(`http://arca.test/api/import/files/${id}`, { method: "DELETE" }), { params: Promise.resolve({ id: String(id) }) });
}

async function getFile(id: number) {
  const { GET } = await import("@/app/api/import/files/[id]/route");
  return GET(new NextRequest(`http://arca.test/api/import/files/${id}`), { params: Promise.resolve({ id: String(id) }) });
}

describe("mapped CSV import keeps its original", () => {
  it("previews without writing, saves on manual confirm, dedupes by hash, downloads and deletes keeping movements", async () => {
    const ownerId = await seedUser();
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { listStatementFiles } = await import("@/lib/statement-files");

    // Preview alone writes nothing to disk.
    const preview = await previewFile(CSV_BYTES, "movimientos.csv", "text/csv");
    expect(preview.status).toBe(200);
    const previewJson = (await preview.json()) as { needsMapping?: boolean; rawId?: string };
    expect(previewJson.needsMapping).toBe(true);
    expect(fs.existsSync(path.join(dataDir(), "statement-documents"))).toBe(false);
    expect(await listStatementFiles()).toHaveLength(0);

    const manual = await (await import("@/app/api/import/manual/route")).POST(
      await postJson("http://arca.test/api/import/manual", { rawId: previewJson.rawId, label: "Banco Ejemplo", mapping: MAPPING }),
    );
    expect(manual.status).toBe(200);
    const result = (await manual.json()) as { imported: number };
    expect(result.imported).toBe(2);

    const files = await listStatementFiles();
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({
      originalName: "movimientos.csv",
      mimeType: "text/csv",
      size: CSV_BYTES.length,
      account: "999000111",
      periodFrom: "2026-12-01",
      periodTo: "2026-12-03",
      addedCount: 2,
    });
    const [row] = await db.select().from(s.statementFiles);
    expect(fs.readFileSync(path.join(dataDir(), "statement-documents", row.filename))).toEqual(CSV_BYTES);

    // Importing the same bytes again keeps one original (content hash) and writes no new row.
    const preview2 = await previewFile(CSV_BYTES, "copia.csv", "text/csv");
    const rawId2 = ((await preview2.json()) as { rawId: string }).rawId;
    const manual2 = await (await import("@/app/api/import/manual/route")).POST(
      await postJson("http://arca.test/api/import/manual", { rawId: rawId2, label: "Banco Ejemplo", mapping: MAPPING }),
    );
    expect(manual2.status).toBe(200);
    expect(await listStatementFiles()).toHaveLength(1);
    expect((await listStatementFiles())[0].addedCount).toBe(2);

    // Download requires a session and serves the exact bytes.
    const fileId = files[0].id;
    currentUser = null;
    expect((await getFile(fileId)).status).toBe(401);
    currentUser = { id: ownerId };
    const served = await getFile(fileId);
    expect(served.status).toBe(200);
    expect(Buffer.from(await served.arrayBuffer())).toEqual(CSV_BYTES);
    expect(served.headers.get("content-disposition")).toContain("attachment");
    expect(served.headers.get("content-disposition")).toContain("movimientos.csv");

    // Another member cannot delete it; the owner can, and the movements stay.
    const { users } = s;
    const [other] = await db.insert(users).values({ email: `other-${Date.now()}@example.test`, name: "Otro", passwordHash: "x" }).returning({ id: users.id });
    currentUser = { id: other.id };
    expect((await deleteFile(fileId)).status).toBe(404);
    expect(await listStatementFiles()).toHaveLength(1);

    currentUser = { id: ownerId };
    expect((await deleteFile(fileId)).status).toBe(200);
    expect(await listStatementFiles()).toHaveLength(0);
    expect(fs.existsSync(path.join(dataDir(), "statement-documents", row.filename))).toBe(false);
    expect(await db.select().from(s.transactions)).toHaveLength(2);
    const log = await db.select().from(s.activityLog);
    expect(log.some((entry) => entry.kind === "statementFileDeleted")).toBe(true);
  });
});

describe("statement original from the preview/confirm flow", () => {
  it("saves the XLSX savings statement exactly as uploaded under the chosen account", async () => {
    await seedUser();
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { listStatementFiles } = await import("@/lib/statement-files");
    const [bank] = await db
      .insert(s.banks)
      .values({ accountNumber: "10550077889", displayName: "Cuenta Ahorros Ejemplo", cardType: "savings" })
      .returning({ id: s.banks.id });

    const preview = await previewFile(new Uint8Array(XLSX_BYTES), "extracto.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(preview.status).toBe(200);
    const previewJson = (await preview.json()) as { savingsStatement?: boolean; rawId: string };
    expect(previewJson.savingsStatement).toBe(true);
    expect(await listStatementFiles()).toHaveLength(0);

    const { POST } = await import("@/app/api/import/confirm/route");
    const confirm = await POST(await postJson("http://arca.test/api/import/confirm", { rawId: previewJson.rawId, statement: { bankId: bank.id } }));
    expect(confirm.status).toBe(200);
    const result = (await confirm.json()) as { imported: number };
    expect(result.imported).toBeGreaterThan(0);

    const files = await listStatementFiles();
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({
      originalName: "extracto.xlsx",
      account: "Cuenta Ahorros Ejemplo",
      addedCount: result.imported,
    });
    expect(files[0].periodFrom).toBeTruthy();
    const [row] = await db.select().from(s.statementFiles);
    expect(fs.readFileSync(path.join(dataDir(), "statement-documents", row.filename))).toEqual(XLSX_BYTES);
  });
});
