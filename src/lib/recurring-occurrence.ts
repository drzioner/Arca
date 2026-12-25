import { shiftDate } from "@/lib/date-range";
import { getCurrentCurrency } from "@/lib/format";

// Pure due-date math for a recurring item — no db, so client components (the
// transaction sheet's recurrence card) can use it. Two views of the same rules:
// occurrencesBetween (every date in a range: the forecast, the bill tracker) and
// nextOccurrence (the single next date). Month-based frequencies clamp their anchor day
// to the length of each month; weekly, four-weekly and 30-day frequencies walk forward
// from the start date in steps of 7, 28 or 30 days, so the weekday is preserved. A
// payment that falls on a Saturday or Sunday is collected on the Monday after (a Dutch
// bank assumption: banks don't book on weekends), so both views move those dates to the
// Monday — except the kinds that really charge on the day: subscriptions and income (a
// weekend payday is usually paid early, not late) and daily items. With the app currency
// set to COP nothing moves at all: Colombian automatic debits and transfers also run on
// weekends. The currency is the app-wide one (lib/format's module global, set from the
// default_currency setting in the root layout and in notifications), so every consumer
// of these functions agrees without threading it through each call.

export type OccurrenceItem = {
  frequency: string;
  /**
   * The recurrence type. "income" and "subscription" keep their weekend dates as they
   * are; the other types follow the app currency (see weekendShifts).
   */
  type?: string | null;
  dueDay?: number | null;
  startDate?: string | null;
  endDate?: string | null;
};

export const FREQUENCY_LABELS: Record<string, string> = {
  daily: "Daily",
  weekly: "Weekly",
  four_weekly: "Every four weeks",
  every_30_days: "Every 30 days",
  monthly: "Monthly",
  quarterly: "Quarterly",
  semiannual: "Every six months",
  yearly: "Yearly",
  once: "One-off",
};

function daysInMonth(year: number, month: number) {
  return new Date(year, month, 0).getDate();
}

