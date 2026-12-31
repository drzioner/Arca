import { sql } from "drizzle-orm";
import {
  type AnySQLiteColumn,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

// ─── Categories ────────────────────────────────────────────────────────────
export const categories = sqliteTable("categories", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  // What the money counts as: "income", "savings" or "" (spending). A group's kind is
  // the default for its categories. (Older rows may hold bill/debt/… — read as spending.)
  group: text("group").notNull().default(""),
  // nodig (need) | schulden (commitment) | willen (want) | sparen (save) — not income; that's `group` instead
  budgetType: text("budget_type"),
  color: text("color"),
  icon: text("icon"),
  // true = seeded from src/config/categories.ts; not editable/deletable in the UI
  isDefault: integer("is_default", { mode: "boolean" }).notNull().default(false),
  // stable identity linking this row to its src/config/categories.ts entry (its `key`
  // field), so config renames update the row instead of creating a duplicate.
  // Null for user-created categories.
  configKey: text("config_key"),
  // A group (Housing, Transport…) holds categories and adds them up; it is never
  // assigned to a transaction, rule or recurring item itself. Groups are top level.
  isGroup: integer("is_group", { mode: "boolean" }).notNull().default(false),
  // The group this category belongs to. Every category that isn't a group has one.
  parentCategoryId: integer("parent_category_id").references((): AnySQLiteColumn => categories.id, { onDelete: "set null" }),
  // Hides this category from the dashboard's "Spending by category" row (e.g. rent,
  // which would otherwise always dominate it) — still shown, and re-includable, from
  // that row's "View all" list.
  excludeFromSpendingRow: integer("exclude_from_spending_row", { mode: "boolean" }).notNull().default(false),
  // Optional "For" tag new and untagged expenses of this category take.
  spendTagId: integer("spend_tag_id").references((): AnySQLiteColumn => spendTags.id, { onDelete: "set null" }),
}, (t) => [
  uniqueIndex("categories_name_group_unique").on(t.name, t.group),
]);

// ─── Merchants ─────────────────────────────────────────────────────────────
// One row per shop/company a transaction was made with. `normalizedKey` is the
// merchant name stripped down to lowercase alphanumerics (see normalizeMerchantKey
// in src/lib/merchant-name.ts) and is what dedupes "Albert Heijn", "ALBERT HEIJN"
// and "albert-heijn" into a single profile. `name` stays the display spelling.
export const merchants = sqliteTable("merchants", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  normalizedKey: text("normalized_key").notNull(),
  // Optional per-merchant presentation overrides. Null = fall back to the
  // transaction's own brand icon / auto-detected brand (see src/lib/auto-brand.ts).
  icon: text("icon"),
  color: text("color"),
  // Tombstone rather than a hard delete: the row has to stay so the auto-derivation
  // (which runs on every import and on boot for unlinked rows) doesn't immediately
  // recreate a merchant the user just deleted. Deleting also unlinks its transactions.
  deleted: integer("deleted", { mode: "boolean" }).notNull().default(false),
  // The merchant's own category: apply-rules files its transactions here when no
  // category rule matches them (a rule with only a name condition, checked last).
  defaultCategoryId: integer("default_category_id").references(() => categories.id, { onDelete: "set null" }),
  createdAt: text("created_at").default(sql`(datetime('now'))`),
}, (t) => [
  uniqueIndex("merchants_normalized_key_unique").on(t.normalizedKey),
]);

// "Recognised by": descriptions that belong to a merchant, checked before the name
// heuristic when a transaction gets its merchant (see src/lib/merchant-patterns.ts).
// match_type: contains | word | exact, as on a category rule.
export const merchantPatterns = sqliteTable("merchant_patterns", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  merchantId: integer("merchant_id").notNull().references(() => merchants.id, { onDelete: "cascade" }),
  pattern: text("pattern").notNull(),
  matchType: text("match_type").notNull().default("contains"),
  createdAt: text("created_at").default(sql`(datetime('now'))`),
}, (t) => [
  uniqueIndex("merchant_patterns_unique").on(t.merchantId, t.pattern),
]);

export type MerchantPattern = typeof merchantPatterns.$inferSelect;

// ─── Transactions ──────────────────────────────────────────────────────────
export const transactions = sqliteTable("transactions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  date: text("date").notNull(), // ISO date string: YYYY-MM-DD
  // expense | income
  direction: text("direction").notNull(),
  // variabel | rekening | sparen | abonnement | schuld | inkomen
  type: text("type").notNull(),
  amount: real("amount").notNull(),
  correctedAmount: real("corrected_amount"),
  description: text("description").notNull(),
  rawDescription: text("raw_description"),
  categoryId: integer("category_id").references(() => categories.id, { onDelete: "cascade" }),
  // The shop/company this transaction was made with. Derived from the description on
  // insert (see src/lib/merchants.ts) and editable per transaction; null when nothing
  // merchant-like could be extracted (e.g. person-to-person transfers).
  merchantId: integer("merchant_id").references(() => merchants.id, { onDelete: "set null" }),
  // true = user assigned by hand; auto-rules will never overwrite
  manuallyCategorized: integer("manually_categorized", { mode: "boolean" }).notNull().default(false),
  // manual | csv_import | bank (Enable Banking sync)
  source: text("source").notNull().default("manual"),
  importHash: text("import_hash").unique(), // dedup CSV imports
  account: text("account"), // "Rekening" column from CSV; null for manual entries
  counterAccount: text("counter_account"), // "Tegenrekening" from CSV; used to detect own-account transfers
  brandIcon: text("brand_icon"),
  brandIconColor: text("brand_icon_color"),
  brandIconBgColor: text("brand_icon_bg_color"),
  notes: text("notes"),
  customName: text("custom_name"),
  // Per-transaction override of the category's budget type (nodig/schulden/willen/sparen).
  // Only applies to this one transaction; the category's own budgetType is untouched.
  budgetTypeOverride: text("budget_type_override"),
  // true = manually marked as own-account transfer (e.g. Google Pay without counter account)
  isManualTransfer: integer("is_manual_transfer", { mode: "boolean" }).notNull().default(false),
  // true = this is a Tikkie/reimbursement received (not real income)
  isReimbursement: integer("is_reimbursement", { mode: "boolean" }).notNull().default(false),
  // true = skip this transaction in budget reports and dashboards
  excludeFromReports: integer("exclude_from_reports", { mode: "boolean" }).notNull().default(false),
  // How much you expect to get back from this expense (other person's share).
  // null = assume full amount (legacy). Set when linking a Tikkie.
  expectedReimbursement: real("expected_reimbursement"),
  // Set (people sharing it, including you) when this one expense is a shared cost —
  // the split dialog's "Others pay me back for this". expectedReimbursement then holds
  // the others' part, which reports subtract in net shared-cost mode before anything
  // is linked (see reimbursedAmountExpr). NULL = not a shared cost.
  sharedWithCount: integer("shared_with_count"),
  // "/uploads/receipts/<file>" for a photographed receipt/invoice, if attached. The file
  // itself lives in the data dir (src/lib/data-dir.ts getReceiptsDir()) and is served by
  // src/app/uploads/receipts/[filename]/route.ts.
  receiptUrl: text("receipt_url"),
  // "/uploads/receipts/<file>" for an official DIAN electronic invoice PDF, stored
  // alongside the receipt photo so both can be attached to the same transaction (1.65.0).
  receiptPdfUrl: text("receipt_pdf_url"),
  // Links this transaction to a savings goal (see `goals` below, goalType = "savings").
  // The transaction's amount is added to or removed from that goal's currentAmount —
  // see src/lib/goal-contributions.ts for the add/remove logic.
  goalId: integer("goal_id").references(() => goals.id, { onDelete: "set null" }),
  // Set when a transaction matches an active recurring item (see src/lib/recurring-match.ts).
  // Drives the auto-assigned category and the recurring item's friendly-name override.
  recurringItemId: integer("recurring_item_id").references(() => recurringItems.id, { onDelete: "set null" }),
  // Manual override for the internal-transfer sub-type (savings/investments/credit_card_payment/
  // cash_advance/loan_received/cash_withdrawal/shared_account/other). Null = derive it from the opposite account's
  // banks.transferKind (see src/lib/internal-transfers.ts effectiveTransferTypeExpr).
  transferType: text("transfer_type"),
  // The other leg when this row is one half of a move between two imported accounts
  // (same amount, opposite direction, close in time; see src/lib/transfer-pairs.ts).
  // Both legs point at each other; a paired row is an internal transfer.
  transferPairId: integer("transfer_pair_id").references((): AnySQLiteColumn => transactions.id, { onDelete: "set null" }),
  // true = the owner said this is not a transfer ("Not a transfer" in the detail panel):
  // overrides every automatic rule (account match, pair) and keeps it out of pairing.
  notTransfer: integer("not_transfer", { mode: "boolean" }).notNull().default(false),
  // The debt this movement belongs to: the money received when it was taken on, or a
  // payment on it. A record for the debt's money trail (src/lib/debt-trail.ts); it never
  // changes the debt's balance.
  debtId: integer("debt_id").references((): AnySQLiteColumn => debts.id, { onDelete: "set null" }),
  // Date the bank booked it (YYYY-MM-DD); `occurredAt` keeps the time when an alert or
  // phone notification supplies one (YYYY-MM-DDTHH:MM), so transfer pairing can match
  // within a few minutes instead of falling back to ±1 day.
  occurredAt: text("occurred_at"),
  // The fingerprint of a bank alert (POST /api/ingest) about money that was recorded
  // already, by a statement or by hand: the alert counts as seen and adds no second row.
  alertFingerprint: text("alert_fingerprint"),
  // A foreign-currency bank alert converted at ingest (POST /api/ingest, USD into a COP
  // household at the official TRM): what the alert said, in its own currency, and the
  // rate that turned it into `amount`. NULL on every domestic row; the detail panel
  // shows the conversion as an estimate from these.
  originalAmount: real("original_amount"),
  originalCurrency: text("original_currency"),
  fxRate: real("fx_rate"),
  fxRateDate: text("fx_rate_date"),
  // The account balance the bank itself reported *after* this transaction ("Saldo na
  // mutatie" / "Resulting balance"), when the import mapped such a column. Null for
  // manual entries and for every import whose file has no balance column.
  //
  // Written once, at import time, exactly as the bank supplied it — never recalculated,
  // never derived from `amount`. That's the whole point: it's the institution's own
  // record of the balance at that moment, which future balance-history, net-worth and
  // forecasting features can trust as ground truth rather than re-deriving from a
  // running sum. Everything reading it must handle null (see the backfill in
  // src/lib/import-rows.ts, which only ever fills a null, never overwrites).
  reportedBalance: real("reported_balance"),
  // The category the AI picked for this transaction in Needs a category ("Ask AI"),
  // kept so a reload shows it again without paying for another call. Only meaningful
  // while the transaction has no category; cleared when it gets one.
  aiSuggestedCategoryId: integer("ai_suggested_category_id").references(() => categories.id, { onDelete: "set null" }),
  // The calendar month (YYYY-MM) this movement's money is available in: the salary paid
  // in the last days of December pays for January. Income uses it automatically or by
  // hand; a spending expense can get one by hand ("Cuenta en") so it counts in another
  // budget month while keeping its real date for balances and reconciliation. Transfers,
  // reimbursements and savings never use it (lib/funding-month.ts). NULL = its own
  // month: legacy rows keep counting by date, and income that funds its own month stays
  // NULL so changing the financial-month start day never moves historical totals.
  fundsMonth: text("funds_month"),
  // true = the owner picked that month by hand ("Disponible en" for income, "Cuenta en"
  // for a spending expense, in the detail panel): it is never recalculated, while an
  // automatic income month is whenever date, category or the recurring link changes
  // (src/lib/funding-month.ts).
  fundsMonthManual: integer("funds_month_manual", { mode: "boolean" }).notNull().default(false),
  // Optional "For" tag: who the expense is for (at most one). Deleted tags leave rows
  // untagged (ON DELETE SET NULL). `spendTagManual` locks in user choices (including
  // clearing by hand) so auto-tagging never overwrites them.
  spendTagId: integer("spend_tag_id").references(() => spendTags.id, { onDelete: "set null" }),
  spendTagManual: integer("spend_tag_manual", { mode: "boolean" }).notNull().default(false),
  spendTagSetAt: text("spend_tag_set_at"),
  // Where an automatic tag came from when a stronger rule may still replace it:
  // "default" or "category". Null for every other tag (lib/spend-tag-rules.ts).
  spendTagSource: text("spend_tag_source"),
  // The tax the receipt itself declared ("TOTAL IMPUESTOS" / "TOTAL IVA"), already
  // included in the saved line totals (1.63.0). Persisted so "IVA incluido" survives
  // closing and reopening the receipt items; cleared when the items are emptied or the
  // receipt photo is replaced or removed. Informational: never changes any total.
  receiptDeclaredTax: real("receipt_declared_tax"),
  // DIAN electronic invoice metadata (CUFE, invoice number, issuer NIT and issue date),
  // read from the QR code or the encrypted PDF (1.64.0). The CUFE detects duplicate invoices.
  receiptCufe: text("receipt_cufe"),
  receiptInvoiceNumber: text("receipt_invoice_number"),
  receiptIssuerNit: text("receipt_issuer_nit"),
  receiptInvoiceDate: text("receipt_invoice_date"),
  createdAt: text("created_at").default(sql`(datetime('now'))`),
}, (t) => [
  index("idx_transactions_receipt_cufe").on(t.receiptCufe).where(sql`${t.receiptCufe} IS NOT NULL`),
]);

