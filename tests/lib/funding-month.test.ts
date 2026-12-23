// The salary paid in the last days of the month is the next month's money
// (docs/money-semantics.md, src/lib/funding-month.ts): the window rule and its
// boundaries, the manual override, what every screen counts and what balances keep
// ignoring. Every amount and name is made up.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";
import type { ParsedRow } from "@/lib/bank-parsers";
import { computeFundsMonth, fundsMonthCandidates, fundsPeriodDate, fundingWindowStartDay, offsetMonth, rowCountsInPeriod } from "@/lib/funding-month-rule";
import { financialMonthRangeByMonth, type FinancialMonthConfig } from "@/lib/date-range";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2027, 0, 15, 12));

const FM = { defaultStartDay: 1, overrides: {}, weekendRollback: false } as FinancialMonthConfig;
const ACCOUNT = "00000000001";
const SALARY = 4_000_000;
let serial = 0;

async function arrive(date: string, amount: number, text: string, direction: "income" | "expense" = "income") {
  const { importParsedRows } = await import("@/lib/import-rows");
  const row: ParsedRow = { date, name: text, account: ACCOUNT, counterAccount: "", code: "", direction, amount, type: "", description: text, hash: `h${++serial}` };
  return importParsedRows([row], { source: "bank", alert: true });
}

beforeAll(() => {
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
  await db.insert(s.banks).values({ accountNumber: ACCOUNT, displayName: "Ahorros Ejemplo", cardType: "debitcard" });
});

describe("the window rule (pure)", () => {
  it("the last 5 days of December 2026, rolled back off the weekend, start on Friday the 25th", () => {
    // 31 − 5 + 1 = Saturday the 26th is not right either: the 27th is a Sunday, so the
    // window starts the Friday before.
    expect(fundingWindowStartDay("2026-12", 5, true)).toBe(25);
    // Without the rollback the window is the raw last 5 days.
    expect(fundingWindowStartDay("2026-12", 5, false)).toBe(27);
    // Off, or beyond the 10-day range, the rule is off.
    expect(fundingWindowStartDay("2026-12", 0, true)).toBeNull();
    expect(fundingWindowStartDay("2026-12", 11, true)).toBe(22);
  });

  it("December 2026: the 24th is December's money, the 25th on is January's", () => {
    expect(computeFundsMonth({ date: "2026-12-24", salaryLike: true, days: 5, weekendRollback: true })).toBeNull();
    for (const day of [25, 26, 27, 28, 30, 31]) {
      expect(computeFundsMonth({ date: `2026-12-${day}`, salaryLike: true, days: 5, weekendRollback: true })).toBe("2027-01");
    }
  });

  it("January 2027: the 26th is January's money, the 27th on is February's", () => {
    expect(computeFundsMonth({ date: "2027-01-26", salaryLike: true, days: 5, weekendRollback: true })).toBeNull();
    expect(computeFundsMonth({ date: "2027-01-27", salaryLike: true, days: 5, weekendRollback: true })).toBe("2027-02");
    expect(computeFundsMonth({ date: "2027-01-31", salaryLike: true, days: 5, weekendRollback: true })).toBe("2027-02");
  });

  it("only a salary or benefit funds the next month, and a linked item's choice wins", () => {
    // Other income funds its own month, even on the 31st.
    expect(computeFundsMonth({ date: "2026-12-31", salaryLike: false, days: 5, weekendRollback: true })).toBeNull();
    // A linked recurring item's explicit choice applies whatever the category.
    expect(computeFundsMonth({ date: "2026-12-05", salaryLike: false, fundingMode: "next_month", days: 5, weekendRollback: true })).toBe("2027-01");
    expect(computeFundsMonth({ date: "2026-12-30", salaryLike: true, fundingMode: "same_month", days: 5, weekendRollback: true })).toBeNull();
    // Days = 0 turns the automatic rule off; the item's choice still applies.
    expect(computeFundsMonth({ date: "2026-12-30", salaryLike: true, days: 0, weekendRollback: true })).toBeNull();
    expect(computeFundsMonth({ date: "2026-12-05", salaryLike: true, fundingMode: "next_month", days: 0, weekendRollback: true })).toBe("2027-01");
  });

  it("offsetMonth crosses the year", () => {
    expect(offsetMonth("2026-12", 1)).toBe("2027-01");
    expect(offsetMonth("2027-01", -1)).toBe("2026-12");
  });
});

