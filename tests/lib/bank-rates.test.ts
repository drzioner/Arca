// Observed bank lending rates (qzsc-9esp): parsing, disbursed-amount weighting,
// refinancing savings, staleness gate and scheduled refresh against a throwaway DB.
// All banks, amounts and rates in this file are invented fixtures.
import fs from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  availableProducts,
  bankRatesAgeDays,
  bankRatesPageUrl,
  latestCutRequestUrl,
  compareLoanToBankRates,
  estimateRefinance,
  isBankRatesStale,
  parseBankRateRows,
  parseRefinanceProduct,
  parseStoredBankRates,
  toComparableLoan,
  type ComparableLoan,
} from "@/lib/bank-rates";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

const AT = "2026-12-25T12:00:00.000Z";
const TODAY = "2026-12-25";

// Invented SoQL-aggregated rows matching datos.gov.co dataset qzsc-9esp.
const aggregatedFixture = [
  {
    codigo_entidad: "101",
    nombre_entidad: "Banco Norte",
    producto_de_cr_dito: "Libre inversión",
    from_date: "2026-10-09T00:00:00.000",
    to_date: "2026-12-11T00:00:00.000",
    weighted_sum: "36000000000",
    total_amount: "2000000000",
    credit_count: "120",
  },
  {
    codigo_entidad: "102",
    nombre_entidad: "Banco Sur",
    producto_de_cr_dito: "Libre inversión",
    from_date: "2026-10-02T00:00:00.000",
    to_date: "2026-12-11T00:00:00.000",
    weighted_sum: "66000000000",
    total_amount: "3000000000",
    credit_count: "250",
  },
  {
    codigo_entidad: "103",
    nombre_entidad: "Banco Andino",
    producto_de_cr_dito: "Libranza otros",
    from_date: "2026-10-16T00:00:00.000",
    to_date: "2026-12-11T00:00:00.000",
    weighted_sum: "15500000000",
    total_amount: "1000000000",
    credit_count: "85",
  },
  {
    codigo_entidad: "104",
    nombre_entidad: "Banco Costa",
    producto_de_cr_dito: "Compra de cartera",
    from_date: "2026-10-23T00:00:00.000",
    to_date: "2026-12-04T00:00:00.000",
    weighted_sum: "16500000000",
    total_amount: "1000000000",
    credit_count: "40",
  },
];

// Invented raw rows to verify weighting and filtering when unaggregated.
const rawFixture = [
  // Two disbursements for Banco Norte: 10M at 24% and 30M at 16% -> weighted E.A. = 18.00% (not 20%).
  {
    tipo_entidad: "1",
    tipo_de_cr_dito: "Consumo",
    nombre_entidad: "Banco Norte",
    producto_de_cr_dito: "Libre inversión",
    fecha_corte: "2026-11-27T00:00:00.000",
    tasa_efectiva_promedio: "24.0",
    montos_desembolsados: "10000000",
    numero_de_creditos: "2",
  },
  {
    tipo_entidad: "1",
    tipo_de_cr_dito: "Consumo",
    nombre_entidad: "Banco Norte",
    producto_de_cr_dito: "Libre inversión",
    fecha_corte: "2026-12-11T00:00:00.000",
    tasa_efectiva_promedio: "16.0",
    montos_desembolsados: "30000000",
    numero_de_creditos: "3",
  },
  // Non-bank financing company: excluded.
  {
    tipo_entidad: "4",
    tipo_de_cr_dito: "Consumo",
    nombre_entidad: "Financiera Inventada",
    producto_de_cr_dito: "Libre inversión",
    fecha_corte: "2026-12-11T00:00:00.000",
    tasa_efectiva_promedio: "12.0",
    montos_desembolsados: "50000000",
    numero_de_creditos: "10",
  },
  // Credit card product: excluded.
  {
    tipo_entidad: "1",
    tipo_de_cr_dito: "Consumo",
    nombre_entidad: "Banco Norte",
    producto_de_cr_dito: "Tarjeta de crédito para ingresos superiores a 2 SMMLV",
    fecha_corte: "2026-12-11T00:00:00.000",
    tasa_efectiva_promedio: "28.5",
    montos_desembolsados: "90000000",
    numero_de_creditos: "100",
  },
  // Commercial credit: excluded.
  {
    tipo_entidad: "1",
    tipo_de_cr_dito: "Comercial ordinario",
    nombre_entidad: "Banco Norte",
    producto_de_cr_dito: "Libre inversión",
    fecha_corte: "2026-12-11T00:00:00.000",
    tasa_efectiva_promedio: "14.0",
    montos_desembolsados: "50000000",
    numero_de_creditos: "4",
  },
];

