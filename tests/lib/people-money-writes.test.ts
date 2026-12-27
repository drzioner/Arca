// Writes around money with a person: no double-counted repayments, no empty person entries
// left behind, no stale funds month. All data is made up.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("@/lib/auth", () => ({ requireAuth: async () => null, getCurrentUser: async () => ({ id: 1 }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next-intl/server", () => ({ getLocale: async () => "en", getTranslations: async () => (key: string) => key }));

async function tools() {
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const { resolveMovement } = await import("@/lib/resolve-movement");
  return { db, s, resolveMovement };
}

async function add(direction: "income" | "expense", extra: Record<string, unknown> = {}) {
  const { db, s } = await tools();
  const [row] = await db
    .insert(s.transactions)
    .values({ date: "2026-06-29", direction, type: "variabel", amount: 100, description: "MOVIMIENTO DE EJEMPLO", source: "bank", account: "CUSTOM-902", ...extra })
    .returning();
  return row.id;
}

async function lend() {
  const { resolveMovement } = await tools();
  const id = await add("expense");
  const { debtId } = await resolveMovement({ id, choice: "loan_given", newDebtName: "Persona Ejemplo" });
  return { id, debtId: debtId! };
}

async function remove(body: unknown) {
  const { DELETE } = await import("@/app/api/transactions/route");
  return DELETE(new NextRequest("http://arca.test/api/transactions", { method: "DELETE", body: JSON.stringify(body) }));
}

const people = async () => {
  const { db, s } = await tools();
  return db.select().from(s.debts);
};

beforeAll(() => migrateTestDb());
beforeEach(() => clearFixtures());
afterAll(() => removeTestDb());

describe("logging a payment on a debt kept from movements", () => {
  it("is refused, so the categorised movement does not count twice", async () => {
    const { debtId } = await lend();
    const { logDebtPaymentAction } = await import("@/app/debts/actions");
    expect(await logDebtPaymentAction({ debtId, amount: 50, date: "2026-06-30" })).toEqual({ error: "fromMovements" });
    const { db, s } = await tools();
    expect(await db.select().from(s.debtPayments).where(eq(s.debtPayments.debtId, debtId))).toEqual([]);
  });
});

describe("deleting the movement behind a person entry", () => {
  it("removes the empty entry on a single delete", async () => {
    const { id } = await lend();
    expect((await remove({ id })).status).toBe(200);
    expect(await people()).toEqual([]);
  });

  it("removes the empty entry on a bulk delete", async () => {
    const { id } = await lend();
    expect((await remove({ ids: [id, await add("expense")] })).status).toBe(200);
    expect(await people()).toEqual([]);
  });
});

describe("reclassifying income as a loan or own transfer", () => {
  const stored = async (id: number) => {
    const { db, s } = await tools();
    return (await db.select().from(s.transactions).where(eq(s.transactions.id, id)))[0];
  };

  it.each(["loan_received", "own_account"] as const)("drops an automatic funds month (%s)", async (choice) => {
    const { resolveMovement } = await tools();
    const id = await add("income", { fundsMonth: "2026-07" });
    await resolveMovement({ id, choice });
    expect((await stored(id)).fundsMonth).toBeNull();
  });

  it("keeps a month picked by hand", async () => {
    const { resolveMovement } = await tools();
    const id = await add("income", { fundsMonth: "2026-07", fundsMonthManual: true });
    await resolveMovement({ id, choice: "loan_received" });
    expect((await stored(id)).fundsMonth).toBe("2026-07");
  });
});
