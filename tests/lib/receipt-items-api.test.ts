import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { migrateTestDb, removeTestDb } from "../helpers/test-db";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "arca-receipt-items-"));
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
const PDF = Buffer.from("%PDF-1.7\nfake-dian-invoice");
const ARA_TRANSCRIPT = `TIENDAS Ara
JERONIMO
NIT 900480569-1
C.C. 1.099.999.888
CLIENTE: PERSONA DEMO
1 7599999000001 LECHE ENTERA 1100 ML C 2 UN 4.050 7.100
2 7599999000002 PAN TAJADO INTEGRAL C 1 UN 4.500 4.500
3 7599999000003 ARROZ BLANCO 1 KG C 1 UN 3.200 3.200
4 7599999000004 HUEVOS ROJOS AA C 1 UN 5.990 5.990
5 7599999000005 CAFE MOLIDO 340 G C 1 UN 12.500 12.500
6 7599999000006 AZUCAR MORENA 1 KG C 1 UN 3.890 3.890
7 7599999000007 ACEITE VEGETAL 1 L C 3 UN 2.550 7.650
8 7599999000008 PASTA LARGA 500 G C 1 UN 2.890 2.890
9 7599999000009 ATUN EN AGUA C 1 UN 4.990 4.990
10 7599999000010 JABON EN POLVO C 2 UN 17.900 35.800
11 7599999000011 GASEOSA 1.5 L C 1 UN 6.300 6.300
12 7599999000012 GALLETAS SODA C 1 UN 4.200 4.200
13 7599999000013 DETERGENTE LIQUIDO C 1 UN 9.800 9.800
14 7599999000014 PANELA REDONDA C 1 UN 3.500 3.500
15 7599999000015 SOPA EN SOBRE C 2 UN 3.600 7.200
16 7599999000016 PAPEL HIGIENICO C 1 UN 8.150 8.150
17 7599999000017 CERVEZA LATA C 1 UN 8.400 8.400
PROMOCIONES:
07599999000001 PROMO LECHE ENTERA -1.000
TOTAL IMPUESTOS: 10.154
FACTURA= 136.060
`;

let txId = 0;

beforeAll(() => migrateTestDb());
afterAll(() => {
  removeTestDb();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(async () => {
  authDenied = false;
  vi.stubEnv("OLLAMA_HOST", "");
  vi.stubEnv("OLLAMA_VISION_MODEL", "");
  const { clearAllReceiptOcrJobsForTests } = await import("@/lib/receipt-ocr-jobs");
  clearAllReceiptOcrJobsForTests();
  fs.rmSync(path.join(dataDir, "receipts"), { recursive: true, force: true });
  const { db } = await import("@/db");
  const { sql } = await import("drizzle-orm");
  await db.run(sql.raw("DELETE FROM receipt_items"));
  await db.run(sql.raw("DELETE FROM product_catalog"));
  await db.run(sql.raw("DELETE FROM transactions"));
  await db.run(sql.raw("DELETE FROM merchants"));
  await db.run(sql.raw("DELETE FROM app_settings WHERE key LIKE 'ai_%'"));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function createTransaction(
  extra: {
    amount?: number;
    description?: string;
    merchantId?: number | null;
    receiptUrl?: string | null;
    receiptPdfUrl?: string | null;
    receiptIssuerNit?: string | null;
  } = {},
) {
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const [row] = await db
    .insert(s.transactions)
    .values({
      date: "2026-12-30",
      direction: "expense",
      type: "variabel",
      amount: extra.amount ?? 11600,
      description: extra.description ?? "Compra de ejemplo",
      merchantId: extra.merchantId ?? null,
      source: "manual",
      receiptUrl: extra.receiptUrl ?? null,
      receiptPdfUrl: extra.receiptPdfUrl ?? null,
      receiptIssuerNit: extra.receiptIssuerNit ?? null,
    })
    .returning();
  txId = row.id;
  return row;
}

function writeReceipt(filename: string, bytes: Uint8Array = PNG) {
  const dir = path.join(dataDir, "receipts");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, filename), bytes);
}

async function getItems(id = txId) {
  const { GET } = await import("@/app/api/transactions/[id]/items/route");
  return GET(new NextRequest(`http://arca.test/api/transactions/${id}/items`), {
    params: Promise.resolve({ id: String(id) }),
  });
}

async function putItems(items: unknown[], id = txId, declaredTax?: number | null) {
  const { PUT } = await import("@/app/api/transactions/[id]/items/route");
  const body: Record<string, unknown> = { items };
  if (declaredTax !== undefined) body.declaredTax = declaredTax;
  return PUT(
    new NextRequest(`http://arca.test/api/transactions/${id}/items`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: String(id) }) },
  );
}

const ROUTE = "@/app/api/transactions/[id]/items/digitize/route";

/** Gated local-OCR fetch mock: the vision call blocks until release() is called. */
function ocrGate() {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const mock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: { content?: unknown }[] };
    const firstContent = body.messages?.[0]?.content;
    if (Array.isArray(firstContent)) await gate;
    const content = Array.isArray(firstContent) ? ARA_TRANSCRIPT : JSON.stringify({ items: [] });
    return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
  return { release, mock };
}

async function digitize(id = txId) {
  const { POST } = await import(ROUTE);
  return POST(new NextRequest(`http://arca.test/api/transactions/${id}/items/digitize`, { method: "POST" }), {
    params: Promise.resolve({ id: String(id) }),
  });
}

async function digitizeAsync(id = txId) {
  const { POST } = await import(ROUTE);
  return POST(
    new NextRequest(`http://arca.test/api/transactions/${id}/items/digitize?async=1`, { method: "POST" }),
    { params: Promise.resolve({ id: String(id) }) },
  );
}

async function jobStatus(id = txId) {
  const { GET } = await import(ROUTE);
  return GET(new NextRequest(`http://arca.test/api/transactions/${id}/items/digitize`), {
    params: Promise.resolve({ id: String(id) }),
  });
}

async function clearJob(id = txId) {
  const { DELETE } = await import(ROUTE);
  return DELETE(new NextRequest(`http://arca.test/api/transactions/${id}/items/digitize`, { method: "DELETE" }), {
    params: Promise.resolve({ id: String(id) }),
  });
}

/** Attaches a fresh PNG receipt to the transaction and returns its URL. */
async function attachReceipt(id: number, filename = `123-${id}.png`, bytes: Uint8Array = PNG) {
  writeReceipt(filename, bytes);
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const { eq } = await import("drizzle-orm");
  const receiptUrl = `/uploads/receipts/${filename}`;
  await db.update(s.transactions).set({ receiptUrl }).where(eq(s.transactions.id, id));
  return receiptUrl;
}

function postReceiptPdf(id: number, bytes: Uint8Array = PDF, mime = "application/pdf", filename = "dian.pdf") {
  const form = new FormData();
  form.append("file", new File([bytes as BlobPart], filename, { type: mime }));
  form.append("transactionId", String(id));
  return import("@/app/api/transactions/receipt-pdf/route").then(({ POST }) =>
    POST(new NextRequest("http://arca.test/api/transactions/receipt-pdf", { method: "POST", body: form })),
  );
}

function deleteReceiptPdf(id: number) {
  return import("@/app/api/transactions/receipt-pdf/route").then(({ DELETE }) =>
    DELETE(new NextRequest(`http://arca.test/api/transactions/receipt-pdf?transactionId=${id}`, { method: "DELETE" })),
  );
}

function postReceipt(id: number, bytes: Uint8Array, mime: string, filename: string) {
  const form = new FormData();
  form.append("file", new File([bytes as BlobPart], filename, { type: mime }));
  form.append("transactionId", String(id));
  return import("@/app/api/transactions/receipt/route").then(({ POST }) =>
    POST(new NextRequest("http://arca.test/api/transactions/receipt", { method: "POST", body: form })),
  );
}

function deleteReceipt(id: number) {
  return import("@/app/api/transactions/receipt/route").then(({ DELETE }) =>
    DELETE(
      new NextRequest("http://arca.test/api/transactions/receipt", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ transactionId: id }),
      }),
    ),
  );
}

async function getTxRow(id: number) {
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const { eq } = await import("drizzle-orm");
  const [row] = await db.select().from(s.transactions).where(eq(s.transactions.id, id));
  return row;
}

async function useLocalAi() {
  const { saveAiSettings } = await import("@/lib/ai-provider");
  await saveAiSettings({
    provider: "local",
    enabled: true,
    gemini: { model: null },
    local: { baseUrl: "http://192.168.2.10:11434", model: "llama3.2:3b", visionModel: "glm-ocr", apiKey: null },
  });
}

const CLOUDFLARE_ACCOUNT = "0123456789abcdef0123456789abcdef";

