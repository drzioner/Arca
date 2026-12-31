import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import { parseDianPdfPages, parseDianPdf } from "@/lib/dian-pdf-parser";

const CUFE = "b1c2d3e4f5061728394a5b6c7d8e9f01".repeat(3);

const PRODUCT_ROWS = `1 77020849
00131 ATUN PAN AGUA 150G 94 4,00 6.470,59 0,00 0,00 4.917,65 19.00 25.882,35
2 75095460
51932 AXION 94 1,00 12.226,89 3.668,07 0,00 1.626,18 19.00 8.558,82
3 77027050
22013
SUERCOTÑODOYPACK200
G 94 2,00 5.350,00 0,00 0,00 0,00 0.00 10.700,00
4 77012345
678901 TORTILLA BURRITO 94 2,00 7.250,00 0,00 0,00 2.315,13 19.00 12.184,87
7 77012345
009876 MAIZ GIGANT 94 1,00 7.554,62 0,00 0,00 1.435,38 19.00 7.554,62
9 00000000
98588 PIMENTON ROJ 58 0,50 11.980,00 1.198,00 0,00 4.792,00
24 77012345
678910 SUAVTE SUAVITEL 94 1,00 20.150,00 3.386,55 0,00 2.573,78 19.00 13.546,22`;

const TOTALS_BLOCK = `Datos Totales
MONEDA
Subtotal
Descuento detalle
Total impuesto (=)
Total factura (=)
MONEDA COP
Subtotal 318931.80
Descuento detalle 3386.55
Total impuesto (=) 41438.19
Total factura (=) 360370.00`;

function dianPages(issuer: { name: string; nit: string; number: string }) {
  return [
    `FACTURA ELECTRÓNICA
Número de Factura: ${issuer.number}
Fecha de Emisión: 2026-12-30
Razón Social: ${issuer.name}
Nit del Emisor: ${issuer.nit}
CUFE: ${CUFE}
Datos del Adquiriente
Nit del Adquiriente: 1099998888
Dirección del Adquiriente: CALLE 1 # 2-3
${PRODUCT_ROWS.split("\n").slice(0, 5).join("\n")}`,
    `${PRODUCT_ROWS.split("\n").slice(5).join("\n")}
${TOTALS_BLOCK}`,
  ];
}

