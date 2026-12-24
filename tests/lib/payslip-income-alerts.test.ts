// A bank alert or a statement that arrives AFTER saving a salary payslip must not
// register the salary a second time: the payslip-created movement answers for it, even
// with no account on the movement or a payday inside the period's window.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { migrateTestDb, removeTestDb, clearFixtures } from "../helpers/test-db";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 11, 24, 12));

beforeAll(() => migrateTestDb());
afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});

import { sql } from "drizzle-orm";
import { db } from "@/db";
import { appSettings, banks, categories, recurringItems, transactions, users } from "@/db/schema";
import { normalizePayslipInput, savePayslip } from "@/lib/payslip-store";
import { registerPayslipIncome } from "@/lib/payslip-income";
import type { SavingsStatement } from "@/lib/savings-statement";

const NET = 3_574_000;
const SAVINGS = "00000000001";

let serial = 0;

async function seed() {
  const [salary] = await db.insert(categories).values({ name: "Salario", group: "income", configKey: "Salary" }).returning({ id: categories.id });
  const [item] = await db
    .insert(recurringItems)
    .values({ name: "Sueldo", type: "income", amount: NET, frequency: "monthly", active: true, paused: false, dismissed: false, categoryId: salary.id })
    .returning({ id: recurringItems.id });
  const [bank] = await db.insert(banks).values({ accountNumber: SAVINGS, displayName: "Ahorros Ejemplo", cardType: "debitcard" }).returning({ id: banks.id });
  await db.insert(appSettings).values({ key: "income_funding_since", value: "2026-01-01" }).onConflictDoUpdate({ target: appSettings.key, set: { value: "2026-01-01" } });
  const [user] = await db
    .insert(users)
    .values({ email: `alerts-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.test`, name: "Ana", passwordHash: "x" })
    .returning({ id: users.id });
  return { userId: user.id, salaryId: salary.id, itemId: item.id, bankId: bank.id };
}

async function createSalaryPayslip(account: string | null) {
  const fixture = await seed();
  const payslip = await savePayslip(
    fixture.userId,
    normalizePayslipInput({
      employer: "Empresa Ejemplo S.A.S.",
      periodFrom: "2026-12-01",
      periodTo: "2026-12-31",
      totalEarned: NET,
      totalDeducted: 0,
      netPaid: NET,
      documentType: "salary",
      payDate: null,
      source: "manual",
      fileName: null,
      lines: [{ name: "Sueldo", quantity: null, unitValue: null, earned: NET, deducted: null }],
    })!,
    { replace: false },
  );
  if (!("id" in payslip)) throw new Error("unexpected conflict");
  const income = await registerPayslipIncome({
    payslipId: payslip.id,
    netPaid: NET,
    periodTo: "2026-12-31",
    payDate: "2026-12-31",
    employer: null,
    account,
  });
  if (!("transactionId" in income)) throw new Error(`income failed: ${JSON.stringify(income)}`);
  return { ...fixture, payslipId: payslip.id, transactionId: income.transactionId };
}

async function transactionRows() {
  return db.select().from(transactions).orderBy(transactions.id);
}

beforeEach(async () => {
  await clearFixtures();
  for (const table of ["payslip_files", "payslip_lines", "payslips", "users"]) {
    await db.run(sql.raw(`DELETE FROM ${table}`));
  }
});

describe("bank alert after a payslip-created salary", () => {
  it("is recorded as duplicate, never a second income", async () => {
    const seeded = await createSalaryPayslip(SAVINGS);
    expect(await transactionRows()).toHaveLength(1);

    const { importParsedRows } = await import("@/lib/import-rows");
    const result = await importParsedRows(
      [
        {
          date: "2026-12-23", // a real early payday inside the last 10 days of the period
          name: "ABONO NOMINA",
          account: SAVINGS,
          counterAccount: "",
          code: "",
          direction: "income",
          amount: NET,
          type: "",
          description: "ABONO NOMINA",
          hash: `alert-${++serial}`,
          salaryAlert: true,
        },
      ],
      { source: "bank", alert: true },
    );
    expect(result).toMatchObject({ imported: 0, skipped: 1 });
    expect(await transactionRows()).toMatchObject([{ id: seeded.transactionId, source: "payslip", amount: NET }]);
  });
});

function savingsStatement(row: { date: string; name: string; amount: number }): SavingsStatement {
  return {
    statementType: "savings",
    accountNumber: SAVINGS,
    from: "2026-12-01",
    to: "2026-12-31",
    summary: { openingBalance: null, totalCredits: null, totalDebits: null, closingBalance: null },
    rows: [
      {
        authNumber: null,
        date: row.date,
        name: row.name,
        amount: row.amount,
        instalment: null,
        monthlyRate: null,
        annualRate: null,
        pendingBalance: null,
        kind: "movement",
        notes: null,
      },
    ],
    warnings: [],
    reconciled: true,
  };
}

describe("statement after a payslip-created salary without account", () => {
  it("previews as matched and imports nothing a second time", async () => {
    const seeded = await createSalaryPayslip(null);
    const [created] = await transactionRows();
    expect(created).toMatchObject({ account: null, source: "payslip", amount: NET });

    const statement = savingsStatement({ date: "2026-12-23", name: "ABONO NOMINA", amount: NET - 0.5 });
    const { buildSavingsStatementPreview } = await import("@/lib/statement-preview");
    const preview = await buildSavingsStatementPreview(statement, seeded.bankId);
    expect(preview).toMatchObject({
      matchedCount: 1,
      newCount: 0,
      rows: [{ status: "matched", matchedId: seeded.transactionId }],
    });

    const { importSavingsStatement } = await import("@/lib/savings-statement-import");
    const result = await importSavingsStatement(statement, seeded.bankId);
    expect(result).toMatchObject({ imported: 0, total: 1 });
    const rows = await transactionRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: seeded.transactionId, account: SAVINGS, amount: NET });
  });
});
