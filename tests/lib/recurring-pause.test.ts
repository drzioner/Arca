// A paused item is never a coming charge, and an item that has not started yet is not
// "paused": pausing it has to stick.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";
import { isRecurringPaused } from "@/lib/recurring-status";

vi.mock("@/lib/auth", () => ({ requireAuth: async () => null, getCurrentUser: async () => ({ id: 1 }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next-intl/server", () => ({ getLocale: async () => "en", getTranslations: async () => (key: string) => key }));
vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 11, 24, 12));

const FM = { defaultStartDay: 1, overrides: {}, weekendRollback: false };
let id = 0;

beforeAll(migrateTestDb);
afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});
beforeEach(async () => {
  await clearFixtures();
  const { db } = await import("@/db");
  const { recurringItems } = await import("@/db/schema");
  id = (await db.insert(recurringItems).values({ name: "Streaming", type: "subscription", amount: 39_900, frequency: "monthly", dueDay: 27, startDate: "2026-12-27", active: false }).returning())[0]!.id;
});

async function patch(body: Record<string, unknown>) {
  const { PATCH } = await import("@/app/api/recurring/route");
  const { NextRequest } = await import("next/server");
  const res = await PATCH(new NextRequest("http://test/api/recurring", { method: "PATCH", body: JSON.stringify({ id, ...body }) }));
  expect(res.status).toBe(200);
  return res.json() as Promise<{ active: boolean; paused: boolean }>;
}

async function listed() {
  const { getBillStatuses, UPCOMING_TYPES } = await import("@/lib/bill-status");
  const { getCashFlowForecast } = await import("@/lib/cash-flow-forecast");
  const bills = await getBillStatuses("2026-12", FM, UPCOMING_TYPES);
  const forecast = await getCashFlowForecast(FM);
  return { bills: bills.length, forecast: forecast.events.filter((e) => e.recurringItemId === id).length };
}

describe("an item that has not started", () => {
  it("is coming, and not shown as paused", async () => {
    expect((await listed()).forecast).toBeGreaterThan(0);
    expect((await listed()).bills).toBe(1);
    expect(isRecurringPaused({ active: false, paused: false, startDate: "2026-12-27" })).toBe(false);
  });

  it("can be paused, leaving every upcoming list", async () => {
    expect(await patch({ paused: true })).toMatchObject({ paused: true, active: false });
    expect(await listed()).toEqual({ bills: 0, forecast: 0 });
  });

  it("stays waiting for its date when resumed", async () => {
    await patch({ paused: true });
    expect(await patch({ paused: false })).toMatchObject({ paused: false, active: false });
    expect((await listed()).bills).toBe(1);
  });

  it("does not become paused when another field is saved", async () => {
    expect(await patch({ notes: "x" })).toMatchObject({ paused: false });
  });
});
