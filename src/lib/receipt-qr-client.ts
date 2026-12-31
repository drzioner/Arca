// Client-side DIAN QR reader for receipt photos. Runs entirely in the browser on a
// canvas: no server native dependencies, no GPU and no OCR model.

import { parseDianQrPayload, type DianQrData } from "@/lib/dian-qr";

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

const TILE_MAX_PX = 1500;
const TILE_OVERLAP_RATIO = 0.2;
const MAX_SOURCE_PX = 6000;
const MAX_TILES = 32;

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
    /* Unsupported format or detector failure: the jsQR pass takes over. */
  }
  return null;
}

async function scanWithJsQr(img: HTMLImageElement): Promise<DianQrData | null> {
  const { default: jsQR } = await import("jsqr");
  const scale = Math.min(1, MAX_SOURCE_PX / Math.max(img.naturalWidth, img.naturalHeight));
  const width = Math.max(1, Math.round(img.naturalWidth * scale));
  const height = Math.max(1, Math.round(img.naturalHeight * scale));
  const ySpans = spans(height, TILE_MAX_PX).reverse(); // bottom band first
  const xSpans = spans(width, TILE_MAX_PX);
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  let tiles = 0;
  for (const [sy, ey] of ySpans) {
    for (const [sx, ex] of xSpans) {
      if (tiles >= MAX_TILES) return null;
      tiles++;
      const tileWidth = ex - sx;
      const tileHeight = ey - sy;
      canvas.width = tileWidth;
      canvas.height = tileHeight;
      ctx.clearRect(0, 0, tileWidth, tileHeight);
      ctx.drawImage(img, sx / scale, sy / scale, tileWidth / scale, tileHeight / scale, 0, 0, tileWidth, tileHeight);
      const frame = ctx.getImageData(0, 0, tileWidth, tileHeight);
      const decoded = jsQR(frame.data, tileWidth, tileHeight, { inversionAttempts: "attemptBoth" });
      if (!decoded) continue;
      const parsed = parseDianQrPayload(decoded.data);
      if (parsed) return parsed;
    }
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
    return await scanWithJsQr(img);
  } catch {
    return null;
  }
}