describe("parseRefinanceProduct", () => {
  it("recognises refinancing products regardless of case or accents", () => {
    expect(parseRefinanceProduct("Libre inversión")).toBe("free_investment");
    expect(parseRefinanceProduct("libre inversion")).toBe("free_investment");
    expect(parseRefinanceProduct("Compra de cartera")).toBe("balance_transfer");
    expect(parseRefinanceProduct("Libranza otros")).toBe("payroll");
    expect(parseRefinanceProduct("Libranza")).toBe("payroll");
    expect(parseRefinanceProduct("Vehículo")).toBeNull();
    expect(parseRefinanceProduct("Tarjeta de crédito para ingresos superiores a 2 SMMLV")).toBeNull();
    expect(parseRefinanceProduct(null)).toBeNull();
  });
});

describe("parseBankRateRows", () => {
  it("parses aggregated SoQL rows and sorts by ascending E.A.", () => {
    const snapshot = parseBankRateRows(aggregatedFixture, TODAY, AT);
    expect(snapshot).toEqual({
      fromDate: "2026-10-02",
      asOfDate: "2026-12-11",
      fetchedAt: AT,
      rows: [
        { bank: "Banco Andino", product: "payroll", ea: 15.5, credits: 85 },
        { bank: "Banco Costa", product: "balance_transfer", ea: 16.5, credits: 40 },
        { bank: "Banco Norte", product: "free_investment", ea: 18, credits: 120 },
        { bank: "Banco Sur", product: "free_investment", ea: 22, credits: 250 },
      ],
    });
    expect(availableProducts(snapshot)).toEqual(["free_investment", "balance_transfer", "payroll"]);
  });

  it("weights raw rows by disbursed amount and filters non-banks and non-refinancing products", () => {
    const snapshot = parseBankRateRows(rawFixture, TODAY, AT);
    expect(snapshot).toEqual({
      fromDate: "2026-11-27",
      asOfDate: "2026-12-11",
      fetchedAt: AT,
      rows: [{ bank: "Banco Norte", product: "free_investment", ea: 18, credits: 5 }],
    });
  });

  it("refuses implausible rates, future dates and malformed payloads", () => {
    const base = aggregatedFixture[0];
    expect(parseBankRateRows([{ ...base, weighted_sum: "500000000", total_amount: "2000000000" }], TODAY, AT)).toBeNull(); // 0.25% < 1%
    expect(parseBankRateRows([{ ...base, weighted_sum: "250000000000", total_amount: "2000000000" }], TODAY, AT)).toBeNull(); // 125% > 100%
    expect(parseBankRateRows([{ ...base, to_date: "2026-12-26T00:00:00.000" }], TODAY, AT)).toBeNull(); // future date
    expect(parseBankRateRows([{ ...base, from_date: "2026-12-15T00:00:00.000", to_date: "2026-12-11T00:00:00.000" }], TODAY, AT)).toBeNull();
    expect(parseBankRateRows([{ ...base, total_amount: "0" }], TODAY, AT)).toBeNull();
    expect(parseBankRateRows([{ ...base, credit_count: "0" }], TODAY, AT)).toBeNull();
    expect(parseBankRateRows([{ ...base, nombre_entidad: "   " }], TODAY, AT)).toBeNull();
    for (const bad of [null, {}, [], "x", [null, 42]]) expect(parseBankRateRows(bad, TODAY, AT)).toBeNull();
  });
});

