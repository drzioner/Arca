// Fixed and variable amounts (lib/amount-mode.ts, lib/recurring-estimate.ts) against a
// throwaway database: what an unpaid month is estimated at, what a paid one counts, that
// the range matches the payment, and that a fixed item reads as it always did.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";
import { approx, defaultAmountMode, isValidRange, rangeMiddle, withConsistentAmount } from "@/lib/amount-mode";
import { billNotices } from "@/lib/notification-rules";
import { renderNotice } from "@/lib/notification-text";

vi.mock("@/lib/auth", () => ({ requireAuth: async () => null, getCurrentUser: async () => null }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next-intl/server", () => ({ getLocale: async () => "en", getTranslations: async () => (key: string) => key }));

// Tuesday 15 December 2026, financial months from the 1st.
vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 11, 15, 12));

beforeAll(() => migrateTestDb());
beforeEach(() => clearFixtures());
afterAll(() => removeTestDb());

const MONTH = "2026-12";
const send = (method: string, body: unknown) => new NextRequest("http://arca.test/api", { method, body: JSON.stringify(body) });

async function tables() {
  const { db } = await import("@/db");
  return { db, s: await import("@/db/schema") };
}

type NewItem = Partial<(typeof import("@/db/schema"))["recurringItems"]["$inferInsert"]>;

/** An energy bill due on the 21st, between 80 and 140. */
async function addBill(extra: NewItem = {}) {
  const { db, s } = await tables();
  const [row] = await db
    .insert(s.recurringItems)
    .values({
      name: "Energy", type: "bill", frequency: "monthly", dueDay: 21, startDate: "2026-01-21", matchPattern: "enel",
      amountMode: "variable", amount: 110, matchAmountMin: 80, matchAmountMax: 140, ...extra,
    })
    .returning();
  return row;
}

async function pay(date: string, amount: number, extra: { description?: string; recurringItemId?: number; correctedAmount?: number; direction?: string } = {}) {
  const { db, s } = await tables();
  await db.insert(s.transactions).values({ date, amount, direction: "expense", type: "variabel", description: "ENEL CODENSA", ...extra });
}

async function mark(recurringItemId: number, month: string, amount?: number) {
  const { POST } = await import("@/app/api/recurring/payments/route");
  return POST(send("POST", { recurringItemId, month, ...(amount != null ? { amount } : {}) }));
}

async function status(id: number, month = MONTH) {
  const { getBillStatuses } = await import("@/lib/bill-status");
  const rows = (await getBillStatuses(month)).filter((r) => r.item.id === id);
  expect(rows).toHaveLength(1);
  return rows[0];
}

describe("amount-mode", () => {
  it("defaults to variable for a bill only", () => {
    expect(defaultAmountMode("bill")).toBe("variable");
    for (const type of ["subscription", "income", "debt", "plan", "savings"]) expect(defaultAmountMode(type)).toBe("fixed");
  });

  it("knows a usable range, its middle and how an estimate reads", () => {
    expect(rangeMiddle(80, 140)).toBe(110);
    expect(isValidRange(80, 80)).toBe(true);
    expect(isValidRange(140, 80)).toBe(false);
    expect(isValidRange(80, null)).toBe(false);
    expect(approx("€110,00", true)).toBe("≈€110,00");
    expect(approx("€110,00", false)).toBe("€110,00");
  });

  it("leaves a write that isn't about the amount alone", () => {
    expect(withConsistentAmount({ active: false }, { amountMode: "variable" })).toEqual({ active: false });
    // A fixed item keeps its own amount next to a match range.
    const fixed = { amountMode: "fixed", amount: 100, matchAmountMin: 80, matchAmountMax: 140 };
    expect(withConsistentAmount(fixed)).toEqual(fixed);
  });
});

