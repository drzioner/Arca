// The bank API accepts the optional holder (a household member, or null = joint),
// validates it against real users, and keeps it purely informative.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { eq, sql } from "drizzle-orm";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth", () => ({ requireAuth: async () => null }));

const { migrateTestDb, removeTestDb, clearFixtures } = await import("../helpers/test-db");

beforeAll(() => migrateTestDb());
afterAll(() => removeTestDb());

beforeEach(async () => {
  await clearFixtures();
  const { db } = await import("@/db");
  await db.run(sql.raw("DELETE FROM users"));
});

function jsonReq(url: string, method: string, body: unknown) {
  return new NextRequest(`http://arca.test${url}`, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("bank holder API", () => {
  it("creates and edits an account with a holder or as joint, refusing unknown members", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const [ana] = await db.insert(s.users).values({ email: "ana-holder@example.test", name: "Ana", passwordHash: "x" }).returning();
    const { POST, PATCH } = await import("@/app/api/banks/route");

    const created = await POST(jsonReq("/api/banks", "POST", { displayName: "Ahorros", holderUserId: ana.id }));
    expect(created.status).toBe(201);
    const bank = (await created.json()) as { id: number; holderUserId: number | null };
    expect(bank.holderUserId).toBe(ana.id);

    const joint = await PATCH(jsonReq("/api/banks", "PATCH", { id: bank.id, holderUserId: null }));
    expect(joint.status).toBe(200);
    expect(((await joint.json()) as { holderUserId: number | null }).holderUserId).toBeNull();
    const [stored] = await db.select().from(s.banks).where(eq(s.banks.id, bank.id));
    expect(stored.holderUserId).toBeNull();

    const unknown = await PATCH(jsonReq("/api/banks", "PATCH", { id: bank.id, holderUserId: 999999 }));
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toEqual({ error: "invalid_holder" });
    const unknownCreate = await POST(jsonReq("/api/banks", "POST", { displayName: "Otra", holderUserId: 999999 }));
    expect(unknownCreate.status).toBe(400);
    const [after] = await db.select().from(s.banks).where(eq(s.banks.id, bank.id));
    expect(after.holderUserId).toBeNull();
  });
});