describe("parseStoredBankRates and staleness", () => {
  const snapshot = parseBankRateRows(aggregatedFixture, TODAY, AT)!;

  it("round-trips valid JSON and rejects corrupt stored values", () => {
    expect(parseStoredBankRates(JSON.stringify(snapshot))).toEqual(snapshot);
    for (const bad of [null, "", "{bad", "{}", JSON.stringify({ ...snapshot, rows: [] }), JSON.stringify({ ...snapshot, rows: [{ bank: "X", product: "other", ea: 15, credits: 1 }] })]) {
      expect(parseStoredBankRates(bad)).toBeNull();
    }
  });

  it("marks data stale strictly after 45 days from asOfDate", () => {
    expect(bankRatesAgeDays(snapshot, "2027-01-25")).toBe(45);
    expect(isBankRatesStale(snapshot, "2027-01-25")).toBe(false);
    expect(bankRatesAgeDays(snapshot, "2027-01-26")).toBe(46);
    expect(isBankRatesStale(snapshot, "2027-01-26")).toBe(true);
  });
});

describe("refinancing comparison", () => {
  const snapshot = parseBankRateRows(aggregatedFixture, TODAY, AT)!;
  // Invented loan: 10,000,000 COP, 24 months left, 26.82% E.A. (2% M.V.).
  // Fixed monthly instalment: 528,711 COP; remaining interest: 2,689,063 COP.
  const loan: ComparableLoan = {
    id: 1,
    name: "Personal loan",
    remainingBalance: 10_000_000,
    monthsRemaining: 24,
    ea: 26.82,
    currentMonthly: 528_711,
    remainingInterest: 2_689_063,
  };

  it("estimates monthly instalment and total interest saved at a lower bank rate", () => {
    const est = estimateRefinance(loan, 18)!;
    // At 18% E.A. (r = 1.18^(1/12) − 1 ≈ 1.388843%/mo), 10M × r / (1 − 1.18^−2) = 492,819.77/mo.
    expect(est.estimatedMonthly).toBeCloseTo(492_820, -1);
    expect(est.monthlySaved).toBeCloseTo(35_891, -1);
    expect(est.interestSaved).toBeCloseTo(861_389, -1);
    expect(est.rateDiffEa).toBe(8.82);
    expect(est.hasSaving).toBe(true);
  });

  it("shows no saving when the observed bank rate is at or above the loan's E.A.", () => {
    const cheapLoan: ComparableLoan = { ...loan, ea: 16, currentMonthly: 484_600, remainingInterest: 1_630_400 };
    const result = compareLoanToBankRates(cheapLoan, snapshot, "free_investment", TODAY);
    expect(result.status).toBe("ready");
    expect(result.best).toBeNull();
    expect(result.rows.every((r) => !r.hasSaving)).toBe(true);
  });

  it("returns no savings and empty rows when bank rates are missing or stale", () => {
    expect(compareLoanToBankRates(loan, null, "free_investment", TODAY)).toEqual({
      status: "missing",
      rows: [],
      best: null,
      fromDate: null,
      asOfDate: null,
    });
    expect(compareLoanToBankRates(loan, snapshot, "free_investment", "2027-01-26")).toEqual({
      status: "stale",
      rows: [],
      best: null,
      fromDate: "2026-10-02",
      asOfDate: "2026-12-11",
    });
  });

  it("converts a computed debt and strips monthly insurance charges from the monthly baseline", () => {
    const converted = toComparableLoan({
      debt: { id: 7, name: "Car loan", interestRate: 24, monthlyCharges: 45_000 },
      currentBalance: 10_000_000,
      monthsRemaining: 24,
      neverPaysOff: false,
      instalment: 573_711,
      remainingInterest: 2_689_063,
    });
    expect(converted).toEqual({
      id: 7,
      name: "Car loan",
      remainingBalance: 10_000_000,
      monthsRemaining: 24,
      ea: 26.82,
      currentMonthly: 528_711,
      remainingInterest: 2_689_063,
    });
    expect(toComparableLoan({ debt: { id: 8, name: "No rate", interestRate: null }, currentBalance: 5_000_000, monthsRemaining: 12, neverPaysOff: false, instalment: 450_000, remainingInterest: 0 })).toBeNull();
    expect(toComparableLoan({ debt: { id: 9, name: "Stuck", interestRate: 24 }, currentBalance: 5_000_000, monthsRemaining: 12, neverPaysOff: true, instalment: 50_000, remainingInterest: 0 })).toBeNull();
  });
});

