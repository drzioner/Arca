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
});

describe("parseReceiptTranscript generic", () => {
  it("reads plain desc/price lines and skips headers and footers", () => {
    const transcript = `SUPERMERCADO DEMO
NIT 900111222
C.C. 1.234.567
FACTURA 0001
LECHE ENTERA 4.200
PAN TAJADO 2.800
IVA 0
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
    expect(parsed.diff).toBe(0);
    expect(parsed.sumMatches).toBe(true);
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