describe("the estimate of a variable bill", () => {
  it("is the middle of the range before the first payment", async () => {
    const bill = await addBill();
    expect(await status(bill.id)).toMatchObject({ amount: 110, estimated: true, paid: false });
  });

  it("is the last paid value once there is one, by transaction or by hand", async () => {
    const bill = await addBill();
    await pay("2026-10-21", 95.5);
    expect(await status(bill.id)).toMatchObject({ amount: 95.5, estimated: true });
    await pay("2026-11-23", 121.3);
    expect(await status(bill.id)).toMatchObject({ amount: 121.3, estimated: true });
    // A later month marked by hand is newer still.
    const { db, s } = await tables();
    await db.delete(s.transactions).where(eq(s.transactions.date, "2026-11-23"));
    expect((await mark(bill.id, "2026-11", 130.25)).status).toBe(201);
    expect(await status(bill.id)).toMatchObject({ amount: 130.25, estimated: true });
  });

  it("uses charges from before the item existed, and not another item's", async () => {
    const bill = await addBill({ startDate: "2026-12-21" });
    const other = await addBill({ name: "Office energy", matchPattern: "enel oficina" });
    await pay("2026-09-20", 99, { recurringItemId: bill.id });
    await pay("2026-11-20", 88, { description: "ENEL OFICINA", recurringItemId: other.id });
    // Linked to neither, and either could have paid it.
    await pay("2026-11-28", 131, { description: "ENEL OFICINA" });
    expect(await status(bill.id)).toMatchObject({ amount: 99, estimated: true });
    expect(await status(other.id)).toMatchObject({ amount: 88, estimated: true });
  });

  it("finds a payee with an accent, and ignores an extra charge next to a paid date", async () => {
    const bill = await addBill({ matchPattern: "energía peñalisa" });
    await pay("2026-11-21", 104, { description: "ENERGÍA PEÑALISA" });
    await pay("2026-11-25", 81, { description: "ENERGÍA PEÑALISA" });
    expect(await status(bill.id)).toMatchObject({ amount: 104, estimated: true });
  });
});

describe("a paid month of a variable bill", () => {
  it("counts what the matching transaction was, corrected amount included", async () => {
    const bill = await addBill();
    await pay("2026-11-21", 95);
    await pay("2026-12-14", 127.8);
    expect(await status(bill.id)).toMatchObject({ amount: 127.8, estimated: false, paid: true, paidSource: "match" });
    // The month before keeps its own amount.
    expect(await status(bill.id, "2026-11")).toMatchObject({ amount: 95, estimated: false, paid: true });
    // And the next one is estimated from the newest.
    expect(await status(bill.id, "2027-01")).toMatchObject({ amount: 127.8, estimated: true, paid: false });

    const { db, s } = await tables();
    await db.update(s.transactions).set({ correctedAmount: 120 }).where(eq(s.transactions.date, "2026-12-14"));
    expect(await status(bill.id)).toMatchObject({ amount: 120, estimated: false });
  });

  it("counts the amount typed when marked by hand, until the bank's own figure arrives", async () => {
    const bill = await addBill();
    expect((await mark(bill.id, MONTH)).status).toBe(400);
    expect((await mark(bill.id, MONTH, -5)).status).toBe(400);
    expect((await mark(bill.id, MONTH, 118)).status).toBe(201);
    expect(await status(bill.id)).toMatchObject({ amount: 118, estimated: false, paid: true, paidSource: "manual" });
    await pay("2026-12-15", 118.45);
    expect(await status(bill.id)).toMatchObject({ amount: 118.45, estimated: false, paidSource: "manual" });
  });

  it("is an estimate when an old mark holds no amount", async () => {
    const bill = await addBill();
    const { db, s } = await tables();
    await db.insert(s.billPayments).values({ recurringItemId: bill.id, month: MONTH });
    expect(await status(bill.id)).toMatchObject({ amount: 110, estimated: true, paid: true });
  });
});

