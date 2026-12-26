// Regression tests for Wave 2 audit fixes (clarity, parity and layout guards).

import fs from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 9, 20, 12)); // 20 Oct 2026

const FM = { defaultStartDay: 1, overrides: {}, weekendRollback: false };

beforeAll(migrateTestDb);
afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});
beforeEach(async () => {
  await clearFixtures();
});

describe("Wave 2 item 11: Health debtRatio keeps credit-card-linked monthly payments", () => {
  it("keeps instalments of card-linked purchase plans alongside standalone loans", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { getHealthMetrics } = await import("@/lib/financial-health-data");

    const [salary] = await db
      .insert(s.categories)
      .values({ name: "Salary", group: "income", configKey: "Salary", isDefault: true })
      .returning();

    // Closed month with 1,000,000 salary-like income.
    await db.insert(s.transactions).values({
      date: "2026-09-05",
      direction: "income",
      type: "inkomen",
      amount: 1_000_000,
      description: "NOMINA",
      categoryId: salary.id,
    });

    const [card] = await db
      .insert(s.banks)
      .values({
        accountNumber: "TC-9900",
        displayName: "Visa Sol",
        cardType: "creditcard",
        startingBalance: -300_000,
        startingDate: "2026-09-01",
      })
      .returning();

    // Linked to the card account -> balance is deduped against the card, monthly payment stays (150,000).
    await db.insert(s.debts).values({
      name: "Plan Visa Sol",
      direction: "owe",
      bankId: card.id,
      startingBalance: 300_000,
      minimumPayment: 150_000,
      startMonth: "2026-08",
      balanceDate: "2026-09-01",
    });

    // Standalone loan -> counted in both /debts and Health (100,000).
    await db.insert(s.debts).values({
      name: "Crédito moto",
      direction: "owe",
      bankId: null,
      startingBalance: 1_000_000,
      minimumPayment: 100_000,
      startMonth: "2026-08",
      balanceDate: "2026-09-01",
    });

    const { metrics } = await getHealthMetrics(FM);
    // (150,000 + 100,000) / 1,000,000 = 0.25
    expect(metrics.debtRatio).toBeCloseTo(0.25, 4);
  });
});

describe("Wave 2 copy and clarity invariants", () => {
  it("uses Apartado / Set aside for money moved to savings and fixes the Spanish login headline", () => {
    const es = JSON.parse(fs.readFileSync("messages/es.json", "utf8"));
    const en = JSON.parse(fs.readFileSync("messages/en.json", "utf8"));
    const nl = JSON.parse(fs.readFileSync("messages/nl.json", "utf8"));

    expect(es.auth.brand.title).not.toContain("Sabe cuánto");
    expect(es.home.month.saved).toBe("Apartado");
    expect(es.insights.overview.saved).toBe("Apartado");
    expect(es.insights.trendsTab.savings).toBe("Apartado");
    expect(es.insights.monthlyReview.metrics.savings).toBe("Apartado");
    expect(es.insights.trendsTab.kept).not.toContain("Ahorrado");
    expect(es.insights.health.detail.budgetAdherenceFull).toContain("cerrados");
    expect(es.insights.health.detail.emergencyFund).toContain("gastos totales");

    expect(en.home.month.saved).toBe("Set aside");
    expect(en.insights.trendsTab.savings).toBe("Set aside");
    expect(en.insights.monthlyReview.metrics.savings).toBe("Set aside");
    expect(nl.home.month.saved).toBe("Opzijgezet");
    expect(nl.insights.trendsTab.savings).toBe("Opzijgezet");
    expect(nl.insights.monthlyReview.metrics.savings).toBe("Opzijgezet");
  });

  it("keeps mobile Bell/Settings in AppShell and avoids wrapping/clipping regressions", () => {
    const appShell = fs.readFileSync("src/components/shell/app-shell.tsx", "utf8");
    expect(appShell).toContain("function PhoneUtilityBar");
    expect(appShell).toContain('href="/settings"');
    expect(appShell).toContain('href="/notifications"');

    const welcome = fs.readFileSync("src/app/register/steps/account-steps.tsx", "utf8");
    expect(welcome).toContain("<StepFooter primaryLabel={t(\"start\")} onPrimary={onStart} />");

    const homePage = fs.readFileSync("src/app/page.tsx", "utf8");
    expect(homePage.indexOf("<HomeHero")).toBeLessThan(homePage.indexOf("<HomeReviewCard"));
  });
});
