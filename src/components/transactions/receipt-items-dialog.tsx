"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { IconAlertTriangle, IconCheck, IconPlus, IconReceipt, IconTrash } from "@tabler/icons-react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { CLEAR_INPUT_CLASS } from "@/components/clear/field";
import { parseCopAmount } from "@/lib/receipt-items-parser";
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
  if (code === "notConfigured") return "ocrNotConfigured";
  if (code === "pdfNotSupportedYet") return "ocrPdfNotSupported";
  if (code === "modelUnavailable") return "ocrModelUnavailable";
  if (code === "badType") return "ocrBadType";
  if (code === "badResponse") return "ocrBadResponse";
  if (code === "unavailable" || code === "timeout" || code === "invalidKey" || code === "rateLimited") return "ocrUnavailable";
  return "ocrFailed";
}

export function ReceiptItemsDialog({
  open,
  onOpenChange,
  transactionId,
  expectedTotal,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  transactionId: number;
  expectedTotal: number;
  onSaved?: (count: number) => void;
}) {
  const t = useTranslations("activity.detail.receiptItems");
  const keyRef = useRef(1);
  const [rows, setRows] = useState<EditableRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [ocrRunning, setOcrRunning] = useState(false);
  const [ocrError, setOcrError] = useState<string | null>(null);
  const [cleanupUsed, setCleanupUsed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const nextKey = useCallback(() => keyRef.current++, []);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setLoading(true);
      setLoadError(false);
      setOcrError(null);
      setSaveError(null);
      setSaved(false);
      setCleanupUsed(false);
      fetch(`/api/transactions/${transactionId}/items`)
        .then((res) => (res.ok ? res.json() : Promise.reject(new Error("load"))))
        .then((data: { items?: ApiItem[] }) => {
          if (cancelled) return;
          setRows((data.items ?? []).map((item) => toRow(item, nextKey())));
        })
        .catch(() => {
          if (!cancelled) setLoadError(true);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    });
    return () => {
      cancelled = true;
    };
  }, [open, transactionId, nextKey]);

  const itemsSum = useMemo(
    () => round2(rows.reduce((sum, row) => sum + (parseNumber(row.total) ?? 0), 0)),
    [rows],
  );
  const diff = round2(itemsSum - expectedTotal);
  const sumMatches = Math.abs(diff) <= SUM_TOLERANCE;

  function patchRow(key: number, patch: Partial<EditableRow>) {
    setSaved(false);
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  }

  function addRow() {
    setSaved(false);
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
    setSaved(false);
    setRows((current) => current.filter((row) => row.key !== key));
  }

  async function runOcr() {
    setOcrRunning(true);
    setOcrError(null);
    setSaveError(null);
    setSaved(false);
    try {
      const res = await fetch(`/api/transactions/${transactionId}/items/digitize`, { method: "POST" });
      const payload = (await res.json().catch(() => null)) as
        | { items?: ApiItem[]; cleanupUsed?: boolean; error?: string }
        | null;
      if (!res.ok) {
        setOcrError(errorKeyFor(payload?.error));
        return;
      }
      setRows((payload?.items ?? []).map((item) => toRow(item, nextKey())));
      setCleanupUsed(!!payload?.cleanupUsed);
    } catch {
      setOcrError("ocrFailed");
    } finally {
      setOcrRunning(false);
    }
  }

  async function save() {
    setSaveError(null);
    setSaved(false);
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
      if (!res.ok || !payload) {
        setSaveError("saveError");
        return;
      }
      const savedRows = (payload.items ?? []).map((item) => toRow(item, nextKey()));
      setRows(savedRows);
      setSaved(true);
      onSaved?.(savedRows.length);
    } catch {
      setSaveError("saveError");
    } finally {
      setSaving(false);
    }
  }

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
                disabled={saving || loading || ocrRunning}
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

        {ocrRunning && (
          <p role="status" className="m-0 rounded-clear-tile bg-clear-tile px-3 py-2 text-[13px] font-semibold text-clear-ink-2">
            {t("ocrRunning")}
          </p>
        )}
        {ocrError && (
          <p role="alert" className="m-0 rounded-clear-tile bg-clear-ember px-3 py-2 text-[13px] font-semibold text-clear-ember-ink">
            {t(ocrError as "ocrFailed")}
          </p>
        )}
        {cleanupUsed && !ocrRunning && (
          <p className="m-0 text-[12px] font-semibold text-clear-muted">{t("cleanupUsed")}</p>
        )}
        {loadError && (
          <p role="alert" className="m-0 text-[13px] font-semibold text-clear-negative">{t("loadError")}</p>
        )}
        {saved && (
          <p role="status" className="m-0 text-[13px] font-semibold text-clear-positive">{t("saved")}</p>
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
