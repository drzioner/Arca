import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";
import { db } from "@/db";
import { appSettings, banks, budgetTargets, categories, debts, goals, merchants, recurringItems, transactions, vermogenAccounts } from "@/db/schema";
import { saveAiSettings } from "@/lib/ai-provider";
import {
  buildMonthlyReviewPayload,
  buildMonthlyReviewPrompt,
  resolveDefaultCategoryName,
  restoreMonthlyReviewPlaceholders,
  toMonthlyReviewContent,
} from "@/lib/monthly-review";
import { generateMonthlyReview, getCachedMonthlyReview, loadMonthlyReviewPreview } from "@/lib/monthly-review-data";

beforeAll(migrateTestDb);
afterAll(removeTestDb);
beforeEach(clearFixtures);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("monthly-review pure helpers", () => {
  it("keeps unmodified default category names and replaces custom or renamed ones with neutral placeholders", () => {
    expect(resolveDefaultCategoryName({ name: "Groceries", isDefault: true, configKey: "Groceries" }, "en")).toBe("Groceries");
    expect(resolveDefaultCategoryName({ name: "Groceries", isDefault: true, configKey: "Groceries" }, "es")).toBe("Supermercado");
    expect(resolveDefaultCategoryName({ name: "Supermercado", isDefault: true, configKey: "Groceries" }, "nl")).toBe("Boodschappen");
    // Renamed default category must NOT pass through.
    expect(resolveDefaultCategoryName({ name: "Groceries for Aunt Clara", isDefault: true, configKey: "Groceries" }, "en")).toBeNull();
    // User-created category must NOT pass through.
    expect(resolveDefaultCategoryName({ name: "Transfer to Sam Rivera", isDefault: false, configKey: null }, "en")).toBeNull();
  });

  it("builds an aggregate-only payload with neutral labels for custom categories and debts", () => {
    const { payload, localMeta } = buildMonthlyReviewPayload({
      month: "2026-11",
      from: "2026-11-01",
      to: "2026-11-30",
      currency: "EUR",
      locale: "en",
      totals: { income: 3200, spending: 2100, setAside: 450 },
      categories: [
        { id: 1, name: "Groceries", isDefault: true, configKey: "Groceries", spent: 520, budget: 480, avgPrevMonths: 460, avgMonthsCount: 3 },
        { id: 2, name: "Care for Grandpa Joe", isDefault: false, configKey: null, spent: 300, budget: 250, avgPrevMonths: 200, avgMonthsCount: 3 },
        { id: 3, name: "Rent to Landlord Pat", isDefault: true, configKey: "Rent", spent: 950, budget: 950, avgPrevMonths: 950, avgMonthsCount: 3 },
      ],
      fixedCommitments: { monthlyTotal: 1100, shareOfIncomePct: 34 },
      libre: { status: "free", amount: 650, until: "2026-12-01", daysLeft: 3, hasBudgets: true },
      debts: [
        { id: 10, name: "Family Car Loan BankOne", kind: "loan", balance: 8500, annualRate: 7.2, instalment: 280, monthsLeft: 34 },
        { id: 11, name: "Gold Card 4499 NorthBank", kind: "credit card", balance: 1200, annualRate: 24.5, instalment: 150, monthsLeft: 9 },
      ],
      savingsCushion: { liquidSavings: 4800, monthsCovered: 2.3, targetMonths: 6 },
      pendingAnomalies: { total: 2, possibleDoubleCharge: 1, unusualAmount: 1, recurringPriceRise: 0 },
    });

    const json = JSON.stringify(payload);
    expect(json).not.toContain("Grandpa Joe");
    expect(json).not.toContain("Landlord Pat");
    expect(json).not.toContain("Family Car Loan");
    expect(json).not.toContain("BankOne");
    expect(json).not.toContain("Gold Card");
    expect(json).not.toContain("4499");
    expect(json).not.toContain("NorthBank");

    expect(payload.categories.map((c) => c.name)).toEqual(["Own category 1", "Groceries", "Own category 2"]);
    expect(localMeta.categoryPlaceholderMap).toEqual({
      "Own category 1": "Rent to Landlord Pat",
      "Own category 2": "Care for Grandpa Joe",
    });
    expect(payload.debts.map((d) => d.name)).toEqual(["Debt 1 (loan)", "Debt 2 (credit card)"]);
    expect(payload.monthSoFar).toMatchObject({ income: "€3.200", spending: "€2.100", setAside: "€450", shareOfIncomeKept: "34%" });
    expect(payload.categories[1]).toEqual({ name: "Groceries", spent: "€520", budget: "€480", overBudgetBy: "€40" });
    // Nothing but words and formatted figures: no raw amounts for the model to reformat.
    expect(Object.values(payload.categories[1]).every((v) => typeof v === "string")).toBe(true);
  });

  it("leaves a loan's interest to the concept, out of the observations", () => {
    const { payload } = buildMonthlyReviewPayload({
      month: "2026-11",
      from: "2026-11-01",
      to: "2026-11-30",
      currency: "EUR",
      locale: "en",
      totals: { income: 3000, spending: 2000, setAside: 0 },
      categories: [],
      fixedCommitments: { monthlyTotal: 0, shareOfIncomePct: null },
      libre: null,
      debts: [{ id: 1, name: "Car", kind: "loan", balance: 8500, annualRate: 7.2, instalment: 280, monthsLeft: 34 }],
      savingsCushion: { liquidSavings: null, monthsCovered: null, targetMonths: 6 },
      pendingAnomalies: { total: 0, possibleDoubleCharge: 0, unusualAmount: 0, recurringPriceRise: 0 },
    });
    expect(payload.concept.example).toContain("interest");
    expect(payload.notes.join(" ")).not.toContain("interest");
    expect(payload.notes).toHaveLength(1);
  });

  it("restores category placeholders locally without double-replacing", () => {
    const restored = restoreMonthlyReviewPlaceholders(
      {
        overview: "Own category 1 grew while Own category 10 stayed flat.",
        observations: ["Watch Own category 1 this month."],
        actions: ["Cap Own category 1 next month."],
        concept: { title: "Budgeting", explanation: "Review Own category 10." },
      },
      { "Own category 1": "Own category 10", "Own category 10": "Hobbies" },
    );
    expect(restored.overview).toBe("Own category 10 grew while Hobbies stayed flat.");
    expect(restored.observations[0]).toBe("Watch Own category 10 this month.");
    expect(restored.concept.explanation).toBe("Review Hobbies.");
  });

  it("shows debt names instead of their labels, however the model wrote them", () => {
    const restored = restoreMonthlyReviewPlaceholders(
      {
        overview: "La deuda 1 cuesta. Deuda 10 no existe.",
        observations: ["Deuda 2 (tarjeta de crédito) y deuda 1 (préstamo)."],
        actions: ["Paga la cuota de Deuda 1 (préstamo)."],
        concept: { title: "Interés", explanation: "Deuda 1 es la mayor." },
      },
      {},
      [
        { label: "Deuda 1 (préstamo)", name: "Car loan" },
        { label: "Deuda 2 (tarjeta de crédito)", name: "Gold card" },
      ],
    );
    expect(restored.overview).toBe("La deuda «Car loan» cuesta. Deuda 10 no existe.");
    expect(restored.observations[0]).toBe("«Gold card» y «Car loan».");
    expect(restored.actions[0]).toBe("Paga la cuota de «Car loan».");
    expect(restored.concept.explanation).toBe("Deuda «Car loan» es la mayor.");
  });

  it("validates model answers strictly against the schema shape", () => {
    expect(
      toMonthlyReviewContent({
        overview: "Solid month.",
        observations: ["Spending fell."],
        actions: ["Keep saving."],
        concept: { title: "Savings rate", explanation: "Share of income kept." },
      }),
    ).toEqual({
      overview: "Solid month.",
      observations: ["Spending fell."],
      actions: ["Keep saving."],
      concept: { title: "Savings rate", explanation: "Share of income kept." },
    });

    expect(toMonthlyReviewContent(null)).toBeNull();
    expect(toMonthlyReviewContent({ overview: "", observations: ["a"], actions: ["b"], concept: { title: "t", explanation: "e" } })).toBeNull();
    expect(toMonthlyReviewContent({ overview: "ok", observations: [], actions: ["b"], concept: { title: "t", explanation: "e" } })).toBeNull();
    expect(toMonthlyReviewContent({ overview: "ok", observations: ["1", "2", "3", "4"], actions: ["b"], concept: { title: "t", explanation: "e" } })).toBeNull();
    expect(toMonthlyReviewContent({ overview: "ok", observations: ["a"], actions: ["b"], concept: { title: "t", explanation: "" } })).toBeNull();
  });

  it("requests the user's language and embeds the exact JSON payload", () => {
    const { payload } = buildMonthlyReviewPayload({
      month: "2026-11",
      from: "2026-11-01",
      to: "2026-11-30",
      currency: "EUR",
      locale: "es",
      totals: { income: 1000, spending: 700, setAside: 300 },
      categories: [],
      fixedCommitments: { monthlyTotal: 400, shareOfIncomePct: 40 },
      libre: null,
      debts: [],
      savingsCushion: { liquidSavings: 1500, monthsCovered: 2.1, targetMonths: 6 },
      pendingAnomalies: { total: 0, possibleDoubleCharge: 0, unusualAmount: 0, recurringPriceRise: 0 },
    });
    expect(buildMonthlyReviewPrompt(payload, "es").system).toContain("Spanish");
    expect(buildMonthlyReviewPrompt(payload, "nl").system).toContain("Dutch");
    expect(buildMonthlyReviewPrompt(payload, "en").user).toBe(JSON.stringify(payload));
  });
});

