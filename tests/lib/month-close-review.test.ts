// Cases found in review: month settings changed after closing, and the real leg of a
// hand-picked transfer arriving once its generated counterpart is locked.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2027, 0, 5, 12));

async function load() {
  const { db } = await import("@/db");
  return { db, s: await import("@/db/schema"), monthClose: await import("@/lib/month-close"), lock: await import("@/lib/month-lock") };
}

beforeAll(migrateTestDb);
afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});
beforeEach(async () => {
  const { db, s } = await load();
  await db.delete(s.monthClosures);
  await clearFixtures();
  await db.delete(s.appSettings);
});

describe("month settings changed after closing", () => {
  it("widens the closed range so the days the month now spans are locked too", async () => {
    const { db, s, monthClose, lock } = await load();
    await monthClose.closeMonth("2026-12", null);
    await db.insert(s.appSettings).values({ key: "month_start_day", value: "15" });
    await lock.extendClosedRanges();
    expect(await lock.isDateMonthClosed("2027-01-10")).toBe(true);
    // Nothing that was locked opens again.
    expect(await lock.isDateMonthClosed("2026-12-01")).toBe(true);
  });
});

describe("the real leg of a transfer whose counterpart is locked", () => {
  it("is reported as locked and not counted a second time", async () => {
    const { db, s, monthClose } = await load();
    const [original] = await db
      .insert(s.transactions)
      .values({ date: "2026-11-30", direction: "expense", type: "variabel", amount: 50, description: "Traspaso", account: "A1", isManualTransfer: true, source: "manual" })
      .returning();
    await db.insert(s.transactions).values({ date: "2026-11-30", direction: "income", type: "inkomen", amount: 50, description: "Traspaso", account: "A2", isManualTransfer: true, source: "manual_counterpart", transferPairId: original!.id });
    await monthClose.closeMonth("2026-11", null);

    const { importParsedRows } = await import("@/lib/import-rows");
    const result = await importParsedRows(
      [{ date: "2026-12-02", name: "Traspaso", account: "A2", counterAccount: "", code: "", direction: "income" as const, amount: 50, type: "", description: "Traspaso", hash: "leg-1" }],
      { source: "bank" },
    );
    expect(result).toMatchObject({ imported: 0, locked: 1 });
    expect((await db.select().from(s.transactions)).length).toBe(2);
  });
});