// ─── Spend tags ("For" / "Para" / "Voor") ──────────────────────────────────
// Household-editable list saying who an expense is for (e.g. Household, Person A,
// Person B). Purely informational: never changes balances, budgets or reports totals.
export const spendTags = sqliteTable("spend_tags", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  color: text("color"),
  position: integer("position").notNull().default(0),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
});
export type SpendTag = typeof spendTags.$inferSelect;
export type NewSpendTag = typeof spendTags.$inferInsert;

export const transactionSplits = sqliteTable("transaction_splits", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  transactionId: integer("transaction_id")
    .notNull()
    .references(() => transactions.id, { onDelete: "cascade" }),
  amount: real("amount").notNull(),
  categoryId: integer("category_id").references(() => categories.id, { onDelete: "set null" }),
  // Optional per-split "For" tag; null inherits the parent transaction's spendTagId.
  spendTagId: integer("spend_tag_id").references(() => spendTags.id, { onDelete: "set null" }),
  position: integer("position").notNull().default(0),
  createdAt: text("created_at").default(sql`(datetime('now'))`),
});

// ─── Reimbursements ─────────────────────────────────────────────────────────
// Links an incoming Tikkie (reimbursementTransactionId) to the original
// expense it partially or fully covers (originalTransactionId).
export const reimbursements = sqliteTable("reimbursements", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  reimbursementTransactionId: integer("reimbursement_transaction_id")
    .notNull().references(() => transactions.id, { onDelete: "cascade" }),
  originalTransactionId: integer("original_transaction_id")
    .notNull().references(() => transactions.id, { onDelete: "cascade" }),
  amount: real("amount").notNull(),
  createdAt: text("created_at").default(sql`(datetime('now'))`),
});

// ─── Recurring items ────────────────────────────────────────────────────────
export const recurringItems = sqliteTable("recurring_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  // bill | debt | subscription | income | savings | plan
  type: text("type").notNull(),
  // What one charge costs. A variable item (amountMode) stores the middle of its range
  // here; read its estimate through lib/recurring-estimate.ts instead.
  amount: real("amount"),
  // "fixed": `amount` is the amount. "variable": only the range matchAmountMin–Max is
  // known; it matches the payment, and an unpaid month is an estimate (lib/amount-mode.ts).
  amountMode: text("amount_mode").notNull().default("fixed"),
  // daily | weekly | four_weekly | every_30_days | monthly | quarterly | semiannual | yearly | once
  frequency: text("frequency").notNull().default("monthly"),
  dueDay: integer("due_day"), // day of month (1-31); derived from startDate's day when set
  // Period: the recurrence's start (anchor/first due date) and an optional end date.
  // Once endDate has passed the item is auto-disabled (see syncRecurringLifecycle) and
  // shows under Archived in Settings › Recurring.
  startDate: text("start_date"), // ISO date YYYY-MM-DD
  endDate: text("end_date"),     // ISO date YYYY-MM-DD, optional
  categoryId: integer("category_id").references(() => categories.id, { onDelete: "cascade" }),
  // nodig | schulden | willen | sparen
  budgetType: text("budget_type"),
  active: integer("active", { mode: "boolean" }).notNull().default(true),
  // Switched off by the user (Pause, or the editor's Active switch): the date lifecycle
  // never switches it back on, and Settings › Recurring lists it under Archived.
  paused: integer("paused", { mode: "boolean" }).notNull().default(false),
  notes: text("notes"),
  icon: text("icon"),
  iconColor: text("icon_color"),
  matchPattern: text("match_pattern"),
  // More names the same item goes by (a bank renamed the payee): a JSON array of
  // strings, matched exactly like matchPattern (same whole-word and amount rules), so the
  // old and new name both link. NULL = none. Read through recurringItemPatterns.
  altMatchPatterns: text("alt_match_patterns"),
  // true = the pattern must appear as a whole word ("NS" doesn't match "NSPCC"),
  // false (default) = plain "contains". Same semantics as categoryRules.nameWholeWord.
  matchWholeWord: integer("match_whole_word", { mode: "boolean" }).notNull().default(false),
  matchAmount: real("match_amount"), // exact-amount mode: also require this amount to match
  // "between" (range) amount mode: match when the amount falls within [min, max]. When either
  // is set it takes precedence over matchAmount. Both null → no amount constraint.
  matchAmountMin: real("match_amount_min"),
  matchAmountMax: real("match_amount_max"),
  // Overrides friendlyNames.ts / raw description for every transaction this item matches.
  friendlyName: text("friendly_name"),
  // "manual" (user-created) | "auto" (created by the recurring detector).
  source: text("source").notNull().default("manual"),
  // Stable dedupe/suppression key for auto items: `normalizedPattern|amountBucket`.
  signature: text("signature"),
  // Soft-delete for auto items: a dismissed false positive stays as a row (so detection's
  // suppression guard never recreates it) but is inactive and hidden from the active list.
  dismissed: integer("dismissed", { mode: "boolean" }).notNull().default(false),
  // ── Shared costs ──────────────────────────────────────────────────────────
  // A bill you pay in full but share with others (housemates, family): `amount` stays the
  // gross charge that actually leaves the account — cash flow, the forecast and the bill
  // tracker always use that — while `sharedReimbursedAmount` is the part that comes back
  // to you. Reports subtract it so a category shows your real share, but only when the
  // shared_cost_mode setting is "net" (see getSharedCostMode). NULL = not a shared cost.
  sharedReimbursedAmount: real("shared_reimbursed_amount"),
  // People sharing the cost, including you. Display + the "Split evenly" helper only;
  // no calculation depends on it, so an even split that isn't exactly even still works.
  sharedWithCount: integer("shared_with_count"),
  // Set on the *incoming* recurrence (the housemates' monthly payback): transactions it
  // matches are stamped transactions.isReimbursement, which every income total excludes.
  // The item stays type "income" so the forecast still projects the money arriving.
  isReimbursement: integer("is_reimbursement", { mode: "boolean" }).notNull().default(false),
  // ── Payment plans (type "plan") ───────────────────────────────────────────
  // A one-off cost paid off in parts (the dentist in three instalments). The editor
  // asks for the total and the number of parts; `amount` stores one part and `endDate`
  // the last part's date, so every surface that knows a recurring bill (forecast,
  // upcoming, budget, matching, paid marks) handles a plan without special cases.
  // Progress is derived from the parts paid (see lib/payment-plan-progress.ts).
  planTotal: real("plan_total"),
  planParts: integer("plan_parts"),
  // When the money of the movements this item matches is available (lib/funding-month.ts):
  // "automatic" (the income-funding window, stored as NULL), "same_month" or
  // "next_month". NULL = automatic. Two people can be paid on different schedules.
  fundingMode: text("funding_mode"),
  // Optional default "For" tag for new expenses linked to this recurring item.
  spendTagId: integer("spend_tag_id").references(() => spendTags.id, { onDelete: "set null" }),
});

