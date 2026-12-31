import { describe, expect, it } from "vitest";
import { isLandscapeReceipt, readJpegExifOrientation } from "@/lib/receipt-image";

/** Builds minimal JPEG bytes: SOI + one APP1/Exif segment carrying the orientation tag,
 * plus a start-of-scan marker and trailing bytes. `bigEndian` writes the TIFF block as
 * "MM"; `withoutTag` keeps a valid Exif header with an empty IFD0. */
function jpegWithExif(orientation: number, opts: { bigEndian?: boolean; withoutTag?: boolean } = {}): Uint8Array {
  const payload: number[] = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00]; // "Exif\0\0"
  const u16 = (v: number, le: boolean) => (le ? [v & 0xff, v >> 8] : [v >> 8, v & 0xff]);
  const u32 = (v: number, le: boolean) => (le ? [...u16(v & 0xffff, le), ...u16(Math.floor(v / 0x10000), le)] : [...u16(Math.floor(v / 0x10000), le), ...u16(v & 0xffff, le)]);
  const le = !opts.bigEndian;
  payload.push(...(le ? [0x49, 0x49] : [0x4d, 0x4d]));
  payload.push(...u16(0x002a, le));
  payload.push(...u32(8, le)); // IFD0 right after the header
  if (opts.withoutTag) {
    payload.push(...u16(0, le));
  } else {
    payload.push(...u16(1, le)); // one entry
    payload.push(...u16(0x0112, le)); // orientation
    payload.push(...u16(3, le)); // SHORT
    payload.push(...u32(1, le)); // count
    payload.push(...u16(orientation, le), 0, 0, 0, 0); // value + padding
  }
  payload.push(...u32(0, le)); // no next IFD

  const size = payload.length + 2;
  return Uint8Array.from([
    0xff, 0xd8, // SOI
    0xff, 0xe1, (size >> 8) & 0xff, size & 0xff, // APP1
    ...payload,
    0xff, 0xda, 0x00, 0x02, 0x00, 0x00, // SOS + end
  ]);
}

describe("readJpegExifOrientation", () => {
  it("reads the orientation from a little-endian Exif block", () => {
    expect(readJpegExifOrientation(jpegWithExif(6))).toBe(6);
    expect(readJpegExifOrientation(jpegWithExif(1))).toBe(1);
  });

  it("reads the orientation from a big-endian Exif block", () => {
    expect(readJpegExifOrientation(jpegWithExif(8, { bigEndian: true }))).toBe(8);
  });

  it("defaults to 1 when the Exif block has no orientation tag", () => {
    expect(readJpegExifOrientation(jpegWithExif(6, { withoutTag: true }))).toBe(1);
  });

  it("defaults to 1 for non-JPEG bytes", () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x07, 1, 2, 3, 4]);
    expect(readJpegExifOrientation(png)).toBe(1);
    expect(readJpegExifOrientation(Uint8Array.from([]))).toBe(1);
  });

  it("defaults to 1 for truncated or malformed JPEGs", () => {
    const full = jpegWithExif(6);
    expect(readJpegExifOrientation(full.slice(0, 6))).toBe(1);
    // A cut inside the APP1 payload: the declared segment size runs past the buffer.
    expect(readJpegExifOrientation(full.slice(0, 20))).toBe(1);
    // SOI followed by a segment whose declared size runs past the buffer.
    expect(readJpegExifOrientation(Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0xff, 0x45, 0x78])))
      .toBe(1);
    // Random bytes after SOI that are not a marker.
    expect(readJpegExifOrientation(Uint8Array.from([0xff, 0xd8, 0x01, 0x02, 0x03, 0x04]))).toBe(1);
  });
});

describe("isLandscapeReceipt", () => {
  it.each([
    [2000, 1000, true],
    [1300, 1000, true],
    [1200, 1000, false], // exactly 1.2 is not "more than"
    [1100, 1000, false],
    [1000, 2000, false],
    [1000, 1000, false],
    [0, 100, false],
    [100, 0, false],
  ])("classifies %d×%d as %s", (width, height, expected) => {
    expect(isLandscapeReceipt(width, height)).toBe(expected);
  });
});
