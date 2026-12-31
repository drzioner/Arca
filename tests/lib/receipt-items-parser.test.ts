import { describe, expect, it } from "vitest";
import {
  catalogScopeForEan,
  checkReceiptMismatch,
  formatRawProductName,
  isInStoreEan,
  isPlausibleCleanupName,
  normalizeEan,
  parseCopAmount,
  parseReceiptTranscript,
  redactReceiptHeader,
} from "@/lib/receipt-items-parser";

describe("parseCopAmount", () => {
  it.each([
    ["3.000", 3000],
    ["3,550", 3550],
    ["11.990", 11990],
    ["280,410", 280410],
    ["-2.000", -2000],
    ["1.234,56", 1234.56],
    ["1,234.56", 1234.56],
    ["12.345.678", 12345678],
    ["1.500.000,50", 1500000.5],
    // A single separator with three trailing digits after four or more digits is decimals.
    ["1234.500", 1234.5],
    ["$ 4.100", 4100],
    ["$3.000", 3000],
    ["$7.800", 7800],
    ["$0", 0],
    ["560,00", 560],
    ["12,5", 12.5],
    ["0", 0],
  ])("parses %s as %s", (raw, expected) => {
    expect(parseCopAmount(raw)).toBe(expected);
  });

  it.each(["", "abc", "$", "2,052.887", "12,3456", "--3"])("rejects %j", (raw) => {
    expect(parseCopAmount(raw)).toBeNull();
  });
});

describe("normalizeEan", () => {
  it("accepts 8 to 14 digits", () => {
    expect(normalizeEan("7599999000001")).toBe("7599999000001");
    expect(normalizeEan(" 12345678 ")).toBe("12345678");
    expect(normalizeEan("12345678901234")).toBe("12345678901234");
  });

  it("rejects short, long or non-digit codes", () => {
    expect(normalizeEan("1234567")).toBeNull();
    expect(normalizeEan("123456789012345")).toBeNull();
    expect(normalizeEan("7702-0012")).toBeNull();
    expect(normalizeEan(null)).toBeNull();
  });
});

describe("redactReceiptHeader", () => {
  it("removes C.C., IDENTIFICACION and CLIENTE values from header lines", () => {
    const transcript = [
      "TIENDAS Ara",
      "C.C. 1.099.999.888",
      "IDENTIFICACION: 987654321",
      "CLIENTE: PERSONA DEMO 45.678.901",
      "1 7599999000001 LECHE ENTERA C 1 UN 4.100 4.100",
    ].join("\n");
    const redacted = redactReceiptHeader(transcript);
    expect(redacted).not.toContain("1.099.999.888");
    expect(redacted).not.toContain("987654321");
    expect(redacted).not.toContain("PERSONA DEMO");
    expect(redacted).not.toContain("45.678.901");
    expect(redacted).toContain("C.C.: [REDACTED]");
    expect(redacted).toContain("IDENTIFICACION: [REDACTED]");
    expect(redacted).toContain("CLIENTE: [REDACTED]");
    expect(redacted).toContain("1 7599999000001 LECHE ENTERA C 1 UN 4.100 4.100");
  });
});