// ─── Recurring suggestions ──────────────────────────────────────────────────
// What the recurring detector (src/lib/recurring-detect/) found, waiting for the user:
// Accept turns one into a recurring item, "Not a bill" keeps the row as `rejected` so
// the same series (same signature) never comes back. See lib/recurring-suggestions.ts.
export const recurringSuggestions = sqliteTable("recurring_suggestions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // counterparty + direction (+ amount band): see detectRecurring
  signature: text("signature").notNull().unique(),
  // The counterparty and direction alone ("m12:expense"): a run re-tests every
  // pending suggestion of the groups it looked at.
  groupKey: text("group_key").notNull(),
  // pending | accepted | rejected
  status: text("status").notNull().default("pending"),
  name: text("name").notNull(),
  type: text("type").notNull(),
  frequency: text("frequency").notNull(),
  dueDay: integer("due_day"),
  startDate: text("start_date"),
  amount: real("amount"),
  amountMin: real("amount_min"),
  amountMax: real("amount_max"),
  matchPattern: text("match_pattern").notNull(),
  matchAmount: real("match_amount"),
  matchAmountMin: real("match_amount_min"),
  matchAmountMax: real("match_amount_max"),
  budgetType: text("budget_type"),
  merchantId: integer("merchant_id").references(() => merchants.id, { onDelete: "set null" }),
  occurrences: integer("occurrences").notNull().default(0),
  firstDate: text("first_date"),
  lastDate: text("last_date"),
  confidence: real("confidence").notNull().default(0),
  curated: integer("curated", { mode: "boolean" }).notNull().default(false),
  // JSON array of the transaction ids the series was built from.
  transactionIds: text("transaction_ids"),
  // The recurring item it became (accepted), or — for the migration pass — the earlier
  // auto-detected item it was made from.
  recurringItemId: integer("recurring_item_id").references(() => recurringItems.id, { onDelete: "set null" }),
  // true = an earlier auto-detected item that failed the new tests (the migration pass).
  wasActive: integer("was_active", { mode: "boolean" }).notNull().default(false),
  createdAt: text("created_at").default(sql`(datetime('now'))`),
  updatedAt: text("updated_at").default(sql`(datetime('now'))`),
});

// ─── Goals ───────────────────────────────────────────────────────────────────
// Combined budgeting + savings goals surfaced on /goals. The savings ones are the only
// goals the plan and the forecast read (savings_goals, from before this table, was moved
// here once: lib/savings-goals-migration.ts).
// `goalType` distinguishes an expense goal (a spending cap to stay under) from a
// savings goal (a target to build up to).
export const goals = sqliteTable("goals", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  goalType: text("goal_type").notNull(), // expense | savings
  name: text("name").notNull(),
  targetAmount: real("target_amount").notNull().default(0),
  currentAmount: real("current_amount").notNull().default(0),
  monthlyContribution: real("monthly_contribution"),
  categoryId: integer("category_id").references(() => categories.id, { onDelete: "set null" }),
  recurrence: text("recurrence").notNull().default("none"), // none | weekly | monthly | yearly
  startDate: text("start_date"),
  endDate: text("end_date"),
  color: text("color"),
  icon: text("icon"),
  active: integer("active", { mode: "boolean" }).notNull().default(true),
  createdAt: text("created_at").default(sql`(datetime('now'))`),
});

// ─── Category rules ─────────────────────────────────────────────────────────
export const categoryRules = sqliteTable("category_rules", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  categoryId: integer("category_id").notNull().references(() => categories.id, { onDelete: "cascade" }),
  namePattern: text("name_pattern"),     // match against transaction description (optional)
  nameWildcard: integer("name_wildcard", { mode: "boolean" }).notNull().default(true), // true = contains, false = exact
  nameWholeWord: integer("name_whole_word", { mode: "boolean" }).notNull().default(false), // true = whole word boundary match
  amount: real("amount"),                // match exact amount (optional)
  amountMin: real("amount_min"),         // range match: lower bound (optional)
  amountMax: real("amount_max"),         // range match: upper bound (optional)
  direction: text("direction"),          // "income" | "expense" | null (null = both)
  bankId: integer("bank_id").references(() => banks.id, { onDelete: "set null" }), // restrict to specific bank account (optional)
  createdAt: text("created_at").default(sql`(datetime('now'))`),
});

// ─── Budget targets ────────────────────────────────────────────────────────
export const budgetTargets = sqliteTable("budget_targets", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  year: integer("year").notNull(),
  month: integer("month").notNull(), // 1-12
  categoryId: integer("category_id").references(() => categories.id, { onDelete: "cascade" }),
  targetAmount: real("target_amount").notNull(),
});

// ─── Overall budget ──────────────────────────────────────────────────────────
// A single active overall spending budget for the current period. The amount is the
// overall limit; category-level budgets continue to live in `budgetTargets` (defaults,
// year=0/month=0) and their sum is what the portal calls "allocated". `startDay` is a
// day-of-month (1–28) for monthly budgets or a day-of-week (0=Sun … 6=Sat) for weekly.
export const budgets = sqliteTable("budgets", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  amount: real("amount").notNull(),
  period: text("period").notNull().default("monthly"), // 'weekly' | 'monthly'
  startDay: integer("start_day").notNull().default(1),
  active: integer("active", { mode: "boolean" }).notNull().default(true),
  createdAt: text("created_at").default(sql`(datetime('now'))`),
});

// ─── Debts ──────────────────────────────────────────────────────────────────
export const debts = sqliteTable("debts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  // "owe"  = money you owe someone else (a debt to pay off).
  // "owed" = money someone owes you (incoming). Same fields/payoff model, framed
  // as incoming, and netted against "owe" totals in the debts overview.
  direction: text("direction").notNull().default("owe"),
  startingBalance: real("starting_balance").notNull(),
  // Optional true original amount (e.g. the loan's original size), when it's larger
  // than startingBalance because tracking began after some of it was already paid
  // off. Null = keep the old behavior (startingBalance is treated as the total).
  originalAmount: real("original_amount"),
  minimumPayment: real("minimum_payment").notNull().default(0),
  // Optional annual nominal interest percentage (e.g. 4.5 for 4.5%). Null = no interest,
  // which keeps the original flat balance ÷ payment payoff maths — see lib/debt-interest.ts.
  interestRate: real("interest_rate"),
  startMonth: text("start_month").notNull(), // YYYY-MM (kept in sync with startDate's month for month-based payoff maths)
  // Full start date (YYYY-MM-DD) — the editable, day-precise start, mirrored to/from any
  // linked recurring bill's startDate. startMonth is always this value's leading YYYY-MM.
  startDate: text("start_date"),
  // The date `startingBalance` was actually true (YYYY-MM-DD). Distinct from startDate,
  // which is when the debt *began*: entering a real origin date used to make the app
  // back-calculate payments nobody had recorded and silently shrink the balance. New
  // debts default this to today, so what you type is what you owe. Null reads as
  // startDate — see debtBalanceDate in app/debts/debt-shared.ts.
  balanceDate: text("balance_date"),
  endMonth: text("end_month"), // YYYY-MM — optional payoff/payout target, drives the auto-computed monthly amount
  // Contracted term in monthly instalments, when the owner set one. Null keeps the
  // pre-terms behaviour (endMonth/amount arithmetic). See lib/debt-terms.ts.
  termMonths: integer("term_months"),
  // Fixed amount of insurance and other charges included in the monthly payment. Only
  // the payment minus these charges services interest and principal; the rest of the
  // payment never lowers the balance. 0 for every debt from before this column.
  monthlyCharges: real("monthly_charges").notNull().default(0),
  // The bank's own "pago total" for reconciliation: shown next to the computed
  // instalment, never used to calculate anything.
  reportedPayment: real("reported_payment"),
  // YYYY-MM of the first instalment, when it isn't the month after the balance date. The
  // schedule, payoff date and linked bills start there. Null = the original convention.
  firstPaymentMonth: text("first_payment_month"),
  // "fixed" | "variable": a variable rate is updated as the lender moves it, and its
  // projections are estimates.
  rateType: text("rate_type").notNull().default("fixed"),
  // Rates that applied before the current one: JSON [{until: "YYYY-MM", rate}], so a rate
  // change doesn't rewrite the months before it (see withNewRate in lib/debt-terms.ts).
  rateHistory: text("rate_history"),
  // "fixed" | "constant_capital" | "irregular", see INSTALMENT_TYPES in lib/debt-terms.ts.
  instalmentType: text("instalment_type").notNull().default("fixed"),
  // The credit card account this is the debt of, so it counts once (lib/card-debts.ts).
  bankId: integer("bank_id").references((): AnySQLiteColumn => banks.id, { onDelete: "set null" }),
  color: text("color"),
  icon: text("icon"),
  notes: text("notes"),
  // A person entry created by saying "I lent it" or "they lent it to me": everything it
  // holds comes from its movements (lib/personal-loans.ts). Settling it, or typing a
  // balance on it, turns it into an ordinary debt.
  fromMovements: integer("from_movements", { mode: "boolean" }).notNull().default(false),
});

