import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { banks, users } from "@/db/schema";
import { normalizeAccountNumber } from "@/lib/internal-transfers";
import { eq, asc, sql } from "drizzle-orm";
import { requireAuth } from "@/lib/auth";
import { serializeMatchNames } from "@/lib/account-names";
import { balanceAnchor } from "@/lib/account-balances";
import { todayStr } from "@/lib/date-range";

// Stored as a positive amount however it was typed ("-500" and "500" both mean the account
// may reach −500); nothing, zero or junk means no overdraft.
function parseOverdraftLimit(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = Math.abs(Number(value));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

/** A day of the month, 1 to 31; anything else means not set. */
function parseMonthDay(value: unknown): number | null {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 31 ? n : null;
}

/** Null/empty = joint account (no holder); otherwise a real household member id. */
async function parseHolderUserId(value: unknown): Promise<{ ok: true; value: number | null } | { ok: false }> {
  if (value == null || value === "" || value === 0) return { ok: true, value: null };
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) return { ok: false };
  const [user] = await db.select({ id: users.id }).from(users).where(eq(users.id, id)).limit(1);
  return user ? { ok: true, value: user.id } : { ok: false };
}

export async function GET() {
  const denied = await requireAuth();
  if (denied) return denied;

  const rows = await db
    .select()
    .from(banks)
    .orderBy(asc(banks.displayName), asc(banks.accountNumber));
  return NextResponse.json(rows);
}

export async function POST(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;

  const body = await req.json();
  const holder = await parseHolderUserId(body.holderUserId);
  if (!holder.ok) return NextResponse.json({ error: "invalid_holder" }, { status: 400 });
  const providedAccountNumber = normalizeAccountNumber(body.accountNumber);
  const [row] = await db
    .insert(banks)
    .values({
      accountNumber: providedAccountNumber,
      displayName: body.displayName || null,
      icon: body.icon || null,
      color: body.color || null,
      cardType: body.cardType || null,
      expirationDate: body.expirationDate || null,
      holderUserId: holder.value,
      startingBalance: body.startingBalance != null ? Number(body.startingBalance) : null,
      ...(body.startingDate ? await balanceAnchor(body.startingDate, body.startingIncludesDay ?? true) : {}),
      transferKind: body.transferKind || null,
      includeInNetWorth: body.includeInNetWorth ?? true,
      netWorthExcluded: body.includeInNetWorth === false,
      overdraftLimit: parseOverdraftLimit(body.overdraftLimit),
      creditLimit: parseOverdraftLimit(body.creditLimit),
      statementDay: parseMonthDay(body.statementDay),
      paymentDueDay: parseMonthDay(body.paymentDueDay),
      matchNames: serializeMatchNames(body.matchNames),
    })
    .returning();

  // A manually-added ("custom") account has no CSV account number — but transactions
  // are matched to a bank purely via transactions.account = banks.accountNumber, so
  // without one this account could never be picked for a transaction or have its
  // balance affected by one (see backfillBankAccountNumbers for the same fix applied
  // to any pre-existing custom accounts).
  let result = row;
  if (!providedAccountNumber) {
    [result] = await db
      .update(banks)
      .set({ accountNumber: `CUSTOM-${row.id}` })
      .where(eq(banks.id, row.id))
      .returning();
  }

  // A balance/account change needs to reach every route that reads it (dashboard,
  // net worth, reports) regardless of which route the edit itself happened on —
  // router.refresh() alone only busts the client's cache for the current route.
  revalidatePath("/", "layout");
  return NextResponse.json(result, { status: 201 });
}

export async function PATCH(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;

  const body = await req.json();
  const { id, ...data } = body;
  let holderUpdate: number | null | undefined;
  if (data.holderUserId !== undefined) {
    const holder = await parseHolderUserId(data.holderUserId);
    if (!holder.ok) return NextResponse.json({ error: "invalid_holder" }, { status: 400 });
    holderUpdate = holder.value;
  }
  const [before] = await db.select().from(banks).where(eq(banks.id, id));
  // A balance stated for the first time without a date was read today.
  const date = data.startingDate !== undefined ? data.startingDate : data.startingBalance != null && before?.startingBalance == null ? todayStr() : undefined;
  const anchor = date === undefined ? {} : date ? await balanceAnchor(date, data.startingIncludesDay ?? true) : { startingDate: null, startingIncludesDay: null, startingAfterId: null };
  const [row] = await db
    .update(banks)
    .set({
      accountNumber: data.accountNumber !== undefined ? normalizeAccountNumber(data.accountNumber) : undefined,
      displayName: data.displayName ?? undefined,
      icon: data.icon !== undefined ? (data.icon || null) : undefined,
      color: data.color !== undefined ? (data.color || null) : undefined,
      cardType: data.cardType !== undefined ? data.cardType || null : undefined,
      expirationDate: data.expirationDate ?? undefined,
      holderUserId: holderUpdate,
      startingBalance: data.startingBalance !== undefined ? (data.startingBalance != null ? Number(data.startingBalance) : null) : undefined,
      ...anchor,
      transferKind: data.transferKind !== undefined ? (data.transferKind || null) : undefined,
      includeInNetWorth: data.includeInNetWorth !== undefined ? !!data.includeInNetWorth : undefined,
      netWorthExcluded: data.includeInNetWorth !== undefined ? !data.includeInNetWorth : undefined,
      overdraftLimit:
        data.overdraftLimit !== undefined
          ? parseOverdraftLimit(data.overdraftLimit)
          : // A card saved with an overdraft from before keeps counting in the forecast, so it
            // follows the credit limit that replaced its field.
            data.creditLimit !== undefined
            ? sql`CASE WHEN ${banks.overdraftLimit} > 0 THEN ${parseOverdraftLimit(data.creditLimit)} ELSE ${banks.overdraftLimit} END`
            : undefined,
      creditLimit: data.creditLimit !== undefined ? parseOverdraftLimit(data.creditLimit) : undefined,
      statementDay: data.statementDay !== undefined ? parseMonthDay(data.statementDay) : undefined,
      paymentDueDay: data.paymentDueDay !== undefined ? parseMonthDay(data.paymentDueDay) : undefined,
      matchNames: data.matchNames !== undefined ? serializeMatchNames(data.matchNames) : undefined,
    })
    .where(eq(banks.id, id))
    .returning();
  revalidatePath("/", "layout");
  return NextResponse.json(row);
}

export async function DELETE(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;

  const body = await req.json();
  await db.delete(banks).where(eq(banks.id, body.id));
  revalidatePath("/", "layout");
  return NextResponse.json({ ok: true });
}
