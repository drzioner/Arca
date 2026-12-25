// The sign-in actions against a throwaway database: where they may redirect to, how many
// wrong passwords they take, and that their messages come from the translations. Only
// Next's request plumbing is mocked.
import fs from "node:fs";
import bcrypt from "bcryptjs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { migrateTestDb, removeTestDb } from "../helpers/test-db";
import { MAX_FAILURES_PER_EMAIL, resetLoginAttempts } from "@/lib/login-attempts";
import { generateTotpSecret } from "@/lib/totp";

const jar = vi.hoisted(() => new Map<string, string>());
const verifyTotp = vi.hoisted(() => vi.fn(() => true));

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
// The Spanish texts, so a text that skips the translations stands out.
vi.mock("next-intl/server", async () => {
  const { createTranslator } = await import("next-intl");
  const messages = JSON.parse(fs.readFileSync("messages/es.json", "utf8"));
  return { getTranslations: async (namespace: string) => createTranslator({ locale: "es", messages, namespace }) };
});
vi.mock("@/lib/totp", async (original) => ({ ...(await original<typeof import("@/lib/totp")>()), verifyTotpCode: verifyTotp }));

const es = JSON.parse(fs.readFileSync("messages/es.json", "utf8"));
const PASSWORD = "an-invented-password";
const EMAIL = "robin@example.test";
const MFA_EMAIL = "sam@example.test";

beforeAll(async () => {
  migrateTestDb();
  const { db } = await import("@/db");
  const { users } = await import("@/db/schema");
  const passwordHash = await bcrypt.hash(PASSWORD, 10);
  await db.insert(users).values([
    { email: EMAIL, name: "Robin", passwordHash, onboardingComplete: true },
    { email: MFA_EMAIL, name: "Sam", passwordHash, onboardingComplete: true, totpEnabled: true, totpSecret: generateTotpSecret() },
  ]);
});
beforeEach(() => {
  jar.clear();
  resetLoginAttempts();
  verifyTotp.mockReturnValue(true);
});
afterAll(() => removeTestDb());

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.append(key, value);
  return data;
}

async function login(email: string, password: string, next = "") {
  const { loginAction } = await import("@/app/actions/auth");
  return loginAction(form({ email, password, next }));
}

describe("where sign-in goes", () => {
  it("follows a path of the app", async () => {
    await expect(login(EMAIL, PASSWORD, "/settings?panel=import")).rejects.toThrow("redirect:/settings?panel=import");
  });

  it.each(["https://evil.test/", "//evil.test", "/\\evil.test"])("never leaves the app for %s", async (next) => {
    await expect(login(EMAIL, PASSWORD, next)).rejects.toThrow(/^redirect:\/$/);
  });

  it("never leaves the app after the second step either", async () => {
    const { verifyMfaAction } = await import("@/app/actions/auth");
    const { db } = await import("@/db");
    const { mfaChallenges } = await import("@/db/schema");
    expect(await login(MFA_EMAIL, PASSWORD, "//evil.test")).toEqual({ mfaRequired: true });
    expect((await db.select().from(mfaChallenges)).map((row) => row.redirectTo)).toEqual(["/"]);
    // A challenge stored by an older version is checked too.
    await db.update(mfaChallenges).set({ redirectTo: "//evil.test" });
    await expect(verifyMfaAction(form({ code: "123456" }))).rejects.toThrow(/^redirect:\/$/);
  });
});

