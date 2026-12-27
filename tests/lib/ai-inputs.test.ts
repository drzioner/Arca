import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";
import { db } from "@/db";
import { appSettings, banks, categories, recurringItems, transactions } from "@/db/schema";
import { generateCheckedJson, saveAiSettings } from "@/lib/ai-provider";
import { categorySystemPrompt } from "@/lib/category-prompt";
import { libreKey, libreNow } from "@/lib/libre-now";
import {
  buildMonthlyReviewPayload,
  checkMonthlyReview,
  compareWithUsual,
  type MonthlyReviewBuildInput,
  type MonthlyReviewCategoryInput,
} from "@/lib/monthly-review";
import { buildSummaryFacts, type SummaryInput } from "@/lib/period-facts";
import { buildSummaryPayload, checkSummary } from "@/lib/summary-prompt";
import { getFreeMoneyState } from "@/lib/free-money";
import { loadMonthlyReviewPreview } from "@/lib/monthly-review-data";

const money = (v: number) => `$${v}`;
const compare = (spent: number, usual: number | null, extra: { months?: number; inProgress?: boolean; base?: number } = {}) =>
  compareWithUsual({ spent, usual, months: 3, inProgress: false, base: 4_000_000, locale: "es", money, ...extra });

describe("compareWithUsual", () => {
  it("gives a percentage only against a real amount over enough history", () => {
    expect(compare(540_000, 400_000)).toBe("35 % más de lo habitual (cerca de $400000 al mes)");
    expect(compare(300_000, 500_000)).toBe("40 % menos de lo habitual (cerca de $500000 al mes)");
  });

  it("says it in words against a tiny base, never a huge percentage", () => {
    expect(compare(278_400, 4_499)).toBe("antes casi no gastabas en esto");
    expect(compare(900_000, 300_000)).toBe("más del doble de lo habitual (cerca de $300000 al mes)");
  });

  it("uses words with partial history and nothing with too little", () => {
    expect(compare(540_000, 400_000, { months: 2 })).toBe("bastante más de lo habitual (cerca de $400000 al mes)");
    expect(compare(540_000, 400_000, { months: 1 })).toBeUndefined();
    expect(compare(540_000, null)).toBeUndefined();
  });

  it("does not compare a month still running with a whole month until it has passed it", () => {
    expect(compare(100_000, 900_000, { inProgress: true })).toBeUndefined();
    expect(compare(900_000, 500_000, { inProgress: true })).toBe("ya pasó lo de un mes completo normal (cerca de $500000)");
  });

  it("leaves out differences too small to matter", () => {
    expect(compare(420_000, 400_000)).toBeUndefined();
  });
});

const category = (id: number, configKey: string, spent: number, extra: Partial<MonthlyReviewCategoryInput> = {}): MonthlyReviewCategoryInput => ({
  id, name: configKey, isDefault: true, configKey, spent, budget: null, avgPrevMonths: null, avgMonthsCount: 0, ...extra,
});

const build = (extra: Partial<MonthlyReviewBuildInput> = {}): MonthlyReviewBuildInput => ({
  month: "2026-12",
  from: "2026-12-01",
  to: "2026-12-31",
  currency: "COP",
  locale: "es",
  totals: { income: 8_200_000, spending: 5_900_000, setAside: 0 },
  categories: [
    category(1, "Groceries", 1_384_200, { budget: 1_200_000 }),
    category(2, "Restaurants & Bars", 612_300, { budget: 400_000, discretionary: true }),
  ],
  fixedCommitments: { monthlyTotal: 3_240_000, shareOfIncomePct: 40 },
  libre: { status: "short", amount: 412_000, until: "2027-01-15", daysLeft: 19, hasBudgets: true },
  debts: [{ id: 1, name: "Loan from Uncle Victor", kind: "loan", balance: 8_400_000, annualRate: 26.82, annualRateBasis: "effectiveAnnual", instalment: 420_000, monthsLeft: 26 }],
  savingsCushion: { liquidSavings: 1_300_000, monthsCovered: 0.3, targetMonths: 6 },
  pendingAnomalies: { total: 0, possibleDoubleCharge: 0, unusualAmount: 0, recurringPriceRise: 0 },
  ...extra,
});

