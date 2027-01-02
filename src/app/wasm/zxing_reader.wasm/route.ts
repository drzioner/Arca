import { NextResponse } from "next/server";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { requireAuth } from "@/lib/auth";

// Serves the zxing-wasm QR reader engine from the installed package, so receipt dialogs
// fetch it from Arca itself instead of zxing-wasm's default jsDelivr CDN.
export async function GET() {
  const denied = await requireAuth();
  if (denied) return denied;

  try {
    const buffer = await readFile(
      /*turbopackIgnore: true*/ path.join(
        process.cwd(),
        "node_modules",
        "zxing-wasm",
        "dist",
        "reader",
        "zxing_reader.wasm",
      ),
    );
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/wasm",
        "Cache-Control": "private, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
}