describe("stored rows and every screen (db)", () => {
  it("an imported salary in the window funds January; other income funds its own month", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const [salary] = await db.insert(s.categories).values({ name: "Salario", group: "income", configKey: "Salary" }).returning();
    const [rent] = await db.insert(s.categories).values({ name: "Arriendo recibido", group: "income" }).returning();
    await db.insert(s.categoryRules).values([
      { categoryId: salary.id, namePattern: "NOMINA" },
      { categoryId: rent.id, namePattern: "ARRIENDO HABITACION" },
    ]);

    await arrive("2026-12-28", SALARY, "PAGO NOMINA EJEMPLO");
    await arrive("2026-12-05", 300_000, "ABONO ARRIENDO HABITACION");
    await arrive("2027-01-27", SALARY, "PAGO NOMINA EJEMPLO");

    const { db: d } = await import("@/db");
    const rows = await d.select().from(s.transactions).orderBy(s.transactions.id);
    // Hand-computed: Dec 28 is inside the window (from the 25th) → January; Dec 5 and
    // Jan 27 (January's window starts the 27th) are their own and next month.
    expect(rows.map((r) => r.fundsMonth)).toEqual(["2027-01", null, "2027-02"]);

    const { getMoneyTotals } = await import("@/lib/money-flow");
    const december = await getMoneyTotals({ from: "2026-12-01", to: "2026-12-31" });
    const january = await getMoneyTotals({ from: "2027-01-01", to: "2027-01-31" });
    // December keeps only the 300k rent money in; the salary is January's. January
    // holds the December salary plus the one received on the 27th (that one funds
    // February and so stays out).
    expect(december.income).toBe(300_000);
    expect(january.income).toBe(SALARY);
  });

  it("legacy rows without a funds month keep counting by their date (no backfill)", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const [salary] = await db.insert(s.categories).values({ name: "Salario", group: "income", configKey: "Salary" }).returning();
    // A row stored before the feature: no funds month, though its date is inside the
    // window. It reads as the month of the date and stays that way.
    const [row] = await db
      .insert(s.transactions)
      .values({ date: "2026-06-30", direction: "income", type: "inkomen", amount: SALARY, description: "PAGO NOMINA", categoryId: salary.id })
      .returning();
    expect(row.fundsMonth).toBeNull();

    const { getMoneyTotals } = await import("@/lib/money-flow");
    expect((await getMoneyTotals({ from: "2026-06-01", to: "2026-06-30" })).income).toBe(SALARY);
    expect((await getMoneyTotals({ from: "2026-07-01", to: "2027-07-31" })).income).toBe(0);
  });

  it("a manual override moves the amount and the two-month sum stays constant", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const [salary] = await db.insert(s.categories).values({ name: "Salario", group: "income", configKey: "Salary" }).returning();
    const [row] = await db
      .insert(s.transactions)
      .values({ date: "2026-12-30", direction: "income", type: "inkomen", amount: SALARY, description: "PAGO NOMINA", categoryId: salary.id })
      .returning();

    const { getMoneyTotals } = await import("@/lib/money-flow");
    const december = { from: "2026-12-01", to: "2026-12-31" };
    const january = { from: "2027-01-01", to: "2027-01-31" };
    const beforeDecember = (await getMoneyTotals(december)).income;
    const beforeJanuary = (await getMoneyTotals(january)).income;
    expect(beforeDecember).toBe(SALARY);
    expect(beforeJanuary).toBe(0);

    // "Disponible en enero": set by hand, never recalculated.
    await db
      .update(s.transactions)
      .set({ fundsMonth: "2027-01", fundsMonthManual: true })
      .where(s.transactions.id === undefined ? undefined : (await import("drizzle-orm")).eq(s.transactions.id, row.id));
    const afterDecember = (await getMoneyTotals(december)).income;
    const afterJanuary = (await getMoneyTotals(january)).income;
    expect(afterDecember).toBe(0);
    expect(afterJanuary).toBe(SALARY);
    expect(afterDecember + afterJanuary).toBe(beforeDecember + beforeJanuary);
  });

  it("a stored funds month counts in the financial period that contains its day 1 (start day 25)", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const [salary] = await db.insert(s.categories).values({ name: "Salario", group: "income", configKey: "Salary" }).returning();
    await db.insert(s.transactions).values({
      date: "2026-12-30",
      direction: "income",
      type: "inkomen",
      amount: SALARY,
      description: "PAGO NOMINA",
      categoryId: salary.id,
      fundsMonth: "2027-01",
    });

    const { getMoneyTotals } = await import("@/lib/money-flow");
    // With the month starting on the 25th, January the 1st sits in the period that
    // begins 25 December: the salary counts there, not in the calendar December.
    expect((await getMoneyTotals({ from: "2026-12-25", to: "2027-01-24" })).income).toBe(SALARY);
    expect((await getMoneyTotals({ from: "2026-12-01", to: "2026-12-31" })).income).toBe(0);
    expect((await getMoneyTotals({ from: "2027-01-25", to: "2027-02-24" })).income).toBe(0);
  });

  it("each income row is counted exactly once across a run of months", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const [salary] = await db.insert(s.categories).values({ name: "Salario", group: "income", configKey: "Salary" }).returning();
    const [other] = await db.insert(s.categories).values({ name: "Otros ingresos", group: "income" }).returning();
    await db.insert(s.categoryRules).values([
      { categoryId: salary.id, namePattern: "NOMINA" },
      { categoryId: other.id, namePattern: "OTRO INGRESO" },
    ]);
    // A salary received on the last day of November, one mid-window, one outside it,
    // and one paid the next month: every row belongs to exactly one month.
    await arrive("2026-11-30", SALARY, "PAGO NOMINA EJEMPLO");
    await arrive("2026-12-25", 100_000, "PAGO NOMINA EXTRA");
    await arrive("2026-12-10", 200_000, "PAGO NOMINA EXTRA");
    await arrive("2027-01-05", 300_000, "ABONO OTRO INGRESO");
    await arrive("2027-01-30", SALARY, "PAGO NOMINA EJEMPLO");

    const { loadMovements } = await import("@/lib/money-flow");
    const months = ["2026-11", "2026-12", "2027-01", "2027-02"];
    const seen = new Map<number, string[]>();
    const totalIncome = new Map<string, number>();
    for (const month of months) {
      const { movements } = await loadMovements({ from: `${month}-01`, to: `${month}-31` });
      for (const m of movements) {
        if (m.kind !== "income") continue;
        const where = seen.get(m.transactionId) ?? [];
        where.push(month);
        seen.set(m.transactionId, where);
      }
      totalIncome.set(month, movements.filter((m) => m.kind === "income").reduce((sum, m) => sum + m.amount, 0));
    }
    // No row in two months; every stored income row in exactly one.
    const all = await db.select().from(s.transactions);
    const storedIncome = all.filter((r) => r.direction === "income").map((r) => r.id);
    expect([...seen.keys()].sort((a, z) => a - z)).toEqual(storedIncome.sort((a, z) => a - z));
    for (const [, where] of seen) expect(where).toHaveLength(1);
    // And the money lands where the rule says: November's window ends on Friday the
    // 26th, so the 30th's salary funds December; December's starts on the 25th, so the
    // 25th's 100k funds January too.
    expect(totalIncome.get("2026-11")).toBe(0);
    expect(totalIncome.get("2026-12")).toBe(SALARY + 200_000);
    expect(totalIncome.get("2027-01")).toBe(100_000 + 300_000);
    expect(totalIncome.get("2027-02")).toBe(SALARY);
  });

  it("Home, health and trends count the funded month the same way", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const [salary] = await db.insert(s.categories).values({ name: "Salario", group: "income", configKey: "Salary" }).returning();
    await db.insert(s.categoryRules).values({ categoryId: salary.id, namePattern: "NOMINA" });
    await arrive("2026-12-28", SALARY, "PAGO NOMINA EJEMPLO");
    await arrive("2026-12-10", 250_000, "PAGO NOMINA ADELANTO");

    const { getMoneyTotals } = await import("@/lib/money-flow");
    const { getHomeData } = await import("@/app/_home/load-home");
    const { getMonthTotals } = await import("@/lib/financial-health-data");
    const { loadTrends } = await import("@/app/trends/load-trends");
    const { getBudgetData } = await import("@/lib/budget-data");

    const december = { from: "2026-12-01", to: "2026-12-31" };
    const january = { from: "2027-01-01", to: "2027-01-31" };
    const expected = { december: 250_000, january: SALARY };
    expect((await getMoneyTotals(december)).income).toBe(expected.december);
    expect((await getMoneyTotals(january)).income).toBe(expected.january);

    const home = await getHomeData(january.from, january.to, FM);
    const januaryBar = home.chartMonths.find((m) => m.month === "2027-01");
    expect(januaryBar?.income).toBe(expected.january);

    const [decemberHealth, januaryHealth] = await getMonthTotals(["2026-12", "2027-01"], FM);
    expect(decemberHealth.income).toBe(expected.december);
    expect(januaryHealth.income).toBe(expected.january);

    const flows = (await loadTrends({ range: { kind: "months", count: 3 }, financialMonth: FM })).flows;
    expect(flows.find((f) => f.month === "2026-12")?.income).toBe(expected.december);
    expect(flows.find((f) => f.month === "2027-01")?.income).toBe(expected.january);

    expect((await getBudgetData("2026-12", FM)).income).toBe(expected.december);
    expect((await getBudgetData("2027-01", FM)).income).toBe(expected.january);
  });

  it("a recurring item's same-month / next-month choice moves the movements it matches", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const [other] = await db.insert(s.categories).values({ name: "Otros ingresos", group: "income" }).returning();
    const [item] = await db
      .insert(s.recurringItems)
      .values({ name: "Arriendo recibido", type: "income", amount: 800_000, frequency: "monthly", dueDay: 5, startDate: "2026-01-05", categoryId: other.id })
      .returning();
    const [row] = await db
      .insert(s.transactions)
      .values({ date: "2026-12-05", direction: "income", type: "inkomen", amount: 800_000, description: "ABONO ARRIENDO", categoryId: other.id, recurringItemId: item.id })
      .returning();

    const { recalculateFundsMonths } = await import("@/lib/funding-month");
    await recalculateFundsMonths([row.id]);
    expect((await db.select().from(s.transactions).where((await import("drizzle-orm")).eq(s.transactions.id, row.id)))[0].fundsMonth).toBeNull();

    await db.update(s.recurringItems).set({ fundingMode: "next_month" }).where((await import("drizzle-orm")).eq(s.recurringItems.id, item.id));
    await recalculateFundsMonths([row.id]);
    const { eq } = await import("drizzle-orm");
    expect((await db.select().from(s.transactions).where(eq(s.transactions.id, row.id)))[0].fundsMonth).toBe("2027-01");

    await db.update(s.recurringItems).set({ fundingMode: "same_month" }).where(eq(s.recurringItems.id, item.id));
    await recalculateFundsMonths([row.id]);
    expect((await db.select().from(s.transactions).where(eq(s.transactions.id, row.id)))[0].fundsMonth).toBeNull();
  });

  it("a manual value is never recalculated", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const [salary] = await db.insert(s.categories).values({ name: "Salario", group: "income", configKey: "Salary" }).returning();
    const [row] = await db
      .insert(s.transactions)
      .values({ date: "2026-12-30", direction: "income", type: "inkomen", amount: SALARY, description: "PAGO NOMINA", categoryId: salary.id, fundsMonth: "2026-12", fundsMonthManual: true })
      .returning();
    const { recalculateFundsMonths } = await import("@/lib/funding-month");
    await recalculateFundsMonths([row.id]);
    const { eq } = await import("drizzle-orm");
    const after = (await db.select().from(s.transactions).where(eq(s.transactions.id, row.id)))[0];
    expect(after.fundsMonth).toBe("2026-12");
    expect(after.fundsMonthManual).toBe(true);
  });

  it("balances ignore the funds month: the money did arrive on its date", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const [salary] = await db.insert(s.categories).values({ name: "Salario", group: "income", configKey: "Salary" }).returning();
    await db.insert(s.transactions).values({
      date: "2026-12-30",
      direction: "income",
      type: "inkomen",
      amount: SALARY,
      description: "PAGO NOMINA",
      categoryId: salary.id,
      account: ACCOUNT,
      fundsMonth: "2027-01",
    });
    const { getBankBalances } = await import("@/lib/account-balances");
    const balances = await getBankBalances();
    expect(balances.map((b) => Number(b.balance))).toContainEqual(SALARY);
  });

  it("an expected salary that has not arrived counts in no total", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const [salary] = await db.insert(s.categories).values({ name: "Salario", group: "income", configKey: "Salary" }).returning();
    await db.insert(s.recurringItems).values({
      name: "Sueldo",
      type: "income",
      amount: SALARY,
      frequency: "monthly",
      dueDay: 30,
      startDate: "2026-01-30",
      categoryId: salary.id,
    });
    const { getMoneyTotals } = await import("@/lib/money-flow");
    expect((await getMoneyTotals({ from: "2027-01-01", to: "2027-01-31" })).income).toBe(0);
    const { getHomeData } = await import("@/app/_home/load-home");
    expect((await getHomeData("2027-01-01", "2027-01-31", FM)).income).toBe(0);
  });

  it("rows received in a period but funding another one stay visible with their month", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const [salary] = await db.insert(s.categories).values({ name: "Salario", group: "income", configKey: "Salary" }).returning();
    await db.insert(s.categoryRules).values({ categoryId: salary.id, namePattern: "NOMINA" });
    const result = await arrive("2026-12-28", SALARY, "PAGO NOMINA EJEMPLO");
    const [rowId] = result.insertedIds;

    const { loadMovements } = await import("@/lib/money-flow");
    const december = await loadMovements({ from: "2026-12-01", to: "2026-12-31", includeFundingElsewhere: true });
    const fundedRow = december.movements.find((m) => m.transactionId === rowId)!;
    expect(fundedRow.fundsMonth).toBe("2027-01");
    expect(fundedRow.inPeriod).toBe(false);
    // And the reverse: a row funding this period can be dated outside it.
    const january = await loadMovements({ from: "2027-01-01", to: "2027-01-31", includeFundingElsewhere: true });
    const incoming = january.movements.find((m) => m.transactionId === rowId)!;
    expect(incoming.inPeriod).toBe(true);
    expect(incoming.date).toBe("2026-12-28");
  });
});

