import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import QRCode from "qrcode";
import { decodePNGFromStream } from "pureimage";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ZXING_WASM_PATH,
  decodeDianWithZxing,
  scanRegions,
  zxingLocateFile,
} from "@/lib/receipt-qr-client";

const WASM_FILE = path.join(process.cwd(), "node_modules", "zxing-wasm", "dist", "reader", "zxing_reader.wasm");
const CUFE = "d02ab8e9" + "ab".repeat(56);

const SYNTHETIC_DIAN_QR = `NumFac: 08VD133649
FecFac: 2026-12-30
NitFac: 890107487
DocAdq: 1002248460
NumAdq: 987654321
ValFac: 318931.80
ValIva: 41438.19
ValOtroIm: 0.00
ValTolFac: 360370.00
CUFE: ${CUFE}
https://catalogo-vpfe.dian.gov.co/document/searchqr?documentkey=${CUFE}`;

async function syntheticQrImage(payload: string) {
  const png = await QRCode.toBuffer(payload, {
    type: "png",
    margin: 4,
    width: 480,
    errorCorrectionLevel: "M",
  });
  const bitmap = await decodePNGFromStream(Readable.from([png]));
  const image = bitmap.getContext("2d").getImageData(0, 0, bitmap.width, bitmap.height);
  return { width: image.width, height: image.height, data: image.data as Uint8ClampedArray };
}

describe("DIAN QR client", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("points the zxing-wasm loader at the self-hosted wasm route, never a CDN", () => {
    expect(ZXING_WASM_PATH).toBe("/wasm/zxing_reader.wasm");
    expect(
      zxingLocateFile("zxing_reader.wasm", "https://fastly.jsdelivr.net/npm/zxing-wasm@3.1.9/dist/reader/"),
    ).toBe("/wasm/zxing_reader.wasm");
    expect(zxingLocateFile("worker.js", "/static/")).toBe("/static/worker.js");
    expect(ZXING_WASM_PATH).not.toMatch(/^https?:\/\//);
  });

  it("starts with the full image, then tall-receipt tiles from bottom to top", () => {
    const regions = scanRegions(1042, 4800);
    expect(regions[0]).toEqual({
      sourceX: 0,
      sourceY: 0,
      sourceWidth: 1042,
      sourceHeight: 4800,
      width: 651,
      height: 3000,
    });
    expect(regions[1]).toMatchObject({
      sourceX: 0,
      sourceY: 3600,
      sourceWidth: 1042,
      sourceHeight: 1200,
      width: 1042,
      height: 1200,
    });
    expect(regions[regions.length - 1]).toMatchObject({ sourceY: 0, sourceHeight: 1500 });
  });

  it("decodes a synthetic DIAN QR PNG locally and strips DocAdq and NumAdq", async () => {
    const requested: string[] = [];
    const wasm = fs.readFileSync(WASM_FILE);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        requested.push(url);
        if (url !== ZXING_WASM_PATH) throw new Error(`Unexpected fetch: ${url}`);
        return new Response(new Uint8Array(wasm), { headers: { "Content-Type": "application/wasm" } });
      }),
    );

    const parsed = await decodeDianWithZxing(await syntheticQrImage(SYNTHETIC_DIAN_QR));

    expect(parsed).not.toBeNull();
    expect(parsed).toMatchObject({
      cufe: CUFE.toLowerCase(),
      lookupUrl: `https://catalogo-vpfe.dian.gov.co/document/searchqr?documentkey=${CUFE.toLowerCase()}`,
      invoiceNumber: "08VD133649",
      invoiceDate: "2026-12-30",
      issuerNit: "890107487",
      declaredSubtotal: 318931.8,
      declaredTax: 41438.19,
      declaredTotal: 360370,
      chain: "olimpica",
    });
    const json = JSON.stringify(parsed);
    expect(json).not.toContain("1002248460");
    expect(json).not.toContain("987654321");
    expect(json).not.toMatch(/docadq|numadq/i);
    expect(requested.length).toBeGreaterThan(0);
    expect(requested.every((url) => url === ZXING_WASM_PATH)).toBe(true);
  });
});
