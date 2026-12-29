import { NextRequest, NextResponse } from "next/server";
import { markBankMessagesRead, unreadBankMessages } from "@/lib/bank-sms";
import { hasIngestToken } from "@/lib/ingest-token";

/** The bank SMS not handled yet. Same token as /api/ingest; nothing is logged. */
export async function GET(req: NextRequest) {
  if (!hasIngestToken(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json({ messages: await unreadBankMessages() });
}

/** The service says which ones it is done with. */
export async function POST(req: NextRequest) {
  if (!hasIngestToken(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const MAX_BODY_BYTES = 10_000;
  const tooLarge = () => NextResponse.json({ error: "Payload too large" }, { status: 413 });
  const contentLength = Number(req.headers.get("content-length") ?? 0);
  if (contentLength > MAX_BODY_BYTES) return tooLarge();
  const text = await req.text();
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) return tooLarge();
  let body: { ids?: unknown } | null = null;
  try {
    body = JSON.parse(text) as { ids?: unknown } | null;
  } catch {
    body = null;
  }
  const ids = body?.ids;
  if (!Array.isArray(ids) || ids.length > 200 || !ids.every((id) => Number.isInteger(id) && id > 0)) {
    return NextResponse.json({ error: "invalid ids" }, { status: 400 });
  }
  await markBankMessagesRead(ids as number[]);
  return NextResponse.json({ ok: true });
}
