// The other prints a payroll provider produces (invented fixtures, no real data): a
// label/amount summary, a table without the "Concepto" column, and the prima and
// vacation settlements.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { detectPayslipDocumentType, isPayslipText, parsePayslipText } from "@/lib/payslip-parser";

const read = (name: string) => readFileSync(`tests/fixtures/${name}.txt`, "utf8");

describe.each([
  ["payslip-resumen", "salary", "2025-04-01", "2025-04-30", 4_500_000, 480_000, 4_020_000],
  ["payslip-sin-concepto", "salary", "2025-01-01", "2025-01-31", 5_000_000, 360_000, 4_640_000],
  ["payslip-liquidacion-prima", "prima", "2025-01-01", "2025-06-30", 2_000_000, 0, 2_000_000],
  ["payslip-liquidacion-vacaciones", "vacations", "2025-07-07", "2025-07-27", 2_000_000, 160_000, 1_840_000],
] as const)("%s", (name, type, from, to, earned, deducted, net) => {
  it("is recognised, typed, dated and balanced", () => {
    const text = read(name);
    expect(isPayslipText(text)).toBe(true);
    expect(detectPayslipDocumentType(text)).toBe(type);
    const payslip = parsePayslipText(text)!;
    expect(payslip).toMatchObject({ periodFrom: from, periodTo: to, totalEarned: earned, totalDeducted: deducted, netPaid: net });
    expect(payslip.employer).toBe("Industrias del Valle S.A.S.");
    expect(payslip.warnings).toEqual([]);
    // Nothing of the employee survives: no name or id in any concept.
    expect(JSON.stringify(payslip)).not.toMatch(/PERSONA|1000000000/);
  });
});

describe("summary concepts", () => {
  it("keeps the days on the salary and skips zero rows and the contract salary", () => {
    const { concepts } = parsePayslipText(read("payslip-resumen"))!;
    expect(concepts.map((c) => c.name)).toEqual(["Sueldo", "Otros devengados", "Aportes Salud EPS", "Aportes Pensión", "Retención en la Fuente", "Fondo de Solidaridad"]);
    expect(concepts[0]!.quantity).toBe(30);
  });
});
