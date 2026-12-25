import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { banks, categories, transactions } from "@/db/schema";
import { requireAuth } from "@/lib/auth";
import { ocrAlertImage } from "@/lib/alert-ocr";
import { normalizeAccountNumber } from "@/lib/internal-transfers";
import { parseAlertText } from "@/lib/alert-text";

// Alert capture (the add-transaction screen): reads a bank e-mail alert, from a
// screenshot OCR'd locally (src/lib/alert-ocr.ts: tesseract.js, the language models
// vendored in ocr/traineddata, no cloud service) or from its pasted text, and returns
// the fields the form pre-fills. Purely a suggestion: the client shows every field for
// review and nothing is saved here — saving stays the form's own POST /api/transactions.
// The AI receipt scan (POST /api/receipts/scan) is untouched; this is a second,
// independent way in. A screenshot is accepted png/jpeg/webp up to 10 MB, one at a
// time, and is never stored — only its parsed fields come back (attaching the picture
// as a receipt is the transaction's own attachment flow).

const ALLOWED_TYPES = ["image/png", "image/jpeg", "image/webp"];
const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB
/** A pasted alert is a paragraph or three; anything longer is not one. */
const MAX_TEXT_CHARS = 10_000;

export async function POST(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;

  let text: string | null = null;
  const contentType = req.headers.get("content-type") ?? "";
  if (contentType.includes("multipart/form-data")) {
    const form = await req.formData();
    const pasted = form.get("text");
    const file = form.get("file");
    if (file !== null && file instanceof File) {
      if (!ALLOWED_TYPES.includes(file.type)) return NextResponse.json({ error: "badType" }, { status: 400 });
      if (file.size > MAX_IMAGE_BYTES) return NextResponse.json({ error: "tooLarge" }, { status: 400 });
      // One image at a time server side: the dialog sends a single file and offers no
      // multi-select, and each request runs its own OCR worker to its own end.
      try {
        text = await ocrAlertImage(Buffer.from(await file.arrayBuffer()));
      } catch {
        return NextResponse.json({ error: "ocrFailed" }, { status: 500 });
      }
    } else if (typeof pasted === "string" && pasted.trim()) {
      if (pasted.length > MAX_TEXT_CHARS) return NextResponse.json({ error: "tooLarge" }, { status: 400 });
      text = pasted;
    } else {
      return NextResponse.json({ error: "noInput" }, { status: 400 });
    }
  } else {
    const body = (await req.json().catch(() => null)) as { text?: unknown } | null;
    const pasted = body?.text;
    if (typeof pasted !== "string" || !pasted.trim()) return NextResponse.json({ error: "noInput" }, { status: 400 });
    if (pasted.length > MAX_TEXT_CHARS) return NextResponse.json({ error: "tooLarge" }, { status: 400 });
    text = pasted;
  }

  const parsed = parseAlertText(text);

  // The account or card the alert names, by its last digits ("**1234", "*1234"): set
  // only when exactly one of the household's accounts ends with them — two candidates
  // (or none) leave the account for the user to pick in the form.
  let account: string | null = null;
  if (parsed.accountDigits) {
    const digits = parsed.accountDigits;
    const candidates = (await db.select({ accountNumber: banks.accountNumber }).from(banks))
      .map((row) => normalizeAccountNumber(row.accountNumber))
      .filter((number): number is string => !!number && number.endsWith(digits));
    if (new Set(candidates).size === 1) account = candidates[0];
  }

  // Payroll wording → the household's Salary category, so the pre-filled form counts the
  // row as income and the funds-month rule follows it (docs/money-semantics.md).
  let categoryId: number | null = null;
  let categoryName: string | null = null;
  if (parsed.salary) {
    const [salary] = await db
      .select({ id: categories.id, name: categories.name })
      .from(categories)
      .where(and(eq(categories.isGroup, false), eq(categories.configKey, "Salary")))
      .limit(1);
    if (salary) {
      categoryId = salary.id;
      categoryName = salary.name;
    }
  }

  // Warn instead of saving twice: a stored transaction with the same amount, date and
  // direction already exists.
  const duplicate =
    parsed.amount != null && parsed.date != null && parsed.direction != null
      ? (
          await db
            .select({ id: transactions.id })
            .from(transactions)
            .where(
              and(
                eq(transactions.date, parsed.date),
                eq(transactions.amount, parsed.amount),
                eq(transactions.direction, parsed.direction),
              ),
            )
            .limit(1)
        ).length > 0
      : false;

  // Whatever the text failed to say arrives null: the generic fallback leaves the
  // direction open, an unreadable screenshot leaves everything open, and the dialog
  // says so instead of pre-filling half a guess it cannot defend.
  return NextResponse.json({
    parsed: parsed.amount != null || parsed.date != null || parsed.name != null,
    direction: parsed.direction,
    amount: parsed.amount,
    date: parsed.date,
    name: parsed.name,
    salary: parsed.salary,
    account,
    categoryId,
    categoryName,
    duplicate,
  });
}