describe("monthly-review database integration", () => {
  const SECRET_STRINGS = [
    "MegaMart SuperSecretShop",
    "Secret dinner with Alex Jordan",
    "Note about birthday gift for Maya",
    "Renamed Payee Chris Lee",
    "ES9121000418450200051332",
    "Personal Checking NorthBank",
    "Allowance for Taylor Kim",
    "Groceries renamed for Morgan",
    "Loan from Uncle Victor",
    "Holiday Goal Bali 2027",
    "Gym Membership SecretClub",
  ];

  async function seedSensitiveHousehold() {
    const [bank] = await db
      .insert(banks)
      .values({ accountNumber: "ES9121000418450200051332", displayName: "Personal Checking NorthBank", cardType: "debitcard", startingBalance: 2500, startingDate: "2026-10-01" })
      .returning();
    const [merchant] = await db
      .insert(merchants)
      .values({ name: "MegaMart SuperSecretShop", normalizedKey: "megamartsupersecretshop" })
      .returning();
    const [customCat] = await db
      .insert(categories)
      .values({ name: "Allowance for Taylor Kim", group: "", budgetType: "willen", isDefault: false, configKey: null, isGroup: false })
      .returning();
    const [renamedDefaultCat] = await db
      .insert(categories)
      .values({ name: "Groceries renamed for Morgan", group: "", budgetType: "nodig", isDefault: true, configKey: "Groceries", isGroup: false })
      .returning();
    const [cleanDefaultCat] = await db
      .insert(categories)
      .values({ name: "Utilities", group: "", budgetType: "nodig", isDefault: true, configKey: "Utilities", isGroup: false })
      .returning();
    const [salaryCat] = await db
      .insert(categories)
      .values({ name: "Salary", group: "income", budgetType: "nodig", isDefault: true, configKey: "Salary", isGroup: false })
      .returning();

    await db.insert(budgetTargets).values([
      { year: 0, month: 0, categoryId: customCat.id, targetAmount: 200 },
      { year: 0, month: 0, categoryId: renamedDefaultCat.id, targetAmount: 400 },
      { year: 0, month: 0, categoryId: cleanDefaultCat.id, targetAmount: 150 },
    ]);

    await db.insert(transactions).values([
      {
        date: "2026-11-05",
        direction: "income",
        type: "inkomen",
        amount: 3000,
        description: "Payroll ACME Corp",
        categoryId: salaryCat.id,
        account: bank.accountNumber,
      },
      {
        date: "2026-11-10",
        direction: "expense",
        type: "variabel",
        amount: 320,
        description: "Secret dinner with Alex Jordan",
        rawDescription: "ES9121000418450200051332 MegaMart SuperSecretShop",
        notes: "Note about birthday gift for Maya",
        customName: "Renamed Payee Chris Lee",
        merchantId: merchant.id,
        categoryId: renamedDefaultCat.id,
        account: bank.accountNumber,
      },
      {
        date: "2026-11-12",
        direction: "expense",
        type: "variabel",
        amount: 180,
        description: "Allowance payout",
        categoryId: customCat.id,
        account: bank.accountNumber,
      },
      {
        date: "2026-11-15",
        direction: "expense",
        type: "rekening",
        amount: 120,
        description: "Power bill",
        categoryId: cleanDefaultCat.id,
        account: bank.accountNumber,
      },
    ]);

    await db.insert(debts).values({
      name: "Loan from Uncle Victor",
      direction: "owe",
      startingBalance: 5000,
      minimumPayment: 250,
      interestRate: 6,
      startMonth: "2026-01",
      balanceDate: "2026-11-01",
    });

    await db.insert(goals).values({
      goalType: "savings",
      name: "Holiday Goal Bali 2027",
      targetAmount: 4000,
      currentAmount: 1000,
      monthlyContribution: 200,
      active: true,
    });

    await db.insert(recurringItems).values({
      name: "Gym Membership SecretClub",
      type: "subscription",
      amount: 45,
      frequency: "monthly",
      active: true,
    });

    await db.insert(vermogenAccounts).values({
      name: "Rainy Day Stash",
      type: "spaarrekening",
      value: 3000,
      active: true,
    });
  }

  it("never leaks any personal-looking string into the serialized payload", async () => {
    await seedSensitiveHousehold();
    const preview = await loadMonthlyReviewPreview("2026-11", "en");
    const serialized = JSON.stringify(preview.payload);

    for (const secret of SECRET_STRINGS) {
      expect(serialized, `leaked: ${secret}`).not.toContain(secret);
    }
    expect(serialized).not.toContain("Victor");
    expect(serialized).not.toContain("Taylor");
    expect(serialized).not.toContain("Morgan");
    expect(serialized).not.toContain("Alex");
    expect(serialized).not.toContain("Maya");
    expect(serialized).not.toContain("Chris");
    expect(serialized).not.toContain("Bali");
    expect(serialized).not.toContain("SecretClub");

    // Default unmodified category stays as its seed name; custom & renamed use placeholders.
    expect(preview.payload.categories.map((c) => c.name)).toContain("Utilities");
    expect(preview.payload.categories.map((c) => c.name)).toContain("Own category 1");
    expect(preview.payload.categories.map((c) => c.name)).toContain("Own category 2");
    expect(preview.payload.debts).toHaveLength(1);
    expect(preview.payload.debts[0].name).toBe("Debt 1 (loan)");
    expect(preview.localMeta.debts[0].name).toBe("Loan from Uncle Victor");
    expect(preview.localMeta.figures).toMatchObject({ income: 3000, spending: 620 });
  });

  it("caches per month and maps 429, missing key, and timeout cleanly against mocked fetch", async () => {
    await seedSensitiveHousehold();

    // Missing key / AI off -> notConfigured without calling fetch.
    const spy = vi.fn();
    vi.stubGlobal("fetch", spy);
    expect(await generateMonthlyReview("2026-11", "en")).toEqual({ ok: false, error: "notConfigured" });
    expect(spy).not.toHaveBeenCalled();

    // Enable OpenCode Go with mocked fetch returning a valid response.
    await saveAiSettings({
      provider: "opencode",
      enabled: true,
      gemini: { model: null },
      local: { baseUrl: null, model: null, visionModel: null },
      opencode: { apiKey: "sk-oc-mock", model: "hy4-flash" },
    });

    const validContent = {
      overview: "You kept spending well below income in November.",
      observations: ["Own category 1 stayed under budget.", "Fixed commitments are small."],
      actions: ["Keep contributing to your savings cushion."],
      concept: { title: "Emergency fund", explanation: "Liquid savings cover months of essentials." },
    };
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: JSON.stringify(validContent) } }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const generated = await generateMonthlyReview("2026-11", "en");
    expect(generated.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://opencode.ai/zen/go/v1/chat/completions");
    const headers = init.headers as Record<string, string>;
    expect(headers["x-opencode-session"]).toMatch(/^ses_arca_/);
    expect(headers["User-Agent"]).toMatch(/^arca\//);
    expect(headers.Authorization).toBe("Bearer sk-oc-mock");

    const cached = await getCachedMonthlyReview("v2|en|2026-11|none", "EUR");
    expect(cached?.overview).toBe(validContent.overview);
    expect(cached?.model).toBe("hy4-flash");
    expect(cached?.payloadHash).toMatch(/^[0-9a-f]{16}$/);
    expect(cached?.categoryPlaceholderMap).toBeDefined();
    expect(cached?.debts.map((d) => d.name)).toContain("Loan from Uncle Victor");
    // Invalidate cache when currency changes.
    expect(await getCachedMonthlyReview("v2|en|2026-11|none", "COP")).toBeNull();

    // 429 quota limit.
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: { message: "GoUsageLimitError" } }), { status: 429 })),
    );
    expect(await generateMonthlyReview("2026-11", "en")).toEqual({ ok: false, error: "rateLimited" });

    // Timeout.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new DOMException("Timed out", "TimeoutError");
      }),
    );
    expect(await generateMonthlyReview("2026-11", "en")).toEqual({ ok: false, error: "timeout" });

    // Invalid response shape after retry.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: '{"overview":"missing fields"}' } }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );
    expect(await generateMonthlyReview("2026-11", "en")).toEqual({ ok: false, error: "badResponse" });
  });

  it("matches /debts (COP E.A. basis, revolving card deduplication, remaining term) and group-level budgets", async () => {
    await db.insert(appSettings).values({ key: "default_currency", value: "COP" });

    // Credit card account with starting balance (revolving balance owed = 400_000).
    const [card] = await db
      .insert(banks)
      .values({
        accountNumber: "CARD-7788",
        displayName: "Visa Gold",
        cardType: "creditcard",
        startingBalance: -400_000,
        startingDate: "2026-11-01",
      })
      .returning();

    // Typed debt tied to that card: must be skipped to avoid double counting.
    await db.insert(debts).values({
      name: "Visa Gold 7788",
      direction: "owe",
      bankId: card.id,
      startingBalance: 500_000,
      minimumPayment: 50_000,
      interestRate: 24,
      startMonth: "2026-01",
      balanceDate: "2026-11-01",
    });

    // Standalone loan with stored 24% nominal annual -> COP displays 26.82% E.A.
    // Remaining term ends in 2027-06 (much shorter than the original 36-month term).
    await db.insert(debts).values({
      name: "Auto Loan",
      direction: "owe",
      startingBalance: 2_000_000,
      minimumPayment: 200_000,
      interestRate: 24,
      startMonth: "2024-07",
      balanceDate: "2026-11-01",
      termMonths: 36,
      endMonth: "2027-06",
    });

    // Group-level budget rollup: parent group is budgeted; unbudgeted child rolls in.
    const [groupCat] = await db
      .insert(categories)
      .values({ name: "Custom Home Group", group: "", budgetType: "nodig", isDefault: false, configKey: null, isGroup: true })
      .returning();
    const [childCat] = await db
      .insert(categories)
      .values({ name: "Custom Repair Child", parentCategoryId: groupCat.id, group: "", budgetType: "nodig", isDefault: false, configKey: null, isGroup: false })
      .returning();
    await db.insert(budgetTargets).values({ year: 0, month: 0, categoryId: groupCat.id, targetAmount: 500_000 });
    await db.insert(transactions).values({
      date: "2026-11-10",
      direction: "expense",
      type: "variabel",
      amount: 150_000,
      description: "Fix leak",
      categoryId: childCat.id,
    });

    const preview = await loadMonthlyReviewPreview("2026-11", "es");

    // Card included once (revolving card), not duplicated by typed debt.
    expect(preview.payload.debts).toHaveLength(2);
    const loan = preview.payload.debts.find((d) => d.name.includes("(préstamo)"));
    const creditCard = preview.payload.debts.find((d) => d.name.includes("(tarjeta de crédito)"));
    expect(loan).toMatchObject({ yearlyRate: "26,8 % efectivo anual" });
    expect(preview.localMeta.debts.find((d) => d.kind === "loan")!.monthsLeft).toBeLessThan(36);
    expect(creditCard).toMatchObject({ owed: "$400.000" });

    // Group budget row carries child spending rolled up; unbudgeted child is not emitted separately.
    expect(preview.payload.categories).toHaveLength(1);
    expect(preview.payload.categories[0]).toMatchObject({ spent: "$150.000", budget: "$500.000" });
    expect(preview.localMeta.categoryPlaceholderMap[preview.payload.categories[0].name]).toBe("Custom Home Group");
  });
});
