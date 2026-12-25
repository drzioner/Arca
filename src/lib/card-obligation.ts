// Credit-card payment obligations and the revolving debt shown in Plan › Debts.
// Pure date/amount helpers so the rules can be tested on their own.

/** A day of a calendar month, clamped to the month's length. */
function dayInMonth(year: number, month: number, day: number): string {
  const last = new Date(year, month, 0).getDate();
  return `${year}-${String(month).padStart(2, "0")}-${String(Math.min(day, last)).padStart(2, "0")}`;
}

/** The most recent statement day on or before `today`, clamped to each month's length. */
export function lastStatementDate(today: string, statementDay: number | null | undefined): string | null {
  if (!statementDay || statementDay < 1 || statementDay > 31) return null;
  const [y, m] = today.split("-").map(Number);
  const thisMonth = dayInMonth(y, m, statementDay);
  if (thisMonth <= today) return thisMonth;
  const prevMonth = m === 1 ? 12 : m - 1;
  return dayInMonth(m === 1 ? y - 1 : y, prevMonth, statementDay);
}

/** The first payment date on or after `today` for a card's payment day. */
export function nextCardDueDate(today: string, dueDay: number | null | undefined): string | null {
  if (!dueDay || dueDay < 1 || dueDay > 31) return null;
  const [y, m] = today.split("-").map(Number);
  const thisMonth = dayInMonth(y, m, dueDay);
  if (thisMonth >= today) return thisMonth;
  const nextMonth = m === 12 ? 1 : m + 1;
  return dayInMonth(m === 12 ? y + 1 : y, nextMonth, dueDay);
}

/** Every card payment date of a month's financial range [from, to], clamped to the month. */
export function cardDueDatesBetween(from: string, to: string, dueDay: number | null | undefined): string[] {
  if (!dueDay || dueDay < 1 || dueDay > 31) return [];
  const out: { y: number; m: number; date: string }[] = [];
  let [y, m] = from.slice(0, 7).split("-").map(Number);
  const [ey, em] = to.slice(0, 7).split("-").map(Number);
  while (y < ey || (y === ey && m <= em)) {
    const date = dayInMonth(y, m, dueDay);
    if (date >= from && date <= to) out.push({ y, m, date });
    if (m === 12) {
      y += 1;
      m = 1;
    } else m += 1;
  }
  return out.map((x) => x.date).sort();
}

/** What is still owed on the statement after card payments recorded since that day. */
export function cardPaymentDue(owedAtStatement: number, paymentsSince: number): number {
  return Math.max(0, Math.round((owedAtStatement - Math.max(0, paymentsSince)) * 100) / 100);
}

/** A printed statement stands for the cycle whose statement day is at most two weeks
 *  from its cut date (banks move the cut over weekends and short months). */
export function statementCoversCycle(cutDate: string, cycleStatementDate: string): boolean {
  return Math.abs(Date.parse(cutDate) - Date.parse(cycleStatementDate)) <= 14 * 86_400_000;
}

/** A purchase a statement still has instalments to bill for. */
export interface DeferredPurchase {
  name: string;
  date: string;
  /** Instalments billed so far, of `total`. */
  current: number;
  total: number;
  value: number;
  monthlyRate: number | null;
  annualRate: number | null;
  pendingBalance: number | null;
}

/** The statement rows with instalments left: a charge billed n of m, not paid off early. */
export function deferredPurchases(
  rows: ReadonlyArray<{
    name: string;
    date: string;
    amount: number;
    instalment: { current: number; total: number } | null;
    instalmentValue?: number | null;
    monthlyRate: number | null;
    annualRate: number | null;
    pendingBalance: number | null;
  }>,
): DeferredPurchase[] {
  return rows.flatMap((row) => {
    const { instalment, instalmentValue: value } = row;
    if (!instalment || instalment.current >= instalment.total || row.amount >= 0) return [];
    if (value == null || value <= 0 || row.pendingBalance === 0) return [];
    const { name, date, monthlyRate, annualRate, pendingBalance } = row;
    return [{ name, date, current: instalment.current, total: instalment.total, value, monthlyRate, annualRate, pendingBalance }];
  });
}

/** What the instalments left add up to per month (YYYY-MM): the k-th one falls k months
 *  after the statement's own pay-by month. Months before `fromMonth` are left out. */
export function futureInstalments(purchases: readonly DeferredPurchase[], payByDate: string, fromMonth: string): { month: string; amount: number }[] {
  const [year, month] = payByDate.split("-").map(Number);
  const byMonth = new Map<string, number>();
  for (const purchase of purchases) {
    for (let k = 1; k <= purchase.total - purchase.current; k++) {
      const date = new Date(Date.UTC(year, month - 1 + k, 1)).toISOString().slice(0, 7);
      if (date >= fromMonth) byMonth.set(date, (byMonth.get(date) ?? 0) + purchase.value);
    }
  }
  return [...byMonth].sort(([a], [b]) => (a < b ? -1 : 1)).map(([m, amount]) => ({ month: m, amount: Math.round(amount * 100) / 100 }));
}