// ─── Debt ↔ Category (many-to-many) ─────────────────────────────────────────
// Debts are linked to the recurring bills that pay them off — payoff progress is
// derived from those bills' paid-months history (see app/debts/page.tsx). This
// replaced the older debt_categories link (summing transactions in linked
// categories), which is no longer used.
export const debtRecurring = sqliteTable("debt_recurring", {
  debtId: integer("debt_id").notNull().references(() => debts.id, { onDelete: "cascade" }),
  recurringItemId: integer("recurring_item_id").notNull().references(() => recurringItems.id, { onDelete: "cascade" }),
});

// Files attached to a debt (contract, insurance policy, statements): stored under the
// data dir next to receipts, with only metadata in SQLite. See src/lib/debt-documents.ts.
export const debtDocuments = sqliteTable("debt_documents", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  debtId: integer("debt_id").notNull().references(() => debts.id, { onDelete: "cascade" }),
  filename: text("filename").notNull(), // generated safe name on disk, never the upload's
  originalName: text("original_name").notNull(),
  mimeType: text("mime_type").notNull(),
  size: integer("size").notNull(),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
});
export type DebtDocument = typeof debtDocuments.$inferSelect;

// ─── Debt payments ───────────────────────────────────────────────────────────
// Payments recorded on a debt by hand, from Plan › Debts. "extra": an extra or lump-sum
// payment that comes off the balance on its date (see debtBalance). "minimum": this
// month's minimum marked as paid for a debt no recurring bill pays, a status only (the
// unlinked payoff model already counts every scheduled minimum).
export const debtPayments = sqliteTable("debt_payments", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  debtId: integer("debt_id").notNull().references(() => debts.id, { onDelete: "cascade" }),
  kind: text("kind").notNull().default("extra"), // extra | minimum
  date: text("date").notNull(), // YYYY-MM-DD
  amount: real("amount").notNull(),
  note: text("note"),
  createdAt: text("created_at").default(sql`(datetime('now'))`),
});

// ─── Bank payoff values ──────────────────────────────────────────────────────
// What the bank showed as a loan's "pago total" on a date, typed by the owner. The
// latest one is rolled forward to today (lib/debt-bank-value.ts); one per debt and day.
export const debtBankValues = sqliteTable("debt_bank_values", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  debtId: integer("debt_id").notNull().references(() => debts.id, { onDelete: "cascade" }),
  date: text("date").notNull(), // YYYY-MM-DD
  amount: real("amount").notNull(),
  createdAt: text("created_at").default(sql`(datetime('now'))`),
});

// ─── Card statements ─────────────────────────────────────────────────────────
export const cardStatements = sqliteTable("card_statements", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  bankId: integer("bank_id").notNull().references(() => banks.id, { onDelete: "cascade" }),
  cutDate: text("cut_date").notNull(), // YYYY-MM-DD
  periodFrom: text("period_from"),
  payByDate: text("pay_by_date").notNull(),
  totalPayment: real("total_payment").notNull(),
  minimumPayment: real("minimum_payment"),
  creditLimit: real("credit_limit"),
  available: real("available"),
  instalments: text("instalments").notNull().default("[]"), // DeferredPurchase[] as JSON
  createdAt: text("created_at").default(sql`(datetime('now'))`),
});

// ─── App settings ────────────────────────────────────────────────────────────
export const appSettings = sqliteTable("app_settings", {
  key: text("key").primaryKey(),
  value: text("value"),
});

export const financialMonthOverrides = sqliteTable("financial_month_overrides", {
  month: text("month").primaryKey(), // YYYY-MM
  startDay: integer("start_day").notNull(), // 1-28
  createdAt: text("created_at").default(sql`(datetime('now'))`),
});

// ─── Goal month overrides ─────────────────────────────────────────────────────
// Per-goal, per-month contribution override. Does not touch monthlyContribution.
export const goalMonthOverrides = sqliteTable("goal_month_overrides", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  goalId: integer("goal_id").notNull().references(() => goals.id, { onDelete: "cascade" }),
  month: text("month").notNull(), // YYYY-MM
  overrideAmount: real("override_amount").notNull(),
}, (t) => [
  uniqueIndex("goal_month_overrides_goal_month_unique").on(t.goalId, t.month),
]);

// ─── Prognose overrides ───────────────────────────────────────────────────────
export const prognoseOverrides = sqliteTable("prognose_overrides", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  recurringItemId: integer("recurring_item_id").notNull().references(() => recurringItems.id, { onDelete: "cascade" }),
  month: text("month").notNull(), // YYYY-MM
  amount: real("amount").notNull(),
});

// ─── Variable prognose overrides ──────────────────────────────────────────────
// Per-category, per-month budget override specifically for the prognose page.
// Overrides the budget target from budgetTargets for projection purposes only.
export const variablePrognoseOverrides = sqliteTable("variable_prognose_overrides", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  categoryId: integer("category_id").notNull().references(() => categories.id, { onDelete: "cascade" }),
  month: text("month").notNull(), // YYYY-MM
  overrideAmount: real("override_amount").notNull(),
});

// ─── Banks ──────────────────────────────────────────────────────────────────
export const banks = sqliteTable("banks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  accountNumber: text("account_number").unique(), // from CSV "Rekening"; null = custom bank
  displayName: text("display_name"),
  icon: text("icon"),   // account glyph shown in the edit sheet / accounts overview
  color: text("color"), // accent color for the glyph + dialog wash
  cardType: text("card_type"), // "debitcard" | "savings" | "low_deposit" | "creditcard" | "cash" | null (no type yet: "Sin tipo")
  expirationDate: text("expiration_date"), // YYYY-MM-DD, when the plastic card expires
  // Manually-set opening balance for this account, e.g. the balance at the moment a
  // CSV import first introduced it (import history rarely goes back to account opening).
  // Added to the transaction-derived balance for display; never included in reports,
  // budgets, or any spending calculation — those stay transaction-only.
  startingBalance: real("starting_balance"),
  startingDate: text("starting_date"), // ISO date YYYY-MM-DD
  // Whether that balance already holds the movements of startingDate (null: it does, as
  // before this column), and the last movement there was when it was set: one of that day
  // recorded later, other than by a statement import, came after the balance was read.
  startingIncludesDay: integer("starting_includes_day", { mode: "boolean" }),
  startingAfterId: integer("starting_after_id"),
  // Tags this account's "kind" for auto-detecting internal-transfer sub-types: when a
  // transfer's opposite account has this set, the transfer inherits it (see
  // transactions.transferType / src/lib/internal-transfers.ts effectiveTransferTypeExpr).
  // savings | investments | credit_card_payment | cash_withdrawal | shared_account | other
  transferKind: text("transfer_kind"),
  // Other names this account shows up under in transactions (a JSON array of strings),
  // e.g. "Revolut**4527" for the card payments that top it up. Money to or from a row
  // that names it is an internal transfer (see src/lib/internal-transfers.ts).
  matchNames: text("match_names"),
  // Optional holder: one household member, or null for a joint account (no holder).
  // Informational only: never filters or changes permissions.
  holderUserId: integer("holder_user_id").references((): AnySQLiteColumn => users.id, { onDelete: "set null" }),
  // Net worth counts every account unless the owner turned it off; includeInNetWorth says
  // the same for rows saved from the dialog, but defaulted to off for imported accounts,
  // so it is netWorthExcluded that is read.
  includeInNetWorth: integer("include_in_net_worth", { mode: "boolean" }).notNull().default(false),
  netWorthExcluded: integer("net_worth_excluded", { mode: "boolean" }).notNull().default(false),
  // How far below zero the bank lets this account go, as a positive amount (500 = the
  // account may reach −500). Null = no overdraft. The forecast only calls a dip a
  // shortfall once it passes the combined limit; whether the unused room also counts as
  // money you can spend is the overdraft_mode setting (see getOverdraftMode).
  overdraftLimit: real("overdraft_limit"),
  // Credit cards only. The credit limit is information: unlike overdraftLimit it never
  // counts as room below zero in the forecast.
  creditLimit: real("credit_limit"),
  statementDay: integer("statement_day"), // 1–31, the day the statement closes
  paymentDueDay: integer("payment_due_day"), // 1–31, clamped to the month's length
  createdAt: text("created_at").default(sql`(datetime('now'))`),
});

