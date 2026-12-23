// Money thresholds are written once, in euros, and scaled to the household's currency:
// "getting low" at 500 means nothing in pesos.
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

beforeAll(async () => {
  migrateTestDb();
  await clearFixtures();
});
afterAll(removeTestDb);

async function useCurrency(value: string) {
  const { db } = await import("@/db");
  const { appSettings } = await import("@/db/schema");
  await db.insert(appSettings).values({ key: "default_currency", value }).onConflictDoUpdate({ target: appSettings.key, set: { value } });
}

describe("the low-balance line", () => {
  it.each([["EUR", 500], ["COP", 500_000]])("is %s %i until the owner sets one", async (currency, line) => {
    await useCurrency(currency);
    const { getCashFlowWarningThreshold } = await import("@/lib/app-settings");
    expect(await getCashFlowWarningThreshold()).toBe(line);
  });

  it("sizes the dots on Upcoming by the same scale", async () => {
    const { dotSize } = await import("@/lib/upcoming-plan");
    expect([dotSize(600, "EUR"), dotSize(600, "COP"), dotSize(600_000, "COP"), dotSize(60_000, "COP")]).toEqual([9, 5, 9, 7]);
  });
});

describe("no small amount is written into a screen", () => {
  const roots = ["src/app/forecast", "src/app/net-worth", "src/app/_home", "src/app/transactions/upcoming", "src/components/settings/accounts"];
  const files = [
    "src/app/page.tsx",
    "src/lib/app-settings.ts",
    "src/lib/cash-flow-forecast.ts",
    "src/lib/cash-flow-forecast-shared.ts",
    "src/lib/upcoming-plan.ts",
    ...roots.flatMap((root) => fs.readdirSync(root, { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f)).map((f) => path.join(root, f))),
  ];
  // Something that holds money compared with a literal of 50 or more, or a money constant
  // set to one. Widths, percentages and day counts go by other names.
  const COMPARED = /\b(?:a|amount|balance|total|lowest|threshold|delta|left|sum)\w*(?:\.\w+)*\s*(?:<=?|>=?)\s*-?(?:[5-9]\d|[1-9]\d{2}[\d_]*)\b/i;
  const CONSTANT = /\b\w*(?:THRESHOLD|FLOOR|LIMIT)\w*\s*=\s*-?[1-9][\d_]*/;
  const HARDCODED = { test: (line: string) => COMPARED.test(line) || CONSTANT.test(line) };

  it("thresholds come from lib/money-scale.ts", () => {
    const found = files.flatMap((file) =>
      fs.readFileSync(file, "utf8").split("\n").flatMap((line, i) => (HARDCODED.test(line) ? [`${file}:${i + 1}: ${line.trim()}`] : [])),
    );
    expect(found, "use scaledAmount (src/lib/money-scale.ts)").toEqual([]);
  });

  it("the guard sees a hardcoded one", () => {
    expect(HARDCODED.test("return a >= 500 ? 9 : 5;")).toBe(true);
    expect(HARDCODED.test("export const DEFAULT_WARNING_THRESHOLD = 500;")).toBe(true);
    expect(HARDCODED.test("if (total <= 0) return null;")).toBe(false);
  });
});
