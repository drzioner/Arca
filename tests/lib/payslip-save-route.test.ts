// POST /api/payslips/save end-to-end against a throwaway database: replacing a payslip
// by upload moves the movement it created, switching to another document type removes
// only the movement it created, invalid nets never create income, an explicit no-account
// is respected, and concurrent saves answer a controlled conflict.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { eq, sql } from "drizzle-orm";

let currentUser: { id: number } | null = null;
vi.mock("@/lib/auth", () => ({
  getCurrentUser: async () => currentUser,
  requireAuth: async (): Promise<NextResponse | null> => null,
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const { migrateTestDb, removeTestDb, clearFixtures } = await import("../helpers/test-db");

beforeAll(() => migrateTestDb());
afterAll(() => removeTestDb());

interface Setup {
  userId: number;
  salaryCategoryId: number;
  salaryItemId: number;
  account: string;
}

const ACCOUNT = "00000000001";

async function setup(): Promise<Setup> {
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const [user] = await db
    .insert(s.users)
    .values({ email: `route-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.test`, name: "Ana", passwordHash: "x" })
    .returning({ id: s.users.id });
  const [salary] = await db.insert(s.categories).values({ name: "Salario", group: "income", configKey: "Salary" }).returning({ id: s.categories.id });
  const [item] = await db
    .insert(s.recurringItems)
    .values({ name: "Sueldo mensual", type: "income", amount: 3_574_000, frequency: "monthly", active: true, paused: false, dismissed: false, categoryId: salary.id })
    .returning({ id: s.recurringItems.id });
  await db.insert(s.banks).values({ accountNumber: ACCOUNT, displayName: "Cuenta" });
  await db.insert(s.appSettings).values({ key: "income_funding_since", value: "2026-01-01" });
  currentUser = { id: user.id };
  return { userId: user.id, salaryCategoryId: salary.id, salaryItemId: item.id, account: ACCOUNT };
}

function body(overrides: Record<string, unknown> = {}) {
  return {
    employer: "Empresa Ejemplo S.A.S.",
    periodFrom: "2026-12-01",
    periodTo: "2026-12-31",
    totalEarned: 4_900_000,
    totalDeducted: 1_326_000,
    netPaid: 3_574_000,
    documentType: "salary",
    payDate: "2026-12-31",
    registerIncome: true,
    account: ACCOUNT,
    source: "manual",
    fileName: null,
    lines: [{ name: "Sueldo", quantity: 30, unitValue: 150_000, earned: 4_500_000, deducted: null }],
    ...overrides,
  };
}

async function post(payload: Record<string, unknown>) {
  const { POST } = await import("@/app/api/payslips/save/route");
  return POST(
    new NextRequest("http://arca.test/api/payslips/save", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }),
  );
}

async function transactions() {
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  return db.select().from(s.transactions).orderBy(s.transactions.id);
}

async function payslipRow(id: number) {
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const [row] = await db.select().from(s.payslips).where(eq(s.payslips.id, id));
  return row;
}

beforeAll(async () => {
  await clearFixtures();
});

afterAll(() => {
  currentUser = null;
});

beforeEach(async () => {
  const { db } = await import("@/db");
  const { clearFixtures: clear } = await import("../helpers/test-db");
  await clear();
  // Payslips and users are not part of clearFixtures (which targets the money logic).
  for (const table of ["payslip_files", "payslip_lines", "payslips", "users"]) {
    await db.run(sql.raw(`DELETE FROM ${table}`));
  }
  currentUser = null;
});

describe("replacing or editing a payslip with income", () => {
  it("updates the movement a salary payslip created when replaced by upload (replace, no id)", async () => {
    const s = await setup();
    const first = await post(body());
    expect(first.status).toBe(200);
    const saved = (await first.json()) as { id: number; income: { transactionId: number; linked: boolean } };
    expect(saved.income).toMatchObject({ linked: false });
    expect(await transactions()).toMatchObject([{ id: saved.income.transactionId, amount: 3_574_000, date: "2026-12-31", source: "payslip", account: s.account }]);

    const replaced = await post(body({ replace: true, netPaid: 3_900_000, payDate: "2027-01-05" }));
    expect(replaced.status).toBe(200);
    const json = (await replaced.json()) as { id: number; replaced: boolean };
    expect(json).toMatchObject({ id: saved.id, replaced: true });
    expect(await transactions()).toMatchObject([{ id: saved.income.transactionId, amount: 3_900_000, date: "2027-01-05" }]);
    expect((await payslipRow(saved.id)).incomeTransactionId).toBe(saved.income.transactionId);
  });

  it("removes the movement a salary payslip created when changed to prima or other", async () => {
    await setup();
    const salary = (await (await post(body())).json()) as { id: number; income: { transactionId: number } };
    expect(await transactions()).toHaveLength(1);

    const changed = await post(body({ id: salary.id, documentType: "prima", registerIncome: false }));
    expect(changed.status).toBe(200);
    expect(await transactions()).toHaveLength(0);
    const row = await payslipRow(salary.id);
    expect(row.documentType).toBe("prima");
    expect(row.incomeTransactionId).toBe(null);
    expect(row.incomeCreated).toBe(false);
  });

  it("never deletes a movement a salary payslip only linked when changing its type", async () => {
    const s = await setup();
    const { db } = await import("@/db");
    const schema = await import("@/db/schema");
    const [alert] = await db
      .insert(schema.transactions)
      .values({
        date: "2026-12-23",
        direction: "income",
        type: "inkomen",
        amount: 3_574_000,
        description: "ABONO NOMINA",
        categoryId: s.salaryCategoryId,
        recurringItemId: s.salaryItemId,
        account: s.account,
        source: "bank",
      })
      .returning({ id: schema.transactions.id });

    const salary = (await (await post(body())).json()) as { id: number; income: { transactionId: number; linked: boolean } };
    expect(salary.income).toMatchObject({ linked: true, transactionId: alert.id });

    const changed = await post(body({ id: salary.id, documentType: "other", registerIncome: false }));
    expect(changed.status).toBe(200);
    expect((await transactions()).map((t) => t.id)).toEqual([alert.id]);
    const row = await payslipRow(salary.id);
    expect(row.documentType).toBe("other");
    expect(row.incomeTransactionId).toBe(null);
    expect(row.incomeCreated).toBe(false);
  });
});

describe("invalid net and account choices on save", () => {
  it.each([null, 0, -50])("never creates income for netPaid %s", async (netPaid) => {
    await setup();
    const res = await post(body({ netPaid, totalEarned: netPaid, totalDeducted: 0 }));
    expect(res.status).toBe(200);
    const json = (await res.json()) as { id: number; income: { error?: string } | null };
    expect(json.id).toBeGreaterThan(0);
    expect(json.income).toMatchObject({ error: "invalidNet" });
    expect(await transactions()).toHaveLength(0);
  });

  it("keeps an explicit no-account instead of using the salary context's account", async () => {
    const s = await setup();
    const { db } = await import("@/db");
    const schema = await import("@/db/schema");
    // The household's latest salary landed on ACCOUNT, setting the default context.
    await db.insert(schema.transactions).values({
      date: "2026-11-30",
      direction: "income",
      type: "inkomen",
      amount: 4_000_000,
      description: "ABONO NOMINA",
      categoryId: s.salaryCategoryId,
      recurringItemId: s.salaryItemId,
      account: s.account,
      source: "bank",
    });

    const res = await post(body({ account: null }));
    expect(res.status).toBe(200);
    const json = (await res.json()) as { income: { transactionId: number } };
    const created = (await transactions()).find((t) => t.id === json.income.transactionId)!;
    expect(created.account).toBe(null);
  });

  it("answers an income error while keeping the payslip saved", async () => {
    await setup();
    const res = await post(body({ account: "no-existe" }));
    expect(res.status).toBe(200);
    const json = (await res.json()) as { id: number; income: { error?: string } };
    expect(json.id).toBeGreaterThan(0);
    expect(json.income).toEqual({ error: "unknownAccount" });
    expect(await transactions()).toHaveLength(0);
  });
});


describe("household members and payslip ownership", () => {
  it("refuses an edit by a non-owner without changing the payslip", async () => {
    const setupData = await setup();
    const saved = (await (await post(body({ registerIncome: false }))).json()) as { id: number };
    const { db } = await import("@/db");
    const schema = await import("@/db/schema");
    const [member] = await db
      .insert(schema.users)
      .values({ email: `member-${Date.now()}@example.test`, name: "Miembro", passwordHash: "x" })
      .returning({ id: schema.users.id });
    currentUser = { id: member.id };

    const res = await post(body({ id: saved.id, registerIncome: false, netPaid: 9_999_999, totalEarned: 9_999_999 }));
    expect(res.status).toBe(404);
    const row = await payslipRow(saved.id);
    expect(row.netPaid).toBe(3_574_000);
    expect(row.userId).toBe(setupData.userId);
  });

  it("keeps duplicate detection per owner: two members can save the same period and net", async () => {
    const setupData = await setup();
    const first = await post(body({ registerIncome: false }));
    expect(first.status).toBe(200);
    const firstJson = (await first.json()) as { id: number };

    const { db } = await import("@/db");
    const schema = await import("@/db/schema");
    const [member] = await db
      .insert(schema.users)
      .values({ email: `second-${Date.now()}@example.test`, name: "Segundo", passwordHash: "x" })
      .returning({ id: schema.users.id });
    currentUser = { id: member.id };
    const second = await post(body({ registerIncome: false }));
    expect(second.status).toBe(200);
    const secondJson = (await second.json()) as { id?: number; conflict?: unknown };
    expect(secondJson.id).toBeGreaterThan(0);
    expect(secondJson.id).not.toBe(firstJson.id);

    const rows = await db.select().from(schema.payslips);
    expect(rows.filter((row) => row.userId === setupData.userId)).toHaveLength(1);
    expect(rows.filter((row) => row.userId === member.id)).toHaveLength(1);
  });
});

describe("concurrent save", () => {
  it("answers one controlled conflict when two equal saves race", async () => {
    await setup();
    const [a, b] = await Promise.all([
      post(body({ registerIncome: false })),
      post(body({ registerIncome: false })),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const bodies = [await a.json(), await b.json()] as Array<{ id?: number; conflict?: { id: number; netPaid: number | null } }>;
    expect(bodies.filter((x) => typeof x.id === "number")).toHaveLength(1);
    expect(bodies.filter((x) => x.conflict != null)).toHaveLength(1);
    expect(bodies.find((x) => x.conflict)!.conflict).toMatchObject({ netPaid: 3_574_000 });
  });
});