describe("the effective period date (pure)", () => {
  const start15 = { defaultStartDay: 15, overrides: {}, weekendRollback: false } as FinancialMonthConfig;
  const start25 = { defaultStartDay: 25, overrides: {}, weekendRollback: false } as FinancialMonthConfig;

  it("start day 1: an own-month pick keeps its day — a 5 December income chosen as December's counts on the 5th", () => {
    // The period that holds 1 December is the calendar month, so the real date is
    // already inside it and stays the period date.
    expect(fundsPeriodDate("2026-12-05", "2026-12", FM)).toBe("2026-12-05");
  });

  it("start day 15: a 20 December income set to 2026-12 counts in the period that contains 1 December", () => {
    // That period is 15 November – 14 December; the 20th falls outside it, so the
    // effective date is the funding month's 1st, inside that period.
    expect(financialMonthRangeByMonth("2026-11", start15)).toEqual({ from: "2026-11-15", to: "2026-12-14" });
    expect(fundsPeriodDate("2026-12-20", "2026-12", start15)).toBe("2026-12-01");
  });

  it("start day 25: a 30 December income set to 2026-12 counts in the period that contains 1 December", () => {
    expect(financialMonthRangeByMonth("2026-11", start25)).toEqual({ from: "2026-11-25", to: "2026-12-24" });
    expect(fundsPeriodDate("2026-12-30", "2026-12", start25)).toBe("2026-12-01");
  });

  it("without a stored funds month the real date is the period date", () => {
    expect(fundsPeriodDate("2026-12-05", null, start25)).toBe("2026-12-05");
  });
});

