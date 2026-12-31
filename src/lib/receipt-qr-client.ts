// Client-side DIAN QR reader for receipt photos. Runs entirely in the browser on a
// canvas: no server native dependencies, no GPU and no OCR model.

import { parseDianQrPayload, type DianQrData } from "@/lib/dian-qr";
import type { ReaderOptions } from "zxing-wasm/reader";

interface DetectedBarcode {
  rawValue: string;
}

interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<DetectedBarcode[]>;
}

interface BarcodeDetectorConstructor {
  new (options?: { formats?: string[] }): BarcodeDetectorLike;
  getSupportedFormats?: () => Promise<string[]>;
}

export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface ScanRegion {
  sourceX: number;
  sourceY: number;
  sourceWidth: number;
  sourceHeight: number;
  width: number;
  height: number;
}

/** The wasm file is served by Arca itself (src/app/wasm/zxing_reader.wasm/route.ts). */
export const ZXING_WASM_PATH = "/wasm/zxing_reader.wasm";

const FULL_MAX_PX = 3000;
const TILE_MAX_PX = 1500;
const TILE_OVERLAP_RATIO = 0.2;
const MAX_SOURCE_PX = 6000;
const MAX_TILES = 32;

const ZXING_READER_OPTIONS: ReaderOptions = {
  formats: ["QRCode"],
  tryHarder: true,
  tryRotate: true,
  tryInvert: true,
  tryDownscale: true,
  maxNumberOfSymbols: 3,
};

type ZxingReader = typeof import("zxing-wasm/reader");

/** Maps zxing-wasm's wasm request to Arca's own route instead of its jsDelivr default. */
export function zxingLocateFile(file: string, prefix: string): string {
  return file.endsWith(".wasm") ? ZXING_WASM_PATH : `${prefix}${file}`;
}

let zxingReaderPromise: Promise<ZxingReader> | null = null;

function loadZxingReader(): Promise<ZxingReader> {
  if (!zxingReaderPromise) {
    zxingReaderPromise = import("zxing-wasm/reader")
      .then((mod) => {
        mod.prepareZXingModule({
          overrides: { locateFile: zxingLocateFile },
          fireImmediately: false,
        });
        return mod;
      })
      .catch((error) => {
        zxingReaderPromise = null;
        throw error;
      });
  }
  return zxingReaderPromise;
}

function detectorConstructor(): BarcodeDetectorConstructor | null {
  if (typeof window === "undefined") return null;
  const candidate = (window as unknown as { BarcodeDetector?: BarcodeDetectorConstructor }).BarcodeDetector;
  return typeof candidate === "function" ? candidate : null;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Image could not be loaded"));
    img.src = url;
  });
}

function spans(length: number, max: number): [number, number][] {
  if (length <= max) return [[0, length]];
  const step = Math.max(1, Math.floor(max * (1 - TILE_OVERLAP_RATIO)));
  const out: [number, number][] = [];
  for (let start = 0; start < length; start += step) {
    const end = Math.min(length, start + max);
    out.push([start, end]);
    if (end === length) break;
  }
  return out;
}

/**
 * Scan order for zxing-wasm: the full image (bounded to FULL_MAX_PX), then overlapping
 * near-native tiles from bottom to top. Tall receipts often carry the QR near the bottom.
 */
export function scanRegions(width: number, height: number): ScanRegion[] {
  const fullScale = Math.min(1, FULL_MAX_PX / Math.max(width, height));
  const fullWidth = Math.max(1, Math.round(width * fullScale));
  const fullHeight = Math.max(1, Math.round(height * fullScale));
  const regions: ScanRegion[] = [
    { sourceX: 0, sourceY: 0, sourceWidth: width, sourceHeight: height, width: fullWidth, height: fullHeight },
  ];

  const xSpans = spans(width, TILE_MAX_PX);
  const ySpans = spans(height, TILE_MAX_PX).reverse();
  let tiles = 0;
  for (const [sy, ey] of ySpans) {
    for (const [sx, ex] of xSpans) {
      if (tiles >= MAX_TILES) return regions;
      const tileWidth = ex - sx;
      const tileHeight = ey - sy;
      // A small image already attempted at native size needs no duplicate tile.
      const duplicateFull =
        sx === 0 &&
        sy === 0 &&
        tileWidth === width &&
        tileHeight === height &&
        fullWidth === width &&
        fullHeight === height;
      if (duplicateFull) continue;
      tiles++;
      regions.push({
        sourceX: sx,
        sourceY: sy,
        sourceWidth: tileWidth,
        sourceHeight: tileHeight,
        width: tileWidth,
        height: tileHeight,
      });
    }
  }
  return regions;
}

function parseZxingResults(results: { text: string }[]): DianQrData | null {
  for (const result of results) {
    const parsed = parseDianQrPayload(result.text);
    if (parsed) return parsed;
  }
  return null;
}

async function decodeWithReader(reader: ZxingReader, image: RgbaImage): Promise<DianQrData | null> {
  const results = await reader.readBarcodes(image as unknown as ImageData, ZXING_READER_OPTIONS);
  return parseZxingResults(results);
}

/** Decodes one RGBA image with zxing-wasm and returns only a valid DIAN QR payload. */
export async function decodeDianWithZxing(image: RgbaImage): Promise<DianQrData | null> {
  const reader = await loadZxingReader();
  return decodeWithReader(reader, image);
}

async function scanWithBarcodeDetector(img: HTMLImageElement): Promise<DianQrData | null> {
  const Detector = detectorConstructor();
  if (!Detector) return null;
  try {
    if (Detector.getSupportedFormats) {
      const formats = await Detector.getSupportedFormats();
      if (!formats.includes("qr_code")) return null;
    }
    const detector = new Detector({ formats: ["qr_code"] });
    const codes = await detector.detect(img);
    for (const code of codes) {
      const parsed = parseDianQrPayload(code.rawValue);
      if (parsed) return parsed;
    }
  } catch {
    /* Unsupported format or detector failure: the zxing-wasm pass takes over. */
  }
  return null;
}

async function scanWithZxing(img: HTMLImageElement): Promise<DianQrData | null> {
  const reader = await loadZxingReader();
  const scale = Math.min(1, MAX_SOURCE_PX / Math.max(img.naturalWidth, img.naturalHeight));
  const width = Math.max(1, Math.round(img.naturalWidth * scale));
  const height = Math.max(1, Math.round(img.naturalHeight * scale));
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  for (const region of scanRegions(width, height)) {
    canvas.width = region.width;
    canvas.height = region.height;
    ctx.clearRect(0, 0, region.width, region.height);
    ctx.drawImage(
      img,
      region.sourceX / scale,
      region.sourceY / scale,
      region.sourceWidth / scale,
      region.sourceHeight / scale,
      0,
      0,
      region.width,
      region.height,
    );
    const frame = ctx.getImageData(0, 0, region.width, region.height);
    const parsed = await decodeWithReader(reader, frame);
    if (parsed) return parsed;
  }
  return null;
}

/**
 * Reads a DIAN QR from a receipt photo URL. Never throws on unsupported browsers,
 * undecodable images or non-DIAN QR codes.
 */
export async function scanReceiptQr(url: string): Promise<DianQrData | null> {
  if (!url || typeof window === "undefined") return null;
  try {
    const img = await loadImage(url);
    if (!img.naturalWidth || !img.naturalHeight) return null;
    const viaDetector = await scanWithBarcodeDetector(img);
    if (viaDetector) return viaDetector;
    return await scanWithZxing(img);
  } catch {
    return null;
  }
}