async function useCloudflareAi(features?: { receiptNames?: boolean | null }, localModel: string | null = null) {
  const { saveAiSettings } = await import("@/lib/ai-provider");
  const base = {
    provider: "cloudflare" as const,
    enabled: true,
    gemini: { model: null },
    // The vision server stays local; only the configured provider may answer name cleanup.
    local: { baseUrl: "http://192.168.2.10:11434", model: localModel, visionModel: "glm-ocr", apiKey: null },
    cloudflare: { accountId: CLOUDFLARE_ACCOUNT, apiKey: "invented-cf-token", model: "@cf/openai/gpt-oss-120b" },
  };
  await saveAiSettings(base);
  // Switching to Cloudflare clears merchant-sending overrides; an explicit opt-in is a second save.
  if (features) await saveAiSettings({ ...base, features });
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForStatus(id: number, wanted: string, timeoutMs = 5000) {
  const start = Date.now();
  for (;;) {
    const res = await jobStatus(id);
    const body = (await res.json()) as { status: string };
    if (body.status === wanted) return body;
    if (Date.now() - start > timeoutMs) throw new Error(`job never reached ${wanted}`);
    await sleep(10);
  }
}

const SAMPLE_ITEMS = [
  {
    eanCode: "7599999000001",
    rawName: "LECDE DESAC",
    productName: "Leche deslactosada",
    quantity: 2,
    unit: "UN",
    unitPrice: 4050,
    discount: 1000,
    total: 7100,
    taxRate: null,
    needsReview: false,
    reviewReason: null,
  },
  {
    eanCode: null,
    rawName: "PAN TAJADO",
    productName: "Pan tajado",
    quantity: 1,
    unit: "UN",
    unitPrice: 4500,
    discount: 0,
    total: 4500,
    taxRate: null,
    needsReview: false,
    reviewReason: null,
  },
];

describe("receipt items API", () => {
  it("requires authentication for GET and PUT", async () => {
    await createTransaction();
    authDenied = true;
    expect((await getItems()).status).toBe(401);
    expect((await putItems(SAMPLE_ITEMS)).status).toBe(401);
  });

  it("saves ordered items, returns the summary, keeps the transaction amount and fills product_catalog", async () => {
    await createTransaction({ amount: 11600 });
    const res = await putItems(SAMPLE_ITEMS);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      items: { productName: string; position: number; needsReview: boolean }[];
      summary: Record<string, unknown>;
    };
    expect(body.items.map((item) => item.productName)).toEqual(["Leche deslactosada", "Pan tajado"]);
    expect(body.items.map((item) => item.position)).toEqual([0, 1]);
    expect(body.items.every((item) => item.needsReview === false)).toBe(true);
    expect(body.summary).toEqual({
      itemsSum: 11600,
      expectedTotal: 11600,
      diff: 0,
      sumMatches: true,
      needsReviewCount: 0,
    });

    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    const [tx] = await db.select().from(s.transactions).where(eq(s.transactions.id, txId));
    expect(tx.amount).toBe(11600);

    const catalog = await db.select().from(s.productCatalog);
    expect(catalog).toHaveLength(1);
    expect(catalog[0]).toMatchObject({ eanCode: "7599999000001", productName: "Leche deslactosada" });

    const getRes = await getItems();
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as { items: unknown[]; summary: Record<string, unknown> };
    expect(getBody.items).toHaveLength(2);
    expect(getBody.summary).toEqual(body.summary);
  });

  it("replaces items atomically on re-save and updates the catalog name", async () => {
    await createTransaction({ amount: 11600 });
    expect((await putItems(SAMPLE_ITEMS)).status).toBe(200);

    const res = await putItems([
      {
        eanCode: "7599999000001",
        rawName: "LECDE DESAC",
        productName: "Leche deslactosada 1100 ml",
        quantity: 1,
        unit: "UN",
        unitPrice: 7100,
        discount: 0,
        total: 7100,
        taxRate: null,
        needsReview: true,
        reviewReason: "line_math_mismatch",
      },
    ]);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: unknown[]; summary: Record<string, unknown> };
    expect(body.items).toHaveLength(1);
    expect(body.summary).toEqual({
      itemsSum: 7100,
      expectedTotal: 11600,
      diff: -4500,
      sumMatches: false,
      needsReviewCount: 1,
    });

    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    const catalog = await db.select().from(s.productCatalog).where(eq(s.productCatalog.eanCode, "7599999000001"));
    expect(catalog).toHaveLength(1);
    expect(catalog[0].productName).toBe("Leche deslactosada 1100 ml");
  });

  it("cascades receipt_items when the transaction is deleted but keeps product_catalog", async () => {
    await createTransaction({ amount: 11600 });
    expect((await putItems(SAMPLE_ITEMS)).status).toBe(200);

    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    await db.delete(s.transactions).where(eq(s.transactions.id, txId));

    const items = await db.select().from(s.receiptItems);
    expect(items).toHaveLength(0);
    const catalog = await db.select().from(s.productCatalog);
    expect(catalog).toHaveLength(1);
  });

  it("scopes in-store 200-299 barcodes by store while sharing global EANs", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    const [araMerchant] = await db
      .insert(s.merchants)
      .values({ name: "Tiendas Ara", normalizedKey: "tiendasara" })
      .returning();
    const [d1Merchant] = await db
      .insert(s.merchants)
      .values({ name: "Tiendas D1", normalizedKey: "tiendasd1" })
      .returning();

    const araTx = await createTransaction({ amount: 10000 });
    await db.update(s.transactions).set({ merchantId: araMerchant.id }).where(eq(s.transactions.id, araTx.id));
    expect(
      (
        await putItems([
          { ...SAMPLE_ITEMS[1], eanCode: "2000000045672", rawName: "QUESO INT", productName: "Queso interno Ara" },
          { ...SAMPLE_ITEMS[1], eanCode: "7702189057631", rawName: "LECHE GLOBAL", productName: "Leche global marca" },
        ], araTx.id)
      ).status,
    ).toBe(200);

    const d1Tx = await createTransaction({ amount: 10000 });
    await attachReceipt(d1Tx.id);
    await db.update(s.transactions).set({ merchantId: d1Merchant.id }).where(eq(s.transactions.id, d1Tx.id));
    await useLocalAi();

    const d1Transcript = [
      "TIENDAS D1 SAS",
      "1 1 UN 5.000 2000000045672 PRODUCTO D1 FRESCO 5.000 C",
      "2 1 UN 5.000 7702189057631 LECHE GLOBAL IMPRESA 5.000 C",
      "VALOR PAGADO $10.000",
    ].join("\n");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: { content?: unknown }[] };
        const firstContent = body.messages?.[0]?.content;
        const content = Array.isArray(firstContent)
          ? d1Transcript
          : JSON.stringify({ items: [] });
        return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );

    const res = await digitize(d1Tx.id);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { chain: string; items: { eanCode: string | null; productName: string }[] };
    expect(body.chain).toBe("d1");
    const inStore = body.items.find((item) => item.eanCode === "2000000045672");
    const globalItem = body.items.find((item) => item.eanCode === "7702189057631");
    expect(inStore?.productName).toBe("PRODUCTO D1 FRESCO");
    expect(globalItem?.productName).toBe("Leche global marca");

    // Saving D1's own name for its internal code keeps Ara's entry intact under its own scope.
    expect(
      (
        await putItems([
          { ...SAMPLE_ITEMS[1], eanCode: "2000000045672", rawName: "PRODUCTO D1 FRESCO", productName: "Queso interno D1" },
        ], d1Tx.id)
      ).status,
    ).toBe(200);

    const rows = await db.select().from(s.productCatalog).where(eq(s.productCatalog.eanCode, "2000000045672"));
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => [r.scope, r.productName]).sort()).toEqual([
      ["ara", "Queso interno Ara"],
      ["d1", "Queso interno D1"],
    ]);
  });

  it("reads back a saved in-store item under the transaction scope even when the receipt parses as Ara", async () => {
    const tx = await createTransaction({ amount: 5000 });
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    // A bank-styled transaction: no merchant and a description that mentions no chain,
    // so the transaction's own scope for an in-store EAN is the slug "visa".
    await db.update(s.transactions).set({ description: "VISA" }).where(eq(s.transactions.id, tx.id));
    await attachReceipt(tx.id);
    await useLocalAi();

    // Saving the in-store item through PUT files it under the transaction scope.
    expect(
      (
        await putItems([
          { ...SAMPLE_ITEMS[1], eanCode: "2000000045672", rawName: "PRODUCTO INTERNO", productName: "Producto tienda VISA" },
        ], tx.id)
      ).status,
    ).toBe(200);

    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: { content?: unknown }[] };
        const firstContent = body.messages?.[0]?.content;
        const content = Array.isArray(firstContent)
          ? [
              "TIENDAS Ara",
              "1 2000000045672 PRODUCTO INTERNO C 1 UN 5.000 5.000",
              "FACTURA= 5.000",
            ].join("\n")
          : JSON.stringify({ items: [] });
        return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );

    const res = await digitize(tx.id);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { chain: string; items: { eanCode: string | null; productName: string }[] };
    // The receipt itself parses as Ara, but the digitize draft must read the catalog
    // with the same scope PUT wrote (merchant/description of the transaction), so the
    // saved name comes back instead of a cleanup fallback for the printed name.
    expect(body.chain).toBe("ara");
    expect(body.items).toHaveLength(1);
    expect(body.items[0].eanCode).toBe("2000000045672");
    expect(body.items[0].productName).toBe("Producto tienda VISA");
  });

  it("migrateProductCatalogScope upgrades a legacy table preserving global rows and scoping Ara rows", async () => {
    const { default: Database } = await import("better-sqlite3");
    const { migrateProductCatalogScope } = await import("@/db/create-schema");
    const sqlite = new Database(":memory:");
    // The live connection runs with foreign_keys ON: the rebuild must survive it.
    sqlite.pragma("foreign_keys = ON");
    try {
      sqlite.exec(`
        CREATE TABLE merchants (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
        CREATE TABLE transactions (id INTEGER PRIMARY KEY, description TEXT NOT NULL, merchant_id INTEGER REFERENCES merchants(id));
        CREATE TABLE receipt_items (id INTEGER PRIMARY KEY, transaction_id INTEGER NOT NULL, ean_code TEXT);
        CREATE TABLE product_catalog (
          ean_code TEXT PRIMARY KEY,
          product_name TEXT NOT NULL,
          brand TEXT,
          unit TEXT,
          size_value REAL,
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        INSERT INTO merchants (id, name) VALUES (1, 'Tiendas Ara'), (2, 'Tiendas D1');
        INSERT INTO transactions (id, description, merchant_id) VALUES
          (1, 'Compra en tienda', 1),
          (2, 'Compra D1', 2);
        INSERT INTO receipt_items (id, transaction_id, ean_code) VALUES
          (1, 1, '2000000045672'),
          (2, 1, '2010000012345'),
          (3, 2, '2010000012345');
        INSERT INTO product_catalog (ean_code, product_name, unit) VALUES
          ('7702189057631', 'Leche global marca', 'UN'),
          ('2000000045672', 'Producto interno Ara', 'UN'),
          ('2010000012345', 'Codigo ambiguo', 'UN');
      `);

      migrateProductCatalogScope(sqlite);
      migrateProductCatalogScope(sqlite);

      const rows = sqlite.prepare(`SELECT scope, ean_code, product_name FROM product_catalog ORDER BY ean_code`).all();
      expect(rows).toEqual([
        { scope: "ara", ean_code: "2000000045672", product_name: "Producto interno Ara" },
        { scope: "", ean_code: "2010000012345", product_name: "Codigo ambiguo" },
        { scope: "", ean_code: "7702189057631", product_name: "Leche global marca" },
      ]);
      const info = sqlite.prepare(`PRAGMA table_info(product_catalog)`).all() as { name: string; pk: number }[];
      expect(info.find((c) => c.name === "scope")?.pk).toBe(1);
      expect(info.find((c) => c.name === "ean_code")?.pk).toBe(2);
    } finally {
      sqlite.close();
    }
  });
});

