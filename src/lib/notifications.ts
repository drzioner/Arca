import { getFreeMoneyState } from "@/lib/free-money";
import { libreNow } from "@/lib/libre-now";
import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { activityLog, anomalyDismissals, appSettings, banks, notifications, transactions, users, type NotificationRow } from "@/db/schema";
import { getBudgetRecurringMode, getDefaultCurrency, getFinancialMonthConfig } from "@/lib/app-settings";
import { getBillStatuses, UPCOMING_TYPES, type BillStatus } from "@/lib/bill-status";
import { getBudgetOverview } from "@/lib/budget-overview";
import { getActiveAnomalies } from "@/lib/anomalies";
import { getCashFlowForecast } from "@/lib/cash-flow-forecast";
import { currentFinancialMonth, financialMonthRangeByMonth, offsetFinancialMonth, shiftDate, todayStr, type FinancialMonthConfig } from "@/lib/date-range";
import { rowCountsInPeriod } from "@/lib/funding-month";
import { listBankConnections } from "@/lib/bank-sync";
import { getNeedsReviewTransactions } from "@/lib/needs-review";
import { budgetBills, safeToSpend } from "@/lib/safe-to-spend";
import { getUpdateCheckState } from "@/lib/update-check";
import { setCurrentCurrency } from "@/lib/format";
import { NOTIFICATION_KINDS, notificationKeys, parseDisabledKinds, type NotificationKind, type NotificationView } from "@/lib/notification-kinds";
import { dueNotices, localDateOf, type BillInput, type BudgetPeriodInput, type ForecastState, type NoticeDraft, type RuleInputs } from "@/lib/notification-rules";
import { renderNotice } from "@/lib/notification-text";
import { sendPush } from "@/lib/push";

// The notification job: gathers today's inputs, asks the pure rules in
// notification-rules.ts which notices are due, writes the new ones for every user who
// has that kind switched on, and pushes them to the user's devices. Runs every hour from
// src/instrumentation.ts (startNotificationScheduler) and straight after a CSV import or
// a bank sync (so "N new transactions" arrives at once). Best effort: never throws.

const FORECAST_STATE_KEY = "notify_forecast_state";
const disabledKey = (userId: number) => `notify_off_${userId}`;

const CHECK_EVERY_MS = 60 * 60 * 1000;
const FIRST_CHECK_MS = 2 * 60 * 1000;
const SCHEDULED_CHECK_DEBOUNCE_MS = 500;
const SCHEDULED_CHECK_MAX_WAIT_MS = 5_000;
const ANOMALY_NOTICE_KIND_SET = new Set<string>(["possibleDoubleCharge", "unusualAmount", "recurringPriceRise"]);

/** The "income" recurring types in bill statuses. */
const EXPENSE_TYPES = ["bill", "subscription", "debt", "plan", "savings"];

async function readSetting(key: string): Promise<string | null> {
  const [row] = await db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, key)).limit(1);
  return row?.value ?? null;
}

async function writeSetting(key: string, value: string) {
  await db.insert(appSettings).values({ key, value }).onConflictDoUpdate({ target: appSettings.key, set: { value } });
}

// ─── Per-user switches ───────────────────────────────────────────────────────

export async function getDisabledKinds(userId: number): Promise<NotificationKind[]> {
  return parseDisabledKinds(await readSetting(disabledKey(userId)));
}

export async function setKindEnabled(userId: number, kind: NotificationKind, enabled: boolean) {
  const off = new Set(await getDisabledKinds(userId));
  if (enabled) off.delete(kind);
  else off.add(kind);
  await writeSetting(disabledKey(userId), JSON.stringify(NOTIFICATION_KINDS.filter((k) => off.has(k))));
}

// ─── Inputs ──────────────────────────────────────────────────────────────────