describe("refreshBankRates", () => {
  beforeAll(() => migrateTestDb());
  afterAll(() => removeTestDb());
  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await clearFixtures();
    await currency("COP");
  });

  async function currency(value: string) {
    const { db } = await import("@/db");
    const { appSettings } = await import("@/db/schema");
    await db.insert(appSettings).values({ key: "default_currency", value }).onConflictDoUpdate({ target: appSettings.key, set: { value } });
  }
  const store = () => import("@/lib/rate-reference-store");
  // The portal: the newest cutoff first, then one page of rows per weekly cutoff. The rows
  // come with the newest one; the week before has none.
  const answers = (text: string, status = 200, latest = "2026-12-11") =>
    vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      if (url.searchParams.get("$select") === "max(fecha_corte) as latest") return new Response(JSON.stringify([{ latest: `${latest}T00:00:00.000` }]), { status });
      return new Response(url.searchParams.get("$where")!.includes(latest) ? text : "[]", { status });
    });
  const refresh = async (fetchImpl: typeof fetch, now: string) => (await store()).refreshBankRates({ fetchImpl, now: new Date(now) });
  const body = JSON.stringify(aggregatedFixture);

  it("stores minimal rows, then waits 14 days before asking again", async () => {
    const fetchImpl = answers(body);
    expect(await refresh(fetchImpl, "2026-12-25T12:00:00Z")).toBe("updated");
    const stored = await (await store()).getBankRates();
    expect(stored?.asOfDate).toBe("2026-12-11");
    expect(stored?.rows).toHaveLength(4);
    expect(await refresh(fetchImpl, "2027-01-05T12:00:00Z")).toBe("not-due");
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("sends a fixed SoQL query to qzsc-9esp with zero household data", async () => {
    const fetchImpl = answers(body);
    await refresh(fetchImpl, "2026-12-25T12:00:00Z");
    expect(fetchImpl.mock.calls.map(([url]) => String(url))).toEqual([latestCutRequestUrl(), bankRatesPageUrl("2026-12-11", 0), bankRatesPageUrl("2026-12-04", 0)]);
    const [url, init] = fetchImpl.mock.calls[1];
    const parsed = new URL(String(url));
    expect(parsed.origin + parsed.pathname).toBe("https://www.datos.gov.co/resource/qzsc-9esp.json");
    expect([...parsed.searchParams.keys()]).toEqual(["$select", "$where", "$order", "$limit", "$offset"]);
    expect(init?.headers).toEqual({ Accept: "application/json", "User-Agent": "rate-reference/1.0" });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.body).toBeUndefined();
  });

  it("reads every page of a cutoff", async () => {
    const full = JSON.stringify(Array.from({ length: 5_000 }, () => ({ nombre_entidad: "Banco Norte", producto_de_cr_dito: "Libranza otros", fecha_corte: "2026-12-11T00:00:00.000", tasa_efectiva_promedio: "15", montos_desembolsados: "1000", numero_de_creditos: "1" })));
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      if (url.searchParams.get("$select") === "max(fecha_corte) as latest") return new Response('[{"latest":"2026-12-11T00:00:00.000"}]');
      const first = url.searchParams.get("$offset") === "0" && url.searchParams.get("$where")!.includes("2026-12-11");
      return new Response(first ? full : "[]");
    });
    expect(await refresh(fetchImpl, "2026-12-25T12:00:00Z")).toBe("updated");
    expect(fetchImpl).toHaveBeenCalledWith(bankRatesPageUrl("2026-12-11", 1), expect.anything());
    expect((await (await store()).getBankRates())?.rows).toMatchObject([{ bank: "Banco Norte", ea: 15, credits: 5_000 }]);
  });

  it("asks nothing in another currency", async () => {
    await currency("EUR");
    const fetchImpl = answers(body);
    expect(await refresh(fetchImpl, "2026-12-25T12:00:00Z")).toBe("not-cop");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("keeps the last good snapshot on failure, backs off an hour, and ignores unchanged cutoffs", async () => {
    await refresh(answers(body), "2026-12-25T12:00:00Z");
    const good = await (await store()).getBankRates();

    const failures: (typeof fetch)[] = [
      async () => { throw new TypeError("fetch failed"); },
      async () => { throw new DOMException("timed out", "TimeoutError"); },
      answers("down", 503),
      answers("<html>challenge</html>"),
      answers("[]"),
      answers(" ".repeat(3_000_001)),
    ];
    for (const [i, fails] of failures.entries()) {
      expect(await refresh(fails, `2027-01-${10 + i}T12:00:00Z`), `failure ${i}`).toBe("failed");
      expect(await (await store()).getBankRates()).toEqual(good);
    }

    const sameCutoff = answers(body);
    expect(await refresh(sameCutoff, "2027-01-15T12:30:00Z")).toBe("not-due");
    expect(await refresh(sameCutoff, "2027-01-16T12:00:00Z")).toBe("unchanged");
    expect(await (await store()).getBankRates()).toEqual(good);

    // Newer cutoff date updates the stored snapshot.
    const newerBody = JSON.stringify(aggregatedFixture.map((r) => ({ ...r, to_date: "2026-12-25T00:00:00.000" })));
    expect(await refresh(answers(newerBody, 200, "2026-12-25"), "2027-01-17T12:00:00Z")).toBe("updated");
    expect((await (await store()).getBankRates())?.asOfDate).toBe("2026-12-25");
  });
});

