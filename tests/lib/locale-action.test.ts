// The language picker stores the cookie for everyone, but only the household admin's
// explicit choice renames the untouched default category names. An invited non-admin
// changes their own interface language only.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { migrateTestDb, removeTestDb } from "../helpers/test-db";

const jar = vi.hoisted(() => new Map<string, string>());
const revalidatePath = vi.hoisted(() => vi.fn());

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string) => void jar.delete(name),
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath }));

const MEMBER_TOKEN = "locale-member-token";
const ADMIN_TOKEN = "locale-admin-token";

async function categoryName(configKey: string) {
  const { db } = await import("@/db");
  const { categories } = await import("@/db/schema");
  const [row] = await db.select({ name: categories.name }).from(categories).where(eq(categories.configKey, configKey));
  return row?.name;
}

beforeAll(async () => {
  migrateTestDb();
  const { applyCategoryNamesLocale } = await import("@/lib/category-locale");
  applyCategoryNamesLocale("en");
  const { db } = await import("@/db");
  const { sessions, users } = await import("@/db/schema");
  const [member, admin] = await db
    .insert(users)
    .values([
      { email: "member@example.test", name: "Member", passwordHash: "x", isAdmin: false, onboardingComplete: false },
      { email: "admin@example.test", name: "Admin", passwordHash: "x", isAdmin: true, onboardingComplete: true },
    ])
    .returning({ id: users.id });
  const expiresAt = new Date(Date.now() + 60_000).toISOString();
  await db.insert(sessions).values([
    { id: MEMBER_TOKEN, userId: member.id, expiresAt },
    { id: ADMIN_TOKEN, userId: admin.id, expiresAt },
  ]);
});
beforeEach(() => {
  jar.clear();
  revalidatePath.mockClear();
});
afterAll(() => removeTestDb());

describe("setLocale", () => {
  it("only sets the cookie for an invited non-admin", async () => {
    jar.set("session_token", MEMBER_TOKEN);
    const { setLocale } = await import("@/app/actions/locale");
    await setLocale("es");
    expect(jar.get("NEXT_LOCALE")).toBe("es");
    expect(await categoryName("Groceries")).toBe("Groceries");
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("still renames the default categories for the admin", async () => {
    jar.set("session_token", ADMIN_TOKEN);
    const { setLocale } = await import("@/app/actions/locale");
    await setLocale("es");
    expect(jar.get("NEXT_LOCALE")).toBe("es");
    expect(await categoryName("Groceries")).toBe("Supermercado");
    expect(revalidatePath).toHaveBeenCalledWith("/", "layout");
  });
});