function billInputs(statuses: BillStatus[]): BillInput[] {
  return statuses
    // Cards have their own statement-based notice below; a card payment derived from
    // the account balance is not announced twice.
    .filter((s) => s.source !== "card" && s.dueDate != null && EXPENSE_TYPES.includes(s.item.type))
    .map((s) => ({
      itemId: s.item.id,
      name: s.item.friendlyName ?? s.item.name,
      amount: s.amount ?? 0,
      estimated: s.estimated,
      dueDate: s.dueDate!,
      paid: s.paid,
      skipped: s.skipped,
    }));
}

/** The main income of the month: the largest income item, and the day it came in. */
export async function paydayInput(month: string, financialMonth: FinancialMonthConfig, statuses: BillStatus[], today: string): Promise<RuleInputs["payday"]> {
  const income = statuses.filter((s) => s.item.type === "income").sort((a, z) => (z.amount ?? 0) - (a.amount ?? 0))[0];
  if (!income) return null;
  let landedOn: string | null = null;
  if (income.paid === true) {
    const { from, to } = financialMonthRangeByMonth(month, financialMonth);
    // The month's salary may have been paid at the very end of the month before and
    // funds this one (lib/funding-month.ts): rows whose money counts in this period
    // count, whatever day they carry. A little over a month back reaches any row whose
    // period date can still fall inside the range.
    const candidates = await db
      .select({ date: transactions.date, fundsMonth: transactions.fundsMonth })
      .from(transactions)
      .where(
        and(
          eq(transactions.recurringItemId, income.item.id),
          eq(transactions.direction, "income"),
          sql`${transactions.date} BETWEEN ${shiftDate(from, -40)} AND ${to}`,
        ),
      );
    const landed = candidates
      .filter((r) => rowCountsInPeriod({ date: r.date, direction: "income", fundsMonth: r.fundsMonth ?? null }, from, to, financialMonth))
      .map((r) => r.date)
      .sort()[0];
    // Matched by its pattern without a link (or marked paid by hand): it landed by now.
    landedOn = landed ?? today;
  }
  if (!landedOn) return { month, landedOn: null, safeToSpend: null };

  const libre = libreNow(await getFreeMoneyState(financialMonth), today);
  if (libre) return { month, landedOn, safeToSpend: Math.round(libre.amount * 100) / 100, state: libre.status };

  const [overview, recurringMode] = await Promise.all([getBudgetOverview(financialMonth), getBudgetRecurringMode()]);
  const figures = safeToSpend(
    overview,
    budgetBills(statuses),
    recurringMode,
    today,
  );
  return { month, landedOn, safeToSpend: figures ? Math.round(figures.amount * 100) / 100 : null };
}

/**
 * Each category's budget and spend in the current budget period, straight from the one
 * computation behind the Budget page and the hint on /transactions/add
 * (getBudgetOverview, lib/budget-overview.ts: the financial month, or the week for a
 * weekly budget) — so the notices' numbers match those screens. The period is named by
 * the day it started at. A failure is not swallowed: when the computation throws the
 * whole run fails, so existing budget notices are never withdrawn on an error.
 */
export async function budgetInput(): Promise<BudgetPeriodInput> {
  const financialMonth = await getFinancialMonthConfig();
  const overview = await getBudgetOverview(financialMonth);
  return {
    from: overview.from,
    categories: overview.categories
      .filter((c) => (c.budget ?? 0) > 0)
      .map((c) => ({ categoryId: c.categoryId, name: c.categoryName, limit: c.budget!, spent: c.spent })),
  };
}

