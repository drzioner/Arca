// The pure rules of the payslip income (lib/payslip-dates.ts) and the document types
// (lib/payslip-parser.ts): the pay date a save suggests, the window a recorded salary
// matches in (never a duplicate), and the type a statement's text carries. Hand-computed
// expectations; no database.
import { describe, expect, it } from "vitest";
import { detectPayslipDocumentType, payslipExtraFigures, type PayslipConcept } from "@/lib/payslip-parser";
import {
  addDays,
  canRegisterPayslipIncome,
  incomeRegistrationDisabledBefore,
  lastBusinessDayOfPeriod,
  payslipIncomeMatchStrength,
  payslipIncomeMatches,
  payslipIncomeWindow,
  PAYSLIP_INCOME_AMOUNT_TOLERANCE,
  PAYSLIP_INCOME_WINDOW_DAYS,
  PAYSLIP_INCOME_WINDOW_DAYS_AFTER,
  PAYSLIP_INCOME_WINDOW_DAYS_BEFORE,
} from "@/lib/payslip-dates";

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

  it("matches the same net amount from the last 10 days of the period to 7 days after it", () => {
    expect(PAYSLIP_INCOME_WINDOW_DAYS_BEFORE).toBe(10);
    expect(PAYSLIP_INCOME_WINDOW_DAYS_AFTER).toBe(7);
    expect(PAYSLIP_INCOME_WINDOW_DAYS).toBe(7);
    expect(payslipIncomeWindow(periodTo)).toEqual({ from: "2026-12-21", to: "2027-01-07" });
    expect(payslipIncomeMatches({ date: "2026-12-21", amount: 3_574_000 }, periodTo, 3_574_000)).toBe(true);
    // The real payday often lands before the period's printed end (23 December).
    expect(payslipIncomeMatches({ date: "2026-12-23", amount: 3_574_000 }, periodTo, 3_574_000)).toBe(true);
    expect(payslipIncomeMatches({ date: "2026-12-30", amount: 3_574_000 }, periodTo, 3_574_000)).toBe(true);
    expect(payslipIncomeMatches({ date: "2026-12-31", amount: 3_574_000 }, periodTo, 3_574_000)).toBe(true);
    expect(payslipIncomeMatches({ date: "2027-01-05", amount: 3_574_000 }, periodTo, 3_574_000)).toBe(true);
    expect(payslipIncomeMatches({ date: "2027-01-07", amount: 3_574_000 }, periodTo, 3_574_000)).toBe(true);
    expect(payslipIncomeMatches({ date: "2026-12-20", amount: 3_574_000 }, periodTo, 3_574_000)).toBe(false);
    expect(payslipIncomeMatches({ date: "2027-01-08", amount: 3_574_000 }, periodTo, 3_574_000)).toBe(false);
    expect(addDays("2026-12-31", 7)).toBe("2027-01-07");
  });

  it("tolerates one currency unit for the automatic match", () => {
    expect(PAYSLIP_INCOME_AMOUNT_TOLERANCE).toBe(1);
    expect(payslipIncomeMatches({ date: "2027-01-02", amount: 3_574_000.99 }, periodTo, 3_574_000)).toBe(true);
    expect(payslipIncomeMatches({ date: "2027-01-02", amount: 3_574_001 }, periodTo, 3_574_000)).toBe(true);
    expect(payslipIncomeMatches({ date: "2027-01-02", amount: 3_574_001.01 }, periodTo, 3_574_000)).toBe(false);
    expect(payslipIncomeMatches({ date: "2027-01-02", amount: 3_573_999.01 }, periodTo, 3_574_000)).toBe(true);
    expect(payslipIncomeMatches({ date: "2027-01-02", amount: 3_573_998.99 }, periodTo, 3_574_000)).toBe(false);
  });

  it("classifies a rounded amount within 1% as a near match for confirmation", () => {
    expect(payslipIncomeMatchStrength({ date: "2026-12-23", amount: 3_574_000 }, periodTo, 3_574_000)).toBe("exact");
    expect(payslipIncomeMatchStrength({ date: "2026-12-23", amount: 3_574_001 }, periodTo, 3_574_000)).toBe("exact");
    expect(payslipIncomeMatchStrength({ date: "2026-12-23", amount: 3_574_010 }, periodTo, 3_574_000)).toBe("near");
    expect(payslipIncomeMatchStrength({ date: "2026-12-23", amount: 3_574_000 - 35_740 }, periodTo, 3_574_000)).toBe("near");
    expect(payslipIncomeMatchStrength({ date: "2026-12-23", amount: 3_574_000 + 35_741 }, periodTo, 3_574_000)).toBe(null);
    expect(payslipIncomeMatchStrength({ date: "2026-12-20", amount: 3_574_010 }, periodTo, 3_574_000)).toBe(null);
  });

  it("never matches a payslip without a period or a non-positive net", () => {
    expect(payslipIncomeMatches({ date: "2027-01-02", amount: 3_574_000 }, null, 3_574_000)).toBe(false);
    expect(payslipIncomeMatches({ date: "2027-01-02", amount: 0 }, periodTo, 0)).toBe(false);
    expect(payslipIncomeMatchStrength({ date: "2027-01-02", amount: 3_574_000 }, null, 3_574_000)).toBe(null);
    expect(payslipIncomeMatchStrength({ date: "2027-01-02", amount: 3_574_000 }, periodTo, -1)).toBe(null);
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

describe("canRegisterPayslipIncome", () => {
  it("needs a salary document, a positive net and a pay date", () => {
    expect(canRegisterPayslipIncome({ documentType: "salary", netPaid: 3_574_000, payDate: "2026-12-31" })).toBe(true);
    // Older periods can still be opted in by the owner (default is off, see incomeRegistrationDisabledBefore).
    expect(canRegisterPayslipIncome({ documentType: "salary", netPaid: 3_574_000, payDate: "2025-12-31" })).toBe(true);
    expect(canRegisterPayslipIncome({ documentType: "salary", netPaid: 0, payDate: "2026-12-31" })).toBe(false);
    expect(canRegisterPayslipIncome({ documentType: "salary", netPaid: null, payDate: "2026-12-31" })).toBe(false);
    expect(canRegisterPayslipIncome({ documentType: "salary", netPaid: -50, payDate: "2026-12-31" })).toBe(false);
    expect(canRegisterPayslipIncome({ documentType: "prima", netPaid: 3_574_000, payDate: "2026-12-31" })).toBe(false);
    expect(canRegisterPayslipIncome({ documentType: "salary", netPaid: 3_574_000, payDate: "" })).toBe(false);
  });
});

describe("detectPayslipDocumentType", () => {
  it("reads the benefit a print names in its title, interest on cesantías apart", () => {
    expect(detectPayslipDocumentType("PAGO DE CESANTIAS\nTotal devengado")).toBe("cesantias");
    expect(detectPayslipDocumentType("PAGO DE INTERESES CESANTIAS\nTotal devengado")).toBe("cesantias_interest");
    expect(detectPayslipDocumentType("PRIMA DE SERVICIOS\nTotal devengado")).toBe("prima");
    expect(detectPayslipDocumentType("Nómina # 001 Diciembre 2026\nConcepto Nómina\nSueldo\nNeto Pagado")).toBe("salary");
    expect(detectPayslipDocumentType("Desprendible de nómina\nConcepto\nSueldo\nNeto Pagado")).toBe("salary");
  });

  it("ignores benefit names that only appear in the concept lines", () => {
    const monthly = [
      "Nómina # 001 Diciembre 2026",
      "Concepto Nómina   Cantidad   Valor Unitario   Devengado   Deducido",
      "Sueldo 30 150.000 4.500.000",
      "Prima de Servicios 1 250.000 250.000",
      "Cesantías 1 1.500.000 1.500.000",
      "Intereses de cesantías 1 187.500 187.500",
      "Aportes Pension 1 405.000",
      "Neto Pagado 3.574.000",
    ].join("\n");
    expect(detectPayslipDocumentType(monthly)).toBe("salary");
  });

  it("returns other for a statement without a payroll title", () => {
    expect(detectPayslipDocumentType("Taller Mecánico Gómez S.A.S.\nConcepto Devengado Deducido\nSueldo 4.500.000\nNeto Pagado 3.759.000")).toBe("other");
    expect(detectPayslipDocumentType("Certificado de ingresos y retenciones\nConcepto Valor\nSueldo 4.500.000")).toBe("other");
    expect(detectPayslipDocumentType("")).toBe("other");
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