describe("matching by the range", () => {
  it("takes a payment inside the range and no other", async () => {
    const bill = await addBill();
    await pay("2026-12-14", 79.5);
    await pay("2026-12-14", 141);
    expect(await status(bill.id)).toMatchObject({ paid: false, estimated: true, amount: 110 });
    await pay("2026-12-14", 140);
    expect(await status(bill.id)).toMatchObject({ paid: true, estimated: false, amount: 140 });
  });

  it("links transactions with the range the API stored", async () => {
    await pay("2026-12-14", 90);
    await pay("2026-12-13", 300);
    const { POST } = await import("@/app/api/recurring/route");
    const res = await POST(send("POST", { name: "Energy", type: "bill", frequency: "monthly", dueDay: 21, matchPattern: "enel", amountMode: "variable", amount: 1, matchAmount: 5, matchAmountMin: 80, matchAmountMax: 140 }));
    expect(res.status).toBe(201);
    const row = await res.json();
    expect(row).toMatchObject({ amountMode: "variable", amount: 110, matchAmount: null, matchAmountMin: 80, matchAmountMax: 140 });
    const { db, s } = await tables();
    const linked = await db.select().from(s.transactions).where(eq(s.transactions.recurringItemId, row.id));
    expect(linked.map((t) => t.amount)).toEqual([90]);
  });

  it("refuses a variable item without a proper range", async () => {
    const { POST, PATCH } = await import("@/app/api/recurring/route");
    const base = { name: "Energy", type: "bill", frequency: "monthly", amountMode: "variable" };
    expect((await POST(send("POST", { ...base, matchAmountMin: 80 }))).status).toBe(400);
    expect((await POST(send("POST", { ...base, matchAmountMin: 140, matchAmountMax: 80 }))).status).toBe(400);
    expect((await POST(send("POST", { ...base, type: "plan", matchAmountMin: 80, matchAmountMax: 140 }))).status).toBe(400);
    expect((await POST(send("POST", { ...base, amountMode: "sometimes", matchAmountMin: 80, matchAmountMax: 140 }))).status).toBe(400);
    const bill = await addBill();
    expect((await PATCH(send("PATCH", { id: bill.id, matchAmountMax: null }))).status).toBe(400);
    expect((await (await PATCH(send("PATCH", { id: bill.id, matchAmountMax: 200 }))).json()).amount).toBe(140);
    expect((await (await PATCH(send("PATCH", { id: bill.id, active: false }))).json())).toMatchObject({ paused: true, amount: 140 });
  });
});

describe("a fixed item", () => {
  it("reads as before, also with a match range and a payment of another amount", async () => {
    const bill = await addBill({ amountMode: "fixed", amount: 100 });
    expect(await status(bill.id)).toMatchObject({ amount: 100, estimated: false, paid: false });
    await pay("2026-12-14", 127.8);
    expect(await status(bill.id)).toMatchObject({ amount: 100, estimated: false, paid: true });
    // One tap still marks it, without an amount.
    expect((await mark(bill.id, "2026-11")).status).toBe(201);
    expect(await status(bill.id, "2026-11")).toMatchObject({ amount: 100, estimated: false, paid: true });
  });
});

