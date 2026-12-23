// The Activity search trims the term, finds accents and case folded together, searches
// the recurring friendly name, and treats % and _ as literal text rather than wildcards.
import fs from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { migrateTestDb, removeTestDb } from "../helpers/test-db";

beforeAll(async () => {
  migrateTestDb();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const [market] = await db.insert(s.categories).values({ name: "Mercado rápido", group: "" }).returning();
  const [recurring] = await db
    .insert(s.recurringItems)
    .values({ name: "PAGO SUSCRIPCION X", type: "subscription", friendlyName: "Netflix familiar" })
    .returning();
  await db.insert(s.transactions).values([
    { date: "2026-12-01", direction: "expense", type: "variabel", amount: 45000, description: "ÉXITO CARIBE PLAZA", categoryId: market.id, source: "manual" },
    { date: "2026-12-02", direction: "expense", type: "variabel", amount: 1200, description: "PANADERIA", customName: "Pan del barrio", notes: "domingo", source: "manual" },
    { date: "2026-12-03", direction: "expense", type: "variabel", amount: 999, description: "CUOTA", recurringItemId: recurring.id, source: "manual" },
    { date: "2026-12-04", direction: "expense", type: "variabel", amount: 5, description: "100% real_gain", source: "manual" },
    { date: "2026-12-05", direction: "expense", type: "variabel", amount: 7, description: "Sin nada", source: "manual" },
  ]);
});
afterAll(() => removeTestDb());

async function searchIds(raw: string) {
  const { transactionSearchFilter } = await import("@/lib/activity-search");
  const condition = transactionSearchFilter(raw);
  if (!condition) return null;
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const rows = await db
    .select({ description: s.transactions.description })
    .from(s.transactions)
    .leftJoin(s.categories, eq(s.transactions.categoryId, s.categories.id))
    .leftJoin(s.recurringItems, eq(s.transactions.recurringItemId, s.recurringItems.id))
    .where(condition);
  return rows.map((row) => row.description).sort();
}

describe("Activity search", () => {
  it("trims, ignores case and accents, and searches every shown field", async () => {
    expect(await searchIds("  exito  ")).toEqual(["ÉXITO CARIBE PLAZA"]);
    expect(await searchIds("barrio")).toEqual(["PANADERIA"]);
    expect(await searchIds("domingo")).toEqual(["PANADERIA"]);
    expect(await searchIds("netflix")).toEqual(["CUOTA"]);
    expect(await searchIds("mercado")).toEqual(["ÉXITO CARIBE PLAZA"]);
    expect(await searchIds("45000")).toEqual(["ÉXITO CARIBE PLAZA"]);
  });

  it("treats % and _ literally instead of matching every row", async () => {
    expect(await searchIds("%")).toEqual(["100% real_gain"]);
    expect(await searchIds("_")).toEqual(["100% real_gain"]);
    expect(await searchIds("real_gain")).toEqual(["100% real_gain"]);
  });

  it("has no filter for an empty or blank term", async () => {
    expect(await searchIds("   ")).toBeNull();
    expect(await searchIds("")).toBeNull();
  });

  it("trims the query in the page and the search box", () => {
    const page = fs.readFileSync("src/app/transactions/page.tsx", "utf8");
    const view = fs.readFileSync("src/app/transactions/_activity/activity-view.tsx", "utf8");
    expect(page).toContain("const search = sp.search?.trim() || undefined;");
    expect(view).toContain("const trimmed = query.trim();");
  });
});
