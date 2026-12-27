import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { importParsedRows } from "@/lib/import-rows";
import { recordImport } from "@/lib/activity-log";
import { runNotificationChecks } from "@/lib/notifications";
import { mappingRequest, resolveImport } from "@/lib/import-preview";
import { importCardStatement } from "@/lib/card-statement-import";
import { importSavingsStatement } from "@/lib/savings-statement-import";
import { deserializeSavingsStatement } from "@/lib/savings-statement";
import { importStatementBatch } from "@/lib/statement-batch-import";
import { peekRawImport, peekRawSource, peekRawStatementEntry } from "@/lib/import-raw-cache";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { banks } from "@/db/schema";
import {
  extractPhoneFromMatchNames,
  normalizePhoneDigits,
  parseMatchNames,
  serializeMatchNames,
  syncPhoneInMatchNames,
} from "@/lib/account-names";
import { getCurrentUser, requireAuth } from "@/lib/auth";
import { saveRowsOriginal, saveStatementOriginalForRaw } from "@/lib/statement-originals";

/**
 * Save a low-deposit account's mobile number (and "*last4") or last four digits in
 * matchNames after a successful import, never changing accountNumber and never
 * overwriting a different existing phone or account number.
 */
async function savePhoneOrLastFour(
  bankId: number,
  phoneNumber: unknown,
  lastFour: unknown,
  statementAccountNumber?: string | null,
): Promise<void> {
  const [bank] = await db
    .select({ accountNumber: banks.accountNumber, matchNames: banks.matchNames })
    .from(banks)
    .where(eq(banks.id, bankId))
    .limit(1);
  if (!bank) return;
  const existing = parseMatchNames(bank.matchNames);
  const existingPhone = extractPhoneFromMatchNames(existing);
  const bankNum = (bank.accountNumber ?? "").replace(/\s+/g, "").trim().toUpperCase();
  const realBankDigits = bankNum && !/^CUSTOM-\d+$/.test(bankNum) ? normalizePhoneDigits(bankNum) : "";
  const statementDigits = normalizePhoneDigits(statementAccountNumber);

  const phoneDigits = typeof phoneNumber === "string" ? normalizePhoneDigits(phoneNumber) : "";
  if (phoneDigits.length >= 7) {
    if (existingPhone && existingPhone !== phoneDigits) return;
    if (realBankDigits.length >= 4 && realBankDigits !== phoneDigits) return;
    if (statementDigits.length >= 4 && statementDigits !== phoneDigits) return;
    const next = serializeMatchNames(syncPhoneInMatchNames(existing, phoneDigits));
    if (next) await db.update(banks).set({ matchNames: next }).where(eq(banks.id, bankId));
    return;
  }
  if (typeof lastFour !== "string" || !/^\d{4}$/.test(lastFour.trim())) return;
  const digits = lastFour.trim();
  if (existingPhone && !existingPhone.endsWith(digits)) return;
  if (realBankDigits.length >= 4 && !realBankDigits.endsWith(digits)) return;
  if (statementDigits.length >= 4 && !statementDigits.endsWith(digits)) return;
  if (existing.some((entry) => entry.replace(/\D/g, "").endsWith(digits))) return;
  const next = serializeMatchNames([...existing, `*${digits}`]);
  if (next) await db.update(banks).set({ matchNames: next }).where(eq(banks.id, bankId));
}

/**
 * The Import page's second step. A CSV is imported by its rawId and recognised again
 * rather than trusting anything from the client, so a profile changed in between still
 * applies. A card statement is confirmed with the account it belongs to
 * (`{ rawId, statement: { bankId } }`): everything is re-computed server-side, only the
 * movements nothing recorded claims are written — matched rows are never touched.
 * Several statements are confirmed at once with `{ statements: [{ rawId, bankId }] }`:
 * processed oldest first, one file's failure never stops the others, and every file
 * gets its own outcome in `results` (`rawId` + either the result or `error`).
 * Errors are `{ error: code }`.
 */