describe("POST /api/transactions/[id]/items/digitize", () => {
  it("requires authentication", async () => {
    await createTransaction();
    authDenied = true;
    expect((await digitize()).status).toBe(401);
  });

  it("returns 404 when the transaction has no receipt", async () => {
    await createTransaction({ receiptUrl: null });
    const res = await digitize();
    expect(res.status).toBe(404);
  });

  it("rejects PDF receipts with pdfNotSupportedYet", async () => {
    const tx = await createTransaction();
    const filename = `123-${tx.id}.pdf`;
    writeReceipt(filename, Buffer.from("%PDF-1.7\n"));
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    await db.update(s.transactions).set({ receiptUrl: `/uploads/receipts/${filename}` }).where(eq(s.transactions.id, tx.id));
    const res = await digitize(tx.id);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "pdfNotSupportedYet" });
  });

  it("returns notConfigured without a local vision server", async () => {
    const tx = await createTransaction();
    const filename = `123-${tx.id}.png`;
    writeReceipt(filename);
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    await db.update(s.transactions).set({ receiptUrl: `/uploads/receipts/${filename}` }).where(eq(s.transactions.id, tx.id));
    const res = await digitize(tx.id);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "notConfigured" });
  });

  it("refuses a remote address saved as the local server and calls nothing", async () => {
    const tx = await createTransaction();
    const filename = `123-${tx.id}.png`;
    writeReceipt(filename);
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    await db.update(s.transactions).set({ receiptUrl: `/uploads/receipts/${filename}` }).where(eq(s.transactions.id, tx.id));

    const { saveAiSettings } = await import("@/lib/ai-provider");
    await saveAiSettings({
      provider: "local",
      enabled: true,
      gemini: { model: null },
      local: { baseUrl: "https://example.com/v1", model: "llama3.2:3b", visionModel: "glm-ocr", apiKey: null },
    });

    const fetchMock = vi.fn(async () => new Response("{}", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);

    const res = await digitize(tx.id);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "notConfigured" });
    // The receipt image never leaves the server: not a single call went out.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns a parsed draft with catalog names and local cleanup without touching saved items or prices", async () => {
    const tx = await createTransaction({ amount: 136060 });
    const filename = `123-${tx.id}.png`;
    writeReceipt(filename);
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    await db.update(s.transactions).set({ receiptUrl: `/uploads/receipts/${filename}` }).where(eq(s.transactions.id, tx.id));
    await db.insert(s.productCatalog).values({ eanCode: "7599999000001", productName: "Leche entera 1100 ml" });

    const savedRes = await putItems([
      {
        eanCode: null,
        rawName: "GUARDADO",
        productName: "Producto guardado",
        quantity: 1,
        unit: "UN",
        unitPrice: 100,
        discount: 0,
        total: 100,
        taxRate: null,
        needsReview: false,
        reviewReason: null,
      },
    ]);
    expect(savedRes.status).toBe(200);

    const { saveAiSettings } = await import("@/lib/ai-provider");
    await saveAiSettings({
      provider: "local",
      enabled: true,
      gemini: { model: null },
      local: { baseUrl: "http://192.168.2.10:11434", model: "llama3.2:3b", visionModel: "glm-ocr", apiKey: null },
    });

    const calls: {
      body: {
        messages?: { content?: unknown }[];
        reasoning_effort?: string;
        response_format?: { type?: string; json_schema?: { name?: string; strict?: boolean } };
      };
    }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: { content?: unknown }[]; reasoning_effort?: string };
        calls.push({ body });
        const firstContent = body.messages?.[0]?.content;
        const isOcr = Array.isArray(firstContent);
        const content = isOcr
          ? ARA_TRANSCRIPT
          : JSON.stringify([{ i: 1, name: "Pan tajado integral" }]);
        return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );

    const res = await digitize(tx.id);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      chain: string;
      declaredTotal: number;
      declaredTax: number | null;
      cleanupSource: "remote" | "local" | null;
      expectedTotal: number;
      itemsSum: number;
      diff: number;
      sumMatches: boolean;
      ocrModel: string;
      cleanupUsed: boolean;
      mismatch: { storeMismatch: boolean; detectedChain: string; amountMismatch: boolean };
      items: {
        eanCode: string | null;
        rawName: string;
        productName: string;
        quantity: number;
        unitPrice: number;
        discount: number;
        total: number;
        needsReview: boolean;
      }[];
    };

    expect(calls).toHaveLength(2);
    expect(calls[0].body.messages?.[0]?.content).toEqual(
      expect.arrayContaining([
        { type: "text", text: "Text Recognition:" },
        expect.objectContaining({ type: "image_url" }),
      ]),
    );
    // The vision OCR call reads a photo: no thinking asked of it. The cleanup call is
    // mechanical, so the text model doesn't need to think either.
    expect(calls[0].body.reasoning_effort).toBeUndefined();
    expect(calls[1].body.reasoning_effort).toBe("none");
    // The vision call is plain text output; the cleanup asks for a strict JSON schema
    // because `json_object` lets qwen3.5 answer with index maps instead of the array.
    expect(calls[0].body.response_format).toBeUndefined();
    expect(calls[1].body.response_format).toMatchObject({
      type: "json_schema",
      json_schema: { name: "cleaned_names", strict: true },
    });
    const cleanupUser = String(calls[1].body.messages?.[1]?.content ?? "");
    // The cleanup only ever gets the index and the printed name: no prices, no quantities,
    // no EAN codes and nothing from the receipt header.
    expect(JSON.parse(cleanupUser)).toEqual([
      { i: 1, rawName: "PAN TAJADO INTEGRAL" },
      { i: 2, rawName: "ARROZ BLANCO 1 KG" },
      { i: 3, rawName: "HUEVOS ROJOS AA" },
      { i: 4, rawName: "CAFE MOLIDO 340 G" },
      { i: 5, rawName: "AZUCAR MORENA 1 KG" },
      { i: 6, rawName: "ACEITE VEGETAL 1 L" },
      { i: 7, rawName: "PASTA LARGA 500 G" },
      { i: 8, rawName: "ATUN EN AGUA" },
      { i: 9, rawName: "JABON EN POLVO" },
      { i: 10, rawName: "GASEOSA 1.5 L" },
      { i: 11, rawName: "GALLETAS SODA" },
      { i: 12, rawName: "DETERGENTE LIQUIDO" },
      { i: 13, rawName: "PANELA REDONDA" },
      { i: 14, rawName: "SOPA EN SOBRE" },
      { i: 15, rawName: "PAPEL HIGIENICO" },
      { i: 16, rawName: "CERVEZA LATA" },
    ]);

    expect(body.chain).toBe("ara");
    expect(body.ocrModel).toBe("glm-ocr");
    expect(body.cleanupUsed).toBe(true);
    expect(body.items).toHaveLength(17);
    expect(body.items[0].productName).toBe("Leche entera 1100 ml");
    expect(body.items[1].productName).toBe("Pan tajado integral");
    expect(body.items[1]).toMatchObject({
      eanCode: "7599999000002",
      rawName: "PAN TAJADO INTEGRAL",
      quantity: 1,
      unitPrice: 4500,
      discount: 0,
      total: 4500,
      needsReview: false,
    });
    expect(body.declaredTotal).toBe(136060);
    expect(body.declaredTax).toBe(10154);
    expect(body.cleanupSource).toBe("local");
    expect(body.expectedTotal).toBe(136060);
    expect(body.itemsSum).toBe(136060);
    expect(body.diff).toBe(0);
    expect(body.sumMatches).toBe(true);
    // Same chain, same totals: nothing to flag on the synchronous response.
    expect(body.mismatch).toMatchObject({ storeMismatch: false, detectedChain: "ara", amountMismatch: false });

    const savedItems = await db.select().from(s.receiptItems).where(eq(s.receiptItems.transactionId, tx.id));
    expect(savedItems).toHaveLength(1);
    expect(savedItems[0].productName).toBe("Producto guardado");
    const [txRow] = await db.select().from(s.transactions).where(eq(s.transactions.id, tx.id));
    expect(txRow.amount).toBe(136060);
  });

  it("flags the store and amount mismatch against the transaction in the sync response", async () => {
    const tx = await createTransaction({ amount: 100000 });
    await attachReceipt(tx.id);
    await useLocalAi();

    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    const [merchant] = await db
      .insert(s.merchants)
      .values({ name: "Tiendas D1", normalizedKey: "tiendasd1" })
      .returning();
    await db.update(s.transactions).set({ merchantId: merchant.id }).where(eq(s.transactions.id, tx.id));

    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: { content?: unknown }[] };
        const firstContent = body.messages?.[0]?.content;
        const content = Array.isArray(firstContent) ? ARA_TRANSCRIPT : JSON.stringify({ items: [] });
        return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );

    const res = await digitize(tx.id);
    expect(res.status).toBe(200);
    const payload = (await res.json()) as {
      mismatch: { storeMismatch: boolean; detectedChain: string; amountMismatch: boolean; declaredTotal: number; expectedTotal: number };
    };
    // An Ara receipt filed under a D1 merchant, declaring 136.060 against a 100.000 transaction.
    expect(payload.mismatch).toEqual({
      storeMismatch: true,
      detectedChain: "ara",
      amountMismatch: true,
      declaredTotal: 136060,
      expectedTotal: 100000,
    });
  });

  it("rejects hallucinated cleanup renames and accepts plausible ones", async () => {
    const tx = await createTransaction({ amount: 13000 });
    await attachReceipt(tx.id);
    await useLocalAi();

    const transcript = [
      "TIENDAS Ara",
      "1 2001111111117 CAMARON PRECOC C 1 UN 5.000 5.000",
      "2 2002222222225 QUESO MZRLL TJ C 1 UN 8.000 8.000",
      "FACTURA= 13.000",
    ].join("\n");

    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: { content?: unknown }[] };
        const firstContent = body.messages?.[0]?.content;
        const isOcr = Array.isArray(firstContent);
        const content = isOcr
          ? transcript
          : JSON.stringify({ items: [{ i: 0, name: "Carne de mariscos" }, { i: 1, name: "Queso mozzarella" }] });
        return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );

    const res = await digitize(tx.id);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      cleanupUsed: boolean;
      items: { rawName: string; productName: string }[];
    };
    expect(body.items).toHaveLength(2);
    expect(body.items[0].rawName).toBe("CAMARON PRECOC");
    expect(body.items[0].productName).toBe("Camaron precoc");
    expect(body.items[1].productName).toBe("Queso mozzarella");
    expect(body.cleanupUsed).toBe(true);
  });

  it("asks the fallback extractor with a strict JSON schema and no reasoning", async () => {
    const tx = await createTransaction({ amount: 4500 });
    await attachReceipt(tx.id);
    await useLocalAi();

    const calls: { body: { response_format?: { type?: string; json_schema?: { name?: string } }; reasoning_effort?: string } }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          messages?: { content?: unknown }[];
          response_format?: { type?: string; json_schema?: { name?: string } };
          reasoning_effort?: string;
        };
        calls.push({ body });
        const firstContent = body.messages?.[0]?.content;
        const content = Array.isArray(firstContent)
          ? "GRACIAS POR SU COMPRA\nHasta pronto"
          : JSON.stringify({ items: [{ rawName: "LECHE ENTERA", quantity: 1, unit: null, unitPrice: 4500, total: 4500 }] });
        return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );

    const res = await digitize(tx.id);
    expect(res.status).toBe(200);
    const payload = (await res.json()) as { cleanupUsed: boolean; items: { productName: string; total: number }[] };
    expect(calls).toHaveLength(2);
    // The deterministic parser found nothing, so the local model extracted the lines:
    // strict schema, no thinking.
    expect(calls[1].body.response_format).toMatchObject({
      type: "json_schema",
      json_schema: { name: "extracted_items" },
    });
    expect(calls[1].body.reasoning_effort).toBe("none");
    expect(payload.cleanupUsed).toBe(true);
    expect(payload.items).toEqual([expect.objectContaining({ productName: "LECHE ENTERA", total: 4500 })]);
  });

  it("never calls Cloudflare for name cleanup when receiptNames is unset", async () => {
    const tx = await createTransaction({ amount: 136060 });
    await attachReceipt(tx.id);
    await useCloudflareAi();

    const calls: { url: string; body: { messages?: { content?: unknown }[] } }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: { content?: unknown }[] };
        calls.push({ url, body });
        const content = Array.isArray(body.messages?.[0]?.content)
          ? ARA_TRANSCRIPT
          : JSON.stringify({ items: [{ i: 0, name: "Leche entera 1100 ml" }] });
        return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );

    const res = await digitize(tx.id);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      cleanupUsed: boolean;
      cleanupSource: "remote" | "local" | null;
      declaredTax: number | null;
      items: { productName: string }[];
    };
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain("192.168.2.10:11434");
    expect(calls.some((call) => call.url.includes("api.cloudflare.com"))).toBe(false);
    expect(body.cleanupUsed).toBe(false);
    expect(body.cleanupSource).toBeNull();
    expect(body.declaredTax).toBe(10154);
    expect(body.items[1].productName).toBe("PAN TAJADO INTEGRAL");
  });

  it("sends only sanitized { i, rawName } to the remote provider when receiptNames is enabled", async () => {
    const tx = await createTransaction({ amount: 12700 });
    await attachReceipt(tx.id);
    await useCloudflareAi({ receiptNames: true });

    const transcript = [
      "TIENDAS Ara",
      "JERONIMO",
      "NIT 900480569-1",
      "FECHA 2026-12-31",
      "CUFE abc123456789",
      "CLIENTE: PERSONA DEMO",
      "1 7599999000011 DORITOS MEGAQU 1234 C 1 UN 4.500 4.500",
      "2 7599999000012 M TOMAT CH 5678 C 1 UN 3.200 3.200",
      "3 7599999000013 CAMARON PRECOC C 1 UN 5.000 5.000",
      "TOTAL IMPUESTOS: 10.154",
      "FACTURA= 12.700",
    ].join("\n");

    const calls: { url: string; body: { messages?: { content?: unknown }[] } }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: { content?: unknown }[] };
        calls.push({ url, body });
        const isOcr = Array.isArray(body.messages?.[0]?.content);
        const content = isOcr
          ? transcript
          : JSON.stringify({
              items: [
                { i: 0, name: "Doritos megaqueso" },
                { i: 1, name: "Tomate chonto" },
                { i: 2, name: "Carne de mariscos" },
              ],
            });
        return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );

    const res = await digitize(tx.id);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      cleanupUsed: boolean;
      cleanupSource: "remote" | "local" | null;
      declaredTax: number | null;
      items: { rawName: string; productName: string; total: number }[];
    };
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toContain("192.168.2.10:11434");
    expect(calls[1].url).toBe(`https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT}/ai/v1/chat/completions`);

    const remoteUser = String(calls[1].body.messages?.[1]?.content ?? "");
    expect(JSON.parse(remoteUser)).toEqual([
      { i: 0, rawName: "DORITOS MEGAQU" },
      { i: 1, rawName: "M TOMAT CH" },
      { i: 2, rawName: "CAMARON PRECOC" },
    ]);
    for (const forbidden of ["image_url", "1234", "5678", "4.500", "TIENDAS Ara", "CUFE", "2026-12-31", "PERSONA DEMO"]) {
      expect(remoteUser).not.toContain(forbidden);
    }

    expect(body.cleanupUsed).toBe(true);
    expect(body.cleanupSource).toBe("remote");
    expect(body.declaredTax).toBe(10154);
    expect(body.items.map((item) => item.productName)).toEqual(["Doritos megaqueso", "Tomate chonto", "Camaron precoc"]);
    expect(body.items.map((item) => item.total)).toEqual([4500, 3200, 5000]);
  });

  it("keeps the fallback extraction strictly local even with remote receiptNames enabled", async () => {
    const tx = await createTransaction({ amount: 4500 });
    await attachReceipt(tx.id);
    await useCloudflareAi({ receiptNames: true }, "llama3.2:3b");

    const calls: { url: string; body: { messages?: { content?: unknown }[]; response_format?: unknown } }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          messages?: { content?: unknown }[];
          response_format?: unknown;
        };
        calls.push({ url, body });
        const isOcr = Array.isArray(body.messages?.[0]?.content);
        const content = isOcr
          ? "GRACIAS POR SU COMPRA\nHasta pronto"
          : JSON.stringify({ items: [{ rawName: "LECHE ENTERA", quantity: 1, unit: null, unitPrice: 4500, total: 4500 }] });
        return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );

    const res = await digitize(tx.id);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { cleanupUsed: boolean; cleanupSource: "remote" | "local" | null; items: { productName: string }[] };
    expect(calls).toHaveLength(2);
    expect(calls.every((call) => call.url.includes("192.168.2.10:11434"))).toBe(true);
    expect(calls.some((call) => call.url.includes("api.cloudflare.com"))).toBe(false);
    expect(calls[1].body.response_format).toBeDefined();
    expect(body.cleanupUsed).toBe(true);
    expect(body.cleanupSource).toBe("local");
    expect(body.items).toEqual([expect.objectContaining({ productName: "LECHE ENTERA" })]);
  });

  it("skips local name cleanup when receiptNames is explicitly turned off on a local server", async () => {
    const tx = await createTransaction({ amount: 136060 });
    await attachReceipt(tx.id);
    await useLocalAi();
    const { saveAiSettings } = await import("@/lib/ai-provider");
    await saveAiSettings({
      provider: "local",
      enabled: true,
      gemini: { model: null },
      local: { baseUrl: "http://192.168.2.10:11434", model: "llama3.2:3b", visionModel: "glm-ocr", apiKey: null },
      features: { receiptNames: false },
    });

    const calls: { url: string; body: { messages?: { content?: unknown }[] } }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: { content?: unknown }[] };
        calls.push({ url, body });
        const content = Array.isArray(body.messages?.[0]?.content)
          ? ARA_TRANSCRIPT
          : JSON.stringify({ items: [{ i: 1, name: "Pan tajado integral" }] });
        return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );

    const res = await digitize(tx.id);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { cleanupUsed: boolean; cleanupSource: "remote" | "local" | null };
    expect(calls).toHaveLength(1);
    expect(body.cleanupUsed).toBe(false);
    expect(body.cleanupSource).toBeNull();
  });

  it("runs no cleanup at all when receiptNames is off on a remote provider with a saved local text model", async () => {
    const tx = await createTransaction({ amount: 136060 });
    await attachReceipt(tx.id);
    // receiptNames stays at its remote default (OFF), but the local text model is saved:
    // the old check only looked at the provider, so the local model silently ran anyway.
    await useCloudflareAi(undefined, "llama3.2:3b");

    const calls: { url: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url });
        const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: { content?: unknown }[] };
        const content = Array.isArray(body.messages?.[0]?.content)
          ? ARA_TRANSCRIPT
          : JSON.stringify({ items: [] });
        return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );

    const res = await digitize(tx.id);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { cleanupUsed: boolean; cleanupSource: "remote" | "local" | null };
    // Only the local OCR call: neither the remote provider nor the local text model.
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain("192.168.2.10:11434");
    expect(calls.some((call) => call.url.includes("api.cloudflare.com"))).toBe(false);
    expect(body.cleanupUsed).toBe(false);
    expect(body.cleanupSource).toBeNull();
  });

  it("plans remote cleanup for a local entry pointing at a public host only when receiptNames is opted in", async () => {
    const { receiptNameCleanupPlan } = await import("@/lib/receipt-digitize");
    const overrides = { categories: null, summary: null, monthlyReview: null, phoneAds: null, receiptNames: null };
    const settings = {
      provider: "local",
      enabled: true,
      gemini: { apiKey: null, model: null },
      local: { baseUrl: "https://example.com/v1", model: "llama3.2:3b", visionModel: "glm-ocr", apiKey: null },
      opencode: { apiKey: null, model: "hy4-flash", sessionId: null },
      cloudflare: { accountId: null, apiKey: null, model: "@cf/openai/gpt-oss-120b" },
      featureOverrides: { ...overrides },
    } as Parameters<typeof receiptNameCleanupPlan>[0];
    // A public address under "local" counts as remote: receiptNames defaults OFF there,
    // so no cleanup runs; the explicit opt-in sends the names to that remote address.
    expect(receiptNameCleanupPlan(settings, null)).toBeNull();
    expect(
      receiptNameCleanupPlan({ ...settings, featureOverrides: { ...overrides, receiptNames: true } }, null),
    ).toBe("remote");
    expect(receiptNameCleanupPlan({ ...settings, enabled: false }, null)).toBeNull();
  });

  it("never reaches any cleanup when the local entry points at a public host, even with receiptNames enabled", async () => {
    const tx = await createTransaction({ amount: 136060 });
    await attachReceipt(tx.id);
    const { saveAiSettings } = await import("@/lib/ai-provider");
    await saveAiSettings({
      provider: "local",
      enabled: true,
      gemini: { model: null },
      local: { baseUrl: "https://example.com/v1", model: "llama3.2:3b", visionModel: "glm-ocr", apiKey: null },
      features: { receiptNames: true },
    });

    const fetchMock = vi.fn(async () => new Response("{}", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);

    // The vision scan refuses public addresses before anything runs, so no request —
    // OCR, remote or local cleanup — ever leaves the server.
    const res = await digitize(tx.id);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "notConfigured" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("persists the declared tax and clears it with the items or the photo", async () => {
    const tx = await createTransaction({ amount: 136060 });
    await attachReceipt(tx.id);

    const saved = await putItems(SAMPLE_ITEMS, tx.id, 10154);
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as { declaredTax: number | null }).declaredTax).toBe(10154);
    const read = async () =>
      ((await (await getItems(tx.id)).json()) as { declaredTax: number | null }).declaredTax;
    expect(await read()).toBe(10154);

    // Saving without the field keeps the stored value.
    await putItems(SAMPLE_ITEMS, tx.id);
    expect(await read()).toBe(10154);

    // Only a non-negative finite number or null is accepted.
    expect((await putItems(SAMPLE_ITEMS, tx.id, -1)).status).toBe(400);
    expect((await putItems(SAMPLE_ITEMS, tx.id, "100" as unknown as number)).status).toBe(400);
    expect(await read()).toBe(10154);

    // Emptying the items clears it.
    await putItems([], tx.id);
    expect(await read()).toBeNull();

    // Re-saving and then replacing the photo clears it: a new photo is a new receipt.
    await putItems(SAMPLE_ITEMS, tx.id, 10154);
    const form = new FormData();
    form.append("file", new File([PNG as BlobPart], `501-${tx.id}.png`, { type: "image/png" }));
    form.append("transactionId", String(tx.id));
    const { POST } = await import("@/app/api/transactions/receipt/route");
    const upload = await POST(new NextRequest("http://arca.test/api/transactions/receipt", { method: "POST", body: form }));
    expect(upload.status).toBe(201);
    expect(await read()).toBeNull();

    // And removing the receipt clears it as well.
    await putItems(SAMPLE_ITEMS, tx.id, 10154);
    const { DELETE } = await import("@/app/api/transactions/receipt/route");
    const removal = await DELETE(
      new NextRequest("http://arca.test/api/transactions/receipt", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ transactionId: tx.id }),
      }),
    );
    expect(removal.status).toBe(200);
    expect(await read()).toBeNull();
  });
});

