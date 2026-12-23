// Settings › Data health: the money the figures can't be sure about (src/lib/money-health.ts).
// Every account, name and amount is made up.
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 5, 30, 12));

const SAVINGS = "00000000001";
const CARD = "TC0000004242";

beforeAll(async () => {
  migrateTestDb();
  await clearFixtures();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  await db.insert(s.banks).values([
    { accountNumber: SAVINGS, displayName: "Ahorros Bancolombia", cardType: "debitcard" },
    { accountNumber: CARD, displayName: "Tarjeta Bancolombia", cardType: "creditcard" },
  ]);
  const [other] = await db.insert(s.categories).values({ name: "Otros", group: "" }).returning();
  let n = 0;
  const add = (account: string, date: string, direction: string, amount: number, description: string, extra: Partial<typeof s.transactions.$inferInsert> = {}) =>
    db.insert(s.transactions).values({ account, date, direction, amount, description, type: "variabel", source: "bank", importHash: `h${++n}`, ...extra });
  const own = { isManualTransfer: true, transferType: "credit_card_payment" };
  await add(SAVINGS, "2026-06-10", "expense", 100, "PAGO TARJETA VISA", own);
  await add(SAVINGS, "2026-06-29", "expense", 200, "PAGO TARJETA VISA", own); // may still get its other leg
  await add(SAVINGS, "2026-01-10", "expense", 300, "PAGO TARJETA VISA", own); // long ago
  await add(SAVINGS, "2026-06-05", "income", 400, "DESEMBOLSO PRESTAMO", { isManualTransfer: true, transferType: "loan_received" });
  await add(SAVINGS, "2026-06-11", "expense", 500, "PAGO TARJETA VISA", { categoryId: other.id });
  await add(SAVINGS, "2026-06-12", "expense", 600, "PAGO TARJETA VISA", { categoryId: other.id, manuallyCategorized: true });
  await add(SAVINGS, "2026-06-13", "expense", 700, "PAGO TARJETA VISA", { notTransfer: true, categoryId: other.id });
  // The bank says it went to an account that isn't here.
  await add(SAVINGS, "2026-06-13", "expense", 750, "TRASLADO ENTRE CUENTAS PROPIAS", { counterAccount: "00000000099", categoryId: other.id });
  await add(SAVINGS, "2026-06-14", "income", 800, "ABONO EN CHEQUE");
  const [gym] = await db.insert(s.recurringItems).values({ name: "Gimnasio", type: "bill", amount: 90, dueDay: 5, startDate: "2026-01-05" }).returning();
  await db.insert(s.billPayments).values([{ recurringItemId: gym.id, month: "2026-06" }, { recurringItemId: gym.id, month: "2026-05" }, { recurringItemId: gym.id, month: "2026-02" }]);
});

afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});

it("lists what is unexplained, half paired, misfiled or paid without a movement", async () => {
  const { getMoneyHealth } = await import("@/lib/money-health");
  const health = await getMoneyHealth();
  const amounts = (f: { rows: { amount: number }[] }) => f.rows.map((r) => r.amount);
  expect([health.unresolved.count, amounts(health.unresolved)]).toEqual([1, [800]]);
  expect([health.unpaired.count, amounts(health.unpaired)]).toEqual([1, [100]]);
  expect([health.misfiled.count, amounts(health.misfiled)]).toEqual([1, [500]]);
  // The month before is recorded on its due date, this one today.
  expect(health.unrecordedBills.map((b) => [b.month, b.amount, b.date, b.account?.number])).toEqual([
    ["2026-06", 90, "2026-06-30", SAVINGS],
    ["2026-05", 90, "2026-05-05", SAVINGS],
  ]);
});