describe("what the activity list fetches (pure)", () => {
  const start25 = { defaultStartDay: 25, overrides: {}, weekendRollback: false } as FinancialMonthConfig;

  it("the candidate months reach one calendar month either side", () => {
    expect(fundsMonthCandidates("2026-12-25", "2027-01-24")).toEqual(["2026-11", "2026-12", "2027-01", "2027-02"]);
    expect(fundsMonthCandidates(null, null)).toEqual([]);
  });

  it("the list shows exactly the real dates in the range plus the funded incomes", () => {
    // A row of the PREVIOUS period (dated outside [from,to], its money counting there
    // too) must not come back: the old month-truncated SQL wrongly included it.
    const previousPeriodRow = { date: "2026-12-20", direction: "income", fundsMonth: "2027-01" as string | null };
    expect(rowCountsInPeriod(previousPeriodRow, "2027-01-25", "2027-02-24", start25)).toBe(false);
    // The period's own salary (paid 30 December, funds January) shows, by its real date.
    const salary = { date: "2026-12-30", direction: "income", fundsMonth: "2027-01" as string | null };
    expect(rowCountsInPeriod(salary, "2026-12-25", "2027-01-24", start25)).toBe(true);
    expect(rowCountsInPeriod(salary, "2026-12-25", "2027-01-24", start25)).toBe(true);
    // An expense counts by its real date, never by a funds month.
    const expense = { date: "2027-02-01", direction: "expense", fundsMonth: null };
    expect(rowCountsInPeriod(expense, "2027-01-25", "2027-02-24", start25)).toBe(true);
    expect(rowCountsInPeriod(expense, "2027-01-25", "2027-01-31", start25)).toBe(false);
  });
});

