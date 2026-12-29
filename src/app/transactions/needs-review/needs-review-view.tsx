"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import {
  IconArrowDownLeft,
  IconArrowRight,
  IconArrowUpRight,
  IconArrowsLeftRight,
  IconCalendar,
  IconCash,
  IconCategory,
  IconCheck,
  IconChevronRight,
  IconGift,
  IconInfoCircle,
  IconListDetails,
  IconReceiptRefund,
  IconReportMoney,
  IconScale,
  IconSparkles,
  IconTag,
} from "@tabler/icons-react";
import type { Category, Goal } from "@/db/schema";
import { Icon } from "@/components/icon";
import { Amount } from "@/components/clear/amount";
import { ClearCard, ClearCardHeader } from "@/components/clear/card";
import { ClearChip } from "@/components/clear/chip";
import { SpendTagChip } from "@/components/spend-tag-chip";
import type { SpendTagLite } from "@/lib/spend-tag-shared";
import { ClearProgress } from "@/components/clear/progress";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { MoneyText } from "@/components/clear/money";
import { ClearField, ClearInput } from "@/components/clear/field";
import { ClearSelect } from "@/components/settings/accounts/clear-select";
import { useAccountTypeLabels } from "@/app/settings/account-edit-dialogs";
import {
  resolveCashToWalletAction,
  resolveGiftMovementAction,
  resolveMovementAction,
  resolvePendingRechargesBulkAction,
} from "@/app/actions/money-moves";
import { budgetFeedbackAction } from "@/app/actions/budget-feedback";
import { showBudgetFeedback } from "@/components/budget-feedback-toast";
import { isWalletRechargeFromBank } from "@/lib/own-money";
import { isNequiHolderTransfer } from "@/lib/nequi-statement";
import { Segmented } from "@/components/clear/segmented";
import type { PendingRechargeDecision } from "@/lib/resolve-movement";
import {
  MOVEMENT_NOTE_MAX,
  debtDirectionForChoice,
  isCashWithdrawalText,
  isMoneyChoice,
  peopleChoicesFor,
  pickGiftCategories,
  type MoneyChoice,
  type PeopleChoice,
} from "@/lib/money-choices";
import { GiftCategoryPills, PeopleMoneyDialog, PersonDebtPicker } from "@/components/people-money-dialog";
import { SplitTransactionDialog } from "@/app/transactions/split-transaction-dialog";
import { CategoryPickerSheet } from "@/components/category-picker";
import { containsRuleFields, useSaveRule } from "@/components/rule-actions";
import { RuleSwitchCard } from "@/components/rule-switch-card";
import { RuleDialog, emptyRuleDraft, fetchRuleMatches, ruleDraftFromRule, type RuleDraft, type RuleFields } from "@/components/rule-dialog";
import type { CategoryRule } from "@/db/schema";
import { useChoice } from "@/components/clear/confirm-dialog";
import { ContextualTip } from "@/components/contextual-tip";
import { AnchoredTip } from "@/components/anchored-tip";
import { PageTour } from "@/components/page-tour";
import { TeachRuleStrip, type TeachMoment } from "@/components/teach-rule-strip";
import { refreshLayoutAction } from "@/app/actions/refresh-layout";
import { suggestCategoriesAction } from "@/app/actions/ai";
import { AI_CATEGORY_BATCH } from "@/lib/ai-shared";
import type { CategorySuggestions, RuleSpec } from "@/lib/category-suggestions";
import { resolveDisplayName } from "@/lib/friendly-names";
import { formatEur } from "@/lib/format";
import { cn } from "@/lib/utils";
import { TransactionPanelSheet } from "@/app/transactions/_activity/transaction-panel-sheet";
import { TransactionBulkBar } from "@/app/transactions/transaction-bulk-bar";
import { useLongPress } from "@/lib/use-long-press";
import type { TransactionDetail } from "@/app/transactions/transaction-types";
import { SubpageHeading } from "../subpage-heading";

// Rendering every queue row is what gets slow with a big backlog, not the (single,
// indexed) query — so the queue shows rows in batches instead of paging the data,
// which the sidebar's "N need a category" badge also relies on for an exact count.
const PAGE_SIZE = 60;
/** A merchant with at least this many transactions waiting gets a "Worth teaching" row. */
const TEACH_MIN = 5;
const TEACH_ROWS = 3;
const PEOPLE_ICONS: Record<PeopleChoice, typeof IconTag> = {
  expense: IconTag,
  income: IconTag,
  gift_sent: IconGift,
  gift_received: IconGift,
  loan_given: IconArrowUpRight,
  loan_repayment_received: IconArrowDownLeft,
  loan_received: IconReportMoney,
  loan_repayment_paid: IconScale,
  reimbursement: IconReceiptRefund,
  own_account: IconArrowsLeftRight,
};

/** Money out negative, money in positive; a reimbursement counts at its full amount. */
function signedValue(row: TransactionDetail) {
  const value = Math.abs(row.isReimbursement ? row.amount : row.correctedAmount ?? row.amount);
  return row.direction === "expense" && !row.isReimbursement ? -value : value;
}

async function send(url: string, method: string, body: unknown) {
  const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) {
    const payload = await res.json().catch(() => null);
    const error = new Error(`${method} ${url} failed`) as Error & { code?: string };
    error.code = typeof payload?.error === "string" ? payload.error : undefined;
    throw error;
  }
  return res;
}

/** Whether a key press belongs to something else on the page (a field, a menu, a dialog). */
function keyIsTaken(e: KeyboardEvent) {
  if (e.metaKey || e.ctrlKey || e.altKey) return true;
  const el = e.target as HTMLElement | null;
  if (el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName))) return true;
  return !!document.querySelector('[data-vaul-drawer][data-state="open"], [role="menu"], [role="dialog"]');
}

/**
 * Activity › Needs a category. The transactions without a category, one at a time: the
 * current one with its suggested categories, an optional rule for similar ones and
 * Save and next (Enter) / Skip (S); every category is one tap further, in the shared
 * category picker. Beside it the queue — tap a row to jump to it, or Select several for
 * the bulk actions — and why this matters. Phones stack the cards.
 */
