// A subscription that has not started yet keeps its price in the Forecast's Recurring
// card, marked "from <date>", while the plan for this month still costs zero.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("next-intl/server", () => ({ getLocale: async () => "en", getTranslations: async () => (key: string) => key }));
vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 11, 24, 12));

beforeAll(async () => {
  migrateTestDb();
  await clearFixtures();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  await db.insert(s.recurringItems).values({
    name: "Netflix",
    type: "subscription",
    amount: 39_900,
    frequency: "monthly",
    dueDay: 15,
    startDate: "2027-01-15",
    active: true,
  });
});
afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});

describe("a not-yet-started subscription", () => {
  it("has amount for the month but shows the price from its start date", async () => {
    const { loadForecast } = await import("@/app/forecast/load-forecast");
    const { amountFor, displayAmountFor } = await import("@/app/forecast/plan-amounts");
    const { getRecurringNextDates } = await import("@/lib/bill-status");
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const forecast = await loadForecast("2026-12");
    const item = forecast.items.find((i) => i.name === "Netflix")!;
    expect(item).toMatchObject({ defaultAmount: 39_900, startsOn: "2027-01-15" });
    // This month's plan still costs zero (the subscription has not started).
    expect(amountFor(item, "2026-12")).toBe(0);
    // What the Recurring card shows, with the start note and included in its total.
    const dec = displayAmountFor(item, "2026-12", forecast.months["2026-12"].to);
    expect(dec).toEqual({ amount: 39_900, notStarted: true, startsOn: "2027-01-15" });
    const jan = displayAmountFor(item, "2027-01", forecast.months["2027-01"].to);
    expect(jan).toEqual({ amount: 39_900, notStarted: false, startsOn: "2027-01-15" });
    const [row] = await db.select().from(s.recurringItems);
    expect(await getRecurringNextDates([row], { defaultStartDay: 1, overrides: {}, weekendRollback: false })).toEqual({ [row.id]: "2027-01-15" });
  });
});
