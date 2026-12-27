// Half of a move between the household's own accounts whose other leg never came. The
// shared reading lives here so Settings › Data health and Cierre de mes agree on what
// counts as an unpaired own-money leg (docs/money-semantics.md).
import { and, desc, eq, gte, inArray, lte } from "drizzle-orm";
import { db } from "@/db";
import { banks, transactions } from "@/db/schema";
import { shiftDate, todayStr } from "@/lib/date-range";
import { isInternalTransferExpr } from "@/lib/internal-transfers";
import { ownMoneyKind } from "@/lib/own-money";
import { PAIR_WINDOW_DAYS } from "@/lib/transfer-pairs";
import { isPersonalLoanTransferType } from "@/lib/transfer-types";

export interface ImportedOwnCandidate {
  id: number;
  date: string;
  direction: string;
  amount: number;
  correctedAmount: number | null;
  description: string;
  rawDescription: string | null;
  customName: string | null;
  account: string | null;
  counterAccount: string | null;
  bankName: string | null;
  pairId: number | null;
  transferType?: string | null;
  manuallyCategorized: boolean;
  isInternalTransfer: number | boolean;
}

/** Imported, undecided own-money candidates in [from, to] (all time when `to` is omitted). */
export async function loadImportedOwnCandidates(range: { from: string; to?: string }): Promise<ImportedOwnCandidate[]> {
  const rows = await db
    .select({
      id: transactions.id,
      date: transactions.date,
      direction: transactions.direction,
      amount: transactions.amount,
      correctedAmount: transactions.correctedAmount,
      description: transactions.description,
      rawDescription: transactions.rawDescription,
      customName: transactions.customName,
      account: transactions.account,
      counterAccount: transactions.counterAccount,
      bankName: banks.displayName,
      pairId: transactions.transferPairId,
      transferType: transactions.transferType,
      manuallyCategorized: transactions.manuallyCategorized,
      isInternalTransfer: isInternalTransferExpr,
    })
    .from(transactions)
    .leftJoin(banks, eq(transactions.account, banks.accountNumber))
    .where(
      and(
        inArray(transactions.source, ["csv_import", "bank"]),
        eq(transactions.notTransfer, false),
        eq(transactions.excludeFromReports, false),
        eq(transactions.isReimbursement, false),
        gte(transactions.date, range.from),
        range.to ? lte(transactions.date, range.to) : undefined,
      ),
    )
    .orderBy(desc(transactions.date), desc(transactions.id));
  return rows as ImportedOwnCandidate[];
}

/** Attaches what each candidate reads as, by the bank's own words. */
export function withOwnMoneyKind<T extends ImportedOwnCandidate>(rows: readonly T[], household: Parameters<typeof ownMoneyKind>[1]) {
  return rows.flatMap((row) => {
    const kind = ownMoneyKind(row, household);
    return kind ? [{ ...row, kind }] : [];
  });
}

/**
 * The unpaired legs of a move between own accounts: an imported row read as own money,
 * without a pair, not a lender's or personal loan's move, and old enough that the other leg is no longer
 * expected to arrive in the automatic pairing window.
 */
export function isUnpairedOwnMoney(
  row: { isInternalTransfer: number | boolean; pairId: number | null; kind: string; transferType?: string | null; date: string },
  today: string = todayStr(),
): boolean {
  return (
    Boolean(row.isInternalTransfer) &&
    row.pairId == null &&
    row.kind !== "loan_received" &&
    !isPersonalLoanTransferType(row.transferType) &&
    row.date < shiftDate(today, -PAIR_WINDOW_DAYS)
  );
}
