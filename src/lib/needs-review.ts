import { isProvisionalExpr } from "@/lib/provisional-charges";
import { db } from "@/db";
import { transactions, categories, banks, merchants, recurringItems, spendTags } from "@/db/schema";
import { desc, eq, isNull } from "drizzle-orm";
import { isInternalTransferExpr, effectiveTransferTypeExpr } from "@/lib/internal-transfers";
import { getTransactionSplitRows } from "@/lib/transaction-split-queries";
import { groupTransactionSplits } from "@/lib/transaction-splits";

// A transaction "needs review" when it has no category. Internal transfers have no
// category by nature (they're never categorized), and split transactions carry their
// categories on the individual splits — so both are excluded from the review queue. So is
// a debt repayment in a household without the Loans category: the owner said what it is.
export async function getNeedsReviewTransactions() {
  const rows = await db
    .select({
      id: transactions.id,
      date: transactions.date,
      direction: transactions.direction,
      amount: transactions.amount,
      correctedAmount: transactions.correctedAmount,
      description: transactions.description,
      rawDescription: transactions.rawDescription,
      categoryId: transactions.categoryId,
      categoryName: categories.name,
      categoryColor: categories.color,
      categoryIcon: categories.icon,
      categoryGroup: categories.group,
      brandIcon: transactions.brandIcon,
      brandIconColor: transactions.brandIconColor,
      brandIconBgColor: transactions.brandIconBgColor,
      account: transactions.account,
      counterAccount: transactions.counterAccount,
      bankName: banks.displayName,
      bankCardType: banks.cardType,
      originalAmount: transactions.originalAmount,
      originalCurrency: transactions.originalCurrency,
      fxRate: transactions.fxRate,
      fxRateDate: transactions.fxRateDate,
      notes: transactions.notes,
      customName: transactions.customName,
      receiptUrl: transactions.receiptUrl,
      receiptPdfUrl: transactions.receiptPdfUrl,
      excludeFromReports: transactions.excludeFromReports,
      budgetTypeOverride: transactions.budgetTypeOverride,
      manuallyCategorized: transactions.manuallyCategorized,
      debtId: transactions.debtId,
      isReimbursement: transactions.isReimbursement,
      isProvisional: isProvisionalExpr,
      notTransfer: transactions.notTransfer,
      isInternalTransfer: isInternalTransferExpr,
      transferType: effectiveTransferTypeExpr,
      goalId: transactions.goalId,
      recurringItemId: transactions.recurringItemId,
      recurringName: recurringItems.name,
      recurringFriendlyName: recurringItems.friendlyName,
      spendTagId: transactions.spendTagId,
      spendTagName: spendTags.name,
      spendTagColor: spendTags.color,
      merchantIcon: merchants.icon,
      merchantColor: merchants.color,
      merchantId: merchants.id,
      merchantName: merchants.name,
    })
    .from(transactions)
    .leftJoin(categories, eq(transactions.categoryId, categories.id))
    .leftJoin(banks, eq(transactions.account, banks.accountNumber))
    .leftJoin(recurringItems, eq(transactions.recurringItemId, recurringItems.id))
    .leftJoin(merchants, eq(transactions.merchantId, merchants.id))
    .leftJoin(spendTags, eq(transactions.spendTagId, spendTags.id))
    .where(isNull(transactions.categoryId))
    .orderBy(desc(transactions.date), desc(transactions.id));

  // Exclude internal transfers, reimbursements (paid back, never income — no category
  // expected), debt repayments without the Loans category, and split transactions
  // (categorized per-split, so the parent's null category isn't a gap).
  const splitMap = groupTransactionSplits(await getTransactionSplitRows(rows.map((r) => r.id)));
  return rows.filter(
    (r) =>
      !r.isInternalTransfer &&
      !r.isReimbursement &&
      !(r.manuallyCategorized && r.budgetTypeOverride === "schulden") &&
      (splitMap.get(r.id)?.length ?? 0) === 0,
  );
}