export async function POST(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;
  const user = await getCurrentUser();

  const body = (await req.json().catch(() => null)) as
    | { rawId?: unknown; statement?: { bankId?: unknown; lastFourDigits?: unknown; phoneNumber?: unknown }; statements?: unknown }
    | null;

  // Keep the uploaded original of a confirmed import; a storage problem never fails the
  // import that already wrote its movements.
  const saveOriginal = async (rawId: string, save: () => Promise<number | null>) => {
    try {
      await save();
    } catch (error) {
      console.error("statement original: could not be saved", { rawId, error });
    }
  };

  // ── Several statements at once ──────────────────────────────────────────────
  if (Array.isArray(body?.statements)) {
    const requests = body.statements.map((item) => {
      const entry = (item && typeof item === "object" ? item : {}) as { rawId?: unknown; bankId?: unknown };
      return {
        rawId: typeof entry.rawId === "string" ? entry.rawId : "",
        bankId: Number(entry.bankId),
      };
    });
    const bankByRawId = new Map(requests.map((request) => [request.rawId, request.bankId]));
    const outcomes = await importStatementBatch(requests);
    let anyInserted = false;
    for (const outcome of outcomes) {
      if (!outcome.ok) continue;
      await recordImport(outcome.insertedIds, { skipped: outcome.result.skipped });
      if (outcome.insertedIds.length > 0) anyInserted = true;
      const bankId = bankByRawId.get(outcome.rawId) ?? 0;
      if (bankId > 0) {
        const entry = peekRawStatementEntry(outcome.rawId);
        if (entry?.kind === "savingsStatement") {
          const savedStatement = deserializeSavingsStatement(entry.text);
          if (savedStatement?.statementFormat === "nequi") {
            // No form field in a batch: the statement's own number is the one to keep.
            await savePhoneOrLastFour(bankId, savedStatement.accountNumber, null, savedStatement.accountNumber);
          }
        }
        await saveOriginal(outcome.rawId, () =>
          saveStatementOriginalForRaw({ userId: user?.id ?? null, rawId: outcome.rawId, bankId, addedCount: outcome.result.imported }),
        );
      }
    }
    if (anyInserted) void runNotificationChecks();
    if (outcomes.some((outcome) => outcome.ok)) revalidatePath("/", "layout");
    return NextResponse.json({
      results: outcomes.map((outcome) =>
        outcome.ok
          ? { rawId: outcome.rawId, ok: true, ...outcome.result }
          : { rawId: outcome.rawId, ok: false, error: outcome.error },
      ),
    });
  }

  // ── Statement confirm (card PDF or savings XLSX) ────────────────────────────
  const bankId = Number(body?.statement?.bankId);
  if (body?.statement) {
    const entry = typeof body?.rawId === "string" ? peekRawStatementEntry(body.rawId) : null;
    if (!entry) {
      return NextResponse.json({ error: "expired" }, { status: 410 });
    }
    if (!Number.isInteger(bankId) || bankId <= 0) {
      return NextResponse.json({ error: "noAccount" }, { status: 400 });
    }
    const savedStatement = entry.kind === "savingsStatement" ? deserializeSavingsStatement(entry.text) : null;
    if (entry.kind === "savingsStatement" && !savedStatement) {
      return NextResponse.json({ error: "expired" }, { status: 410 });
    }
    const result = entry.kind === "cardStatement"
      ? await importCardStatement(entry.text, bankId)
      : await importSavingsStatement(savedStatement!, bankId);
    if (!result) {
      return NextResponse.json({ error: "parseFailed" }, { status: 422 });
    }
    if (savedStatement?.statementFormat === "nequi") {
      await savePhoneOrLastFour(bankId, body.statement.phoneNumber, body.statement.lastFourDigits, savedStatement.accountNumber);
    }
    const { insertedIds, ...response } = result;
    await recordImport(insertedIds, { skipped: response.skipped });
    await saveOriginal(body.rawId as string, () =>
      saveStatementOriginalForRaw({ userId: user?.id ?? null, rawId: body.rawId as string, bankId, addedCount: response.imported }),
    );
    // "N new transactions, M waiting for a category" (Notifications), without waiting for it.
    if (insertedIds.length > 0) void runNotificationChecks();
    // New rows move the sidebar's account balances (root layout).
    revalidatePath("/", "layout");
    return NextResponse.json(response);
  }

  // ── CSV confirm ─────────────────────────────────────────────────────────────
  const csvRawId = typeof body?.rawId === "string" ? body.rawId : null;
  const text = csvRawId ? peekRawImport(csvRawId) : null;
  if (!text || !csvRawId) {
    return NextResponse.json({ error: "expired" }, { status: 410 });
  }

  let resolved;
  try {
    resolved = await resolveImport(text);
  } catch (e) {
    return NextResponse.json({ error: "parseFailed", detail: String(e) }, { status: 422 });
  }

  if (resolved.kind === "needsMapping") {
    const request = mappingRequest(text, resolved.prefill, peekRawSource(csvRawId) ?? undefined);
    if (!request) return NextResponse.json({ error: "emptyFile" }, { status: 422 });
    return NextResponse.json(request);
  }

  const { insertedIds, ...result } = await importParsedRows(resolved.rows);
  await recordImport(insertedIds, { skipped: result.skipped });
  await saveOriginal(csvRawId, () =>
    saveRowsOriginal({ userId: user?.id ?? null, rawId: csvRawId, rows: resolved.rows, addedCount: result.imported }),
  );
  // "N new transactions, M waiting for a category" (Notifications), without waiting for it.
  if (insertedIds.length > 0) void runNotificationChecks();
  // New rows move the sidebar's account balances (root layout).
  revalidatePath("/", "layout");
  return NextResponse.json(result);
}
