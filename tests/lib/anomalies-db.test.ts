import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 11, 25, 12));

let userId = 0;

beforeAll(async () => {
  migrateTestDb();
  const { db } = await import("@/db");
  const { users } = await import("@/db/schema");
  const [user] = await db
    .insert(users)
    .values({ email: "anomalies@example.test", name: "Tester", passwordHash: "x", onboardingComplete: true })
    .returning();
  userId = user.id;
});

afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});

describe("anomalies persistence and notifications", () => {
  it("excludes transfers, splits, reimbursements, and excluded rows when loading from SQLite", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { getActiveAnomalies } = await import("@/lib/anomalies");
    await db.delete(s.anomalyDismissals);
    await db.delete(s.transactionSplits);
    await db.delete(s.transactions);
    await db.delete(s.categories);

    const [cat] = await db.insert(s.categories).values({ name: "General", group: "wants" }).returning();
    await db.insert(s.transactions).values([
      // Real double charge: must be reported.
      { date: "2026-12-20", direction: "expense", type: "variabel", amount: 55, description: "Harbor Shop", account: "ACC-1", source: "manual" },
      { date: "2026-12-21", direction: "expense", type: "variabel", amount: 55, description: "Harbor Shop", account: "ACC-1", source: "manual" },
      // Manual transfers: excluded.
      { date: "2026-12-20", direction: "expense", type: "variabel", amount: 500, description: "Move", account: "ACC-1", isManualTransfer: true, source: "manual" },
      { date: "2026-12-20", direction: "expense", type: "variabel", amount: 500, description: "Move", account: "ACC-1", isManualTransfer: true, source: "manual" },
      // Reimbursements: excluded.
      { date: "2026-12-20", direction: "expense", type: "variabel", amount: 70, description: "Refunded", account: "ACC-1", isReimbursement: true, source: "manual" },
      { date: "2026-12-20", direction: "expense", type: "variabel", amount: 70, description: "Refunded", account: "ACC-1", isReimbursement: true, source: "manual" },
      // Excluded from reports: excluded.
      { date: "2026-12-20", direction: "expense", type: "variabel", amount: 90, description: "Hidden", account: "ACC-1", excludeFromReports: true, source: "manual" },
      { date: "2026-12-20", direction: "expense", type: "variabel", amount: 90, description: "Hidden", account: "ACC-1", excludeFromReports: true, source: "manual" },
    ]);
    const [splitA, splitB] = await db
      .insert(s.transactions)
      .values([
        { date: "2026-12-20", direction: "expense", type: "variabel", amount: 80, description: "Split Shop", account: "ACC-1", source: "manual" },
        { date: "2026-12-20", direction: "expense", type: "variabel", amount: 80, description: "Split Shop", account: "ACC-1", source: "manual" },
      ])
      .returning();
    await db.insert(s.transactionSplits).values([
      { transactionId: splitA.id, amount: 40, categoryId: cat.id, position: 0 },
      { transactionId: splitA.id, amount: 40, categoryId: cat.id, position: 1 },
      { transactionId: splitB.id, amount: 40, categoryId: cat.id, position: 0 },
      { transactionId: splitB.id, amount: 40, categoryId: cat.id, position: 1 },
    ]);

    const active = await getActiveAnomalies({ today: "2026-12-25" });
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({ kind: "doubleCharge", name: "Harbor Shop", amount: 55 });
  });

  it("persists dismissals, hides matching notices immediately, and rejects invalid keys", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { dismissAnomaly, getActiveAnomalies } = await import("@/lib/anomalies");
    const { listNotifications, runNotificationChecks, writeNotice } = await import("@/lib/notifications");
    await db.delete(s.notifications);
    await db.delete(s.anomalyDismissals);

    expect(await dismissAnomaly("bad-key", "doubleCharge", userId)).toBe(false);
    expect(await dismissAnomaly("unusualAmount:1", "doubleCharge", userId)).toBe(false);

    const activeBefore = await getActiveAnomalies({ today: "2026-12-25" });
    expect(activeBefore).toHaveLength(1);
    const finding = activeBefore[0];

    await runNotificationChecks();
    expect((await listNotifications(userId, "es")).items.map((n) => n.kind)).toContain("possibleDoubleCharge");

    expect(await dismissAnomaly(finding.key, finding.kind, userId)).toBe(true);
    expect(await getActiveAnomalies({ today: "2026-12-25" })).toEqual([]);
    expect((await listNotifications(userId, "es")).items.map((n) => n.kind)).not.toContain("possibleDoubleCharge");

    // The hidden row remains in DB so the same subject is never pushed twice.
    const repeat = await writeNotice(
      userId,
      {
        kind: "possibleDoubleCharge",
        subject: finding.key,
        params: { name: "Harbor Shop", amount: 55, date: "2026-12-21", previousDate: "2026-12-20", sameDay: "no" },
        href: finding.href,
      },
      "2026-12-25",
    );
    expect(repeat).toBeNull();
  });

  it("does not withdraw existing anomaly notices when anomaly detection throws", async () => {
    const anomaliesModule = await import("@/lib/anomalies");
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { countUnreadNotifications, runNotificationChecks, writeNotice } = await import("@/lib/notifications");
    await db.delete(s.notifications);
    await db.delete(s.anomalyDismissals);

    await writeNotice(
      userId,
      {
        kind: "unusualAmount",
        subject: "unusualAmount:999",
        params: { name: "Market", amount: 200, referenceAmount: 50, pct: 300 },
        href: "/transactions?direction=expense",
      },
      "2026-12-25",
    );
    expect(await countUnreadNotifications(userId)).toBe(1);

    const spy = vi.spyOn(anomaliesModule, "getActiveAnomalies").mockRejectedValueOnce(new Error("boom"));
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await runNotificationChecks();
      expect(await countUnreadNotifications(userId)).toBe(1);
    } finally {
      spy.mockRestore();
      warnSpy.mockRestore();
    }
  });
});