const ARA_TRANSCRIPT = `TIENDAS Ara
JERONIMO
NIT 900480569-1
C.C. 1.099.999.888
CLIENTE: PERSONA DEMO
RECIBO DE VENTA
1 7599999000001 LECHE ENTERA 1100 ML C 2 UN 4.050 7.100
2 7599999000002 PAN TAJADO INTEGRAL C 1 UN 4.500 4.500
3 7599999000003 ARROZ BLANCO 1 KG C 1 UN 3.200 3.200
4 7599999000004 HUEVOS ROJOS AA C 1 UN 5.990 5.990
5 7599999000005 CAFE MOLIDO 340 G C 1 UN 12.500 12.500
6 7599999000006 AZUCAR MORENA 1 KG C 1 UN 3.890 3.890
7 7599999000007 ACEITE VEGETAL 1 L C 3 UN 2.550 7.650
8 7599999000008 PASTA LARGA 500 G C 1 UN 2.890 2.890
9 7599999000009 ATUN EN AGUA C 1 UN 4.990 4.990
10 7599999000010 JABON EN POLVO C 2 UN 17.900 35.800
11 7599999000011 GASEOSA 1.5 L C 1 UN 6.300 6.300
12 7599999000012 GALLETAS SODA C 1 UN 4.200 4.200
13 7599999000013 DETERGENTE LIQUIDO C 1 UN 9.800 9.800
14 7599999000014 PANELA REDONDA C 1 UN 3.500 3.500
15 7599999000015 SOPA EN SOBRE C 2 UN 3.600 7.200
16 7599999000016 PAPEL HIGIENICO C 1 UN 8.150 8.150
17 7599999000017 CERVEZA LATA C 1 UN 8.400 8.400
PROMOCIONES:
07599999000001 PROMO LECHE ENTERA -1.000
TOTAL IMPUESTOS: 10.154
FACTURA= 136.060
Total: $ 136.060
`;

describe("parseReceiptTranscript Ara", () => {
  it("parses 17 lines, extracts EAN-13 codes and matches the declared total", () => {
    const parsed = parseReceiptTranscript(ARA_TRANSCRIPT, { expectedTotal: 136060 });
    expect(parsed.chain).toBe("ara");
    expect(parsed.items).toHaveLength(17);
    expect(parsed.items.every((item) => item.eanCode?.length === 13)).toBe(true);
    expect(parsed.declaredTotal).toBe(136060);
    expect(parsed.declaredTax).toBe(10154);
    expect(parsed.expectedTotal).toBe(136060);
    expect(parsed.itemsSum).toBe(136060);
    expect(parsed.diff).toBe(0);
    expect(parsed.sumMatches).toBe(true);
    expect(parsed.items.every((item) => !item.needsReview)).toBe(true);
  });

  it("attaches the PROMOCIONES discount by EAN without double-subtracting it", () => {
    const parsed = parseReceiptTranscript(ARA_TRANSCRIPT, { expectedTotal: 136060 });
    const promoted = parsed.items[0];
    expect(promoted.eanCode).toBe("7599999000001");
    expect(promoted.quantity).toBe(2);
    expect(promoted.unitPrice).toBe(4050);
    expect(promoted.discount).toBe(1000);
    expect(promoted.total).toBe(7100);
    expect(promoted.needsReview).toBe(false);
  });

  it("tolerates Markdown pipes, glued quantity+unit and lines without a separate tax token", () => {
    const transcript = [
      "TIENDAS Ara",
      "JERONIMO",
      "NIT 900480569-1",
      "| 1 | 7599999000011 | SUERCOTNODOYPA | C | 2UN | 3.500 | 7.000 |",
      "2 7599999000012 PALILLOMADERA 1UN 2.500 2.500",
      "3 7599999000013 ARROZ BLANCO 1UN 3.200 3.200",
      "4 7599999000014 LECHE 0,5KG 1 UN 2.000 2.000",
      "TOTAL IMPUESTOS: 10.154",
      "FACTURA= 23.854",
    ].join("\n");
    const parsed = parseReceiptTranscript(transcript, { expectedTotal: 23854 });
    expect(parsed.chain).toBe("ara");
    expect(parsed.declaredTax).toBe(10154);
    expect(parsed.items).toHaveLength(4);
    expect(parsed.items.map((item) => [item.rawName, item.quantity, item.unit, item.unitPrice, item.total, item.taxRate])).toEqual([
      ["SUERCOTNODOYPA", 2, "UN", 3500, 7000, null],
      ["PALILLOMADERA", 1, "UN", 2500, 2500, null],
      ["ARROZ BLANCO", 1, "UN", 3200, 3200, null],
      ["LECHE 0,5KG", 1, "UN", 2000, 2000, null],
    ]);
    expect(parsed.items.every((item) => item.eanCode?.length === 13)).toBe(true);
    expect(parsed.items.every((item) => !item.needsReview)).toBe(true);
    expect(parsed.itemsSum).toBe(14700);
  });

  it("does not relax the EAN or amount checks on malformed lines", () => {
    const transcript = [
      "TIENDAS Ara",
      "1 1234567 PALILLOMADERA 1UN 2.500 2.500",
      "2 7599999000012 PALILLOMADERA 1UN abc 2.500",
      "3 7599999000013 PALILLOMADERA 0UN 2.500 2.500",
    ].join("\n");
    expect(parseReceiptTranscript(transcript).items).toHaveLength(0);
  });
});