/** New transactions today's imports and syncs brought in, and how many still wait for a category. */
async function importInput(today: string): Promise<RuleInputs["imports"]> {
  const entries = await db
    .select({ at: activityLog.at, refs: activityLog.refs })
    .from(activityLog)
    .where(and(inArray(activityLog.kind, ["csvImport", "bankSync"]), isNull(activityLog.undoneAt), sql`${activityLog.at} >= datetime('now', '-2 days')`));
  const ids = new Set<number>();
  for (const e of entries) {
    // activity_log.at is SQLite's UTC datetime('now').
    if (localDateOf(`${e.at.replace(" ", "T")}Z`) !== today) continue;
    try {
      const refs = JSON.parse(e.refs ?? "{}") as { transactions?: number[] };
      for (const id of refs.transactions ?? []) ids.add(id);
    } catch {
      /* an unreadable entry adds nothing */
    }
  }
  if (ids.size === 0) return null;
  // Rows that were deleted since no longer count.
  const still = new Set<number>();
  const list = [...ids];
  for (let i = 0; i < list.length; i += 500) {
    for (const r of await db.select({ id: transactions.id }).from(transactions).where(inArray(transactions.id, list.slice(i, i + 500)))) still.add(r.id);
  }
  const waiting = (await getNeedsReviewTransactions()).filter((t) => still.has(t.id)).length;
  return { count: still.size, waiting };
}

async function gatherInputs(): Promise<RuleInputs> {
  const today = todayStr();
  const financialMonth = await getFinancialMonthConfig();
  const month = currentFinancialMonth(financialMonth);
  const [current, next, forecast, forecastState, budget, anomalies, connections, imports, update] = await Promise.all([
    getBillStatuses(month, financialMonth, UPCOMING_TYPES),
    // A bill due early next financial month is "due soon" at the end of this one.
    getBillStatuses(offsetFinancialMonth(month, 1), financialMonth),
    getCashFlowForecast(financialMonth).catch(() => null),
    readSetting(FORECAST_STATE_KEY),
    budgetInput(),
    // Like budgetInput, errors are not swallowed so existing anomaly notices are never withdrawn on failure.
    getActiveAnomalies({ today }),
    listBankConnections(),
    importInput(today),
    getUpdateCheckState(),
  ]);
  const payday = await paydayInput(month, financialMonth, current, today);

  let state: ForecastState | null = null;
  try {
    state = forecastState ? (JSON.parse(forecastState) as ForecastState) : null;
  } catch {
    state = null;
  }

  return {
    today,
    bills: billInputs([...current, ...next]),
    // Only unpaid statements are listed (a card paid by a linked bill is that bill).
    cards: [...current, ...next]
      .filter((s) => s.source === "card" && s.dueDate != null)
      .map((s) => ({ id: s.cardId!, name: s.item.name, dueDate: s.dueDate! })),
    forecast:
      forecast && forecast.status !== "empty" && forecast.status !== "unknown"
        ? { month, dipped: forecast.status !== "healthy", lowest: forecast.lowest, threshold: forecast.warningThreshold }
        : null,
    forecastState: state,
    payday,
    budget,
    anomalies,
    connections: connections.map((c) => ({
      id: c.id,
      name: c.aspspName,
      validUntil: c.validUntil,
      expired: c.expired,
      lastError: c.lastResult?.error ?? null,
      lastAt: c.lastResult?.at ?? null,
    })),
    imports,
    update: { enabled: update.enabled, available: update.available, version: update.latest?.version ?? null },
  };
}

// ─── Writing ─────────────────────────────────────────────────────────────────

/**
 * Writes one notice for one user. Returns the row when it is new (or, for a notice that
 * replaces today's, when it changed), null when it was already there. A subject is only
 * ever announced once; the unique index on (user, kind, subject, day) is the hard stop
 * for two runs at the same moment. A cleared notice still counts as announced (which is
 * why "Clear all" hides rows instead of deleting them); one that replaces today's and
 * changed comes back, since it says something new.
 */
