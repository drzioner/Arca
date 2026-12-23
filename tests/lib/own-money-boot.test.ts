// Starting 1.17 on a database an earlier version left, through the app's own start
// (src/db/index.ts): what the reading of own money changes, what an undo keeps undone, and
// that nobody's own decision is paired away. Every account, name and amount is made up.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Database } from "better-sqlite3";
import { databaseFrom, idOf } from "../helpers/db-1-9";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const SAVINGS = "00000000001";
const CARD = "TC0000004242";
const WALLET = "3000000001";

let household: ReturnType<typeof databaseFrom> | null = null;
afterEach(() => {
  household?.remove();
  household = null;
});

type Stored = Record<string, string | number | null>;
type Add = (hash: string, account: string, day: number, direction: "income" | "expense", amount: number, text: string, extra?: Stored) => number;

function before117(fill: (add: Add, sqlite: Database) => void) {
  household = databaseFrom("1.10.0", (sqlite) => {
    const bank = sqlite.prepare("INSERT INTO banks (account_number, display_name, card_type) VALUES (?, ?, ?)");
    bank.run(SAVINGS, "Ahorros Bancolombia", "debitcard");
    bank.run(CARD, "Tarjeta Bancolombia", "creditcard");
    bank.run(WALLET, "Nequi", "debitcard");
    fill((hash, account, day, direction, amount, text, extra = {}) => {
      const row: Stored = { import_hash: hash, account, date: `2026-06-${String(day).padStart(2, "0")}`, direction, type: "variabel", amount, description: text, raw_description: text, source: "bank", ...extra };
      const columns = Object.keys(row);
      return Number(sqlite.prepare(`INSERT INTO transactions (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(...Object.values(row)).lastInsertRowid);
    }, sqlite);
  });
  return household;
}

const row = (sqlite: Database, hash: string) => sqlite.prepare("SELECT * FROM transactions WHERE import_hash = ?").get(hash) as Stored;

/** What counts in June on every screen, by the app that is running. */
async function june() {
  const { getMoneyTotals } = await import("@/lib/money-flow");
  return getMoneyTotals({ from: "2026-06-01", to: "2026-06-30" });
}

async function undoReading(sqlite: Database) {
  const { undoActivity } = await import("@/lib/activity-log");
  const { id } = sqlite.prepare("SELECT id FROM activity_log WHERE kind = 'ownMoneyReclassified'").get() as { id: number };
  expect(await undoActivity(id)).toMatchObject({ ok: true, kept: 0 });
}

const legs = (add: Add) => {
  add("paymentOut", SAVINGS, 10, "expense", 900000, "PAGO SUC VIRT TC VISA");
  add("paymentIn", CARD, 11, "income", 900000, "ABONO SUCURSAL VIRTUAL");
  add("advanceOut", CARD, 12, "expense", 500000, "AVANCE SUCURSAL VIRTUAL");
  add("advanceIn", SAVINGS, 12, "income", 500000, "ABONO SUCURSAL VIRTUAL");
};
const HASHES = ["paymentOut", "paymentIn", "advanceOut", "advanceIn"];

describe("the first start of 1.17", () => {
  it("reads both legs of an advance as the advance", async () => {
    const sqlite = await before117(legs).start();
    expect(HASHES.map((h) => row(sqlite, h).transfer_type)).toEqual(["credit_card_payment", "credit_card_payment", "cash_advance", "cash_advance"]);
    expect(await june()).toMatchObject({ income: 0, spent: 0, unresolved: 0 });
  });

  it("an undo gives every row back, and it stays undone after a restart and an import", async () => {
    const home = before117(legs);
    const untouched = { is_manual_transfer: 0, transfer_type: null, transfer_pair_id: null, not_transfer: 0 };
    let sqlite = await home.start();
    await undoReading(sqlite);
    for (const h of HASHES) expect(row(sqlite, h), h).toMatchObject(untouched);

    sqlite = await home.start();
    for (const h of HASHES) expect(row(sqlite, h), h).toMatchObject(untouched);
    const { importParsedRows } = await import("@/lib/import-rows");
    await importParsedRows([{ date: "2026-06-20", name: "TIENDA EJEMPLO", account: SAVINGS, counterAccount: "", code: "", direction: "expense", amount: 1000, type: "", description: "TIENDA EJEMPLO", hash: "new" }]);
    for (const h of HASHES) expect(row(sqlite, h), h).toMatchObject(untouched);
    expect(await june()).toMatchObject({ spent: 900000 + 500000 + 1000, unresolved: 900000 + 500000 });

    // Only when the owner asks for it again.
    const { reclassifyOwnMoney } = await import("@/lib/own-money-reclassify");
    expect(reclassifyOwnMoney(sqlite)).toBe(4);
    expect(await june()).toMatchObject({ spent: 1000, unresolved: 0 });
    await home.start();
    expect(await june()).toMatchObject({ spent: 1000, unresolved: 0 });
  });

  it("the undone reading outlives the change log's limit", async () => {
    const home = before117(legs);
    let sqlite = await home.start();
    await undoReading(sqlite);
    const { ACTIVITY_LOG_LIMIT, recordActivity } = await import("@/lib/activity-log");
    const filler = sqlite.prepare("INSERT INTO activity_log (kind, summary, affected_count) VALUES ('rulesApplied', 'rulesApplied', 1)");
    for (let i = 0; i <= ACTIVITY_LOG_LIMIT; i++) filler.run();
    await recordActivity({ kind: "ruleCreated", params: { count: 1 }, affectedCount: 1, refs: {}, undoData: null }, null);
    sqlite = await home.start();
    expect(row(sqlite, "paymentOut").transfer_pair_id).toBeNull();
  });

  it("gives money to somebody else back, also when it was filed", async () => {
    let food = 0;
    const sqlite = await before117((add, old) => {
      food = idOf(old, "Groceries");
      const filed = { category_id: food };
      add("byRule", SAVINGS, 10, "expense", 100, "TRANSFERENCIA A NEQUI PERSONA EJEMPLO", filed);
      add("byHand", SAVINGS, 11, "expense", 200, "TRANSFERENCIA A NEQUI PERSONA EJEMPLO", { ...filed, manually_categorized: 1 });
      add("paid", SAVINGS, 12, "expense", 400, "PAGO A NEQUI PERSONA EJEMPLO", filed);
      // Two people, paired by an earlier version.
      const out = add("pairedOut", SAVINGS, 13, "expense", 800, "TRANSFERENCIA A PERSONA UNO", { ...filed, manually_categorized: 1 });
      const back = add("pairedIn", WALLET, 13, "income", 800, "TRANSFERENCIA DE PERSONA DOS");
      old.prepare("UPDATE transactions SET transfer_pair_id = ? WHERE id = ?").run(back, out);
      old.prepare("UPDATE transactions SET transfer_pair_id = ? WHERE id = ?").run(out, back);
    }).start();
    expect(await june()).toMatchObject({ spent: 1500, unresolved: 800 });
    expect(row(sqlite, "byHand")).toMatchObject({ category_id: food, manually_categorized: 1 });
  });
});

describe("money in the bank explains", () => {
  it("a sueldo and savings interest stored without a category are income", async () => {
    const sqlite = await before117((add) => {
      add("salary", SAVINGS, 1, "income", 4000, "PAGO SUELDO EMPRESA EJEMPLO");
      add("interest", SAVINGS, 30, "income", 30, "ABONO INTERESES AHORROS");
      add("loan", SAVINGS, 15, "income", 900, "DESEMBOLSO CREDITO NOMINA");
    }).start();
    expect(await june()).toMatchObject({ income: 4030, unresolved: 0 });
    expect(row(sqlite, "loan")).toMatchObject({ transfer_type: "loan_received", category_id: null });
  });
});

describe("pairing leaves the owner's decisions alone", () => {
  // The other leg says it is own money and fits by amount and date.
  const topUp = (add: Add) => add("topUp", WALLET, 10, "income", 5000, "RECARGA DESDE BANCOLOMBIA");
  const transfer = (add: Add, extra: Stored = {}) => add("transfer", SAVINGS, 10, "expense", 5000, "TRANSFERENCIA CTA SUC VIRTUAL", extra);

  it.each([
    ["nothing decided", () => ({}), true],
    ["filed by hand", (old: Database) => ({ category_id: idOf(old, "Groceries"), manually_categorized: 1 }), false],
    ["cleared by hand", () => ({ manually_categorized: 1 }), false],
    ["a reimbursement", () => ({ is_reimbursement: 1 }), false],
    ["left out of reports", () => ({ exclude_from_reports: 1 }), false],
    ["put towards a goal", (old: Database) => ({ goal_id: Number(old.prepare("INSERT INTO goals (name, goal_type, target_amount) VALUES ('Meta', 'savings', 1)").run().lastInsertRowid) }), false],
    ["linked to a recurring income", (old: Database) => ({ recurring_item_id: Number(old.prepare("INSERT INTO recurring_items (name, type, amount) VALUES ('Sueldo', 'income', 5000)").run().lastInsertRowid) }), false],
  ] as [string, (old: Database) => Stored, boolean][])("%s", async (_name, extra, paired) => {
    const sqlite = await before117((add, old) => {
      transfer(add, extra(old));
      topUp(add);
    }).start();
    expect(row(sqlite, "transfer").transfer_pair_id != null).toBe(paired);
  });

  it("a split one, and one of a debt", async () => {
    const home = before117((add, old) => {
      const id = transfer(add);
      old.prepare("INSERT INTO transaction_splits (transaction_id, amount, category_id, position) VALUES (?, 5000, ?, 0)").run(id, idOf(old, "Groceries"));
    });
    let sqlite = await home.start();
    const { importParsedRows } = await import("@/lib/import-rows");
    const arrive = (hash: string) => importParsedRows([{ date: "2026-06-10", name: "RECARGA DESDE BANCOLOMBIA", account: WALLET, counterAccount: "", code: "", direction: "income", amount: 5000, type: "", description: "", hash }]);
    await arrive("t1");
    expect(row(sqlite, "transfer").transfer_pair_id).toBeNull();
    sqlite.prepare("DELETE FROM transaction_splits").run();
    const debt = Number(sqlite.prepare("INSERT INTO debts (name, starting_balance, start_month, start_date) VALUES ('Deuda', 1, '2026-06', '2026-06-01')").run().lastInsertRowid);
    sqlite.prepare("UPDATE transactions SET debt_id = ? WHERE import_hash = 'transfer'").run(debt);
    sqlite = await home.start();
    expect(row(sqlite, "transfer").transfer_pair_id).toBeNull();
  });
});
