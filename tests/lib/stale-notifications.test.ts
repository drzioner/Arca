// Stale notifications are withdrawn when their condition stops holding, read ones too:
// unread rows are deleted and read rows hidden so none keeps stating an old condition.
// The job uses the same function after gathering today's notices.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 11, 24, 12));

let userId = 0;

beforeAll(async () => {
  migrateTestDb();
  const { db } = await import("@/db");
  const { users } = await import("@/db/schema");
  const [user] = await db
    .insert(users)
    .values({ email: "stale@example.test", name: "Stale", passwordHash: "x", onboardingComplete: true })
    .returning();
  userId = user.id;
});

afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});

describe("withdrawing stale notifications", () => {
  it("removes an unread bill notice once it is no longer in today's notices, and keeps a live one", async () => {
    const { db } = await import("@/db");
    const { notifications } = await import("@/db/schema");
    const { listNotifications, withdrawStaleNotices, writeNotice, countUnreadNotifications } = await import("@/lib/notifications");
    await db.delete(notifications);
    const bill = {
      kind: "billDueSoon" as const,
      subject: "7:2026-12-27",
      params: { name: "Gimnasio", amount: 90_000, date: "2026-12-27", days: 3 },
      href: "/transactions/upcoming",
    };
    await writeNotice(userId, bill, "2026-12-24");
    expect(await countUnreadNotifications(userId)).toBe(1);

    // While the bill is still in today's notices, it stays.
    expect(await withdrawStaleNotices([bill])).toBe(0);
    expect(await countUnreadNotifications(userId)).toBe(1);

    // Paused/paid/deleted: no draft for it, so the unread notice is withdrawn.
    expect(await withdrawStaleNotices([])).toBe(1);
    expect((await listNotifications(userId, "en")).items).toEqual([]);
    expect(await countUnreadNotifications(userId)).toBe(0);
  });

  it("withdraws an unread forecast shortfall when the projection recovers, and hides read ones too", async () => {
    const { db } = await import("@/db");
    const { notifications } = await import("@/db/schema");
    const { listNotifications, markNotificationRead, withdrawStaleNotices, writeNotice } = await import("@/lib/notifications");
    await db.delete(notifications);
    const shortfall = {
      kind: "forecastShortfall" as const,
      subject: "2026-12#1",
      params: { threshold: 500, amount: -120, date: "2026-12-27" },
      href: "/forecast",
    };
    const readOne = await writeNotice(userId, shortfall, "2026-12-24");
    await markNotificationRead(userId, readOne!.id);
    const unread = await writeNotice(userId, { ...shortfall, subject: "2026-12#2" }, "2026-12-24");
    expect(unread).not.toBeNull();
    // While the projection stays under the line its current episode is retained; the
    // earlier episode's read notice is hidden at once.
    expect(await withdrawStaleNotices([], ["forecastShortfall|2026-12#2"])).toBe(1);
    // Once it recovers the unread one is deleted too.
    expect(await withdrawStaleNotices([])).toBe(1);
    expect((await listNotifications(userId, "en")).items).toEqual([]);
    const rows = await db.select({ subject: notifications.subject, clearedAt: notifications.clearedAt }).from(notifications);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ subject: "2026-12#1" });
    expect(rows[0].clearedAt).not.toBeNull();
  });

  it("hides a superseded budget notice instead of deleting it, so the same period never pushes it twice", async () => {
    const { db } = await import("@/db");
    const { notifications } = await import("@/db/schema");
    const { listNotifications, withdrawStaleNotices, writeNotice, countUnreadNotifications } = await import("@/lib/notifications");
    await db.delete(notifications);
    // The subject names the budget period, so it stays the same all month.
    const near = {
      kind: "budgetNearLimit" as const,
      subject: "3:2026-12-01",
      params: { name: "Mercado", limit: 500_000, spent: 400_000, left: 100_000, pct: 80 },
      href: "/budget",
    };
    const exceeded = {
      kind: "budgetExceeded" as const,
      subject: "3:2026-12-01",
      params: { name: "Mercado", limit: 500_000, over: 50_000 },
      href: "/budget",
    };
    expect(await writeNotice(userId, near, "2026-12-24")).not.toBeNull();
    // The spend passes the budget: budgetExceeded supersedes the near-limit notice.
    expect(await writeNotice(userId, exceeded, "2026-12-24")).not.toBeNull();
    expect(await withdrawStaleNotices([exceeded])).toBe(1);
    expect((await listNotifications(userId, "en")).items.map((i) => i.kind)).toEqual(["budgetExceeded"]);
    // The unread near-limit row was hidden, not deleted — it still counts as announced.
    const rows = await db.select({ kind: notifications.kind, subject: notifications.subject, clearedAt: notifications.clearedAt }).from(notifications);
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.kind === "budgetNearLimit")?.clearedAt).not.toBeNull();
    // The spend drops back into the near-limit range: neither kind is pushed a second
    // time for the same period — the hidden rows keep counting as announced.
    expect(await withdrawStaleNotices([near])).toBe(1);
    expect(await writeNotice(userId, near, "2026-12-24")).toBeNull();
    expect(await writeNotice(userId, exceeded, "2026-12-24")).toBeNull();
    expect(await countUnreadNotifications(userId)).toBe(0);
  });

  it("the notification job withdraws an unread bill notice after the bill is paused", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { notifications, recurringItems } = s;
    await db.delete(notifications);
    await db.delete(recurringItems);
    const [bill] = await db
      .insert(recurringItems)
      .values({ name: "Gimnasio", type: "bill", amount: 90_000, frequency: "monthly", dueDay: 25, startDate: "2026-12-25" })
      .returning();
    const { runNotificationChecks, countUnreadNotifications } = await import("@/lib/notifications");
    await runNotificationChecks();
    expect(await countUnreadNotifications(userId)).toBe(1);
    await db.update(recurringItems).set({ paused: true, active: false }).where((await import("drizzle-orm")).eq(recurringItems.id, bill.id));
    await runNotificationChecks();
    expect(await countUnreadNotifications(userId)).toBe(0);
  });
});
