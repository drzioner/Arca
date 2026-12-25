// An invited member is a non-admin, whether they still carry the invite token or
// reopened /register with a session. They only set up their own account; the household
// settings and the global app lock stay closed to them while they are onboarding.
import fs from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { migrateTestDb, removeTestDb } from "../helpers/test-db";

const jar = vi.hoisted(() => new Map<string, string>());

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string) => void jar.delete(name),
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));

const MEMBER_TOKEN = "member-session-token";
const ADMIN_TOKEN = "admin-session-token";
const INVITED_EMAIL = "invited@example.test";
const ADMIN_EMAIL = "owner@example.test";

beforeAll(async () => {
  migrateTestDb();
  const { db } = await import("@/db");
  const { sessions, users } = await import("@/db/schema");
  const rows = await db
    .insert(users)
    .values([
      { email: ADMIN_EMAIL, name: "Owner", passwordHash: "x", isAdmin: true, onboardingComplete: true },
      { email: INVITED_EMAIL, name: "Invited", passwordHash: "x", isAdmin: false, onboardingComplete: false },
    ])
    .returning({ id: users.id, email: users.email });
  const member = rows.find((r) => r.email === INVITED_EMAIL)!;
  const admin = rows.find((r) => r.email === ADMIN_EMAIL)!;
  const expiresAt = new Date(Date.now() + 60_000).toISOString();
  await db.insert(sessions).values([
    { id: MEMBER_TOKEN, userId: member.id, expiresAt },
    { id: ADMIN_TOKEN, userId: admin.id, expiresAt },
  ]);
});
beforeEach(() => jar.clear());
afterAll(() => removeTestDb());

describe("who the wizard treats as invited", () => {
  it("is an invite token or a signed-in non-admin, server-side", async () => {
    const { isInvited, onboardingInvitee } = await import("@/lib/onboarding-access");
    expect(isInvited("token", null)).toBe(true);
    expect(isInvited(null, { isAdmin: false })).toBe(true);
    expect(isInvited(null, { isAdmin: true })).toBe(false);
    expect(isInvited(null, null)).toBe(false);
    expect(onboardingInvitee({ isAdmin: false, onboardingComplete: false })).toBe(true);
    expect(onboardingInvitee({ isAdmin: false, onboardingComplete: true })).toBe(false);
    expect(onboardingInvitee({ isAdmin: true, onboardingComplete: false })).toBe(false);
  });

  it("drives the register page and the wizard from that value", () => {
    const page = fs.readFileSync("src/app/register/page.tsx", "utf8");
    const wizard = fs.readFileSync("src/app/register/onboarding-wizard.tsx", "utf8");
    expect(page).toContain("isInvited(inviteToken, user)");
    expect(page).toContain("invited={invited}");
    expect(wizard).toContain("const steps = invited ? INVITE_STEPS : STEPS;");
    expect(wizard).toContain("if (invited) return forward();");
  });
});

describe("a non-admin mid-onboarding cannot write household settings", () => {
  it("cannot set the household budget strategy", async () => {
    jar.set("session_token", MEMBER_TOKEN);
    const { POST } = await import("@/app/api/settings/route");
    const res = await POST(
      new NextRequest("http://arca.test/api/settings", {
        method: "POST",
        body: JSON.stringify({ key: "budget_strategy", value: JSON.stringify({ nodig: 50, schulden: 10, willen: 30, sparen: 10 }) }),
      }),
    );
    expect(res.status).toBe(403);
    const { db } = await import("@/db");
    const { appSettings } = await import("@/db/schema");
    const rows = await db.select().from(appSettings).where(eq(appSettings.key, "budget_strategy"));
    expect(rows).toHaveLength(0);
  });

  it("sets only their own app lock, never the household's", async () => {
    jar.set("session_token", MEMBER_TOKEN);
    const { setAppLockEnabledAction, setPinAction } = await import("@/app/actions/app-lock");
    expect(await setPinAction("1234")).toEqual({});
    expect(await setAppLockEnabledAction(true)).toEqual({});
    const { db } = await import("@/db");
    const { appSettings, userAppLocks } = await import("@/db/schema");
    expect(await db.select().from(appSettings).where(eq(appSettings.key, "app_lock_enabled"))).toHaveLength(0);
    expect(await db.select().from(userAppLocks)).toHaveLength(1);
  });

  it("cannot add a household bill or import into the household", async () => {
    jar.set("session_token", MEMBER_TOKEN);
    const recurring = await import("@/app/api/recurring/route");
    const res = await recurring.POST(
      new NextRequest("http://arca.test/api/recurring", {
        method: "POST",
        body: JSON.stringify({ name: "Sneaky", type: "bill", amount: 10, frequency: "monthly" }),
      }),
    );
    expect(res.status).toBe(403);
    const { POST: importPost } = await import("@/app/api/import/route");
    const form = new FormData();
    form.append("file", new File(["date,name,amount\n"], "empty.csv", { type: "text/csv" }));
    const imported = await importPost(new NextRequest("http://arca.test/api/import", { method: "POST", body: form }));
    expect(imported.status).toBe(403);
  });

  it("lets the admin write the household settings", async () => {
    jar.set("session_token", ADMIN_TOKEN);
    const { POST } = await import("@/app/api/settings/route");
    const res = await POST(
      new NextRequest("http://arca.test/api/settings", {
        method: "POST",
        body: JSON.stringify({ key: "budget_strategy", value: JSON.stringify({ nodig: 50, schulden: 10, willen: 30, sparen: 10 }) }),
      }),
    );
    expect(res.status).toBe(200);
  });
});
