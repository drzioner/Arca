// The goals of Plan › Goals are the ones the plan, the forecast and the debt simulator
// read, and their money is not added to net worth on top of the account that holds it.
// Every account, name and amount is made up.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth", () => ({ requireAuth: async () => null }));
vi.mock("next-intl/server", () => ({ getLocale: async () => "en", getTranslations: async () => (key: string) => key }));
vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 11, 15, 12));

const FM = { defaultStartDay: 1, overrides: {}, weekendRollback: false };

async function addGoal(name = "Viaje") {
  const { POST } = await import("@/app/api/goals/route");
  const res = await POST(new NextRequest("http://localhost/api/goals", { method: "POST", body: JSON.stringify({ goalType: "savings", name, targetAmount: 6_000_000, currentAmount: 2_000_000, monthlyContribution: 500_000 }) }));
  return (await res.json()).id as number;
}

async function planned() {
  const [{ getMonthlyFreeToSpend }, { loadForecast }, { loadDebtsFreeToSpend }] = await Promise.all([import("@/lib/monthly-free-to-spend"), import("@/app/forecast/load-forecast"), import("@/app/debts/load-debts")]);
  const forecast = await loadForecast();
  return {
    month: (await getMonthlyFreeToSpend(FM)).savings,
    forecast: forecast.plan.savings,
    items: forecast.items.filter((i) => i.kind === "savings").map((i) => i.name),
    simulator: (await loadDebtsFreeToSpend([])).free,
  };
}

beforeAll(migrateTestDb);
afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});

beforeEach(async () => {
  await clearFixtures();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  await db.insert(s.banks).values({ accountNumber: "00000000001", displayName: "Ahorros Ejemplo", cardType: "debitcard", startingBalance: 3_000_000, startingDate: "2026-12-01" });
});

describe("a goal created in Plan › Goals", () => {
  it("is in the month's plan, the forecast and the debt simulator", async () => {
    await addGoal();
    expect(await planned()).toEqual({ month: 500_000, forecast: 500_000, items: ["Viaje"], simulator: -500_000 });
  });

  it("can be changed for one month", async () => {
    const goalId = await addGoal();
    const { POST } = await import("@/app/api/savings-overrides/route");
    await POST(new NextRequest("http://localhost/api/savings-overrides", { method: "POST", body: JSON.stringify({ goalId, month: "2026-12", overrideAmount: 100_000 }) }));
    expect(await planned()).toMatchObject({ month: 100_000, forecast: 100_000 });
  });

  it("adds nothing to net worth: an account already holds it", async () => {
    await addGoal();
    const { computeNetWorth } = await import("@/lib/net-worth-snapshots");
    const { loadNetWorth } = await import("@/app/net-worth/load-net-worth");
    expect((await computeNetWorth()).netWorth).toBe(3_000_000);
    expect((await loadNetWorth("6m", FM)).netWorth).toBe(3_000_000);
  });
});

describe("a goal from before Plan › Goals", () => {
  it("moves over once, with its one-month changes, and stays where it was", async () => {
    const { db } = await import("@/db");
    const sqlite = (db as unknown as { $client: import("better-sqlite3").Database }).$client;
    sqlite.exec(`
      DELETE FROM app_settings WHERE key = 'savings_goals_moved';
      INSERT INTO savings_goals (id, name, target_amount, current_amount, monthly_contribution) VALUES (7, 'Colchón', 9000000, 1000000, 300000);
      INSERT INTO savings_month_overrides (goal_id, month, override_amount) VALUES (7, '2026-12', 50000);
    `);
    const { moveSavingsGoals } = await import("@/lib/savings-goals-migration");
    moveSavingsGoals(sqlite);
    moveSavingsGoals(sqlite);
    expect(await planned()).toMatchObject({ month: 50_000, items: ["Colchón"] });
    expect(sqlite.prepare("SELECT count(*) AS n FROM savings_goals").get()).toEqual({ n: 1 });
  });
});

describe("moving goals on a database without the old one-month changes", () => {
  it("still moves the goals", async () => {
    const { default: Database } = await import("better-sqlite3");
    const { moveSavingsGoals } = await import("@/lib/savings-goals-migration");
    const sqlite = new Database(":memory:");
    sqlite.exec(`
      CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE savings_goals (id INTEGER PRIMARY KEY, name TEXT, target_amount REAL, current_amount REAL, monthly_contribution REAL, start_date TEXT, end_date TEXT, color TEXT, icon TEXT, active INTEGER);
      CREATE TABLE goals (id INTEGER PRIMARY KEY AUTOINCREMENT, goal_type TEXT, name TEXT, target_amount REAL, current_amount REAL, monthly_contribution REAL, start_date TEXT, end_date TEXT, color TEXT, icon TEXT, active INTEGER);
      CREATE TABLE goal_month_overrides (goal_id INTEGER, month TEXT, override_amount REAL, UNIQUE(goal_id, month));
      INSERT INTO savings_goals (name, target_amount, current_amount, monthly_contribution, active) VALUES ('Colchón', 1000, 100, 10, 1);
    `);
    moveSavingsGoals(sqlite);
    expect(sqlite.prepare("SELECT name FROM goals").all()).toEqual([{ name: "Colchón" }]);
    sqlite.close();
  });
});