export type Bank = typeof banks.$inferSelect;
export type NewBank = typeof banks.$inferInsert;

// The balance the bank itself gave for an account at the end of a day: a statement's
// closing balance, a card statement's total to pay (below zero, as owed), an alert's
// figure. Only compared with Arca's own (lib/reported-balances.ts), never used as it.
export const bankReportedBalances = sqliteTable("bank_reported_balances", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  bankId: integer("bank_id").notNull().references(() => banks.id, { onDelete: "cascade" }),
  date: text("date").notNull(), // YYYY-MM-DD
  balance: real("balance").notNull(),
  source: text("source"), // "alert" | "statement"
  occurredAt: text("occurred_at"), // an alert's YYYY-MM-DDTHH:MM
  createdAt: text("created_at").default(sql`(datetime('now'))`),
}, (t) => [
  uniqueIndex("bank_reported_balances_bank_date_unique").on(t.bankId, t.date),
]);

// What a credit card costs (Plan › Debts › What will it cost me?), one row per card, see
// src/lib/card-cost.ts. Rates are E.A. percentages as the bank quotes them; null means not
// known, 0 no interest. Only used to simulate: nothing here changes a balance.
export const cardCosts = sqliteTable("card_costs", {
  bankId: integer("bank_id").primaryKey().references(() => banks.id, { onDelete: "cascade" }),
  rateSingle: real("rate_single"), // a purchase in one instalment
  rateDeferred: real("rate_deferred"), // a purchase in two or more
  rateAdvance: real("rate_advance"),
  rateTransfer: real("rate_transfer"), // balance transfer
  rateLate: real("rate_late"),
  advanceFees: text("advance_fees"), // JSON AdvanceFees: pesos per channel
  monthlyFee: real("monthly_fee"),
  method: text("method", { enum: ["fixed", "constant_capital"] }).notNull().default("constant_capital"),
  updatedOn: text("updated_on").notNull(), // YYYY-MM-DD
});

// ─── Bank connections (Enable Banking) ──────────────────────────────────────
// One consent at one bank (an Enable Banking session), valid until `validUntil` (at
// most 180 days). Its accounts are linked to rows in `banks`; a sync pulls their
// transactions through the CSV import path — see src/lib/bank-sync.ts.
export const bankConnections = sqliteTable("bank_connections", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  aspspName: text("aspsp_name").notNull(),
  aspspCountry: text("aspsp_country").notNull(),
  sessionId: text("session_id").notNull().unique(),
  validUntil: text("valid_until").notNull(), // ISO timestamp from the API
  // active | expired (the bank said the consent is gone; reconnect to renew)
  status: text("status").notNull().default("active"),
  lastSyncedAt: text("last_synced_at"), // ISO timestamp of the last finished sync
  lastResult: text("last_result"), // JSON BankSyncSummary of the last sync
  // YYYY-MM-DD: sync nothing dated before it (the first sync asks the bank from here
  // instead of as far back as it goes); null = all the history the bank gives.
  importFrom: text("import_from"),
  createdAt: text("created_at").default(sql`(datetime('now'))`),
});

export const bankConnectionAccounts = sqliteTable("bank_connection_accounts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  connectionId: integer("connection_id").notNull().references(() => bankConnections.id, { onDelete: "cascade" }),
  accountUid: text("account_uid").notNull(), // Enable Banking's per-session account id
  iban: text("iban"),
  name: text("name"),
  currency: text("currency"),
  // Enable Banking's cash_account_type (ISO 20022: CACC, SVGS, CARD, …) as the bank sent
  // it; "" once asked for on a sync and the bank gave none. Sets banks.cardType on link
  // (cardTypeForCashAccountType in enable-banking/map.ts).
  cashAccountType: text("cash_account_type"),
  // The account in Centje its transactions are filed under; null = not synced.
  bankId: integer("bank_id").references(() => banks.id, { onDelete: "set null" }),
  // true once the user confirmed the mapping (bankId null then means "skip it").
  mapped: integer("mapped", { mode: "boolean" }).notNull().default(false),
  lastSyncedDate: text("last_synced_date"), // YYYY-MM-DD of the newest row seen
}, (t) => [
  uniqueIndex("bank_connection_accounts_uid").on(t.connectionId, t.accountUid),
]);

export type BankConnection = typeof bankConnections.$inferSelect;
export type BankConnectionAccount = typeof bankConnectionAccounts.$inferSelect;

// ─── Import profiles ──────────────────────────────────────────────────────────
// A saved column mapping for a CSV header shape that none of the built-in bank
// parsers (src/lib/bank-parsers) recognise. Once a user maps an unrecognized bank's
// export once, later imports with the same header signature auto-apply it instead
// of asking again — see src/lib/import-profiles.ts.
export const importProfiles = sqliteTable("import_profiles", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  label: text("label").notNull(),
  // Normalized, joined header row — used to recognise "this is the same bank again".
  headerSignature: text("header_signature").notNull().unique(),
  mapping: text("mapping").notNull(), // JSON-encoded ColumnMapping
  createdAt: text("created_at").default(sql`(datetime('now'))`),
});

export type ImportProfile = typeof importProfiles.$inferSelect;

// ─── Vermogen accounts ───────────────────────────────────────────────────────
// Accounts kept by hand (not imported): their value is typed in, for net worth. They
// are also recognised in the imported transactions, by account number or other names:
// money to or from a savings, investment or checking account kept by hand is an
// internal transfer; money into a joint account is spending (see
// src/lib/internal-transfers.ts and src/lib/joint-accounts.ts). Importing an account
// with the same number turns it into a bank account (src/lib/import-rows.ts).
// Types: spaarrekening | beleggingen | betaalrekening | gezamenlijk | bezitting
export const vermogenAccounts = sqliteTable("vermogen_accounts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  type: text("type").notNull(), // spaarrekening | beleggingen | betaalrekening | gezamenlijk | bezitting
  // 0 with no lastUpdated = no balance entered yet.
  value: real("value").notNull().default(0),
  icon: text("icon"), // account glyph shown in the edit sheet / accounts overview
  color: text("color"),
  notes: text("notes"),
  lastUpdated: text("last_updated"), // ISO date YYYY-MM-DD
  active: integer("active", { mode: "boolean" }).notNull().default(true),
  includeInNetWorth: integer("include_in_net_worth", { mode: "boolean" }).notNull().default(true),
  // IBAN or the number the bank shows in descriptions (e.g. M58896551), normalized.
  accountNumber: text("account_number"),
  // Other names it shows up under in transactions (a JSON array of strings).
  matchNames: text("match_names"),
  createdAt: text("created_at").default(sql`(datetime('now'))`),
});
export type VermogenAccount = typeof vermogenAccounts.$inferSelect;
export type NewVermogenAccount = typeof vermogenAccounts.$inferInsert;

// ─── Vermogen account values ─────────────────────────────────────────────────
// The values a hand-kept account (investments, a car) has had, one row per update made
// from Insights › Net worth › Update balances, so the net worth chart can show the
// step and "What changed" can say by how much. The account's own value/last_updated
// stay the current truth; see manualHistory in src/lib/net-worth-history.ts.
export const vermogenAccountValues = sqliteTable("vermogen_account_values", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  accountId: integer("account_id").notNull().references(() => vermogenAccounts.id, { onDelete: "cascade" }),
  date: text("date").notNull(), // ISO date YYYY-MM-DD
  value: real("value").notNull(),
  createdAt: text("created_at").default(sql`(datetime('now'))`),
});
export type VermogenAccountValue = typeof vermogenAccountValues.$inferSelect;

// ─── Bill payments ────────────────────────────────────────────────────────────
// Manual "mark as paid" overrides for recurring items, one row per (item, month).
// Auto-matching (recurringItems.matchPattern/matchAmount against transactions) stays
// the primary source of truth for paid status; a row here means the user manually
// marked/unmarked that month, which always wins over the auto-match result.
export const billPayments = sqliteTable("bill_payments", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  recurringItemId: integer("recurring_item_id").notNull().references(() => recurringItems.id, { onDelete: "cascade" }),
  month: text("month").notNull(), // financial month, YYYY-MM
  transactionId: integer("transaction_id").references(() => transactions.id, { onDelete: "set null" }),
  amount: real("amount"),
  paidAt: text("paid_at").default(sql`(datetime('now'))`),
}, (t) => [
  uniqueIndex("bill_payments_item_month_unique").on(t.recurringItemId, t.month),
]);
export type BillPayment = typeof billPayments.$inferSelect;
export type NewBillPayment = typeof billPayments.$inferInsert;

