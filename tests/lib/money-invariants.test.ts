// What must hold for any month (docs/money-semantics.md): money that only changes places
// or is borrowed never moves income or spent, one leg at a time and in any order; the same
// money told twice counts once; and no screen adds up movements by a rule of its own.
// Every account, name and amount is made up.
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";
import type { ParsedRow } from "@/lib/bank-parsers";
import type { MoneyChoice } from "@/lib/money-choices";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 5, 30, 12));

const FM = { defaultStartDay: 1, overrides: {}, weekendRollback: false };
const JUNE = { from: "2026-06-01", to: "2026-06-30" };
const SAVINGS = "00000000001";
const CARD = "TC0000004242";
const WALLET = "3000000001";
let cardId = 0;
let serial = 0;

type Move = [account: string, date: string, direction: "income" | "expense", amount: number, text: string];

/** One movement, as an alert (or a statement row with `alert: false`). */
async function arrive([account, date, direction, amount, text]: Move, alert = true) {
  const { importParsedRows } = await import("@/lib/import-rows");
  const row: ParsedRow = { date, name: text, account, counterAccount: "", code: "", direction, amount, type: "", description: text, hash: `h${++serial}` };
  return importParsedRows([row], alert ? { source: "bank", alert: true } : { source: "csv_import" });
}

/** Income, spent, commitments and saved on every screen; fails when two disagree. */
async function month() {
  const { getMoneyTotals } = await import("@/lib/money-flow");
  const { getHomeData } = await import("@/app/_home/load-home");
  const { getOverviewData } = await import("@/app/reports/load-overview");
  const { loadTrends } = await import("@/app/trends/load-trends");
  const { getBudgetData } = await import("@/lib/budget-data");
  const { getBudgetOverview } = await import("@/lib/budget-overview");
  const { getMonthTotals } = await import("@/lib/financial-health-data");
  const totals = await getMoneyTotals(JUNE);
  const home = await getHomeData(JUNE.from, JUNE.to, FM);
  const overview = await getOverviewData(JUNE.from, JUNE.to, FM);
  const trends = (await loadTrends({ range: { kind: "months", count: 3 }, financialMonth: FM })).flows.find((f) => f.month === "2026-06");
  const { income, byBudgetType } = await getBudgetData("2026-06", FM);
  const [health] = await getMonthTotals(["2026-06"], FM);
  const { spent, saved, commitments } = totals;
  const expected = { income: totals.income, spent, saved, commitments };
  expect(spent).toBe(totals.needs + totals.commitments + totals.wants);
  expect({ income: home.income, spent: home.spent, saved: home.saved, commitments: home.commitments }).toEqual(expected);
  expect({ income: overview.income, spent: overview.expense, saved: overview.saved, commitments: overview.commitments }).toEqual(expected);
  expect({ income: trends?.income, spent: trends?.expense, saved: trends?.saved, commitments: trends?.commitments }).toEqual(expected);
  expect({ income, spent: byBudgetType.nodig + byBudgetType.schulden + byBudgetType.willen, saved: byBudgetType.sparen, commitments: byBudgetType.schulden }).toEqual(expected);
  expect({ income: health.income, spent: health.expenses }).toEqual({ income: totals.income, spent });
  expect((await getBudgetOverview(FM)).totalSpent).toBe(spent);
  return { ...expected, unresolved: totals.unresolved };
}

async function stored() {
  const { db } = await import("@/db");
  const { transactions } = await import("@/db/schema");
  return db.select().from(transactions).orderBy(transactions.id);
}

beforeAll(async () => {
  migrateTestDb();
});
afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});

beforeEach(async () => {
  await clearFixtures();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  await db.insert(s.banks).values([
    { accountNumber: SAVINGS, displayName: "Ahorros Bancolombia", cardType: "debitcard" },
    { accountNumber: WALLET, displayName: "Nequi", cardType: "debitcard" },
  ]);
  cardId = (await db.insert(s.banks).values({ accountNumber: CARD, displayName: "Tarjeta Bancolombia", cardType: "creditcard" }).returning())[0].id;
  const [salary, food] = await db.insert(s.categories).values([{ name: "Salario", group: "income" }, { name: "Mercado", group: "", budgetType: "nodig" }]).returning();
  await db.insert(s.categories).values({ name: "Préstamos", group: "", budgetType: "schulden", configKey: "Loans" });
  await db.insert(s.categoryRules).values([{ categoryId: salary.id, namePattern: "NOMINA" }, { categoryId: food.id, namePattern: "SUPERMERCADO" }]);
  await arrive([SAVINGS, "2026-06-01", "income", 4_000_000, "PAGO NOMINA EJEMPLO"]);
  await arrive([CARD, "2026-06-03", "expense", 350_000, "SUPERMERCADO EJEMPLO"]);
});

const NEUTRAL: [string, Move[]][] = [
  ["a transfer between own accounts", [[SAVINGS, "2026-06-10", "expense", 200_000, "TRANSFERENCIA A NEQUI"], [WALLET, "2026-06-10", "income", 200_000, "RECARGA DESDE BANCOLOMBIA"]]],
  ["a card payment", [[SAVINGS, "2026-06-10", "expense", 350_000, "PAGO TARJETA CREDITO VISA"], [CARD, "2026-06-11", "income", 350_000, "ABONO SUCURSAL VIRTUAL"]]],
  ["a cash advance", [[CARD, "2026-06-10", "expense", 900_000, "AVANCE SUCURSAL VIRTUAL"], [SAVINGS, "2026-06-10", "income", 900_000, "ABONO SUCURSAL VIRTUAL"]]],
  ["a loan paid out", [[SAVINGS, "2026-06-10", "income", 5_000_000, "DESEMBOLSO CREDITO LIBRE INVERSION"]]],
];

