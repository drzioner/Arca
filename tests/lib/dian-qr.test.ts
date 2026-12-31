import { describe, expect, it } from "vitest";
import {
  buildDianLookupUrl,
  dianNitToChain,
  knownDianNitForMerchant,
  normalizeNit,
  parseDianLookupUrl,
  parseDianQrPayload,
} from "@/lib/dian-qr";

const CUFE = "a1b2c3d4e5f60718293a4b5c6d7e8f90".repeat(3); // 96 hex chars
const LOOKUP = `https://catalogo-vpfe.dian.gov.co/document/searchqr?documentkey=${CUFE}`;

const SAO_QR = `NumFac: 08VD133649
FecFac: 2026-12-30
HorFac: 21:20:27-05:00
NitFac: 890107487
DocAdq: 1234567890
ValFac: 318931.80
ValIva: 41438.19
ValOtroIm: 0.00
ValTolFac: 360370.00
CUFE: ${CUFE}
${LOOKUP}`;

const ARA_QR = `NumFac: ARA998877
FecFac: 2026-12-29
NitFac: 900480569-1
DocAdq: 987654321
ValFac: 100000.00
ValIva: 19000.00
ValOtroIm: 0.00
ValTolFac: 119000.00
CUFE: ${CUFE.toUpperCase()}
${LOOKUP}`;

const D1_QR = `NumFac=M5H531444;FecFac=2026-12-30;HorFac=18:49:14-05:00;NitFac=900276962;DocAdq=1012345678;ValFac=250742.85;ValIva=29667.14;ValOtroIm=0.00;ValTotalFac=280409.99;CUFE=${CUFE};QRCode=${LOOKUP}`;

describe("parseDianQrPayload", () => {
  it("reads SAO/Olímpica newline Key: Value payloads and drops DocAdq", () => {
    const parsed = parseDianQrPayload(SAO_QR);
    expect(parsed).not.toBeNull();
    expect(parsed).toMatchObject({
      cufe: CUFE,
      lookupUrl: LOOKUP,
      invoiceNumber: "08VD133649",
      invoiceDate: "2026-12-30",
      issuerNit: "890107487",
      declaredSubtotal: 318931.8,
      declaredTax: 41438.19,
      declaredTotal: 360370,
      chain: "olimpica",
    });
    expect(JSON.stringify(parsed)).not.toContain("1234567890");
    expect(JSON.stringify(parsed)).not.toMatch(/docadq/i);
  });

  it("reads Ara newline payloads with a verification digit in NitFac", () => {
    const parsed = parseDianQrPayload(ARA_QR);
    expect(parsed).toMatchObject({
      cufe: CUFE,
      issuerNit: "900480569",
      invoiceNumber: "ARA998877",
      declaredTotal: 119000,
      chain: "ara",
    });
    expect(JSON.stringify(parsed)).not.toContain("987654321");
  });

  it("reads D1 semicolon Key=Value payloads including ValTotalFac and QRCode", () => {
    const parsed = parseDianQrPayload(D1_QR);
    expect(parsed).toMatchObject({
      cufe: CUFE,
      lookupUrl: LOOKUP,
      invoiceNumber: "M5H531444",
      invoiceDate: "2026-12-30",
      issuerNit: "900276962",
      declaredSubtotal: 250742.85,
      declaredTax: 29667.14,
      declaredTotal: 280409.99,
      chain: "d1",
    });
    expect(JSON.stringify(parsed)).not.toContain("1012345678");
    expect(JSON.stringify(parsed)).not.toMatch(/docadq/i);
  });

  it("reads URL-only QR codes", () => {
    expect(parseDianQrPayload(LOOKUP)).toMatchObject({ cufe: CUFE, lookupUrl: LOOKUP });
  });

  it("always strips NumAdq as well as DocAdq", () => {
    const payload = `NumFac: X1\nNumAdq: 555444333\nDocAdq: 999888777\nCUFE: ${CUFE}`;
    const json = JSON.stringify(parseDianQrPayload(payload));
    expect(json).not.toContain("555444333");
    expect(json).not.toContain("999888777");
    expect(json).not.toMatch(/numadq|docadq/i);
  });

  it("rejects non-DIAN hosts, plain http, lookalike paths and short keys", () => {
    expect(parseDianQrPayload("https://evil.example/document/searchqr?documentkey=" + CUFE)).toBeNull();
    expect(parseDianQrPayload("http://catalogo-vpfe.dian.gov.co/document/searchqr?documentkey=" + CUFE)).toBeNull();
    expect(parseDianQrPayload("https://catalogo-vpfe.dian.gov.co.evil.com/document/searchqr?documentkey=" + CUFE)).toBeNull();
    expect(parseDianQrPayload("https://catalogo-vpfe.dian.gov.co/other?documentkey=" + CUFE)).toBeNull();
    expect(parseDianQrPayload("https://catalogo-vpfe.dian.gov.co/document/searchqr?documentkey=abcd")).toBeNull();
    expect(parseDianQrPayload("https://catalogo-vpfe.dian.gov.co/document/searchqr?documentkey=" + "z".repeat(96))).toBeNull();
    expect(parseDianQrPayload("")).toBeNull();
  });
});

describe("DIAN helpers", () => {
  it("builds and validates the official lookup URL", () => {
    expect(buildDianLookupUrl(CUFE.toUpperCase())).toBe(LOOKUP);
    expect(parseDianLookupUrl(LOOKUP)).toBe(LOOKUP);
    expect(() => buildDianLookupUrl("not-hex")).toThrow("Invalid DIAN CUFE");
    expect(parseDianLookupUrl(`${LOOKUP}&extra=1`)).toBeNull();
    expect(parseDianLookupUrl(`https://user:catalogo-vpfe.dian.gov.co/document/searchqr?documentkey=${CUFE}`)).toBeNull();
  });

  it("maps known issuer NITs to chains", () => {
    expect(dianNitToChain("890107487")).toBe("olimpica");
    expect(dianNitToChain("890.107.487-5")).toBe("olimpica");
    expect(dianNitToChain("900480569")).toBe("ara");
    expect(dianNitToChain("900276962")).toBe("d1");
    expect(dianNitToChain("999999999")).toBeNull();
  });

  it("normalizes NITs to digits and strips the verification digit after a hyphen", () => {
    expect(normalizeNit("890.107.487-5")).toBe("890107487");
    expect(normalizeNit("900276962-3")).toBe("900276962");
    expect(normalizeNit("890107487")).toBe("890107487");
    expect(normalizeNit("no-digits")).toBe("");
  });
});

describe("knownDianNitForMerchant", () => {
  it("returns the public issuer NIT of the chain named by merchant or description", () => {
    expect(knownDianNitForMerchant("SAO 127", null)).toBe("890107487");
    expect(knownDianNitForMerchant("OLIMPICA S.A.", "Compra con tarjeta")).toBe("890107487");
    expect(knownDianNitForMerchant(null, "TIENDAS ARA BARRANQUILLA")).toBe("900480569");
    expect(knownDianNitForMerchant("D1 SAS", null)).toBe("900276962");
  });

  it("returns null for unknown stores and for empty input", () => {
    expect(knownDianNitForMerchant("La Esquina del Barrio", null)).toBeNull();
    expect(knownDianNitForMerchant(null, null)).toBeNull();
    expect(knownDianNitForMerchant("", "")).toBeNull();
  });
});