// ─── Bill skips ───────────────────────────────────────────────────────────────
// "Skip October" on a savings transfer: this month's occurrence is left out of every
// list total, Safe to spend and the forecast, one row per (item, financial month). The
// item itself keeps running; the next month is untouched.
export const billSkips = sqliteTable("bill_skips", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  recurringItemId: integer("recurring_item_id").notNull().references(() => recurringItems.id, { onDelete: "cascade" }),
  month: text("month").notNull(), // financial month, YYYY-MM
  createdAt: text("created_at").default(sql`(datetime('now'))`),
}, (t) => [
  uniqueIndex("bill_skips_item_month_unique").on(t.recurringItemId, t.month),
]);
export type BillSkip = typeof billSkips.$inferSelect;

// ─── Net worth snapshots ──────────────────────────────────────────────────────
// One row per calendar day, recorded automatically when the Reports page is
// visited. Powers the net worth trend chart — without this there is no
// historical net worth data, only the current live total.
export const netWorthSnapshots = sqliteTable("net_worth_snapshots", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  date: text("date").notNull().unique(), // ISO date YYYY-MM-DD
  netWorth: real("net_worth").notNull(),
  totalAssets: real("total_assets").notNull(),
  totalDebt: real("total_debt").notNull(),
  createdAt: text("created_at").default(sql`(datetime('now'))`),
});
export type NetWorthSnapshot = typeof netWorthSnapshots.$inferSelect;
export type NewNetWorthSnapshot = typeof netWorthSnapshots.$inferInsert;

// ─── Financial health snapshots ───────────────────────────────────────────────
// One row per financial month (YYYY-MM), keyed by month so there is exactly one
// entry per month no matter how often it's recorded. The row for the month in
// progress is refreshed on each visit; once the month rolls over its final value
// is left frozen. Powers the Health tab's trend chart and month table — without
// this there is no history, only the live score.
export const financialHealthSnapshots = sqliteTable("financial_health_snapshots", {
  month: text("month").primaryKey(), // financial month, YYYY-MM
  score: real("score").notNull(),
  netWorth: real("net_worth"),
  savingsRate: real("savings_rate"), // 0–1, null when it couldn't be measured
  // JSON: { [categoryKey]: points } — kept so a future breakdown-over-time view
  // doesn't need a schema change (nothing reads it yet).
  breakdown: text("breakdown"),
  updatedAt: text("updated_at").default(sql`(datetime('now'))`),
});
export type FinancialHealthSnapshot = typeof financialHealthSnapshots.$inferSelect;
export type NewFinancialHealthSnapshot = typeof financialHealthSnapshots.$inferInsert;

// ─── Users ──────────────────────────────────────────────────────────────────
export const users = sqliteTable("users", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  email: text("email").notNull(),
  name: text("name").notNull(),
  // Split profile fields collected during onboarding. `name` stays populated as
  // "First Last" for compatibility with existing code that reads users.name.
  firstName: text("first_name"),
  lastName: text("last_name"),
  birthday: text("birthday"), // ISO date string: YYYY-MM-DD
  passwordHash: text("password_hash").notNull(),
  isAdmin: integer("is_admin", { mode: "boolean" }).notNull().default(false),
  avatarUrl: text("avatar_url"),
  // TOTP (Google Authenticator) MFA. totpSecret must stay reversible (base32 plaintext) to
  // compute codes, so unlike passwordHash it can't be bcrypt-hashed — set on enrollment
  // start, kept even before totpEnabled flips true (confirmTotpEnrollmentAction verifies a
  // code against it first). totpBackupCodes is a JSON array of bcrypt hashes, single-use.
  totpSecret: text("totp_secret"),
  totpEnabled: integer("totp_enabled", { mode: "boolean" }).notNull().default(false),
  totpBackupCodes: text("totp_backup_codes"),
  // Unused since the sign-in background picker was removed; kept so existing databases
  // need no migration.
  // Null = use the default preset. Per-user rather than app-wide so family members
  // sharing one install can each pick their own.
  authBackground: text("auth_background"),
  // Set only when the onboarding wizard's final "Finish" step completes — the account
  // row itself is created much earlier (leaving the password step), so this is the only
  // reliable "is onboarding actually done" signal (see src/app/register/page.tsx and
  // src/app/api/onboarding/finish/route.ts). Defaults true so the ALTER TABLE migration
  // that adds this column marks every pre-existing user (who onboarded before this
  // column existed) as already complete.
  onboardingComplete: integer("onboarding_complete", { mode: "boolean" }).notNull().default(true),
  // Tips and page tours: what this account has seen and its two switches, as JSON
  // (lib/guide.ts GuideState). Per account rather than per browser, so each tip and tour
  // shows once on all devices. Null = nothing seen yet, both switches on.
  guideState: text("guide_state"),
  createdAt: text("created_at").default(sql`(datetime('now'))`),
}, (t) => [
  uniqueIndex("users_email_unique").on(t.email),
]);

// ─── Sessions ───────────────────────────────────────────────────────────────
export const sessions = sqliteTable("sessions", {
  id: text("id").primaryKey(), // random session token, generated in app code
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  expiresAt: text("expires_at").notNull(),
  createdAt: text("created_at").default(sql`(datetime('now'))`),
});

// ─── MFA challenges ───────────────────────────────────────────────────────────
// Short-lived state for a login that passed the password check but is waiting on a
// TOTP/backup code. Needed because no session exists yet, and app_settings (used by the
// app-lock feature) is a single global k/v row, not per-attempt/per-user — see
// src/app/actions/auth.ts loginAction/verifyMfaAction.
export const mfaChallenges = sqliteTable("mfa_challenges", {
  id: text("id").primaryKey(), // random token, held in an httpOnly "mfa_pending" cookie
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  rememberMe: integer("remember_me", { mode: "boolean" }).notNull().default(false),
  redirectTo: text("redirect_to"), // carries the login form's "next" across the MFA step
  attempts: integer("attempts").notNull().default(0),
  expiresAt: text("expires_at").notNull(),
  createdAt: text("created_at").default(sql`(datetime('now'))`),
});

// ─── Invites ────────────────────────────────────────────────────────────────
// Sign-up closes once the first user exists; an admin hands out a link carrying one of
// these tokens (Settings › Users) and /register?invite=TOKEN lets exactly one person
// in before `expiresAt`. `usedAt` / `usedBy` are set when the account is created, so a
// link can't be reused. See src/lib/invites.ts.
export const invites = sqliteTable("invites", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  token: text("token").notNull(),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  expiresAt: text("expires_at").notNull(),
  usedAt: text("used_at"),
  usedBy: integer("used_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: text("created_at").default(sql`(datetime('now'))`),
}, (t) => [
  uniqueIndex("invites_token_unique").on(t.token),
]);
export type Invite = typeof invites.$inferSelect;

// ─── Activity log ───────────────────────────────────────────────────────────
// Settings › Data health's "Recent changes": one row per bulk or destructive change
// (an import, a rule pass, a bulk move, a delete…), recorded server-side by the code
// path itself. `summary` is the kind's translation key; the text is built at render
// time from `kind` + `params`. `refs` lists the rows the change touched
// ({ table: ids[] }) so an undo can refuse while a later change touched the same rows;
// `undoData` says how to reverse it (null = not reversible). See src/lib/activity-log.ts.
export const activityLog = sqliteTable("activity_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  at: text("at").notNull().default(sql`(datetime('now'))`),
  userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
  kind: text("kind").notNull(),
  summary: text("summary").notNull(),
  params: text("params"),
  affectedCount: integer("affected_count").notNull().default(0),
  refs: text("refs"),
  undoData: text("undo_data"),
  undoneAt: text("undone_at"),
});
export type ActivityLogRow = typeof activityLog.$inferSelect;

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type Session = typeof sessions.$inferSelect;
export type NewSession = typeof sessions.$inferInsert;
export type MfaChallenge = typeof mfaChallenges.$inferSelect;
export type NewMfaChallenge = typeof mfaChallenges.$inferInsert;

