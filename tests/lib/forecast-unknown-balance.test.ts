// Without real balances the forecast says so instead of warning: a line that starts at
// zero, or at movements added up, can't tell that money runs short.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 11, 15, 12));

const FM = { defaultStartDay: 1, overrides: {}, weekendRollback: false };

async function seed(savings: number | null, wallet: number | null) {
  await clearFixtures();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  await db.insert(s.appSettings).values({ key: "default_currency", value: "COP" });
  await db.insert(s.banks).values([
    { accountNumber: "00000000001", displayName: "Ahorros Ejemplo", cardType: "debitcard", startingBalance: savings, startingDate: savings == null ? null : "2026-12-01" },
    { accountNumber: "3000000001", displayName: "Nequi", cardType: "debitcard", startingBalance: wallet, startingDate: wallet == null ? null : "2026-12-01" },
  ]);
  await db.insert(s.recurringItems).values({ name: "Arriendo", type: "bill", amount: 1_800_000, frequency: "monthly", dueDay: 20, startDate: "2026-12-20" });
}

async function forecast() {
  const { getCashFlowForecast } = await import("@/lib/cash-flow-forecast");
  return getCashFlowForecast(FM);
}

beforeAll(migrateTestDb);
afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});

describe("a forecast without real balances", () => {
  beforeEach(async () => {
    await seed(null, null);
  });

  it("raises no alert", async () => {
    const result = await forecast();
    expect(result).toMatchObject({ status: "unknown", hasStartingBalance: false, current: 0, lowest: null, firstShortDate: null });
    expect(result.events.length).toBeGreaterThan(0);
  });

  it("stays unknown while one account has no balance", async () => {
    await seed(500_000, null);
    expect(await forecast()).toMatchObject({ status: "unknown", current: 0, firstShortDate: null });
    const { getCheckingBalance } = await import("@/lib/account-balances");
    expect((await getCheckingBalance("2026-12-01", "2026-12-15")).balance).toBeNull();
  });

  it("judges the money once every account has one", async () => {
    await seed(500_000, 100_000);
    expect(await forecast()).toMatchObject({ status: "critical", current: 600_000, firstShortDate: "2026-12-21" });
  });
});
