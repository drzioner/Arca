import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { getCurrentUser, requireAuth } from "@/lib/auth";
import { onboardingInvitee } from "@/lib/onboarding-access";
import { setDefaultSpendTagId, spendTagExists } from "@/lib/spend-tags";

/** PUT { tagId | null }: the household's default "For" tag, or none. */
export async function PUT(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;
  const user = await getCurrentUser();
  if (user && onboardingInvitee(user)) return NextResponse.json({ error: "Household settings belong to the household." }, { status: 403 });

  const body = await req.json().catch(() => null);
  const tagId = body?.tagId;
  if (tagId !== null && !(Number.isInteger(tagId) && (await spendTagExists(tagId)))) {
    return NextResponse.json({ error: "Unknown spend tag." }, { status: 400 });
  }
  await setDefaultSpendTagId(tagId);
  revalidatePath("/", "layout");
  return NextResponse.json({ tagId });
}
