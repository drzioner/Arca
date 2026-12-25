// How a due date is told relative to today. A date gone by is never a negative number of
// days ahead: it is overdue (or, for money coming in, expected) that many days ago. Pure.

export interface DueLabel {
  /** The message key in home.comingUp. */
  key: "inDays" | "overdueBy" | "expectedAgo";
  /** Never below zero. */
  days: number;
}

/** Whole days from `today` to `date`, below zero once it passed. */
export function daysFrom(today: string, date: string): number {
  return Math.round((Date.parse(`${date}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86_400_000);
}

export function dueLabel(today: string, date: string, isIncome: boolean): DueLabel {
  const days = daysFrom(today, date);
  return days >= 0 ? { key: "inDays", days } : { key: isIncome ? "expectedAgo" : "overdueBy", days: -days };
}
