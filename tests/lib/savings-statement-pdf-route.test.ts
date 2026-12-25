// The import preview route recognises a Bancolombia savings statement PDF (invented
// PDF fixture whose text layer holds the same period as the XLSX fixture) and offers
// the account that carries its printed account number.
import fs from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("@/lib/auth", () => ({ requireAuth: async (): Promise<NextResponse | null> => null }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const ids: Record<string, number> = {};

beforeAll(async () => {
  migrateTestDb();
  await clearFixtures();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const [savings] = await db
    .insert(s.banks)
    .values({ accountNumber: "10550077889", displayName: "Cuenta Ahorros PDF", cardType: "savings" })
    .returning();
  ids.savings = savings.id;
});

afterAll(() => removeTestDb());

describe("savings statement PDF preview route", () => {
  it("recognises the PDF as a savings statement and suggests its account", async () => {
    const { POST } = await import("@/app/api/import/preview/route");
    const body = new FormData();
    body.append(
      "file",
      new File([fs.readFileSync("tests/fixtures/bancolombia-savings.pdf")], "extracto-ahorros.pdf", { type: "application/pdf" }),
    );
    const response = await POST(new NextRequest("http://arca.test/api/import/preview", { method: "POST", body }));
    const json = (await response.json()) as Record<string, unknown>;
    expect(response.status).toBe(200);
    expect(json).toMatchObject({
      savingsStatement: true,
      accountNumber: "10550077889",
      matching: "pending",
      total: 12,
      newCount: 12,
      matchedCount: 0,
      warnings: [],
    });
    expect(json.suggestedBankId).toBe(ids.savings);
  });
});