describe("background digitize jobs", () => {
  it("runs the async flow: 202 running, polls to done, DELETE clears to idle", async () => {
    const tx = await createTransaction({ amount: 136060 });
    await attachReceipt(tx.id);
    await useLocalAi();
    const gate = ocrGate();
    vi.stubGlobal("fetch", gate.mock);

    const started = await digitizeAsync(tx.id);
    expect(started.status).toBe(202);
    const startBody = (await started.json()) as { status: string; startedAt: number };
    expect(startBody.status).toBe("running");
    expect(typeof startBody.startedAt).toBe("number");

    // Idempotent: a second ask while running reports the same job.
    const again = await digitizeAsync(tx.id);
    expect(again.status).toBe(202);
    expect(((await again.json()) as { startedAt: number }).startedAt).toBe(startBody.startedAt);

    const running = (await (await jobStatus(tx.id)).json()) as { status: string; elapsedMs: number };
    expect(running.status).toBe("running");
    expect(typeof running.elapsedMs).toBe("number");

    gate.release();
    await waitForStatus(tx.id, "done");
    const done = (await (await jobStatus(tx.id)).json()) as {
      status: string;
      finishedAt: number;
      result: { items: unknown[]; declaredTax: number | null; mismatch: { detectedChain: string } };
    };
    expect(done.status).toBe("done");
    expect(typeof done.finishedAt).toBe("number");
    expect(done.result.items).toHaveLength(17);
    expect(done.result.declaredTax).toBe(10154);
    expect(done.result.mismatch.detectedChain).toBe("ara");

    expect((await clearJob(tx.id)).status).toBe(200);
    const cleared = (await (await jobStatus(tx.id)).json()) as { status: string; busyTransactionId?: number };
    expect(cleared.status).toBe("idle");
    expect(cleared.busyTransactionId).toBeUndefined();
  });

  it("refuses a second transaction while one is running and names it in GET idle", async () => {
    const busy = await createTransaction({ amount: 136060 });
    await attachReceipt(busy.id, `100-${busy.id}.png`);
    const other = await createTransaction({ amount: 20000 });
    await attachReceipt(other.id, `200-${other.id}.png`);
    await useLocalAi();
    const gate = ocrGate();
    vi.stubGlobal("fetch", gate.mock);

    expect((await digitizeAsync(busy.id)).status).toBe(202);

    const refused = await digitizeAsync(other.id);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: "ocrBusy", activeTransactionId: busy.id });

    const idle = (await (await jobStatus(other.id)).json()) as { status: string; busyTransactionId: number };
    expect(idle.status).toBe("idle");
    expect(idle.busyTransactionId).toBe(busy.id);

    // Even the synchronous flavor is refused while the GPU is busy.
    const syncRefused = await digitize(other.id);
    expect(syncRefused.status).toBe(409);
    expect(await syncRefused.json()).toEqual({ error: "ocrBusy", activeTransactionId: busy.id });

    gate.release();
    await waitForStatus(busy.id, "done");
  });

  it("refuses DELETE with 409 ocrRunning while the job runs", async () => {
    const tx = await createTransaction({ amount: 136060 });
    await attachReceipt(tx.id);
    await useLocalAi();
    const gate = ocrGate();
    vi.stubGlobal("fetch", gate.mock);

    expect((await digitizeAsync(tx.id)).status).toBe(202);
    const res = await clearJob(tx.id);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "ocrRunning" });

    gate.release();
    await waitForStatus(tx.id, "done");
    expect((await clearJob(tx.id)).status).toBe(200);
  });

  it("refuses a synchronous POST for the same transaction while its async job runs", async () => {
    const tx = await createTransaction({ amount: 136060 });
    await attachReceipt(tx.id);
    await useLocalAi();
    const gate = ocrGate();
    vi.stubGlobal("fetch", gate.mock);

    expect((await digitizeAsync(tx.id)).status).toBe(202);
    const refused = await digitize(tx.id);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: "ocrBusy", activeTransactionId: tx.id });

    gate.release();
    await waitForStatus(tx.id, "done");
  });

  it("holds the GPU slot while a synchronous run is in flight", async () => {
    const busy = await createTransaction({ amount: 136060 });
    await attachReceipt(busy.id, `401-${busy.id}.png`);
    const other = await createTransaction({ amount: 20000 });
    await attachReceipt(other.id, `402-${other.id}.png`);
    await useLocalAi();
    const gate = ocrGate();
    vi.stubGlobal("fetch", gate.mock);

    const syncPromise = digitize(busy.id);
    const { getActiveReceiptOcrTransactionId } = await import("@/lib/receipt-ocr-jobs");
    await vi.waitFor(() => expect(getActiveReceiptOcrTransactionId()).toBe(busy.id));

    const refused = await digitizeAsync(other.id);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: "ocrBusy", activeTransactionId: busy.id });

    gate.release();
    expect((await syncPromise).status).toBe(200);
  });
});

