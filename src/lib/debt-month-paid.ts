// Whether this month's instalment of a debt without a linked bill is paid. One rule for
// the obligations list and Plan › Debts. Pure (no database).

export type DebtPaymentRow = { debtId: number; kind: string; date: string; amount: number };
export type DebtTxRow = { debtId: number | null; direction: string; date: string; amount: number };

export type DebtMonthPaid = {
  /** "manual": logged on the debt; "match": only a movement tagged with it. */
  source: "manual" | "match";
  date: string;
  amount: number;
  /** Marked or logged, but no movement shows the money leaving. */
  unrecorded: boolean;
};

const sum = (rows: readonly { amount: number }[]) => Math.round(rows.reduce((s, r) => s + Math.abs(r.amount), 0) * 100) / 100;
const latest = (rows: readonly { date: string }[]) => rows.reduce((d, r) => (r.date > d ? r.date : d), "");

/**
 * Paid by a "minimum" mark in [from, to] or by an expense tagged with the debt. An extra
 * payment on top doesn't pay the instalment, except on an irregular debt, where whatever
 * was logged that month is its payment.
 */
export function debtMonthPaid(
  debt: { id: number; instalmentType: string | null },
  payments: readonly DebtPaymentRow[],
  txs: readonly DebtTxRow[],
  from: string,
  to: string,
): DebtMonthPaid | null {
  const inMonth = (r: { date: string }) => r.date >= from && r.date <= to;
  const logged = payments.filter(
    (p) => p.debtId === debt.id && inMonth(p) && (p.kind === "minimum" || debt.instalmentType === "irregular"),
  );
  const moved = txs.filter((t) => t.debtId === debt.id && t.direction === "expense" && inMonth(t));
  if (logged.length > 0) return { source: "manual", date: latest(logged), amount: sum(logged), unrecorded: moved.length === 0 };
  if (moved.length > 0) return { source: "match", date: latest(moved), amount: sum(moved), unrecorded: false };
  return null;
}
