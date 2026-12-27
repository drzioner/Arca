// Text extraction for card statement PDFs, via unpdf (the serverless pdf.js build:
// pure JavaScript, no native service, no canvas). Only the text layer is read —
// never an image, never a scan. Kept out of the server bundle through
// serverExternalPackages so pdf.js resolves from node_modules at runtime.
import { getDocumentProxy } from "unpdf";

interface Piece {
  x: number;
  y: number;
  width: number;
  text: string;
}

/** Text within this many points of the same baseline belongs to one printed line. */
const LINE_TOLERANCE = 2.5;
/** A wider gap than this separates two columns; a smaller one, two words. */
const COLUMN_GAP = 8;

/**
 * The lines of a page as printed: the PDF stores pieces of text in drawing order, which
 * is not reading order, so they are put back together by their position.
 */
function pageLines(pieces: Piece[]): string[] {
  const lines: Piece[][] = [];
  for (const piece of [...pieces].sort((a, b) => b.y - a.y || a.x - b.x)) {
    const line = lines[lines.length - 1];
    if (line && Math.abs(line[0].y - piece.y) <= LINE_TOLERANCE) line.push(piece);
    else lines.push([piece]);
  }
  return lines.map((line) => {
    let text = "";
    let end = 0;
    for (const piece of line.sort((a, b) => a.x - b.x)) {
      const gap = piece.x - end;
      if (text) text += gap > COLUMN_GAP ? "   " : gap > 1 ? " " : "";
      text += piece.text;
      end = piece.x + piece.width;
    }
    return text;
  });
}

export type PdfPasswordReason = "needsPassword" | "wrongPassword";

/** A protected PDF that cannot be opened without a password, or with the one given. */
export class PdfPasswordError extends Error {
  constructor(readonly reason: PdfPasswordReason) {
    super(reason === "needsPassword" ? "PDF needs a password" : "Incorrect PDF password");
    this.name = "PdfPasswordError";
  }
}

/** pdf.js PasswordException codes: 1 = a password is needed, 2 = it was wrong. */
function passwordExceptionCode(error: unknown): number | null {
  if (typeof error !== "object" || error === null) return null;
  const { name, code } = error as { name?: unknown; code?: unknown };
  return name === "PasswordException" && typeof code === "number" ? code : null;
}

/**
 * The whole document's text, one page after another with the line structure kept.
 * Throws PdfPasswordError when the PDF needs a password or it is wrong, and any other
 * error when the bytes are not a readable PDF.
 */
export async function extractPdfText(data: Uint8Array, password?: string): Promise<string> {
  let pdf;
  try {
    // Copy before passing to pdf.js: it transfers/detaches the underlying ArrayBuffer,
    // which would otherwise empty the caller's bytes before saving the original PDF.
    pdf = await getDocumentProxy(data.slice(), password ? { password } : undefined);
  } catch (error) {
    const code = passwordExceptionCode(error);
    if (code === 1) throw new PdfPasswordError("needsPassword");
    if (code === 2) throw new PdfPasswordError("wrongPassword");
    throw error;
  }
  try {
    const lines: string[] = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      const content = await (await pdf.getPage(number)).getTextContent();
      const pieces = content.items.flatMap((item) =>
        "str" in item && item.str.trim() ? [{ x: item.transform[4], y: item.transform[5], width: item.width, text: item.str.trim() }] : [],
      );
      lines.push(...pageLines(pieces));
    }
    return lines.join("\n");
  } finally {
    await pdf.loadingTask.destroy();
  }
}
