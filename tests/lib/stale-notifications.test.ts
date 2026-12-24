// Stale unread notifications are withdrawn when their condition stops holding; read ones
// stay as history. The job uses the same function after gathering today's notices.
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

  it("withdraws an unread forecast shortfall when the projection recovers, but keeps read notices", async () => {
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
    // While the projection stays under the line its current episode is retained.
    expect(await withdrawStaleNotices([], ["forecastShortfall|2026-12#2"])).toBe(0);
    // Once it recovers, the unread one is withdrawn; the read one remains history.
    expect(await withdrawStaleNotices([])).toBe(1);
    const left = (await listNotifications(userId, "en")).items;
    expect(left).toHaveLength(1);
    expect(left[0].read).toBe(true);
    const rows = await db.select({ subject: notifications.subject }).from(notifications);
    expect(rows.map((r) => r.subject)).toEqual(["2026-12#1"]);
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
