// A bill marked paid and recorded by hand, without a known account (two everyday
// accounts), and the bank telling about the same money later: by e-mail, by statement, or
// both. Every account, name and amount is made up.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";
import type { SavingsStatement } from "@/lib/savings-statement";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 5, 20, 12));

const SAVINGS = "00000000001";
const WALLET = "3000000001";
const GYM = 90000;
let savingsId = 0;
let gymId = 0;
let serial = 0;

async function alert(date: string, amount: number, name: string, account = SAVINGS) {
  const { importParsedRows } = await import("@/lib/import-rows");
  return importParsedRows([{ date, name, account, counterAccount: "", code: "", direction: "expense", amount, type: "", description: name, hash: `h${++serial}` }], { source: "bank", alert: true });
}

async function statement(rows: [date: string, name: string, amount: number][]) {
  const { importSavingsStatement } = await import("@/lib/savings-statement-import");
  const list = rows.map(([date, name, amount]) => ({ authNumber: null, date, name, amount: -amount, instalment: null, monthlyRate: null, annualRate: null, pendingBalance: null, kind: "movement" as const, notes: null }));
  const summary = { openingBalance: null, totalCredits: null, totalDebits: null, closingBalance: null };
  const parsed: SavingsStatement = { statementType: "savings", accountNumber: SAVINGS, from: "2026-06-01", to: "2026-06-30", summary, rows: list, warnings: [], reconciled: true };
  return importSavingsStatement(parsed, savingsId);
}

async function rows() {
  const { db } = await import("@/db");
  const { transactions } = await import("@/db/schema");
  return db.select().from(transactions).orderBy(transactions.id);
}

beforeAll(() => migrateTestDb());
afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});

beforeEach(async () => {
  await clearFixtures();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  savingsId = (await db.insert(s.banks).values({ accountNumber: SAVINGS, displayName: "Ahorros Bancolombia", cardType: "debitcard" }).returning())[0].id;
  await db.insert(s.banks).values({ accountNumber: WALLET, displayName: "Nequi", cardType: "debitcard" });
  gymId = (await db.insert(s.recurringItems).values({ name: "Gimnasio", type: "bill", amount: GYM, frequency: "monthly", dueDay: 18, startDate: "2026-01-18" }).returning())[0].id;
  await db.insert(s.billPayments).values({ recurringItemId: gymId, month: "2026-06" });
  const { recordBillPayment } = await import("@/lib/record-bill-payment");
  expect(await recordBillPayment(gymId, "2026-06")).not.toBeNull();
  expect(await rows()).toMatchObject([{ account: null, date: "2026-06-20", source: "manual" }]);
});

describe("a bill recorded without an account", () => {
  it.each([
    ["the same day under a text that says nothing", "2026-06-20", "COMERCIO EJEMPLO"],
    ["days before, under its own name", "2026-06-16", "GIMNASIO EJEMPLO SEDE 2"],
  ])("answers for the bank's e-mail of %s, and gets its account", async (_name, date, text) => {
    await alert(date, GYM, text);
    expect(await rows()).toMatchObject([{ account: SAVINGS, recurringItemId: gymId }]);
  });

  it.each([
    ["the same day under a text that says nothing", "2026-06-20", "COMERCIO EJEMPLO"],
    ["days before, under its own name", "2026-06-16", "GIMNASIO EJEMPLO SEDE 2"],
  ])("answers for the statement's row of %s, and gets its account", async (_name, date, text) => {
    expect(await statement([[date, text, GYM]])).toMatchObject({ imported: 0 });
    expect(await rows()).toMatchObject([{ account: SAVINGS, recurringItemId: gymId, amount: GYM }]);
    // Again, and by e-mail: still the same money.
    expect(await statement([[date, text, GYM]])).toMatchObject({ imported: 0 });
    await alert(date, GYM, text);
    expect(await rows()).toHaveLength(1);
  });

  it("the alert's fingerprint is looked up by index", async () => {
    const { db } = await import("@/db");
    const plan = (db as unknown as { $client: import("better-sqlite3").Database }).$client.prepare("EXPLAIN QUERY PLAN SELECT id FROM transactions WHERE alert_fingerprint = 'x'").all() as { detail: string }[];
    expect(plan[0].detail).toContain("idx_transactions_alert");
  });

  it("answers once: the second equal payment is its own row", async () => {
    await alert("2026-06-20", GYM, "COMERCIO EJEMPLO");
    await alert("2026-06-20", GYM, "COMERCIO EJEMPLO");
    expect(await rows()).toHaveLength(2);
    await statement([["2026-06-20", "COMERCIO EJEMPLO", GYM], ["2026-06-20", "COMERCIO EJEMPLO", GYM], ["2026-06-20", "COMERCIO EJEMPLO", GYM]]);
    expect(await rows()).toHaveLength(3);
  });

  it("never answers for a transfer between own accounts, another bill, another amount or another week", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    await db.insert(s.recurringItems).values({ name: "Internet", type: "bill", amount: GYM, frequency: "monthly", dueDay: 20, matchPattern: "INTERNET EJEMPLO" });
    await alert("2026-06-20", GYM, "TRANSFERENCIA A NEQUI");
    await alert("2026-06-20", GYM, "INTERNET EJEMPLO");
    await alert("2026-06-20", GYM + 1, "COMERCIO EJEMPLO");
    await alert("2026-06-12", GYM, "COMERCIO EJEMPLO");
    expect(await rows()).toHaveLength(5);
    await statement([["2026-06-21", "TRANSFERENCIA A NEQUI", GYM], ["2026-06-21", "INTERNET EJEMPLO", GYM]]);
    const stored = await rows();
    expect(stored[0]).toMatchObject({ account: null });
  });

  it("the review lists the row as recorded, not as missing from the statement", async () => {
    const { buildSavingsStatementPreview } = await import("@/lib/statement-preview");
    const row = { authNumber: null, date: "2026-06-19", name: "COMERCIO EJEMPLO", amount: -GYM, instalment: null, monthlyRate: null, annualRate: null, pendingBalance: null, kind: "movement" as const, notes: null };
    const base = { statementType: "savings" as const, accountNumber: SAVINGS, from: "2026-06-01", to: "2026-06-30", summary: { openingBalance: null, totalCredits: null, totalDebits: null, closingBalance: null }, warnings: [], reconciled: true };
    expect(await buildSavingsStatementPreview({ ...base, rows: [row] }, savingsId)).toMatchObject({ newCount: 0, matchedCount: 1, rows: [{ matchedDate: "2026-06-20" }], otherRecorded: [] });
    expect(await buildSavingsStatementPreview({ ...base, rows: [{ ...row, amount: -1 }] }, savingsId)).toMatchObject({ newCount: 1, otherRecorded: [] });
  });
});