describe("monthly review inputs", () => {
  it("says first what is missing, and suggests no saving or extra payment", () => {
    const { payload } = buildMonthlyReviewPayload(build({ inProgress: true }));
    expect(payload.today).toEqual({ status: "short", missing: "$412.000", until: "15 de enero", daysLeft: "19 días" });
    expect(payload.steps[0]).toContain("consigue o libera $412.000");
    expect(payload.steps.join(" ")).not.toMatch(/extra a|guarda|ahorr/i);
    expect(payload.steps[1]).toContain("$420.000 de Deuda 1 (préstamo)");
    expect(payload.steps[2]).toContain("Restaurantes y bares");
    // Nothing that reads as money to spare.
    expect(payload.monthSoFar.result).toBeUndefined();
    expect(payload.monthSoFar.shareOfIncomeKept).toBeUndefined();
    expect(payload.categories.every((c) => c.leftInBudget === undefined)).toBe(true);
    expect(payload.monthInProgress).toBe(true);
    expect(payload.fixedBills).toEqual({ perMonth: "$3.240.000" });
  });

  it("puts the expensive debt first with a surplus, asking for half of what is free", () => {
    const { payload } = buildMonthlyReviewPayload(build({ libre: { status: "free", amount: 1_265_000, until: "2027-01-15", daysLeft: 19, hasBudgets: true } }));
    expect(payload.today).toMatchObject({ status: "free", free: "$1.265.000" });
    expect(payload.steps[0]).toContain("$630.000 extra a Deuda 1");
    expect(payload.concept.example).toContain("$167.976");
  });

  it("asks for budgets before moving money when day-to-day spending is not set aside", () => {
    const { payload } = buildMonthlyReviewPayload(build({ libre: { status: "free", amount: 2_830_000, until: "2027-01-15", daysLeft: 19, hasBudgets: false } }));
    expect(payload.steps[0]).toContain("presupuesto");
    expect(payload.steps.join(" ")).not.toContain("extra a");
    expect(payload.today).toHaveProperty("note");
  });

  it("says there is little data instead of judging", () => {
    const { payload } = buildMonthlyReviewPayload(
      build({ libre: null, debts: [], categories: [category(1, "Groceries", 86_000)], totals: { income: 0, spending: 86_000, setAside: 0 } }),
    );
    expect(payload.today).toBeNull();
    expect(payload.littleData).toBeDefined();
    expect(payload.steps[0]).toContain("importa el extracto");
  });

  it("localises debt labels and keeps debt names on the server", () => {
    for (const [locale, label] of [["es", "Deuda 1 (préstamo)"], ["en", "Debt 1 (loan)"], ["nl", "Schuld 1 (lening)"]] as const) {
      const { payload, localMeta } = buildMonthlyReviewPayload(build({ locale }));
      expect(payload.debts[0].name).toBe(label);
      expect(localMeta.debts[0].label).toBe(label);
      expect(JSON.stringify(payload)).not.toContain("Victor");
    }
  });

  it("refuses an answer that contradicts the inputs, and repairs how amounts are written", () => {
    const { payload } = buildMonthlyReviewPayload(build());
    const answer = (action: string) => ({
      overview: "Te faltan 412 000 COP para llegar al 15 de enero.",
      observations: ["Supermercado pasó el presupuesto en $184.200."],
      actions: [action],
      concept: { title: "Flujo", explanation: "Que la plata alcance." },
    });
    expect(checkMonthlyReview(answer("Paga la cuota de $420.000."), payload, "es")).toMatchObject({
      ok: true,
      value: { overview: "Te faltan $412.000 para llegar al 15 de enero." },
    });
    expect(checkMonthlyReview(answer("Ahorra lo que puedas."), payload, "es").ok).toBe(false);
    expect(checkMonthlyReview(answer("Guarda $53.000."), payload, "es").ok).toBe(false);
  });
});

const summaryInput: SummaryInput = {
  from: "2026-12-15", to: "2027-01-14", ongoing: true, income: 8_200_000, expense: 5_935_480, saved: 0,
  incomeChangePct: -3, expenseChangePct: 6087, daysElapsed: 13, prevExpense: 96_000, prevDays: 30,
  left: { amount: 964_000, perDay: 50_737, daysLeft: 19 },
  groups: [{ name: "Vivienda", spent: 2_450_000 }],
  categories: [{ name: "Restaurantes", spent: 612_300, budget: 400_000 }],
  merchants: [{ name: "Tienda Ejemplo", total: 890_000, visits: 6 }],
  largest: null,
  uncategorised: 7,
};

describe("summary inputs", () => {
  const libre = { status: "short", amount: 412_000, until: "2027-01-15", daysLeft: 19, hasBudgets: true } as const;
  const context = { currency: "COP", locale: "es" } as const;

  it("follows Home when money is missing: no budget left to spend, the gap first", () => {
    const payload = buildSummaryPayload(buildSummaryFacts(summaryInput), { ...context, libre });
    expect(payload.today).toEqual({ status: "short", missing: "$412.000", until: "15 de enero" });
    expect(payload.budgetLeft).toBeUndefined();
    expect(payload.result).toBeUndefined();
    expect(payload.nextStep).toContain("$412.000");
    // A running period is not compared with a whole one, and no 6087 % goes out.
    expect(JSON.stringify(payload)).not.toContain("6087");
    expect(payload.comparedWithLastPeriod).toBeUndefined();
  });

  it("says a huge change in words and ignores today's Libre for a past period", () => {
    const payload = buildSummaryPayload(buildSummaryFacts({ ...summaryInput, ongoing: false, left: null }), { ...context, libre });
    expect(payload.today).toBeUndefined();
    expect(payload.comparedWithLastPeriod).toBe("más del doble que en el periodo anterior");
  });

  it("checks the summary's figures", () => {
    const payload = buildSummaryPayload(buildSummaryFacts(summaryInput), { ...context, libre });
    const answer = { headline: "Te faltan 412000 pesos", facts: ["Restaurantes: $612.300."], tip: "Antes del 15 de enero consigue $412.000." };
    expect(checkSummary(answer, payload, "es")).toMatchObject({ ok: true, value: { headline: "Te faltan $412.000" } });
    expect(checkSummary({ ...answer, tip: "Ahorra $412.000." }, payload, "es").ok).toBe(false);
    expect(checkSummary({ ...answer, facts: ["Subió 6087 %."] }, payload, "es").ok).toBe(false);
  });
});

