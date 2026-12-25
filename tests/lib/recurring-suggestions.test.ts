// The recurring detector's database half (lib/recurring-suggestions.ts) against a real
// temporary database: suggestions are stored (a curated match too: nothing becomes an
// item without the user), Accept links the payments, Not a bill keeps a series from coming back, and an
// incremental run only re-tests the counterparties it was given.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { migrateTestDb, clearFixtures, removeTestDb } from "../helpers/test-db";
import { carInsurance, groceries, salary, series, water } from "../helpers/recurring-fixtures";
import type { DetectTransaction } from "@/lib/recurring-detect";

vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 9, 15, 12));

/** Inserts fixture transactions (and their merchants); returns the new ids by fixture id. */
async function insert(rows: DetectTransaction[]): Promise<number[]> {
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const merchantIds = new Map<number, number>();
  const ids: number[] = [];
  for (const r of rows) {
    let merchantId: number | null = null;
    if (r.merchantId != null) {
      merchantId = merchantIds.get(r.merchantId) ?? null;
      if (merchantId == null) {
        const name = r.merchantName ?? `Merchant ${r.merchantId}`;
        const [m] = await db.insert(s.merchants).values({ name, normalizedKey: name.toLowerCase().replace(/[^a-z0-9]/g, "") }).returning();
        merchantId = m.id;
        merchantIds.set(r.merchantId, m.id);
      }
    }
    const [t] = await db.insert(s.transactions).values({
      date: r.date, direction: r.direction, type: r.direction === "income" ? "inkomen" : "variabel",
      amount: Math.abs(r.amount), description: r.description, merchantId, counterAccount: r.counterAccount ?? null,
    }).returning();
    ids.push(t.id);
  }
  return ids;
}

const netflix = () =>
  series({
    merchantId: 50,
    merchantName: "Netflix",
    description: "NETFLIX.COM",
    dates: ["2026-05-08", "2026-06-08", "2026-07-08", "2026-08-08", "2026-09-08", "2026-10-08"],
    amounts: 13.99,
  });

let groceryIds: number[] = [];
let waterIds: number[] = [];

beforeAll(async () => {
  migrateTestDb();
  await clearFixtures();
  await insert(salary());
  await insert(netflix());
  groceryIds = await insert(groceries());
  waterIds = await insert(water());
});

afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});

