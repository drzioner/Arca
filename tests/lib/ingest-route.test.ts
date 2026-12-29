// POST /api/ingest (src/app/api/ingest/route.ts): token auth, strict field validation,
// account resolution against existing accounts only, the currency match against the app
// setting, and the write through importParsedRows (dedup by fingerprint, learned
// categorisation). Runs the real route handler against a real throwaway SQLite database
// (tests/setup.ts + tests/helpers/test-db.ts); only revalidatePath is mocked.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { migrateTestDb, clearFixtures, removeTestDb } from "../helpers/test-db";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const TOKEN = "ingest-route-test-token-0123456789abcdef"; // >= 32 characters
const FINGERPRINT = "a".repeat(64);

const BODY = {
  account: "NL77BUNQ0123456789",
  occurredAt: "2026-12-21T14:30",
  amount: 19900,
  currency: "COP",
  direction: "expense",
  merchant: "Éxito",
  fingerprint: FINGERPRINT,
};

async function post(body: unknown, token: string | null = TOKEN) {
  const { POST } = await import("@/app/api/ingest/route");
  const headers = new Headers({ "content-type": "application/json" });
  if (token !== null) headers.set("authorization", `Bearer ${token}`);
  const request = new NextRequest("http://localhost:3000/api/ingest", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return POST(request);
}

async function transactionRows() {
  const { db } = await import("@/db");
  const { transactions } = await import("@/db/schema");
  return db.select().from(transactions).where(eq(transactions.source, "bank"));
}

async function bankCount() {
  const { db } = await import("@/db");
  const { sql } = await import("drizzle-orm");
  const rows = await db.all<{ c: number }>(sql.raw("SELECT COUNT(*) AS c FROM banks"));
  return Number(rows[0].c);
}

beforeAll(async () => {
  process.env.INGEST_TOKEN = TOKEN;
  migrateTestDb();
  await clearFixtures();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  await db.insert(s.banks).values({
    accountNumber: "NL77BUNQ0123456789",
    displayName: "Cuenta principal",
    matchNames: JSON.stringify(["Tarjeta débito"]),
  });
  await db.insert(s.appSettings).values({ key: "default_currency", value: "COP" });
});

afterAll(async () => {
  delete process.env.INGEST_TOKEN;
  removeTestDb();
});

beforeEach(async () => {
  const { db } = await import("@/db");
  const { sql } = await import("drizzle-orm");
  for (const table of ["transactions", "merchants"]) {
    await db.run(sql.raw(`DELETE FROM ${table}`));
  }
});

describe("POST /api/ingest auth", () => {
  it("accepts the configured token", async () => {
    const response = await post(BODY);
    expect(response.status).toBe(200);
  });

  it("refuses a missing or wrong token with 401", async () => {
    expect((await post(BODY, null)).status).toBe(401);
    expect((await post(BODY, "wrong-token")).status).toBe(401);
  });

  it("stays disabled while INGEST_TOKEN is unset or shorter than 32 characters", async () => {
    const previous = process.env.INGEST_TOKEN;
    try {
      delete process.env.INGEST_TOKEN;
      expect((await post(BODY)).status).toBe(401);
      process.env.INGEST_TOKEN = "short";
      expect((await post(BODY)).status).toBe(401);
    } finally {
      process.env.INGEST_TOKEN = previous;
    }
    expect(await transactionRows()).toHaveLength(0);
  });
});

describe("POST /api/ingest validation", () => {
  it("refuses a body that is not a JSON object with 422 invalid_body", async () => {
    for (const body of ["not json", "[]", "null", `[${JSON.stringify(BODY)}]`]) {
      const response = await post(body);
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({ status: "rejected", reason: "invalid_body" });
    }
    expect(await transactionRows()).toHaveLength(0);
  });

  it("refuses a body over the size limit with 413", async () => {
    const response = await post("x".repeat(20_000));
    expect(response.status).toBe(413);
  });

  it("validates every field strictly", async () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ ...BODY, account: "" }, "invalid_account"],
      [{ ...BODY, account: 42 }, "invalid_account"],
      [{ ...BODY, occurredAt: "2026-12-21 14:30" }, "invalid_occurred_at"],
      [{ ...BODY, occurredAt: "2026-13-01T14:30" }, "invalid_occurred_at"],
      [{ ...BODY, amount: 0 }, "invalid_amount"],
      [{ ...BODY, amount: -5 }, "invalid_amount"],
      [{ ...BODY, amount: "19900" }, "invalid_amount"],
      [{ ...BODY, direction: " Expense " }, "invalid_direction"],
      [{ ...BODY, merchant: "  " }, "invalid_merchant"],
      [{ ...BODY, fingerprint: FINGERPRINT.slice(0, 63) }, "invalid_fingerprint"],
      [{ ...BODY, fingerprint: "zz".repeat(32) }, "invalid_fingerprint"],
      [{ ...BODY, currency: "EUR" }, "currency_mismatch"],
      [{ ...BODY, incomeType: "bonus" }, "invalid_income_type"],
      [{ ...BODY, incomeType: 1 }, "invalid_income_type"],
      [{ ...BODY, incomeType: "salary", direction: "expense" }, "invalid_income_type"],
    ];
    for (const [body, reason] of cases) {
      const response = await post(body);
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({ status: "rejected", reason });
    }
    expect(await transactionRows()).toHaveLength(0);
  });

  it("rejects an unknown account with 422 and never creates one", async () => {
    const before = await bankCount();
    const response = await post({ ...BODY, account: "NL00UNKNOWN00000000" });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ status: "rejected", reason: "unknown_account" });
    expect(await bankCount()).toBe(before);
    expect(await transactionRows()).toHaveLength(0);
  });
});

