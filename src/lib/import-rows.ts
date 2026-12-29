import { autoTagDebtPayments } from "@/lib/debt-auto-tag";
import { autoTagSpendFor } from "@/lib/spend-tags";
import { db } from "@/db";
import { transactions, categories, categoryRules, banks, vermogenAccounts, transactionSplits, monthClosures, type Bank } from "@/db/schema";
import { matchRules, applyAllRules } from "@/lib/apply-rules";
import { detectRecurringSuggestions } from "@/lib/recurring-suggestions";
import { loadRecurringMatchers, matchRecurringItem } from "@/lib/recurring-match";
import { isHandKeptTransferTarget, isOwnAccountTransfer, normalizeAccountNumber, pairNewTransfers } from "@/lib/internal-transfers";
import { loadHousehold, ownMoneyPatch } from "@/lib/household";
import { deniesOwnMoney, isThirdPersonTransfer, ownMoneyKind, ownAccountByDestination } from "@/lib/own-money";
import { isPendingOwnMoneyRow } from "@/lib/nequi-statement";
import { loadNequiHolderNames } from "@/lib/transfer-pairs";
import { knownIncomeCategoryId } from "@/lib/known-income";
import { claimRecorded } from "@/lib/recorded-alerts";
import { afterStored, claimsProvisional, type AlertRow } from "@/lib/provisional-charges";
import { markJointPaybacks } from "@/lib/joint-accounts";
import { linkArrivedIncome } from "@/lib/arrived-income";
import { BANK_CARD_FOR_HAND_KEPT } from "@/lib/account-names";
import type Database from "better-sqlite3";
import { assignMissingMerchants, getOrCreateMerchantId } from "@/lib/merchants";
import { deriveMerchantName } from "@/lib/merchant-name";
import { and, isNotNull, isNull, sql, eq, inArray } from "drizzle-orm";
import type { ParsedRow } from "@/lib/bank-parsers";
import { isValidISODate } from "@/lib/date-valid";
import { recalculateFundsMonths } from "@/lib/funding-month";
import { withImportLock } from "@/lib/import-lock";
import { isCounterpartLocked, linkManualTransferCounterpart, mergeManualCounterpart } from "@/lib/manual-transfer-counterpart";
import { isMonthClosedError } from "@/lib/month-closed";

export interface ImportResult {
  imported: number;
  skipped: number;
  autoCategorised: number;
  /** Rows dropped because their date wasn't a real YYYY-MM-DD. Normally 0 — the mapping
   *  dialog rejects such files up front — but the built-in bank parsers pass unmatched
   *  date cells straight through, so this is the last line of defence. */
  invalidDates: number;
  /** Rows skipped because their date is in a closed month: never a failed batch. */
  locked: number;
  total: number;
  newAccounts: Bank[];
  /** The transactions this import inserted — for the change log, not for the client. */
  insertedIds: number[];
}

export interface ImportOptions {
  /** transactions.source for the new rows: "csv_import" (default) or "bank" for a bank sync. */
  source?: "csv_import" | "bank";
  /** Bank alerts (POST /api/ingest): money a statement or a bill marked paid already
   *  recorded is the same money, so the alert adds no second row (recorded-alerts.ts). */
  alert?: boolean;
}

/**
 * Inserts already-parsed rows (from any bank parser, auto-detected or manually
 * mapped, or a bank sync) into the database — categorisation, dedup, recurring/brand-rule
 * matching, and new-account discovery are identical regardless of where the rows came from.
 */
export function importParsedRows(rows: ParsedRow[], options: ImportOptions = {}): Promise<ImportResult> {
  // Marked as running for the whole pass, so the bank sync waits its turn.
  return withImportLock(() => insertRows(rows, options.source ?? "csv_import", options.alert ?? false));
}