const D1_TRANSCRIPT = `TIENDAS D1 SAS
NIT 900276962-1
CLIENTE: PERSONA DEMO
C.C. 1.234.567
FECHA 30/12/2026 10:15
RESOLUCION 12345
FACTURA POS 000123
CANT DESCRIPCION VALOR U VALOR TOTAL
1 1 UN 4.500 7599999000001 LECHE ENTERA 1L 4.500 A
2 2 UN 1.600 7599999000002 PAN TAJADO 3.200 A
3 1 UN 2.999 7599999000003 ARROZ BLANCO 1KG 4.500 A
4 2 UN 3.500 7599999000004 HUEVOS ROJOS 7.000 A
5 1 UN 5.500 7599999000005 CAFE MOLIDO 5.500 A
6 1 UN 3.990 7599999000006 AZUCAR MORENA 3.990 A
7 3 UN 4.200 7599999000007 ACEITE VEGETAL 12.600 A
8 1 UN 4.500 7599999000008 GALLETAS SODA 4.500 A
9 1 UN 4.500 7599999000008 GALLETAS SODA 4.500 A
10 2 UN 4.450 7599999000009 PAPEL HIGIENICO 8.900 A
SUBTOTAL $ 59.190
TOTAL IVA: 4.880
IVA INCLUIDO
TOTAL $ 62.000
VALOR PAGADO $ 62.000
EFECTIVO $ 62.000
CAMBIO $ 0
CUFE abc123
GRACIAS POR SU COMPRA
`;

describe("parseReceiptTranscript D1", () => {
  it("flags corrupted line math, the duplicated row and the total mismatch", () => {
    const parsed = parseReceiptTranscript(D1_TRANSCRIPT, { expectedTotal: 62000 });
    expect(parsed.chain).toBe("d1");
    expect(parsed.items).toHaveLength(10);
    expect(parsed.declaredTotal).toBe(62000);
    expect(parsed.declaredTax).toBe(4880);
    expect(parsed.itemsSum).toBe(59190);
    expect(parsed.diff).toBe(-2810);
    expect(parsed.sumMatches).toBe(false);

    const corrupted = parsed.items[2];
    expect(corrupted.rawName).toBe("ARROZ BLANCO 1KG");
    expect(corrupted.unitPrice).toBe(2999);
    expect(corrupted.total).toBe(4500);
    expect(corrupted.needsReview).toBe(true);
    expect(corrupted.reviewReason).toBe("line_math_mismatch");

    const duplicate = parsed.items[8];
    expect(duplicate.rawName).toBe("GALLETAS SODA");
    expect(duplicate.needsReview).toBe(true);
    expect(duplicate.reviewReason).toBe("duplicate_row");
  });

  it("tolerates Markdown pipes and a glued quantity+unit at D1's quantity position", () => {
    const transcript = [
      "TIENDAS D1 SAS",
      "NIT 900276962-1",
      "| 1 | 2UN | 4.500 | 7599999000001 | LECHE ENTERA 1L | 9.000 | A |",
      "2 1 UN 2.500 7599999000002 | PAN TAJADO | 2.500 A",
      "| 3 | 0,5KG | 4.000 | 2001111111117 | QUESO FRESCO | 2.000 |",
      "VALOR PAGADO $ 13.500",
    ].join("\n");
    const parsed = parseReceiptTranscript(transcript, { expectedTotal: 13500 });
    expect(parsed.chain).toBe("d1");
    expect(parsed.items).toHaveLength(3);
    expect(parsed.items.map((item) => [item.rawName, item.quantity, item.unit, item.unitPrice, item.total])).toEqual([
      ["LECHE ENTERA 1L", 2, "UN", 4500, 9000],
      ["PAN TAJADO", 1, "UN", 2500, 2500],
      ["QUESO FRESCO", 0.5, "KG", 4000, 2000],
    ]);
    expect(parsed.items.every((item) => !item.needsReview)).toBe(true);
    expect(parsed.itemsSum).toBe(13500);
    expect(parsed.sumMatches).toBe(true);
  });
});