describe("detectRecurringSuggestions", () => {
  it("stores every candidate as a suggestion, a curated high-confidence match too", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { detectRecurringSuggestions, listPendingSuggestions } = await import("@/lib/recurring-suggestions");

    expect(await detectRecurringSuggestions()).toEqual({ suggested: 3 });

    const pending = await listPendingSuggestions();
    expect(pending.map((p) => p.name).sort()).toEqual(["Acme BV", "Netflix", "Waterbedrijf Noord"]);
    expect(pending.find((p) => p.name === "Netflix")).toMatchObject({ type: "subscription", frequency: "monthly", occurrences: 6 });

    // Nothing is added without the user, and nothing goes in the change log.
    expect(await db.select().from(s.recurringItems)).toHaveLength(0);
    expect((await db.select().from(s.transactions)).every((t) => t.recurringItemId == null)).toBe(true);
    const log = await db.select().from(s.activityLog);
    expect(log.map((e) => e.kind)).not.toContain("recurringDetected");
  });

  it("Accept on a curated suggestion makes the item and links its payments", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { acceptSuggestion, listPendingSuggestions } = await import("@/lib/recurring-suggestions");
    const netflix = (await listPendingSuggestions()).find((p) => p.name === "Netflix")!;

    expect(await acceptSuggestion(netflix.id)).toBe(true);
    const [item] = await db.select().from(s.recurringItems).where(eq(s.recurringItems.name, "Netflix"));
    expect(item).toMatchObject({ type: "subscription", source: "auto", active: true, frequency: "monthly" });
    const linked = await db.select().from(s.transactions);
    expect(linked.filter((t) => t.recurringItemId === item.id)).toHaveLength(6);
  });

  it("Accept makes the item with the detected rhythm and links its payments", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { acceptSuggestion, listPendingSuggestions } = await import("@/lib/recurring-suggestions");
    const water = (await listPendingSuggestions()).find((p) => p.name === "Waterbedrijf Noord")!;

    expect(await acceptSuggestion(water.id)).toBe(true);
    const [item] = await db.select().from(s.recurringItems).where(eq(s.recurringItems.name, "Waterbedrijf Noord"));
    expect(item).toMatchObject({ frequency: "quarterly", startDate: "2025-11-08", dueDay: 8, matchAmount: 54.2, active: true });
    const rows = await db.select().from(s.transactions);
    expect(rows.filter((t) => waterIds.includes(t.id)).every((t) => t.recurringItemId === item.id)).toBe(true);
    // Accepting twice does nothing.
    expect(await acceptSuggestion(water.id)).toBe(false);
  });

  it("Not a bill keeps the series from coming back", async () => {
    const { detectRecurringSuggestions, listPendingSuggestions, rejectSuggestion } = await import("@/lib/recurring-suggestions");
    const acme = (await listPendingSuggestions()).find((p) => p.name === "Acme BV")!;
    expect(await rejectSuggestion(acme.id)).toBe(true);

    expect(await detectRecurringSuggestions()).toEqual({ suggested: 0 });
    expect(await listPendingSuggestions()).toEqual([]);
  });

  it("an incremental run only tests the counterparties it touched", async () => {
    const { detectRecurringSuggestions, listPendingSuggestions } = await import("@/lib/recurring-suggestions");
    await insert(carInsurance());
    // Groceries touched: nothing to find there, and the insurance isn't looked at.
    expect(await detectRecurringSuggestions(groceryIds.slice(0, 1))).toEqual({ suggested: 0 });
    expect(await listPendingSuggestions()).toEqual([]);
    // A full run finds it.
    expect(await detectRecurringSuggestions()).toEqual({ suggested: 1 });
  });

  it("does not suggest what an existing item already names, paused or starting later, gateway prefixes included", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { detectRecurringSuggestions, listPendingSuggestions, nameCoversText } = await import("@/lib/recurring-suggestions");
    const { recurringItemPatterns } = await import("@/lib/recurring-patterns");
    expect(nameCoversText("Netflix", ["PAYU*NETFLIX"])).toBe(true);
    expect(nameCoversText("Netflix", ["NETFLIXER"])).toBe(false);
    expect(recurringItemPatterns({ matchPattern: "netflix" })).toEqual(["netflix"]);

    await insert(series({
      merchantId: 60,
      merchantName: "PAYU*SPOTIFY",
      description: "PAYU*SPOTIFY",
      dates: ["2026-05-05", "2026-06-05", "2026-07-05", "2026-08-05", "2026-09-05", "2026-10-05"],
      amounts: 19900,
    }));
    await db.insert(s.recurringItems).values({
      name: "Spotify", type: "subscription", amount: 19900, frequency: "monthly", dueDay: 5,
      startDate: "2026-11-05", active: false, dismissed: false,
    });
    expect(await detectRecurringSuggestions()).toEqual({ suggested: 0 });
    expect((await listPendingSuggestions()).map((p) => p.name)).not.toContain("Spotify");
  });
});

describe("accepting a suggestion whose item starts later", () => {
  it("keeps the price the owner gave it", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { detectRecurringSuggestions, listPendingSuggestions, acceptSuggestion } = await import("@/lib/recurring-suggestions");
    await clearFixtures();
    await insert(netflix());
    await detectRecurringSuggestions();
    const [pending] = await listPendingSuggestions();
    const [item] = await db.insert(s.recurringItems).values({ name: pending.name, type: "subscription", amount: 15.99, frequency: "monthly", startDate: "2026-11-08", active: false }).returning();

    expect(await acceptSuggestion(pending.id)).toBe(true);

    const [after] = await db.select().from(s.recurringItems).where(eq(s.recurringItems.id, item.id));
    expect(after).toMatchObject({ amount: 15.99, active: true });
  });
});
