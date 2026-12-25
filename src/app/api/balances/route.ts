import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { requireAuth } from "@/lib/auth";
import { listBalanceAccounts, parseSetBalances, setBalances } from "@/lib/set-balances";

export async function GET() {
  const denied = await requireAuth();
  if (denied) return denied;
  return NextResponse.json({ accounts: await listBalanceAccounts() });
}

export async function POST(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;

  const input = parseSetBalances(await req.json().catch(() => null));
  if (!input) return NextResponse.json({ error: "Invalid balances" }, { status: 400 });
  const saved = await setBalances(input);
  revalidatePath("/", "layout");
  return NextResponse.json({ saved });
}