describe("parseReceiptTranscript cross-chain fallback", () => {
  it("recovers a plain name/total line the detected chain's parser cannot read", () => {
    const transcript = [
      "TIENDAS D1 SAS",
      "1 1 UN 4.500 7599999000001 LECHE ENTERA 4.500 A",
      "PAN TAJADO 2.500",
      "TOTAL $ 7.000",
    ].join("\n");
    const parsed = parseReceiptTranscript(transcript, { expectedTotal: 7000 });
    expect(parsed.chain).toBe("d1");
    expect(parsed.items).toHaveLength(2);
    expect(parsed.items[0]).toMatchObject({ eanCode: "7599999000001", quantity: 1, unitPrice: 4500, total: 4500 });
    expect(parsed.items[1]).toMatchObject({ rawName: "PAN TAJADO", total: 2500 });
    expect(parsed.declaredTotal).toBe(7000);
    expect(parsed.itemsSum).toBe(7000);
    expect(parsed.sumMatches).toBe(true);
  });

  it("recovers a generic line inside an Ara receipt without duplicating parsed rows", () => {
    const transcript = [
      "TIENDAS Ara",
      "1 7599999000001 LECHE ENTERA C 1 UN 4.500 4.500",
      "BOLSA PLASTICA 200",
      "FACTURA= 4.700",
    ].join("\n");
    const parsed = parseReceiptTranscript(transcript, { expectedTotal: 4700 });
    expect(parsed.chain).toBe("ara");
    expect(parsed.items).toHaveLength(2);
    expect(parsed.items[0]).toMatchObject({ eanCode: "7599999000001", total: 4500 });
    expect(parsed.items[1]).toMatchObject({ rawName: "BOLSA PLASTICA", total: 200 });
    expect(parsed.itemsSum).toBe(4700);
  });

  it("still refuses malformed structured lines through every parser", () => {
    const transcript = [
      "TIENDAS Ara",
      "1 1234567 PALILLOMADERA 1UN 2.500 2.500",
      "2 7599999000012 PALILLOMADERA 1UN abc 2.500",
      "3 7599999000013 PALILLOMADERA 0UN 2.500 2.500",
    ].join("\n");
    expect(parseReceiptTranscript(transcript).items).toHaveLength(0);
  });

  it("refuses malformed pipe-delimited rows even through cross-chain generic fallback", () => {
    const malformedRows = [
      "| 1 | 1234567 | PALILLOMADERA | 1UN | 2.500 | 2.500 |",
      "| 1 | 1UN | abc | 7599999000012 | PALILLOMADERA | 2.500 |",
    ];
    for (const row of malformedRows) {
      const araReceipt = [
        "TIENDAS Ara",
        row,
        "TOTAL IVA: 400",
        "FACTURA= 2.500",
      ].join("\n");
      expect(parseReceiptTranscript(araReceipt).chain).toBe("ara");
      expect(parseReceiptTranscript(araReceipt).items).toHaveLength(0);

      const genericReceipt = ["SUPERMERCADO DEMO", row].join("\n");
      expect(parseReceiptTranscript(genericReceipt).items).toHaveLength(0);
    }
  });
});

