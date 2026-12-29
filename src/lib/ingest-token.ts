import { timingSafeEqual } from "node:crypto";
import type { NextRequest } from "next/server";

/** Whether the request carries INGEST_TOKEN, the key of the local ingest service. */
export function hasIngestToken(req: NextRequest): boolean {
  const token = process.env.INGEST_TOKEN?.trim();
  const given = Buffer.from(req.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim() ?? "");
  return !!token && token.length >= 32 && given.length === Buffer.byteLength(token) && timingSafeEqual(given, Buffer.from(token));
}
