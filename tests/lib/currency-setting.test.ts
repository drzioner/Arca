import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { migrateTestDb, removeTestDb } from "../helpers/test-db";

beforeAll(() => migrateTestDb());
afterAll(() => removeTestDb());

async function setDefaultCurrency(value: string | null) {
  const { db } = await import("@/db");
  const { appSettings } = await import("@/db/schema");
  await db.delete(appSettings).where(eq(appSettings.key, "default_currency"));
  if (value !== null) await db.insert(appSettings).values({ key: "default_currency", value });
}

describe("getDefaultCurrency", () => {
  it("accepts COP and falls back to EUR for unknown values", async () => {
    const { getDefaultCurrency } = await import("@/lib/app-settings");
    await setDefaultCurrency("COP");
    expect(await getDefaultCurrency()).toBe("COP");
    await setDefaultCurrency("USD");
    expect(await getDefaultCurrency()).toBe("USD");
    await setDefaultCurrency("XYZ");
    expect(await getDefaultCurrency()).toBe("EUR");
    await setDefaultCurrency(null);
    expect(await getDefaultCurrency()).toBe("EUR");
  });
});
