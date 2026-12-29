import { NextRequest, NextResponse } from "next/server";
import { labelPhoneAds } from "@/lib/phone-ads";
import { deviceForToken, saveCaptures, takeCaptureRequest } from "@/lib/phone-capture";

/**
 * Notifications forwarded by a paired phone. Public in the proxy like /api/ingest: it
 * needs the token of a paired phone, which can only add notifications and never read
 * anything. A bank SMS among them is recorded later by the ingest service. Nothing about the request is logged.
 */
export async function POST(req: NextRequest) {
  const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim() ?? "";
  const deviceId = await deviceForToken(token);
  if (deviceId === null) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!takeCaptureRequest(deviceId)) return NextResponse.json({ error: "Too many requests" }, { status: 429, headers: { "Retry-After": "60" } });

  const MAX_BODY_BYTES = 60_000;
  const tooLarge = () => NextResponse.json({ error: "Payload too large" }, { status: 413 });
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return tooLarge();
  const text = await req.text();
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) return tooLarge();

  let items: unknown;
  try {
    items = (JSON.parse(text) as { items?: unknown } | null)?.items;
  } catch {
    return NextResponse.json({ error: "invalid body" }, { status: 400 });
  }
  if (!Array.isArray(items)) return NextResponse.json({ error: "invalid body" }, { status: 400 });
  const saved = await saveCaptures(deviceId, items);
  // The phone does not wait for it.
  if (saved > 0) void labelPhoneAds(deviceId);
  return NextResponse.json({ saved });
}