describe("money that changes places or is borrowed", () => {
  it.each(NEUTRAL)("%s never changes income, spent, saved or commitments, after any leg, in any order", async (_name, legs) => {
    const { db } = await import("@/db");
    const { transactions } = await import("@/db/schema");
    const { inArray } = await import("drizzle-orm");
    const before = await month();
    for (const order of [legs, [...legs].reverse()]) {
      const known = new Set((await stored()).map((r) => r.id));
      for (const leg of order) {
        await arrive(leg);
        const { unresolved, ...after } = await month();
        // Until its other leg names it, "ABONO SUCURSAL VIRTUAL" on savings waits: shown, not counted.
        expect(after).toEqual({ income: before.income, spent: before.spent, saved: before.saved, commitments: before.commitments });
        expect([0, leg[3]]).toContain(unresolved);
      }
      expect(await month()).toEqual(before);
      const added = (await stored()).map((r) => r.id).filter((id) => !known.has(id));
      await db.delete(transactions).where(inArray(transactions.id, added));
    }
  });

  it.each([
    ["income", "own_account"],
    ["income", "credit_card_payment"],
    ["income", "loan_received"],
    ["expense", "own_account"],
    ["expense", "credit_card_payment"],
  ] as ["income" | "expense", MoneyChoice][])("money %s the owner calls %s leaves every figure as it was", async (direction, choice) => {
    const before = await month();
    await arrive([SAVINGS, "2026-06-10", direction, 700_000, "MOVIMIENTO SIN EXPLICAR"]);
    const { resolveMovement } = await import("@/lib/resolve-movement");
    expect(await resolveMovement({ id: (await stored()).at(-1)!.id, choice })).toEqual({});
    expect(await month()).toEqual(before);
  });

  it("unexplained money in is shown apart, never as income", async () => {
    const before = await month();
    await arrive([SAVINGS, "2026-06-10", "income", 700_000, "ABONO EN CHEQUE"]);
    await arrive([SAVINGS, "2026-06-11", "income", 50_000, "TRANSFERENCIA DE PERSONA EJEMPLO"]);
    expect(await month()).toEqual({ ...before, unresolved: 750_000 });
  });

  it("paying a debt back is spent once, all of it under commitments", async () => {
    const before = await month();
    await arrive([SAVINGS, "2026-06-10", "expense", 300_000, "TRANSFERENCIA A PERSONA EJEMPLO"]);
    const { resolveMovement } = await import("@/lib/resolve-movement");
    await resolveMovement({ id: (await stored()).at(-1)!.id, choice: "debt_repayment" });
    expect(await month()).toEqual({ ...before, spent: before.spent + 300_000, commitments: before.commitments + 300_000 });
  });

  it("borrowed money counts when it is spent, once", async () => {
    const before = await month();
    for (const leg of NEUTRAL[2][1]) await arrive(leg);
    await arrive([SAVINGS, "2026-06-12", "expense", 900_000, "SUPERMERCADO CON EL AVANCE"]);
    expect(await month()).toEqual({ ...before, spent: before.spent + 900_000 });
  });
});

describe("the same money by e-mail and by statement", () => {
  const statement = fs.readFileSync("tests/fixtures/bancolombia-statement.txt", "utf8").replaceAll("/12/2026", "/06/2026");

  it("counts once, whichever comes first", async () => {
    const { importCardStatement } = await import("@/lib/card-statement-import");
    const { parseCardStatement } = await import("@/lib/card-statement");
    const { db } = await import("@/db");
    const { transactions } = await import("@/db/schema");
    const rows = parseCardStatement(statement)!.rows.filter((r) => r.kind !== "interest");
    const byMail = async () => {
      for (const r of rows) await arrive([CARD, r.date, r.amount < 0 ? "expense" : "income", Math.abs(r.amount), r.name]);
    };

    await db.delete(transactions);
    await byMail();
    await importCardStatement(statement, cardId);
    const mailFirst = { figures: await month(), rows: (await stored()).length };

    await db.delete(transactions);
    await importCardStatement(statement, cardId);
    const alone = { figures: await month(), rows: (await stored()).length };
    await byMail();
    const statementFirst = { figures: await month(), rows: (await stored()).length };

    expect(mailFirst).toEqual(alone);
    expect(statementFirst).toEqual(alone);
    expect(alone.figures.income).toBe(0);
  });
});

describe("one source", () => {
  it("only lib/money-flow.ts decides what counts in a total", () => {
    // These read the same expressions for something else than a total of income or spent:
    // the rule itself, one category's or merchant's own list.
    const allowed = [
      "src/lib/money-flow.ts",
      "src/lib/category-detail.ts",
      "src/lib/merchant-detail.ts",
    ];
    const files = fs.readdirSync("src", { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f)).map((f) => path.posix.join("src", f.split(path.sep).join("/")));
    const users = files.filter((f) => /import \{[^}]*(outOfReportsExpr|savedTransferExpr|countsInReportsCondition)[^}]*\}/.test(fs.readFileSync(f, "utf8")));
    expect(users.filter((f) => !allowed.includes(f)), "load the movements with loadMovements (src/lib/money-flow.ts) instead").toEqual([]);
  });
});
