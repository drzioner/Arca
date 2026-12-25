// The shared rule for income-based ratios: a month without salary-like income is not
// enough data ("aún sin datos"), never a tiny denominator that turns ratios into
// absurd percentages. Health and Trends both use these helpers.
import { describe, expect, it } from "vitest";
import { isSalaryLikeIncome, monthsWithSalaryIncome } from "@/lib/income-basis";

const facts = (over: Partial<Parameters<typeof isSalaryLikeIncome>[0]> = {}) => ({
  kind: "income",
  categoryConfigKey: null,
  categoryName: "Otros ingresos",
  description: "ABONO INTERESES",
  recurringIncome: false,
  ...over,
});

describe("isSalaryLikeIncome", () => {
  it("recognises the Salary/Benefits categories and recurring incomes", () => {
    expect(isSalaryLikeIncome(facts({ categoryConfigKey: "Salary" }))).toBe(true);
    expect(isSalaryLikeIncome(facts({ categoryConfigKey: "Benefits" }))).toBe(true);
    expect(isSalaryLikeIncome(facts({ recurringIncome: true }))).toBe(true);
  });

  it("recognises a salary-like category name or bank description", () => {
    expect(isSalaryLikeIncome(facts({ categoryName: "T Salary" }))).toBe(true);
    expect(isSalaryLikeIncome(facts({ categoryName: "Salario" }))).toBe(true);
    expect(isSalaryLikeIncome(facts({ description: "PAGO NOMINA EMPRESA EJEMPLO" }))).toBe(true);
    expect(isSalaryLikeIncome(facts({ description: "MESADA PENSION" }))).toBe(true);
  });

  it("leaves small other income, expenses and refunds out", () => {
    expect(isSalaryLikeIncome(facts())).toBe(false);
    expect(isSalaryLikeIncome(facts({ categoryName: "Intereses", description: "INTERESES CORRIENTES" }))).toBe(false);
    expect(isSalaryLikeIncome(facts({ kind: "paidBack", description: "PAGO NOMINA" }))).toBe(false);
    expect(isSalaryLikeIncome(facts({ kind: "needs", categoryConfigKey: "Salary" }))).toBe(false);
  });
});

describe("monthsWithSalaryIncome", () => {
  const months = [
    { month: "2026-07", income: 1_000, expenses: 9_000 },
    { month: "2026-08", income: 0, expenses: 8_000 },
    { month: "2026-09", income: 5_000_000, expenses: 3_000_000 },
  ];

  it("keeps only months with a salary-like income", () => {
    expect(monthsWithSalaryIncome(months, new Set(["2026-09"])).map((m) => m.month)).toEqual(["2026-09"]);
  });

  it("is empty when none has one, so ratios stay unmeasured", () => {
    expect(monthsWithSalaryIncome(months, new Set())).toEqual([]);
  });
});
