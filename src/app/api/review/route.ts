import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { isValidISODate } from "@/lib/date-valid";
import { reviewSummary } from "@/lib/review-summary";

/**
 * Read-only summary for a reviewer outside the app (categories, recurring items, possible
 * double entries). Public in the proxy like /api/ingest: it only works when
 * ARCA_REVIEW_TOKEN is set (at least 32 characters) and the request carries it. There is
 * no write method, and nothing about the request is logged.
 */
export async function GET(req: NextRequest) {
  const token = process.env.ARCA_REVIEW_TOKEN?.trim();
  const given = Buffer.from(req.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim() ?? "");
  if (!token || token.length < 32 || given.length !== Buffer.byteLength(token) || !timingSafeEqual(given, Buffer.from(token))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const since = req.nextUrl.searchParams.get("since") ?? "2000-01-01";
  if (!isValidISODate(since)) return NextResponse.json({ error: "invalid since" }, { status: 400 });
  return NextResponse.json(await reviewSummary(since), { headers: { "Cache-Control": "no-store" } });
}