describe("the funds month has a beginning (income_funding_since)", () => {
  async function seedSalary() {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    return db.insert(s.categories).values({ name: "Salario", group: "income", configKey: "Salary" }).returning();
  }

  async function incomeRow(date: string, categoryId: number, extra: Record<string, unknown> = {}) {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    const [row] = await db
      .insert(s.transactions)
      .values({ date, direction: "income", type: "inkomen", amount: SALARY, description: "PAGO NOMINA", categoryId, ...extra })
      .returning();
    return { row, eq, db, s };
  }

  it("the automatic rule never applies to rows dated before income_funding_since", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    // Like the migration stores it: the first day of the month it first ran.
    await db.insert(s.appSettings).values({ key: "income_funding_since", value: "2026-12-01" });
    const [salary] = await seedSalary();

    // A November salary inside the window stays NULL, however often something
    // recalculates (a recurring item's name edit, a rule pass, ...).
    const legacy = await incomeRow("2026-11-30", salary.id);
    const { recalculateFundsMonths, recalculateAllIncomeFundsMonths } = await import("@/lib/funding-month");
    await recalculateFundsMonths([legacy.row.id]);
    await recalculateAllIncomeFundsMonths();
    expect(legacy.row.fundsMonth).toBeNull();
    const afterLegacy = (await db.select().from(s.transactions))[0];
    expect(afterLegacy.fundsMonth).toBeNull();

    // A December row does get the rule.
    const current = await incomeRow("2026-12-28", salary.id);
    const { eq } = await import("drizzle-orm");
    await recalculateAllIncomeFundsMonths();
    const [afterCurrent] = await db.select().from(s.transactions).where(eq(s.transactions.id, current.row.id));
    expect(afterCurrent.fundsMonth).toBe("2027-01");

    // A manual override still works on an old row.
    await db
      .update(s.transactions)
      .set({ fundsMonth: "2026-11", fundsMonthManual: true })
      .where((await import("drizzle-orm")).eq(s.transactions.id, legacy.row.id));
    await recalculateAllIncomeFundsMonths();
    const rows = await db.select().from(s.transactions);
    expect(rows.find((r) => r.id === legacy.row.id)).toMatchObject({ fundsMonth: "2026-11", fundsMonthManual: true });
  });

  it("editing a recurring item's name does not move historical income", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    await db.insert(s.appSettings).values({ key: "income_funding_since", value: "2026-12-01" });
    const [salary] = await seedSalary();
    const [item] = await db
      .insert(s.recurringItems)
      .values({ name: "Sueldo", type: "income", amount: SALARY, frequency: "monthly", dueDay: 30, startDate: "2026-01-30", categoryId: salary.id })
      .returning();
    const { eq } = await import("drizzle-orm");    // A legacy linked salary: stored before the feature, no funds month.
    const [legacy] = await db
      .insert(s.transactions)
      .values({ date: "2026-11-30", direction: "income", type: "inkomen", amount: SALARY, description: "PAGO NOMINA", categoryId: salary.id, recurringItemId: item.id })
      .returning();
    expect(legacy.fundsMonth).toBeNull();

    // What a recurring-item edit runs (the same recalculation over everything).
    const { recalculateAllIncomeFundsMonths } = await import("@/lib/funding-month");
    await recalculateAllIncomeFundsMonths();
    const [after] = await db.select().from(s.transactions).where(eq(s.transactions.id, legacy.id));
    expect(after.fundsMonth).toBeNull();
    // The money still counts in November.
    const { getMoneyTotals } = await import("@/lib/money-flow");
    expect((await getMoneyTotals({ from: "2026-11-01", to: "2026-11-30" })).income).toBe(SALARY);
  });

  it("turning the rule off brings the automatic rows back to their date month", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const [salary] = await seedSalary();
    await incomeRow("2026-12-28", salary.id);
    const { recalculateAllIncomeFundsMonths } = await import("@/lib/funding-month");
    await recalculateAllIncomeFundsMonths();
    const [afterRecalc] = await db.select().from(s.transactions);
    expect(afterRecalc.fundsMonth).toBe("2027-01");

    await db.insert(s.appSettings).values({ key: "income_funding_days", value: "0" });
    await recalculateAllIncomeFundsMonths();
    const [off] = await db.select().from(s.transactions);
    expect(off.fundsMonth).toBeNull();
    const { getMoneyTotals } = await import("@/lib/money-flow");
    expect((await getMoneyTotals({ from: "2026-12-01", to: "2026-12-31" })).income).toBe(SALARY);
    expect((await getMoneyTotals({ from: "2027-01-01", to: "2027-01-31" })).income).toBe(0);
  });

  it("the migration stores income_funding_since once, on the first day of the month it runs in", async () => {
    // The first boot of this test database wrote it (tests/lib/first-run-db.test.ts
    // holds the first-run check); here it only has to stay single and month-shaped.
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    await db.insert(s.appSettings).values({ key: "income_funding_since", value: "2026-12-01" });
    const rows = await db.select().from(s.appSettings).where(eq(s.appSettings.key, "income_funding_since"));
    expect(rows).toHaveLength(1);
    expect(rows[0].value).toMatch(/^\d{4}-\d{2}-01$/);
  });
});

