// Tests for the savings XLSX reader, the Bancolombia savings-statement parser and
// its reconciliation warnings. Fixtures are invented XLSX workbooks in the same
// layout (repeated header blocks, multiple sheets, a period crossing New Year).
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { buildStatementParsedRows } from "@/lib/card-statement";
import { MAX_XLSX_BYTES, XlsxError, readXlsxWorkbook } from "@/lib/xlsx";
import {
  parseSavingsStatement,
  parseSavingsStatementFromXlsx,
  parseUsAmount,
  resolveMovementDate,
} from "@/lib/savings-statement";

const fixture = fs.readFileSync("tests/fixtures/bancolombia-savings.xlsx");
const mismatchFixture = fs.readFileSync("tests/fixtures/bancolombia-savings-mismatch.xlsx");

describe("readXlsxWorkbook", () => {
  it("reads shared-string and inline-string workbooks in sheet order", () => {
    const workbook = readXlsxWorkbook(new Uint8Array(fixture));
    expect(workbook.sheets.map((s) => s.name)).toEqual(["Movimientos", "Anexo", "Continuacion"]);
    expect(workbook.sheets[0].rows[0][0]).toBe("Información Cliente:");
    const inline = readXlsxWorkbook(new Uint8Array(mismatchFixture));
    expect(inline.sheets[0].rows[0][0]).toBe("Información Cliente:");
  });

  it("rejects non-XLSX bytes and oversized files", () => {
    expect(() => readXlsxWorkbook(new TextEncoder().encode("not a zip"))).toThrow(XlsxError);
    let error: unknown;
    try {
      readXlsxWorkbook(new Uint8Array(MAX_XLSX_BYTES + 1));
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(XlsxError);
    expect((error as XlsxError).code).toBe("tooLarge");
  });

  it("rejects a forged zip with a suspicious compression ratio", () => {
    // Minimal ZIP with one entry claiming 1 MB uncompressed from 10 bytes compressed.
    const name = Buffer.from("xl/workbook.xml");
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(10, 18);
    local.writeUInt32LE(1_000_000, 22);
    local.writeUInt16LE(name.length, 26);
    name.copy(local, 30);
    const data = Buffer.alloc(10);
    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(10, 20);
    central.writeUInt32LE(1_000_000, 24);
    central.writeUInt16LE(name.length, 28);
    name.copy(central, 46);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(1, 8);
    eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(central.length, 12);
    eocd.writeUInt32LE(local.length + data.length, 16);
    const zip = Buffer.concat([local, data, central, eocd]);
    let error: unknown;
    try {
      readXlsxWorkbook(new Uint8Array(zip));
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(XlsxError);
    expect((error as XlsxError).code).toBe("tooLarge");
  });
});

describe("parseUsAmount", () => {
  it("reads US-formatted signed amounts including short cents and symbols", () => {
    expect(parseUsAmount("-999,999.99")).toBe(-999999.99);
    expect(parseUsAmount("9.99")).toBe(9.99);
    expect(parseUsAmount(".99")).toBe(0.99);
    expect(parseUsAmount("$ 1,234.50")).toBe(1234.5);
    expect(parseUsAmount("(50.00)")).toBe(-50);
    expect(parseUsAmount("")).toBeNull();
    expect(parseUsAmount("abc")).toBeNull();
    expect(parseUsAmount("1,23")).toBeNull();
  });
});

describe("resolveMovementDate", () => {
  it("resolves d/mm across a year boundary from DESDE/HASTA", () => {
    expect(resolveMovementDate("15/12", "2025-12-01", "2026-01-31")).toBe("2025-12-15");
    expect(resolveMovementDate("2/01", "2025-12-01", "2026-01-31")).toBe("2026-01-02");
    expect(resolveMovementDate("5/03", "2026-03-01", "2026-03-31")).toBe("2026-03-05");
    expect(resolveMovementDate("31/02", "2026-03-01", "2026-03-31")).toBeNull();
  });
});

describe("parseSavingsStatement", () => {
  const statement = parseSavingsStatementFromXlsx(new Uint8Array(fixture))!;

  it("reads the header block, summary and every movement across repeated blocks and sheets", () => {
    expect(statement).not.toBeNull();
    expect(statement.statementType).toBe("savings");
    expect(statement.accountNumber).toBe("10550077889");
    expect(statement.from).toBe("2025-12-01");
    expect(statement.to).toBe("2026-01-31");
    expect(statement.summary).toEqual({
      openingBalance: 2500000,
      totalCredits: 530795.92,
      totalDebits: 1090795.92,
      closingBalance: 1940000,
    });
    expect(statement.rows).toHaveLength(12);
    expect(statement.rows.map((r) => r.date)).toEqual([
      "2025-12-05", "2025-12-06", "2025-12-10", "2025-12-15", "2025-12-20", "2025-12-31",
      "2026-01-02", "2026-01-05", "2026-01-10", "2026-01-10", "2026-01-20", "2026-01-25",
    ]);
    expect(statement.warnings).toEqual([]);
    expect(statement.reconciled).toBe(true);
  });

  it("keeps VALOR's app sign, the running SALDO, SUCURSAL and DCTO.", () => {
    const market = statement.rows.find((r) => r.name === "PAGO SUPERMERCADO CENTRAL")!;
    expect(market.amount).toBe(-120500.5);
    expect(market.branch).toBe("SUCURSAL NORTE");
    expect(market.reference).toBe("000123");
    expect(market.balance).toBe(2093149.75);
    expect(statement.rows.find((r) => r.name === "ABONO INTERESES AHORROS")!.amount).toBe(18450.25);
    expect(statement.rows.find((r) => r.name === "TRANSFERENCIA A NEQUI")!.amount).toBe(-300000);
    expect(statement.rows.find((r) => r.name === "TRANSFERENCIA DESDE NEQUI")!.amount).toBe(500000);
  });

  it("classifies savings interest and the 4x1000 tax", () => {
    const interest = statement.rows.filter((r) => r.kind === "interest");
    expect(interest).toHaveLength(2);
    expect(interest.every((r) => r.amount > 0)).toBe(true);
    const tax = statement.rows.filter((r) => r.kind === "tax");
    expect(tax).toHaveLength(2);
    expect(tax.map((r) => r.amount)).toEqual([-4800, -1600]);
    expect(statement.rows.find((r) => r.name === "PAGO SUPERMERCADO CENTRAL")!.kind).toBe("movement");
  });

  it("gives equal movements distinct count-aware hashes and files them on the account", () => {
    const parsed = buildStatementParsedRows(statement.rows, "10550077889");
    const panaderia = parsed.filter((r) => r.parsed.name === "PAGO PANADERIA BARRIO");
    expect(panaderia).toHaveLength(2);
    expect(panaderia[0].parsed.hash).not.toBe(panaderia[1].parsed.hash);
    expect(panaderia.every((r) => r.parsed.direction === "expense" && r.parsed.amount === 60000)).toBe(true);
    expect(panaderia[0].parsed.reportedBalance).toBe(2001549.75);
    const interest = parsed.find((r) => r.parsed.name === "ABONO INTERESES AHORROS")!;
    expect(interest.parsed.direction).toBe("income");
    expect(interest.parsed.amount).toBe(18450.25);
    // Parsing the same bytes again produces the same hashes.
    const again = buildStatementParsedRows(parseSavingsStatementFromXlsx(new Uint8Array(fixture))!.rows, "10550077889");
    expect(again.map((r) => r.parsed.hash)).toEqual(parsed.map((r) => r.parsed.hash));
  });

  it("warns when TOTAL ABONOS/CARGOS or the running SALDO do not add up", () => {
    const mismatch = parseSavingsStatement(readXlsxWorkbook(new Uint8Array(mismatchFixture)))!;
    expect(mismatch.reconciled).toBe(false);
    const codes = mismatch.warnings.map((w) => w.code);
    expect(codes).toContain("creditsMismatch");
    expect(codes).toContain("debitsMismatch");
    expect(codes).toContain("runningBalanceMismatch");
    const credits = mismatch.warnings.find((w) => w.code === "creditsMismatch")!;
    expect(credits).toMatchObject({ expected: 900000, actual: 1000000 });
    const debits = mismatch.warnings.find((w) => w.code === "debitsMismatch")!;
    expect(debits).toMatchObject({ expected: 250000, actual: 300000 });
    const running = mismatch.warnings.find((w) => w.code === "runningBalanceMismatch")!;
    expect(running).toMatchObject({ rowIndex: 1, date: "2026-03-02", expected: 800000, actual: 700000 });
  });
});