describe("category prompt", () => {
  it("names Colombian shops only for a household in pesos", () => {
    expect(categorySystemPrompt("COP")).toContain("Colombia");
    expect(categorySystemPrompt("EUR")).not.toContain("Colombia");
  });
});

describe("libreNow", () => {
  it("reads Home's figure and names the situation for cache keys", () => {
    const state = { until: "2027-01-15", breakdown: { categories: [], categoryExtra: 0, planReservation: 0, amount: -412_000, shortfall: 412_000 } };
    const libre = libreNow(state, "2026-12-27");
    expect(libre).toEqual({ status: "short", amount: 412_000, until: "2027-01-15", daysLeft: 19, hasBudgets: false });
    expect(libreKey(libre)).toBe("short@2027-01-15");
    expect(libreKey(libreNow(null, "2026-12-27"))).toBe("none");
  });
});

describe("with a household", () => {
  beforeAll(migrateTestDb);
  afterAll(removeTestDb);
  beforeEach(async () => {
    await clearFixtures();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 20, 12));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("reviews the same Libre figure Home shows", async () => {
    await db.insert(appSettings).values({ key: "default_currency", value: "COP" });
    const [salary] = await db.insert(categories).values({ name: "Salary", group: "income", configKey: "Salary", isDefault: true }).returning();
    await db.insert(banks).values({
      accountNumber: "00000000009", displayName: "Savings", cardType: "savings",
      startingBalance: 300_000, startingDate: "2026-12-01", startingIncludesDay: true,
    });
    await db.insert(recurringItems).values([
      { name: "Pay", type: "income", amount: 2_000_000, frequency: "monthly", dueDay: 30, startDate: "2026-01-30", categoryId: salary.id, matchPattern: "PAY" },
      { name: "Rent", type: "bill", amount: 900_000, frequency: "monthly", dueDay: 24, startDate: "2026-01-24" },
    ]);
    await db.insert(transactions).values({
      date: "2026-11-30", direction: "income", type: "variabel", amount: 2_000_000, description: "PAY", categoryId: salary.id, account: "00000000009",
    });

    const home = (await getFreeMoneyState())!;
    expect(home.breakdown.amount).toBeLessThan(0);

    const preview = await loadMonthlyReviewPreview("2026-12", "es");
    expect(preview.localMeta.libre).toMatchObject({ status: "short", amount: home.breakdown.shortfall, until: home.until });
    expect(preview.payload.today).toMatchObject({ status: "short", missing: `$${new Intl.NumberFormat("es-CO").format(home.breakdown.shortfall)}` });
    expect(preview.cacheKey).toBe(`v2|es|2026-12|short@${home.until}`);
    expect(preview.payload.monthInProgress).toBe(true);
  });

  it("asks once more when an answer brings its own figures, then gives up", async () => {
    await saveAiSettings({
      provider: "local",
      enabled: true,
      gemini: { model: null },
      local: { baseUrl: "http://ollama.test", model: "m", visionModel: null },
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const reply = (text: string) =>
      new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ text }) } }] }), { status: 200 });
    const fetchMock = vi.fn().mockResolvedValueOnce(reply("$99")).mockResolvedValueOnce(reply("$5"));
    vi.stubGlobal("fetch", fetchMock);
    const schema = { type: "OBJECT", properties: { text: { type: "STRING" } }, required: ["text"] };
    const check = (answer: unknown) => {
      const { text } = answer as { text: string };
      return text === "$5" ? { ok: true as const, value: text } : { ok: false as const, problem: `the figure "${text}" is not in the input` };
    };

    expect(await generateCheckedJson({ system: "s", user: "u" }, schema, check)).toMatchObject({ ok: true, value: "$5" });
    expect(String(fetchMock.mock.calls[1][1].body)).toContain("$99");

    vi.stubGlobal("fetch", vi.fn(async () => reply("$99")));
    expect(await generateCheckedJson({ system: "s", user: "u" }, schema, check)).toEqual({ ok: false, error: "badResponse" });
  });
});