describe("receipt photo changes invalidate tracked jobs", () => {
  async function removeReceiptViaRoute(id: number) {
    const { DELETE } = await import("@/app/api/transactions/receipt/route");
    return DELETE(
      new NextRequest("http://arca.test/api/transactions/receipt", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ transactionId: id }),
      }),
    );
  }

  it("drops a cached done job when the photo is replaced by an upload", async () => {
    const tx = await createTransaction({ amount: 136060 });
    await attachReceipt(tx.id, `301-${tx.id}.png`);
    await useLocalAi();
    const gate = ocrGate();
    vi.stubGlobal("fetch", gate.mock);

    expect((await digitizeAsync(tx.id)).status).toBe(202);
    gate.release();
    await waitForStatus(tx.id, "done");

    const form = new FormData();
    form.append("file", new File([PNG as BlobPart], `nuevo-${tx.id}.png`, { type: "image/png" }));
    form.append("transactionId", String(tx.id));
    const { POST } = await import("@/app/api/transactions/receipt/route");
    const upload = await POST(
      new NextRequest("http://arca.test/api/transactions/receipt", { method: "POST", body: form }),
    );
    expect(upload.status).toBe(201);

    // The cached draft belonged to the old photo: the next poll reports idle.
    const body = (await (await jobStatus(tx.id)).json()) as { status: string; result?: unknown };
    expect(body.status).toBe("idle");
    expect(body.result).toBeUndefined();
  });

  it("drops a cached done job when the receipt is removed", async () => {
    const tx = await createTransaction({ amount: 136060 });
    await attachReceipt(tx.id, `302-${tx.id}.png`);
    await useLocalAi();
    const gate = ocrGate();
    vi.stubGlobal("fetch", gate.mock);

    expect((await digitizeAsync(tx.id)).status).toBe(202);
    gate.release();
    await waitForStatus(tx.id, "done");

    expect((await removeReceiptViaRoute(tx.id)).status).toBe(200);
    const body = (await (await jobStatus(tx.id)).json()) as { status: string; result?: unknown };
    expect(body.status).toBe("idle");
    expect(body.result).toBeUndefined();
  });

  it("discards a running job's result when the photo is removed mid-run", async () => {
    const tx = await createTransaction({ amount: 136060 });
    await attachReceipt(tx.id, `303-${tx.id}.png`);
    await useLocalAi();
    const gate = ocrGate();
    vi.stubGlobal("fetch", gate.mock);

    expect((await digitizeAsync(tx.id)).status).toBe(202);
    expect((await removeReceiptViaRoute(tx.id)).status).toBe(200);

    // While the abandoned run is still on the GPU the new photo has no job, though the
    // slot is reported busy.
    const during = (await (await jobStatus(tx.id)).json()) as {
      status: string;
      busyTransactionId?: number;
      result?: unknown;
    };
    expect(during.status).toBe("idle");
    expect(during.busyTransactionId).toBe(tx.id);
    expect(during.result).toBeUndefined();

    // With the photo gone there is nothing left to digitize: not a busy slot refusal.
    const refused = await digitizeAsync(tx.id);
    expect(refused.status).toBe(404);
    expect(await refused.json()).toEqual({ error: "Transaction not found" });

    gate.release();
    const start = Date.now();
    for (;;) {
      const body = (await (await jobStatus(tx.id)).json()) as {
        status: string;
        busyTransactionId?: number;
        result?: unknown;
      };
      if (body.status === "idle" && body.busyTransactionId === undefined) {
        // The abandoned result must never surface for the new photo.
        expect(body.result).toBeUndefined();
        break;
      }
      if (Date.now() - start > 5000) throw new Error("invalidated job never freed the slot");
      await sleep(10);
    }
  });

  it("refuses a re-trigger and discards the result when the photo is replaced mid-run", async () => {
    const tx = await createTransaction({ amount: 136060 });
    await attachReceipt(tx.id, `304-${tx.id}.png`);
    await useLocalAi();
    const gate = ocrGate();
    vi.stubGlobal("fetch", gate.mock);

    expect((await digitizeAsync(tx.id)).status).toBe(202);

    // Replace the photo while the old run is still on the GPU.
    const form = new FormData();
    form.append("file", new File([PNG as BlobPart], `nuevo-${tx.id}.png`, { type: "image/png" }));
    form.append("transactionId", String(tx.id));
    const { POST } = await import("@/app/api/transactions/receipt/route");
    const upload = await POST(
      new NextRequest("http://arca.test/api/transactions/receipt", { method: "POST", body: form }),
    );
    expect(upload.status).toBe(201);

    const during = (await (await jobStatus(tx.id)).json()) as {
      status: string;
      busyTransactionId?: number;
    };
    expect(during.status).toBe("idle");
    expect(during.busyTransactionId).toBe(tx.id);

    // The new photo exists, so a re-trigger is refused while the abandoned run holds
    // the slot: it cannot double-run.
    const refused = await digitizeAsync(tx.id);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: "ocrBusy", activeTransactionId: tx.id });

    gate.release();
    const start = Date.now();
    for (;;) {
      const body = (await (await jobStatus(tx.id)).json()) as {
        status: string;
        busyTransactionId?: number;
        result?: unknown;
      };
      if (body.status === "idle" && body.busyTransactionId === undefined) {
        // The old photo's result must never surface for the new photo.
        expect(body.result).toBeUndefined();
        break;
      }
      if (Date.now() - start > 5000) throw new Error("invalidated job never freed the slot");
      await sleep(10);
    }

    // With the slot free, the new photo can be digitized from scratch.
    const gate2 = ocrGate();
    vi.stubGlobal("fetch", gate2.mock);
    const restarted = await digitizeAsync(tx.id);
    expect(restarted.status).toBe(202);
    gate2.release();
    await waitForStatus(tx.id, "done");
  });
});