export async function writeNotice(userId: number, draft: NoticeDraft, today: string): Promise<NotificationRow | null> {
  const keys = notificationKeys(draft.kind);
  const params = JSON.stringify(draft.params);
  const [existing] = await db
    .select()
    .from(notifications)
    .where(and(eq(notifications.userId, userId), eq(notifications.kind, draft.kind), eq(notifications.subject, draft.subject)))
    .orderBy(desc(notifications.id))
    .limit(1);
  if (existing) {
    if (!draft.replace || existing.day !== today || (existing.params === params && existing.href === draft.href)) return null;
    const [updated] = await db
      .update(notifications)
      .set({ params, href: draft.href, readAt: null, clearedAt: null, createdAt: sql`(datetime('now'))` })
      .where(eq(notifications.id, existing.id))
      .returning();
    return updated ?? null;
  }
  if (ANOMALY_NOTICE_KIND_SET.has(draft.kind)) {
    const inserted = db.run(sql`
      insert into ${notifications} (user_id, kind, subject, day, title, body, params, href)
      select ${userId}, ${draft.kind}, ${draft.subject}, ${today}, ${keys.title}, ${keys.body}, ${params}, ${draft.href}
      where not exists (select 1 from ${anomalyDismissals} where ${anomalyDismissals.key} = ${draft.subject})
      on conflict do nothing
    `);
    if (inserted.changes === 0) return null;
    const [row] = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, userId), eq(notifications.kind, draft.kind), eq(notifications.subject, draft.subject)))
      .orderBy(desc(notifications.id))
      .limit(1);
    return row ?? null;
  }
  const [row] = await db
    .insert(notifications)
    .values({ userId, kind: draft.kind, subject: draft.subject, day: today, title: keys.title, body: keys.body, params, href: draft.href })
    .onConflictDoNothing()
    .returning();
  return row ?? null;
}

/** Writes every due notice for every user with that kind on; returns what is new. */
export async function writeDueNotices(drafts: readonly NoticeDraft[], today: string): Promise<NotificationRow[]> {
  // Re-check current dismissals right before writing so a finding dismissed while a run
  // was in flight is neither inserted nor pushed.
  const hasAnomalyDraft = drafts.some((d) => ANOMALY_NOTICE_KIND_SET.has(d.kind));
  const dismissedAnomalies = hasAnomalyDraft
    ? new Set((await db.select({ key: anomalyDismissals.key }).from(anomalyDismissals)).map((d) => d.key))
    : null;
  const activeDrafts =
    dismissedAnomalies && dismissedAnomalies.size > 0
      ? drafts.filter((d) => !ANOMALY_NOTICE_KIND_SET.has(d.kind) || !dismissedAnomalies.has(d.subject))
      : drafts;
  if (activeDrafts.length === 0) return [];

  const people = await db.select({ id: users.id }).from(users).where(eq(users.onboardingComplete, true));
  const written: NotificationRow[] = [];
  for (const { id } of people) {
    const off = new Set(await getDisabledKinds(id));
    for (const draft of activeDrafts) {
      if (off.has(draft.kind)) continue;
      const row = await writeNotice(id, draft, today);
      if (row) written.push(row);
    }
  }
  return written;
}

/** Pushes a written notice to the user's devices, each in its own language. */
export function pushNotice(row: NotificationRow) {
  return sendPush(row.userId, (locale) => {
    const text = renderNotice(row, locale);
    return { title: text.title, body: text.body, href: row.href ?? "/notifications", id: row.id };
  });
}

/** Kinds that describe a condition in force today; unread ones are withdrawn when it ends. */
const CONDITIONAL_KINDS: NotificationKind[] = [
  "billDueSoon",
  "billOverdue",
  "cardPaymentDue",
  "forecastShortfall",
  "budgetNearLimit",
  "budgetExceeded",
  "possibleDoubleCharge",
  "unusualAmount",
  "recurringPriceRise",
  "bankConsentExpiring",
  "bankSyncFailed",
  "updateAvailable",
];

/** Kinds whose subject stays fixed across withdrawals (budget periods, anomaly keys):
 *  when a notice stops being due — superseded, recovered or dismissed — the row is
 *  hidden instead of deleted, so it can never be pushed a second time. */