export function NeedsReviewView({
  rows,
  categories,
  savingsGoals,
  aiReady,
  mostUsedIds,
  debts,
  accounts,
  spendTags = [],
  holderNames = {},
}: {
  rows: TransactionDetail[];
  categories: Category[];
  savingsGoals: Goal[];
  /** AI is switched on and its provider set up (Settings › AI): show "Ask AI". */
  aiReady: boolean;
  /** The ten categories used most over the last six months, most used first. */
  mostUsedIds: number[];
  /** The household's debts (owe & owed), for loans lent, borrowed, or repaid. */
  debts: { id: number; name: string; direction?: string }[];
  /** The household's accounts, for the other side of a transfer or card payment. */
  accounts: { accountNumber: string; displayName: string | null; cardType: string | null }[];
  /** Household-editable "For" tags (optional chips, never required). */
  spendTags?: SpendTagLite[];
  /** Remembered Nequi holder names by normalized account number. */
  holderNames?: Record<string, string>;
}) {
  const t = useTranslations("needsReview");
  const tTags = useTranslations("activity.tags");
  const tMoves = useTranslations("moneyMoves");
  const typeLabels = useAccountTypeLabels();
  const locale = useLocale();
  const router = useRouter();
  const ruleLabelId = useId();
  const choose = useChoice();

  // Rows sorted here leave the queue at once; the server refresh catches up after.
  const [sorted, setSorted] = useState<Set<number>>(new Set());
  // Local optimistic overrides for the optional "For" tag set from Needs review.
  const [tagOverrides, setTagOverrides] = useState<Record<number, number | null>>({});
  const queue = rows.filter((r) => !sorted.has(r.id));
  const [currentId, setCurrentId] = useState<number | null>(null);
  const current = queue.find((r) => r.id === currentId) ?? queue[0] ?? null;
  const index = current ? queue.indexOf(current) : -1;
  // Progress counts what was sorted on this visit: a sorted row leaves the queue and the
  // next one moves to the front, so its place in the queue alone would read "1 of …"
  // forever while the total shrank. Done + place in the queue = how far along you are.
  const [done, setDone] = useState(0);
  const position = done + index + 1;
  const total = done + queue.length;

  const [info, setInfo] = useState<{ id: number; data: CategorySuggestions } | null>(null);
  // The choice staged for a row: a category id, or a plain-language money choice.
  const [picked, setPicked] = useState<{ id: number; choice: number | PeopleChoice | "cash_to_wallet" | MoneyChoice } | null>(null);
  // The debt (or new person name), the gift category, the other account and the note typed for the row on screen.
  const [extra, setExtra] = useState<{
    id: number;
    debtId: string;
    newDebtName: string;
    giftCategoryId: number | null;
    note: string;
    account: string;
  } | null>(null);
  const [splitOpen, setSplitOpen] = useState(false);
  const [ruleOn, setRuleOn] = useState(false);
  // Matches of the rule unticked in "Show the N transactions", per row: left out when it runs.
  const [excludedFor, setExcludedFor] = useState<{ id: number; ids: Set<number> } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<"failed" | "month_closed" | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  // The row just filed without a rule: offer to file its merchant that way always.
  const [teach, setTeach] = useState<TeachMoment | null>(null);
  // The newest transaction of a "Worth teaching" merchant whose category is picked;
  // kept after closing for the exit animation.
  const [teachRow, setTeachRow] = useState<TransactionDetail | null>(null);
  const [teachPickerOpen, setTeachPickerOpen] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [selected, setSelected] = useState<Set<number> | null>(null);
  const selectMode = selected !== null;
  const [viewMode, setViewMode] = useState<"single" | "grouped">("single");
  const [groupPicker, setGroupPicker] = useState<{ name: string; rows: TransactionDetail[] } | null>(null);
  const [groupPickerOpen, setGroupPickerOpen] = useState(false);
  const [groupDecisionOpen, setGroupDecisionOpen] = useState(false);
  const [rechargeSelected, setRechargeSelected] = useState<Set<number> | null>(null);
  const [rechargeBusy, setRechargeBusy] = useState(false);
  const [rechargeSubOpen, setRechargeSubOpen] = useState(false);
  const [holderSelected, setHolderSelected] = useState<Set<number> | null>(null);
  const [holderBusy, setHolderBusy] = useState(false);
  // The AI's picks, by transaction id. One "Ask AI" covers the current row and the next
  // ones in the queue, so moving on shows their picks without another request.
  const [aiPicks, setAiPicks] = useState<Record<number, number>>({});
  const [aiAsked, setAiAsked] = useState<Set<number>>(new Set());
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  const currentKey = current?.id ?? null;
  useEffect(() => {
    if (currentKey == null) return;
    let cancelled = false;
    send("/api/category-suggestions", "POST", { ids: [currentKey] })
      .then((r) => r.json())
      .then((data: CategorySuggestions) => {
        if (!cancelled) setInfo({ id: currentKey, data });
      })
      .catch(() => {
        // No suggestions and no rule — the full category list still works.
      });
    return () => {
      cancelled = true;
    };
  }, [currentKey]);

  const data = current && info?.id === current.id ? info.data : null;
  // A pick from this visit, else the one stored with the transaction (an earlier Ask AI).
  const aiPickId = current ? aiPicks[current.id] ?? data?.aiPick ?? null : null;
  const aiPick = aiPickId != null ? categories.find((c) => c.id === aiPickId) ?? null : null;
  const aiPickStored = current != null && aiPicks[current.id] === undefined && aiPick != null;
  const aiDone = current != null && (aiAsked.has(current.id) || aiPickStored);
  const localSuggested = (data?.suggested ?? []).map((id) => categories.find((c) => c.id === id)).filter((c): c is Category => !!c);
  // The AI's pick joins the suggestions (marked) unless your rules and history already offer it.
  const suggested = aiPick && !localSuggested.some((c) => c.id === aiPick.id) ? [...localSuggested, aiPick] : localSuggested;
  // The top suggestion is staged until another choice is picked.
  const staged = current ? (picked?.id === current.id ? picked.choice : suggested[0]?.id ?? null) : null;
  const stagedString = typeof staged === "string" ? staged : null;
  const stagedId = typeof staged === "number" ? staged : null;
  const stagedIsGift = stagedString === "gift_sent" || stagedString === "gift_received";
  const stagedDebtDir = stagedString ? debtDirectionForChoice(stagedString) : null;
  const stagedIsCategoryMode = stagedId != null || stagedString === "expense" || stagedString === "income" || stagedString == null;
  const giftDefaults = current ? pickGiftCategories(categories, current.direction) : [];
  const note = current && extra?.id === current.id ? extra.note : (current?.notes ?? "");
  const debtId = current && extra?.id === current.id ? extra.debtId : "__new__";
  const newDebtName = current && extra?.id === current.id ? extra.newDebtName : "";
  const giftCategoryId =
    current && extra?.id === current.id && extra.giftCategoryId != null
      ? extra.giftCategoryId
      : (giftDefaults[0]?.id ?? null);
  const otherAccount = current && extra?.id === current.id ? extra.account : "";
  const otherAccountOptions = current
    ? accounts.filter((a) => a.accountNumber !== current.account)
    : accounts;
  const currentIsCashWithdrawal =
    current != null &&
    current.direction === "expense" &&
    (current.transferType === "cash_withdrawal" || isCashWithdrawalText(current.description, current.rawDescription));
  const updateExtra = (patch: Partial<{ debtId: string; newDebtName: string; giftCategoryId: number | null; note: string; account: string }>) => {
    if (!current) return;
    setExtra({
      id: current.id,
      debtId,
      newDebtName,
      giftCategoryId,
      note,
      account: otherAccount,
      ...patch,
    });
  };
  // Until something is unticked, the rule leaves the matches that already have a
  // category alone ("Only without a category"); never changed: a change makes a new set.
  const defaultExcluded = useMemo(() => new Set(data?.categorizedIds ?? []), [data]);
  const excluded = current && excludedFor?.id === current.id ? excludedFor.ids : defaultExcluded;

  async function askAi() {
    if (!current || aiBusy) return;
    const ids = [current, ...queue.slice(index + 1), ...queue.slice(0, Math.max(0, index))]
      .map((r) => r.id)
      .filter((id) => !aiAsked.has(id))
      .slice(0, AI_CATEGORY_BATCH);
    if (ids.length === 0) return;
    setAiBusy(true);
    setAiError(null);
    const result = await suggestCategoriesAction(ids).catch(() => ({ error: "unavailable" as const }));
    setAiBusy(false);
    if ("error" in result) {
      setAiError(t.has(`ai.errors.${result.error}`) ? t(`ai.errors.${result.error}`) : t("ai.errors.unavailable"));
      return;
    }
    setAiAsked((prev) => new Set([...prev, ...ids]));
    setAiPicks((prev) => ({ ...prev, ...result.suggestions }));
  }
  // "Most used": the categories used most lately, minus the ones Suggested already shows.
  const mostUsed = mostUsedIds
    .filter((id) => !suggested.some((c) => c.id === id))
    .map((id) => categories.find((c) => c.id === id))
    .filter((c): c is Category => !!c);

  // The rule as edited in "Edit rule", for this row: Save and next creates it instead of
  // the derived "description contains" one, and its matches move with it.
  const [customRule, setCustomRule] = useState<{
    id: number;
    fields: RuleFields;
    categoryId: number;
    similarIds: number[];
    categorizedIds: number[];
  } | null>(null);
  const [ruleDialogOpen, setRuleDialogOpen] = useState(false);
  const custom = current && customRule?.id === current.id ? customRule : null;
  const ruleAvailable = (data?.patterns.length ?? 0) > 0 || custom != null;
  const withRule = ruleAvailable && ruleOn && stagedId != null;
  const ruleSpecs: RuleSpec[] = custom
    ? [{ pattern: custom.fields.namePattern ?? "", direction: custom.fields.direction }]
    : data?.rules ?? [];
  const ruleSimilarIds = custom ? custom.similarIds : data?.similarIds ?? [];
  const ruleCategorizedIds = custom ? custom.categorizedIds : data?.categorizedIds ?? [];
  // "Edit rule" opens on the edited rule, else on the derived pattern, Contains and the
  // staged category.
  const ruleInitial: RuleDraft = custom
    ? ruleDraftFromRule({ ...custom.fields, categoryId: stagedId ?? custom.categoryId } as CategoryRule)
    : { ...emptyRuleDraft(stagedId), pattern: ruleSpecs[0]?.pattern ?? "", direction: ruleSpecs[0]?.direction ?? "" };

  /** "Edit rule" saved: stage its category, remember the rule and switch it on. */
  async function applyEditedRule(fields: RuleFields, categoryId: number | null) {
    if (!current || categoryId == null) return;
    const matches = await fetchRuleMatches(fields, { ids: true }).catch(() => null);
    const similarIds = (matches?.ids ?? []).filter((id) => id !== current.id);
    setCustomRule({ id: current.id, fields, categoryId, similarIds, categorizedIds: (matches?.categorizedIds ?? []).filter((id) => id !== current.id) });
    setPicked({ id: current.id, choice: categoryId });
    setExcludedFor({ id: current.id, ids: new Set((matches?.categorizedIds ?? []).filter((id) => id !== current.id)) });
    setRuleOn(true);
    setRuleDialogOpen(false);
  }

  /** Takes `ids` out of the queue and moves on to the next row still in it. */
  function markSorted(ids: number[]) {
    const gone = new Set(ids);
    const after = queue.slice(index + 1).find((r) => !gone.has(r.id)) ?? queue.find((r) => !gone.has(r.id));
    // Only rows that were waiting count: a rule can also re-categorise ones already sorted.
    setDone((d) => d + queue.filter((r) => gone.has(r.id)).length);
    setSorted((prev) => new Set([...prev, ...ids]));
    setCurrentId(after?.id ?? null);
    setFailed(null);
  }

  async function refresh() {
    await refreshLayoutAction();
    router.refresh();
  }

  function skip() {
    if (queue.length < 2 || index < 0) return;
    setCurrentId(queue[(index + 1) % queue.length].id);
    setFailed(null);
  }

  const sendRule = useSaveRule();

  async function save() {
    if (!current || busy) return;
    if (stagedString === "expense" || stagedString === "income") {
      setPickerOpen(true);
      return;
    }
    if (stagedString === "cash_to_wallet") {
      return saveCashToWallet();
    }
    if (stagedString === "gift_sent" || stagedString === "gift_received") {
      return saveGift();
    }
    if (stagedString === "reimbursement") {
      return saveReimbursement();
    }
    if (stagedString && isMoneyChoice(stagedString)) {
      return saveMove(stagedString);
    }
    if (stagedId == null) return;
    // Unticked matches ("Show the N transactions") stay out of the rule's first run.
    const ids = withRule ? [...new Set([current.id, ...ruleSimilarIds.filter((id) => !excluded.has(id))])] : [current.id];
    setBusy(true);
    setFailed(null);
    try {
      await send("/api/transactions", "PATCH", { ids, categoryId: stagedId });
      if (note.trim() !== (current.notes ?? "")) await send("/api/transactions", "PATCH", { id: current.id, notes: note.trim() || null });
      if (withRule) {
        // The same rule the category picker's switch creates — or the one edited in
        // "Edit rule". One that already files elsewhere asks before it moves; a Cancel
        // leaves that rule out.
        let savedAny = false;
        const ruleFields = custom ? [custom.fields] : ruleSpecs.map((rule) => containsRuleFields(rule.pattern, rule.direction));
        for (const fields of ruleFields) {
          const saved = await sendRule("POST", { categoryId: stagedId, ...fields });
          if (saved === "failed") throw new Error("rule failed");
          if (saved !== "cancelled") savedAny = true;
        }
        if (savedAny) await send("/api/apply-rules", "POST", { exclude: [...excluded] });
      }
      setTeach(withRule || current.recurringItemId != null ? null : { transactionId: current.id, categoryId: stagedId });
      markSorted(ids);
      // An expense just got its category: what that category's budget still leaves in
      // the current budget period (lib/budget-feedback.ts, the Budget page's own
      // figures). Income and the money moves above show nothing; best effort, never in
      // the way of the next row.
      if (current.direction === "expense") {
        void budgetFeedbackAction({ transactionId: current.id })
          .then((feedback) => feedback && showBudgetFeedback(feedback))
          .catch(() => {});
      }
      await refresh();
    } catch (error) {
      setFailed(error instanceof Error && (error as Error & { code?: string }).code === "month_closed" ? "month_closed" : "failed");
    } finally {
      setBusy(false);
    }
  }

  async function saveGift() {
    if (!current || busy) return;
    const catId = giftCategoryId ?? giftDefaults[0]?.id ?? null;
    if (catId == null) {
      setPickerOpen(true);
      return;
    }
    setBusy(true);
    setFailed(null);
    try {
      const result = await resolveGiftMovementAction({
        ids: [current.id],
        categoryId: catId,
        note: note.trim() ? note.trim() : undefined,
      });
      if (result.error) throw new Error(result.error);
      if (result.updated === 0 && result.skippedLocked > 0) throw new Error("month_closed");
      setTeach(null);
      markSorted([current.id]);
      await refresh();
    } catch (error) {
      setFailed(error instanceof Error && error.message === "month_closed" ? "month_closed" : "failed");
    } finally {
      setBusy(false);
    }
  }

  async function saveReimbursement() {
    if (!current || busy) return;
    setBusy(true);
    setFailed(null);
    try {
      const result = await resolvePendingRechargesBulkAction({
        ids: [current.id],
        decision: "reimbursement",
        note: note.trim() ? note.trim() : undefined,
      });
      if (result.error) throw new Error(result.error);
      if (result.updated === 0 && result.skippedLocked > 0) throw new Error("month_closed");
      setTeach(null);
      markSorted([current.id]);
      await refresh();
    } catch (error) {
      setFailed(error instanceof Error && error.message === "month_closed" ? "month_closed" : "failed");
    } finally {
      setBusy(false);
    }
  }

  async function saveCashToWallet() {
    if (!current || busy) return;
    setBusy(true);
    setFailed(null);
    try {
      const result = await resolveCashToWalletAction({
        id: current.id,
        account: otherAccount || null,
        defaultCashName: tMoves("defaultCashName"),
        note: note.trim() ? note.trim() : undefined,
      });
      if (result.error) throw new Error(result.error);
      setTeach(null);
      markSorted([current.id]);
      await refresh();
    } catch (error) {
      setFailed(error instanceof Error && error.message === "month_closed" ? "month_closed" : "failed");
    } finally {
      setBusy(false);
    }
  }

  /** Money that only changed places, was borrowed, lent or repaid (lib/resolve-movement.ts). */
  async function saveMove(choice: MoneyChoice) {
    if (!current || busy) return;
    const targetDir = debtDirectionForChoice(choice);
    const chosenDebtId = targetDir && debtId && debtId !== "__new__" ? Number(debtId) : null;
    const chosenNewName = targetDir && (!debtId || debtId === "__new__") ? newDebtName.trim() : "";
    // If the owner picked a credit card as the other account for "Solo cambió de cuenta",
    // store it as a card payment automatically.
    const pickedBank = otherAccount ? accounts.find((a) => a.accountNumber === otherAccount) : null;
    const effectiveChoice: MoneyChoice =
      choice === "own_account" && pickedBank?.cardType === "creditcard" ? "credit_card_payment" : choice;
    setBusy(true);
    setFailed(null);
    try {
      const result = await resolveMovementAction({
        id: current.id,
        choice: effectiveChoice,
        debtId: chosenDebtId,
        newDebtName: chosenNewName || null,
        note,
        account: (effectiveChoice === "own_account" || effectiveChoice === "credit_card_payment") && otherAccount ? otherAccount : null,
      });
      if (result.error) throw new Error(result.error);
      setTeach(null);
      markSorted([current.id]);
      await refresh();
    } catch (error) {
      setFailed(error instanceof Error && error.message === "month_closed" ? "month_closed" : "failed");
    } finally {
      setBusy(false);
    }
  }

  /**
   * Worth teaching › Internal transfer: the merchant's newest transaction, or — after
   * asking — every one of its transactions still waiting. "cancelled" keeps the picker open.
   */
  async function teachAsTransfer(row: TransactionDetail): Promise<"done" | "cancelled"> {
    const name = row.merchantName ?? resolveDisplayName(row);
    const siblings = row.merchantId != null ? queue.filter((r) => r.merchantId === row.merchantId).map((r) => r.id) : [row.id];
    let ids = [row.id];
    if (siblings.length > 1) {
      const choice = await choose({
        title: t("transfer.allTitle", { name }),
        body: t("transfer.allBody", { name, count: siblings.length }),
        confirmLabel: t("transfer.all", { count: siblings.length }),
        altLabel: t("transfer.justThis"),
      });
      if (choice == null) return "cancelled";
      if (choice === "confirm") ids = siblings;
    }
    await send("/api/transactions", "PATCH", { ids, isManualTransfer: true });
    markSorted(ids);
    void refresh();
    return "done";
  }

  // Enter saves, S skips — outside fields, menus and open dialogs. Enter on another
  // button keeps doing what that button does.
  const canSave = (() => {
    if (staged == null || busy) return false;
    if (stagedIsGift) return (giftCategoryId ?? giftDefaults[0]?.id) != null;
    if (stagedDebtDir) {
      return (debtId && debtId !== "__new__") || newDebtName.trim().length > 0;
    }
    return true;
  })();
  const keysOn = current != null && !selectMode;
  useEffect(() => {
    if (!keysOn) return;
    function onKey(e: KeyboardEvent) {
      if (keyIsTaken(e)) return;
      const el = e.target as HTMLElement | null;
      if (e.key === "Enter") {
        if (el && (el.tagName === "A" || (el.tagName === "BUTTON" && !el.dataset.suggestion))) return;
        if (!canSave) return;
        e.preventDefault();
        void save();
      } else if (e.key === "s" || e.key === "S") {
        e.preventDefault();
        skip();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Busy merchants in the queue: no rule files them yet (else they would not be
  // waiting), so filing one and choosing Always in the teach strip sorts the rest.
  const byMerchant = new Map<number, TransactionDetail[]>();
  for (const r of queue) if (r.merchantId != null) byMerchant.set(r.merchantId, [...(byMerchant.get(r.merchantId) ?? []), r]);
  const worthTeaching = [...byMerchant.values()]
    .filter((rs) => rs.length >= TEACH_MIN)
    .sort((a, b) => b.length - a.length)
    .slice(0, TEACH_ROWS);

  const visible = queue.slice(0, visibleCount);
  const hasMore = queue.length > visible.length;
  const out = queue.filter((r) => signedValue(r) < 0).reduce((s, r) => s - signedValue(r), 0);
  const inn = queue.filter((r) => signedValue(r) > 0).reduce((s, r) => s + signedValue(r), 0);
  const dayFmt = new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short" });
  const longFmt = new Intl.DateTimeFormat(locale, { weekday: "long", day: "numeric", month: "long" });
  const date = (d: string) => new Date(`${d}T12:00:00`);

  // Unmatched incoming bank recharges ("Recarga desde Bancolombia"): neutral until decided.
  const pendingRecharges = queue.filter(
    (r) =>
      r.direction === "income" &&
      !r.isInternalTransfer &&
      !r.isReimbursement &&
      !r.notTransfer &&
      isWalletRechargeFromBank({ direction: r.direction, account: r.account ?? null, description: r.description, rawDescription: r.rawDescription }),
  );
  const pendingRechargeIds = pendingRecharges.map((r) => r.id);
  const activeRechargeIds =
    rechargeSelected == null
      ? pendingRechargeIds
      : pendingRechargeIds.filter((id) => rechargeSelected.has(id));
  const pendingRechargeTotal = pendingRecharges.reduce((sum, r) => sum + Math.abs(r.amount), 0);

  // Unmatched outgoing rows named like the account holder: neutral until decided.
  const normAccount = (value: string | null | undefined) => value?.replace(/\s+/g, "").trim().toUpperCase() ?? "";
  const pendingHolderOut = queue.filter((r) => {
    if (r.direction !== "expense" || r.isInternalTransfer || r.isReimbursement || r.notTransfer || r.manuallyCategorized || r.recurringItemId != null) {
      return false;
    }
    const holder = holderNames[normAccount(r.account)];
    return !!(
      holder &&
      (isNequiHolderTransfer(r.description, holder) ||
        (r.rawDescription && isNequiHolderTransfer(r.rawDescription, holder)))
    );
  });
  const pendingHolderIds = pendingHolderOut.map((r) => r.id);
  const activeHolderIds =
    holderSelected == null
      ? pendingHolderIds
      : pendingHolderIds.filter((id) => holderSelected.has(id));
  const pendingHolderTotal = pendingHolderOut.reduce((sum, r) => sum + Math.abs(r.amount), 0);

  async function decideHolderMoves(decision: "own_bancolombia" | "other_person", ids: number[]) {
    if (ids.length === 0 || holderBusy) return;
    setHolderBusy(true);
    setFailed(null);
    try {
      const result = await resolvePendingRechargesBulkAction({ ids, decision });
      if (result.error) {
        setFailed(result.error === "month_closed" ? "month_closed" : "failed");
        return;
      }
      if (result.updated > 0) {
        markSorted(ids);
        setHolderSelected(null);
        void refresh();
      }
      if (result.skippedLocked > 0) setFailed("month_closed");
    } catch {
      setFailed("failed");
    } finally {
      setHolderBusy(false);
    }
  }

  async function decideRecharges(decision: PendingRechargeDecision, ids: number[]) {
    if (ids.length === 0 || rechargeBusy) return;
    setRechargeBusy(true);
    setFailed(null);
    try {
      const result = await resolvePendingRechargesBulkAction({ ids, decision });
      if (result.error) {
        setFailed(result.error === "month_closed" ? "month_closed" : "failed");
        return;
      }
      if (result.updated > 0) {
        markSorted(ids);
        setRechargeSelected(null);
        setRechargeSubOpen(false);
        void refresh();
      }
      if (result.skippedLocked > 0) setFailed("month_closed");
    } catch {
      setFailed("failed");
    } finally {
      setRechargeBusy(false);
    }
  }

  // Group all queued items by recipient/merchant for quick categorisation after import.
  const recipientGroupsMap = new Map<string, { key: string; name: string; rows: TransactionDetail[]; total: number; expenseOnly: boolean }>();
  for (const r of queue) {
    const name = r.merchantName ?? resolveDisplayName(r);
    // One direction per group: the choices for money in and out differ.
    const key = r.merchantId != null ? `m:${r.direction}:${r.merchantId}` : `d:${r.direction}:${name.trim().toLowerCase()}`;
    const existing = recipientGroupsMap.get(key) ?? { key, name, rows: [], total: 0, expenseOnly: true };
    existing.rows.push(r);
    existing.total += Math.abs(r.correctedAmount ?? r.amount);
    if (r.direction !== "expense" || r.isReimbursement || r.isInternalTransfer) existing.expenseOnly = false;
    recipientGroupsMap.set(key, existing);
  }
  const recipientGroups = [...recipientGroupsMap.values()].sort((a, b) => b.rows.length - a.rows.length || b.total - a.total);

  async function setGroupSpendTag(groupRows: TransactionDetail[], tagId: number) {
    const ids = groupRows.map((r) => r.id);
    const prev: Record<number, number | null> = {};
    for (const r of groupRows) prev[r.id] = tagOverrides[r.id] !== undefined ? tagOverrides[r.id] : (r.spendTagId ?? null);
    setTagOverrides((currentMap) => {
      const next = { ...currentMap };
      for (const id of ids) next[id] = tagId;
      return next;
    });
    try {
      await send("/api/transactions", "PATCH", { ids, spendTagId: tagId });
      void refresh();
    } catch {
      setTagOverrides((currentMap) => ({ ...currentMap, ...prev }));
      setFailed("failed");
    }
  }

  async function setRowSpendTag(txId: number, tagId: number | null) {
    const previous = tagOverrides[txId] !== undefined ? tagOverrides[txId] : (rows.find((r) => r.id === txId)?.spendTagId ?? null);
    setTagOverrides((prev) => ({ ...prev, [txId]: tagId }));
    try {
      await send("/api/transactions", "PATCH", { id: txId, spendTagId: tagId });
    } catch {
      setTagOverrides((prev) => ({ ...prev, [txId]: previous }));
      setFailed("failed");
    }
  }

  const currentSpendTagId = current ? (tagOverrides[current.id] !== undefined ? tagOverrides[current.id] : (current.spendTagId ?? null)) : null;

  function toggleSelected(id: number) {
    setSelected((prev) => {
      const next = new Set(prev ?? []);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <div className={cn("flex flex-col gap-5 px-4 pt-[calc(var(--sat)+16px)] font-clear text-clear-ink lg:gap-7 lg:px-8 lg:pt-7 lg:pb-12", current && "pb-[calc(var(--bottom-bar-height)+28px)]")}>
      <SubpageHeading
        parentHref="/transactions"
        parentLabel={t("parent")}
        breadcrumbLabel={t("breadcrumb")}
        title={t("title")}
        subtitle={queue.length > 0 ? t("subtitle", { count: queue.length }) : t("subtitleDone")}
        actions={
          current && (
            <div
              role="group"
              aria-label={t("progressLabel", { index: position, total })}
              className="inline-flex h-[52px] items-center gap-3.5 rounded-full bg-clear-card pr-5 pl-2"
            >
              <span className="inline-flex h-9 items-center rounded-full bg-clear-primary px-3.5 text-sm font-extrabold tabular-nums text-clear-primary-ink">
                {t("progress", { index: position, total })}
              </span>
              <ClearProgress value={position / total} size="sm" className="w-24 sm:w-40" />
            </div>
          )
        }
      />

      {teach && <TeachRuleStrip teach={teach} categories={categories} onClose={() => setTeach(null)} onRuleCreated={() => void refresh()} />}

      {pendingRecharges.length > 0 && (
        <section aria-labelledby="pending-recharges-title" className="flex flex-col gap-3.5 rounded-clear-card bg-clear-card p-5 lg:px-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex min-w-0 flex-[1_1_300px] flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 id="pending-recharges-title" className="m-0 text-base font-bold">
                  {t("recharges.title", { count: pendingRecharges.length })}
                </h2>
                <ClearChip tone="butter" className="h-6 px-2.5 text-xs">
                  <MoneyText>{formatEur(pendingRechargeTotal)}</MoneyText>
                </ClearChip>
              </div>
              <p className="m-0 text-[13px] text-clear-muted">{t("recharges.impact")}</p>
            </div>
            {pendingRecharges.length > 1 && (
              <button
                type="button"
                onClick={() =>
                  setRechargeSelected((prev) =>
                    prev == null || prev.size === pendingRechargeIds.length ? new Set() : new Set(pendingRechargeIds),
                  )
                }
                className={clearButtonVariants({ variant: "ghost", size: "sm" })}
              >
                {activeRechargeIds.length === pendingRechargeIds.length ? t("recharges.clearAll") : t("recharges.selectAll")}
              </button>
            )}
          </div>
          <ul className="m-0 flex max-h-60 list-none flex-col gap-1.5 overflow-y-auto p-0">
            {pendingRecharges.map((r) => {
              const checked = rechargeSelected == null || rechargeSelected.has(r.id);
              return (
                <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-clear-row bg-clear-tile px-3 py-2 text-sm">
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={rechargeBusy}
                    aria-label={`${r.description} ${dayFmt.format(date(r.date))}`}
                    onChange={() =>
                      setRechargeSelected((prev) => {
                        const next = new Set(prev ?? pendingRechargeIds);
                        if (next.has(r.id)) next.delete(r.id);
                        else next.add(r.id);
                        return next;
                      })
                    }
                    className="size-4 shrink-0 cursor-pointer accent-clear-ink"
                  />
                  <span className="shrink-0 text-clear-ink-2 tabular-nums">{dayFmt.format(date(r.date))}</span>
                  <span className="min-w-0 flex-[1_1_8rem] truncate font-semibold" title={r.description}>
                    {r.description}
                  </span>
                  <Amount value={r.amount} sign="always" splitCents={false} className="ml-auto shrink-0 text-sm" />
                </li>
              );
            })}
          </ul>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={rechargeBusy || activeRechargeIds.length === 0}
              onClick={() => void decideRecharges("own_bancolombia", activeRechargeIds)}
              className={clearButtonVariants({ size: "sm" })}
            >
              {t("recharges.ownBancolombia")}
            </button>
            <button
              type="button"
              disabled={rechargeBusy || activeRechargeIds.length === 0}
              onClick={() => void decideRecharges("other_person", activeRechargeIds)}
              className={clearButtonVariants({ variant: "secondary", size: "sm" })}
            >
              {t("recharges.otherPerson")}
            </button>
            <button
              type="button"
              disabled={rechargeBusy || activeRechargeIds.length === 0}
              aria-expanded={rechargeSubOpen}
              onClick={() => setRechargeSubOpen((open) => !open)}
              className={clearButtonVariants({ variant: "surface", size: "sm" })}
            >
              {t("recharges.refundOrLoan")}
            </button>
            {rechargeSubOpen && (
              <>
                <button
                  type="button"
                  disabled={rechargeBusy || activeRechargeIds.length === 0}
                  onClick={() => void decideRecharges("reimbursement", activeRechargeIds)}
                  className={clearButtonVariants({ variant: "outline", size: "sm" })}
                >
                  {t("recharges.reimbursement")}
                </button>
                <button
                  type="button"
                  disabled={rechargeBusy || activeRechargeIds.length === 0}
                  onClick={() => void decideRecharges("loan_received", activeRechargeIds)}
                  className={clearButtonVariants({ variant: "outline", size: "sm" })}
                >
                  {t("recharges.loanReceived")}
                </button>
              </>
            )}
          </div>
        </section>
      )}

      {pendingHolderOut.length > 0 && (
        <section aria-labelledby="pending-holder-title" className="flex flex-col gap-3.5 rounded-clear-card bg-clear-card p-5 lg:px-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex min-w-0 flex-[1_1_300px] flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 id="pending-holder-title" className="m-0 text-base font-bold">
                  {t("holderMoves.title", { count: pendingHolderOut.length })}
                </h2>
                <ClearChip tone="butter" className="h-6 px-2.5 text-xs">
                  <MoneyText>{formatEur(pendingHolderTotal)}</MoneyText>
                </ClearChip>
              </div>
              <p className="m-0 text-[13px] text-clear-muted">{t("holderMoves.impact")}</p>
            </div>
            {pendingHolderOut.length > 1 && (
              <button
                type="button"
                onClick={() =>
                  setHolderSelected((prev) =>
                    prev == null || prev.size === pendingHolderIds.length ? new Set() : new Set(pendingHolderIds),
                  )
                }
                className={clearButtonVariants({ variant: "ghost", size: "sm" })}
              >
                {activeHolderIds.length === pendingHolderIds.length ? t("recharges.clearAll") : t("recharges.selectAll")}
              </button>
            )}
          </div>
          <ul className="m-0 flex max-h-60 list-none flex-col gap-1.5 overflow-y-auto p-0">
            {pendingHolderOut.map((r) => {
              const checked = holderSelected == null || holderSelected.has(r.id);
              return (
                <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-clear-row bg-clear-tile px-3 py-2 text-sm">
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={holderBusy}
                    aria-label={`${r.description} ${dayFmt.format(date(r.date))}`}
                    onChange={() =>
                      setHolderSelected((prev) => {
                        const next = new Set(prev ?? pendingHolderIds);
                        if (next.has(r.id)) next.delete(r.id);
                        else next.add(r.id);
                        return next;
                      })
                    }
                    className="size-4 shrink-0 cursor-pointer accent-clear-ink"
                  />
                  <span className="shrink-0 text-clear-ink-2 tabular-nums">{dayFmt.format(date(r.date))}</span>
                  <span className="min-w-0 flex-[1_1_8rem] truncate font-semibold" title={r.description}>
                    {r.description}
                  </span>
                  <Amount value={-Math.abs(r.amount)} sign="always" splitCents={false} className="ml-auto shrink-0 text-sm" />
                </li>
              );
            })}
          </ul>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={holderBusy || activeHolderIds.length === 0}
              onClick={() => void decideHolderMoves("own_bancolombia", activeHolderIds)}
              className={clearButtonVariants({ size: "sm" })}
            >
              {t("holderMoves.ownMoney")}
            </button>
            <button
              type="button"
              disabled={holderBusy || activeHolderIds.length === 0}
              onClick={() => void decideHolderMoves("other_person", activeHolderIds)}
              className={clearButtonVariants({ variant: "secondary", size: "sm" })}
            >
              {t("holderMoves.otherPerson")}
            </button>
          </div>
        </section>
      )}

      {!teach && worthTeaching.length > 0 && (
        <section data-tip-anchor="reviewTeach" aria-labelledby="review-teach-title" className="flex flex-col gap-3.5 rounded-clear-card bg-clear-card p-5 lg:px-6">
          <div className="flex flex-col gap-1">
            <h2 id="review-teach-title" className="m-0 text-base font-bold">{t("teach.title")}</h2>
            <p className="m-0 text-[13px] text-clear-muted">{t("teach.body", { min: TEACH_MIN })}</p>
          </div>
          <ul className="m-0 grid list-none gap-2.5 p-0 sm:grid-cols-2 xl:grid-cols-3">
            {worthTeaching.map((rs) => {
              const first = rs[0];
              const name = first.merchantName ?? resolveDisplayName(first);
              return (
                <li key={first.merchantId} className="flex min-w-0 items-center gap-3 rounded-clear-tile bg-clear-tile py-2.5 pr-2.5 pl-3">
                  <Icon iconKey={first.merchantIcon ?? null} color={first.merchantColor ?? null} soft size="md" />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate text-[15px] font-bold">{name}</span>
                    <span className="truncate text-[13px] text-clear-muted">{t("teach.waiting", { count: rs.length })}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setTeachRow(first);
                      setTeachPickerOpen(true);
                    }}
                    aria-haspopup="dialog"
                    aria-label={t("teach.fileLabel", { name })}
                    className={clearButtonVariants({ size: "sm" })}
                  >
                    {t("teach.file")}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* Switch between one-by-one review and recipient groups for quick post-import sorting. */}
      {queue.length > 0 && (
        <Segmented
          label={t("viewMode.label")}
          value={viewMode}
          onChange={setViewMode}
          items={[
            { value: "single", label: t("viewMode.single") },
            { value: "grouped", label: t("viewMode.grouped", { count: recipientGroups.length }) },
          ]}
          className="self-start"
        />
      )}

      {viewMode === "grouped" && queue.length > 0 ? (
        <section aria-label={t("grouped.title")} className="flex flex-col gap-3">
          <p className="m-0 text-[13px] text-clear-muted">{t("grouped.hint")}</p>
          <ul className="m-0 grid list-none grid-cols-1 gap-3 p-0 lg:grid-cols-2 xl:grid-cols-3">
            {recipientGroups.map((group) => {
              const first = group.rows[0];
              return (
                <li key={group.key} className="flex min-w-0 flex-col">
                  <ClearCard className="flex-1 gap-3 p-4">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <Icon iconKey={first.merchantIcon ?? null} color={first.merchantColor ?? null} soft size="sm" />
                      <span className="min-w-0 flex-1 truncate text-[15px] font-bold">{group.name}</span>
                      <span className="shrink-0 font-extrabold tabular-nums">
                        <MoneyText>{formatEur(group.total)}</MoneyText>
                      </span>
                    </div>
                    <span className="text-[13px] text-clear-muted">{t("teach.waiting", { count: group.rows.length })}</span>
                    {group.expenseOnly && spendTags.length > 0 && (
                      <div role="group" aria-label={t("forLabel")} className="flex flex-wrap gap-1.5">
                        {spendTags.map((tag) => {
                          const allOn = group.rows.every((r) => (tagOverrides[r.id] !== undefined ? tagOverrides[r.id] : r.spendTagId) === tag.id);
                          return (
                            <button
                              key={tag.id}
                              type="button"
                              aria-pressed={allOn}
                              onClick={() => void setGroupSpendTag(group.rows, tag.id)}
                              className={cn(
                                "inline-flex h-8 cursor-pointer items-center rounded-full transition-colors",
                                allOn ? "ring-2 ring-clear-ink ring-offset-2 ring-offset-clear-card" : "opacity-80 hover:opacity-100",
                              )}
                            >
                              <SpendTagChip name={tag.name} color={tag.color} className="h-8 px-3 text-xs" />
                            </button>
                          );
                        })}
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setGroupPicker({ name: group.name, rows: group.rows });
                        setGroupDecisionOpen(true);
                      }}
                      className={cn(clearButtonVariants({ size: "sm" }), "mt-auto self-start")}
                    >
                      {t("teach.file")}
                    </button>
                  </ClearCard>
                </li>
              );
            })}
          </ul>
        </section>
      ) : (
      /* One column up to xl (the transaction, then the queue, each full width); from xl
          the transaction takes two thirds and the queue column one third. `items-start`
          keeps the transaction card at its own height instead of stretching to the
          queue's and showing empty space under its footer. */
      <div className="grid gap-5 xl:grid-cols-3 xl:items-start">
        {!current ? (
          <EmptyCard />
        ) : (
          <ClearCard data-tip-anchor="needsReviewCard" aria-labelledby="review-current-title" className="gap-6 p-5 lg:p-7 xl:col-span-2">
            {/* The transaction */}
            <div className="flex flex-wrap items-start justify-between gap-5">
              <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-2.5">
                <h2 id="review-current-title" className="m-0 text-[13px] font-bold text-clear-ink-2">
                  {t("statement")}
                </h2>
                <span className="max-w-full self-start break-all rounded-clear-row bg-clear-tile px-4 py-3 text-sm font-bold tracking-[0.04em]">
                  {current.description}
                </span>
                {resolveDisplayName(current) !== current.description && (
                  <span className="text-[15px] font-bold">{resolveDisplayName(current)}</span>
                )}
                <span className="inline-flex items-center gap-2 text-sm text-clear-ink-2">
                  <IconCalendar size={16} stroke={2} aria-hidden />
                  <span className="first-letter:uppercase">{[longFmt.format(date(current.date)), current.bankName, current.isProvisional ? tTags("provisional") : null].filter(Boolean).join(" · ")}</span>
                </span>
              </div>
              <div className="flex flex-col items-start gap-2 sm:items-end">
                <Amount value={signedValue(current)} sign="always" className={cn("text-[40px] leading-none lg:text-[48px]", signedValue(current) > 0 && "text-clear-positive")} />
                <ClearChip tone="peach" className="text-clear-ember-text" icon={<span aria-hidden className="size-2 rounded-full bg-clear-ember" />}>
                  {t("chip")}
                </ClearChip>
              </div>
            </div>

            {/* Cash withdrawal: never lose what the cash was spent on. */}
            {currentIsCashWithdrawal && (
              <div className="flex flex-col gap-3 rounded-clear-tile bg-clear-mint/60 p-4">
                <div className="flex items-start gap-2.5">
                  <span aria-hidden className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-clear-card text-clear-mint-ink">
                    <IconCash size={18} stroke={2.2} />
                  </span>
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <h3 className="m-0 text-[15px] font-bold">{tMoves("cash.title")}</h3>
                    <p className="m-0 text-[13px] text-clear-ink-2">{tMoves("cash.hint")}</p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setPickerOpen(true)}
                    className={cn(clearButtonVariants({ variant: "secondary", size: "sm" }), "min-h-11")}
                  >
                    {tMoves("cash.spentOn")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSplitOpen(true)}
                    className={cn(clearButtonVariants({ variant: "secondary", size: "sm" }), "min-h-11")}
                  >
                    {tMoves("cash.splitSpent")}
                  </button>
                  <button
                    type="button"
                    aria-pressed={stagedString === "cash_to_wallet"}
                    onClick={() => setPicked({ id: current.id, choice: "cash_to_wallet" })}
                    className={cn(
                      clearButtonVariants({ variant: stagedString === "cash_to_wallet" ? "primary" : "surface", size: "sm" }),
                      "min-h-11",
                    )}
                  >
                    {tMoves("cash.keepAsCash")}
                    {stagedString === "cash_to_wallet" && <IconCheck size={15} stroke={3} aria-hidden />}
                  </button>
                </div>
              </div>
            )}

            {/* Plain-language choices adapted to direction */}
            <div data-tip-anchor="reviewTransfer" className="flex flex-col gap-2.5">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <h3 id={`${ruleLabelId}-move`} className="m-0 text-base font-bold">{tMoves("peopleTitle")}</h3>
                <span className="text-[13px] text-clear-muted">{tMoves("peopleHelp")}</span>
              </div>
              <div role="group" aria-labelledby={`${ruleLabelId}-move`} className="flex flex-wrap gap-2">
                {peopleChoicesFor(current.direction).map((choice) => {
                  const isStandard = choice === "expense" || choice === "income";
                  const on = isStandard ? stagedIsCategoryMode && stagedString !== "gift_sent" && stagedString !== "gift_received" : stagedString === choice;
                  const ChoiceIcon = PEOPLE_ICONS[choice];
                  return (
                    <button
                      key={choice}
                      type="button"
                      data-suggestion="true"
                      aria-pressed={on}
                      onClick={() => {
                        if (isStandard) {
                          setPicked({ id: current.id, choice: suggested[0]?.id ?? choice });
                        } else {
                          setPicked({ id: current.id, choice });
                        }
                      }}
                      className={cn(
                        "inline-flex min-h-12 cursor-pointer items-center gap-2 rounded-full border-2 bg-clear-tile pr-[16px] pl-1.5 text-left text-[15px] font-bold outline-none transition-colors focus-visible:ring-3 focus-visible:ring-clear-ember/50",
                        on ? "border-clear-ink" : "border-transparent hover:bg-clear-line",
                      )}
                    >
                      <span aria-hidden className="inline-flex size-[34px] shrink-0 items-center justify-center rounded-full bg-clear-sky text-clear-sky-ink">
                        <ChoiceIcon size={16} stroke={2.2} />
                      </span>
                      {tMoves(`people.${choice}`)}
                      {on && <IconCheck size={16} stroke={3} aria-hidden />}
                    </button>
                  );
                })}
              </div>
              {stagedString && stagedString !== "cash_to_wallet" && (
                <p className="m-0 text-[13px] text-clear-ink-2">{tMoves(`peopleEffect.${stagedString}`)}</p>
              )}
              {stagedString === "cash_to_wallet" && (
                <p className="m-0 text-[13px] text-clear-ink-2">{tMoves("cash.keepAsCashEffect")}</p>
              )}
            </div>

            {/* Category suggestions (only when filing as ordinary Expense or Income) */}
            {stagedIsCategoryMode && (
              <>
                <div className="flex flex-col gap-2.5">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                    <h3 id={`${ruleLabelId}-sugg`} className="m-0 text-base font-bold">
                      {t("suggested")}
                    </h3>
                    <span className="text-[13px] text-clear-muted">{suggested.length > 0 ? t("suggestedHelp") : t("noSuggestions")}</span>
                  </div>
                  <div role="group" aria-labelledby={`${ruleLabelId}-sugg`} className="flex flex-wrap gap-2.5">
                    {suggested.map((c) => {
                      const on = stagedId === c.id;
                      return (
                        <button
                          key={c.id}
                          type="button"
                          data-suggestion="true"
                          aria-pressed={on}
                          onClick={() => setPicked({ id: current.id, choice: c.id })}
                          className={cn(
                            "inline-flex h-12 cursor-pointer items-center gap-2.5 rounded-full border-2 bg-clear-tile pr-[18px] pl-1.5 text-[15px] font-bold outline-none transition-colors focus-visible:ring-3 focus-visible:ring-clear-ember/50",
                            on ? "border-clear-ink" : "border-transparent hover:bg-clear-line",
                          )}
                        >
                          <span aria-hidden className="inline-flex shrink-0 [&>*]:size-[34px]!">
                            <Icon iconKey={c.icon} color={c.color} soft round size="sm" glyphSize={16} />
                          </span>
                          {c.name}
                          {aiPick?.id === c.id && (
                            <span title={t("ai.picked")} className="inline-flex text-clear-ember-text">
                              <IconSparkles size={16} stroke={2.2} aria-hidden />
                              <span className="sr-only">{t("ai.picked")}</span>
                            </span>
                          )}
                          {on && <IconCheck size={16} stroke={3} aria-hidden />}
                        </button>
                      );
                    })}
                    {aiReady && (
                      <button
                        type="button"
                        data-tip-anchor="aiCategories"
                        onClick={askAi}
                        disabled={aiBusy || aiDone}
                        className={cn(clearButtonVariants({ variant: "secondary" }), "h-12 px-[18px]")}
                      >
                        <IconSparkles aria-hidden />
                        {aiBusy ? t("ai.asking") : aiDone && !aiPick ? t("ai.noPick") : t("ai.ask")}
                      </button>
                    )}
                  </div>
                  {aiError && (
                    <p role="alert" className="m-0 text-[13px] font-semibold text-clear-negative">{aiError}</p>
                  )}
                </div>

                <MostUsed
                  categories={mostUsed}
                  stagedId={stagedId}
                  onPick={(id) => setPicked({ id: current.id, choice: id })}
                  onAll={() => setPickerOpen(true)}
                />
              </>
            )}

            {/* Gift or support category pills */}
            {stagedIsGift && (
              <div className="rounded-clear-tile bg-clear-tile p-4">
                <GiftCategoryPills
                  categories={categories}
                  direction={current.direction}
                  selectedCategoryId={giftCategoryId}
                  onSelect={(catId) => updateExtra({ giftCategoryId: catId })}
                  onOther={() => setPickerOpen(true)}
                />
              </div>
            )}

            {/* Optional "For" tag (never required to save & next). */}
            {current.direction === "expense" && !current.isReimbursement && !current.isInternalTransfer && stagedIsCategoryMode && spendTags.length > 0 && (
              <div className="flex flex-col gap-2">
                <span className="text-sm font-bold text-clear-ink-2">{t("forLabel")}</span>
                <div role="group" aria-label={t("forLabel")} className="flex flex-wrap gap-2">
                  {spendTags.map((tag) => {
                    const on = currentSpendTagId === tag.id;
                    return (
                      <button
                        key={tag.id}
                        type="button"
                        aria-pressed={on}
                        onClick={() => void setRowSpendTag(current.id, on ? null : tag.id)}
                        className={cn(
                          "inline-flex h-9 cursor-pointer items-center rounded-full transition-colors",
                          on ? "ring-2 ring-clear-ink ring-offset-2 ring-offset-clear-card" : "opacity-80 hover:opacity-100",
                        )}
                      >
                        <SpendTagChip name={tag.name} color={tag.color} className="h-9 px-3.5 text-[13px]" />
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="grid gap-3.5 sm:grid-cols-2">
              {stagedDebtDir && (
                <div className="rounded-clear-tile bg-clear-tile p-3.5 sm:col-span-2">
                  <PersonDebtPicker
                    direction={stagedDebtDir}
                    debts={debts}
                    debtId={debtId}
                    newDebtName={newDebtName}
                    onChange={(next) => updateExtra(next)}
                    idPrefix={ruleLabelId}
                  />
                </div>
              )}
              {(stagedString === "own_account" || stagedString === "credit_card_payment" || stagedString === "cash_to_wallet") && otherAccountOptions.length > 0 && (
                <div className="flex flex-col gap-1.5">
                  <span id={`${ruleLabelId}-account`} className="text-[13px] font-bold text-clear-ink-2">
                    {stagedString === "cash_to_wallet" ? tMoves("cash.accountLabel") : tMoves("otherAccount")}
                  </span>
                  <ClearSelect
                    value={otherAccount}
                    onChange={(value) => updateExtra({ account: value })}
                    ariaLabelledBy={`${ruleLabelId}-account`}
                    options={[
                      { value: "", label: stagedString === "cash_to_wallet" ? tMoves("cash.autoCreate") : tMoves("noOtherAccount") },
                      ...otherAccountOptions
                        .filter((a) => (stagedString === "cash_to_wallet" ? a.cardType === "cash" : true))
                        .map((a) => ({
                          value: a.accountNumber,
                          label: `${a.displayName ?? a.accountNumber} · ${typeLabels.bankType(a.cardType)}`,
                        })),
                    ]}
                  />
                  <span className="text-[13px] text-clear-muted">
                    {stagedString === "cash_to_wallet" ? tMoves("cash.accountHint") : tMoves("otherAccountHint")}
                  </span>
                </div>
              )}
              <ClearField label={tMoves("note")} htmlFor={`${ruleLabelId}-note`}>
                <ClearInput
                  id={`${ruleLabelId}-note`}
                  value={note}
                  maxLength={MOVEMENT_NOTE_MAX}
                  placeholder={tMoves("notePlaceholder")}
                  onChange={(e) => updateExtra({ note: e.target.value })}
                />
              </ClearField>
            </div>

            {/* The rule: only categories have one. */}
            {ruleAvailable && stagedIsCategoryMode && (
              <RuleSwitchCard
                className="py-3.5 lg:px-[18px]"
                rules={ruleSpecs}
                similarIds={ruleSimilarIds}
                categorizedIds={ruleCategorizedIds}
                skipIds={[current.id]}
                checked={withRule}
                onCheckedChange={setRuleOn}
                disabled={stagedId == null || busy}
                excluded={excluded}
                onExcludedChange={(ids) => setExcludedFor({ id: current.id, ids })}
                onEditRule={busy ? undefined : () => setRuleDialogOpen(true)}
                tipActive={!selectMode}
              />
            )}

            {/* Actions. Phones: docked above the tab bar instead (below), so only an error
                shows here. */}
            <div className={cn("flex-wrap items-center gap-2.5 border-t border-clear-ground pt-4", failed ? "flex" : "hidden lg:flex")}>
              {failed ? (
                <p role="alert" className="m-0 min-w-0 flex-[1_1_200px] text-[13px] font-semibold text-clear-negative">
                  {failed === "month_closed" ? t("monthClosed") : t("failed")}
                </p>
              ) : (
                <span className="hidden min-w-0 flex-[1_1_200px] text-[13px] text-clear-muted lg:inline">{t("keys")}</span>
              )}
              <div className="hidden flex-1 flex-wrap justify-end gap-2.5 lg:flex lg:flex-none">
                <button type="button" onClick={() => setDetailOpen(true)} aria-haspopup="dialog" className={clearButtonVariants({ variant: "secondary" })}>
                  <IconListDetails aria-hidden />
                  {t("details")}
                </button>
                {queue.length > 1 && (
                  <button type="button" onClick={skip} disabled={busy} className={clearButtonVariants({ variant: "secondary" })}>
                    {t("skip")}
                  </button>
                )}
                <button type="button" onClick={save} disabled={!canSave} className={clearButtonVariants()}>
                  {busy ? t("saving") : t("save")}
                  <IconArrowRight aria-hidden />
                </button>
              </div>
            </div>
          </ClearCard>
        )}

        {/* The queue and why it matters, stacked: one column at every width. */}
        <div className={cn("flex min-w-0 flex-col gap-5 xl:col-span-1", !current && "xl:col-span-3")}>
          {queue.length > 0 && (
            <ClearCard aria-labelledby="review-queue-title" className="gap-3.5">
              <ClearCardHeader
                title={<span id="review-queue-title">{t("queue.title")}</span>}
                subtitle={t("queue.count", { count: queue.length })}
                action={
                  queue.length > 1 && (
                    <button
                      type="button"
                      data-tip-anchor="needsReviewSelect"
                      onClick={() => setSelected(selectMode ? null : new Set())}
                      aria-pressed={selectMode}
                      className={clearButtonVariants({ variant: "secondary", size: "sm" })}
                    >
                      {selectMode ? t("queue.done") : t("queue.select")}
                    </button>
                  )
                }
              />
              <ol className="m-0 flex list-none flex-col gap-1 p-0">
                {visible.map((r, i) => {
                  const isCurrent = r.id === current?.id;
                  const isPicked = selected?.has(r.id) ?? false;
                  const value = signedValue(r);
                  const name = resolveDisplayName(r);
                  return (
                    <li key={r.id}>
                      <QueueRowButton
                        selectMode={selectMode}
                        onTap={() => (selectMode ? toggleSelected(r.id) : setCurrentId(r.id))}
                        onStartSelect={() => setSelected(new Set([r.id]))}
                        aria-current={!selectMode && isCurrent ? "step" : undefined}
                        aria-pressed={selectMode ? isPicked : undefined}
                        aria-label={selectMode ? t("queue.selectRow", { name }) : undefined}
                        className={cn(
                          "flex min-h-16 w-full cursor-pointer select-none items-center gap-3 rounded-clear-row px-3 text-left outline-none transition-colors [-webkit-touch-callout:none] [touch-action:pan-y] focus-visible:ring-3 focus-visible:ring-clear-ember/50",
                          selectMode ? (isPicked ? "bg-clear-peach" : "hover:bg-clear-tile") : isCurrent ? "bg-clear-tile" : "hover:bg-clear-tile",
                        )}
                      >
                        {selectMode ? (
                          <span
                            aria-hidden
                            className={cn(
                              "inline-flex size-10 shrink-0 items-center justify-center rounded-clear-icon border-2",
                              isPicked ? "border-clear-ink bg-clear-primary text-clear-primary-ink" : "border-clear-line text-transparent",
                            )}
                          >
                            <IconCheck size={18} stroke={3} />
                          </span>
                        ) : (
                          <span
                            aria-hidden
                            className={cn(
                              "inline-flex size-10 shrink-0 items-center justify-center rounded-clear-icon text-sm font-extrabold tabular-nums",
                              isCurrent ? "bg-clear-ember text-clear-ember-ink" : "bg-clear-peach text-clear-ember-text",
                            )}
                          >
                            {i + 1}
                          </span>
                        )}
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className="truncate text-sm font-bold">{name}</span>
                          <span className="truncate text-[13px] text-clear-muted">
                            {[r.isProvisional ? tTags("provisional") : null, isCurrent && !selectMode ? t("queue.now") : null, dayFmt.format(date(r.date)), r.bankName].filter(Boolean).join(" · ")}
                          </span>
                        </span>
                        <Amount value={value} sign="always" splitCents={false} className={cn("shrink-0 text-[15px]", value > 0 && "text-clear-positive")} />
                      </QueueRowButton>
                    </li>
                  );
                })}
              </ol>
              {hasMore && (
                <button type="button" onClick={() => setVisibleCount((c) => c + PAGE_SIZE)} className={cn(clearButtonVariants({ variant: "secondary", size: "sm" }), "self-center")}>
                  {t("queue.showMore", { count: Math.min(PAGE_SIZE, queue.length - visible.length) })}
                </button>
              )}
              <div className="flex flex-wrap justify-between gap-3 rounded-clear-tile bg-clear-tile px-3.5 py-3 text-[13px] text-clear-ink-2">
                <span>{t("queue.waiting")}</span>
                <span className="font-bold tabular-nums text-clear-ink">
                  <MoneyText>{t("queue.totals", { out: formatEur(out), in: formatEur(inn) })}</MoneyText>
                </span>
              </div>
            </ClearCard>
          )}

          <section aria-labelledby="review-why-title" className="flex items-start gap-3.5 rounded-clear-card bg-clear-sky px-6 py-[22px] text-clear-ink">
            <span aria-hidden className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-clear-card text-clear-sky-ink">
              <IconInfoCircle size={20} stroke={2} />
            </span>
            <div className="flex flex-col gap-1.5">
              <h2 id="review-why-title" className="m-0 text-base font-bold">{t("why.title")}</h2>
              <p className="m-0 text-sm leading-normal text-clear-sky-ink">{t("why.body")}</p>
            </div>
          </section>
        </div>
      </div>
      )}

      {/* Phones: Details, Skip and Save and next docked above the tab bar, always in
          reach however long the card gets. Steps aside for the bulk bar or grouped view. */}
      {current && !selectMode && viewMode === "single" && (
        <div
          data-hide-under-sheet=""
          data-replaces-tab-bar=""
          className="fixed inset-x-4 z-[55] flex gap-2 rounded-full bg-clear-card p-2 shadow-clear-float lg:hidden"
          style={{ bottom: "var(--bottom-bar-offset)" }}
        >
          <button
            type="button"
            onClick={() => setDetailOpen(true)}
            aria-haspopup="dialog"
            aria-label={t("details")}
            className={cn(clearButtonVariants({ variant: "secondary", size: "icon" }), "size-11 shrink-0")}
          >
            <IconListDetails aria-hidden />
          </button>
          {queue.length > 1 && (
            <button type="button" onClick={skip} disabled={busy} className={cn(clearButtonVariants({ variant: "secondary" }), "h-11 min-w-0 flex-1 px-3")}>
              {t("skip")}
            </button>
          )}
          <button type="button" onClick={save} disabled={!canSave} className={cn(clearButtonVariants(), "h-auto min-h-11 min-w-0 flex-[2] px-3 leading-tight whitespace-normal")}>
            {busy ? t("saving") : t("save")}
            <IconArrowRight aria-hidden />
          </button>
        </div>
      )}

      {current && (
        <>
          <RuleDialog
            open={ruleDialogOpen}
            onOpenChange={setRuleDialogOpen}
            initial={ruleInitial}
            title={t("editRule.title")}
            subtitle={t("editRule.subtitle")}
            categories={categories}
            submitLabel={t("editRule.submit")}
            onSubmit={applyEditedRule}
          />
          <CategoryPickerSheet
            categories={categories}
            open={pickerOpen}
            onOpenChange={setPickerOpen}
            apply={{
              ids: [current.id],
              names: [resolveDisplayName(current)],
              onApplied: (categoryId, ids, ruleCreated) => {
                if (categoryId != null) {
                  setTeach(ruleCreated || current.recurringItemId != null ? null : { transactionId: current.id, categoryId });
                  markSorted(ids);
                }
                void refresh();
              },
            }}
          />
          <TransactionPanelSheet
            row={detailOpen ? current : null}
            categories={categories}
            savingsGoals={savingsGoals}
            onClose={() => setDetailOpen(false)}
            onCategorized={(_previous, _name, categoryId) => {
              // Categorised in the panel: it no longer needs review.
              if (categoryId != null) {
                setDetailOpen(false);
                markSorted([current.id]);
              }
              router.refresh();
            }}
          />
        </>
      )}

      {current && (
        <SplitTransactionDialog
          open={splitOpen}
          onOpenChange={(open) => {
            setSplitOpen(open);
            if (!open) void refresh();
          }}
          transactionId={current.id}
          subtitle={`${resolveDisplayName(current)} · ${dayFmt.format(date(current.date))} · ${formatEur(Math.abs(current.amount))}`}
          totalAmount={Math.abs(current.correctedAmount ?? current.amount)}
          categories={categories}
          initialSplits={[]}
          spendTags={spendTags}
          parentSpendTagId={currentSpendTagId}
        />
      )}

      {groupPicker && (
        <>
          <PeopleMoneyDialog
            key={`${groupPicker.name}-${groupPicker.rows.map((r) => r.id).join(",")}`}
            open={groupDecisionOpen}
            onOpenChange={setGroupDecisionOpen}
            title={tMoves("peopleTitle")}
            subtitle={`${groupPicker.name} · ${t("teach.waiting", { count: groupPicker.rows.length })}`}
            ids={groupPicker.rows.map((r) => r.id)}
            direction={groupPicker.rows[0]?.direction === "income" ? "income" : "expense"}
            categories={categories}
            debts={debts}
            accounts={accounts}
            isGroup
            isCashWithdrawal={groupPicker.rows.every((r) => isCashWithdrawalText(r.description, r.rawDescription))}
            onPickCategory={() => setGroupPickerOpen(true)}
            onDone={({ ids }) => {
              setTeach(null);
              markSorted(ids);
              void refresh();
            }}
          />
          <CategoryPickerSheet
            categories={categories}
            open={groupPickerOpen}
            onOpenChange={setGroupPickerOpen}
            title={t("teach.pickTitle", { name: groupPicker.name })}
            apply={{
              ids: groupPicker.rows.map((r) => r.id),
              names: [groupPicker.name],
              onApplied: (categoryId, ids, ruleCreated) => {
                if (categoryId != null) {
                  const first = groupPicker.rows[0];
                  setTeach(ruleCreated || !first ? null : { transactionId: first.id, categoryId, merchantName: first.merchantName ?? groupPicker.name });
                  markSorted(ids);
                }
                setGroupPickerOpen(false);
                void refresh();
              },
            }}
          />
        </>
      )}

      {/* "Worth teaching": files the merchant's newest transaction, then the teach strip
          offers Always for the rest. */}
      {teachRow && (
        <CategoryPickerSheet
          categories={categories}
          open={teachPickerOpen}
          onOpenChange={setTeachPickerOpen}
          title={t("teach.pickTitle", { name: teachRow.merchantName ?? resolveDisplayName(teachRow) })}
          apply={{
            ids: [teachRow.id],
            names: [resolveDisplayName(teachRow)],
            onApplied: (categoryId, ids, ruleCreated) => {
              if (categoryId != null) {
                setTeach(ruleCreated ? null : { transactionId: teachRow.id, categoryId, merchantName: teachRow.merchantName });
                markSorted(ids);
              }
              setTeachPickerOpen(false);
              void refresh();
            },
            onTransfer: () => teachAsTransfer(teachRow),
          }}
        />
      )}

      {selectMode && selected.size > 0 && (
        <TransactionBulkBar
          selectedIds={[...selected]}
          categories={categories}
          spendTags={spendTags}
          allExcluded={queue.filter((r) => selected.has(r.id)).every((r) => !!r.excludeFromReports)}
          total={queue.length}
          allSelected={selected.size === queue.length}
          onSelectAll={() => setSelected((prev) => (prev && prev.size === queue.length ? new Set() : new Set(queue.map((r) => r.id))))}
          onDone={() => setSelected(null)}
          onCategorized={(ids) => {
            setTeach(null);
            markSorted(ids);
          }}
        />
      )}

      <PageTour id="needsReview" ready={current != null && !selectMode} />
      <ContextualTip id="reviewBulkRules" active={selectMode && selected.size > 1} />
      <AnchoredTip id="aiCategories" anchor="aiCategories" active={aiReady && current != null} />
      <AnchoredTip id="aiPicksKept" anchor="aiCategories" active={aiReady && aiPickStored} />
      <AnchoredTip id="reviewTeach" anchor="reviewTeach" active={!teach && worthTeaching.length > 0} />
    </div>
  );
}

/**
 * A queue row. A tap opens it (or ticks it in select mode); pressing and holding (phones)
 * or a Shift- or Ctrl/Cmd-click (desktop) starts select mode with this row ticked, as
 * in Activity.
 */
function QueueRowButton({
  selectMode,
  onTap,
  onStartSelect,
  ...props
}: Omit<React.ComponentProps<"button">, "onClick" | "type"> & { selectMode: boolean; onTap: () => void; onStartSelect: () => void }) {
  const { longPressProps, consumeClick } = useLongPress(onStartSelect, !selectMode);
  return (
    <button
      type="button"
      {...props}
      {...longPressProps}
      onClick={(e) => {
        // The click after a completed hold would otherwise untick the row just ticked.
        if (consumeClick()) return;
        if (!selectMode && (e.shiftKey || e.ctrlKey || e.metaKey)) onStartSelect();
        else onTap();
      }}
    />
  );
}

/** Nothing left to sort: a simple shape, one sentence and the way back. */
function EmptyCard() {
  const t = useTranslations("needsReview.empty");
  return (
    <ClearCard aria-labelledby="review-empty-title" className="items-center justify-center gap-6 px-6 py-12 text-center xl:col-span-3">
      <svg width="260" height="200" viewBox="0 0 260 200" fill="none" aria-hidden className="h-auto w-full max-w-[260px]">
        <circle cx="130" cy="104" r="86" fill="var(--clr-mint)" />
        <rect x="62" y="58" width="136" height="30" rx="15" fill="var(--clr-card)" stroke="var(--clr-ink)" strokeWidth="2.5" />
        <rect x="62" y="100" width="136" height="30" rx="15" fill="var(--clr-card)" stroke="var(--clr-ink)" strokeWidth="2.5" />
        <rect x="62" y="142" width="136" height="30" rx="15" fill="var(--clr-card)" stroke="var(--clr-placeholder)" strokeWidth="2.2" strokeDasharray="5 4" />
        <circle cx="80" cy="73" r="7" fill="var(--clr-butter)" stroke="var(--clr-ink)" strokeWidth="2" />
        <circle cx="80" cy="115" r="7" fill="var(--clr-sky)" stroke="var(--clr-ink)" strokeWidth="2" />
        <path d="M96 73h52M96 115h40" stroke="var(--clr-line)" strokeWidth="5" strokeLinecap="round" />
        <circle cx="206" cy="48" r="20" fill="var(--clr-primary)" />
        <path d="M197 48l6 6 12-12" stroke="var(--clr-primary-ink)" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="42" cy="140" r="6" fill="var(--clr-ember)" />
      </svg>
      <div className="flex flex-col items-center gap-2.5">
        <h2 id="review-empty-title" className="m-0 text-2xl font-extrabold tracking-[-0.02em]">{t("title")}</h2>
        <p className="m-0 max-w-[480px] text-base leading-normal text-clear-ink-2">{t("body")}</p>
      </div>
      <Link href="/transactions" className={clearButtonVariants({ size: "lg" })}>
        {t("back")}
      </Link>
    </ClearCard>
  );
}

/** Chip geometry, for working out how many fit on two lines (see MostUsed). */
const CHIP_GAP = 8;
const CHIP_CHROME = 5 + 28 + 8 + 14 + 4; // left pad, icon, gap, right pad, border

/**
 * "Most used": the categories used most over the last six months, as compact chips that
 * stage the category like a suggestion; All categories at the end opens the full picker.
 * Desktop wraps them on at most two lines (dropping the least used that don't fit);
 * phones show one row to swipe sideways.
 */
function MostUsed({
  categories,
  stagedId,
  onPick,
  onAll,
}: {
  categories: Category[];
  stagedId: number | null;
  onPick: (id: number) => void;
  onAll: () => void;
}) {
  const t = useTranslations("needsReview");
  const labelId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  // How many chips fit on two lines beside All categories (desktop), measured from the
  // labels' widths whenever the card's width changes.
  const [fit, setFit] = useState(categories.length);
  const namesKey = categories.map((c) => c.name).join("\u0000");
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const ctx = document.createElement("canvas").getContext("2d");
    function measure() {
      if (!el || !ctx) return;
      const style = getComputedStyle(el);
      ctx.font = `700 14px ${style.fontFamily}`;
      const width = el.clientWidth;
      const widths = namesKey ? namesKey.split("\u0000").map((n) => Math.ceil(ctx.measureText(n).width) + CHIP_CHROME) : [];
      const allWidth = Math.ceil(ctx.measureText(el.dataset.allLabel ?? "").width) + 14 * 2 + 16 + 6 + 3;
      let count = widths.length;
      for (; count >= 0; count--) {
        // Lay out `count` chips and All categories; stop at the first count that stays on two lines.
        let lines = 1;
        let x = 0;
        for (const w of [...widths.slice(0, count), allWidth]) {
          if (x > 0 && x + CHIP_GAP + w > width) {
            lines++;
            x = w;
          } else x = x === 0 ? w : x + CHIP_GAP + w;
        }
        if (lines <= 2) break;
      }
      setFit(Math.max(0, count));
    }
    // Also fires once on observe, for the first measurement.
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [namesKey]);

  const chip =
    "inline-flex h-10 flex-none cursor-pointer items-center gap-2 rounded-full border-2 bg-clear-tile pr-3.5 pl-[5px] text-sm font-bold whitespace-nowrap outline-none transition-colors focus-visible:ring-3 focus-visible:ring-clear-ember/50";

  return (
    <div className="flex flex-col gap-2 lg:gap-2.5">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <h3 id={labelId} className="m-0 text-[15px] font-bold lg:text-base">
          {t("mostUsed")}
        </h3>
        <span className="hidden text-[13px] text-clear-muted lg:inline">{t("mostUsedHelp")}</span>
      </div>
      <div
        ref={listRef}
        role="group"
        aria-labelledby={labelId}
        data-all-label={t("allCategories")}
        className="scrollbar-hide -mx-5 flex gap-2 overflow-x-auto px-5 lg:mx-0 lg:flex-wrap lg:overflow-visible lg:px-0"
      >
        {categories.map((c, i) => {
          const on = stagedId === c.id;
          return (
            <button
              key={c.id}
              type="button"
              data-suggestion="true"
              aria-pressed={on}
              onClick={() => onPick(c.id)}
              className={cn(chip, on ? "border-clear-ink" : "border-transparent hover:bg-clear-line", i >= fit && "lg:hidden")}
            >
              <span aria-hidden className="inline-flex shrink-0 [&>*]:size-7!">
                <Icon iconKey={c.icon} color={c.color} soft round size="xs" glyphSize={14} />
              </span>
              {c.name}
              {on && <IconCheck size={14} stroke={3} aria-hidden />}
            </button>
          );
        })}
        <button
          type="button"
          onClick={onAll}
          aria-haspopup="dialog"
          className="inline-flex h-10 flex-none cursor-pointer items-center gap-1.5 rounded-full border-[1.5px] border-clear-line px-3.5 text-sm font-bold whitespace-nowrap text-clear-ink transition-colors outline-none hover:bg-clear-tile focus-visible:ring-3 focus-visible:ring-clear-ember/50"
        >
          <IconCategory size={16} stroke={2} aria-hidden />
          {t("allCategories")}
          <IconChevronRight size={14} stroke={2.2} aria-hidden className="lg:hidden" />
        </button>
      </div>
    </div>
  );
}
