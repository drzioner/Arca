// Every surface that opens the detail sheet must carry the conversion fields.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrateTestDb, clearFixtures, removeTestDb } from "../helpers/test-db";

vi.mock("@/lib/auth", () => ({ requireAuth: async () => null }));

const FX = { originalAmount: 50, originalCurrency: "USD", fxRate: 4000, fxRateDate: "2026-06-10" };
let id = 0;
let itemId = 0;

beforeAll(async () => {
  migrateTestDb();
  await clearFixtures();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  itemId = (await db.insert(s.recurringItems).values({ name: "Servicio ejemplo", amount: 200000, frequency: "monthly", type: "bill" } as typeof s.recurringItems.$inferInsert).returning())[0].id;
  id = (await db.insert(s.transactions).values({ date: "2026-06-10", direction: "expense", type: "variabel", source: "bank", amount: 200000, description: "AMAZON", recurringItemId: itemId, ...FX }).returning())[0].id;
});
afterAll(() => removeTestDb());

describe("foreign-currency fields on the detail sheet's rows", () => {
  it("single transaction (merchant and category profiles)", async () => {
    const { getTransactionDetailById } = await import("@/lib/transaction-detail-row");
    expect(await getTransactionDetailById(id)).toMatchObject(FX);
  });

  it("recurring item's linked transactions", async () => {
    const { NextRequest } = await import("next/server");
    const { GET } = await import("@/app/api/recurring/transactions/route");
    const response = await GET(new NextRequest(`http://localhost/api/recurring/transactions?itemId=${itemId}`));
    expect((await response.json())[0]).toMatchObject(FX);
  });
});
