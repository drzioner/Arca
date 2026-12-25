// Server-side idempotency for POST /api/transactions (the offline outbox's resend
// safety, see src/lib/offline-outbox.ts). Runs the real route handler against a real,
// throwaway SQLite database (tests/setup.ts + tests/helpers/test-db.ts); only the
// session lookup (next/headers cookies) and revalidatePath are mocked.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

// The route reads the session's user through getCurrentUser(); point it at the test
// user created in beforeAll (real row, so the idempotency key's foreign key holds).
let currentUserId: number | null = null;

vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return {
    ...actual,
    getCurrentUser: async () => {
      if (currentUserId === null) return null;
      const { db } = await import("@/db");
      const { users } = await import("@/db/schema");
      const [user] = await db.select().from(users).where(eq(users.id, currentUserId)).limit(1);
      return user ?? null;
    },
  };
});

const BODY = {
  date: "2026-12-21",
  description: "Coffee",
  amount: 3.5,
  direction: "expense",
  type: "variabel",
};

async function post(body: unknown, key?: string) {
  const { POST } = await import("@/app/api/transactions/route");
  const headers = new Headers({ "content-type": "application/json" });
  if (key !== undefined) headers.set("idempotency-key", key);
  const request = new NextRequest("http://localhost:3000/api/transactions", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  return POST(request);
}

async function rowCount(table: "transactions" | "idempotency_keys"): Promise<number> {
  const { db } = await import("@/db");
  const { sql } = await import("drizzle-orm");
  const rows = await db.all<{ c: number }>(sql.raw(`SELECT COUNT(*) AS c FROM ${table}`));
  return Number(rows[0].c);
}

async function idempotencyRows() {
  const { db } = await import("@/db");
  const { idempotencyKeys } = await import("@/db/schema");
  return db.select().from(idempotencyKeys);
}

beforeAll(async () => {
  migrateTestDb();
  const { db } = await import("@/db");
  const { users } = await import("@/db/schema");
  const [user] = await db
    .insert(users)
    .values({ email: "outbox-test@example.com", name: "Outbox Test", passwordHash: "test" })
    .returning();
  currentUserId = user.id;
});

afterAll(async () => {
  currentUserId = null;
  removeTestDb();
});

beforeEach(async () => {
  const { db } = await import("@/db");
  const { sql } = await import("drizzle-orm");
  for (const table of ["idempotency_keys", "transactions", "merchants"]) {
    await db.run(sql.raw(`DELETE FROM ${table}`));
  }
});

describe("POST /api/transactions idempotency", () => {
  it("replays the stored response for a repeated key and inserts only one row", async () => {
    const key = "11111111-2222-4333-8444-555555555555";

    const first = await post(BODY, key);
    expect(first.status).toBe(201);
    const firstBody = await first.text();

    const second = await post(BODY, key);
    expect(second.status).toBe(201);
    expect(await second.text()).toBe(firstBody);

    expect(await rowCount("transactions")).toBe(1);
    const rows = await idempotencyRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ key, userId: currentUserId, status: 201 });
  });

  it("rejects a key with an invalid format with 400", async () => {
    for (const key of ["short", "!!!!!!!!", `${"a".repeat(129)}`]) {
      const response = await post(BODY, key);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: "Invalid Idempotency-Key." });
    }
    expect(await rowCount("transactions")).toBe(0);
    expect(await idempotencyRows()).toHaveLength(0);
  });

  it("behaves as before without a key", async () => {
    const response = await post(BODY);
    expect(response.status).toBe(201);
    const row = await response.json();
    expect(row).toMatchObject({ description: "Coffee", amount: 3.5 });
    expect(await rowCount("transactions")).toBe(1);
    expect(await idempotencyRows()).toHaveLength(0);
  });

  it("prunes keys older than 30 days on a keyed create", async () => {
    const { db } = await import("@/db");
    const { idempotencyKeys } = await import("@/db/schema");
    await db.insert(idempotencyKeys).values({
      key: "11111111-1111-4111-8111-111111111111",
      userId: currentUserId as number,
      status: 201,
      responseBody: "{}",
      createdAt: "2000-01-01 00:00:00",
    });

    const response = await post(BODY, "22222222-2222-4222-8222-222222222222");
    expect(response.status).toBe(201);

    const rows = await idempotencyRows();
    expect(rows.map((row) => row.key)).toEqual(["22222222-2222-4222-8222-222222222222"]);
  });
});