describe("receipt-ocr-jobs (unit)", () => {
  it("reports an unexpected runner exception as ocrFailed, never its raw message", async () => {
    const { startReceiptOcrJob, getReceiptOcrJob } = await import("@/lib/receipt-ocr-jobs");
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    startReceiptOcrJob(990001, null, async () => {
      throw new Error("SQLITE_SECRET_PATH");
    });
    const job = await vi.waitFor(() => {
      const current = getReceiptOcrJob(990001);
      if (current?.state !== "error") throw new Error("job not finished yet");
      return current;
    });
    expect(job.error).toBe("ocrFailed");
    expect(job.model).toBeUndefined();
    expect(JSON.stringify(job)).not.toContain("SQLITE_SECRET_PATH");
    // The unexpected exception is logged, but only by name.
    expect(errorSpy).toHaveBeenCalled();
  });

  it("keeps the code and the model of a controlled error", async () => {
    const { startReceiptOcrJob, getReceiptOcrJob, ReceiptOcrControlledError } = await import("@/lib/receipt-ocr-jobs");
    startReceiptOcrJob(990002, null, async () => {
      throw new ReceiptOcrControlledError("modelUnavailable", "glm-ocr");
    });
    const job = await vi.waitFor(() => {
      const current = getReceiptOcrJob(990002);
      if (current?.state !== "error") throw new Error("job not finished yet");
      return current;
    });
    expect(job.error).toBe("modelUnavailable");
    expect(job.model).toBe("glm-ocr");
  });

  it("times out a stuck running job after five minutes", async () => {
    const { startReceiptOcrJob, getReceiptOcrJob } = await import("@/lib/receipt-ocr-jobs");
    vi.useFakeTimers();
    try {
      startReceiptOcrJob(990003, null, () => new Promise(() => {}));
      vi.advanceTimersByTime(4 * 60_000);
      expect(getReceiptOcrJob(990003)?.state).toBe("running");
      vi.advanceTimersByTime(2 * 60_000);
      const job = getReceiptOcrJob(990003);
      expect(job?.state).toBe("error");
      expect(job?.error).toBe("timeout");
      expect(job?.finishedAt).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("fresh createSchema transactions columns", () => {
  it("includes both receipt_url and receipt_declared_tax without runtime auto-migrations", async () => {
    const { default: BetterSqlite } = await import("better-sqlite3");
    const { createSchema } = await import("@/db/create-schema");
    const fresh = new BetterSqlite(":memory:");
    try {
      createSchema(fresh);
      const columns = fresh.prepare("PRAGMA table_info(transactions)").all() as { name: string; type: string }[];
      const byName = new Map(columns.map((column) => [column.name, column.type]));
      expect(byName.get("receipt_url")).toBe("TEXT");
      expect(byName.get("receipt_pdf_url")).toBe("TEXT");
      expect(byName.get("receipt_declared_tax")).toBe("REAL");
      expect(byName.get("receipt_cufe")).toBe("TEXT");
      expect(byName.get("receipt_invoice_number")).toBe("TEXT");
      expect(byName.get("receipt_issuer_nit")).toBe("TEXT");
      expect(byName.get("receipt_invoice_date")).toBe("TEXT");
      const indexes = fresh.prepare("PRAGMA index_list(transactions)").all() as { name: string; partial: number }[];
      expect(indexes.some((index) => index.name === "idx_transactions_receipt_cufe" && index.partial === 1)).toBe(true);
    } finally {
      fresh.close();
    }
  });
});

describe("DIAN receipt metadata and PDF digitization", () => {
  const CUFE = "c1d2e3f40516273849a5b6c7d8e9f001".repeat(3);

  function patchMeta(id: number, body: unknown) {
    return import("@/app/api/transactions/[id]/receipt-meta/route").then(({ PATCH }) =>
      PATCH(
        new NextRequest(`http://arca.test/api/transactions/${id}/receipt-meta`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ id: String(id) }) },
      ),
    );
  }

  function putItemsWithMeta(id: number, items: unknown[], meta: unknown, declaredTax?: number | null) {
    return import("@/app/api/transactions/[id]/items/route").then(({ PUT }) =>
      PUT(
        new NextRequest(`http://arca.test/api/transactions/${id}/items`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ items, receiptMeta: meta, declaredTax }),
        }),
        { params: Promise.resolve({ id: String(id) }) },
      ),
    );
  }

  function postDigitizePdf(id: number, body?: unknown) {
    return import("@/app/api/transactions/[id]/items/digitize-pdf/route").then(({ POST }) =>
      POST(
        new NextRequest(`http://arca.test/api/transactions/${id}/items/digitize-pdf`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
        { params: Promise.resolve({ id: String(id) }) },
      ),
    );
  }

  async function attachPdf(id: number, bytes: Uint8Array) {
    const filename = `900-${id}.pdf`;
    writeReceipt(filename, bytes);
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    const receiptUrl = `/uploads/receipts/${filename}`;
    await db.update(s.transactions).set({ receiptUrl }).where(eq(s.transactions.id, id));
    return receiptUrl;
  }

  it("requires authentication on PATCH /receipt-meta and POST /digitize-pdf", async () => {
    const tx = await createTransaction();
    await attachPdf(tx.id, new TextEncoder().encode("%PDF-1.7\n"));
    authDenied = true;
    expect((await patchMeta(tx.id, { cufe: CUFE })).status).toBe(401);
    expect((await postDigitizePdf(tx.id)).status).toBe(401);
  });

  it("persists validated CUFE metadata, derives dianUrl and reports duplicateOfTransactionId", async () => {
    const first = await createTransaction({ amount: 360370 });
    const second = await createTransaction({ amount: 360370 });

    const res = await patchMeta(first.id, {
      cufe: CUFE.toUpperCase(),
      invoiceNumber: "08VD133649",
      issuerNit: "890.107.487-5",
      invoiceDate: "2026-12-30",
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { receiptMeta: Record<string, unknown>; duplicateOfTransactionId: number | null };
    expect(body.duplicateOfTransactionId).toBeNull();
    expect(body.receiptMeta).toEqual({
      cufe: CUFE,
      invoiceNumber: "08VD133649",
      issuerNit: "890107487",
      invoiceDate: "2026-12-30",
      dianUrl: `https://catalogo-vpfe.dian.gov.co/document/searchqr?documentkey=${CUFE}`,
      duplicateOfTransactionId: null,
    });

    const dup = await patchMeta(second.id, { cufe: CUFE });
    expect(dup.status).toBe(200);
    expect((await dup.json()).duplicateOfTransactionId).toBe(first.id);
    expect(((await (await getItems(second.id)).json()) as { receiptMeta: { duplicateOfTransactionId: number | null } }).receiptMeta.duplicateOfTransactionId).toBe(first.id);
  });

  it("rejects bad CUFE values and any docAdq / numAdq buyer identifier", async () => {
    const tx = await createTransaction();
    expect((await patchMeta(tx.id, { cufe: "not-a-cufe" })).status).toBe(400);
    expect((await patchMeta(tx.id, { cufe: "z".repeat(96) })).status).toBe(400);
    expect((await patchMeta(tx.id, { cufe: CUFE, docAdq: "1099998888" })).status).toBe(400);
    expect((await patchMeta(tx.id, { cufe: CUFE, numAdq: "1099998888" })).status).toBe(400);
    expect((await patchMeta(tx.id, { cufe: CUFE, invoiceDate: "2026-99-99" })).status).toBe(400);
    expect((await putItemsWithMeta(tx.id, SAMPLE_ITEMS, { cufe: "bad" })).status).toBe(400);
  });

  it("persists meta through PUT /items and keeps it when items are emptied with a receipt attached", async () => {
    const tx = await createTransaction({ amount: 360370, receiptUrl: "/uploads/receipts/900-1.png" });
    const meta = { cufe: CUFE, invoiceNumber: "08VD133649", issuerNit: "890107487", invoiceDate: "2026-12-30" };
    const res = await putItemsWithMeta(tx.id, SAMPLE_ITEMS, meta, 41439);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { receiptMeta: { cufe: string } };
    expect(body.receiptMeta.cufe).toBe(CUFE);

    const cleared = await putItemsWithMeta(tx.id, [], undefined);
    expect(cleared.status).toBe(200);
    const after = (await (await getItems(tx.id)).json()) as {
      declaredTax: number | null;
      receiptMeta: { cufe: string | null };
    };
    expect(after.declaredTax).toBeNull();
    expect(after.receiptMeta.cufe).toBe(CUFE);
  });

  it("clears all metadata when the receipt is replaced or removed", async () => {
    const tx = await createTransaction({ amount: 360370, receiptUrl: "/uploads/receipts/900-1.png" });
    expect((await patchMeta(tx.id, { cufe: CUFE, issuerNit: "890107487" })).status).toBe(200);

    const form = new FormData();
    form.append("file", new File([PNG as BlobPart], `new-${tx.id}.png`, { type: "image/png" }));
    form.append("transactionId", String(tx.id));
    const { POST } = await import("@/app/api/transactions/receipt/route");
    expect((await POST(new NextRequest("http://arca.test/api/transactions/receipt", { method: "POST", body: form }))).status).toBe(201);
    expect(((await (await getItems(tx.id)).json()) as { receiptMeta: { cufe: string | null; issuerNit: string | null } }).receiptMeta).toMatchObject({ cufe: null, issuerNit: null });

    expect((await patchMeta(tx.id, { cufe: CUFE })).status).toBe(200);
    const { DELETE } = await import("@/app/api/transactions/receipt/route");
    expect(
      (
        await DELETE(
          new NextRequest("http://arca.test/api/transactions/receipt", {
            method: "DELETE",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ transactionId: tx.id }),
          }),
        )
      ).status,
    ).toBe(200);
    expect(((await (await getItems(tx.id)).json()) as { receiptMeta: { cufe: string | null } }).receiptMeta.cufe).toBeNull();
  });

  it("enforces %PDF- magic bytes and returns 422 for needs_password and wrong_password", async () => {
    const tx = await createTransaction({ amount: 360370 });
    await attachPdf(tx.id, new TextEncoder().encode("NOT A PDF"));
    const badMagic = await postDigitizePdf(tx.id);
    expect(badMagic.status).toBe(400);
    expect(await badMagic.json()).toMatchObject({ ok: false, error: "not_dian_pdf" });

    await attachPdf(tx.id, new TextEncoder().encode("%PDF-1.7\nfake"));
    vi.resetModules();
    vi.doMock("@/lib/dian-pdf-parser", () => ({
      parseDianPdf: vi.fn(async (_bytes: Uint8Array, password?: string) =>
        password === "890107487"
          ? { ok: false, error: "wrong_password" }
          : { ok: false, error: "needs_password" },
      ),
    }));
    try {
      const needs = await postDigitizePdf(tx.id);
      expect(needs.status).toBe(422);
      expect(await needs.json()).toMatchObject({ ok: false, error: "needs_password" });
      const wrong = await postDigitizePdf(tx.id, { password: "890.107.487-5" });
      expect(wrong.status).toBe(422);
      expect(await wrong.json()).toMatchObject({ ok: false, error: "wrong_password" });
    } finally {
      vi.doUnmock("@/lib/dian-pdf-parser");
      vi.resetModules();
    }
  });

  const fakeMetadata = (issuerNit: string) => ({
    cufe: CUFE,
    invoiceNumber: "08VD133649",
    invoiceDate: "2026-12-30",
    issuerNit,
    issuerName: "Tiendas Ara",
    declaredSubtotal: 320216,
    declaredDiscount: 0,
    declaredTax: 41439,
    declaredTotal: 360370,
  });

  async function withMockedParser(
    parseDianPdf: (bytes: Uint8Array, password?: string) => Promise<unknown>,
    run: () => Promise<void>,
  ) {
    vi.resetModules();
    vi.doMock("@/lib/dian-pdf-parser", () => ({ parseDianPdf }));
    try {
      await run();
    } finally {
      vi.doUnmock("@/lib/dian-pdf-parser");
      vi.resetModules();
    }
  }

  it("persists the issuer NIT and metadata right on unlock, without a later PUT /items", async () => {
    const other = await createTransaction({ amount: 360370 });
    expect((await patchMeta(other.id, { cufe: CUFE })).status).toBe(200);
    const tx = await createTransaction({ amount: 360370 });
    expect((await postReceiptPdf(tx.id)).status).toBe(201);

    const parseDianPdf = vi.fn(async (_bytes: Uint8Array, password?: string) =>
      password === "890107487"
        ? { ok: true as const, metadata: fakeMetadata("890107487"), items: [] }
        : { ok: false as const, error: "wrong_password" as const },
    );
    await withMockedParser(parseDianPdf, async () => {
      const res = await postDigitizePdf(tx.id, { password: "890.107.487-5" });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { receiptMeta: Record<string, unknown>; duplicateOfTransactionId: number | null };
      // The duplicate points at the other transaction, never at the unlocked one itself.
      expect(body.duplicateOfTransactionId).toBe(other.id);
      expect(body.receiptMeta).toMatchObject({
        cufe: CUFE,
        issuerNit: "890107487",
        invoiceNumber: "08VD133649",
        invoiceDate: "2026-12-30",
      });
      const row = await getTxRow(tx.id);
      expect(row.receiptIssuerNit).toBe("890107487");
      expect(row.receiptCufe).toBe(CUFE);
      expect(row.receiptInvoiceNumber).toBe("08VD133649");
      expect(row.receiptInvoiceDate).toBe("2026-12-30");
    });
  });

  it("auto-unlocks with the NIT remembered from another transaction of the same merchant", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const [merchant] = await db
      .insert(s.merchants)
      .values({ name: "Supermercado Extra", normalizedKey: "supermercado extra" })
      .returning();
    // The merchant's history holds the NIT of its first unlocked PDF.
    await createTransaction({ merchantId: merchant.id, receiptIssuerNit: "890107487" });
    const second = await createTransaction({ merchantId: merchant.id });
    expect((await postReceiptPdf(second.id)).status).toBe(201);

    const parseDianPdf = vi.fn(async (_bytes: Uint8Array, password?: string) =>
      password === "890107487"
        ? { ok: true as const, metadata: fakeMetadata("890107487"), items: [] }
        : { ok: false as const, error: "needs_password" as const },
    );
    await withMockedParser(parseDianPdf, async () => {
      // No password in the body: the merchant's history opens the PDF.
      const res = await postDigitizePdf(second.id);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ ok: true });
      expect(parseDianPdf).toHaveBeenCalledTimes(1);
      expect(parseDianPdf.mock.calls[0][1]).toBe("890107487");
      expect((await getTxRow(second.id)).receiptIssuerNit).toBe("890107487");
    });
  });

  it("auto-unlocks with the NIT remembered from the same description when there is no merchant", async () => {
    // No merchant assigned: the exact same description carries the remembered NIT.
    await createTransaction({ receiptIssuerNit: "890107487" });
    const second = await createTransaction();
    expect((await postReceiptPdf(second.id)).status).toBe(201);

    const parseDianPdf = vi.fn(async (_bytes: Uint8Array, password?: string) =>
      password === "890107487"
        ? { ok: true as const, metadata: fakeMetadata("890107487"), items: [] }
        : { ok: false as const, error: "needs_password" as const },
    );
    await withMockedParser(parseDianPdf, async () => {
      const res = await postDigitizePdf(second.id);
      expect(res.status).toBe(200);
      expect(parseDianPdf).toHaveBeenCalledTimes(1);
      expect(parseDianPdf.mock.calls[0][1]).toBe("890107487");
      expect((await getTxRow(second.id)).receiptIssuerNit).toBe("890107487");
    });
  });

  it("auto-unlocks a known chain PDF with no password and no history", async () => {
    const tx = await createTransaction({ description: "TIENDAS ARA" });
    expect((await postReceiptPdf(tx.id)).status).toBe(201);

    const parseDianPdf = vi.fn(async (_bytes: Uint8Array, password?: string) =>
      password === "900480569"
        ? { ok: true as const, metadata: fakeMetadata("900480569"), items: [] }
        : { ok: false as const, error: "needs_password" as const },
    );
    await withMockedParser(parseDianPdf, async () => {
      const res = await postDigitizePdf(tx.id);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ ok: true });
      expect(parseDianPdf).toHaveBeenCalledTimes(1);
      expect(parseDianPdf.mock.calls[0][1]).toBe("900480569");
      expect((await getTxRow(tx.id)).receiptIssuerNit).toBe("900480569");
    });
  });
});

