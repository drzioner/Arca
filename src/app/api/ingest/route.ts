import { NextRequest, NextResponse } from "next/server";
import { suggestCardCategories } from "@/lib/card-category-ai";
import { revalidatePath } from "next/cache";
import { timingSafeEqual } from "node:crypto";
import { db } from "@/db";
import { banks } from "@/db/schema";
import { getDefaultCurrency } from "@/lib/app-settings";
import { importParsedRows } from "@/lib/import-rows";
import { normalizeAccountNumber } from "@/lib/internal-transfers";
import { ledgerBalance, parseMatchNames } from "@/lib/account-names";
import { recordReportedBalance } from "@/lib/reported-balances";
import { isValidISODate } from "@/lib/date-valid";
import { isMonthClosedError } from "@/lib/month-closed";
import { convertUsdToCop, getUsdCopTrm } from "@/lib/fx-trm";
import { scheduleNotificationChecks } from "@/lib/notifications";
import type { ParsedRow } from "@/lib/bank-parsers";

/**
 * Record one bank alert as a transaction, for a local service (e.g. a forwarder of the
 * bank's push notifications):
 *   curl -X POST -H "Authorization: Bearer $INGEST_TOKEN" https://<centje>/api/ingest \
 *     -H "Content-Type: application/json" \
 *     -d '{"account":"…","occurredAt":"2026-12-21T14:30","amount":19900,"currency":"COP",
 *          "direction":"expense","merchant":"Éxito","fingerprint":"<64 hex>","balance":850000}'
 * `incomeType` is optional and today only takes "salary", on money in: the row is then
 * filed under the household's Salary category (unless a rule already gives it another
 * category), so it counts as income and follows the funds-month rule like a payroll.
 * `balance` is optional: what the bank says the account holds after the movement (for a
 * credit card, what is owed). It is only compared with Arca's own figure, and only an alert
 * that records a movement gives one.
 * Public in the proxy (no session cookie), like /api/bank/cron: it only works when the
 * INGEST_TOKEN environment variable is set (at least 32 characters) and the request
 * carries it. The row is written through importParsedRows (source "bank"), so
 * categorisation, merchant profiles and recurring matching apply, and the fingerprint —
 * stored as the import hash — dedups an alert sent twice. An alert about money a statement
 * (or a bill marked paid by hand) already recorded answers "duplicate" too. The account must already exist
 * (matched by account number, display name or match name): an unknown account is
 * rejected, never created. Nothing about the request (amounts, merchants, tokens) is
 * ever logged.
 */
