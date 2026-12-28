import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { labelPhoneAds } from "@/lib/phone-ads";
import { activeDeviceId, deleteCaptures, pairDevice, phoneState, unpairDevice } from "@/lib/phone-capture";

const unauthorized = () => NextResponse.json({ error: "Unauthorized" }, { status: 401 });

/** The signed-in person's phone: its state and what it sent. */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return unauthorized();
  // Catches up what arrived while the switch was off; it shows on the next load.
  const deviceId = await activeDeviceId(user.id);
  if (deviceId !== null) void labelPhoneAds(deviceId);
  return NextResponse.json(await phoneState(user.id), { headers: { "Cache-Control": "no-store" } });
}

/** Pairs a phone; the token is returned this once. */
export async function POST() {
  const user = await getCurrentUser();
  if (!user) return unauthorized();
  return NextResponse.json({ token: await pairDevice(user.id) }, { headers: { "Cache-Control": "no-store" } });
}

/** `?what=captures` empties the list; without it the phone is unpaired too. */
export async function DELETE(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return unauthorized();
  if (req.nextUrl.searchParams.get("what") === "captures") await deleteCaptures(user.id);
  else await unpairDevice(user.id);
  return NextResponse.json({ ok: true });
}
