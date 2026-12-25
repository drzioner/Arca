// A loan instalment paid early: it settles the instalment due next, and an unambiguous
// expense is linked to its debt by itself. Every account, name and amount is made up.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const TOKEN = "ingest-own-money-token-0123456789abcdef";
const SAVINGS = "00000000001";

let serial = 0;
type Alert = readonly [account: string, date: string, direction: "income" | "expense", amount: number, merchant: string, fingerprint?: string];
async function alert(...[account, date, direction, amount, merchant, fingerprint]: Alert) {
  const { POST } = await import("@/app/api/ingest/route");
  const res = await POST(
    new NextRequest("http://localhost:3000/api/ingest", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ account, occurredAt: `${date}T10:00`, amount, currency: "COP", direction, merchant, fingerprint: fingerprint ?? String(++serial).padStart(64, "0") }),
    }),
  );
  return (await res.json()).status as string;
}

async function rows() {
  const { db } = await import("@/db");
  const { transactions } = await import("@/db/schema");
  const { outOfReportsExpr } = await import("@/lib/internal-transfers");
  const { getTableColumns } = await import("drizzle-orm");
  return db.select({ ...getTableColumns(transactions), out: outOfReportsExpr }).from(transactions).orderBy(transactions.id);
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 24, 12));
  process.env.INGEST_TOKEN = TOKEN;
  migrateTestDb();
  await clearFixtures();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  await db.insert(s.appSettings).values({ key: "default_currency", value: "COP" });
  await db.insert(s.banks).values([{ accountNumber: SAVINGS, displayName: "Ahorros Ejemplo", cardType: "debitcard" }]);
});

afterAll(() => {
  delete process.env.INGEST_TOKEN;
  vi.useRealTimers();
  removeTestDb();
});

beforeEach(async () => {
  const { db } = await import("@/db");
  const { sql } = await import("drizzle-orm");
  const s = await import("@/db/schema");
  for (const table of ["month_closures", "transactions", "merchants", "debts", "categories"]) await db.run(sql.raw(`DELETE FROM ${table}`));
  await db.run(sql.raw("DELETE FROM app_settings WHERE key = 'debt_auto_tag_backfill'"));
  await db.insert(s.categories).values({ name: "Préstamos", configKey: "Loans", budgetType: "schulden" });
});

async function loan(name = "Compra de cartera - Banco Ejemplo") {
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const [row] = await db
    .insert(s.debts)
    .values({ name, direction: "owe", originalAmount: 24_000_000, startingBalance: 24_000_000, minimumPayment: 1_000_000, interestRate: 0, startMonth: "2026-12", startDate: "2026-12-07", firstPaymentMonth: "2027-01" })
    .returning();
  return row;
}

const pay = () => alert(SAVINGS, "2026-12-24", "expense", 1_000_000, "Pago a Banco Ejemplo SA");

async function januaryStatus() {
  const { getBillStatuses, UPCOMING_TYPES } = await import("@/lib/bill-status");
  const { getFinancialMonthConfig } = await import("@/lib/app-settings");
  const statuses = await getBillStatuses("2027-01", await getFinancialMonthConfig(), UPCOMING_TYPES);
  return statuses.filter((s) => s.source === "debt").map((s) => ({ paid: s.paid, unrecorded: s.unrecorded }));
}

