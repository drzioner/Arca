// Tests for the Colombian payroll (desprendible de nómina) parser. The fixtures are
// invented text in the layout extractPdfText produces (digits invented, never real
// data): a Bancolombia-style print with quantity/unit columns, a plain one with comma
// decimals, a statement whose printed net contradicts its totals, and one without the
// Devengado/Deducido header.
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { classifyConcept, isPayslipText, parsePayslipText } from "@/lib/payslip-parser";

const fixture = fs.readFileSync("tests/fixtures/payslip-bancolombia.txt", "utf8");
const plain = fs.readFileSync("tests/fixtures/payslip-otro-banco.txt", "utf8");
const badNet = fs.readFileSync("tests/fixtures/payslip-neto-errado.txt", "utf8");
const noHeader = fs.readFileSync("tests/fixtures/payslip-sin-encabezado.txt", "utf8");

describe("isPayslipText", () => {
  it("recognises the payroll layout", () => {
    expect(isPayslipText(fixture)).toBe(true);
    expect(isPayslipText(plain)).toBe(true);
  });

  it("rejects a CSV export and empty text", () => {
    expect(isPayslipText('"Datum";"Bedrag"\n"02-03-2026";"12,00"\n"03-03-2026";"1,00"')).toBe(false);
    expect(isPayslipText("")).toBe(false);
  });
});