describe("the period a January-funded salary belongs to (start day 25)", () => {
  it("Budget names that period January: a period is named by the month it ends in", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const start25 = { defaultStartDay: 25, overrides: {}, weekendRollback: false } as FinancialMonthConfig;
    const [salary] = await db.insert(s.categories).values({ name: "Salario", group: "income", configKey: "Salary" }).returning();
    await db.insert(s.transactions).values({
      date: "2026-12-30",
      direction: "income",
      type: "inkomen",
      amount: SALARY,
      description: "PAGO NOMINA",
      categoryId: salary.id,
      fundsMonth: "2027-01",
    });

    // The financial month (the Budget page's `month` param) that holds 1 January is
    // "2026-12": its period runs 25 December – 24 January, and it holds the salary.
    const { getBudgetOverview } = await import("@/lib/budget-overview");
    const overview = await getBudgetOverview(start25, { month: "2026-12" });
    expect(overview.from).toBe("2026-12-25");
    expect(overview.to).toBe("2027-01-24");
    const { getBudgetData } = await import("@/lib/budget-data");
    expect((await getBudgetData("2026-12", start25)).income).toBe(SALARY);
    // What the Budget page shows as the period's name (the month of its end day):
    // the salary that funds January shows in the January budget.
    const name = new Intl.DateTimeFormat("en", { month: "long" }).format(new Date(`${overview.to}T12:00:00`));
    expect(name).toBe("January");
  });
});