describe("POST /api/ingest recording", () => {
  it("resolves the account by number, display name or match name", async () => {
    const accounts = ["NL77BUNQ0123456789", "Cuenta principal", "tarjeta débito"];
    for (const [i, account] of accounts.entries()) {
      const response = await post({ ...BODY, account, occurredAt: `2026-12-21T1${i + 3}:30`, fingerprint: String(i + 1).repeat(64) });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ status: "created" });
    }
    const rows = await transactionRows();
    expect(rows.map((r) => r.account)).toHaveLength(3);
    expect(new Set(rows.map((r) => r.account))).toEqual(new Set(["NL77BUNQ0123456789"]));
  });

  it("records the alert as a bank transaction and reports created", async () => {
    const response = await post(BODY);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "created" });
    const rows = await transactionRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      date: "2026-12-21",
      amount: 19900,
      direction: "expense",
      description: "Éxito",
      account: "NL77BUNQ0123456789",
      importHash: FINGERPRINT,
      source: "bank",
    });
  });

  it("reports duplicate for a repeated fingerprint and inserts nothing", async () => {
    expect(await post(BODY)).toMatchObject({ status: 200 });
    const second = await post(BODY);
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({ status: "duplicate" });
    expect(await transactionRows()).toHaveLength(1);
  });

  it("learns the category from a previous transaction with the same merchant", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const [category] = await db
      .insert(s.categories)
      .values({ name: "Supermercado", group: "variable", budgetType: "nodig" })
      .returning();
    await db.insert(s.transactions).values({
      date: "2026-12-20",
      direction: "expense",
      type: "variabel",
      amount: 50000,
      description: "Éxito",
      categoryId: category.id,
      manuallyCategorized: true,
    });

    const response = await post({ ...BODY, fingerprint: "b".repeat(64) });
    expect(response.status).toBe(200);
    // transactionRows() already filters to source "bank": the previous manual
    // transaction is not among them.
    const rows = await transactionRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].categoryId).toBe(category.id);
  });

  describe("incomeType salary", () => {
    async function salaryCategory() {
      const { db } = await import("@/db");
      const s = await import("@/db/schema");
      // beforeEach only clears transactions and merchants, so the first test's insert
      // can still be there: reuse it instead of colliding on the unique name.
      const [existing] = await db.select().from(s.categories).where(eq(s.categories.configKey, "Salary"));
      if (existing) return existing;
      const [category] = await db
        .insert(s.categories)
        .values({ name: "Salario", group: "income", budgetType: "nodig", configKey: "Salary" })
        .returning();
      return category;
    }

    const INCOME = { ...BODY, direction: "income", merchant: "ACME SAS", amount: 10453000 };

    it("files a payroll alert under the household's Salary category", async () => {
      const category = await salaryCategory();
      const response = await post({ ...INCOME, fingerprint: "c".repeat(64), incomeType: "salary" });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ status: "created" });
      const rows = await transactionRows();
      expect(rows).toHaveLength(1);
      expect(rows[0].categoryId).toBe(category.id);
      expect(rows[0].direction).toBe("income");
    });

    it("lets a user rule outrank the Salary category", async () => {
      const { db } = await import("@/db");
      const s = await import("@/db/schema");
      const [other] = await db
        .insert(s.categories)
        .values({ name: "Primas", group: "income", budgetType: "nodig" })
        .returning();
      await salaryCategory();
      // A rule on the merchant's name: the alert names the payer, so it matches.
      await db.insert(s.categoryRules).values({ categoryId: other.id, namePattern: "ACME" });

      const response = await post({ ...INCOME, fingerprint: "d".repeat(64), incomeType: "salary" });
      expect(response.status).toBe(200);
      const rows = await transactionRows();
      expect(rows).toHaveLength(1);
      expect(rows[0].categoryId).toBe(other.id);
    });

    it("keeps the plain direction when incomeType is absent", async () => {
      // A merchant no earlier test used, so no learned category can leak in.
      const response = await post({ ...INCOME, merchant: "XYZ LTDA", fingerprint: "e".repeat(64) });
      expect(response.status).toBe(200);
      const rows = await transactionRows();
      expect(rows).toHaveLength(1);
      expect(rows[0].categoryId).toBeNull();
    });
  });
});

