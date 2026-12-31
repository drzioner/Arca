"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { IconAlertTriangle, IconCheck, IconPlus, IconReceipt, IconRotateClockwise2, IconTrash } from "@tabler/icons-react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { CLEAR_INPUT_CLASS } from "@/components/clear/field";
import { parseCopAmount, type ReceiptMismatch } from "@/lib/receipt-items-parser";
import { isLandscapeReceipt } from "@/lib/receipt-image";
import { formatEur } from "@/lib/format";
import { cn } from "@/lib/utils";

const LINE_TOLERANCE_FLOOR = 50;
const LINE_TOLERANCE_RATIO = 0.02;
const SUM_TOLERANCE = 1;

interface ApiItem {
  eanCode: string | null;
  rawName: string;
  productName: string;
  quantity: number;
  unit: string | null;
  unitPrice: number | null;
  discount: number;
  total: number;
  taxRate: number | null;
  needsReview: boolean;
  reviewReason: string | null;
}

interface EditableRow {
  key: number;
  eanCode: string;
  rawName: string;
  productName: string;
  quantity: string;
  unit: string;
  unitPrice: string;
  discount: string;
  total: string;
  taxRate: string;
  needsReview: boolean;
  reviewReason: string | null;
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function parseNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = parseCopAmount(trimmed);
  if (parsed == null || !Number.isFinite(parsed) || parsed < 0) return null;
  return parsed;
}

function toRow(item: ApiItem, key: number): EditableRow {
  return {
    key,
    eanCode: item.eanCode ?? "",
    rawName: item.rawName ?? item.productName,
    productName: item.productName ?? item.rawName,
    quantity: String(item.quantity ?? 1),
    unit: item.unit ?? "",
    unitPrice: item.unitPrice == null ? "" : String(item.unitPrice),
    discount: String(item.discount ?? 0),
    total: String(item.total ?? 0),
    taxRate: item.taxRate == null ? "" : String(item.taxRate),
    needsReview: !!item.needsReview,
    reviewReason: item.reviewReason ?? null,
  };
}

function toApiItem(row: EditableRow, reason: string | null) {
  const quantity = parseNumber(row.quantity);
  const unitPrice = row.unitPrice.trim() ? parseNumber(row.unitPrice) : null;
  const discount = row.discount.trim() ? parseNumber(row.discount) : 0;
  const total = parseNumber(row.total);
  const taxRate = row.taxRate.trim() ? parseNumber(row.taxRate) : null;
  const productName = row.productName.trim();
  return {
    eanCode: row.eanCode.trim() || null,
    rawName: row.rawName.trim() || productName,
    productName,
    quantity: quantity ?? 0,
    unit: row.unit.trim() || null,
    unitPrice,
    discount: discount ?? 0,
    total: total ?? 0,
    taxRate,
    needsReview: reason != null,
    reviewReason: reason,
  };
}

function effectiveReviewReason(row: EditableRow): string | null {
  const quantity = parseNumber(row.quantity);
  const unitPrice = row.unitPrice.trim() ? parseNumber(row.unitPrice) : null;
  const discount = row.discount.trim() ? parseNumber(row.discount) : 0;
  const total = parseNumber(row.total);

  if (row.unitPrice.trim() && unitPrice == null) return "line_math_mismatch";
  if (total != null && quantity != null && unitPrice != null && quantity > 0) {
    const tolerance = Math.max(LINE_TOLERANCE_FLOOR, Math.abs(total) * LINE_TOLERANCE_RATIO);
    const gross = quantity * unitPrice;
    const matches =
      Math.abs(gross - (discount ?? 0) - total) <= tolerance ||
      Math.abs(gross - total) <= tolerance;
    if (!matches) return "line_math_mismatch";
  }
  if (row.reviewReason === "duplicate_row") return "duplicate_row";
  if (row.needsReview && row.reviewReason && row.reviewReason !== "line_math_mismatch" && row.reviewReason !== "missing_price") {
    return row.reviewReason;
  }
  if (total != null && unitPrice == null) return "missing_price";
  return null;
}

