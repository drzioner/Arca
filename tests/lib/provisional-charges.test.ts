// Holds, final charges and refunds told by alerts, through the ingest route. Every name
// and amount is made up.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import type { NewTransaction } from "@/db/schema";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
let currentUser: { id: number; name: string } | null = { id: 1, name: "Owner" };
vi.mock("@/lib/auth", () => ({
  requireAuth: async () => null,
  getCurrentUser: async () => currentUser,
}));

const TOKEN = "provisional-token-0123456789abcdef0123456789";
const CARD = "TC0000004242";
let serial = 0;

async function alert(date: string, direction: "income" | "expense", amount: number, merchant: string, time = "10:00", fingerprint?: string) {
  const { POST } = await import("@/app/api/ingest/route");
  const res = await POST(
    new NextRequest("http://localhost:3000/api/ingest", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({
        account: CARD,
        occurredAt: `${date}T${time}`,
        amount,
        currency: "COP",
        direction,
        merchant,
        fingerprint: fingerprint ?? String(++serial).padStart(64, "0"),
      }),
    }),
  );
  return (await res.json()).status as string;
}

async function rows() {
  const { db } = await import("@/db");
  return db.all<{ description: string; excluded: number; waiting: number }>(sql`
    SELECT t.description, t.exclude_from_reports AS excluded, p.transaction_id IS NOT NULL AS waiting
    FROM transactions t LEFT JOIN provisional_charges p ON p.transaction_id = t.id ORDER BY t.id`);
}

async function addTx(extra: Partial<NewTransaction> = {}) {
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const [row] = await db
    .insert(s.transactions)
    .values({ date: "2026-06-10", direction: "expense", type: "variabel", amount: 12000, description: "COMPRA EJEMPLO", account: CARD, source: "manual", ...extra })
    .returning();
  return row;
}

