// Every message here is made up.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

const TOKEN = "bank-sms-token-0123456789abcdef0123456789";

const request = (method: string, body?: unknown, token = TOKEN) =>
  new NextRequest("http://localhost:3000/api/ingest/messages", {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

beforeAll(async () => {
  process.env.INGEST_TOKEN = TOKEN;
  migrateTestDb();
  await clearFixtures();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const [user] = await db.insert(s.users).values({ email: "owner@example.test", passwordHash: "x", name: "Owner" }).returning();
  const [device] = await db.insert(s.captureDevices).values({ userId: user.id, tokenHash: "h" }).returning();
  const message = (title: string, body: string, n: number) => ({ deviceId: device.id, app: "sms", appLabel: "Mensajes", title, body, postedAt: "2026-06-10T15:00:00.000Z", fingerprint: `f${n}` });
  await db.insert(s.capturedNotifications).values([
    message("85784", "Bancolombia: Compraste COP1.000,00 en TIENDA", 1),
    message("Ana", "Bancolombia: Compraste COP9.000,00 en FALSO", 2),
    message("85784", "Tu pedido va en camino", 3),
  ]);
});

afterAll(() => {
  delete process.env.INGEST_TOKEN;
  removeTestDb();
});

describe("bank SMS for the ingest service", () => {
  it("hands out only a bank's short-code messages, until they are marked read", async () => {
    const { GET, POST } = await import("@/app/api/ingest/messages/route");
    expect((await GET(request("GET", undefined, "wrong"))).status).toBe(401);
    const { messages } = await (await GET(request("GET"))).json();
    expect(messages.map((m: { text: string }) => m.text)).toEqual(["Bancolombia: Compraste COP1.000,00 en TIENDA"]);
    expect((await POST(request("POST", { ids: ["x"] }))).status).toBe(400);
    expect((await POST(request("POST", { ids: [messages[0].id] }))).status).toBe(200);
    expect((await (await GET(request("GET"))).json()).messages).toEqual([]);
  });

  it("finds a short-code SMS behind many non-short-code bank messages", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const [device] = await db.select({ id: s.captureDevices.id }).from(s.captureDevices).limit(1);
    const message = (title: string, body: string, n: number) => ({ deviceId: device.id, app: "sms", appLabel: "Mensajes", title, body, postedAt: "2026-06-10T15:00:00.000Z", fingerprint: `g${n}` });
    const otherTitles = ["Ana", "123", "1234567", "A12345"];
    await db.insert(s.capturedNotifications).values([
      ...Array.from({ length: 60 }, (_, i) => message(otherTitles[i % otherTitles.length], `Bancolombia: Compraste COP1.000,00 en FALSO ${i}`, 100 + i)),
      message("85784", "Bancolombia: Compraste COP2.000,00 en TIENDA NUEVA", 999),
    ]);
    const { GET } = await import("@/app/api/ingest/messages/route");
    const { messages } = await (await GET(request("GET"))).json();
    expect(messages.map((m: { text: string }) => m.text)).toEqual(["Bancolombia: Compraste COP2.000,00 en TIENDA NUEVA"]);
  });

  it("refuses a request body over 10 KB", async () => {
    const { POST } = await import("@/app/api/ingest/messages/route");
    const response = await POST(request("POST", { ids: [], padding: "x".repeat(11_000) }));
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: "Payload too large" });
  });
});
