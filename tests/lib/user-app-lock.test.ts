// The passcode belongs to a person: setting it never locks anybody else, and the old
// household-wide one moves to the administrator.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type Database from "better-sqlite3";
import { migrateTestDb, removeTestDb } from "../helpers/test-db";
import { ensureUserAppLocks } from "@/lib/user-app-lock-sql";

let signedIn = 0;
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => ({ id: signedIn, onboardingComplete: true }) }));

async function load() {
  const { db } = await import("@/db");
  return { db, sqlite: (db as unknown as { $client: Database.Database }).$client, s: await import("@/db/schema") };
}
let owner = 0;
let partner = 0;

beforeAll(async () => {
  migrateTestDb();
  const { db, s } = await load();
  [owner, partner] = (await db.insert(s.users).values([
    { email: "uno@example.test", name: "Uno", passwordHash: "x", isAdmin: true },
    { email: "dos@example.test", name: "Dos", passwordHash: "x" },
  ]).returning()).map((u) => u.id);
});
afterAll(removeTestDb);

describe("the app lock", () => {
  it("moves the household passcode to the administrator, once", async () => {
    const { db, sqlite, s } = await load();
    const bcrypt = (await import("bcryptjs")).default;
    await db.insert(s.appSettings).values([
      { key: "app_lock_enabled", value: "1" },
      { key: "app_lock_pin_hash", value: await bcrypt.hash("1234", 4) },
      { key: "app_lock_pin_length", value: "4" },
    ]);
    ensureUserAppLocks(sqlite);
    ensureUserAppLocks(sqlite);
    const { getAppLockConfig } = await import("@/lib/app-settings");
    expect(await getAppLockConfig(owner)).toMatchObject({ enabled: true, pinLength: 4 });
    expect(await getAppLockConfig(partner)).toMatchObject({ enabled: false });
    expect((await db.select().from(s.appSettings)).filter((r) => r.key.startsWith("app_lock_"))).toEqual([]);
  });

  it("checks each person's own passcode", async () => {
    const { setPinAction, setAppLockEnabledAction, verifyPinAction } = await import("@/app/actions/app-lock");
    signedIn = partner;
    await setPinAction("5678");
    await setAppLockEnabledAction(true);
    expect(await verifyPinAction("5678")).toEqual({ valid: true });
    expect(await verifyPinAction("1234")).toEqual({ valid: false });
    signedIn = owner;
    expect(await verifyPinAction("1234")).toEqual({ valid: true });
    expect(await verifyPinAction("5678")).toEqual({ valid: false });
  });
});