const PERIOD_SUBJECT_KINDS = new Set<string>([
  "budgetNearLimit",
  "budgetExceeded",
  "possibleDoubleCharge",
  "unusualAmount",
  "recurringPriceRise",
]);

/**
 * Withdraws notices whose condition no longer holds (a bill paused/paid/deleted, a
 * projection no longer under the line), read or not: they disappear from /notifications
 * and the unread count. Unread ones are deleted; read ones are hidden (clearedAt) so
 * they keep counting as announced without stating something that is no longer true —
 * except the budget kinds above, whose unread rows are hidden too, since their subject
 * stays the same for the whole period.
 */
export async function withdrawStaleNotices(
  drafts: readonly NoticeDraft[],
  /** Conditions that hold even when today's run emits no new draft (a forecast that
   *  stays under the line only speaks once per episode). */
  retain: Iterable<string> = [],
): Promise<number> {
  const fresh = new Set([...drafts.map((d) => `${d.kind}|${d.subject}`), ...retain]);
  const rows = await db
    .select({ id: notifications.id, kind: notifications.kind, subject: notifications.subject, read: notifications.readAt })
    .from(notifications)
    .where(and(isNull(notifications.clearedAt), inArray(notifications.kind, CONDITIONAL_KINDS)));
  const stale = rows.filter((r) => !fresh.has(`${r.kind}|${r.subject}`));
  if (stale.length === 0) return 0;
  const period = stale.filter((r) => PERIOD_SUBJECT_KINDS.has(r.kind));
  const rest = stale.filter((r) => !PERIOD_SUBJECT_KINDS.has(r.kind));
  const unread = rest.filter((r) => r.read == null).map((r) => r.id);
  const read = [...period, ...rest.filter((r) => r.read != null)].map((r) => r.id);
  if (unread.length > 0) await db.delete(notifications).where(inArray(notifications.id, unread));
  if (read.length > 0) await db.update(notifications).set({ clearedAt: sql`(datetime('now'))` }).where(inArray(notifications.id, read));
  return stale.length;
}

const jobState = globalThis as typeof globalThis & {
  __arcaNotifyRunning?: boolean;
  __arcaNotifyAgain?: boolean;
  __arcaNotifyScheduler?: boolean;
  __arcaNotifyTimer?: ReturnType<typeof setTimeout>;
  __arcaNotifyFirstQueuedAt?: number;
};

/**
 * Schedules a notification check after a short debounce so responses return first and
 * bursts of edits/imports collapse into one run, bounded by a maximum wait so a
 * continuous stream cannot starve checks. The timer is unref'd so it never keeps a
 * shutting-down process alive.
 */
export function scheduleNotificationChecks(
  delayMs = SCHEDULED_CHECK_DEBOUNCE_MS,
  maxWaitMs = Math.max(delayMs, SCHEDULED_CHECK_MAX_WAIT_MS),
): void {
  const now = Date.now();
  if (jobState.__arcaNotifyFirstQueuedAt == null) {
    jobState.__arcaNotifyFirstQueuedAt = now;
  }
  const remainingMax = Math.max(0, maxWaitMs - (now - jobState.__arcaNotifyFirstQueuedAt));
  const waitMs = Math.min(delayMs, remainingMax);
  if (jobState.__arcaNotifyTimer) clearTimeout(jobState.__arcaNotifyTimer);
  jobState.__arcaNotifyTimer = setTimeout(() => {
    jobState.__arcaNotifyTimer = undefined;
    jobState.__arcaNotifyFirstQueuedAt = undefined;
    void runNotificationChecks();
  }, waitMs);
  jobState.__arcaNotifyTimer.unref?.();
}

/**
 * One run of the checks. A call while one runs (an import finishing mid-run) makes the
 * running one go round once more, so nothing is missed and nothing runs twice at once.
 */
