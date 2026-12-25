/**
 * Renders the fictional sample payroll alert into a small PNG — the way a screenshot of
 * the bank's e-mail would look to the OCR — and hands it to whoever needs an alert
 * image: the OCR test (tests/lib/alert-ocr.test.ts) and the standalone smoke check
 * (scripts/smoke-standalone.mjs) both call this, so both prove the same round trip:
 * render → OCR (tesseract.js, offline) → parser → pre-fill fields.
 *
 * The text is invented (a fake bank wording, a fake payer, a fake amount); nothing in
 * it refers to a real person, account or balance.
 *
 * Rendering uses pureimage (a devDependency, pure JavaScript) with the vendored
 * DejaVuSans.ttf (tests/fixtures/fonts), so every machine draws identical glyphs and
 * tesseract — trained on print fonts — reads the text back exactly.
 */
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import pureimage from "pureimage";

/** The fictional alert the OCR tests read back through the parser. */
export const ALERT_SAMPLE_TEXT =
  "Bancolombia: Recibiste un pago de Nomina de ACME SAS por $10,453,000.00 en tu cuenta de Ahorros el 23/12/2026 a las 17:12.";

const FONT_SIZE = 28;

let font = null;
function dejavu() {
  if (!font) {
    const ttf = path.join(path.dirname(fileURLToPath(import.meta.url)), "fonts", "DejaVuSans.ttf");
    font = pureimage.registerFont(ttf, "DejaVu");
    font.loadSync();
  }
  return font;
}

/** The sample alert as a PNG Buffer (black DejaVu text on white). */
export function alertSampleImage() {
  dejavu();
  const width = Math.ceil(FONT_SIZE * 0.62 * ALERT_SAMPLE_TEXT.length) + 40;
  const height = FONT_SIZE + 24;
  const img = pureimage.make(width, height);
  const ctx = img.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#000000";
  ctx.font = `${FONT_SIZE}pt DejaVu`;
  ctx.fillText(ALERT_SAMPLE_TEXT, 16, FONT_SIZE + 6);
  // pureimage writes to a stream; a temp file is the simple way to get the bytes back.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "arca-alert-sample-"));
  const file = path.join(dir, "sample.png");
  const out = fs.createWriteStream(file);
  return new Promise((resolve, reject) => {
    out.on("finish", () => {
      const png = fs.readFileSync(file);
      fs.rmSync(dir, { recursive: true, force: true });
      resolve(png);
    });
    out.on("error", reject);
    pureimage.encodePNGToStream(img, out);
  });
}