describe("declared tax parsing", () => {
  it("captures the money after a percentage on the IVA line", () => {
    const transcript = ["TIENDA", "LECHE ENTERA 4.200", "TOTAL IVA 19% $2.500", "TOTAL $ 4.200"].join("\n");
    const parsed = parseReceiptTranscript(transcript);
    expect(parsed.chain).toBe("generic");
    expect(parsed.declaredTax).toBe(2500);
    expect(parsed.declaredTotal).toBe(4200);
  });

  it("returns no tax when the IVA line only carries a percentage", () => {
    const transcript = ["TIENDA", "LECHE ENTERA 4.200", "TOTAL IVA: 19%", "TOTAL $ 4.200"].join("\n");
    expect(parseReceiptTranscript(transcript).declaredTax).toBeNull();
  });

  it("reads a Markdown-piped IVA line", () => {
    const transcript = ["TIENDA", "LECHE ENTERA 4.200", "| TOTAL IVA | $ 4.880 |"].join("\n");
    const parsed = parseReceiptTranscript(transcript);
    expect(parsed.declaredTax).toBe(4880);
    expect(parsed.declaredTotal).toBeNull();
  });

  it("ignores a tax larger than the declared total", () => {
    const transcript = ["TIENDA", "LECHE ENTERA 4.200", "TOTAL IVA: 99.000", "TOTAL $ 4.200"].join("\n");
    const parsed = parseReceiptTranscript(transcript);
    expect(parsed.declaredTax).toBeNull();
    expect(parsed.declaredTotal).toBe(4200);
  });
});

describe("parseReceiptTranscript generic", () => {
  it("reads plain desc/price lines and skips headers and footers", () => {
    const transcript = `SUPERMERCADO DEMO
NIT 900111222
C.C. 1.234.567
FACTURA 0001
LECHE ENTERA 4.200
PAN TAJADO 2.800
IVA TOTAL: 560
TOTAL $ 7.000
CAMBIO 0
TARJETA 7.000
CUFE 12345
RESOLUCION 1
EFECTIVO 0
`;
    const parsed = parseReceiptTranscript(transcript);
    expect(parsed.chain).toBe("generic");
    expect(parsed.items.map((item) => [item.rawName, item.total])).toEqual([
      ["LECHE ENTERA", 4200],
      ["PAN TAJADO", 2800],
    ]);
    expect(parsed.itemsSum).toBe(7000);
    expect(parsed.declaredTotal).toBe(7000);
    expect(parsed.declaredTax).toBe(560);
    expect(parsed.diff).toBe(0);
    expect(parsed.sumMatches).toBe(true);
  });

  it("reads name/total lines wrapped in Markdown pipes", () => {
    const transcript = [
      "SUPERMERCADO DEMO",
      "LECHE ENTERA | 4.200",
      "| PAN TAJADO | 2.800 |",
      "TOTAL $ 7.000",
    ].join("\n");
    const parsed = parseReceiptTranscript(transcript);
    expect(parsed.chain).toBe("generic");
    expect(parsed.items.map((item) => [item.rawName, item.total])).toEqual([
      ["LECHE ENTERA", 4200],
      ["PAN TAJADO", 2800],
    ]);
    expect(parsed.itemsSum).toBe(7000);
    expect(parsed.sumMatches).toBe(true);
  });

  it("still parses legitimate generic lines with sizes or inner pipes", () => {
    const lines = [
      "LECHE ENTERA 1000 ML 4.200",
      "| LECHE ENTERA | 4.200 |",
      "LECHE ENTERA | 4.200",
      "ATUN 150G 6.500",
    ];
    const parsed = parseReceiptTranscript(lines.join("\n"));
    expect(parsed.chain).toBe("generic");
    expect(parsed.items.map((item) => [item.rawName, item.total])).toEqual([
      ["LECHE ENTERA 1000 ML", 4200],
      ["LECHE ENTERA", 4200],
      ["LECHE ENTERA", 4200],
      ["ATUN 150G", 6500],
    ]);
  });
});

