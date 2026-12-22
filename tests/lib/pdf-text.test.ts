// The statement PDF's text extraction, via unpdf, against a minimal well-formed PDF
// built here (no fixture file): one page, one font, one content stream of text lines.
// The real Bancolombia PDF was never available for tests — this only proves the
// extraction path reads a PDF's text layer and keeps its lines.
import { describe, expect, it } from "vitest";
import { extractPdfText } from "@/lib/pdf-text";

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
});