export async function runNotificationChecks(): Promise<void> {
  if (jobState.__arcaNotifyRunning) {
    jobState.__arcaNotifyAgain = true;
    return;
  }
  jobState.__arcaNotifyRunning = true;
  try {
    do {
      jobState.__arcaNotifyAgain = false;
      try {
        // Money in the texts uses the app's currency; the job runs outside any request.
        setCurrentCurrency(await getDefaultCurrency());
        const inputs = await gatherInputs();
        const { notices, forecastState } = dueNotices(inputs);
        if (forecastState) await writeSetting(FORECAST_STATE_KEY, JSON.stringify(forecastState));
        // A forecast still under the line keeps its current episode's notice; once it
        // recovers it is no longer retained and the unread notice is withdrawn.
        const retained: string[] = [];
        if (inputs.forecast?.dipped && forecastState) {
          retained.push(`forecastShortfall|${inputs.forecast.month}#${forecastState.episode}`);
        }
        await withdrawStaleNotices(notices, retained);
        const written = await writeDueNotices(notices, inputs.today);
        for (const row of written) void pushNotice(row);
      } catch (e) {
        console.warn("[notifications] check failed:", e);
      }
    } while (jobState.__arcaNotifyAgain);
  } finally {
    jobState.__arcaNotifyRunning = false;
  }
}

/** Started once per server process from src/instrumentation.ts, beside the bank scheduler. */
export function startNotificationScheduler() {
  if (jobState.__arcaNotifyScheduler) return;
  jobState.__arcaNotifyScheduler = true;
  setTimeout(() => void runNotificationChecks(), FIRST_CHECK_MS).unref();
  setInterval(() => void runNotificationChecks(), CHECK_EVERY_MS).unref();
}

// ─── Reading ─────────────────────────────────────────────────────────────────

export const NOTIFICATION_PAGE_SIZE = 30;

function toIso(sqliteUtc: string) {
  return sqliteUtc.includes("T") ? sqliteUtc : `${sqliteUtc.replace(" ", "T")}Z`;
}

/** The user's notices (not the cleared ones), newest first, rendered in `locale`; `offset` pages to older ones. */
export async function listNotifications(userId: number, locale: string, opts: { offset?: number; limit?: number } = {}) {
  const limit = opts.limit ?? NOTIFICATION_PAGE_SIZE;
  const rows = await db
    .select()
    .from(notifications)
    .where(and(eq(notifications.userId, userId), isNull(notifications.clearedAt)))
    // A replaced notice moves to the top with its new time.
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(limit + 1)
    .offset(Math.max(0, opts.offset ?? 0));
  const items: NotificationView[] = rows.slice(0, limit).map((r) => ({
    id: r.id,
    kind: r.kind as NotificationKind,
    ...renderNotice(r, locale),
    href: r.href,
    createdAt: toIso(r.createdAt),
    read: r.readAt != null,
  }));
  return { items, hasMore: rows.length > limit };
}

export async function countUnreadNotifications(userId: number): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)` })
    .from(notifications)
    .where(and(eq(notifications.userId, userId), isNull(notifications.readAt), isNull(notifications.clearedAt)));
  return Number(row?.n ?? 0);
}

export async function markNotificationRead(userId: number, id: number) {
  await db
    .update(notifications)
    .set({ readAt: sql`(datetime('now'))` })
    .where(and(eq(notifications.userId, userId), eq(notifications.id, id), isNull(notifications.readAt)));
}

export async function markAllNotificationsRead(userId: number) {
  await db.update(notifications).set({ readAt: sql`(datetime('now'))` }).where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
}

/**
 * "Clear all" on /notifications: hides every notice the user has. The rows stay, marked
 * cleared (and read), so the hourly job still sees each subject as announced and doesn't
 * write the same notices again.
 */
export async function clearAllNotifications(userId: number) {
  await db
    .update(notifications)
    .set({ clearedAt: sql`(datetime('now'))`, readAt: sql`coalesce(${notifications.readAt}, datetime('now'))` })
    .where(and(eq(notifications.userId, userId), isNull(notifications.clearedAt)));
}

