// POST/PATCH /api/transactions reject an `account` that is not an existing account
// number: a display name used to be stored and the balance never moved. Real route
// handlers against a throwaway database; only session lookup and revalidatePath are mocked.
import { afterAll, beforeAll, afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
let currentUserId: number | null = null;
vi.mock("@/lib/auth", () => ({
  requireAuth: async () => null,
  getCurrentUser: async () => (currentUserId === null ? null : { id: currentUserId }),
}));

const send = (method: string, body: unknown) => new NextRequest("http://arca.test/api/transactions", { method, body: JSON.stringify(body) });
const post = async (body: Record<string, unknown>) => (await import("@/app/api/transactions/route")).POST(send("POST", body));
const patch = async (body: Record<string, unknown>) => (await import("@/app/api/transactions/route")).PATCH(send("PATCH", body));

const ACCOUNT = "00000000001";
const NAME = "Ahorros Ejemplo";

beforeAll(async () => {
  migrateTestDb();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const [user] = await db.insert(s.users).values({ email: "account@example.test", name: "Account", passwordHash: "x" }).returning();
  currentUserId = user.id;
});

afterEach(async () => {
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  await db.delete(s.transactions);
  await db.delete(s.banks);
});

afterAll(() => {
  currentUserId = null;
  removeTestDb();
});

const movement = () => ({ date: "2026-12-05", description: "Compra ejemplo", amount: 25_000, direction: "expense", type: "variabel" });

describe("transaction account validation", () => {
  it("accepts an existing account number and stores it so the balance moves", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    await db.insert(s.banks).values({ accountNumber: ACCOUNT, displayName: NAME, cardType: "savings" });
    const res = await post({ ...movement(), account: ACCOUNT });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ account: ACCOUNT });
  });

  it("rejects a display name or an unknown account on POST, and accepts no account", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    await db.insert(s.banks).values({ accountNumber: ACCOUNT, displayName: NAME, cardType: "savings" });
    for (const account of [NAME, "99999999999", "", 123]) {
      const res = await post({ ...movement(), account });
      expect(res.status, String(account)).toBe(400);
    }
    expect((await post({ ...movement(), account: null })).status).toBe(201);
    expect((await post(movement())).status).toBe(201);
    expect(await db.select().from(s.transactions)).toHaveLength(2);
  });

  it("rejects an unknown account on PATCH and leaves the row unchanged", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    await db.insert(s.banks).values({ accountNumber: ACCOUNT, displayName: NAME, cardType: "savings" });
    const [row] = await db.insert(s.transactions).values({ ...movement(), type: "variabel", account: null }).returning();
    expect((await patch({ id: row.id, account: NAME })).status).toBe(400);
    expect((await patch({ id: row.id, account: "NOPE" })).status).toBe(400);
    expect((await patch({ ids: [row.id], account: NAME })).status).toBe(400);
    const [stored] = await db.select().from(s.transactions).where(eq(s.transactions.id, row.id));
    expect(stored.account).toBeNull();
    // A valid account number goes through.
    expect((await patch({ id: row.id, account: ACCOUNT })).status).toBe(200);
    const [updated] = await db.select().from(s.transactions).where(eq(s.transactions.id, row.id));
    expect(updated.account).toBe(ACCOUNT);
  });
});