describe("the limit on wrong passwords", () => {
  it.each([EMAIL, "nobody@example.test"])("refuses %s after ten, also with the right password", async (email) => {
    const compare = vi.spyOn(bcrypt, "compare");
    for (let i = 0; i < MAX_FAILURES_PER_EMAIL; i++) expect(await login(email, "wrong")).toEqual({ error: es.auth.errors.invalidCredentials });
    // The same work for an email without an account, so the time does not tell.
    expect(compare).toHaveBeenCalledTimes(MAX_FAILURES_PER_EMAIL);
    for (const [, hash] of compare.mock.calls) expect(bcrypt.getRounds(hash)).toBe(10);
    expect(await login(email, PASSWORD)).toEqual({ error: es.auth.errors.tooManyLogins });
    expect(await login(email.toUpperCase(), PASSWORD)).toEqual({ error: es.auth.errors.tooManyLogins });
    expect(compare).toHaveBeenCalledTimes(MAX_FAILURES_PER_EMAIL);
    compare.mockRestore();
  });

  it("holds when the guesses arrive at the same time", async () => {
    const answers = await Promise.all(Array.from({ length: MAX_FAILURES_PER_EMAIL + 5 }, () => login(EMAIL, "wrong")));
    expect(answers.filter((answer) => answer.error === es.auth.errors.tooManyLogins)).toHaveLength(5);
  });

  it("starts over after signing in", async () => {
    for (let i = 0; i < MAX_FAILURES_PER_EMAIL - 1; i++) await login(EMAIL, "wrong");
    await expect(login(EMAIL, PASSWORD)).rejects.toThrow("redirect:/");
    expect(await login(EMAIL, "wrong")).toEqual({ error: es.auth.errors.invalidCredentials });
  });

  it("counts a password without its code: only the second step starts over", async () => {
    const { verifyMfaAction } = await import("@/app/actions/auth");
    for (let i = 0; i < MAX_FAILURES_PER_EMAIL; i++) expect(await login(MFA_EMAIL, PASSWORD)).toEqual({ mfaRequired: true });
    expect(await login(MFA_EMAIL, PASSWORD)).toEqual({ error: es.auth.errors.tooManyLogins });
    await expect(verifyMfaAction(form({ code: "123456" }))).rejects.toThrow("redirect:/");
    expect(await login(MFA_EMAIL, PASSWORD)).toEqual({ mfaRequired: true });
  });
});

describe("messages follow the language", () => {
  it("when changing the email or the password", async () => {
    const { updateOwnEmailAction, updateOwnPasswordAction } = await import("@/app/actions/auth");
    await expect(login(EMAIL, PASSWORD)).rejects.toThrow("redirect:/");
    expect(await updateOwnEmailAction(form({ email: "new@example.test", currentPassword: "wrong" }))).toEqual({ error: es.settings.twoFactor.passwordInvalid });
    expect(await updateOwnEmailAction(form({ email: MFA_EMAIL, currentPassword: PASSWORD }))).toEqual({ error: es.onboarding.about.emailTaken });
    expect(await updateOwnPasswordAction(form({ currentPassword: "wrong", newPassword: "another-password" }))).toEqual({ error: es.settings.twoFactor.passwordInvalid });
  });

  it("when setting up or stopping two-factor sign-in", async () => {
    const { confirmTotpEnrollmentAction, disableTotpAction, regenerateBackupCodesAction } = await import("@/app/actions/mfa");
    await login(MFA_EMAIL, PASSWORD);
    const { verifyMfaAction } = await import("@/app/actions/auth");
    await expect(verifyMfaAction(form({ code: "123456" }))).rejects.toThrow("redirect:/");
    verifyTotp.mockReturnValue(false);
    expect(await confirmTotpEnrollmentAction("000000")).toEqual({ error: es.auth.errors.wrongCode });
    expect(await disableTotpAction("wrong")).toEqual({ error: es.settings.twoFactor.passwordInvalid });
    expect(await regenerateBackupCodesAction("wrong")).toEqual({ error: es.settings.twoFactor.passwordInvalid });
  });

  it("when onboarding with an email that has an account", async () => {
    vi.stubEnv("ALLOW_OPEN_SIGNUP", "true");
    const { POST } = await import("@/app/api/onboarding/route");
    const body = JSON.stringify({ email: EMAIL, firstName: "Robin", lastName: "Example", password: PASSWORD });
    const response = await POST(new NextRequest("http://arca.test/api/onboarding", { method: "POST", body }));
    vi.unstubAllEnvs();
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: es.onboarding.about.emailTaken });
  });

  it("when onboarding without a birthday: the account is created and stores no date", async () => {
    vi.stubEnv("ALLOW_OPEN_SIGNUP", "true");
    const { POST } = await import("@/app/api/onboarding/route");
    const body = JSON.stringify({ email: "no-birthday@example.test", firstName: "Ada", lastName: "Example", password: PASSWORD });
    const response = await POST(new NextRequest("http://arca.test/api/onboarding", { method: "POST", body }));
    vi.unstubAllEnvs();
    expect(response.status).toBe(200);
    const { db } = await import("@/db");
    const { users } = await import("@/db/schema");
    const [row] = await db.select().from(users).where(eq(users.email, "no-birthday@example.test"));
    expect(row.birthday).toBeNull();
  });
});