describe("loan cost view integration and i18n", () => {
  const section = fs.readFileSync("src/app/debts/cost/loan-rates-section.tsx", "utf8");

  it("gates savings behind ready status and shows disclaimer, source and licence", () => {
    expect(section).toContain('comparison.status === "ready"');
    expect(section).toContain('comparison.status === "stale"');
    expect(section).toContain('comparison.status === "missing"');
    expect(section).toContain("BANK_RATES_DATASET_ID");
    expect(section).toContain("BANK_RATES_LICENSE");
    expect(section).toContain('t("disclaimer")');
  });

  it("carries disclaimer, source attribution and Spanish accents across es/en/nl", () => {
    for (const locale of ["es", "en", "nl"] as const) {
      const messages = JSON.parse(fs.readFileSync(`messages/${locale}.json`, "utf8")) as {
        cardCost: { loanRates: { disclaimer: string; sourceWithDates: string; products: { free_investment: string } } };
      };
      const lr = messages.cardCost.loanRates;
      expect(lr.disclaimer.length, locale).toBeGreaterThan(20);
      expect(lr.sourceWithDates, locale).toContain("{dataset}");
      expect(lr.sourceWithDates, locale).toContain("{from}");
      expect(lr.sourceWithDates, locale).toContain("{to}");
      expect(lr.sourceWithDates, locale).toContain("{license}");
    }
    const es = JSON.parse(fs.readFileSync("messages/es.json", "utf8")) as {
      cardCost: { loanRates: { title: string; products: { free_investment: string }; sourceWithDates: string } };
    };
    expect(es.cardCost.loanRates.title).toContain("préstamo");
    expect(es.cardCost.loanRates.products.free_investment).toBe("Libre inversión");
    expect(es.cardCost.loanRates.sourceWithDates).toContain("Atribución");
  });
});