describe("parseDianPdfPages", () => {
  it("parses D1 rows, issuer metadata and the COP totals block", () => {
    const result = parseDianPdfPages(dianPages({ name: "D1 S.A.S.", nit: "900276962-3", number: "M5H531444" }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.metadata).toMatchObject({
      cufe: CUFE,
      invoiceNumber: "M5H531444",
      invoiceDate: "2026-12-30",
      issuerNit: "900276962",
      issuerName: "D1 S.A.S.",
      declaredSubtotal: 318931.8,
      declaredDiscount: 3386.55,
      declaredTax: 41438.19,
      declaredTotal: 360370,
    });
    // Buyer data from "Datos del Adquiriente" is never returned.
    expect(JSON.stringify(result)).not.toContain("1099998888");
    const tortilla = result.items.find((item) => item.rawName.includes("TORTILLA BURRITO"));
    expect(tortilla).toMatchObject({ quantity: 2, unit: "UN", unitPrice: 7250, total: 14500, discount: 0, taxRate: 19 });
    expect(tortilla?.eanCode).toBe("77012345678901");
  });

  it("parses wrapped descriptions, U/M 94/58, exempt rows and dummy PLUs on Ara", () => {
    const result = parseDianPdfPages(dianPages({ name: "Ara", nit: "900480569-1", number: "ARA123" }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const wrapped = result.items.find((item) => item.rawName.includes("SUERCOTÑODOYPACK200"));
    expect(wrapped).toMatchObject({ rawName: "SUERCOTÑODOYPACK200", unit: "UN", quantity: 2, unitPrice: 5350, total: 10700 });
    const maiz = result.items.find((item) => item.rawName.includes("MAIZ GIGANT"));
    expect(maiz).toMatchObject({ quantity: 1, unit: "UN", unitPrice: 8990, total: 8990 });
    const pimenton = result.items.find((item) => item.rawName.includes("PIMENTON ROJ"));
    expect(pimenton).toMatchObject({ eanCode: null, quantity: 0.5, unit: "KG", unitPrice: 11980, discount: 1198, total: 4792 });
  });

  it("matches the exact gross IVA-included math of Olímpica #24 SUAVTE SUAVITEL", () => {
    const result = parseDianPdfPages(dianPages({ name: "OLIMPICA S.A.", nit: "890107487-5", number: "08VD133649" }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const suavtel = result.items.find((item) => item.rawName.includes("SUAVTE SUAVITEL"));
    expect(suavtel).toMatchObject({ unitPrice: 20150, discount: 4030, total: 16120, taxRate: 19 });
    const atun = result.items.find((item) => item.rawName.includes("ATUN PAN AGUA 150G"));
    expect(atun).toMatchObject({ eanCode: "7702084900131", quantity: 4, unitPrice: 7700, total: 30800 });
    const axion = result.items.find((item) => item.rawName.includes("AXION"));
    expect(axion).toMatchObject({ eanCode: "7509546051932", unitPrice: 14550, discount: 4365, total: 10185 });
  });

  it("rejects pages without a CUFE or product rows", () => {
    expect(parseDianPdfPages(["Not an invoice at all"])).toEqual({ ok: false, error: "not_dian_pdf" });
    expect(parseDianPdfPages([])).toEqual({ ok: false, error: "not_dian_pdf" });
  });

  // Real D1 PDF (NIT 900276962): "Fecha de Emisión: 30/12/2026" and the total carries
  // `$`/`COP` tokens between the label and the amount.
  it("parses the real D1 formatting: DD/MM/YYYY date and $/COP tokens before the total", () => {
    const result = parseDianPdfPages([
      `FACTURA ELECTRÓNICA
Número de Factura: M5H531444
Fecha de Emisión: 30/12/2026
Razón Social: D1 S.A.S.
Nit del Emisor: 900276962-3
CUFE: ${CUFE}
${PRODUCT_ROWS}`,
      `Datos Totales
MONEDA
Subtotal
Descuento detalle
Total impuesto (=)
Total factura (=)
MONEDA COP
Subtotal $ $ COP $ $ 250.742,85
Descuento detalle $ $ COP $ $ 0,00
Total impuesto (=) $ $ COP $ $ 29.667,14
Total factura (=) $ $ COP $ $ 280.409,99`,
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.metadata).toMatchObject({
      invoiceDate: "2026-12-30",
      declaredSubtotal: 250742.85,
      declaredTax: 29667.14,
      declaredTotal: 280409.99,
    });
  });

  it("falls back to a 'Total neto factura' label and rejects invented calendar dates", () => {
    const pages = (fecha: string, totalLabel: string) => [
      `FACTURA ELECTRÓNICA
Número de Factura: ARA123
Fecha de Emisión: ${fecha}
Razón Social: Ara
Nit del Emisor: 900480569-1
CUFE: ${CUFE}
${PRODUCT_ROWS}`,
      `Datos Totales
MONEDA COP
Subtotal 118000.00
Descuento detalle 0.00
Total impuesto (=) 10154.63
${totalLabel} 136060.00`,
    ];
    const withNeto = parseDianPdfPages(pages("30/12/2026", "Total neto factura (=)"));
    expect(withNeto.ok).toBe(true);
    if (withNeto.ok) expect(withNeto.metadata.declaredTotal).toBe(136060);
    // 31/02/2026 and 2026-02-31 are not real calendar dates.
    const inventedDmy = parseDianPdfPages(pages("31/02/2026", "Total neto factura (=)"));
    if (inventedDmy.ok) expect(inventedDmy.metadata.invoiceDate).toBeNull();
    const inventedIso = parseDianPdfPages(pages("2026-02-31", "Total neto factura (=)"));
    if (inventedIso.ok) expect(inventedIso.metadata.invoiceDate).toBeNull();
  });
});

describe("parseDianPdf", () => {
  it("rejects bytes without the %PDF- magic header", async () => {
    expect(await parseDianPdf(new TextEncoder().encode("not a pdf"))).toEqual({ ok: false, error: "not_dian_pdf" });
  });

  it("maps PDF.js password exceptions to needs_password (code 1) and wrong_password (code 2)", async () => {
    vi.resetModules();
    vi.doMock("unpdf", () => ({
      getDocumentProxy: vi.fn(async () => {
        throw Object.assign(new Error("PasswordException"), { name: "PasswordException", code: 1 });
      }),
      extractText: vi.fn(),
    }));
    try {
      const { parseDianPdf: parseEncrypted } = await import("@/lib/dian-pdf-parser");
      const bytes = new TextEncoder().encode("%PDF-1.7\n");
      expect(await parseEncrypted(bytes)).toEqual({ ok: false, error: "needs_password" });
    } finally {
      vi.doUnmock("unpdf");
      vi.resetModules();
    }

    vi.resetModules();
    vi.doMock("unpdf", () => ({
      getDocumentProxy: vi.fn(async () => {
        throw Object.assign(new Error("PasswordException"), { name: "PasswordException", code: 2 });
      }),
      extractText: vi.fn(),
    }));
    try {
      const { parseDianPdf: parseWrong } = await import("@/lib/dian-pdf-parser");
      const bytes = new TextEncoder().encode("%PDF-1.7\n");
      expect(await parseWrong(bytes, "123456789")).toEqual({ ok: false, error: "wrong_password" });
    } finally {
      vi.doUnmock("unpdf");
      vi.resetModules();
    }
  });

  it("reports a parse error when PDF.js fails for another reason", async () => {
    vi.resetModules();
    vi.doMock("unpdf", () => ({
      getDocumentProxy: vi.fn(async () => {
        throw new Error("broken xref");
      }),
      extractText: vi.fn(),
    }));
    try {
      const { parseDianPdf: parseBroken } = await import("@/lib/dian-pdf-parser");
      const result = await parseBroken(new TextEncoder().encode("%PDF-1.7\n"));
      expect(result).toMatchObject({ ok: false, error: "parse_error" });
    } finally {
      vi.doUnmock("unpdf");
      vi.resetModules();
    }
  });

  // Regression: PDF.js detaches the ArrayBuffer it is handed, so parseDianPdf must pass
  // a copy (bytes.slice()). Real unpdf against the encrypted fixture, no mocks: the same
  // Uint8Array must survive the first call and still give a consistent error on retry.
  it("does not detach the caller's bytes across two calls (real encrypted fixture)", async () => {
    const bytes = new Uint8Array(fs.readFileSync("tests/fixtures/pdf-encrypted.pdf"));
    const initialLength = bytes.byteLength;
    expect(await parseDianPdf(bytes, "111111111")).toEqual({ ok: false, error: "wrong_password" });
    expect(bytes.byteLength).toBe(initialLength);
    // Same Uint8Array as the first call: a detached buffer would surface as not_dian_pdf.
    expect(await parseDianPdf(bytes)).toEqual({ ok: false, error: "needs_password" });
    expect(bytes.byteLength).toBe(initialLength);
  });
});
