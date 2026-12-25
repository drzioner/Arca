import { NextRequest, NextResponse } from "next/server";
import { loadMovements } from "@/lib/money-flow";
import { isSpendingKind, moneyTotals } from "@/lib/money-kind";
import { roundToCents } from "@/lib/transaction-splits";
import { requireAuth } from "@/lib/auth";

/** GET /api/transactions/summary?month=YYYY-MM: the figures of lib/money-flow.ts. */
export async function GET(req: NextRequest) {
  const denied = await requireAuth();
  if (denied) return denied;

  const { searchParams } = req.nextUrl;
  const month = searchParams.get("month");

  const { movements } = await loadMovements(month ? { from: `${month}-01`, to: `${month}-31` } : {});
  const counted = movements.flatMap((m) => (m.kind === "income" || isSpendingKind(m.kind) ? [{ ...m, direction: m.kind === "income" ? "income" : "expense" }] : []));
  const { income, spent, commitments, saved, unresolved } = moneyTotals(movements);
  const totals = [
    { direction: "income", total: income },
    { direction: "expense", total: spent },
  ];

  // By category
  const categoryMap = new Map<string, { categoryId: number | null; categoryName: string | null; categoryGroup: string | null; direction: string; total: number }>();
  for (const row of counted) {
    const key = `${row.direction}:${row.categoryId ?? "null"}`;
    const entry = categoryMap.get(key) ?? { categoryId: row.categoryId, categoryName: row.categoryName, categoryGroup: row.categoryGroup, direction: row.direction, total: 0 };
    entry.total = roundToCents(entry.total + row.amount);
    categoryMap.set(key, entry);
  }
  const byCategory = [...categoryMap.values()].sort((left, right) => right.total - left.total);

  // Monthly aggregates for the current year. Income counts in the month its money is
  // available in (lib/funding-month.ts); spending in the month of its real date. Only
  // this year's months come back: a December salary that funds January belongs to the
  // next year's chart, not to a "2027-01" row in this one.
  const currentYear = month ? month.slice(0, 4) : new Date().getFullYear().toString();
  const monthlyMap = new Map<string, { month: string; direction: string; total: number }>();
  for (const row of counted) {
    const day = row.periodDate;
    if (day < `${currentYear}-01-01` || day > `${currentYear}-12-31`) continue;
    const key = `${day.slice(0, 7)}:${row.direction}`;
    const entry = monthlyMap.get(key) ?? { month: day.slice(0, 7), direction: row.direction, total: 0 };
    entry.total = roundToCents(entry.total + row.amount);
    monthlyMap.set(key, entry);
  }
  const monthly = [...monthlyMap.values()].sort((left, right) => left.month.localeCompare(right.month));

  return NextResponse.json({ totals, commitments, saved, unresolved, byCategory, monthly });
}
