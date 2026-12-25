// Guards of the statement originals: safe display names, no path traversal, magic-byte
// and size checks, and the period/account a parsed file covers.
import { describe, expect, it } from "vitest";
import {
  MAX_STATEMENT_FILE_BYTES,
  matchesStatementFileMagic,
  periodOfRows,
  sanitizeStatementFileName,
  singleAccountOfRows,
  statementFileContentType,
  statementFileTypeForName,
  statementFilePath,
} from "@/lib/statement-files";

describe("statement file names and types", () => {
  it("strips paths and control characters from the display name", () => {
    expect(sanitizeStatementFileName("../../secreto.csv")).toBe("secreto.csv");
    expect(sanitizeStatementFileName("C:\\datos\\extracto.pdf")).toBe("extracto.pdf");
    expect(sanitizeStatementFileName("ex\ttracto.xlsx")).toBe("extracto.xlsx");
    expect(sanitizeStatementFileName("")).toBe("extracto.csv");
  });

  it("resolves the stored content type from the generated extension only", () => {
    expect(statementFileContentType("123-ab.csv")).toBe("text/csv");
    expect(statementFileContentType("123-ab.pdf")).toBe("application/pdf");
    expect(statementFileContentType("123-ab.exe")).toBeNull();
    expect(statementFileTypeForName("extracto.XLSX")?.mime).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(statementFileTypeForName("extracto.html")).toBeNull();
  });

  it("refuses unsafe on-disk names even when asked directly", () => {
    expect(statementFilePath("../finance.db")).toBeNull();
    expect(statementFilePath("a/b.csv")).toBeNull();
    expect(statementFilePath("..")).toBeNull();
  });
});

describe("statement file content guards", () => {
  it("checks the magic header of PDF and XLSX, and refuses empty CSV bytes", () => {
    expect(matchesStatementFileMagic(new Uint8Array(Buffer.from("%PDF-1.4 ejemplo")), "application/pdf")).toBe(true);
    expect(matchesStatementFileMagic(new Uint8Array(Buffer.from("no es pdf")), "application/pdf")).toBe(false);
    expect(matchesStatementFileMagic(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00]), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")).toBe(true);
    expect(matchesStatementFileMagic(new Uint8Array(Buffer.from("Fecha,Importe\n")), "text/csv")).toBe(true);
    expect(matchesStatementFileMagic(new Uint8Array(), "text/csv")).toBe(false);
    expect(MAX_STATEMENT_FILE_BYTES).toBe(10 * 1024 * 1024);
  });

  it("derives the period and single account of parsed rows, ignoring unreadable dates", () => {
    const rows = [
      { date: "2026-12-03", account: "999 000 111" },
      { date: "no-es-fecha", account: "999000111" },
      { date: "2026-12-01", account: " 999 000 111 " },
    ];
    expect(periodOfRows(rows)).toEqual({ from: "2026-12-01", to: "2026-12-03" });
    expect(singleAccountOfRows(rows)).toBe("999000111");
    expect(singleAccountOfRows([{ account: "111" }, { account: "222" }])).toBeNull();
    expect(periodOfRows([{ date: "mala" }])).toEqual({ from: null, to: null });
  });
});
