// The one-time reading of stored rows at the first start of 1.17.0
// (src/lib/own-money-reclassify.ts), on a database that held them before it. Every
// account, name and amount is made up.
import type Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const SAVINGS = "00000000001";
const CARD = "TC0000004242";
const WALLET = "3000000001";

type Stored = Record<string, string | number | null>;
const ids: Record<string, number> = {};
let boot: typeof import("@/db");

beforeAll(async () => {
  migrateTestDb();
  // What an earlier version left behind: its rows, and no trace of this reading.
  boot = await import("@/db");
  await clearFixtures();
  const raw = sqlite();
  const bank = raw.prepare("INSERT INTO banks (account_number, display_name, card_type) VALUES (?, ?, ?)");
  bank.run(SAVINGS, "Ahorros Bancolombia", "debitcard");
  bank.run(CARD, "Tarjeta Bancolombia", "creditcard");
  bank.run(WALLET, "Nequi", "debitcard");
  const category = Number(raw.prepare(`INSERT INTO categories (name, "group") VALUES ('Mi categoría', '')`).run().lastInsertRowid);
  const add = (key: string, account: string, date: string, direction: string, amount: number, description: string, extra: Stored = {}) => {
    const row: Stored = { account, date, direction, type: "variabel", amount, description, raw_description: description, source: "bank", import_hash: key, ...extra };
    const columns = Object.keys(row);
    ids[key] = Number(raw.prepare(`INSERT INTO transactions (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(...Object.values(row)).lastInsertRowid);
  };
  add("paymentOut", SAVINGS, "2026-06-10", "expense", 900000, "PAGO SUC VIRT TC VISA");
  add("paymentIn", CARD, "2026-06-11", "income", 900000, "ABONO SUCURSAL VIRTUAL");
  add("advance", CARD, "2026-06-12", "expense", 500000, "AVANCE SUCURSAL VIRTUAL");
  add("advanceIn", SAVINGS, "2026-06-12", "income", 500000, "ABONO SUCURSAL VIRTUAL");
  add("filed", SAVINGS, "2026-06-13", "expense", 100000, "PAGO TARJETA VISA", { category_id: category });
  add("filedByHand", SAVINGS, "2026-06-14", "expense", 110000, "PAGO TARJETA VISA", { category_id: category, manually_categorized: 1 });
  add("clearedByHand", SAVINGS, "2026-06-15", "expense", 120000, "PAGO TARJETA VISA", { manually_categorized: 1 });
  add("ownerSaidNo", SAVINGS, "2026-06-16", "expense", 130000, "PAGO TARJETA VISA", { not_transfer: 1 });
  add("typed", SAVINGS, "2026-06-17", "expense", 140000, "PAGO TARJETA VISA", { source: "manual" });
  add("person", SAVINGS, "2026-06-18", "expense", 150000, "TRANSFERENCIA A NEQUI PERSONA EJEMPLO");
  add("cheque", SAVINGS, "2026-06-19", "income", 700000, "ABONO EN CHEQUE");
  raw.prepare(`INSERT INTO categories (name, "group", config_key) VALUES ('Sueldo', 'income', 'Salary')`).run();
  add("salary", SAVINGS, "2026-06-01", "income", 4000000, "PAGO NOMINA EMPRESA EJEMPLO");
  // Paired by "transfer" inside "transferencia".
  add("wrongOut", SAVINGS, "2026-06-20", "expense", 160000, "TRANSFERENCIA A PERSONA UNO");
  add("wrongIn", WALLET, "2026-06-20", "income", 160000, "TRANSFERENCIA DE PERSONA DOS");
  raw.prepare("UPDATE transactions SET transfer_pair_id = ? WHERE id = ?").run(ids.wrongIn, ids.wrongOut);
  raw.prepare("UPDATE transactions SET transfer_pair_id = ? WHERE id = ?").run(ids.wrongOut, ids.wrongIn);
  raw.prepare("DELETE FROM app_settings WHERE key LIKE 'own_money%'").run();
  const { migrateOwnMoney } = await import("@/lib/own-money-reclassify");
  migrateOwnMoney(raw);
});

afterAll(() => removeTestDb());

const sqlite = () => (boot.db as unknown as { $client: Database.Database }).$client;
const stored = (key: string) => sqlite().prepare("SELECT * FROM transactions WHERE id = ?").get(ids[key]) as Stored;
const log = () => sqlite().prepare("SELECT * FROM activity_log WHERE kind = 'ownMoneyReclassified'").all() as Stored[];

describe("stored rows read again at the first start of 1.17.0", () => {
  it("marks the own money nobody decided about, and pairs its legs", () => {
    expect(stored("paymentOut")).toMatchObject({ is_manual_transfer: 1, transfer_type: "credit_card_payment", transfer_pair_id: ids.paymentIn });
    expect(stored("paymentIn")).toMatchObject({ is_manual_transfer: 1, transfer_type: "credit_card_payment", transfer_pair_id: ids.paymentOut });
    expect(stored("advance")).toMatchObject({ is_manual_transfer: 1, transfer_type: "cash_advance", transfer_pair_id: ids.advanceIn });
    expect(stored("advanceIn")).toMatchObject({ transfer_type: "cash_advance", transfer_pair_id: ids.advance });
  });

  it("leaves everything somebody filed, cleared, denied or typed as it was", () => {
    for (const key of ["filed", "filedByHand", "clearedByHand", "ownerSaidNo", "typed", "cheque"]) {
      expect(stored(key), key).toMatchObject({ is_manual_transfer: 0, transfer_type: null, transfer_pair_id: null });
    }
    expect(stored("filed").category_id).not.toBeNull();
  });

  it("files a payroll under Salary, so it still counts as income", async () => {
    const { getMoneyTotals } = await import("@/lib/money-flow");
    expect(stored("salary").category_id).not.toBeNull();
    expect((await getMoneyTotals({ from: "2026-06-01", to: "2026-06-30" })).income).toBe(4000000);
  });

  it("gives money to and from other people back to Needs review", async () => {
    for (const key of ["person", "wrongOut", "wrongIn"]) expect(stored(key), key).toMatchObject({ not_transfer: 1, transfer_pair_id: null });
    const { getNeedsReviewTransactions } = await import("@/lib/needs-review");
    const waiting = (await getNeedsReviewTransactions()).map((r) => r.id);
    expect(waiting).toEqual(expect.arrayContaining([ids.person, ids.wrongOut, ids.wrongIn, ids.cheque]));
  });

  it("writes one entry in the change log, and running again changes nothing", async () => {
    expect(log()).toHaveLength(1);
    expect(JSON.parse(String(log()[0].params))).toMatchObject({ own: 3, others: 3 });
    const { migrateOwnMoney, reclassifyOwnMoney } = await import("@/lib/own-money-reclassify");
    migrateOwnMoney(sqlite());
    expect(reclassifyOwnMoney(sqlite())).toBe(0);
    expect(log()).toHaveLength(1);
  });

  it("can be undone from the change log", async () => {
    const { undoActivity } = await import("@/lib/activity-log");
    await undoActivity(Number(log()[0].id));
    expect(stored("paymentOut")).toMatchObject({ is_manual_transfer: 0, transfer_type: null, transfer_pair_id: null });
    expect(stored("salary").category_id).toBeNull();
    expect(stored("wrongOut")).toMatchObject({ not_transfer: 0, transfer_pair_id: ids.wrongIn });
  });
});