async function putProvisional(body: unknown) {
  const { PUT } = await import("@/app/api/provisional/route");
  return PUT(
    new NextRequest("http://localhost:3000/api/provisional", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

beforeAll(async () => {
  process.env.INGEST_TOKEN = TOKEN;
  migrateTestDb();
  await clearFixtures();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  await db.insert(s.appSettings).values({ key: "default_currency", value: "COP" });
  await db.insert(s.banks).values({ accountNumber: CARD, displayName: "Card", cardType: "creditcard" });
});

afterAll(() => {
  delete process.env.INGEST_TOKEN;
  removeTestDb();
});

beforeEach(async () => {
  const { db } = await import("@/db");
  currentUser = { id: 1, name: "Owner" };
  for (const table of ["month_closures", "alert_claims", "provisional_charges", "transactions"]) await db.run(sql.raw(`DELETE FROM ${table}`));
});

describe("provisional charges", () => {
  it("marks a hold and lets the owner say whether it was charged", async () => {
    await alert("2026-06-10", "expense", 24000, "PENDING.UBER.CO");
    await alert("2026-06-10", "expense", 70000, "SERVICIO* TEMP AUTH");
    await alert("2026-06-10", "expense", 5000, "TIENDA");
    const { listProvisional, answerProvisional } = await import("@/lib/provisional-charges");
    const waiting = await listProvisional();
    expect(waiting.map((c) => c.amount).sort()).toEqual([24000, 70000]);
    expect(await answerProvisional(waiting.find((c) => c.amount === 24000)!.id, true)).toBe(true);
    expect(await answerProvisional(waiting.find((c) => c.amount === 70000)!.id, false)).toBe(true);
    expect(await answerProvisional(999999, false)).toBe(false);
    expect((await rows()).map((r) => [r.description, r.waiting])).toEqual([["PENDING.UBER.CO", 0], ["TIENDA", 0]]);
  });

  it("flags the waiting rows of a transactions query", async () => {
    await alert("2026-06-10", "expense", 24000, "PENDING.UBER.CO");
    await alert("2026-06-10", "expense", 5000, "TIENDA");
    const { db } = await import("@/db");
    const { transactions } = await import("@/db/schema");
    const { isProvisionalExpr } = await import("@/lib/provisional-charges");
    const flags = await db.select({ description: transactions.description, isProvisional: isProvisionalExpr }).from(transactions).orderBy(transactions.id);
    expect(flags.map((r) => r.isProvisional)).toEqual([1, 0]);
  });

  it("marks a pending charge typed in by hand, once on upgrade and on each new one", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { listProvisional } = await import("@/lib/provisional-charges");
    const { ensureProvisionalCharges } = await import("@/db/create-schema");
    const sqlite = (db as unknown as { $client: Parameters<typeof ensureProvisionalCharges>[0] }).$client;
    const today = new Date().toISOString().slice(0, 10);
    await db.insert(s.transactions).values({ date: today, account: CARD, direction: "expense", type: "variabel", amount: 9000, description: "Pending.Uber.Co", source: "manual" });
    await db.run(sql`DELETE FROM app_settings WHERE key = 'provisional_hand_marked'`);
    ensureProvisionalCharges(sqlite);
    expect((await listProvisional()).map((c) => c.amount)).toEqual([9000]);
    await db.run(sql`DELETE FROM provisional_charges`);
    ensureProvisionalCharges(sqlite);
    expect(await listProvisional()).toEqual([]);
  });

  it("counts the final charge of a hold once", async () => {
    await alert("2026-06-10", "expense", 24000, "PENDING.UBER.CO");
    expect(await alert("2026-06-11", "expense", 24000, "UBER TRIP")).toBe("duplicate");
    expect(await rows()).toEqual([{ description: "PENDING.UBER.CO", excluded: 0, waiting: 0 }]);
  });

  it("records a hold sent by SMS and e-mail once and still claims its final charge", async () => {
    expect(await alert("2026-06-10", "expense", 24000, "PENDING.UBER.CO")).toBe("created");
    expect(await alert("2026-06-10", "expense", 24000, "PENDING.UBER.CO")).toBe("duplicate");
    const { listProvisional } = await import("@/lib/provisional-charges");
    expect(await rows()).toEqual([{ description: "PENDING.UBER.CO", excluded: 0, waiting: 1 }]);
    expect(await listProvisional()).toHaveLength(1);
    expect(await alert("2026-06-11", "expense", 24000, "UBER TRIP")).toBe("duplicate");
    expect(await rows()).toEqual([{ description: "PENDING.UBER.CO", excluded: 0, waiting: 0 }]);
    expect(await listProvisional()).toEqual([]);
  });

  it("keeps two charges of another merchant or amount", async () => {
    await alert("2026-06-10", "expense", 24000, "PENDING.UBER.CO");
    await alert("2026-06-10", "expense", 24000, "DIDI");
    await alert("2026-06-10", "expense", 25000, "UBER TRIP");
    expect(await rows()).toHaveLength(3);
  });

  it("takes a charge and its refund out of the reports", async () => {
    await alert("2026-06-10", "expense", 30000, "PENDING.UBER.CO");
    await alert("2026-06-10", "expense", 30000, "TIENDA");
    await alert("2026-06-12", "income", 30000, "REEMBOLSO UBER");
    expect(await rows()).toEqual([
      { description: "PENDING.UBER.CO", excluded: 1, waiting: 0 },
      { description: "TIENDA", excluded: 0, waiting: 0 },
      { description: "REEMBOLSO UBER", excluded: 1, waiting: 0 },
    ]);
  });

  it("does not pair an income that only has the same amount", async () => {
    await alert("2026-06-10", "expense", 30000, "TIENDA");
    await alert("2026-06-11", "income", 30000, "ABONO DE ALGUIEN");
    expect((await rows()).map((r) => r.excluded)).toEqual([0, 0]);
  });

  it("leaves both equal charges alone when a refund could undo either", async () => {
    await alert("2026-06-10", "expense", 30000, "RAPPI");
    await alert("2026-06-12", "expense", 30000, "RAPPI");
    await alert("2026-06-15", "income", 30000, "REEMBOLSO RAPPI");
    expect(await rows()).toEqual([
      { description: "RAPPI", excluded: 0, waiting: 0 },
      { description: "RAPPI", excluded: 0, waiting: 0 },
      { description: "REEMBOLSO RAPPI", excluded: 0, waiting: 0 },
    ]);
  });

  it("pairs a refund with the waiting charge when two equal charges exist", async () => {
    await alert("2026-06-10", "expense", 30000, "RAPPI");
    await alert("2026-06-12", "expense", 30000, "TEMP AUTH RAPPI");
    await alert("2026-06-15", "income", 30000, "REEMBOLSO RAPPI");
    expect(await rows()).toEqual([
      { description: "RAPPI", excluded: 0, waiting: 0 },
      { description: "TEMP AUTH RAPPI", excluded: 1, waiting: 0 },
      { description: "REEMBOLSO RAPPI", excluded: 1, waiting: 0 },
    ]);
  });

  it("never lets a refund hide an internal transfer leg", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    await db.insert(s.transactions).values({
      date: "2026-06-10",
      direction: "expense",
      type: "variabel",
      amount: 30000,
      description: "TRANSFERENCIA RAPPI",
      account: CARD,
      source: "bank",
      isManualTransfer: true,
    });
    await alert("2026-06-12", "income", 30000, "REEMBOLSO RAPPI");
    expect(await rows()).toEqual([
      { description: "TRANSFERENCIA RAPPI", excluded: 0, waiting: 0 },
      { description: "REEMBOLSO RAPPI", excluded: 0, waiting: 0 },
    ]);
  });

  it("does not pair a refund that only shares a generic word", async () => {
    await alert("2026-06-10", "expense", 20000, "TIENDA EJEMPLO");
    await alert("2026-06-12", "income", 20000, "REEMBOLSO TIENDA");
    expect(await rows()).toEqual([
      { description: "TIENDA EJEMPLO", excluded: 0, waiting: 0 },
      { description: "REEMBOLSO TIENDA", excluded: 0, waiting: 0 },
    ]);
  });

  it("records a hold and its final charge sent by SMS and e-mail once", async () => {
    const holdSms = "a".repeat(64);
    const holdEmail = "b".repeat(64);
    const finalSms = "c".repeat(64);
    const finalEmail = "d".repeat(64);
    expect(await alert("2026-06-10", "expense", 24000, "PENDING.UBER.CO", "10:00", holdSms)).toBe("created");
    expect(await alert("2026-06-10", "expense", 24000, "PENDING.UBER.CO", "10:00", holdEmail)).toBe("duplicate");
    expect(await rows()).toEqual([{ description: "PENDING.UBER.CO", excluded: 0, waiting: 1 }]);
    expect(await alert("2026-06-11", "expense", 24000, "UBER TRIP", "10:00", finalSms)).toBe("duplicate");
    expect(await alert("2026-06-11", "expense", 24000, "UBER TRIP", "10:00", finalEmail)).toBe("duplicate");
    expect(await rows()).toEqual([{ description: "PENDING.UBER.CO", excluded: 0, waiting: 0 }]);
    expect(await alert("2026-06-10", "expense", 24000, "PENDING.UBER.CO", "10:00", holdSms)).toBe("duplicate");
    expect(await rows()).toHaveLength(1);
  });

  it("keeps a real second purchase after a hold and its final charge", async () => {
    await alert("2026-06-10", "expense", 24000, "PENDING.UBER.CO", "10:00");
    await alert("2026-06-10", "expense", 24000, "PENDING.UBER.CO", "10:00");
    await alert("2026-06-11", "expense", 24000, "UBER TRIP", "10:00");
    await alert("2026-06-11", "expense", 24000, "UBER TRIP", "10:00");
    expect(await alert("2026-06-11", "expense", 24000, "UBER TRIP", "15:00")).toBe("created");
    expect(await rows()).toHaveLength(2);
  });

  it("does not pair a reversal naming only a generic shop with a waiting hold", async () => {
    await alert("2026-06-10", "expense", 30000, "PENDING.UBER.CO");
    await alert("2026-06-12", "income", 30000, "REEMBOLSO TIENDA");
    expect(await rows()).toEqual([
      { description: "PENDING.UBER.CO", excluded: 0, waiting: 1 },
      { description: "REEMBOLSO TIENDA", excluded: 0, waiting: 0 },
    ]);
  });

  it("lets the owner toggle provisional by hand through PUT /api/provisional", async () => {
    const tx = await addTx();
    const { setProvisional } = await import("@/lib/provisional-charges");

    const marked = await putProvisional({ id: tx.id, provisional: true });
    expect(marked.status).toBe(200);
    expect(await marked.json()).toEqual({ ok: true });
    expect(await rows()).toEqual([{ description: "COMPRA EJEMPLO", excluded: 0, waiting: 1 }]);

    const again = await putProvisional({ id: tx.id, provisional: true });
    expect(again.status).toBe(200);
    expect((await rows()).filter((r) => r.waiting === 1)).toHaveLength(1);

    expect(await setProvisional(tx.id, false)).toBe("ok");
    expect(await rows()).toEqual([{ description: "COMPRA EJEMPLO", excluded: 0, waiting: 0 }]);

    const unmarkedAgain = await putProvisional({ id: tx.id, provisional: false });
    expect(unmarkedAgain.status).toBe(200);
    expect(await rows()).toEqual([{ description: "COMPRA EJEMPLO", excluded: 0, waiting: 0 }]);
  });

  it("rejects income, paired transfers, unknown ids and closed months in PUT /api/provisional", async () => {
    const income = await addTx({ direction: "income", type: "inkomen" });
    const incomeRes = await putProvisional({ id: income.id, provisional: true });
    expect(incomeRes.status).toBe(400);
    expect(await incomeRes.json()).toEqual({ error: "Only unpaired expenses can be marked provisional" });

    const counterpart = await addTx({ direction: "income", type: "inkomen" });
    const paired = await addTx({ transferPairId: counterpart.id, source: "bank" });
    const pairedRes = await putProvisional({ id: paired.id, provisional: true });
    expect(pairedRes.status).toBe(400);
    expect(await pairedRes.json()).toEqual({ error: "Only unpaired expenses can be marked provisional" });

    const manualTransfer = await addTx({ isManualTransfer: true, transferPairId: null });
    const manualRes = await putProvisional({ id: manualTransfer.id, provisional: true });
    expect(manualRes.status).toBe(400);
    expect(await manualRes.json()).toEqual({ error: "Only unpaired expenses can be marked provisional" });

    const missingRes = await putProvisional({ id: 999999, provisional: true });
    expect(missingRes.status).toBe(404);

    const closed = await addTx({ date: "2026-06-10" });
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    await db.insert(s.monthClosures).values({ month: "2026-06", periodFrom: "2026-06-01", periodTo: "2026-06-30" });
    const closedRes = await putProvisional({ id: closed.id, provisional: true });
    expect(closedRes.status).toBe(409);
    expect(await closedRes.json()).toEqual({ error: "month_closed" });

    const { setProvisional, listProvisional } = await import("@/lib/provisional-charges");
    expect(await listProvisional()).toEqual([]);
    expect(await setProvisional(999999, true)).toBe("notFound");
  });

  it("answers 401 without a signed-in user and 400 for invalid bodies", async () => {
    const tx = await addTx();
    const invalid = await putProvisional({ id: tx.id, provisional: "yes" });
    expect(invalid.status).toBe(400);
    const negative = await putProvisional({ id: -1, provisional: true });
    expect(negative.status).toBe(400);

    currentUser = null;
    const anonymous = await putProvisional({ id: tx.id, provisional: true });
    expect(anonymous.status).toBe(401);
    expect(await rows()).toEqual([{ description: "COMPRA EJEMPLO", excluded: 0, waiting: 0 }]);
  });

  it("never lets a refund hide an auto-paired internal transfer leg", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const [other] = await db
      .insert(s.transactions)
      .values({
        date: "2026-06-10",
        direction: "income",
        type: "inkomen",
        amount: 30000,
        description: "TRANSFERENCIA RAPPI",
        account: "3000000001",
        source: "bank",
      })
      .returning();
    await db.insert(s.transactions).values({
      date: "2026-06-10",
      direction: "expense",
      type: "variabel",
      amount: 30000,
      description: "TRANSFERENCIA RAPPI",
      account: CARD,
      source: "bank",
      isManualTransfer: false,
      transferPairId: other.id,
    });
    expect(other.id).toBeGreaterThan(0);
    await alert("2026-06-12", "income", 30000, "REEMBOLSO RAPPI");
    expect(await rows()).toEqual([
      { description: "TRANSFERENCIA RAPPI", excluded: 0, waiting: 0 },
      { description: "TRANSFERENCIA RAPPI", excluded: 0, waiting: 0 },
      { description: "REEMBOLSO RAPPI", excluded: 0, waiting: 0 },
    ]);
  });

  it("recognises ANULADA and ANULADO as unnamed reversals", async () => {
    const { REVERSAL_TEXT, isUnnamedReversal } = await import("@/lib/provisional-patterns");
    expect(isUnnamedReversal("ANULADA")).toBe(true);
    expect(isUnnamedReversal("ANULADO")).toBe(true);
    expect(REVERSAL_TEXT.test("COMPRA ANULADA")).toBe(true);
    expect(isUnnamedReversal("COMPRA ANULADA")).toBe(false);
  });
});
