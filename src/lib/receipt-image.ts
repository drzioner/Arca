// Receipt photo orientation helpers, free of new dependencies: an EXIF reader (so an
// upload straight from a phone camera is stored upright), a landscape detector and two
// browser-side canvas operations — normalizing an upload and rotating a stored receipt
// 90° clockwise. The pure functions run anywhere; the File/canvas helpers only in a
// browser.

/** Reads the EXIF Orientation tag (0x0112) from JPEG bytes. Returns 1..8, or 1 for
 * non-JPEG, malformed or tag-less input — never throws. */
export function readJpegExifOrientation(bytes: Uint8Array): number {
  try {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.byteLength < 4) return 1;
    if (view.getUint8(0) !== 0xff || view.getUint8(1) !== 0xd8) return 1;

    let offset = 2;
    while (offset + 4 <= bytes.byteLength) {
      if (view.getUint8(offset) !== 0xff) return 1;
      const marker = view.getUint8(offset + 1);
      // Start of scan: no metadata segments follow it.
      if (marker === 0xda) return 1;
      const size = view.getUint16(offset + 2);
      if (size < 2 || offset + 2 + size > bytes.byteLength) return 1;
      if (marker === 0xe1) {
        const orientation = readExifOrientation(view, offset + 4, offset + 2 + size);
        if (orientation != null) return orientation;
      }
      offset += 2 + size;
    }
    return 1;
  } catch {
    return 1;
  }
}

/** Scans an APP1 payload ("Exif\0\0" + TIFF block) for the orientation tag. */
function readExifOrientation(view: DataView, payloadStart: number, segmentEnd: number): number | null {
  const exifHeader = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00]; // "Exif\0\0"
  if (payloadStart + 6 > segmentEnd) return null;
  for (let i = 0; i < exifHeader.length; i++) {
    if (view.getUint8(payloadStart + i) !== exifHeader[i]) return null;
  }
  const tiff = payloadStart + 6;
  if (tiff + 8 > segmentEnd) return null;
  const byteOrder = view.getUint16(tiff);
  const little = byteOrder === 0x4949; // "II"
  if (byteOrder !== 0x4949 && byteOrder !== 0x4d4d) return null;
  if (view.getUint16(tiff + 2, little) !== 0x002a) return null;

  const ifdOffset = view.getUint32(tiff + 4, little);
  const entries = tiff + ifdOffset;
  if (entries + 2 > segmentEnd) return null;
  const count = view.getUint16(entries, little);
  for (let i = 0; i < count; i++) {
    const entry = entries + 2 + i * 12;
    if (entry + 12 > segmentEnd) return null;
    if (view.getUint16(entry, little) !== 0x0112) continue;
    const value = view.getUint16(entry + 8, little);
    return value >= 1 && value <= 8 ? value : null;
  }
  return null;
}

/** True when a receipt picture is wider than tall by more than 20 %: almost certainly
 * lying on its side, since receipts are vertical. */
export function isLandscapeReceipt(width: number, height: number): boolean {
  return width > 0 && height > 0 && width > height * 1.2;
}

function canvasFromBitmap(bitmap: ImageBitmap): { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D } | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext("2d");
  if (!context) return null;
  return { canvas, context };
}

function canvasToJpegFile(canvas: HTMLCanvasElement, name: string): Promise<File | null> {
  return new Promise((resolve) => {
    canvas.toBlob(
      (blob) => resolve(blob ? new File([blob], name, { type: "image/jpeg" }) : null),
      "image/jpeg",
      0.92,
    );
  });
}

/**
 * Bakes the EXIF rotation of a JPEG upload into its pixels (the stored file has no
 * orientation tag left, so every viewer shows it upright). Any failure, unsupported API
 * or non-JPEG file returns the original untouched.
 */
export async function normalizeUploadedReceiptImage(file: File): Promise<File> {
  if (file.type !== "image/jpeg") return file;
  try {
    if (typeof createImageBitmap !== "function") return file;
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (readJpegExifOrientation(bytes) === 1) return file;
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const drawn = canvasFromBitmap(bitmap);
    if (!drawn) {
      bitmap.close();
      return file;
    }
    drawn.context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const normalized = await canvasToJpegFile(drawn.canvas, file.name || "receipt.jpg");
    return normalized ?? file;
  } catch {
    return file;
  }
}

/**
 * Re-fetches a stored receipt, rotates it 90° clockwise and returns the new image as an
 * uploadable File (PNG in, PNG out; anything else re-encoded as JPEG). Throws when the
 * fetch or the canvas work fails — the caller decides what to show.
 */
export async function rotateReceiptImage90(url: string): Promise<File> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`receipt fetch failed: ${res.status}`);
  const source = await res.blob();
  if (typeof createImageBitmap !== "function") throw new Error("createImageBitmap unavailable");
  const bitmap = await createImageBitmap(source);
  try {
    if (typeof document === "undefined") throw new Error("canvas unavailable");
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.height;
    canvas.height = bitmap.width;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("canvas context unavailable");
    // 90° clockwise: move to the new top-right corner, turn, then draw along it.
    context.translate(canvas.width, 0);
    context.rotate(Math.PI / 2);
    context.drawImage(bitmap, 0, 0);
    const isPng = source.type === "image/png";
    const type = isPng ? "image/png" : "image/jpeg";
    const file = await new Promise<File | null>((resolve) => {
      canvas.toBlob((blob) => resolve(blob ? new File([blob], rotationFilename(url, isPng), { type }) : null), type, 0.92);
    });
    if (!file) throw new Error("canvas encode failed");
    return file;
  } finally {
    bitmap.close();
  }
}

function rotationFilename(url: string, isPng: boolean): string {
  const base = url.split("?")[0].split("/").pop() || "receipt";
  const stem = base.replace(/\.[a-z0-9]+$/i, "");
  return `${stem}-rotated.${isPng ? "png" : "jpg"}`;
}
