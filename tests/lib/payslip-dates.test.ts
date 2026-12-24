// The pure rules of the payslip income (lib/payslip-dates.ts) and the document types
// (lib/payslip-parser.ts): the pay date a save suggests, the window a recorded salary
// matches in (never a duplicate), and the type a statement's text carries. Hand-computed
// expectations; no database.
import { describe, expect, it } from "vitest";
import { detectPayslipDocumentType, payslipExtraFigures, type PayslipConcept } from "@/lib/payslip-parser";
import { addDays, incomeRegistrationDisabledBefore, lastBusinessDayOfPeriod, payslipIncomeMatches, PAYSLIP_INCOME_WINDOW_DAYS } from "@/lib/payslip-dates";

describe("lastBusinessDayOfPeriod", () => {
  it("keeps a weekday and rolls a weekend back", () => {
    // 31 December 2026 is a Thursday.
    expect(lastBusinessDayOfPeriod("2026-12-31")).toBe("2026-12-31");
    // 31 January 2027 is a Sunday: the last business day is Friday the 29th.
    expect(lastBusinessDayOfPeriod("2027-01-31")).toBe("2027-01-29");
    // 28 February 2027 is a Sunday: back two days to Friday the 26th.
    expect(lastBusinessDayOfPeriod("2027-02-28")).toBe("2027-02-26");
    // 30 April 2027 is a Friday.
    expect(lastBusinessDayOfPeriod("2027-04-30")).toBe("2027-04-30");
  });

  it("answers null without a period", () => {
    expect(lastBusinessDayOfPeriod(null)).toBe(null);
  });
});

describe("payslipIncomeMatches", () => {
  const periodTo = "2026-12-31";

  it("matches the same net amount inside the window after the period's end", () => {
    expect(payslipIncomeMatches({ date: "2026-12-31", amount: 3_574_000 }, periodTo, 3_574_000)).toBe(true);
    expect(payslipIncomeMatches({ date: "2027-01-05", amount: 3_574_000 }, periodTo, 3_574_000)).toBe(true);
    expect(payslipIncomeMatches({ date: "2027-01-07", amount: 3_574_000 }, periodTo, 3_574_000)).toBe(true);
    // The window is PAYSLIP_INCOME_WINDOW_DAYS days, inclusive of the period's end.
    expect(PAYSLIP_INCOME_WINDOW_DAYS).toBe(7);
    expect(payslipIncomeMatches({ date: "2027-01-08", amount: 3_574_000 }, periodTo, 3_574_000)).toBe(false);
    expect(addDays("2026-12-31", 7)).toBe("2027-01-07");
  });

  it("never matches another amount, an earlier date, or a payslip without a period", () => {
    expect(payslipIncomeMatches({ date: "2027-01-02", amount: 3_573_999.99 }, periodTo, 3_574_000)).toBe(true); // a cent is the same
    expect(payslipIncomeMatches({ date: "2027-01-02", amount: 3_574_010 }, periodTo, 3_574_000)).toBe(false);
    expect(payslipIncomeMatches({ date: "2026-12-30", amount: 3_574_000 }, periodTo, 3_574_000)).toBe(false);
    expect(payslipIncomeMatches({ date: "2027-01-02", amount: 3_574_000 }, null, 3_574_000)).toBe(false);
    expect(payslipIncomeMatches({ date: "2027-01-02", amount: 0 }, periodTo, 0)).toBe(false);
  });
});

describe("incomeRegistrationDisabledBefore", () => {
  it("disables only a pay date older than the funds-month start", () => {
    expect(incomeRegistrationDisabledBefore("2026-06-01", "2026-05-31")).toBe(true);
    expect(incomeRegistrationDisabledBefore("2026-06-01", "2026-06-01")).toBe(false);
    expect(incomeRegistrationDisabledBefore("2026-06-01", "2027-01-05")).toBe(false);
    expect(incomeRegistrationDisabledBefore(null, "2020-01-01")).toBe(false);
    expect(incomeRegistrationDisabledBefore("2026-06-01", null)).toBe(false);
  });
});

describe("detectPayslipDocumentType", () => {
  it("reads the benefit a print names, interest on cesantías apart", () => {
    expect(detectPayslipDocumentType("PAGO DE CESANTIAS\nTotal devengado")).toBe("cesantias");
    expect(detectPayslipDocumentType("PAGO DE INTERESES CESANTIAS\nTotal devengado")).toBe("cesantias_interest");
    expect(detectPayslipDocumentType("PRIMA DE SERVICIOS\nTotal devengado")).toBe("prima");
    expect(detectPayslipDocumentType("Sueldo\nAportes Pension\nNeto Pagado")).toBe("salary");
    // A salary print that mentions cesantías only in the deductions block is still a
    // salary: the payment blocks carry the payment, so the keyword test stays simple.
  });
});

describe("payslipExtraFigures", () => {
  const line = (name: string, earned: number | null): Pick<PayslipConcept, "name" | "earned" | "deducted"> => ({ name, earned, deducted: null });

  it("adds the benefit lines up and leaves the salary lines out", () => {
    const figures = payslipExtraFigures([
      line("Sueldo", 4_500_000),
      line("Cesantías", 1_500_000),
      line("Cesantías", 250_000),
      line("Intereses de cesantías", 187_500),
      line("Prima de Servicios", 2_250_000),
      line("Vacaciones", 750_000),
      line("Aportes Pension", null),
    ]);
    expect(figures).toEqual({ cesantias: 1_750_000, cesantiasInterest: 187_500, prima: 2_250_000, vacaciones: 750_000 });
  });

  it("answers nothing for a plain salary statement", () => {
    expect(payslipExtraFigures([line("Sueldo", 4_500_000), line("Retencion en la Fuente", null)])).toEqual({});
  });
});
