import { db } from "@/db";
import { appSettings } from "@/db/schema";
import { NextResponse } from "next/server";
import { getCurrentUser, requireAuth } from "@/lib/auth";
import { onboardingInvitee } from "@/lib/onboarding-access";
import { isCompleteStrategy, parseBudgetStrategy } from "@/lib/budget-parts";
import { isSupportedCurrency } from "@/lib/format";
import { recalculateAllIncomeFundsMonths } from "@/lib/funding-month";
import { extendClosedRanges } from "@/lib/month-lock";

const householdOnly = () => NextResponse.json({ error: "Household settings belong to the household." }, { status: 403 });

// Settings that must never reach the browser or be written through this generic route:
// the AI keys (Gemini, local server), the Enable Banking credentials and the app-lock
// secrets. They are read and written only by their own server code (src/lib/ai-provider.ts, src/lib/enable-banking,
// src/app/actions/app-lock.ts), which checks what it needs to (the password, a WebAuthn
// assertion) before touching them.
const PRIVATE_PREFIXES = ["ai_gemini_key", "ai_local_api_key", "eb_", "app_lock_", "push_vapid_", "notify_"];

function isPrivateKey(key: string) {
  return PRIVATE_PREFIXES.some((prefix) => key === prefix || key.startsWith(prefix));
}

export async function GET() {
  const denied = await requireAuth();
  if (denied) return denied;

  const rows = await db.select().from(appSettings);
  const result: Record<string, string> = {};
  for (const row of rows) {
    if (row.value !== null && !isPrivateKey(row.key)) result[row.key] = row.value;
  }
  return NextResponse.json(result);
}

export async function POST(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;
  const user = await getCurrentUser();
  if (user && onboardingInvitee(user)) return householdOnly();

  const { key, value } = await req.json();
  if (typeof key !== "string" || !key || value === undefined) {
    return NextResponse.json({ error: "key and value required" }, { status: 400 });
  }
  if (isPrivateKey(key)) return NextResponse.json({ error: "This setting cannot be changed here." }, { status: 403 });
  if (key === "default_currency" && !isSupportedCurrency(String(value))) {
    return NextResponse.json({ error: "Unsupported currency" }, { status: 400 });
  }
  let stored = String(value);
  if (key === "budget_strategy") {
    const strategy = parseBudgetStrategy(stored);
    if (!strategy || !isCompleteStrategy(strategy)) {
      return NextResponse.json({ error: "The strategy must be whole percentages that add up to 100" }, { status: 400 });
    }
    // The four parts and nothing else, whatever the caller sent.
    stored = JSON.stringify(strategy);
  }
  await db.insert(appSettings).values({ key, value: stored }).onConflictDoUpdate({
    target: appSettings.key,
    set: { value: stored },
  });
  // The funding rule's shape changed: every automatic funds month follows it, and
  // turning the rule off brings the automatic rows back to their date's month
  // (lib/funding-month.ts).
  if (key === "income_funding_days" || key === "income_funding_weekend_rollback") {
    await recalculateAllIncomeFundsMonths();
  }
  if (key === "month_start_day" || key === "month_start_weekend_rollback") await extendClosedRanges();
  return NextResponse.json({ ok: true });
}
