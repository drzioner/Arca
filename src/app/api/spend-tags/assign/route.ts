import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { requireAuth } from "@/lib/auth";
import { assignSpendGroup, parseAssignUndo, undoSpendAssignment } from "@/lib/spend-tag-assign";
import { spendTagExists } from "@/lib/spend-tags";

const invalid = () => NextResponse.json({ error: "Invalid body." }, { status: 400 });

/** POST { by, key, tagId, remember? }: gives a whole group of the assign view a tag. */
export async function POST(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;

  const body = await req.json().catch(() => null);
  if ((body?.by !== "merchant" && body?.by !== "category") || typeof body.key !== "string") return invalid();
  if (!Number.isInteger(body.tagId) || !(await spendTagExists(body.tagId))) {
    return NextResponse.json({ error: "Unknown spend tag." }, { status: 400 });
  }
  const result = await assignSpendGroup({ by: body.by, key: body.key, tagId: body.tagId, remember: body.remember === true });
  revalidatePath("/", "layout");
  return NextResponse.json(result);
}

/** DELETE { undo }: puts back what one assignment changed. */
export async function DELETE(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;

  const undo = parseAssignUndo((await req.json().catch(() => null))?.undo);
  if (!undo) return invalid();
  await undoSpendAssignment(undo);
  revalidatePath("/", "layout");
  return NextResponse.json({ ok: true });
}