describe("parsePayslipText", () => {
  const payslip = parsePayslipText(fixture)!;

  it("reads employer and the dd/mm/yyyy period as ISO dates", () => {
    expect(payslip.employer).toBe("Industrias del Valle S.A.S.");
    expect(payslip.periodFrom).toBe("2026-12-01");
    expect(payslip.periodTo).toBe("2026-12-31");
  });

  it("parses the earned concepts with quantity, unit value and amount", () => {
    const sueldo = payslip.concepts.find((c) => c.name === "Sueldo")!;
    expect(sueldo).toMatchObject({ quantity: 30, unitValue: 150_000, earned: 4_500_000, deducted: null });
    const prima = payslip.concepts.find((c) => c.name === "Prima de Servicios")!;
    expect(prima).toMatchObject({ quantity: 1, unitValue: 250_000, earned: 250_000 });
    expect(payslip.concepts.find((c) => c.name === "Conectividad y Movilidad")).toMatchObject({
      quantity: 1,
      unitValue: 150_000,
      earned: 150_000,
    });
  });

  it("parses the deductions from the Deducido column, quantity included", () => {
    // The quantity prints just before the amount, leaning into the Devengado column —
    // it must not be read as an earning.
    const pension = payslip.concepts.find((c) => c.name.startsWith("Aportes Pension"))!;
    expect(pension).toMatchObject({ quantity: 1, earned: null, deducted: 405_000 });
    expect(payslip.concepts.find((c) => c.name.startsWith("Aportes Salud"))).toMatchObject({ deducted: 405_000 });
    expect(payslip.concepts.find((c) => c.name.startsWith("Fondo de Solidaridad"))).toMatchObject({ deducted: 180_000 });
    const retencion = payslip.concepts.find((c) => c.name === "Retencion en la Fuente")!;
    expect(retencion).toMatchObject({ quantity: 1, deducted: 336_000 });
    expect(classifyConcept(retencion.name)).toBe("withholding");
    expect(classifyConcept(pension.name)).toBe("pension");
    expect(classifyConcept("Aportes Salud Obligatoria Sura EPS")).toBe("health");
  });

  it("skips the employer block, the Cargo annotation and the footer", () => {
    const names = payslip.concepts.map((c) => c.name);
    expect(names).toHaveLength(7);
    expect(names.some((n) => n.startsWith("Cargo"))).toBe(false);
    expect(names.some((n) => n.includes("Bogotá"))).toBe(false);
    expect(names.some((n) => n.startsWith("Industrias"))).toBe(false);
  });

  it("reads the printed totals and net, and reconciles", () => {
    expect(payslip.totalEarned).toBe(4_900_000);
    expect(payslip.totalDeducted).toBe(1_326_000);
    expect(payslip.netPaid).toBe(3_574_000);
    expect(payslip.warnings).toEqual([]);
    expect(payslip.reconciled).toBe(true);
  });

  it("does not pick up identity or account numbers", () => {
    const text = JSON.stringify(payslip);
    expect(text).not.toContain("900123456");
  });

  it("warns when the printed net contradicts the totals", () => {
    const parsed = parsePayslipText(badNet)!;
    expect(parsed.netPaid).toBe(3_500_000);
    expect(parsed.warnings).toEqual([
      { code: "netMismatch", expected: 3_500_000, actual: 3_574_000 },
    ]);
    expect(parsed.reconciled).toBe(false);
  });

  it("reads a plain statement with comma decimals and an inline total", () => {
    const parsed = parsePayslipText(plain)!;
    expect(parsed.employer).toBe("Servicios Andinos Ltda.");
    // 16/12/2026 al 15/01/2027 — a period that crosses New Year.
    expect(parsed.periodFrom).toBe("2026-12-16");
    expect(parsed.periodTo).toBe("2027-01-15");
    expect(parsed.concepts.find((c) => c.name === "Salario")).toMatchObject({ earned: 2_100_000, deducted: null });
    expect(parsed.concepts.find((c) => c.name === "Aporte Pension")).toMatchObject({ deducted: 196_000, earned: null });
    expect(parsed.concepts.find((c) => c.name === "Auxilio de Transporte")).toMatchObject({ earned: 162_000 });
    expect(parsed.totalEarned).toBe(2_262_000);
    expect(parsed.totalDeducted).toBe(410_500);
    expect(parsed.netPaid).toBe(1_851_500);
    expect(parsed.reconciled).toBe(true);
  });

  it("falls back to token shape without the Devengado/Deducido header", () => {
    const parsed = parsePayslipText(noHeader)!;
    expect(parsed.employer).toBe("Taller Mecanico Gomez S.A.S.");
    expect(parsed.concepts.find((c) => c.name === "Sueldo")).toMatchObject({ earned: 4_500_000, deducted: null });
    expect(parsed.concepts.find((c) => c.name === "Aporte Pension")).toMatchObject({ deducted: 405_000, earned: null });
    expect(parsed.concepts.find((c) => c.name === "Retencion en la Fuente")).toMatchObject({ deducted: 336_000 });
    expect(parsed.totalEarned).toBe(4_500_000);
    expect(parsed.netPaid).toBe(3_759_000);
    // No period is printed: the only warning is the missing period itself.
    expect(parsed.warnings).toEqual([{ code: "periodMissing" }]);
  });

  it("prefers the employer named beside its NIT over whatever prints first", () => {
    const text = [
      "   Marzo de 2026",
      "   Nómina # 5 al periodo del",
      "   01/03/2026 al 31/03/2026",
      "   Concepto     Devengado      Deducido",
      "   Acme S.A.S.      Nit 900123456",
      "   Sueldo      3.000.000",
      "   Aporte Pension         360.000",
      "   Total   3.000.000     360.000",
      "   Neto Pagado   2.640.000",
    ].join("\n");
    const parsed = parsePayslipText(text)!;
    expect(parsed.employer).toBe("Acme S.A.S.");
    // The NIT line itself is never a concept and never stored.
    expect(parsed.concepts.map((c) => c.name)).toEqual(["Sueldo", "Aporte Pension"]);
    expect(JSON.stringify(parsed)).not.toContain("900123456");
    expect(parsed.reconciled).toBe(true);
  });

  it("never takes the employee's name from a payment certificate block", () => {
    const text = [
      "   Certificado de ingresos y retenciones",
      "   Nombre del empleado: Ana Ejemplo   NIT: 1032456789",
      "   C.C. 1032456789",
      "   Cargo: Analista",
      "   Nombre o razón social: Empresa Ejemplo S.A.S.",
      "   NIT: 900123456-7",
      "   Nómina # 001 al periodo del",
      "   01/12/2026 al 31/12/2026",
      "   Concepto     Devengado      Deducido",
      "   Sueldo      3.000.000",
      "   Aporte Pension         360.000",
      "   Total   3.000.000     360.000",
      "   Neto Pagado   2.640.000",
    ].join("\n");
    expect(parsePayslipText(text)!.employer).toBe("Empresa Ejemplo S.A.S.");
  });

  it("returns null for a document with no payroll table", () => {
    expect(parsePayslipText("Fecha, Concepto, Valor\n2026-01-02, Cafe, 12.000")).toBe(null);
    expect(parsePayslipText("")).toBe(null);
  });
});
