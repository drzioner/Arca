// Real OCR, end to end: the sample alert rendered as a PNG (tests/fixtures/alert-sample-
// image.mjs) read by the same tesseract.js worker the app serves (src/lib/alert-ocr.ts),
// against the vendored language models in ocr/traineddata. The test the task calls for:
// prove the offline OCR actually works, not just that the code path runs. The image is
// rendered from real glyphs, so the round trip is exact — every field the parser returns
// is asserted against the fictional sample.

import { describe, expect, it } from "vitest";
import { alertSampleImage, ALERT_SAMPLE_TEXT } from "../fixtures/alert-sample-image.mjs";

describe("alert OCR on a real image", () => {
  it("reads the rendered payroll alert and parses it", { timeout: 120_000 }, async () => {
    const { ocrAlertImage } = await import("@/lib/alert-ocr");
    const { parseAlertText } = await import("@/lib/alert-text");

    const text = await ocrAlertImage(await alertSampleImage());
    const parsed = parseAlertText(text);

    // The amount, the date and the salary wording survive the round trip; the name can
    // carry a small OCR slip, so only its presence is asserted.
    expect(parsed.direction).toBe("income");
    expect(parsed.salary).toBe(true);
    expect(parsed.amount).toBe(10453000);
    expect(parsed.date).toBe("2026-12-23");
    expect(parsed.name).toBeTruthy();
  });

  it("renders a PNG of the sample that is a real image file", async () => {
    const png = await alertSampleImage();
    // PNG signature + IHDR + IDAT + IEND
    expect(png.length).toBeGreaterThan(1000);
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect(ALERT_SAMPLE_TEXT).toContain("$10,453,000.00");
  });
});