// ─── OIDC identities and pending authorization states ────────────────────────
// A linked Pocket ID (or any OIDC) subject for one user. Login never auto-links by
// email: the owner links it first from Settings › Security. Local password stays.
export const oidcIdentities = sqliteTable("oidc_identities", {
  issuer: text("issuer").notNull(),
  subject: text("subject").notNull(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  email: text("email"),
  linkedAt: text("linked_at").notNull().default(sql`(datetime('now'))`),
}, (t) => [
  primaryKey({ columns: [t.issuer, t.subject] }),
  uniqueIndex("oidc_identities_user_issuer_unique").on(t.userId, t.issuer),
]);
export type OidcIdentity = typeof oidcIdentities.$inferSelect;
export type NewOidcIdentity = typeof oidcIdentities.$inferInsert;

// Short-lived authorization request (PKCE verifier, nonce, CSRF state and the hash of
// the browser-bound oidc_bind cookie). Consumed exactly once by the callback.
export const oidcStates = sqliteTable("oidc_states", {
  state: text("state").primaryKey(),
  mode: text("mode").notNull(),
  userId: integer("user_id").references(() => users.id, { onDelete: "cascade" }),
  codeVerifier: text("code_verifier").notNull(),
  nonce: text("nonce").notNull(),
  bindHash: text("bind_hash").notNull(),
  redirectTo: text("redirect_to"),
  expiresAt: text("expires_at").notNull(),
  createdAt: text("created_at").default(sql`(datetime('now'))`),
});
export type OidcState = typeof oidcStates.$inferSelect;
export type NewOidcState = typeof oidcStates.$inferInsert;

// ─── Receipt items and local product catalog (1.59.0) ───────────────────────
// The line items of a receipt the user reviewed and saved. Purely informational:
// nothing here changes the transaction amount, balances or budgets. A local EAN-13
// dictionary (product_catalog) learns product names the user confirmed and fills them
// in next time, with no calls to any external food database.
// Because it moves no money figure, saving the lines of a transaction in a closed month
// is allowed on purpose: the month-lock triggers cover the tables that hold totals, not
// this one.
export const receiptItems = sqliteTable("receipt_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  transactionId: integer("transaction_id").notNull().references(() => transactions.id, { onDelete: "cascade" }),
  position: integer("position").notNull().default(0),
  eanCode: text("ean_code"),
  rawName: text("raw_name").notNull(),
  productName: text("product_name").notNull(),
  quantity: real("quantity").notNull().default(1),
  unit: text("unit"),
  unitPrice: real("unit_price"),
  discount: real("discount").notNull().default(0),
  total: real("total").notNull(),
  taxRate: real("tax_rate"),
  needsReview: integer("needs_review", { mode: "boolean" }).notNull().default(false),
  reviewReason: text("review_reason"),
  createdAt: text("created_at").default(sql`(datetime('now'))`),
}, (t) => [
  index("idx_receipt_items_transaction").on(t.transactionId),
  index("idx_receipt_items_ean").on(t.eanCode),
]);
export type ReceiptItem = typeof receiptItems.$inferSelect;
export type NewReceiptItem = typeof receiptItems.$inferInsert;

export const productCatalog = sqliteTable("product_catalog", {
  // "" for global GS1 barcodes; chain/merchant slug for in-store 200-299 codes (1.62.0).
  scope: text("scope").notNull().default(""),
  eanCode: text("ean_code").notNull(),
  productName: text("product_name").notNull(),
  brand: text("brand"),
  unit: text("unit"),
  sizeValue: real("size_value"),
  updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
}, (t) => [
  primaryKey({ columns: [t.scope, t.eanCode] }),
]);
export type ProductCatalogEntry = typeof productCatalog.$inferSelect;
export type NewProductCatalogEntry = typeof productCatalog.$inferInsert;

// ─── Types ──────────────────────────────────────────────────────────────────
export type Reimbursement = typeof reimbursements.$inferSelect;
export type NewReimbursement = typeof reimbursements.$inferInsert;
export type Category = typeof categories.$inferSelect;
export type NewCategory = typeof categories.$inferInsert;
export type Merchant = typeof merchants.$inferSelect;
export type NewMerchant = typeof merchants.$inferInsert;
export type Transaction = typeof transactions.$inferSelect;
export type NewTransaction = typeof transactions.$inferInsert;
export type TransactionSplit = typeof transactionSplits.$inferSelect;
export type NewTransactionSplit = typeof transactionSplits.$inferInsert;
export type RecurringItem = typeof recurringItems.$inferSelect;
export type NewRecurringItem = typeof recurringItems.$inferInsert;
export type RecurringSuggestion = typeof recurringSuggestions.$inferSelect;
export type Goal = typeof goals.$inferSelect;
export type NewGoal = typeof goals.$inferInsert;
export type CategoryRule = typeof categoryRules.$inferSelect;
export type NewCategoryRule = typeof categoryRules.$inferInsert;
export type Debt = typeof debts.$inferSelect;
export type NewDebt = typeof debts.$inferInsert;
export type DebtRecurring = typeof debtRecurring.$inferSelect;
export type DebtPayment = typeof debtPayments.$inferSelect;
export type FinancialMonthOverride = typeof financialMonthOverrides.$inferSelect;
export type PrognoseOverride = typeof prognoseOverrides.$inferSelect;
export type VariablePrognoseOverride = typeof variablePrognoseOverrides.$inferSelect;

// ─── Notifications ──────────────────────────────────────────────────────────
// The notices on /notifications (and, for a device that opted in, as a push). Made by
// the hourly job in src/lib/notifications.ts from the pure rules in
// src/lib/notification-rules.ts. `title` / `body` are translation keys and `params`
// their JSON values, so the text renders in the reader's language at read time; never
// English text. `subject` names what the notice is about (a bill occurrence, a
// connection, a month, a version) and `day` the local date it was made: the unique index
// keeps the job from writing the same notice twice in a day. `clearedAt` is set by
// "Clear all" on /notifications: the row stays (it is what stops the job announcing the
// same subject again) but the list and the unread count skip it.
export const notifications = sqliteTable("notifications", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  subject: text("subject").notNull(),
  day: text("day").notNull(),
  title: text("title").notNull(),
  body: text("body").notNull(),
  params: text("params"),
  href: text("href"),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  readAt: text("read_at"),
  clearedAt: text("cleared_at"),
}, (t) => [
  uniqueIndex("notifications_dedupe").on(t.userId, t.kind, t.subject, t.day),
]);
export type NotificationRow = typeof notifications.$inferSelect;

// ─── Push subscriptions ─────────────────────────────────────────────────────
// One row per device a user turned push on for (Settings › Notifications). `keys` is the
// browser's { p256dh, auth } JSON; `label` a short device description ("iPhone · Safari");
// `locale` the language the device's pushes are written in (the locale cookie when it
// subscribed). A 404/410 from the push service deletes the row; other errors set
// `failedAt`. See src/lib/push.ts.
export const pushSubscriptions = sqliteTable("push_subscriptions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  endpoint: text("endpoint").notNull(),
  keys: text("keys").notNull(),
  label: text("label"),
  locale: text("locale"),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  lastUsedAt: text("last_used_at"),
  failedAt: text("failed_at"),
}, (t) => [
  uniqueIndex("push_subscriptions_endpoint_unique").on(t.endpoint),
]);
export type PushSubscriptionRow = typeof pushSubscriptions.$inferSelect;

// ─── Idempotency keys ───────────────────────────────────────────────────────
// Offline outbox support for POST /api/transactions (see src/lib/offline-outbox.ts):
// the client generates a UUID before submitting and sends it as the Idempotency-Key
// header. When a response is lost (offline resend, flaky connection), resending with
// the same key returns the stored response instead of creating the transaction again.
// One row per (user, key): a key belongs to the session's user and nobody else can
// replay it. `responseBody` is the JSON the first request answered with, `status` its
// HTTP status. The route stores the row only after the transaction insert fully
// succeeded, and prunes rows older than 30 days on every keyed create.
export const idempotencyKeys = sqliteTable("idempotency_keys", {
  key: text("key").notNull(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  status: integer("status").notNull(),
  responseBody: text("response_body").notNull(),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
}, (t) => [
  primaryKey({ columns: [t.userId, t.key] }),
]);

// ─── Payslips ("Mi nómina") ─────────────────────────────────────────────────
// 1.14.0: a payroll statement (desprendible de nómina) uploaded as a PDF or typed by
// hand (src/lib/payslip-parser.ts, src/lib/payslip-store.ts, the /payslips page). A
// record-keeping feature at heart: the figures, concepts and totals of what each
// desprendible says, per household member. 1.22.0 adds the income side: saving a
// salary payslip registers (or links) the income movement for its net amount
// (lib/payslip-income.ts), never duplicating one the bank alert, statement or the
// owner already recorded, and the original PDF is kept (payslip_files) like the debt
// documents are. Budget and report totals keep reading the movements, not the payslips.
//
// One row per payslip and per user who uploads it. `shared` is false by default: the
// rest of the household doesn't see it until the owner turns sharing on. `periodFrom`/
// `periodTo` are the statement's printed period; the (user, period, documentType) unique
// index is what stops the same payslip being saved twice (a second save for the same
// period and type replaces the first, only after the user confirms), while a different
// document type of the same period (a prima beside the salary) coexists with it. No
// employee ID number, no account number — only the employer's name, the period and the
// money concepts are kept.
export const payslips = sqliteTable("payslips", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  periodFrom: text("period_from"), // ISO date string: YYYY-MM-DD
  periodTo: text("period_to"), // ISO date string: YYYY-MM-DD
  employer: text("employer"),
  /** The statement's printed totals; null when the print didn't show them. */
  totalEarned: real("total_earned"),
  totalDeducted: real("total_deducted"),
  netPaid: real("net_paid"),
  // salary | prima | cesantias | cesantias_interest | other — which document of the
  // period this is; each type is kept apart (lib/payslip-income.ts).
  documentType: text("document_type").notNull().default("salary"),
  /** The day the income was booked (or linked) on; asked on save, default the period's last business day. */
  payDate: text("pay_date"),
  /** The income movement this payslip registered (created) or linked to. */
  incomeTransactionId: integer("income_transaction_id").references(() => transactions.id, { onDelete: "set null" }),
  /** true = the payslip CREATED that movement (deleting the payslip may offer to remove it); false = only linked. */
  incomeCreated: integer("income_created", { mode: "boolean" }).notNull().default(false),
  // pdf | manual — how this row was entered
  source: text("source").notNull().default("pdf"),
  /** The uploaded file's name, for the owner's reference. Never identity data. */
  fileName: text("file_name"),
  // true = the rest of the household can see it (owner keeps control of the toggle)
  shared: integer("shared", { mode: "boolean" }).notNull().default(false),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  updatedAt: text("updated_at"),
}, (t) => [
  // NULL periods are distinct in SQLite, so manual entries without a period coexist.
  uniqueIndex("payslips_user_period_type_unique").on(t.userId, t.periodFrom, t.periodTo, t.documentType),
]);
export type Payslip = typeof payslips.$inferSelect;
export type NewPayslip = typeof payslips.$inferInsert;