export async function POST(req: NextRequest) {
  const token = process.env.INGEST_TOKEN?.trim();
  const given = Buffer.from(req.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim() ?? "");
  if (
    !token ||
    token.length < 32 ||
    given.length !== Buffer.byteLength(token) ||
    !timingSafeEqual(given, Buffer.from(token))
  ) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // An alert is a few hundred bytes; anything bigger is refused before it is read.
  const MAX_BODY_BYTES = 10_000;
  const tooLarge = () => NextResponse.json({ error: "Payload too large" }, { status: 413 });
  const contentLength = Number(req.headers.get("content-length") ?? 0);
  if (contentLength > MAX_BODY_BYTES) return tooLarge();
  const text = await req.text();
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) return tooLarge();

  const rejected = (reason: string) => NextResponse.json({ status: "rejected", reason }, { status: 422 });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return rejected("invalid_body");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) return rejected("invalid_body");
  const b = body as Record<string, unknown>;

  const OCCURRED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
  const FINGERPRINT = /^[0-9a-f]{64}$/i;
  if (typeof b.account !== "string" || !b.account.trim()) return rejected("invalid_account");
  if (typeof b.occurredAt !== "string" || !OCCURRED_AT.test(b.occurredAt) || !isValidISODate(b.occurredAt.slice(0, 10))) {
    return rejected("invalid_occurred_at");
  }
  if (typeof b.amount !== "number" || !Number.isFinite(b.amount) || b.amount <= 0) return rejected("invalid_amount");
  if (typeof b.direction !== "string" || (b.direction !== "expense" && b.direction !== "income")) {
    return rejected("invalid_direction");
  }
  // incomeType is optional and only means one thing today: "salary", only on money in,
  // so the row is filed under the household's Salary category (unless a rule says
  // otherwise) and counts as income — which is what the funds-month rule follows.
  if (b.incomeType !== undefined && (typeof b.incomeType !== "string" || b.incomeType !== "salary" || b.direction !== "income")) {
    return rejected("invalid_income_type");
  }
  if (typeof b.merchant !== "string" || !b.merchant.trim()) return rejected("invalid_merchant");
  if (typeof b.fingerprint !== "string" || !FINGERPRINT.test(b.fingerprint)) return rejected("invalid_fingerprint");
  // Every digit of a transfer's destination: only compared with the own accounts, never stored.
  if (b.destination !== undefined && (typeof b.destination !== "string" || !/^\d{4,20}$/.test(b.destination))) return rejected("invalid_destination");
  if (typeof b.currency !== "string") return rejected("invalid_currency");
  if (b.balance !== undefined && (typeof b.balance !== "number" || !Number.isFinite(b.balance))) return rejected("invalid_balance");

  // The app is single-currency. One foreign pair is accepted: a USD alert into a COP
  // household, converted at the official TRM for the alert's date (lib/fx-trm.ts) and
  // stored with its original amount and rate. If the rate cannot be obtained the alert
  // is rejected retryable (503 fx_rate_unavailable) so the forwarder keeps it pending
  // instead of guessing a conversion. Every other currency still mismatches.
  const householdCurrency = await getDefaultCurrency();
  let fx: { originalAmount: number; originalCurrency: string; fxRate: number; fxRateDate: string } | null = null;
  let amountCop = b.amount as number;
  if (b.currency !== householdCurrency) {
    if (householdCurrency !== "COP" || b.currency !== "USD") return rejected("currency_mismatch");
    const alertDate = (b.occurredAt as string).slice(0, 10);
    const trm = await getUsdCopTrm(alertDate);
    if (!trm) {
      return NextResponse.json({ status: "rejected", reason: "fx_rate_unavailable" }, { status: 503 });
    }
    amountCop = convertUsdToCop(b.amount as number, trm.rate);
    fx = {
      originalAmount: b.amount as number,
      originalCurrency: "USD",
      fxRate: trm.rate,
      fxRateDate: alertDate,
    };
  }

  // File the row under the account it names — matched the way transactions are filed:
  // by account number (whitespace/case-insensitive), or by the account's display name or
  // one of its match names. Nothing else: importParsedRows would happily turn an
  // unknown string into a new account, so one is rejected instead.
  const compact = (value: string) => value.toLowerCase().replace(/\s+/g, "");
  const accountInput = b.account.trim();
  const accountNumber = normalizeAccountNumber(accountInput);
  const nameKey = compact(accountInput);
  const match = (await db.select().from(banks)).find(
    (bank) =>
      (bank.accountNumber && normalizeAccountNumber(bank.accountNumber) === accountNumber) ||
      (bank.displayName && compact(bank.displayName) === nameKey) ||
      parseMatchNames(bank.matchNames).some((name) => compact(name) === nameKey),
  );
  // A custom bank without a number has nothing to file under without creating a phantom
  // account, so it counts as unknown too.
  const filedUnder = match ? normalizeAccountNumber(match.accountNumber) : null;
  if (!filedUnder) return rejected("unknown_account");

  const merchant = b.merchant.trim();
  const row: ParsedRow = {
    date: (b.occurredAt as string).slice(0, 10),
    occurredAt: b.occurredAt as string,
    name: merchant,
    account: filedUnder,
    counterAccount: "",
    code: "",
    direction: b.direction as ParsedRow["direction"],
    amount: amountCop,
    type: "",
    description: merchant,
    hash: (b.fingerprint as string).toLowerCase(),
    salaryAlert: b.incomeType === "salary",
    destination: b.destination,
    ...(fx ?? {}),
  };
  let result;
  try {
    result = await importParsedRows([row], { source: "bank", alert: true });
  } catch (error) {
    if (isMonthClosedError(error)) {
      return NextResponse.json({ status: "rejected", reason: "month_closed" }, { status: 409 });
    }
    throw error;
  }
  // A closed month is a distinct rejection (not a duplicate and not an invalid alert):
  // the forwarder keeps the alert pending instead of losing it.
  if (result.locked > 0) return NextResponse.json({ status: "rejected", reason: "month_closed" }, { status: 409 });
  if (result.imported > 0) {
    if (typeof b.balance === "number") await recordReportedBalance(match!.id, row.date, ledgerBalance(b.balance, match!.cardType), b.occurredAt as string);
    revalidatePath("/", "layout");
    scheduleNotificationChecks();
    // A suggestion for the category, ready when the row is reviewed; nobody waits for it.
    void suggestCardCategories();
    return NextResponse.json({ status: "created" });
  }
  if (result.skipped > 0) return NextResponse.json({ status: "duplicate" });
  // Unreachable: the one row was validated above, so the date-drop inside the import
  // (which would leave both counts at zero) cannot fire.
  return rejected("invalid_occurred_at");
}
