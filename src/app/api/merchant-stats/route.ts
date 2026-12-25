import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { transactions } from "@/db/schema";
import { like, and, eq, desc } from "drizzle-orm";
import { requireAuth } from "@/lib/auth";
import { loadMovements } from "@/lib/money-flow";
import { isSpendingKind } from "@/lib/money-kind";
import { roundToCents } from "@/lib/transaction-splits";

// GET /api/merchant-stats?q=ALBERT+HEIJN&direction=expense
// Returns the full transaction list filtered by direction (expense or income) and the total
// of the ones that count as spent or as income (lib/money-flow.ts).
export async function GET(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;

  const q = req.nextUrl.searchParams.get("q")?.trim();
  const direction = req.nextUrl.searchParams.get("direction")?.trim();
  if (!q || q.length < 2) {
    return NextResponse.json({ total: 0, count: 0, transactions: [] });
  }

  const whereClause = direction
    ? and(like(transactions.description, `%${q}%`), eq(transactions.direction, direction as "expense" | "income"))
    : like(transactions.description, `%${q}%`);

  const rows = await db
    .select({
      id: transactions.id,
      date: transactions.date,
      description: transactions.description,
      rawDescription: transactions.rawDescription,
      amount: transactions.amount,
      correctedAmount: transactions.correctedAmount,
      direction: transactions.direction,
      isReimbursement: transactions.isReimbursement,
    })
    .from(transactions)
    .where(whereClause)
    .orderBy(desc(transactions.date), desc(transactions.id));

  const { movements } = await loadMovements({ text: q });
  const total = movements
    .filter((m) => (direction !== "expense" && m.kind === "income") || (direction !== "income" && isSpendingKind(m.kind)))
    .reduce((sum, m) => sum + m.amount, 0);

  return NextResponse.json({ total: roundToCents(total), count: rows.length, transactions: rows });
}