function iso(year: number, month: number, day: number) {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** The Monday after a Saturday or Sunday; any other date as is. */
export function weekendToMonday(date: string): string {
  const dow = new Date(`${date}T12:00:00`).getDay(); // 0 = Sunday, 6 = Saturday
  return dow === 6 ? shiftDate(date, 2) : dow === 0 ? shiftDate(date, 1) : date;
}

/** Whether this item's weekend dates move to the Monday after. */
export function weekendShifts(item: OccurrenceItem): boolean {
  if (item.frequency === "daily" || item.type === "income") return false;
  // Subscriptions (and Colombian items, below) really charge on their date: a digital
  // debit runs on weekends too, so shifting would predict the wrong day and the
  // imported transaction on the real date would land outside the match reach's intent.
  if (item.type === "subscription") return false;
  return getCurrentCurrency() !== "COP";
}

/** Days between occurrences for the frequencies that step by days, else null. */
function dayStep(frequency: string): number | null {
  return frequency === "weekly" ? 7 : frequency === "four_weekly" ? 28 : frequency === "every_30_days" ? 30 : null;
}

/** Months between occurrences for the month-based frequencies. */
function monthStep(frequency: string): number {
  return frequency === "quarterly" ? 3 : frequency === "semiannual" ? 6 : frequency === "yearly" ? 12 : 1;
}

/**
 * Every date this item is due within [from, to], respecting its own start/end period.
 * Month-based frequencies clamp their anchor day to the length of each month (a 31st
 * bill falls on the 30th in April). Weekend dates move to the Monday after, so a bill
 * due Saturday the 31st lands in the next period, on Monday the 2nd.
 */
export function occurrencesBetween(item: OccurrenceItem, from: string, to: string): string[] {
  if (!weekendShifts(item)) return scheduledBetween(item, from, to);
  // A weekend date moves at most two days, so look two days back for dates that
  // land inside the range.
  return scheduledBetween(item, shiftDate(from, -2), to)
    .map(weekendToMonday)
    .filter((date) => date >= from && date <= to);
}

/**
 * The first date this item is due strictly after `after` (defaults to today), or null
 * when it has already ended / has no further occurrence. Weekend dates move to the
 * Monday after, like occurrencesBetween.
 */
export function nextOccurrence(item: OccurrenceItem, after?: string): string | null {
  const day = after ?? new Date().toISOString().slice(0, 10);
  if (!weekendShifts(item)) return scheduledNext(item, day);
  // A date up to two days back can still land after `day` once it moves to Monday.
  let date = scheduledNext(item, shiftDate(day, -3));
  while (date != null && weekendToMonday(date) <= day) date = scheduledNext(item, date);
  return date == null ? null : weekendToMonday(date);
}

/** Every scheduled date within [from, to], before any weekend move. */
function scheduledBetween(item: OccurrenceItem, from: string, to: string): string[] {
  const start = item.startDate && item.startDate > from ? item.startDate : from;
  const end = item.endDate && item.endDate < to ? item.endDate : to;
  if (start > end) return [];

  const dates: string[] = [];
  const push = (date: string) => {
    if (date >= start && date <= end) dates.push(date);
  };
  const step = dayStep(item.frequency);

  if (item.frequency === "once") {
    if (item.startDate) push(item.startDate);
  } else if (item.frequency === "daily") {
    for (let cursor = start; cursor <= end; cursor = shiftDate(cursor, 1)) push(cursor);
  } else if (step != null) {
    // Walk forward from the anchor (the item's own start date when it has one, so
    // the weekday is preserved) rather than from `start`.
    let cursor = item.startDate ?? start;
    while (cursor < start) cursor = shiftDate(cursor, step);
    for (; cursor <= end; cursor = shiftDate(cursor, step)) push(cursor);
  } else {
    const months = monthStep(item.frequency);
    const anchorDay = item.dueDay ?? (item.startDate ? Number(item.startDate.slice(8, 10)) : 1);
    // For multi-month steps the anchor month matters (a quarterly bill starting in
    // February is due Feb/May/Aug/Nov); monthly items are due every month regardless.
    const anchorMonth = item.startDate ? Number(item.startDate.slice(5, 7)) : 1;
    const anchorYear = item.startDate ? Number(item.startDate.slice(0, 4)) : Number(from.slice(0, 4));

    let year = Number(from.slice(0, 4));
    let month = Number(from.slice(5, 7));
    if (months > 1) {
      // Snap to the first anchor-aligned month at or after `from`.
      const fromIndex = year * 12 + (month - 1);
      const anchorIndex = anchorYear * 12 + (anchorMonth - 1);
      const stepsAhead = Math.max(0, Math.ceil((fromIndex - anchorIndex) / months));
      const index = anchorIndex + stepsAhead * months;
      year = Math.floor(index / 12);
      month = (index % 12) + 1;
    }

    while (iso(year, month, 1) <= end) {
      push(iso(year, month, Math.min(anchorDay, daysInMonth(year, month))));
      month += months;
      while (month > 12) {
        month -= 12;
        year += 1;
      }
    }
  }
  return dates;
}

/** The first scheduled date strictly after `after`, before any weekend move. */
function scheduledNext(item: OccurrenceItem, after: string): string | null {
  const from = shiftDate(after, 1);
  const start = item.startDate && item.startDate > from ? item.startDate : from;
  const withinPeriod = (date: string) => (!item.endDate || date <= item.endDate) && date >= start;

  switch (item.frequency) {
    case "once":
      return item.startDate && item.startDate >= from ? item.startDate : null;
    case "daily":
      return withinPeriod(start) ? start : null;
    case "weekly":
    case "four_weekly":
    case "every_30_days": {
      // Anchored on the start date so the weekday is preserved; without one there's
      // nothing to anchor to, so the next occurrence is simply the next day.
      const days = dayStep(item.frequency)!;
      let cursor = item.startDate ?? start;
      while (cursor < start) cursor = shiftDate(cursor, days);
      return withinPeriod(cursor) ? cursor : null;
    }
    default: {
      const step = monthStep(item.frequency);
      const anchorDay = item.dueDay ?? (item.startDate ? Number(item.startDate.slice(8, 10)) : 1);
      const anchorMonth = item.startDate ? Number(item.startDate.slice(5, 7)) : 1;
      const anchorYear = item.startDate ? Number(item.startDate.slice(0, 4)) : Number(start.slice(0, 4));

      let year = Number(start.slice(0, 4));
      let month = Number(start.slice(5, 7));
      if (step > 1) {
        // Snap to the first anchor-aligned month at or after `start`.
        const startIndex = year * 12 + (month - 1);
        const anchorIndex = anchorYear * 12 + (anchorMonth - 1);
        const stepsAhead = Math.max(0, Math.ceil((startIndex - anchorIndex) / step));
        const index = anchorIndex + stepsAhead * step;
        year = Math.floor(index / 12);
        month = (index % 12) + 1;
      }

      // At most two steps: the anchor day may already have passed in the first
      // candidate month, in which case the following interval is the answer.
      for (let i = 0; i < 2; i++) {
        const date = iso(year, month, Math.min(anchorDay, daysInMonth(year, month)));
        if (date >= start) return withinPeriod(date) ? date : null;
        month += step;
        while (month > 12) { month -= 12; year += 1; }
      }
      return null;
    }
  }
}

/** A payment this close before a due date settles that date: half the interval. */
const SETTLES_DAYS: Record<string, number> = {
  weekly: 3, four_weekly: 13, every_30_days: 14, monthly: 15, quarterly: 45, semiannual: 90, yearly: 180,
};

/** How many days before its due date a payment can still settle an occurrence. */
export function settleWindowDays(frequency: string): number {
  return SETTLES_DAYS[frequency] ?? 0;
}

/**
 * The next date still to be paid: `due`, unless the latest payment already on record
 * settles it (a salary that arrived a week early is not announced again).
 */
export function skipSettled(item: OccurrenceItem, due: string | null, lastPaid: string | null | undefined): string | null {
  const window = settleWindowDays(item.frequency);
  if (!due || !lastPaid || window <= 0) return due;
  return lastPaid <= due && lastPaid >= shiftDate(due, -window) ? nextOccurrence(item, due) : due;
}
