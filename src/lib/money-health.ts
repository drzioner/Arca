import type Database from "better-sqlite3";
import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { db } from "@/db";
import { banks, debts, transactions, vermogenAccounts } from "@/db/schema";
import { hasNoBalance } from "@/lib/account-names";
import { untiedCardDebts } from "@/lib/card-debts";
import { getReportedBalances, type ComparedBalance } from "@/lib/reported-balances";
import { getFinancialMonthConfig } from "@/lib/app-settings";
import { currentFinancialMonth, offsetFinancialMonth, shiftDate, todayStr } from "@/lib/date-range";
import { resolveDisplayName } from "@/lib/friendly-names";
import { loadHousehold } from "@/lib/household";
import { isInternalTransferExpr } from "@/lib/internal-transfers";
import { getNeedsReviewTransactions } from "@/lib/needs-review";
import { ownMoneyKind } from "@/lib/own-money";
import { getUnrecordedBills, type UnrecordedBill } from "@/lib/record-bill-payment";
import { PAIR_WINDOW_DAYS } from "@/lib/transfer-pairs";

// Settings › Data health: the money the figures can't be sure about right now. Read when
// the panel opens; nothing here changes a row.

/** How far back a missing leg or a misfiled movement is still worth a look. */
const LOOK_BACK_DAYS = 120;
/** Rows listed per finding; the count is always the whole of it. */
const LISTED = 8;

export interface MoneyHealthRow {
  id: number;
  date: string;
  name: string;
  direction: string;
  amount: number;
  account: string | null;
}

export interface MoneyFinding {
  count: number;
  rows: MoneyHealthRow[];
}

export interface MoneyHealth {
  /** Movements nobody said the meaning of (Needs review). */
  unresolved: MoneyFinding;
  /** Half of a move between two of the household's accounts, the other half never came. */
  unpaired: MoneyFinding;
  /** Read like own money, but counted as income or spending. */
  misfiled: MoneyFinding;
  /** Bills marked paid with no movement, this financial month and the one before. */
  unrecordedBills: UnrecordedBill[];
  /** Accounts nobody set a balance on: their figures are only movements added up. */
  noBalance: { key: string; name: string }[];
  /** Accounts where the bank's latest figure is not Arca's. */
  differences: ComparedBalance[];
  /** Debts that read like a card's and may be counted again beside the card's account. */
  untiedCardDebts: { id: number; name: string }[];
}

type Row = { id: number; date: string; description: string; customName: string | null; direction: string; amount: number; correctedAmount: number | null; bankName: string | null };

function finding(rows: Row[]): MoneyFinding {
  return {
    count: rows.length,
    rows: rows.slice(0, LISTED).map((r) => ({
      id: r.id,
      date: r.date,
      name: resolveDisplayName(r),
      direction: r.direction,
      amount: Math.abs(r.correctedAmount ?? r.amount),
      account: r.bankName,
    })),
  };
}

export async function getMoneyHealth(): Promise<MoneyHealth> {
  const today = todayStr();
  const month = currentFinancialMonth(await getFinancialMonthConfig());
  const [waiting, imported, thisMonth, lastMonth, accounts, assets, debtRows, compared] = await Promise.all([
    getNeedsReviewTransactions(),
    db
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
          gte(transactions.date, shiftDate(today, -LOOK_BACK_DAYS)),
        ),
      )
      .orderBy(desc(transactions.date), desc(transactions.id)),
    getUnrecordedBills(month),
    getUnrecordedBills(offsetFinancialMonth(month, -1)),
    db.select().from(banks).orderBy(banks.displayName),
    db.select().from(vermogenAccounts).where(eq(vermogenAccounts.active, true)).orderBy(vermogenAccounts.name),
    db.select().from(debts).orderBy(debts.name),
    getReportedBalances(),
  ]);

  const household = loadHousehold((db as unknown as { $client: Database.Database }).$client);
  const own = imported.flatMap((r) => {
    const kind = ownMoneyKind(r, household);
    return kind ? [{ ...r, kind }] : [];
  });
  return {
    unresolved: finding(waiting),
    // A lender's payout has no other leg here, and a leg this recent may still get its own.
    unpaired: finding(own.filter((r) => r.isInternalTransfer && r.pairId == null && r.kind !== "loan_received" && r.date < shiftDate(today, -PAIR_WINDOW_DAYS))),
    misfiled: finding(own.filter((r) => !r.isInternalTransfer && !r.manuallyCategorized)),
    unrecordedBills: [...thisMonth, ...lastMonth],
    noBalance: [
      ...accounts.filter((a) => a.startingBalance == null).map((a) => ({ key: `bank-${a.id}`, name: a.displayName ?? a.accountNumber ?? "" })),
      ...assets.filter(hasNoBalance).map((a) => ({ key: `asset-${a.id}`, name: a.name })),
    ],
    differences: compared.filter((c) => c.difference !== 0),
    untiedCardDebts: untiedCardDebts(accounts, debtRows).map((d) => ({ id: d.id, name: d.name })),
  };
}
