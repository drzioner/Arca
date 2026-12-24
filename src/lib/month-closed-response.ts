import { NextResponse } from "next/server";
import { MONTH_CLOSED } from "@/lib/month-closed";

/** The one 409 answer every API route gives when a closed month blocks the write. */
export function monthClosedResponse(): NextResponse {
  return NextResponse.json({ error: MONTH_CLOSED }, { status: 409 });
}