describe("separate receipt photo and DIAN PDF slots", () => {
  const CUFE = "a1b2c3d4e5f60718293a4b5c6d7e8f90".repeat(3);

  function patchMeta(id: number, body: unknown) {
    return import("@/app/api/transactions/[id]/receipt-meta/route").then(({ PATCH }) =>
      PATCH(
        new NextRequest(`http://arca.test/api/transactions/${id}/receipt-meta`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ id: String(id) }) },
      ),
    );
  }

  function postDigitizePdf(id: number, body?: unknown) {
    return import("@/app/api/transactions/[id]/items/digitize-pdf/route").then(({ POST }) =>
      POST(
        new NextRequest(`http://arca.test/api/transactions/${id}/items/digitize-pdf`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
        { params: Promise.resolve({ id: String(id) }) },
      ),
    );
  }

  it("requires authentication on POST and DELETE /receipt-pdf", async () => {
    const tx = await createTransaction();
    authDenied = true;
    expect((await postReceiptPdf(tx.id)).status).toBe(401);
    expect((await deleteReceiptPdf(tx.id)).status).toBe(401);
  });

  it("stores the PDF without overwriting the photo or its QR metadata, and exposes it in GET /api/transactions/[id]", async () => {
    const tx = await createTransaction({ amount: 360370 });
    const photoUrl = await attachReceipt(tx.id, `800-${tx.id}.png`);
    expect((await patchMeta(tx.id, { cufe: CUFE, issuerNit: "890107487", invoiceDate: "2026-12-30" })).status).toBe(200);

    const res = await postReceiptPdf(tx.id, PDF, "application/pdf", "factura-dian.pdf");
    expect(res.status).toBe(201);
    const body = (await res.json()) as { receiptPdfUrl: string };
    expect(body.receiptPdfUrl).toMatch(new RegExp(`^/uploads/receipts/\\d+-${tx.id}-dian\\.pdf$`));
    expect(fs.existsSync(path.join(dataDir, "receipts", path.basename(body.receiptPdfUrl)))).toBe(true);

    const row = await getTxRow(tx.id);
    expect(row.receiptUrl).toBe(photoUrl);
    expect(row.receiptPdfUrl).toBe(body.receiptPdfUrl);
    expect(row.receiptCufe).toBe(CUFE);
    expect(row.receiptIssuerNit).toBe("890107487");

    const detail = await import("@/app/api/transactions/[id]/route").then(({ GET }) =>
      GET(new NextRequest(`http://arca.test/api/transactions/${tx.id}`), { params: Promise.resolve({ id: String(tx.id) }) }),
    );
    expect(((await detail.json()) as { receiptPdfUrl: string }).receiptPdfUrl).toBe(body.receiptPdfUrl);
  });

  it("rejects non-PDF types, bad magic bytes and files larger than 10 MB", async () => {
    const tx = await createTransaction();
    expect((await postReceiptPdf(tx.id, PNG, "image/png", "foto.png")).status).toBe(400);
    expect((await postReceiptPdf(tx.id, Buffer.from("NOT A PDF"), "application/pdf", "falso.pdf")).status).toBe(400);
    expect((await postReceiptPdf(tx.id, Buffer.alloc(10 * 1024 * 1024 + 1), "application/pdf", "grande.pdf")).status).toBe(400);
    expect((await getTxRow(tx.id)).receiptPdfUrl).toBeNull();
    expect(fs.existsSync(path.join(dataDir, "receipts")) ? fs.readdirSync(path.join(dataDir, "receipts")) : []).toEqual([]);
  });

  it("replaces an old PDF safely and leaves the photo untouched", async () => {
    const tx = await createTransaction();
    const photoUrl = await attachReceipt(tx.id, `801-${tx.id}.png`);
    const first = (await (await postReceiptPdf(tx.id)).json()) as { receiptPdfUrl: string };
    const second = (await (await postReceiptPdf(tx.id, Buffer.from("%PDF-1.7\nsegunda"))).json()) as { receiptPdfUrl: string };

    expect(second.receiptPdfUrl).not.toBe(first.receiptPdfUrl);
    expect(fs.existsSync(path.join(dataDir, "receipts", path.basename(first.receiptPdfUrl)))).toBe(false);
    expect(fs.existsSync(path.join(dataDir, "receipts", path.basename(second.receiptPdfUrl)))).toBe(true);
    const row = await getTxRow(tx.id);
    expect(row.receiptUrl).toBe(photoUrl);
    expect(row.receiptPdfUrl).toBe(second.receiptPdfUrl);
  });

  it("deletes only the PDF file and keeps the photo and its metadata", async () => {
    const tx = await createTransaction({ amount: 360370 });
    const photoUrl = await attachReceipt(tx.id, `802-${tx.id}.png`);
    expect((await patchMeta(tx.id, { cufe: CUFE, issuerNit: "890107487" })).status).toBe(200);
    const { receiptPdfUrl } = (await (await postReceiptPdf(tx.id)).json()) as { receiptPdfUrl: string };

    expect((await deleteReceiptPdf(tx.id)).status).toBe(200);
    expect(fs.existsSync(path.join(dataDir, "receipts", path.basename(receiptPdfUrl)))).toBe(false);
    expect(fs.existsSync(path.join(dataDir, "receipts", path.basename(photoUrl)))).toBe(true);
    const row = await getTxRow(tx.id);
    expect(row.receiptUrl).toBe(photoUrl);
    expect(row.receiptPdfUrl).toBeNull();
    expect(row.receiptCufe).toBe(CUFE);
    expect(row.receiptIssuerNit).toBe("890107487");

    // Deleting the PDF when there is no other attachment clears the invoice metadata.
    expect((await deleteReceipt(tx.id)).status).toBe(200);
    const empty = await getTxRow(tx.id);
    expect(empty.receiptCufe).toBeNull();
    expect(empty.receiptDeclaredTax).toBeNull();
  });

  it("preserves a legacy PDF in receipt_pdf_url when attaching a photo through /receipt", async () => {
    const tx = await createTransaction();
    const legacyPdfUrl = await attachReceipt(tx.id, `999-${tx.id}.pdf`, PDF);
    // The metadata belongs to the PDF: a photo added on top must not wipe it.
    expect(
      (await patchMeta(tx.id, { cufe: CUFE, invoiceNumber: "08VD133649", issuerNit: "890107487", invoiceDate: "2026-12-30" })).status,
    ).toBe(200);
    expect((await putItems(SAMPLE_ITEMS, tx.id, 41439)).status).toBe(200);

    const res = await postReceipt(tx.id, PNG, "image/png", `nueva-${tx.id}.png`);
    expect(res.status).toBe(201);
    const body = (await res.json()) as { receiptUrl: string };
    const row = await getTxRow(tx.id);
    expect(row.receiptUrl).toBe(body.receiptUrl);
    expect(row.receiptPdfUrl).toBe(legacyPdfUrl);
    expect(row.receiptDeclaredTax).toBe(41439);
    expect(row.receiptCufe).toBe(CUFE);
    expect(row.receiptInvoiceNumber).toBe("08VD133649");
    expect(row.receiptIssuerNit).toBe("890107487");
    expect(row.receiptInvoiceDate).toBe("2026-12-30");
    expect(fs.existsSync(path.join(dataDir, "receipts", path.basename(body.receiptUrl)))).toBe(true);
    expect(fs.existsSync(path.join(dataDir, "receipts", path.basename(legacyPdfUrl)))).toBe(true);

    // Replacing the photo with another photo is a new receipt: meta goes away,
    // while the preserved PDF stays attached.
    const replace = await postReceipt(tx.id, PNG, "image/png", `reemplazo-${tx.id}.png`);
    expect(replace.status).toBe(201);
    const afterReplace = await getTxRow(tx.id);
    expect(afterReplace.receiptUrl).not.toBe(body.receiptUrl);
    expect(afterReplace.receiptPdfUrl).toBe(legacyPdfUrl);
    expect(afterReplace.receiptDeclaredTax).toBeNull();
    expect(afterReplace.receiptCufe).toBeNull();
    expect(afterReplace.receiptInvoiceNumber).toBeNull();
    expect(afterReplace.receiptIssuerNit).toBeNull();
    expect(afterReplace.receiptInvoiceDate).toBeNull();

    // Deleting the photo leaves both the dedicated PDF and its file intact.
    expect((await deleteReceipt(tx.id)).status).toBe(200);
    const after = await getTxRow(tx.id);
    expect(after.receiptUrl).toBeNull();
    expect(after.receiptPdfUrl).toBe(legacyPdfUrl);
    expect(fs.existsSync(path.join(dataDir, "receipts", path.basename(legacyPdfUrl)))).toBe(true);
  });

  it("reads receipt_pdf_url first in digitize-pdf and auto-uses the saved issuer NIT", async () => {
    const tx = await createTransaction({
      amount: 360370,
      receiptUrl: "/uploads/receipts/803-ignored.png",
      receiptIssuerNit: "890107487",
    });
    const { receiptPdfUrl } = (await (await postReceiptPdf(tx.id)).json()) as { receiptPdfUrl: string };
    const parseDianPdf = vi.fn(async (_bytes: Uint8Array, password?: string) =>
      password === "890107487"
        ? {
            ok: true as const,
            metadata: {
              cufe: CUFE,
              invoiceNumber: "08VD133649",
              invoiceDate: "2026-12-30",
              issuerNit: "890107487",
              issuerName: "Tiendas Ara",
              declaredSubtotal: 320216,
              declaredDiscount: 0,
              declaredTax: 41439,
              declaredTotal: 360370,
            },
            items: [],
          }
        : ({ ok: false as const, error: "needs_password" as const }),
    );
    vi.resetModules();
    vi.doMock("@/lib/dian-pdf-parser", () => ({ parseDianPdf }));
    try {
      const res = await postDigitizePdf(tx.id);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ ok: true, declaredTax: 41439 });
      expect(parseDianPdf).toHaveBeenCalledTimes(1);
      expect(parseDianPdf.mock.calls[0][1]).toBe("890107487");
    } finally {
      vi.doUnmock("@/lib/dian-pdf-parser");
      vi.resetModules();
    }
    expect(fs.existsSync(path.join(dataDir, "receipts", path.basename(receiptPdfUrl)))).toBe(true);
  });

  it("falls back to a legacy PDF in receipt_url when receipt_pdf_url is empty", async () => {
    const tx = await createTransaction({ amount: 360370, receiptIssuerNit: "890107487" });
    await attachReceipt(tx.id, `804-${tx.id}.pdf`, PDF);
    const parseDianPdf = vi.fn(async () => ({
      ok: true as const,
      metadata: {
        cufe: CUFE,
        invoiceNumber: null,
        invoiceDate: null,
        issuerNit: "890107487",
        issuerName: null,
        declaredSubtotal: null,
        declaredDiscount: null,
        declaredTax: null,
        declaredTotal: null,
      },
      items: [],
    }));
    vi.resetModules();
    vi.doMock("@/lib/dian-pdf-parser", () => ({ parseDianPdf }));
    try {
      const res = await postDigitizePdf(tx.id);
      expect(res.status).toBe(200);
      expect(parseDianPdf).toHaveBeenCalledTimes(1);
    } finally {
      vi.doUnmock("@/lib/dian-pdf-parser");
      vi.resetModules();
    }
  });
});