async function insertRows(rows: ParsedRow[], source: "csv_import" | "bank", alert: boolean): Promise<ImportResult> {
  // 1. Load all category rules (highest priority).
  const rules = await db.select().from(categoryRules);
  const recurringMatchers = await loadRecurringMatchers();
  const allBanks = await db.select().from(banks);
  const ownBankNumbers = new Set(allBanks.map((b) => normalizeAccountNumber(b.accountNumber)).filter((n): n is string => n != null));
  const ownBanks = allBanks.map((b) => ({ accountNumber: b.accountNumber, displayName: b.displayName, matchNames: b.matchNames }));
  const handKept = await db.select().from(vermogenAccounts).where(eq(vermogenAccounts.active, true));
  const handKeptTargets = handKept.filter((v) => isHandKeptTransferTarget(v.type));
  const household = loadHousehold((db as unknown as { $client: Database.Database }).$client);
  const holderNames = loadNequiHolderNames((db as unknown as { $client: Database.Database }).$client);

  // Build banksByAccountNumber map for matchRules
  const banksByAccountNumber = new Map(
    allBanks.filter((b) => b.accountNumber).map((b) => [b.accountNumber!, b])
  );

  // 2. Build a "memory" map: description → categoryId from previously categorised transactions.
  const learned = await db
    .select({
      id: transactions.id,
      description: transactions.description,
      rawDescription: transactions.rawDescription,
      direction: transactions.direction,
      account: transactions.account,
      categoryId: transactions.categoryId,
    })
    .from(transactions)
    .where(isNotNull(transactions.categoryId))
    .orderBy(sql`${transactions.date} desc`);
  const splitRows = await db.select({ transactionId: transactionSplits.transactionId }).from(transactionSplits);
  const splitTransactionIds = new Set(splitRows.map((row) => row.transactionId));

  // Per direction: what a transfer to somebody was for says nothing about money from them.
  // Recharges from a bank and holder-named rows never teach other rows with the same text.
  const learnedMap = new Map<string, number>();
  const learnedKey = (name: string, direction: string) => `${direction}|${name.toLowerCase()}`;
  for (const row of learned) {
    if (splitTransactionIds.has(row.id)) continue;
    if (isPendingOwnMoneyRow(row, holderNames)) continue;
    const key = learnedKey(row.description, row.direction);
    if (!learnedMap.has(key)) learnedMap.set(key, row.categoryId!);
  }

  // 3. Keyword fallback: match category names against the description.
  const cats = await db.select().from(categories);
  const catMap = new Map(cats.map((c) => [c.name.toLowerCase(), c.id]));
  // Only a real category of the row's own direction can be guessed from its name.
  const guessable = cats.filter((c) => !c.isGroup);

  // Look up the "Tikkies Inkomst" category ID for auto-assigning reimbursements
  const tikkiesInkomstId = catMap.get("tikkies inkomst") ?? null;
  // The household's Salary category, for payroll alerts (row.salaryAlert); null when
  // there is none, in which case such a row keeps whatever guess made it income.
  const salaryAlertCategoryId = cats.find((c) => !c.isGroup && c.configKey === "Salary" && c.group === "income")?.id ?? null;

  function guessCategory(name: string, rawDescription: string, amount: number, direction: string, account: string | null): number | null {
    // Priority 1: explicit rules
    const ruleMatch = matchRules(name, amount, direction, account, rules, banksByAccountNumber);
    if (ruleMatch !== null) return ruleMatch;

    // Priority 2: learned from past manual categorisations
    const learnedId = learnedMap.get(learnedKey(name, direction));
    if (learnedId !== undefined) return learnedId;

    // Priority 3: keyword match against category names
    const combined = (name + " " + rawDescription).toLowerCase();
    for (const cat of guessable) {
      if ((cat.group === "income") !== (direction === "income")) continue;
      if (combined.includes(cat.name.toLowerCase())) return cat.id;
    }

    // Priority 4: what the bank calls a payroll or savings interest
    return knownIncomeCategoryId({ direction, account, description: name, rawDescription }, household, cats);
  }

  const closedRanges = await db.select({ from: monthClosures.periodFrom, to: monthClosures.periodTo }).from(monthClosures);
  const inClosedRange = (date: string) => closedRanges.some((range) => date >= range.from && date <= range.to);

  let imported = 0;
  let skipped = 0;
  let invalidDates = 0;
  let locked = 0;
  // Ids of the rows this import inserted — the auto-categorised count is read back from
  // them after the closing rule pass, so it reports what actually stayed categorised.
  const insertedIds: number[] = [];
  // Rows whose statement parser explicitly forced no merchant (ATM withdrawals, empty QR
  // payees, pending recharges, holder-named rows): never fabricate a shop profile for them.
  const keepMerchantNullIds = new Set<number>();

  for (const row of rows) {
    // transactions.date has no CHECK constraint, and the insert below is wrapped in a
    // catch that treats every failure as "duplicate" — so an unreadable date would be
    // stored silently and then crash every screen that formats it. Drop it here instead.
    if (!isValidISODate(row.date)) {
      invalidDates++;
      continue;
    }
    // A closed month never accepts a new movement: skip the row and report it instead
    // of letting the trigger fail the whole batch.
    if (inClosedRange(row.date)) {
      skipped++;
      locked++;
      continue;
    }

    // A wallet recharge from a bank or a row named like the account holder must never
    // inherit a previous decision, match a category/recurring rule or get a merchant.
    const rowAccount = normalizeAccountNumber(row.account);
    // The own account a bank alert names as destination.
    const matchedOwnDestination = !row.counterAccount
      ? ownAccountByDestination(row.destination, rowAccount, [...ownBanks, ...handKeptTargets])
      : null;
    if (matchedOwnDestination) row.counterAccount = matchedOwnDestination;
    const pendingOwnMove = isPendingOwnMoneyRow(
      { direction: row.direction, account: rowAccount, description: row.name, rawDescription: row.description },
      holderNames,
    );

    // A matching recurring item (specific pattern + optional amount) sets both the
    // category and the recurringItemId link, taking priority over generic guessing.
    const recurringMatch = pendingOwnMove ? null : matchRecurringItem(row.name, row.amount, recurringMatchers);

    // Detect incoming Tikkies (reimbursements) — "Tikkie" in name or description + income
    // direction — plus the standing paybacks of a shared bill, flagged on their recurring
    // item. Both are money coming back to you, not income. The direction guard matters:
    // the shared bill's own outgoing charge must never be flagged.
    const isTikkie = (row.name + " " + row.description).toLowerCase().includes("tikkie");
    const isReimbursement =
      !pendingOwnMove && row.direction === "income" && (isTikkie || recurringMatch?.isReimbursement === true);
    // Own money by the bank's own words (a card payment, an advance, a top-up), known
    // before the other leg arrives. A recurring income is a salary whatever its text says.
    const leg = { direction: row.direction, account: rowAccount, counterAccount: normalizeAccountNumber(row.counterAccount), description: row.name, rawDescription: row.description };
    const knownIncome = recurringMatch?.type === "income" && row.direction === "income";
    const ownMoney = knownIncome ? null : ownMoneyKind(leg, household);
    const namesOwnAccount = isOwnAccountTransfer(
      {
        account: row.account,
        counterAccount: row.counterAccount,
        name: row.name,
        description: row.description,
      },
      ownBanks,
      handKeptTargets,
    );
    // "TRANSFERENCIA A NEQUI <somebody>" names the wallet's bank, not the own wallet; and a
    // salary the owner set up stays one when it names the bank it comes from.
    const salary = knownIncome && !row.counterAccount;
    const isInternalTransfer = ownMoney != null || (namesOwnAccount && !salary && !deniesOwnMoney(leg, household));
    const notTransfer = namesOwnAccount && !isInternalTransfer && (salary || isThirdPersonTransfer(leg, household));

    let categoryId = pendingOwnMove
      ? null
      : (recurringMatch?.categoryId
          ?? guessCategory(row.name, row.description, row.amount, row.direction, rowAccount));
    if (isInternalTransfer) categoryId = null;
    // Force "Tikkies Inkomst" for auto-detected reimbursements if available — but not when
    // a recurring item matched, since its own category is the more deliberate choice.
    if (isReimbursement && tikkiesInkomstId && recurringMatch?.categoryId == null) categoryId = tikkiesInkomstId;
    // A payroll alert (incomeType "salary") is filed under the household's Salary category
    // unless a rule of the household (a category rule or a recurring income item) already
    // gives it another one — counting as income is the point, and the funds-month rule
    // follows the category. Learned and keyword guesses never outrank it.
    if (row.salaryAlert && !pendingOwnMove && !isInternalTransfer && !isReimbursement && recurringMatch?.categoryId == null) {
      const ruled = matchRules(row.name, row.amount, row.direction, rowAccount, rules, banksByAccountNumber);
      if (ruled == null) categoryId = salaryAlertCategoryId ?? categoryId;
    }

    // Merchant profile for this row. Internal transfers are between your own accounts,
    // so they never get one — the counterparty there is you, not a shop. Statement
    // formats that already extracted a clean recipient name (e.g. Nequi) pass it directly.
    const merchantName = isInternalTransfer || pendingOwnMove
      ? null
      : row.merchantName !== undefined
        ? row.merchantName
        : deriveMerchantName({ description: row.name, rawDescription: row.description });
    const merchantId = merchantName ? await getOrCreateMerchantId(merchantName) : null;

    if (alert && (await claimRecorded(row, leg.account, { recurringItemId: recurringMatch?.id ?? null, ownMoney: isInternalTransfer }))) {
      skipped++;
      continue;
    }

    const reported: AlertRow = {
      date: row.date,
      occurredAt: row.occurredAt ?? null,
      account: leg.account,
      counterAccount: normalizeAccountNumber(row.counterAccount),
      direction: row.direction,
      amount: row.amount,
      description: row.name,
      hash: row.hash,
    };
    if (alert && (await claimsProvisional(reported))) {
      skipped++;
      continue;
    }

    if (await isCounterpartLocked({ date: row.date, direction: row.direction, amount: row.amount, account: normalizeAccountNumber(row.account) })) {
      skipped++;
      locked++;
      continue;
    }

    try {
      const [inserted] = await db.insert(transactions).values({
        date: row.date,
        direction: row.direction,
        type: row.direction === "income" ? "inkomen" : "variabel",
        amount: row.amount,
        description: row.name,
        rawDescription: row.description,
        categoryId,
        merchantId,
        recurringItemId: isInternalTransfer ? null : (recurringMatch?.id ?? null),
        isReimbursement,
        source,
        importHash: row.hash,
        account: normalizeAccountNumber(row.account),
        counterAccount: normalizeAccountNumber(row.counterAccount),
        // Verbatim from the bank when the file had a balance column; null otherwise.
        reportedBalance: row.reportedBalance ?? null,
        // Foreign-currency alert conversion (USD into COP at the TRM); null otherwise.
        originalAmount: row.originalAmount ?? null,
        originalCurrency: row.originalCurrency ?? null,
        fxRate: row.fxRate ?? null,
        fxRateDate: row.fxRateDate ?? null,
        // Optional timestamp (YYYY-MM-DDTHH:MM) from bank alerts / phone notifications.
        occurredAt: row.occurredAt ?? null,
        notTransfer,
        ...(ownMoney ? ownMoneyPatch(ownMoney) : {}),
      }).returning({ id: transactions.id });
      imported++;
      insertedIds.push(inserted.id);
      await afterStored(reported, inserted.id, alert);
      if (row.merchantName === null || pendingOwnMove) keepMerchantNullIds.add(inserted.id);
      // The real leg of a transfer whose other side was picked by hand replaces the
      // generated counterpart and pairs with the original, so the money counts once.
      const merged = await mergeManualCounterpart({
        id: inserted.id,
        date: row.date,
        direction: row.direction,
        amount: row.amount,
        account: normalizeAccountNumber(row.account),
      });
      // A bank alert pointing at an own bank account creates or pairs its destination leg
      // right away so both balances move until the destination's own alert/statement arrives.
      const destNumber = normalizeAccountNumber(matchedOwnDestination);
      if (alert && !merged && destNumber && ownBankNumbers.has(destNumber)) {
        try {
          const linked = await linkManualTransferCounterpart({ transactionId: inserted.id, account: destNumber });
          if (linked.error) console.warn(`alert counterpart skipped: ${linked.error}`);
        } catch (linkError) {
          console.warn(`alert counterpart failed: ${linkError instanceof Error ? linkError.message : "unknown_error"}`);
        }
      }
    } catch (error) {
      if (isMonthClosedError(error)) {
        skipped++;
        locked++;
        continue;
      }
      // Transaction already exists — backfill bank metadata for existing pre-feature imports.
      const account = normalizeAccountNumber(row.account);
      const counterAccount = normalizeAccountNumber(row.counterAccount);
      try {
        if (account || counterAccount) {
          const patch: { account?: string; counterAccount?: string } = {};
          if (account) patch.account = account;
          if (counterAccount) patch.counterAccount = counterAccount;
          await db
            .update(transactions)
            .set(patch)
            .where(eq(transactions.importHash, row.hash));
        }
        // Same idea for the bank-reported balance: a row imported before the balance
        // column was mapped can still learn it from a re-import. Guarded by IS NULL so a
        // balance already on record is never overwritten — it's the bank's number, and
        // the first import of it wins.
        if (row.reportedBalance != null) {
          await db
            .update(transactions)
            .set({ reportedBalance: row.reportedBalance })
            .where(and(eq(transactions.importHash, row.hash), isNull(transactions.reportedBalance)));
        }
      } catch (patchError) {
        // A duplicate in a closed month can still skip quietly; the batch must go on.
        if (!isMonthClosedError(patchError)) throw patchError;
      }
      skipped++;
    }
  }

  await autoTagDebtPayments(insertedIds);

  // Auto-upsert discovered bank account numbers (never overwrite user-set metadata).
  // Accounts not already present before this import are reported back so the client
  // can prompt for a starting saldo/date on them.
  const existingAccountNumbers = new Set(allBanks.map((b) => b.accountNumber).filter(Boolean));
  const distinctAccounts = [...new Set(rows.map((r) => normalizeAccountNumber(r.account)).filter(Boolean))] as string[];
  const newAccountNumbers: string[] = [];
  for (const acct of distinctAccounts) {
    // An account kept by hand with this number is now imported: it becomes this bank
    // account (name, look, type, other names) instead of a second copy of it.
    const kept = existingAccountNumbers.has(acct) ? undefined : handKept.find((v) => normalizeAccountNumber(v.accountNumber) === acct);
    const card = kept ? BANK_CARD_FOR_HAND_KEPT[kept.type] : undefined;
    await db
      .insert(banks)
      .values(
        kept
          ? {
              accountNumber: acct,
              displayName: kept.name,
              icon: kept.icon,
              color: kept.color,
              cardType: card?.cardType ?? "debitcard",
              transferKind: card?.transferKind ?? null,
              includeInNetWorth: kept.includeInNetWorth,
              netWorthExcluded: !kept.includeInNetWorth,
              matchNames: kept.matchNames,
            }
          : { accountNumber: acct },
      )
      .onConflictDoNothing();
    if (kept) await db.update(vermogenAccounts).set({ active: false, accountNumber: null }).where(eq(vermogenAccounts.id, kept.id));
    if (!existingAccountNumbers.has(acct)) newAccountNumbers.push(acct);
  }
  const newAccounts = newAccountNumbers.length > 0
    ? await db.select().from(banks).where(inArray(banks.accountNumber, newAccountNumbers))
    : [];

  // Safety net for rows that slipped through without a merchant (e.g. duplicates whose
  // bank metadata was backfilled above). No-op when everything already has one.
  await assignMissingMerchants();
  if (keepMerchantNullIds.size > 0) {
    const idsToClear = [...keepMerchantNullIds];
    for (let i = 0; i < idsToClear.length; i += 500) {
      await db.update(transactions).set({ merchantId: null }).where(inArray(transactions.id, idsToClear.slice(i, i + 500)));
    }
  }

  // Moves between two imported accounts (a top-up and the card payment that paid for it)
  // are only visible once both legs are in.
  pairNewTransfers();
  // Money back from a joint account kept by hand is not income.
  markJointPaybacks((db as unknown as { $client: Database.Database }).$client, insertedIds);
  // A salary set up without a pattern is still recognised, when there is no doubt.
  if (insertedIds.length > 0) await linkArrivedIncome(insertedIds[0]);

  // Now that the new rows are in, link every transaction to its matching recurring item,
  // then look for new regular payments among the counterparties this import touched
  // (stored as suggestions for the user to accept). A CSV import and a bank sync both
  // come through here; Settings › Data health runs the full pass.
  await applyAllRules();
  // Auto-tag "For" after rules settle so a linked recurring item's tag takes precedence
  // over the merchant's last manual tag; manual choices and clears are never overwritten.
  await autoTagSpendFor(insertedIds);
  // Every filing pass above has settled: the new rows' automatic funds months (a salary
  // in the last days of the month funds the next) are computed once, from the final
  // category and recurring link.
  await recalculateFundsMonths(insertedIds);
  await detectRecurringSuggestions(insertedIds);

  // Counted only over the rows this import inserted (duplicates never count) and only
  // after every pass above has run, so the number matches what the user will see.
  let autoCategorised = 0;
  for (let i = 0; i < insertedIds.length; i += 500) {
    const [row] = await db
      .select({ n: sql<number>`count(*)` })
      .from(transactions)
      .where(and(inArray(transactions.id, insertedIds.slice(i, i + 500)), isNotNull(transactions.categoryId)));
    autoCategorised += Number(row?.n ?? 0);
  }

  // insertedIds is for the change log (recordImport) — callers strip it from responses.
  return { imported, skipped, autoCategorised, invalidDates, locked, total: rows.length, newAccounts, insertedIds };
}
