// Receipt attachment uploads and serving: photos and PDFs are accepted only when the
// bytes match the declared MIME type; stored PDFs are served inline with nosniff.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { migrateTestDb, removeTestDb } from "../helpers/test-db";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "arca-receipts-"));
process.env.DB_PATH = path.join(dataDir, "finance.db");

let authDenied = false;
vi.mock("@/lib/auth", () => ({
  requireAuth: async () =>
    authDenied
      ? new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { "content-type": "application/json" } })
      : null,
  getCurrentUser: async () => ({ id: 1 }),
}));

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("png-data")]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0x10, 0x00, 0x00, 0x00]), Buffer.from("WEBP"), Buffer.from("vp8 ")]);
const PDF = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n");

let transactionId = 0;

beforeAll(() => migrateTestDb());
beforeEach(async () => {
  authDenied = false;
  fs.rmSync(path.join(dataDir, "receipts"), { recursive: true, force: true });
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const { sql } = await import("drizzle-orm");
  await db.run(sql.raw("DELETE FROM transactions"));
  const [row] = await db
    .insert(s.transactions)
    .values({ date: "2026-12-30", direction: "expense", type: "variabel", amount: 1_000, description: "Compra de ejemplo", source: "manual" })
    .returning();
  transactionId = row.id;
});
afterAll(() => {
  removeTestDb();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

async function upload(bytes: Uint8Array, mime: string, filename = "recibo") {
  const form = new FormData();
  form.append("file", new File([bytes as BlobPart], filename, { type: mime }));
  form.append("transactionId", String(transactionId));
  const { POST } = await import("@/app/api/transactions/receipt/route");
  return POST(new NextRequest("http://arca.test/api/transactions/receipt", { method: "POST", body: form }));
}

describe("POST /api/transactions/receipt", () => {
  it.each([
    ["image/png", "png", PNG],
    ["image/jpeg", "jpg", JPEG],
    ["image/webp", "webp", WEBP],
    ["application/pdf", "pdf", PDF],
  ] as const)("accepts a valid %s receipt with its own extension", async (mime, ext, bytes) => {
    const res = await upload(bytes, mime, `recibo.${ext}`);
    expect(res.status).toBe(201);
    const body = (await res.json()) as { receiptUrl: string };
    expect(body.receiptUrl).toMatch(new RegExp(`^/uploads/receipts/\\d+-${transactionId}\\.${ext}$`));
    expect(fs.existsSync(path.join(dataDir, "receipts", path.basename(body.receiptUrl)))).toBe(true);
  });

  it("rejects spoofed types and bytes that do not match the declared MIME type", async () => {
    expect((await upload(Buffer.from("not a png"), "image/png", "foto.png")).status).toBe(400);
    expect((await upload(PDF, "image/png", "foto.png")).status).toBe(400);
    expect((await upload(PNG, "image/jpeg", "foto.jpg")).status).toBe(400);
    expect((await upload(Buffer.from("<html>no es pdf</html>"), "application/pdf", "doc.pdf")).status).toBe(400);
    expect((await upload(PNG, "text/plain", "foto.txt")).status).toBe(400);
    const dir = path.join(dataDir, "receipts");
    expect(fs.existsSync(dir) ? fs.readdirSync(dir) : []).toEqual([]);
  });

  it("rejects a file larger than 10 MB", async () => {
    const tooLarge = Buffer.alloc(10 * 1024 * 1024 + 1, 0);
    const res = await upload(tooLarge, "image/png", "grande.png");
    expect(res.status).toBe(400);
  });

  it("requires authentication", async () => {
    authDenied = true;
    expect((await upload(PNG, "image/png", "foto.png")).status).toBe(401);
  });
});

describe("GET /uploads/receipts/[filename]", () => {
  async function fetchReceipt(receiptUrl: string) {
    const { GET } = await import("@/app/uploads/receipts/[filename]/route");
    const filename = path.basename(receiptUrl);
    return GET(new NextRequest(`http://arca.test${receiptUrl}`), { params: Promise.resolve({ filename }) });
  }

  it("serves a stored PDF inline with nosniff and the PDF content type", async () => {
    const uploadRes = await upload(PDF, "application/pdf", "recibo.pdf");
    const { receiptUrl } = (await uploadRes.json()) as { receiptUrl: string };
    const res = await fetchReceipt(receiptUrl);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-disposition")).toBe('inline; filename="receipt.pdf"');
    const body = Buffer.from(new Uint8Array(await res.arrayBuffer()));
    expect(body.subarray(0, 5).toString()).toBe("%PDF-");
  });

  it("serves a stored image with nosniff and no PDF disposition", async () => {
    const uploadRes = await upload(PNG, "image/png", "foto.png");
    const { receiptUrl } = (await uploadRes.json()) as { receiptUrl: string };
    const res = await fetchReceipt(receiptUrl);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-disposition")).toBeNull();
  });

  it("requires authentication", async () => {
    authDenied = true;
    const res = await fetchReceipt("/uploads/receipts/123-1.pdf");
    expect(res.status).toBe(401);
  });
});
