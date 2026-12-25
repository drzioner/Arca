// A card's rates and fees: the new table on an existing database, and saving through the
// server action, against throwaway databases.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Database } from "better-sqlite3";
import { EMPTY_CARD_COSTS, type CardCosts } from "@/lib/card-cost";
import { databaseFrom } from "../helpers/db-1-9";

const auth = vi.hoisted(() => ({ user: { id: 1 } as { id: number } | null }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => auth.user }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

let household: ReturnType<typeof databaseFrom> | null = null;
afterEach(() => {
  household?.remove();
  household = null;
  auth.user = { id: 1 };
});

const COSTS: CardCosts = {
  rates: { single: 0, deferred: 24.5, advance: 25.123456, transfer: null, late: 26 },
  advanceFees: { app: 5000, branch: 0 },
  monthlyFee: 12_000,
  method: "constant_capital",
};

const fill = (sqlite: Database) =>
  void sqlite.exec(`
    INSERT INTO banks (id, account_number, display_name, card_type, starting_balance, starting_date) VALUES
      (1, 'CUSTOM-1', 'Card', 'creditcard', -350000.5, '2026-11-01'),
      (2, 'CUSTOM-2', 'Checking', 'debitcard', 1000, '2026-11-01');
    INSERT INTO transactions (date, amount, direction, type, description, account) VALUES ('2026-12-01', 1234.56, 'expense', 'variabel', 'Shop', 'CUSTOM-1');
  `);

const dump = (sqlite: Database) => {
  const tables = sqlite.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('card_costs', 'sqlite_sequence') ORDER BY name`).all() as { name: string }[];
  return Object.fromEntries(tables.map(({ name }) => [name, sqlite.prepare(`SELECT * FROM "${name}"`).all()]));
};
const columns = (sqlite: Database) => sqlite.prepare(`PRAGMA table_info(card_costs)`).all();

async function start() {
  household ??= databaseFrom("1.10.0", fill);
  return household.start();
}

describe("the card_costs table", () => {
  it("is added to an existing database without changing a row of anything else", async () => {
    // The state 1.12.0 leaves: started before, without this table.
    const sqlite = await start();
    sqlite.exec("DROP TABLE card_costs");
    const before = dump(sqlite);
    expect(before.transactions).toHaveLength(1);
    const after = await start();
    expect(columns(after)).toHaveLength(10);
    expect(dump(after)).toEqual(before);
  });

  it("is the same on a new database", async () => {
    const { default: BetterSqlite } = await import("better-sqlite3");
    const { createSchema } = await import("@/db/create-schema");
    const fresh = new BetterSqlite(":memory:");
    createSchema(fresh);
    expect(columns(fresh)).toEqual(columns(await start()));
    fresh.close();
  });
});

describe("saving a card's costs", () => {
  const action = async (id: number, costs: unknown) => (await import("@/app/debts/cost/actions")).saveCardCostsAction(id, costs);
  const cards = async () => (await import("@/lib/card-costs-store")).loadCostCards();

  it("reads back what was saved, also after a restart, and goes with the account", async () => {
    await start();
    expect(await cards()).toEqual([{ id: 1, name: "Card", statementDay: null, paymentDueDay: null, costs: EMPTY_CARD_COSTS, updatedOn: null }]);
    expect(await action(1, COSTS)).toEqual({});
    expect(await action(1, { ...COSTS, monthlyFee: 0 })).toEqual({});
    const sqlite = await start();
    const [card] = await cards();
    expect(card.costs).toEqual({ ...COSTS, monthlyFee: 0 });
    expect(card.updatedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    sqlite.exec("DELETE FROM banks WHERE id = 1");
    expect(sqlite.prepare("SELECT count(*) AS n FROM card_costs").get()).toEqual({ n: 0 });
  });

  it("refuses a visitor, bad values and an account that isn't a credit card", async () => {
    await start();
    expect(await action(1, { ...COSTS, rates: { deferred: 900 } })).toEqual({ error: "invalid" });
    expect(await action(2, COSTS)).toEqual({ error: "notFound" });
    expect(await action(99, COSTS)).toEqual({ error: "notFound" });
    auth.user = null;
    expect(await action(1, COSTS)).toEqual({ error: "signedOut" });
    expect((await cards())[0].updatedOn).toBeNull();
  });
});