describe("checkReceiptMismatch", () => {
  const base = {
    declaredTotal: 136060,
    expectedTotal: 136060,
    merchant: null as string | null,
    description: null as string | null,
  };

  it("flags a D1 photo filed under an Ara transaction", () => {
    const m = checkReceiptMismatch({
      ...base,
      chain: "ara",
      merchant: "Tiendas D1",
      description: "COMPRA TIENDAS D1",
    });
    expect(m.storeMismatch).toBe(true);
    expect(m.detectedChain).toBe("ara");
    expect(m.amountMismatch).toBe(false);
  });

  it("flags an Ara photo filed under a D1 (Koba) transaction", () => {
    const m = checkReceiptMismatch({ ...base, chain: "d1", merchant: "Tiendas Ara" });
    expect(m.storeMismatch).toBe(true);
    const viaDescription = checkReceiptMismatch({
      ...base,
      chain: "d1",
      description: "JERONIMO MARTINS",
    });
    expect(viaDescription.storeMismatch).toBe(true);
    const viaKoba = checkReceiptMismatch({ ...base, chain: "ara", merchant: "Koba Express" });
    expect(viaKoba.storeMismatch).toBe(true);
  });

  it("matches an accented Jerónimo Martins mention", () => {
    expect(
      checkReceiptMismatch({ ...base, chain: "d1", description: "Jerónimo Martins" }).storeMismatch,
    ).toBe(true);
  });

  it("accepts a matching chain", () => {
    expect(checkReceiptMismatch({ ...base, chain: "ara", merchant: "Tiendas Ara" }).storeMismatch).toBe(false);
    expect(checkReceiptMismatch({ ...base, chain: "d1", merchant: "Tiendas D1" }).storeMismatch).toBe(false);
  });

  it("stays quiet on a generic chain or text naming both chains", () => {
    expect(checkReceiptMismatch({ ...base, chain: "generic", merchant: "Tiendas D1" }).storeMismatch).toBe(false);
    expect(checkReceiptMismatch({ ...base, chain: "ara", merchant: "Ara D1 mixes" }).storeMismatch).toBe(false);
    expect(checkReceiptMismatch({ ...base, chain: "d1", merchant: null, description: "Compra de ejemplo" }).storeMismatch).toBe(false);
  });

  it("flags a declared total far from the transaction total", () => {
    const m = checkReceiptMismatch({ ...base, chain: "ara", declaredTotal: 136060, expectedTotal: 100000 });
    expect(m.amountMismatch).toBe(true);
    expect(m.declaredTotal).toBe(136060);
    expect(m.expectedTotal).toBe(100000);
  });

  it("tolerates differences within max(50, 2 %)", () => {
    // 2 % of 100000 is 2000: a 1500 gap passes.
    expect(checkReceiptMismatch({ ...base, chain: "ara", declaredTotal: 101500, expectedTotal: 100000 }).amountMismatch).toBe(false);
    // The 50 floor: a 40 gap on a small total passes, a 100 gap on 1000 does not.
    expect(checkReceiptMismatch({ ...base, chain: "ara", declaredTotal: 1040, expectedTotal: 1000 }).amountMismatch).toBe(false);
    expect(checkReceiptMismatch({ ...base, chain: "ara", declaredTotal: 1100, expectedTotal: 1000 }).amountMismatch).toBe(true);
  });

  it("needs both totals to judge the amount", () => {
    expect(checkReceiptMismatch({ ...base, chain: "ara", declaredTotal: null, expectedTotal: 100000 }).amountMismatch).toBe(false);
    expect(checkReceiptMismatch({ ...base, chain: "ara", declaredTotal: 136060, expectedTotal: null }).amountMismatch).toBe(false);
  });
});

describe("isInStoreEan", () => {
  it("recognizes GS1 restricted-circulation prefixes 200-299 in EAN-13 and GTIN-14", () => {
    expect(isInStoreEan("2000000045672")).toBe(true);
    expect(isInStoreEan("2991234567892")).toBe(true);
    expect(isInStoreEan("02000000456720")).toBe(true);
    expect(isInStoreEan("02991234567892")).toBe(true);
  });

  it("rejects global EANs, other prefixes and malformed lengths", () => {
    expect(isInStoreEan("7702189057631")).toBe(false);
    expect(isInStoreEan("7501234567890")).toBe(false);
    expect(isInStoreEan("1991234567890")).toBe(false);
    expect(isInStoreEan("200123")).toBe(false);
    expect(isInStoreEan("0200000045672")).toBe(false);
  });
});