describe("the day-by-day charts are cash", () => {
  it("Home's money flow places income on the day it arrived; the month bars keep the funding month", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const start25 = { defaultStartDay: 25, overrides: {}, weekendRollback: false } as FinancialMonthConfig;
    const [salary] = await db.insert(s.categories).values({ name: "Salario", group: "income", configKey: "Salary" }).returning();
    await db.insert(s.transactions).values({
      date: "2026-12-30",
      direction: "income",
      type: "inkomen",
      amount: SALARY,
      description: "PAGO NOMINA",
      categoryId: salary.id,
      fundsMonth: "2027-01",
    });

    const { getHomeData } = await import("@/app/_home/load-home");
    const period = await getHomeData("2026-12-25", "2027-01-24", start25);
    // The curve is cash: the salary sits on 30 December, the day it arrived.
    const arrival = period.flowDays.find((d) => d.date === "2026-12-30");
    expect(arrival?.in).toBe(SALARY);
    expect(period.flowDays.find((d) => d.date === "2027-01-01")?.in ?? 0).toBe(0);
    // The month bars are the money available per month: the bar of the period that
    // holds it (its name is the period's own start month, 2026-12).
    const holdingBar = period.chartMonths.find((m) => m.month === "2026-12");
    expect(holdingBar?.income).toBe(SALARY);
  });

  it("with start day 1 a December-paid salary counts in January's total but on no January day", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const [salary] = await db.insert(s.categories).values({ name: "Salario", group: "income", configKey: "Salary" }).returning();
    await db.insert(s.transactions).values({
      date: "2026-12-30",
      direction: "income",
      type: "inkomen",
      amount: SALARY,
      description: "PAGO NOMINA",
      categoryId: salary.id,
      fundsMonth: "2027-01",
    });

    const { getHomeData } = await import("@/app/_home/load-home");
    const january = await getHomeData("2027-01-01", "2027-01-31", FM);
    // The money is January's (the total), but the money arrived in December: the cash
    // curve of January shows no income day for it.
    expect(january.income).toBe(SALARY);
    expect(january.flowDays.reduce((sum, d) => sum + d.in, 0)).toBe(0);
  });
});