// The original uploaded file of a payslip (1.22.0), under the data dir like the debt
// documents (lib/payslip-documents.ts): only metadata here, the file on disk with a
// generated safe name, served authenticated to the payslip's owner (or the household
// when the payslip is shared). Several files per payslip: the first upload plus any
// attached later ("attach the original, match by period").
export const payslipFiles = sqliteTable("payslip_files", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  payslipId: integer("payslip_id").notNull().references(() => payslips.id, { onDelete: "cascade" }),
  filename: text("filename").notNull(),
  originalName: text("original_name").notNull(),
  mimeType: text("mime_type").notNull(),
  size: integer("size").notNull(),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
});
export type PayslipFile = typeof payslipFiles.$inferSelect;
export type NewPayslipFile = typeof payslipFiles.$inferInsert;

// One row per concept line of a payslip, in printed order ("Sueldo", "Aportes Salud…").
export const payslipLines = sqliteTable("payslip_lines", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  payslipId: integer("payslip_id").notNull().references(() => payslips.id, { onDelete: "cascade" }),
  position: integer("position").notNull().default(0),
  name: text("name").notNull(),
  /** Cantidad (days or units), when printed. */
  quantity: real("quantity"),
  /** Valor Unitario, when printed. */
  unitValue: real("unit_value"),
  /** Devengado column (money in), null when the row has none. */
  earned: real("earned"),
  /** Deducido column (money out), null when the row has none. */
  deducted: real("deducted"),
});
export type PayslipLine = typeof payslipLines.$inferSelect;
export type NewPayslipLine = typeof payslipLines.$inferInsert;

// The original file of an imported statement (CSV/TXT, savings or card PDF/XLSX), kept
// exactly as uploaded (1.33.0), under the data dir like the payslip originals
// (lib/statement-files.ts). Only metadata here: the name on disk is generated, the
// file is served authenticated from /api/import/files/[id] and deleted on its own
// (movements stay). `sha256` deduplicates by content.
export const statementFiles = sqliteTable("statement_files", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
  bankId: integer("bank_id").references(() => banks.id, { onDelete: "set null" }),
  account: text("account"),
  filename: text("filename").notNull(),
  originalName: text("original_name").notNull(),
  mimeType: text("mime_type").notNull(),
  size: integer("size").notNull(),
  sha256: text("sha256").notNull(),
  periodFrom: text("period_from"),
  periodTo: text("period_to"),
  addedCount: integer("added_count").notNull().default(0),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
}, (t) => [
  uniqueIndex("statement_files_sha256_unique").on(t.sha256),
]);
export type StatementFile = typeof statementFiles.$inferSelect;
export type NewStatementFile = typeof statementFiles.$inferInsert;

// ─── Anomaly dismissals ──────────────────────────────────────────────────────
// Persistent "It's fine" answers for proactive checks on Home (double charges, unusual
// amounts, recurring price rises). `key` is the stable finding key produced by
// src/lib/anomaly-rules.ts (also used as the notification `subject`).
export const anomalyDismissals = sqliteTable("anomaly_dismissals", {
  key: text("key").primaryKey(),
  kind: text("kind").notNull(),
  dismissedBy: integer("dismissed_by").references(() => users.id, { onDelete: "set null" }),
  dismissedAt: text("dismissed_at").notNull().default(sql`(datetime('now'))`),
});
export type AnomalyDismissal = typeof anomalyDismissals.$inferSelect;

// ─── Month close ─────────────────────────────────────────────────────────────
// One row per closed financial month (YYYY-MM), with the real date range it covers (the
// financial month may not start on the 1st), who closed it, when, and the JSON snapshot
// of its totals and per-account balances. The SQLite triggers in month-lock-sql.ts read
// this table; deleting the row reopens the month.
export const monthClosures = sqliteTable("month_closures", {
  month: text("month").primaryKey(), // financial month, YYYY-MM
  periodFrom: text("period_from").notNull(), // YYYY-MM-DD
  periodTo: text("period_to").notNull(), // YYYY-MM-DD
  closedBy: integer("closed_by").references(() => users.id, { onDelete: "set null" }),
  closedAt: text("closed_at").notNull().default(sql`(datetime('now'))`),
  snapshot: text("snapshot"), // JSON MonthSnapshot
});
export type MonthClosure = typeof monthClosures.$inferSelect;
export type NewMonthClosure = typeof monthClosures.$inferInsert;

// A saved reconciliation of one bank account against the bank's own figure: the date,
// the signed bank balance (a credit card is stored negative), the app's balance on that
// date, who saved it and when. Never changes a starting balance or a movement.
export const accountReconciliations = sqliteTable("account_reconciliations", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  bankId: integer("bank_id").notNull().references(() => banks.id, { onDelete: "cascade" }),
  date: text("date").notNull(), // YYYY-MM-DD
  bankBalance: real("bank_balance").notNull(),
  appBalance: real("app_balance"),
  userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
});
export type AccountReconciliation = typeof accountReconciliations.$inferSelect;
export type NewAccountReconciliation = typeof accountReconciliations.$inferInsert;

// The app lock (passcode / biometrics) of each person (src/lib/user-app-lock-sql.ts).
export const userAppLocks = sqliteTable("user_app_locks", {
  userId: integer("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
  pinHash: text("pin_hash"),
  pinLength: integer("pin_length"),
  webauthnCredential: text("webauthn_credential"),
  webauthnChallenge: text("webauthn_challenge"),
});

// ─── Payday plans ────────────────────────────────────────────────────────────
// One confirmed plan per payday cycle (keyed by cycle_since = the date the cycle's
// salary arrived). Stores only the planned cushion contribution and extra debt payment;
// category budgets stay in budget_targets (defaults or the funds month's target).
// Until matching movements appear in the cycle, free-money reserves the remaining
// planned amounts so Home, Budget and /payday always show one Libre figure.
export const paydayPlans = sqliteTable("payday_plans", {
  cycleSince: text("cycle_since").primaryKey(), // ISO date YYYY-MM-DD
  cycleUntil: text("cycle_until").notNull(), // ISO date YYYY-MM-DD
  fundsMonth: text("funds_month").notNull(), // YYYY-MM
  cushionGoalId: integer("cushion_goal_id").references(() => goals.id, { onDelete: "set null" }),
  cushionAmount: real("cushion_amount").notNull().default(0),
  extraDebtId: integer("extra_debt_id").references(() => debts.id, { onDelete: "set null" }),
  extraDebtAmount: real("extra_debt_amount").notNull().default(0),
  confirmedBy: integer("confirmed_by").references(() => users.id, { onDelete: "set null" }),
  confirmedAt: text("confirmed_at").notNull().default(sql`(datetime('now'))`),
  updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
});
export type PaydayPlan = typeof paydayPlans.$inferSelect;
export type NewPaydayPlan = typeof paydayPlans.$inferInsert;

// ─── Phone capture ───────────────────────────────────────────────────────────
// A phone that forwards the notifications of its payment apps, and what it sent. These
// rows are samples to read: none of them is a transaction.
export const captureDevices = sqliteTable("capture_devices", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull().unique(),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  lastSeenAt: text("last_seen_at"),
  revokedAt: text("revoked_at"), // kept as the record of past pairings
});

/** Charges an alert reported as not final yet (lib/provisional-charges.ts). */
export const provisionalCharges = sqliteTable("provisional_charges", {
  transactionId: integer("transaction_id").primaryKey().references(() => transactions.id, { onDelete: "cascade" }),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
});

/** Bank alert fingerprints claimed by a recorded movement (lib/recorded-alerts.ts). */
export const alertClaims = sqliteTable("alert_claims", {
  fingerprint: text("fingerprint").primaryKey(),
  transactionId: integer("transaction_id").notNull().references(() => transactions.id, { onDelete: "cascade" }),
  account: text("account"),
  direction: text("direction"),
  amount: real("amount"),
  occurredAt: text("occurred_at"),
  description: text("description"),
  counterAccount: text("counter_account"),
});
export type AlertClaim = typeof alertClaims.$inferSelect;
export type NewAlertClaim = typeof alertClaims.$inferInsert;

export const capturedNotifications = sqliteTable("captured_notifications", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  deviceId: integer("device_id").notNull().references(() => captureDevices.id, { onDelete: "cascade" }),
  app: text("app").notNull(),
  appLabel: text("app_label").notNull(),
  title: text("title").notNull(),
  body: text("body").notNull(),
  postedAt: text("posted_at").notNull(), // ISO 8601, UTC
  modelAd: integer("model_ad", { mode: "boolean" }), // null = the model was not asked
  receivedAt: text("received_at").notNull().default(sql`(datetime('now'))`),
  /** A bank SMS the ingest service is done with (lib/bank-sms). */
  bankRead: integer("bank_read", { mode: "boolean" }).notNull().default(false),
  fingerprint: text("fingerprint").notNull().unique(),
});
