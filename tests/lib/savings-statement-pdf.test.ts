// The Bancolombia savings statement read from the text a PDF extractor returns: the
// same rows, hashes and reconciliation warnings as the XLSX export of the same
// period, and running balances/summary totals reported when they do not add up.
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { buildStatementParsedRows } from "@/lib/card-statement";
import { parseSavingsStatementFromXlsx, parseSavingsStatementPdf } from "@/lib/savings-statement";

const xlsxFixture = fs.readFileSync("tests/fixtures/bancolombia-savings.xlsx");
const pdfText = fs.readFileSync("tests/fixtures/bancolombia-savings-pdf.txt", "utf8");
const xlsx = parseSavingsStatementFromXlsx(new Uint8Array(xlsxFixture))!;
const pdf = parseSavingsStatementPdf(pdfText)!;

describe("savings statement PDF", () => {
  it("reads header, summary, repeated page header/footer and every column like the XLSX", () => {
    expect(pdf).not.toBeNull();
    expect(pdf.statementType).toBe("savings");
    expect(pdf.accountNumber).toBe("10550077889");
    expect(pdf.from).toBe("2025-12-01");
    expect(pdf.to).toBe("2026-01-31");
    expect(pdf.summary).toEqual(xlsx.summary);
    expect(pdf.rows).toEqual(xlsx.rows);
    expect(pdf.warnings).toEqual([]);
    expect(pdf.reconciled).toBe(true);
  });

  it("keeps SUCURSAL and DCTO. out of the description and derives the same hashes as the XLSX", () => {
    const market = pdf.rows.find((row) => row.name === "PAGO SUPERMERCADO CENTRAL")!;
    expect(market).toMatchObject({
      branch: "SUCURSAL NORTE",
      reference: "000123",
      amount: -120500.5,
      balance: 2093149.75,
    });
    const pdfHashes = buildStatementParsedRows(pdf.rows, "10550077889").map((row) => row.parsed.hash);
    const xlsxHashes = buildStatementParsedRows(xlsx.rows, "10550077889").map((row) => row.parsed.hash);
    expect(pdfHashes).toEqual(xlsxHashes);
  });

  it("reports a running balance that does not add up", () => {
    const wrong = parseSavingsStatementPdf(pdfText.replace("2,093,149.75", "2,000,000.00"))!;
    expect(wrong.reconciled).toBe(false);
    expect(wrong.warnings).toContainEqual({
      code: "runningBalanceMismatch",
      rowIndex: 3,
      date: "2025-12-15",
      expected: 2093149.75,
      actual: 2000000,
    });
  });

  it("reports summary totals that do not add up", () => {
    const wrong = parseSavingsStatementPdf(
      pdfText
        .replace("TOTAL ABONOS   $   530,795.92", "TOTAL ABONOS   $   500,000.00")
        .replace("TOTAL CARGOS   $   1,090,795.92", "TOTAL CARGOS   $   1,000,000.00"),
    )!;
    expect(wrong.warnings.map((warning) => warning.code)).toEqual(
      expect.arrayContaining(["creditsMismatch", "debitsMismatch"]),
    );
  });

  it("rejects text that is not a savings statement", () => {
    expect(parseSavingsStatementPdf("ESTADO DE CUENTA\nDESDE: 2025/01/01 HASTA: 2025/01/31\n")).toBeNull();
    expect(parseSavingsStatementPdf("")).toBeNull();
  });
});
