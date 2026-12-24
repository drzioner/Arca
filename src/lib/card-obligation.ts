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