describe("catalogScopeForEan", () => {
  it("keeps global EANs in the shared empty scope", () => {
    expect(catalogScopeForEan("7702189057631", { chain: "ara", merchant: "Tiendas Ara" })).toBe("");
  });

  it("uses the parsed chain when available for in-store EANs", () => {
    expect(catalogScopeForEan("2000000045672", { chain: "ara" })).toBe("ara");
    expect(catalogScopeForEan("2000000045672", { chain: "d1", merchant: "Ara" })).toBe("d1");
  });

  it("derives Ara or D1 from merchant or description when chain is generic", () => {
    expect(catalogScopeForEan("2000000045672", { chain: "generic", merchant: "Jerónimo Martins" })).toBe("ara");
    expect(catalogScopeForEan("2000000045672", { description: "Compra TIENDAS ARA" })).toBe("ara");
    expect(catalogScopeForEan("2000000045672", { merchant: "Tiendas D1 SAS" })).toBe("d1");
    expect(catalogScopeForEan("2000000045672", { description: "Pago en KOBA" })).toBe("d1");
  });

  it("falls back to a merchant/description slug, then unknown", () => {
    expect(catalogScopeForEan("2000000045672", { merchant: "Supermercado Éxito" })).toBe("supermercado-exito");
    expect(catalogScopeForEan("2000000045672", { merchant: "   ", description: "Frutería Central" })).toBe("fruteria-central");
    expect(catalogScopeForEan("2000000045672", { merchant: null, description: null })).toBe("unknown");
    expect(catalogScopeForEan("2000000045672", { merchant: "---" })).toBe("unknown");
    expect(catalogScopeForEan("2000000045672", { merchant: "M".repeat(50) })).toHaveLength(40);
  });
});

describe("formatRawProductName", () => {
  it("strips the trailing tax indicator and sentence-cases cleanly", () => {
    expect(formatRawProductName("CAMARON PRECOC C")).toBe("Camaron precoc");
    expect(formatRawProductName("  LECHUGA   VERDE   C ")).toBe("Lechuga verde");
  });

  it("keeps short names intact and handles missing tax letters", () => {
    expect(formatRawProductName("PAN")).toBe("Pan");
    expect(formatRawProductName("QUESO MZRLL TJ")).toBe("Queso mzrll tj");
  });
});

describe("isPlausibleCleanupName", () => {
  it.each([
    ["LECHUGA VERDE C", "Lechuga verde"],
    ["CEBOLLA R M X C", "Cebolla roja"],
    ["QUESO MZRLL TJ C", "Queso mozzarella"],
    ["CAMARON PRECOC C", "Camarón precocido"],
    ["CEBOLLA LGA X C", "Cebolla larga"],
    ["MAIZ GIGANT TO J", "Maíz gigante"],
    ["BOLS COSTALI C J", "Bolsa costal"],
    ["CREMA DE LECHE C", "Crema de leche"],
    ["PAPEL ALUMI SM J", "Papel aluminio"],
    ["PAPAS FOSFORIT J", "Papas fósforitas"],
    ["M TOMAT CH X 1 C", "Tomate cherry"],
    ["LECDE DESAC", "Leche deslactosada"],
    ["CARBON VEGETAL J", "Carbón vegetal"],
    ["PAN TAJADO INTEGRAL", "Pan tajado integral"],
  ])("accepts plausible cleanup %s -> %s", (raw, cleaned) => {
    expect(isPlausibleCleanupName(raw, cleaned)).toBe(true);
  });

  it("rejects hallucinated product category substitutions", () => {
    expect(isPlausibleCleanupName("CAMARON PRECOC C", "Carne de mariscos")).toBe(false);
    expect(isPlausibleCleanupName("LECHUGA VERDE C", "Queso doble crema")).toBe(false);
    expect(isPlausibleCleanupName("QUESO MZRLL TJ C", "Jamón de pavo")).toBe(false);
  });

  it("rejects a shared short prefix that is not a whole-token prefix", () => {
    // LECHE and lechuga both start with "lech": the fixed 4-char prefix rule
    // accepted this swap, so only the strict whole-token rules may pass it.
    expect(isPlausibleCleanupName("LECHE ENTERA C", "Lechuga entera")).toBe(false);
    expect(isPlausibleCleanupName("LECHE C", "Lechuga")).toBe(false);
  });

  it("rejects empty, overlong or non-matching suggestions", () => {
    expect(isPlausibleCleanupName("LECHUGA VERDE C", "")).toBe(false);
    expect(isPlausibleCleanupName("LECHUGA VERDE C", "   ")).toBe(false);
    expect(isPlausibleCleanupName("LECHUGA VERDE C", `Lechuga ${"a".repeat(120)}`)).toBe(false);
    // First 3+ letter token must also match even if a later anchor matched by luck.
    expect(isPlausibleCleanupName("ZANAHORIA PAPA", "Papa criolla")).toBe(false);
  });
});

