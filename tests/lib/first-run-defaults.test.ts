import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { migrateTestDb, removeTestDb } from "../helpers/test-db";

beforeAll(() => migrateTestDb());
afterAll(() => removeTestDb());

const env = (values: Record<string, string>) => values as unknown as NodeJS.ProcessEnv;
const ACCOUNTS = JSON.stringify([{ name: "Ahorros de prueba", type: "savings" }, { name: "Billetera" }]);

describe("applyFirstRunDefaults", () => {
  it("fills currency, category language and accounts once", async () => {
    const { applyFirstRunDefaults } = await import("@/lib/first-run-defaults");
    const { db } = await import("@/db");
    const { appSettings, banks, categories } = await import("@/db/schema");
    await db.delete(banks);
    await db.delete(appSettings).where(eq(appSettings.key, "default_currency"));
    await db.delete(appSettings).where(eq(appSettings.key, "category_names_locale"));

    const values = env({ ARCA_DEFAULT_LOCALE: "es", ARCA_DEFAULT_CURRENCY: "COP", ARCA_SEED_ACCOUNTS: ACCOUNTS });
    await applyFirstRunDefaults(values);
    await applyFirstRunDefaults(values);

    const rows = await db.select().from(banks);
    expect(rows.map((r) => [r.displayName, r.cardType])).toEqual([["Ahorros de prueba", "savings"], ["Billetera", null]]);
    expect(rows.every((r) => r.accountNumber === `CUSTOM-${r.id}`)).toBe(true);
    const [currency] = await db.select().from(appSettings).where(eq(appSettings.key, "default_currency"));
    expect(currency.value).toBe("COP");
    expect((await db.select().from(categories)).map((c) => c.name)).toContain("Salario");
  });

  it("keeps a currency the user chose", async () => {
    const { applyFirstRunDefaults } = await import("@/lib/first-run-defaults");
    const { db } = await import("@/db");
    const { appSettings } = await import("@/db/schema");
    await db.update(appSettings).set({ value: "USD" }).where(eq(appSettings.key, "default_currency"));
    await applyFirstRunDefaults(env({ ARCA_DEFAULT_CURRENCY: "COP" }));
    const [currency] = await db.select().from(appSettings).where(eq(appSettings.key, "default_currency"));
    expect(currency.value).toBe("USD");
  });

  it("refuses values it does not know", async () => {
    const { applyFirstRunDefaults } = await import("@/lib/first-run-defaults");
    await expect(applyFirstRunDefaults(env({ ARCA_DEFAULT_CURRENCY: "XYZ" }))).rejects.toThrow("XYZ");
    await expect(applyFirstRunDefaults(env({ ARCA_DEFAULT_LOCALE: "fr" }))).rejects.toThrow("fr");
  });
});
