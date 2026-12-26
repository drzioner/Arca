import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { spendTags } from "@/db/schema";
import { getCurrentUser, requireAuth } from "@/lib/auth";
import { isMonthClosedError } from "@/lib/month-closed";
import { monthClosedResponse } from "@/lib/month-closed-response";
import { onboardingInvitee } from "@/lib/onboarding-access";
import { getDefaultSpendTagId, listSpendTags, normalizeSpendTagColor, reapplySpendTags, setDefaultSpendTagId, SPEND_TAG_COLOR_PRESETS } from "@/lib/spend-tags";

const MAX_NAME_LENGTH = 48;

function parseId(value: unknown): number | null {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

const householdOnly = () => NextResponse.json({ error: "Household settings belong to the household." }, { status: 403 });

async function denyOnboardingInvitee() {
  const user = await getCurrentUser();
  return user && onboardingInvitee(user) ? householdOnly() : null;
}

export async function GET() {
  const denied = await requireAuth();
  if (denied) return denied;
  return NextResponse.json(await listSpendTags());
}

export async function POST(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;
  const inviteeDenied = await denyOnboardingInvitee();
  if (inviteeDenied) return inviteeDenied;

  const body = await req.json().catch(() => null);
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (!name) return NextResponse.json({ error: "Name is required." }, { status: 400 });
  if (name.length > MAX_NAME_LENGTH) return NextResponse.json({ error: "Name is too long." }, { status: 400 });

  const color = body?.color !== undefined ? normalizeSpendTagColor(body.color) : null;
  if (body?.color !== undefined && body.color !== null && body.color !== "" && color === null) {
    return NextResponse.json({ error: "Invalid color." }, { status: 400 });
  }

  const [maxPos] = await db.select({ max: sql<number>`COALESCE(MAX(${spendTags.position}), -1)` }).from(spendTags);
  const nextPos = Number(maxPos?.max ?? -1) + 1;
  const fallbackColor = SPEND_TAG_COLOR_PRESETS[nextPos % SPEND_TAG_COLOR_PRESETS.length];

  const [created] = await db
    .insert(spendTags)
    .values({ name, color: color ?? fallbackColor, position: nextPos })
    .returning();

  revalidatePath("/", "layout");
  return NextResponse.json(created, { status: 201 });
}

export async function PATCH(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;
  const inviteeDenied = await denyOnboardingInvitee();
  if (inviteeDenied) return inviteeDenied;

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return NextResponse.json({ error: "Invalid body." }, { status: 400 });

  // Reorder: { order: number[] }
  if (Array.isArray(body.order)) {
    const order = body.order.map(parseId);
    if (order.some((id: number | null) => id === null)) {
      return NextResponse.json({ error: "Invalid order." }, { status: 400 });
    }
    const existing = await listSpendTags();
    const existingIds = new Set(existing.map((t) => t.id));
    const uniqueOrder = [...new Set(order as number[])].filter((id) => existingIds.has(id));
    // Keep any omitted tags at the end in their previous relative order.
    const rest = existing.filter((t) => !uniqueOrder.includes(t.id)).map((t) => t.id);
    const finalOrder = [...uniqueOrder, ...rest];
    db.transaction((tx) => {
      for (let i = 0; i < finalOrder.length; i++) {
        tx.update(spendTags).set({ position: i }).where(eq(spendTags.id, finalOrder[i])).run();
      }
    });
    revalidatePath("/", "layout");
    return NextResponse.json(await listSpendTags());
  }

  // Edit single tag: { id, name?, color? }
  const id = parseId(body.id);
  if (id === null) return NextResponse.json({ error: "Invalid id." }, { status: 400 });

  const patch: { name?: string; color?: string | null } = {};
  if (body.name !== undefined) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) return NextResponse.json({ error: "Name is required." }, { status: 400 });
    if (name.length > MAX_NAME_LENGTH) return NextResponse.json({ error: "Name is too long." }, { status: 400 });
    patch.name = name;
  }
  if (body.color !== undefined) {
    const color = normalizeSpendTagColor(body.color);
    if (body.color !== null && body.color !== "" && color === null) {
      return NextResponse.json({ error: "Invalid color." }, { status: 400 });
    }
    patch.color = color;
  }
  if (Object.keys(patch).length === 0) {
    return NextResponse.json({ error: "Nothing to update." }, { status: 400 });
  }

  const [updated] = await db.update(spendTags).set(patch).where(eq(spendTags.id, id)).returning();
  if (!updated) return NextResponse.json({ error: "Not found." }, { status: 404 });

  revalidatePath("/", "layout");
  return NextResponse.json(updated);
}

export async function DELETE(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;
  const inviteeDenied = await denyOnboardingInvitee();
  if (inviteeDenied) return inviteeDenied;

  const body = await req.json().catch(() => null);
  const id = parseId(body?.id);
  if (id === null) return NextResponse.json({ error: "Invalid id." }, { status: 400 });

  const wasDefault = (await getDefaultSpendTagId()) === id;
  // ON DELETE SET NULL clears transactions, transaction_splits, recurring_items and categories.
  let deleted: { id: number } | undefined;
  try {
    [deleted] = await db.delete(spendTags).where(eq(spendTags.id, id)).returning({ id: spendTags.id });
  } catch (error) {
    if (isMonthClosedError(error)) return monthClosedResponse();
    throw error;
  }
  if (!deleted) return NextResponse.json({ error: "Not found." }, { status: 404 });
  // Deleting the default leaves no default; the other automatic rows take the next rule.
  if (wasDefault) await setDefaultSpendTagId(null);
  else await reapplySpendTags();

  revalidatePath("/", "layout");
  return NextResponse.json({ ok: true });
}
