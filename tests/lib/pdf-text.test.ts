// The statement PDF's text extraction, via unpdf, against a minimal well-formed PDF
// built here (no fixture file): one page, one font, one content stream of text lines.
// The encrypted fixture is an invented PDF encoded with qpdf
// (`qpdf --encrypt clave-inventada-2026 owner-inventado 256 -- plain.pdf encrypted.pdf`);
// the real Bancolombia PDF was never available for tests.
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { extractPdfText, PdfPasswordError } from "@/lib/pdf-text";

const ENCRYPTED_PASSWORD = "clave-inventada-2026";
const encryptedFixture = () => new Uint8Array(fs.readFileSync("tests/fixtures/pdf-encrypted.pdf"));

/** A valid single-page PDF whose page shows `lines`, with computed xref offsets. */
function buildPdf(lines: string[]): Uint8Array {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const content = lines
    .map((line, i) => `BT /F1 11 Tf 40 ${740 - i * 16} Td (${line.replace(/([()\\])/g, "\\$1")}) Tj ET`)
    .join("\n");
  objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefStart = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

describe("extractPdfText", () => {
  it("reads a PDF's text layer, line breaks included", async () => {
    const bytes = buildPdf([
      "Extracto de tarjeta de credito",
      "15/12/2026 TIENDA ANDINA $ 189.000,00",
      "ABONO SUCURSAL VIRTUAL $ -2.900.000,00",
    ]);
    const text = await extractPdfText(bytes);
    expect(text).toContain("Extracto de tarjeta de credito");
    expect(text).toContain("15/12/2026 TIENDA ANDINA $ 189.000,00");
    expect(text).toContain("ABONO SUCURSAL VIRTUAL");
  });

  it("throws on bytes that are not a PDF", async () => {
    await expect(extractPdfText(new TextEncoder().encode("definitely not a pdf"))).rejects.toThrow();
  });

  it("reports a password-protected PDF when no password is given", async () => {
    const result = extractPdfText(encryptedFixture());
    await expect(result).rejects.toBeInstanceOf(PdfPasswordError);
    await expect(extractPdfText(encryptedFixture())).rejects.toMatchObject({ reason: "needsPassword" });
  });

  it("reports a wrong password", async () => {
    await expect(extractPdfText(encryptedFixture(), "clave-equivocada")).rejects.toMatchObject({
      name: "PdfPasswordError",
      reason: "wrongPassword",
    });
  });

  it("reads the text once the right password is given", async () => {
    const text = await extractPdfText(encryptedFixture(), ENCRYPTED_PASSWORD);
    expect(text).toContain("Extracto inventado de prueba");
    expect(text).toContain("COMPRA INVENTADA UNO");
    expect(text).toContain("Neto Pagado 4.095.000");
  });
});