function reviewLabel(t: ReturnType<typeof useTranslations>, reason: string | null): string {
  if (reason === "line_math_mismatch") return t("reviewLineMath");
  if (reason === "duplicate_row") return t("reviewDuplicate");
  if (reason === "missing_price") return t("reviewMissingPrice");
  return t("reviewGeneric");
}

function errorKeyFor(code: string | undefined): string {
  if (code === "ocrBusy") return "ocrBusy";
  if (code === "notConfigured") return "ocrNotConfigured";
  if (code === "pdfNotSupportedYet") return "ocrPdfNotSupported";
  if (code === "modelUnavailable") return "ocrModelUnavailable";
  if (code === "badType") return "ocrBadType";
  if (code === "badResponse") return "ocrBadResponse";
  if (code === "unavailable" || code === "timeout" || code === "invalidKey" || code === "rateLimited") return "ocrUnavailable";
  return "ocrFailed";
}

interface JobStatus {
  status: "idle" | "running" | "done" | "error";
  startedAt?: number;
  elapsedMs?: number;
  result?: {
    items?: ApiItem[];
    cleanupUsed?: boolean;
    mismatch?: ReceiptMismatch | null;
  };
  error?: string;
}

const POLL_INTERVAL_MS = 2000;

export function ReceiptItemsDialog({
  open,
  onOpenChange,
  transactionId,
  expectedTotal,
  receiptUrl,
  txMerchant,
  onRotateReceipt,
  onJobStatusChange,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  transactionId: number;
  expectedTotal: number;
  receiptUrl?: string | null;
  txMerchant?: string | null;
  onRotateReceipt?: () => Promise<void>;
  onJobStatusChange?: (status: "idle" | "running" | "done" | "error", elapsedSec?: number) => void;
  onSaved?: (count: number) => void;
}) {
  const t = useTranslations("activity.detail.receiptItems");
  const keyRef = useRef(1);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // Whether the dialog is currently open, and which dialog session async work belongs to
  // (bumped on every open and close): results from a closed or superseded session are
  // never applied to the UI.
  const openRef = useRef(false);
  const sessionRef = useRef(0);
  // Stable closer so the effect cleanup does not touch ref values directly (the linter
  // treats that as a DOM-node hazard; these are counters, but the shape stays clean).
  const closeSession = useCallback(() => {
    openRef.current = false;
    sessionRef.current += 1;
  }, []);
  const statusCbRef = useRef(onJobStatusChange);
  useEffect(() => {
    statusCbRef.current = onJobStatusChange;
  }, [onJobStatusChange]);
  const [rows, setRows] = useState<EditableRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [ocrRunning, setOcrRunning] = useState(false);
  const [ocrElapsed, setOcrElapsed] = useState(0);
  const [ocrError, setOcrError] = useState<string | null>(null);
  const [cleanupUsed, setCleanupUsed] = useState(false);
  const [mismatch, setMismatch] = useState<ReceiptMismatch | null>(null);
  const [ocrEmpty, setOcrEmpty] = useState(false);
  const [loadedSavedCount, setLoadedSavedCount] = useState(0);
  const [landscape, setLandscape] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<"saved" | "cleared" | null>(null);

  const nextKey = useCallback(() => keyRef.current++, []);

  const stopPolling = useCallback(() => {
    if (pollRef.current != null) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  const applyDraft = useCallback(
    (job: JobStatus) => {
      const items = job.result?.items ?? [];
      setRows(items.map((item) => toRow(item, nextKey())));
      setCleanupUsed(!!job.result?.cleanupUsed);
      setOcrEmpty(items.length === 0);
      // A draft with no rows tells nothing about the receipt: the mismatch warnings
      // (which compare parsed totals) would only add noise.
      setMismatch(items.length > 0 ? (job.result?.mismatch ?? null) : null);
    },
    [nextKey],
  );

  const handleStatus = useCallback(
    (job: JobStatus) => {
      if (job.status === "running") {
        const elapsedSec = Math.round((job.elapsedMs ?? 0) / 1000);
        setOcrRunning(true);
        setOcrElapsed(elapsedSec);
        statusCbRef.current?.("running", elapsedSec);
        return;
      }
      stopPolling();
      setOcrRunning(false);
      if (job.status === "done") {
        applyDraft(job);
        statusCbRef.current?.("done");
      } else if (job.status === "error") {
        setOcrError(errorKeyFor(job.error));
        statusCbRef.current?.("error");
      } else {
        statusCbRef.current?.("idle");
      }
    },
    [applyDraft, stopPolling],
  );

  const startPolling = useCallback(() => {
    stopPolling();
    if (!openRef.current) return;
    pollRef.current = setInterval(() => {
      const session = sessionRef.current;
      fetch(`/api/transactions/${transactionId}/items/digitize`)
        .then((res) => (res.ok ? (res.json() as Promise<JobStatus>) : null))
        .then((job) => {
          if (!openRef.current || sessionRef.current !== session) return;
          if (job) handleStatus(job);
        })
        .catch(() => {
          /* a transient poll failure: the next tick retries */
        });
    }, POLL_INTERVAL_MS);
  }, [handleStatus, stopPolling, transactionId]);

  useEffect(() => {
    if (!open) return;
    openRef.current = true;
    const session = ++sessionRef.current;
    queueMicrotask(() => {
      if (sessionRef.current !== session) return;
      setLoading(true);
      setLoadError(false);
      setOcrError(null);
      setSaveError(null);
      setSaveNotice(null);
      setCleanupUsed(false);
      setMismatch(null);
      setOcrEmpty(false);
      setLandscape(false);
      void (async () => {
        try {
          const res = await fetch(`/api/transactions/${transactionId}/items`);
          if (!res.ok) throw new Error("load");
          const data = (await res.json()) as { items?: ApiItem[] };
          if (!openRef.current || sessionRef.current !== session) return;
          const loaded = (data.items ?? []).map((item) => toRow(item, nextKey()));
          setRows(loaded);
          setLoadedSavedCount(loaded.length);
        } catch {
          if (openRef.current && sessionRef.current === session) setLoadError(true);
        } finally {
          if (openRef.current && sessionRef.current === session) setLoading(false);
        }
        if (!openRef.current || sessionRef.current !== session) return;
        try {
          const res = await fetch(`/api/transactions/${transactionId}/items/digitize`);
          if (!res.ok) return;
          const job = (await res.json()) as JobStatus;
          if (!openRef.current || sessionRef.current !== session) return;
          handleStatus(job);
          // A job the user started before closing the dialog keeps running server-side:
          // resume watching it (the job itself is never aborted from here).
          if (job.status === "running") startPolling();
        } catch {
          /* no tracked job: the dialog opens with the saved items */
        }
      })();
    });
    return () => {
      closeSession();
      stopPolling();
    };
  }, [open, transactionId, nextKey, handleStatus, startPolling, stopPolling, closeSession]);

  // Timer safety on unmount, however the dialog was torn down.
  useEffect(() => stopPolling, [stopPolling]);

  const itemsSum = useMemo(
    () => round2(rows.reduce((sum, row) => sum + (parseNumber(row.total) ?? 0), 0)),
    [rows],
  );
  const diff = round2(itemsSum - expectedTotal);
  const sumMatches = Math.abs(diff) <= SUM_TOLERANCE;

  function patchRow(key: number, patch: Partial<EditableRow>) {
    setSaveNotice(null);
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  }

  function addRow() {
    setSaveNotice(null);
    setRows((current) => [
      ...current,
      {
        key: nextKey(),
        eanCode: "",
        rawName: "",
        productName: "",
        quantity: "1",
        unit: "UN",
        unitPrice: "",
        discount: "0",
        total: "",
        taxRate: "",
        needsReview: false,
        reviewReason: null,
      },
    ]);
  }

  function removeRow(key: number) {
    setSaveNotice(null);
    setRows((current) => current.filter((row) => row.key !== key));
  }

  async function runOcr() {
    const session = sessionRef.current;
    setOcrRunning(true);
    setOcrElapsed(0);
    setOcrError(null);
    setSaveError(null);
    setSaveNotice(null);
    setMismatch(null);
    setOcrEmpty(false);
    statusCbRef.current?.("running", 0);
    try {
      // The job runs server-side and survives this dialog closing: it is only ever
      // polled, never aborted from here.
      const res = await fetch(`/api/transactions/${transactionId}/items/digitize?async=1`, { method: "POST" });
      const payload = (await res.json().catch(() => null)) as JobStatus | { error?: string; activeTransactionId?: number } | null;
      if (!openRef.current || sessionRef.current !== session) return;
      if (res.status === 202) {
        startPolling();
        return;
      }
      setOcrRunning(false);
      setOcrError(errorKeyFor((payload as { error?: string } | null)?.error));
      statusCbRef.current?.("idle");
    } catch {
      if (!openRef.current || sessionRef.current !== session) return;
      setOcrRunning(false);
      setOcrError("ocrFailed");
      statusCbRef.current?.("idle");
    }
  }

  async function save() {
    const session = sessionRef.current;
    setSaveError(null);
    setSaveNotice(null);
    for (const row of rows) {
      if (!row.productName.trim()) {
        setSaveError("saveError");
        return;
      }
      if (parseNumber(row.total) == null || parseNumber(row.quantity) == null) {
        setSaveError("saveError");
        return;
      }
    }
    setSaving(true);
    try {
      const items = rows.map((row) => toApiItem(row, effectiveReviewReason(row)));
      const res = await fetch(`/api/transactions/${transactionId}/items`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items }),
      });
      const payload = (await res.json().catch(() => null)) as { items?: ApiItem[] } | null;
      if (!openRef.current || sessionRef.current !== session) return;
      if (!res.ok || !payload) {
        setSaveError("saveError");
        return;
      }
      const savedRows = (payload.items ?? []).map((item) => toRow(item, nextKey()));
      setRows(savedRows);
      setLoadedSavedCount(savedRows.length);
      setSaveNotice(savedRows.length > 0 ? "saved" : "cleared");
      // The draft is now resolved in the database: forget the tracked job BEFORE the
      // success report, so closing right after saving never surfaces a stale "done"
      // banner (a still-running job simply refuses and stays).
      try {
        await fetch(`/api/transactions/${transactionId}/items/digitize`, { method: "DELETE" });
      } catch {
        /* nothing to clear */
      }
      if (!openRef.current || sessionRef.current !== session) return;
      statusCbRef.current?.("idle");
      onSaved?.(savedRows.length);
    } catch {
      if (openRef.current && sessionRef.current === session) setSaveError("saveError");
    } finally {
      setSaving(false);
    }
  }

  const showMismatch = mismatch != null && (mismatch.storeMismatch || mismatch.amountMismatch);
  const chainLabel = mismatch == null ? "" : mismatch.detectedChain === "ara" ? t("chainAra") : mismatch.detectedChain === "d1" ? t("chainD1") : t("chainGeneric");
  const receiptIsImage = !!receiptUrl && !/\.pdf(\?|$)/i.test(receiptUrl);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={t("title")}
        sheetClassName="lg:max-w-[900px]"
        footer={
          <div className="flex flex-col gap-2">
            {saveError && <span role="alert" className="text-[13px] font-semibold text-clear-negative">{t("saveError")}</span>}
            <div className="flex items-center gap-2">
              <button type="button" onClick={addRow} className={cn(clearButtonVariants({ variant: "secondary" }), "flex-1")}>
                <IconPlus aria-hidden />
                {t("addRow")}
              </button>
              <button
                type="button"
                onClick={() => void save()}
                disabled={saving || loading || ocrRunning || (rows.length === 0 && loadedSavedCount === 0)}
                className={cn(clearButtonVariants(), "flex-1")}
              >
                {saving ? t("saving") : t("save")}
              </button>
            </div>
          </div>
        }
      >
        <p className="m-0 text-[13px] text-clear-muted">{t("subtitle")}</p>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void runOcr()}
            disabled={ocrRunning || saving}
            className={clearButtonVariants({ variant: "ember", size: "sm" })}
          >
            <IconReceipt aria-hidden />
            {t("ocrButton")}
          </button>
          <span className="text-[13px] font-semibold text-clear-ink-2">
            {t("sumLabel")}: {formatEur(itemsSum)}
          </span>
          <span className="text-[13px] font-semibold text-clear-ink-2">
            {t("expectedLabel")}: {formatEur(expectedTotal)}
          </span>
          {sumMatches ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-clear-mint px-2.5 py-1 text-[12px] font-bold text-clear-mint-ink">
              <IconCheck className="size-3.5" aria-hidden />
              {t("summaryExact")}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full bg-clear-butter px-2.5 py-1 text-[12px] font-bold text-clear-butter-ink">
              <IconAlertTriangle className="size-3.5" aria-hidden />
              {t("summaryDiff", { diff: formatEur(diff) })}
            </span>
          )}
        </div>

        {receiptIsImage && (
          <div className="flex items-start gap-2">
            {/* eslint-disable-next-line @next/next/no-img-element -- user-uploaded receipt */}
            <img
              src={receiptUrl ?? ""}
              alt=""
              className="max-h-24 rounded-clear-row border border-clear-line object-contain"
              onLoad={(event) => setLandscape(isLandscapeReceipt(event.currentTarget.naturalWidth, event.currentTarget.naturalHeight))}
            />
            {landscape && (
              <span className="flex flex-wrap items-center gap-2 rounded-clear-tile bg-clear-butter px-3 py-2 text-[13px] font-semibold text-clear-butter-ink">
                <IconAlertTriangle className="size-4 shrink-0" aria-hidden />
                {t("landscapeReceipt")}
                {onRotateReceipt && (
                  <button
                    type="button"
                    onClick={() => void onRotateReceipt().then(() => setLandscape(false))}
                    className={clearButtonVariants({ variant: "secondary", size: "sm" })}
                  >
                    <IconRotateClockwise2 aria-hidden />
                    {t("rotate90")}
                  </button>
                )}
              </span>
            )}
          </div>
        )}

        {showMismatch && (
          <div role="alert" className="flex flex-col gap-1 rounded-clear-tile bg-clear-ember px-3 py-2.5 text-[13px] font-semibold text-clear-ember-ink">
            {mismatch?.storeMismatch && (
              <p className="m-0">
                <IconAlertTriangle className="mr-1 inline size-4 align-text-bottom" aria-hidden />
                {t("mismatchStore", { chain: chainLabel, merchant: txMerchant ?? t("unknownMerchant") })}
              </p>
            )}
            {mismatch?.amountMismatch && mismatch.declaredTotal != null && mismatch.expectedTotal != null && (
              <p className="m-0">
                <IconAlertTriangle className="mr-1 inline size-4 align-text-bottom" aria-hidden />
                {t("mismatchAmount", {
                  receiptTotal: formatEur(mismatch.declaredTotal),
                  txTotal: formatEur(mismatch.expectedTotal),
                })}
              </p>
            )}
          </div>
        )}

        {ocrRunning && (
          <p role="status" className="m-0 rounded-clear-tile bg-clear-tile px-3 py-2 text-[13px] font-semibold text-clear-ink-2">
            {t("ocrRunningElapsed", { seconds: ocrElapsed })}
          </p>
        )}
        {ocrError && (
          <p role="alert" className="m-0 rounded-clear-tile bg-clear-ember px-3 py-2 text-[13px] font-semibold text-clear-ember-ink">
            {t(ocrError as "ocrFailed")}
          </p>
        )}
        {ocrEmpty && !ocrRunning && !ocrError && (
          <p role="alert" className="m-0 rounded-clear-tile bg-clear-butter px-3 py-2 text-[13px] font-semibold text-clear-butter-ink">
            {t("ocrEmpty")}
          </p>
        )}
        {cleanupUsed && !ocrRunning && (
          <p className="m-0 text-[12px] font-semibold text-clear-muted">{t("cleanupUsed")}</p>
        )}
        {loadError && (
          <p role="alert" className="m-0 text-[13px] font-semibold text-clear-negative">{t("loadError")}</p>
        )}
        {saveNotice && (
          <p role="status" className="m-0 text-[13px] font-semibold text-clear-positive">
            {saveNotice === "saved" ? t("saved") : t("cleared")}
          </p>
        )}

        {loading ? (
          <p className="m-0 text-[13px] text-clear-muted">{t("loading")}</p>
        ) : rows.length === 0 ? (
          <p className="m-0 rounded-clear-tile bg-clear-tile px-3 py-4 text-center text-[13px] text-clear-muted">{t("empty")}</p>
        ) : (
          <div className="flex flex-col gap-3">
            {rows.map((row) => {
              const reason = effectiveReviewReason(row);
              return (
                <div key={row.key} className="flex flex-col gap-2 rounded-clear-tile border border-clear-line bg-clear-card p-3">
                  <div className="flex items-start gap-2">
                    <label className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="text-[12px] font-bold text-clear-muted">{t("product")}</span>
                      <input
                        className={cn(CLEAR_INPUT_CLASS, "h-10 px-3 text-sm font-bold")}
                        value={row.productName}
                        onChange={(event) => patchRow(row.key, { productName: event.target.value })}
                        placeholder={t("productPlaceholder")}
                        maxLength={120}
                      />
                    </label>
                    {reason && (
                      <span
                        title={reviewLabel(t, reason)}
                        aria-label={reviewLabel(t, reason)}
                        className="mt-6 inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-clear-butter text-clear-butter-ink"
                      >
                        <IconAlertTriangle className="size-4" aria-hidden />
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => removeRow(row.key)}
                      aria-label={t("removeRow")}
                      title={t("removeRow")}
                      className="mt-6 inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-clear-tile text-clear-ink hover:bg-clear-line"
                    >
                      <IconTrash className="size-4" aria-hidden />
                    </button>
                  </div>
                  {reason && (
                    <p className="m-0 text-[12px] font-semibold text-clear-ember-text">{reviewLabel(t, reason)}</p>
                  )}
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <label className="flex flex-col gap-1">
                      <span className="text-[12px] font-bold text-clear-muted">{t("quantity")}</span>
                      <input
                        className={cn(CLEAR_INPUT_CLASS, "h-10 px-3 text-sm tabular-nums")}
                        inputMode="decimal"
                        value={row.quantity}
                        onChange={(event) => patchRow(row.key, { quantity: event.target.value })}
                      />
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="text-[12px] font-bold text-clear-muted">{t("unit")}</span>
                      <input
                        className={cn(CLEAR_INPUT_CLASS, "h-10 px-3 text-sm")}
                        value={row.unit}
                        onChange={(event) => patchRow(row.key, { unit: event.target.value })}
                        maxLength={8}
                      />
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="text-[12px] font-bold text-clear-muted">{t("unitPrice")}</span>
                      <input
                        className={cn(CLEAR_INPUT_CLASS, "h-10 px-3 text-sm tabular-nums")}
                        inputMode="decimal"
                        value={row.unitPrice}
                        onChange={(event) => patchRow(row.key, { unitPrice: event.target.value })}
                      />
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="text-[12px] font-bold text-clear-muted">{t("total")}</span>
                      <input
                        className={cn(CLEAR_INPUT_CLASS, "h-10 px-3 text-sm tabular-nums")}
                        inputMode="decimal"
                        value={row.total}
                        onChange={(event) => patchRow(row.key, { total: event.target.value })}
                      />
                    </label>
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <label className="flex flex-col gap-1">
                      <span className="text-[12px] font-bold text-clear-muted">{t("ean")}</span>
                      <input
                        className={cn(CLEAR_INPUT_CLASS, "h-10 px-3 text-sm tabular-nums")}
                        inputMode="numeric"
                        value={row.eanCode}
                        onChange={(event) => patchRow(row.key, { eanCode: event.target.value })}
                        maxLength={14}
                      />
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="text-[12px] font-bold text-clear-muted">{t("discount")}</span>
                      <input
                        className={cn(CLEAR_INPUT_CLASS, "h-10 px-3 text-sm tabular-nums")}
                        inputMode="decimal"
                        value={row.discount}
                        onChange={(event) => patchRow(row.key, { discount: event.target.value })}
                      />
                    </label>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
