// Phone capture against a throwaway database: pairing, the token check of the public
// route, what is kept and what is skipped, and that nothing becomes a transaction.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";

const { migrateTestDb, removeTestDb } = await import("../helpers/test-db");

beforeAll(() => migrateTestDb());
afterAll(() => removeTestDb());

beforeEach(async () => {
  const { db } = await import("@/db");
  for (const table of ["captured_notifications", "capture_devices", "users"]) await db.run(sql.raw(`DELETE FROM ${table}`));
  await db.run(sql`INSERT INTO users (id, email, name, password_hash) VALUES (1, 'one@example.test', 'One', 'x'), (2, 'two@example.test', 'Two', 'x')`);
});

const item = (text: string, postedAt = 1_800_000_000_000) => ({ app: "com.example.pay", appLabel: "Pay", title: "Pay", text, postedAt });

async function send(token: string, body: unknown) {
  const { POST } = await import("@/app/api/capture/route");
  return POST(
    new NextRequest("http://arca.test/api/capture", {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

describe("phone capture", () => {
  it("refuses an unknown token", async () => {
    expect((await send("nope", { items: [item("COP 1.000")] })).status).toBe(401);
  });

  it("keeps each notification once and never records money", async () => {
    const { pairDevice, phoneState } = await import("@/lib/phone-capture");
    const token = await pairDevice(1);
    expect(await (await send(token, { items: [item("COP 1.000"), item("COP 1.000", 1_800_000_001_000)] })).json()).toEqual({ saved: 1 });
    expect(await phoneState(1)).toMatchObject({ paired: true, total: 1 });
    const { db } = await import("@/db");
    expect(db.all(sql`SELECT count(*) AS n FROM transactions`)).toEqual([{ n: 0 }]);
  });

  it("skips codes, passwords and malformed items", async () => {
    const { pairDevice } = await import("@/lib/phone-capture");
    const token = await pairDevice(1);
    const response = await send(token, { items: [item("Tu clave es 123456"), item(""), { app: "x" }, null] });
    expect(await response.json()).toEqual({ saved: 0 });
    expect((await send(token, "not json")).status).toBe(400);
    expect((await send(token, {})).status).toBe(400);
  });

  it("marks advertising without letting it push out the rest", async () => {
    const { pairDevice, saveCaptures, deviceForToken, phoneState } = await import("@/lib/phone-capture");
    const device = (await deviceForToken(await pairDevice(1)))!;
    await saveCaptures(device, [item("Pagaste COP 10.000 en Tienda", 1_700_000_000_000)]);
    for (let batch = 0; batch < 11; batch++) {
      await saveCaptures(device, Array.from({ length: 20 }, (_, i) => item(`Oferta ${batch}-${i}: 20% OFF`, 1_800_000_000_000 + (batch * 20 + i) * 1000)));
    }
    const state = await phoneState(1);
    expect(state).toMatchObject({ total: 221, promotions: 220 });
    expect(state.captures.filter((capture) => capture.promo)).toHaveLength(200);
    expect(state.captures.filter((capture) => !capture.promo).map((capture) => capture.body)).toEqual(["Pagaste COP 10.000 en Tienda"]);
  });

  it("shows each person only their own phone, and pairing again replaces the token", async () => {
    const { pairDevice, phoneState, unpairDevice } = await import("@/lib/phone-capture");
    const first = await pairDevice(1);
    await send(first, { items: [item("COP 2.000")] });
    expect(await phoneState(2)).toMatchObject({ paired: false, total: 0 });
    const second = await pairDevice(1);
    expect((await send(first, { items: [] })).status).toBe(401);
    expect((await send(second, { items: [] })).status).toBe(200);
    expect((await phoneState(1)).total).toBe(1);
    await unpairDevice(1);
    expect(await phoneState(1)).toMatchObject({ paired: false, total: 0 });
  });

  it("keeps a record of past pairings", async () => {
    const { pairDevice, unpairDevice } = await import("@/lib/phone-capture");
    await pairDevice(1);
    await pairDevice(1);
    await unpairDevice(1);
    const { db } = await import("@/db");
    expect(db.all(sql`SELECT count(*) AS n, count(revoked_at) AS revoked FROM capture_devices`)).toEqual([{ n: 2, revoked: 2 }]);
  });

  it("limits how often a phone can send", async () => {
    const { MAX_REQUESTS_PER_MINUTE, takeCaptureRequest } = await import("@/lib/phone-capture");
    const now = 1_800_000_000_000;
    for (let i = 0; i < MAX_REQUESTS_PER_MINUTE; i++) expect(takeCaptureRequest(99, now)).toBe(true);
    expect(takeCaptureRequest(99, now)).toBe(false);
    expect(takeCaptureRequest(99, now + 60_000)).toBe(true);
  });
});