describe("an instalment paid early", () => {
  it("is linked to its debt on arrival and pays January's instalment", async () => {
    const debt = await loan();
    await pay();
    const [tx] = await rows();
    expect(tx).toMatchObject({ debtId: debt.id, budgetTypeOverride: "schulden" });
    expect(tx.categoryId).not.toBeNull();
    expect(await januaryStatus()).toEqual([{ paid: true, unrecorded: false }]);
  });

  it("is left alone when two debts qualify, the amount differs or the lender is not named", async () => {
    await loan();
    await alert(SAVINGS, "2026-12-24", "expense", 900_000, "Pago a Banco Ejemplo SA");
    await alert(SAVINGS, "2026-12-24", "expense", 1_000_000, "Pago a Tienda Inventada");
    await alert(SAVINGS, "2026-12-10", "expense", 1_000_000, "Pago a Banco Ejemplo SA");
    await loan("Libranza Ejemplo");
    await pay();
    expect((await rows()).map((r) => r.debtId)).toEqual([null, null, null, null]);
    expect(await januaryStatus()).toEqual([{ paid: false, unrecorded: false }, { paid: false, unrecorded: false }]);
  });

  it("links stored movements once, never in a closed month, and keeps a removed link removed", async () => {
    await pay();
    const debt = await loan();
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { autoTagExistingOnce } = await import("@/lib/debt-auto-tag");
    expect(await autoTagExistingOnce()).toBe(1);
    expect((await rows())[0].debtId).toBe(debt.id);
    await db.update(s.transactions).set({ debtId: null });
    expect(await autoTagExistingOnce()).toBe(0);

    await db.run((await import("drizzle-orm")).sql.raw("DELETE FROM app_settings WHERE key = 'debt_auto_tag_backfill'"));
    await db.insert(s.monthClosures).values({ month: "2026-12", periodFrom: "2026-12-01", periodTo: "2026-12-31" });
    expect(await autoTagExistingOnce()).toBe(0);
  });
});

describe("the shared rule", () => {
  const debt = { id: 1, instalmentType: "fixed" as const, startDate: "2026-12-07", startMonth: "2026-12", firstPaymentMonth: "2027-01", balanceDate: null };
  const tx = (date: string) => [{ debtId: 1, direction: "expense", date, amount: 1_000_000 }];

  it("counts an early payment in its instalment's month only", async () => {
    const { debtMonthPaid } = await import("@/lib/debt-month-paid");
    expect(debtMonthPaid(debt, [], tx("2026-12-18"), "2027-01-01", "2027-01-31")).toMatchObject({ source: "match" });
    expect(debtMonthPaid(debt, [], tx("2026-12-18"), "2026-12-01", "2026-12-31")).toBeNull();
    expect(debtMonthPaid(debt, [], tx("2026-12-17"), "2027-01-01", "2027-01-31")).toBeNull();
    expect(debtMonthPaid(debt, [], tx("2027-01-19"), "2027-01-01", "2027-01-31")).toMatchObject({ source: "match" });
    expect(debtMonthPaid(debt, [], tx("2027-01-19"), "2027-02-01", "2027-02-28")).toBeNull();
    // With January already paid, the same movement settles February.
    const janPaid = [...tx("2026-12-18"), ...tx("2027-01-19")];
    expect(debtMonthPaid(debt, [], janPaid, "2027-02-01", "2027-02-28")).toMatchObject({ source: "match" });
  });

  it("pays the oldest overdue instalment before the next one", async () => {
    const { debtMonthPaid } = await import("@/lib/debt-month-paid");
    const moved = [{ debtId: 1, direction: "expense", date: "2026-12-18", amount: 1_000_000 }];
    // January is paid early in December; the February payment is early for March, but
    // February is still unpaid, so it settles February.
    const txs = [...moved, { debtId: 1, direction: "expense", date: "2027-02-18", amount: 1_000_000 }];
    expect(debtMonthPaid(debt, [], txs, "2027-01-01", "2027-01-31")).toMatchObject({ source: "match" });
    expect(debtMonthPaid(debt, [], txs, "2027-02-01", "2027-02-28")).toMatchObject({ source: "match" });
    expect(debtMonthPaid(debt, [], txs, "2027-03-01", "2027-03-31")).toBeNull();
    // Each following payment settles the next instalment in order.
    const chain = [...txs, { debtId: 1, direction: "expense", date: "2027-03-18", amount: 1_000_000 }, { debtId: 1, direction: "expense", date: "2027-04-18", amount: 1_000_000 }];
    expect(debtMonthPaid(debt, [], chain, "2027-02-01", "2027-02-28")).toMatchObject({ source: "match" });
    expect(debtMonthPaid(debt, [], chain, "2027-03-01", "2027-03-31")).toMatchObject({ source: "match" });
    expect(debtMonthPaid(debt, [], chain, "2027-04-01", "2027-04-30")).toMatchObject({ source: "match" });
    expect(debtMonthPaid(debt, [], chain, "2027-05-01", "2027-05-31")).toBeNull();
  });
});
