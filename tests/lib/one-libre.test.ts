import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";
import { db } from "@/db";
import { banks, debts, transactions } from "@/db/schema";
import { computeFreeBreakdown } from "@/lib/free-money-calc";
import { getPersonalLoans } from "@/lib/personal-loans";

beforeAll(migrateTestDb);
afterAll(removeTestDb);
beforeEach(clearFixtures);

describe("a loan's disbursement", () => {
  async function loan(termMonths: number | null) {
    await db.insert(banks).values({ accountNumber: "CARD-1", cardType: "creditcard", displayName: "Card" });
    const [debt] = await db
      .insert(debts)
      .values({ name: "Loan", direction: "owe", startingBalance: 7000, originalAmount: 7000, minimumPayment: 200, startMonth: "2026-12", startDate: "2026-12-07", balanceDate: "2026-12-07", interestRate: 12, termMonths })
      .returning();
    await db.insert(transactions).values({ date: "2026-12-09", direction: "income", type: "inkomen", amount: 900, description: "ABONO", account: "CARD-1", isManualTransfer: true, transferType: "loan_received", debtId: debt.id });
    return (await getPersonalLoans()).debtFor(debt).startingBalance;
  }

  it("is already part of an instalment loan's principal", async () => {
    expect(await loan(60)).toBe(7000);
  });

  it("still adds to a debt without a term", async () => {
    expect(await loan(null)).toBe(7900);
  });
});

describe("the Libre breakdown", () => {
  it("shows per category only what comes on top of the bills, so the rows add up", () => {
    const base = { parentCategoryId: null, icon: null, color: null, monthBudget: null, avg3: 0 };
    const result = computeFreeBreakdown({
      categories: [
        { ...base, categoryId: 1, categoryName: "Rent", defaultBudget: 1400, nonRecurring: 0, recurring: 0, pendingBills: 1400 },
        { ...base, categoryId: 2, categoryName: "Food", defaultBudget: 1200, nonRecurring: 0, recurring: 0, pendingBills: 0 },
      ],
      accounts: 4000,
      bills: 1400,
      hasOverall: true,
      recurringMode: "always",
    });
    const extra = result.categories.reduce((s, c) => s + c.extra, 0);
    expect(result.categories.map((c) => c.extra)).toEqual([0, 1200]);
    expect(result.amount).toBe(4000 - 1400 - extra);
  });
});
