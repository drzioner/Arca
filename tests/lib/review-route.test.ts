import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

const TOKEN = "r".repeat(40);

beforeAll(async () => {
  migrateTestDb();
  await clearFixtures();
  process.env.ARCA_REVIEW_TOKEN = TOKEN;
});
afterAll(() => {
  delete process.env.ARCA_REVIEW_TOKEN;
  removeTestDb();
});

const request = (token?: string) =>
  new NextRequest("http://arca.test/api/review?since=2026-12-01", token ? { headers: { authorization: `Bearer ${token}` } } : undefined);

describe("GET /api/review", () => {
  it("refuses a missing or wrong token", async () => {
    const { GET } = await import("@/app/api/review/route");
    expect((await GET(request())).status).toBe(401);
    expect((await GET(request("x".repeat(40)))).status).toBe(401);
  });

  it("reports double entries from different sources and what has no category", async () => {
    const { db } = await import("@/db");
    const { banks, transactions } = await import("@/db/schema");
    const { GET } = await import("@/app/api/review/route");
    await db.insert(banks).values({ displayName: "Cuenta de prueba", accountNumber: "CUSTOM-1" });
    const tx = { direction: "expense", type: "variabel", account: "CUSTOM-1", amount: 62800 } as const;
    await db.insert(transactions).values([
      { ...tx, date: "2026-12-08", description: "Netflix", source: "manual", importHash: "a" },
      { ...tx, date: "2026-12-09", description: "PAYU*NETFLIX", source: "csv_import", importHash: "b" },
    ]);

    const body = await (await GET(request(TOKEN))).json();
    expect(body.movements).toBe(2);
    expect(body.possibleDuplicates).toHaveLength(1);
    expect(body.uncategorized).toHaveLength(2);
    expect(JSON.stringify(body)).not.toContain("CUSTOM-1");
  });
});
