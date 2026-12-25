import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { banks, monthClosures, statementFiles, transactions, users } from "@/db/schema";
import { normalizeAccountNumber } from "@/lib/internal-transfers";
import { and, asc, eq, gte, lte, ne, or, sql } from "drizzle-orm";
import { requireAuth } from "@/lib/auth";
import { serializeMatchNames } from "@/lib/account-names";
import { balanceAnchor } from "@/lib/account-balances";
import { todayStr } from "@/lib/date-range";
import { isMonthClosedError, MONTH_CLOSED } from "@/lib/month-closed";

function accountMatches(
  column: typeof transactions.account | typeof transactions.counterAccount | typeof statementFiles.account,
  raw: string,
  normalized: string | null,
) {
  if (!normalized) return eq(column, raw);
  return or(eq(column, raw), sql`upper(replace(coalesce(${column}, ''), ' ', '')) = ${normalized}`);
}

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
  try {
    return await handlePatch(req);
  } catch (error) {
    if (isMonthClosedError(error)) {
      return NextResponse.json(
        {
          error: MONTH_CLOSED,
          message: "Cannot rename account number while it has movements in a closed month. Reopen the closed month first.",
        },
        { status: 409 },
      );
    }
    throw error;
  }
}

async function handlePatch(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;

  const body = await req.json();
  const { id, ...data } = body;
  const bankId = Number(id);
  if (!Number.isInteger(bankId) || bankId <= 0) {
    return NextResponse.json({ error: "Invalid id." }, { status: 400 });
  }
  let holderUpdate: number | null | undefined;
  if (data.holderUserId !== undefined) {
    const holder = await parseHolderUserId(data.holderUserId);
    if (!holder.ok) return NextResponse.json({ error: "invalid_holder" }, { status: 400 });
    holderUpdate = holder.value;
  }
  let nextAccountNumber: string | undefined;
  if (data.accountNumber !== undefined) {
    const normalized = normalizeAccountNumber(typeof data.accountNumber === "string" ? data.accountNumber : null);
    if (!normalized) {
      return NextResponse.json(
        { error: "invalid_account_number", message: "Account number cannot be empty." },
        { status: 400 },
      );
    }
    nextAccountNumber = normalized;
  }

  const result = db.transaction((tx) => {
    const [before] = tx.select().from(banks).where(eq(banks.id, bankId)).all();
    if (!before) return { status: 404 as const, body: { error: "Account not found." } };

    if (nextAccountNumber !== undefined) {
      const [taken] = tx
        .select({ id: banks.id })
        .from(banks)
        .where(and(ne(banks.id, bankId), sql`upper(replace(coalesce(${banks.accountNumber}, ''), ' ', '')) = ${nextAccountNumber}`))
        .limit(1)
        .all();
      if (taken) {
        return {
          status: 409 as const,
          body: { error: "account_number_taken", message: "Another account already uses this account number." },
        };
      }
    }

    const isRenaming = nextAccountNumber !== undefined && before.accountNumber != null && before.accountNumber !== nextAccountNumber;
    if (isRenaming) {
      const oldRaw = before.accountNumber!;
      const oldNormalized = normalizeAccountNumber(oldRaw);
      const blockedMonths = tx
        .selectDistinct({ month: monthClosures.month })
        .from(transactions)
        .innerJoin(
          monthClosures,
          and(lte(monthClosures.periodFrom, transactions.date), gte(monthClosures.periodTo, transactions.date)),
        )
        .where(accountMatches(transactions.account, oldRaw, oldNormalized))
        .orderBy(asc(monthClosures.month))
        .all()
        .map((r) => r.month);
      if (blockedMonths.length > 0) {
        return {
          status: 409 as const,
          body: {
            error: MONTH_CLOSED,
            months: blockedMonths,
            message: `Cannot rename account number while it has movements in closed month(s): ${blockedMonths.join(", ")}. Reopen the closed month(s) first.`,
          },
        };
      }
    }

    // A balance stated for the first time without a date was read today.
    const date =
      data.startingDate !== undefined
        ? data.startingDate
        : data.startingBalance != null && before.startingBalance == null
          ? todayStr()
          : undefined;
    const anchor =
      date === undefined
        ? {}
        : date
          ? {
              startingDate: date,
              startingIncludesDay: data.startingIncludesDay ?? true,
              startingAfterId: Number(
                tx.select({ last: sql<number>`COALESCE(MAX(${transactions.id}), 0)` }).from(transactions).all()[0]?.last ?? 0,
              ),
            }
          : { startingDate: null, startingIncludesDay: null, startingAfterId: null };

    const [row] = tx
      .update(banks)
      .set({
        accountNumber: nextAccountNumber,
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
      .where(eq(banks.id, bankId))
      .returning()
      .all();

    if (isRenaming) {
      const oldRaw = before.accountNumber!;
      const oldNormalized = normalizeAccountNumber(oldRaw);
      // Update rows in place so month-close triggers enforce the lock and row ids stay intact.
      tx.update(transactions)
        .set({ account: nextAccountNumber })
        .where(accountMatches(transactions.account, oldRaw, oldNormalized))
        .run();
      tx.update(transactions)
        .set({ counterAccount: nextAccountNumber })
        .where(accountMatches(transactions.counterAccount, oldRaw, oldNormalized))
        .run();
      tx.update(statementFiles)
        .set({ account: nextAccountNumber })
        .where(accountMatches(statementFiles.account, oldRaw, oldNormalized))
        .run();
    }

    return { status: 200 as const, body: row };
  });

  if (result.status !== 200) {
    return NextResponse.json(result.body, { status: result.status });
  }
  revalidatePath("/", "layout");
  return NextResponse.json(result.body);
}

export async function DELETE(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;

  const body = await req.json();
  await db.delete(banks).where(eq(banks.id, body.id));
  revalidatePath("/", "layout");
  return NextResponse.json({ ok: true });
}