describe("parseReceiptTranscript SAO / Olímpica OCR fallback", () => {
  const SAO_TRANSCRIPT = `OLIMPICA S.A.
NIT 890.107.487-5
SAO 127 LA GRAN MANZ
11888 PIMENTON ROJ *
1 kg 11.980 500 5.990
45555 SUAVTE SUAVITEL B
2 un 20.150 1 20.150
45555 AHORRO SUAVTE 1.450-
PRECIO FINAL 18.700
12345 TOMATE CHONTO D
3 kg 12.900 955 12.320
99999 PAN TAJADO
4 kg 10.900 1,015 11.064
**SUBTOTAL/TOTAL ---> $ 360.370
DETALLE DE IMPUESTOS IVA
TOTAL 360.370 318.932 41.439`;

  it("detects the chain, reads 2-line items and normalizes kg grams (500, 955, 1,015)", () => {
    const parsed = parseReceiptTranscript(SAO_TRANSCRIPT);
    expect(parsed.chain).toBe("olimpica");
    expect(parsed.declaredTotal).toBe(360370);
    expect(parsed.declaredTax).toBe(41439);
    expect(parsed.items.map((item) => item.rawName)).toEqual([
      "PIMENTON ROJ",
      "SUAVTE SUAVITEL",
      "TOMATE CHONTO",
      "PAN TAJADO",
    ]);
    expect(parsed.items[0]).toMatchObject({ quantity: 0.5, unit: "KG", unitPrice: 11980, total: 5990 });
    expect(parsed.items[2]).toMatchObject({ quantity: 0.955, unit: "KG", unitPrice: 12900, total: 12320 });
    expect(parsed.items[3]).toMatchObject({ quantity: 1.015, unit: "KG", unitPrice: 10900, total: 11064 });
  });

  it("folds the AHORRO discount block onto the preceding item", () => {
    const parsed = parseReceiptTranscript(SAO_TRANSCRIPT);
    expect(parsed.items[1]).toMatchObject({ quantity: 1, unit: "UN", unitPrice: 20150, discount: 1450, total: 18700 });
  });
});

describe("checkReceiptMismatch SAO ↔ Olímpica", () => {
  it("treats SAO on the bank alert and OLIMPICA S.A. on the receipt as the same chain", () => {
    const mismatch = checkReceiptMismatch({
      chain: "olimpica",
      declaredTotal: 360370,
      expectedTotal: 360370,
      merchant: "SAO 127 LA GRAN MANZ",
      description: "Compra OLIMPICA S.A.",
    });
    expect(mismatch.storeMismatch).toBe(false);
    expect(mismatch.amountMismatch).toBe(false);
  });

  it("still flags an Olímpica receipt filed under another chain", () => {
    expect(
      checkReceiptMismatch({
        chain: "olimpica",
        declaredTotal: 360370,
        expectedTotal: 360370,
        merchant: "D1",
        description: null,
      }).storeMismatch,
    ).toBe(true);
    expect(
      checkReceiptMismatch({
        chain: "ara",
        declaredTotal: 360370,
        expectedTotal: 360370,
        merchant: "SAO 127",
        description: null,
      }).storeMismatch,
    ).toBe(true);
  });
});