describe("the figures built on it", () => {
  it("the cash flow forecast expects the estimate and says so", async () => {
    const bill = await addBill();
    await pay("2026-11-21", 95);
    const { getCashFlowForecast } = await import("@/lib/cash-flow-forecast");
    const events = async () => (await getCashFlowForecast()).events.filter((e) => e.recurringItemId === bill.id).map((e) => [e.date.slice(0, 7), e.amount, e.estimated]);
    expect(await events()).toEqual([["2026-12", -95, true], ["2027-01", -95, true], ["2027-02", -95, true]]);
    await pay("2026-12-14", 127.8);
    expect(await events()).toEqual([["2027-01", -127.8, true], ["2027-02", -127.8, true]]);
  });

  it("the month's plan counts the estimate, then the exact amount", async () => {
    const bill = await addBill();
    const { getMonthlyFreeToSpend } = await import("@/lib/monthly-free-to-spend");
    const config = { defaultStartDay: 1 };
    expect((await getMonthlyFreeToSpend(config)).recurring).toBe(110);
    await pay("2026-11-21", 95);
    expect((await getMonthlyFreeToSpend(config)).recurring).toBe(95);
    await mark(bill.id, MONTH, 132);
    expect((await getMonthlyFreeToSpend(config)).recurring).toBe(132);
  });

  it("the forecast plan keeps each paid month's own amount", async () => {
    const bill = await addBill();
    await pay("2026-11-21", 95);
    await pay("2026-12-14", 127.8);
    const { loadForecast } = await import("@/app/forecast/load-forecast");
    const { amountFor, isEstimateFor } = await import("@/app/forecast/plan-amounts");
    const item = (await loadForecast()).items.find((i) => i.kind === "recurring" && i.id === bill.id)!;
    const seen = ["2026-11", "2026-12", "2027-01"].map((m) => [amountFor(item, m), isEstimateFor(item, m)]);
    expect(seen).toEqual([[95, false], [127.8, false], [127.8, true]]);
  });

  it("a debt goes down by what was really paid", async () => {
    const { db, s } = await tables();
    const bill = await addBill({ type: "debt", name: "Card", matchPattern: "tarjeta" });
    const [debt] = await db.insert(s.debts).values({ name: "Card", startingBalance: 1000, minimumPayment: 110, startMonth: "2026-09", startDate: "2026-09-30", balanceDate: "2026-09-30" }).returning();
    await db.insert(s.debtRecurring).values({ debtId: debt.id, recurringItemId: bill.id });
    await pay("2026-09-01", 1, { description: "OTHER" });
    await pay("2026-10-21", 90, { description: "TARJETA" });
    await mark(bill.id, "2026-11", 101);
    const { getDebtRecurringLinks } = await import("@/lib/debt-recurring-paid");
    const paidFor = async () => (await getDebtRecurringLinks({ defaultStartDay: 1 })).paidFor(debt)!.total;
    expect(await paidFor()).toBe(191);
    await pay("2026-12-14", 125, { description: "TARJETA" });
    expect(await paidFor()).toBe(316);
  });

  it("a reminder says the amount is an estimate, in every language", () => {
    const input = { itemId: 1, name: "Energy", amount: 95, dueDate: "2026-12-17", paid: false, skipped: false };
    const body = (estimated: boolean, locale: string) => {
      const [notice] = billNotices("2026-12-15", [{ ...input, estimated }]);
      return renderNotice({ title: "notifications.kinds.billDueSoon.title", body: "notifications.kinds.billDueSoon.body", params: JSON.stringify(notice.params) }, locale).body;
    };
    expect(body(true, "en")).toContain("≈€95,00 (estimated)");
    expect(body(true, "es")).toContain("(estimado)");
    expect(body(true, "nl")).toContain("(geschat)");
    expect(body(false, "en")).not.toContain("≈");
  });

  it("an accepted suggestion with a range becomes a variable bill", async () => {
    const { db, s } = await tables();
    const base = { groupKey: "m1:expense", type: "bill", frequency: "monthly", matchPattern: "enel", amount: 105 };
    const [ranged, exact] = await db.insert(s.recurringSuggestions).values([
      { ...base, signature: "a", name: "Ranged", matchAmountMin: 80, matchAmountMax: 140 },
      { ...base, signature: "b", name: "Exact", matchAmount: 105 },
    ]).returning();
    const { acceptSuggestion } = await import("@/lib/recurring-suggestions");
    await acceptSuggestion(ranged.id);
    await acceptSuggestion(exact.id);
    const rows = await db.select().from(s.recurringItems);
    expect(Object.fromEntries(rows.map((r) => [r.name, r.amountMode]))).toEqual({ Ranged: "variable", Exact: "fixed" });
  });
});