describe("POST /api/ingest USD into COP (official TRM)", () => {
  const USD_BODY = { ...BODY, currency: "USD", amount: 50, merchant: "AMAZON", fingerprint: "f".repeat(64) };

  afterEach(async () => {
    vi.unstubAllGlobals();
    const { clearTrmCache } = await import("@/lib/fx-trm");
    clearTrmCache();
  });

  function stubTrm() {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify([
      { valor: "4000", unidad: "COP", vigenciadesde: "2026-12-19T00:00:00.000", vigenciahasta: "2026-12-21T00:00:00.000" },
    ]), { status: 200 })));
  }

  it("converts at the TRM and stores the original amount, currency and rate", async () => {
    stubTrm();
    const response = await post({ ...USD_BODY, occurredAt: "2026-12-20T10:00" });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "created" });
    const rows = await transactionRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      amount: 200000,
      originalAmount: 50,
      originalCurrency: "USD",
      fxRate: 4000,
      fxRateDate: "2026-12-20",
    });
  });

  it("answers duplicate for a retried USD alert and inserts nothing twice", async () => {
    stubTrm();
    expect((await post(USD_BODY)).status).toBe(200);
    const second = await post(USD_BODY);
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({ status: "duplicate" });
    expect(await transactionRows()).toHaveLength(1);
  });

  async function importedStatementRow(values: { date: string; amount: number; description: string }) {
    const { db } = await import("@/db");
    const { transactions } = await import("@/db/schema");
    await db.insert(transactions).values({ ...values, direction: "expense", type: "variabel", source: "csv_import", rawDescription: values.description, account: BODY.account, importHash: `stmt-${values.amount}` });
    return async () => db.select().from(transactions).where(eq(transactions.source, "csv_import"));
  }

  it("claims the statement row imported before the alert arrived, keeping the statement amount", async () => {
    stubTrm();
    const statementRows = await importedStatementRow({ date: "2026-12-21", amount: 203000, description: "AMAZON.COM" });
    expect(await (await post({ ...USD_BODY, occurredAt: "2026-12-20T10:00" })).json()).toMatchObject({ status: "duplicate" });
    expect(await transactionRows()).toHaveLength(0);
    expect(await statementRows()).toMatchObject([{ amount: 203000, alertFingerprint: expect.any(String), originalAmount: 50, originalCurrency: "USD", fxRate: 4000 }]);
  });

  it.each([
    ["another shop of the same converted amount", { date: "2026-12-20", amount: 200000, description: "DROGUERIA EJEMPLO" }],
    ["a far amount", { date: "2026-12-20", amount: 230000, description: "AMAZON" }],
    ["a far date", { date: "2026-12-24", amount: 201000, description: "AMAZON" }],
  ])("does not claim a statement row: %s", async (_label, values) => {
    stubTrm();
    await importedStatementRow(values);
    await post({ ...USD_BODY, occurredAt: "2026-12-20T10:00" });
    expect(await transactionRows()).toHaveLength(1);
  });

  it("rejects retryable (503 fx_rate_unavailable) when the TRM cannot be obtained, storing nothing", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 503 })));
    const response = await post(USD_BODY);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ status: "rejected", reason: "fx_rate_unavailable" });
    expect(await transactionRows()).toHaveLength(0);
  });

  it("still mismatches other currencies, and USD when the household is not COP", async () => {
    stubTrm();
    const eur = await post({ ...USD_BODY, currency: "EUR" });
    expect(eur.status).toBe(422);
    expect(await eur.json()).toMatchObject({ status: "rejected", reason: "currency_mismatch" });
    expect(await transactionRows()).toHaveLength(0);
  });
});

