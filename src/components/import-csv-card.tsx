"use client";

import { useCallback, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import {
  IconAlertTriangle,
  IconCheck,
  IconFileText,
  IconFileUpload,
  IconListCheck,
  IconLoader2,
  IconUpload,
  IconX,
} from "@tabler/icons-react";
import { refreshLayoutAction } from "@/app/actions/refresh-layout";
import type { ImportPreview, PreviewRowStatus } from "@/lib/import-preview";
import type { StatementPreview } from "@/lib/statement-preview";
import { NewAccountsPrompt } from "@/components/new-accounts-prompt";
import { ImportColumnMapping, type ManualImportResult, type NeedsMappingResponse } from "@/components/import-column-mapping";
import { ImportStatementCard } from "@/components/import-statement-card";
import {
  ImportStatementsCard,
  type BatchPasswordPrompt,
  type BatchStatementItem,
} from "@/components/import-statements-card";
import { orderBatchPreviews } from "@/lib/statement-batch";
import { PdfPasswordForm } from "@/components/pdf-password-form";
import { AnchoredTip } from "@/components/anchored-tip";
import { Amount } from "@/components/clear/amount";
import { ClearChip } from "@/components/clear/chip";
import { IconTile } from "@/components/clear/icon-tile";
import { StatTile } from "@/components/clear/stat-tile";
import { MoneyText } from "@/components/clear/money";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { TONE_FILL, type ClearTone } from "@/components/clear/tones";
import type { Bank } from "@/db/schema";
import { formatEur } from "@/lib/format";
import { cn } from "@/lib/utils";

// The CSV import flow — Upload → Check → Done. Picking a file only reads it
// (/api/import/preview): the Check step shows how it was recognised, its first rows
// and which of them are new or duplicates, and nothing is written until the user
// confirms (/api/import/confirm). A file nothing recognises goes to the column
// mapping dialog, which imports on its own once the mapping reads.
//
// The state lives in useCsvImport() so the Import page can drive its step indicator
// and its "Map columns" card from it; <ImportCsvCard> is the self-contained version
// for the Settings › Import panel.

export type ImportStep = "upload" | "check" | "done";

type Phase =
  | { step: "upload" }
  | { step: "reading" }
  | { step: "check"; preview: ImportPreview; fileName: string; importing: boolean }
  | { step: "checkStatement"; preview: StatementPreview; fileName: string; importing: boolean; matching: boolean }
  | { step: "done"; result: ManualImportResult }
  | { step: "error"; message: string };

/** Error codes the preview/confirm routes answer with (see app/api/import). */
const ERROR_CODES = ["noFile", "emptyFile", "noRows", "parseFailed", "expired", "pdfUnrecognised", "pdfNoText", "xlsxUnrecognised", "fileTooLarge", "noAccount"] as const;

interface PasswordPromptState {
  fileName: string;
  wrong: boolean;
  busy: boolean;
}

type StatementLoadOutcome =
  | { status: "ready"; preview: StatementPreview; bankId: number | null }
  | { status: "needsPassword" }
  | { status: "wrongPassword" }
  | { status: "problem"; error: string };

/** Re-run matching on one cached statement against the account picked for it. */
async function matchStatementPreview(
  rawId: string,
  bankId: number,
): Promise<{ ok: true; preview: StatementPreview } | { ok: false; error: string }> {
  const fd = new FormData();
  fd.append("rawId", rawId);
  fd.append("bankId", String(bankId));
  try {
    const res = await fetch("/api/import/preview", { method: "POST", body: fd });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) return { ok: false, error: typeof data.error === "string" ? data.error : "generic" };
    return { ok: true, preview: data as unknown as StatementPreview };
  } catch {
    return { ok: false, error: "generic" };
  }
}

/**
 * Read one statement of a multi-file selection: upload it, and when an account is
 * already suggested, match it right away so the review shows new vs already-recorded
 * counts. The password (when given) is only passed along for this request, never kept.
 */
async function loadStatementPreview(file: File, password?: string): Promise<StatementLoadOutcome> {
  const fd = new FormData();
  fd.append("file", file);
  if (password !== undefined) fd.append("password", password);
  let res: Response;
  let data: Record<string, unknown>;
  try {
    res = await fetch("/api/import/preview", { method: "POST", body: fd });
    data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  } catch {
    return { status: "problem", error: "generic" };
  }
  if (!res.ok) {
    if (data.error === "pdfPassword") return { status: "needsPassword" };
    if (data.error === "pdfWrongPassword") return { status: "wrongPassword" };
    return { status: "problem", error: typeof data.error === "string" ? data.error : "generic" };
  }
  // A CSV keeps its own single-file flow (column mapping and column review).
  if (data.needsMapping || data.preview === true || !(data.cardStatement || data.savingsStatement)) {
    return { status: "problem", error: "csvAlone" };
  }
  let preview = data as unknown as StatementPreview;
  const bankId = preview.suggestedBankId;
  if (bankId != null) {
    const matched = await matchStatementPreview(preview.rawId, bankId);
    if (!matched.ok) return { status: "problem", error: matched.error };
    preview = matched.preview;
  }
  return { status: "ready", preview, bankId };
}

export function useCsvImport() {
  const t = useTranslations("importPage.errors");
  const [phase, setPhase] = useState<Phase>({ step: "upload" });
  const [mapping, setMapping] = useState<NeedsMappingResponse | null>(null);
  const [newAccounts, setNewAccounts] = useState<Bank[]>([]);
  const [passwordPrompt, setPasswordPrompt] = useState<PasswordPromptState | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  /** Set by "Map columns": the next file picked skips recognition. */
  const mapNext = useRef(false);
  /** The encrypted File kept in memory while the password form is open. */
  const pendingPdf = useRef<{ file: File; map: boolean } | null>(null);
  const passwordBusy = useRef(false);
  // ── Several statements at once ──
  const [batch, setBatchState] = useState<BatchStatementItem[] | null>(null);
  const batchRef = useRef<BatchStatementItem[] | null>(null);
  const [batchPassword, setBatchPassword] = useState<BatchPasswordPrompt | null>(null);
  const batchPasswordBusy = useRef(false);
  const setBatch = useCallback((items: BatchStatementItem[] | null) => {
    batchRef.current = items;
    setBatchState(items);
  }, []);

  const fail = useCallback(
    (code: unknown) => {
      const known = ERROR_CODES.find((c) => c === code);
      setPhase({ step: "error", message: known ? t(known) : t("generic") });
    },
    [t],
  );

  const finish = useCallback((result: ManualImportResult) => {
    setPhase({ step: "done", result });
    if (result.newAccounts.length > 0) setNewAccounts(result.newAccounts);
  }, []);

  /** Re-run matching on the checked statement against a newly picked account. */
  const matchStatement = useCallback(
    async (rawId: string, bankId: number) => {
      setPhase((p) => (p.step === "checkStatement" ? { ...p, matching: true } : p));
      const fd = new FormData();
      fd.append("rawId", rawId);
      fd.append("bankId", String(bankId));
      try {
        const res = await fetch("/api/import/preview", { method: "POST", body: fd });
        const data = await res.json();
        if (!res.ok) return fail(data.error);
        setPhase((p) =>
          p.step === "checkStatement" ? { ...p, preview: data as StatementPreview, matching: false } : p,
        );
      } catch {
        fail(null);
      }
    },
    [fail],
  );

  const send = useCallback(
    async (file: File, map: boolean, password?: string) => {
      setPhase({ step: "reading" });
      const fd = new FormData();
      fd.append("file", file);
      if (map) fd.append("map", "1");
      if (password !== undefined) fd.append("password", password);
      try {
        const res = await fetch("/api/import/preview", { method: "POST", body: fd });
        const data = await res.json();
        if (!res.ok) {
          if (data.error === "pdfPassword" || data.error === "pdfWrongPassword") {
            pendingPdf.current = { file, map };
            setPasswordPrompt({ fileName: file.name, wrong: data.error === "pdfWrongPassword", busy: false });
            setPhase({ step: "upload" });
            return;
          }
          pendingPdf.current = null;
          setPasswordPrompt(null);
          return fail(data.error);
        }
        pendingPdf.current = null;
        setPasswordPrompt(null);
        if (data.needsMapping) {
          setPhase({ step: "upload" });
          setMapping(data as NeedsMappingResponse);
          return;
        }
        // A card PDF or savings XLSX statement: the Check step is its own review
        // screen, and when the account is already known the matching starts on its own.
        if (data.cardStatement || data.savingsStatement) {
          const preview = data as StatementPreview;
          setPhase({ step: "checkStatement", preview, fileName: file.name, importing: false, matching: false });
          if (preview.suggestedBankId != null) void matchStatement(preview.rawId, preview.suggestedBankId);
          return;
        }
        setPhase({ step: "check", preview: data as ImportPreview, fileName: file.name, importing: false });
      } catch {
        pendingPdf.current = null;
        setPasswordPrompt(null);
        fail(null);
      }
    },
    [fail, matchStatement],
  );

  const check = useCallback(
    async (file: File) => {
      const map = mapNext.current;
      mapNext.current = false;
      pendingPdf.current = null;
      setPasswordPrompt(null);
      await send(file, map);
    },
    [send],
  );

  const submitPassword = useCallback(
    async (password: string) => {
      const pending = pendingPdf.current;
      if (!pending || passwordBusy.current) return;
      passwordBusy.current = true;
      setPasswordPrompt((p) => (p ? { ...p, busy: true } : p));
      try {
        await send(pending.file, pending.map, password);
      } finally {
        passwordBusy.current = false;
      }
    },
    [send],
  );

  const cancelPassword = useCallback(() => {
    if (passwordBusy.current) return;
    pendingPdf.current = null;
    setPasswordPrompt(null);
    setPhase({ step: "upload" });
  }, []);

  const confirmStatement = useCallback(
    async (bankId: number, lastFourOrPhone?: string) => {
      if (phase.step !== "checkStatement" || phase.importing || phase.matching) return;
      setPhase((p) => (p.step === "checkStatement" ? { ...p, importing: true } : p));
      try {
        const digits = (lastFourOrPhone ?? "").replace(/\D/g, "");
        const extra = digits.length >= 7 ? { phoneNumber: digits } : digits.length === 4 ? { lastFourDigits: digits } : {};
        const res = await fetch("/api/import/confirm", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            rawId: phase.preview.rawId,
            statement: { bankId, ...extra },
          }),
        });
        const data = await res.json();
        if (!res.ok) return fail(data.error);
        // New rows move the sidebar's account balances and this page's recent imports.
        void refreshLayoutAction();
        finish(data as ManualImportResult);
      } catch {
        fail(null);
      }
    },
    [phase, fail, finish],
  );

  const confirm = useCallback(async () => {
    if (phase.step !== "check" || phase.importing) return;
    setPhase({ ...phase, importing: true });
    try {
      const res = await fetch("/api/import/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rawId: phase.preview.rawId }),
      });
      const data = await res.json();
      if (!res.ok) return fail(data.error);
      if (data.needsMapping) {
        setPhase({ step: "upload" });
        setMapping(data as NeedsMappingResponse);
        return;
      }
      // New rows move the sidebar's account balances and this page's recent imports.
      void refreshLayoutAction();
      finish(data as ManualImportResult);
    } catch {
      fail(null);
    }
  }, [phase, fail, finish]);

  /** Open the file picker; `map` sends the chosen file straight to the mapping dialog. */
  const choose = useCallback((options?: { map?: boolean }) => {
    mapNext.current = options?.map === true;
    inputRef.current?.click();
  }, []);

  const reset = useCallback(() => {
    pendingPdf.current = null;
    setPasswordPrompt(null);
    setPhase({ step: "upload" });
  }, []);

  // ── Several statements at once ──────────────────────────────────────────────

  const updateBatchItem = useCallback(
    (key: string, update: (item: BatchStatementItem) => BatchStatementItem) => {
      const current = batchRef.current;
      if (!current) return;
      setBatch(current.map((item) => (item.key === key ? update(item) : item)));
    },
    [setBatch],
  );

  /** Reads the given items one by one, in order; a password is tried on every one that asks. */
  const runBatchPass = useCallback(
    async (keys: string[], password?: string) => {
      for (const key of keys) {
        const item = batchRef.current?.find((entry) => entry.key === key);
        if (!item) continue;
        if (item.status !== "queued" && item.status !== "needsPassword" && item.status !== "wrongPassword") continue;
        updateBatchItem(key, (entry) => ({ ...entry, status: "reading", error: undefined }));
        const outcome = await loadStatementPreview(item.file, password);
        updateBatchItem(key, (entry) => {
          if (outcome.status === "ready") {
            return { ...entry, status: "ready", preview: outcome.preview, bankId: outcome.bankId, error: undefined };
          }
          if (outcome.status === "problem") {
            return { ...entry, status: "problem", error: outcome.error, preview: null, bankId: null };
          }
          return { ...entry, status: outcome.status, error: undefined };
        });
      }
      const current = batchRef.current;
      if (!current) return;
      const pending = current.filter((entry) => entry.status === "needsPassword" || entry.status === "wrongPassword");
      if (pending.length === 0) {
        setBatchPassword(null);
        return;
      }
      setBatchPassword({
        wrong: password != null && pending.some((entry) => entry.status === "wrongPassword"),
        busy: false,
        fileName: pending[0].file.name,
      });
    },
    [updateBatchItem],
  );

  /** Pick several files at once: read them as statements, oldest-first on confirm. */
  const checkMany = useCallback(
    (files: File[]) => {
      mapNext.current = false;
      pendingPdf.current = null;
      setPasswordPrompt(null);
      setMapping(null);
      setPhase({ step: "upload" });
      setBatchPassword(null);
      const stamp = Date.now();
      const items: BatchStatementItem[] = files.map((file, index) => ({
        key: `${stamp}-${index}`,
        file,
        status: "queued",
        preview: null,
        bankId: null,
      }));
      setBatch(items);
      void runBatchPass(items.map((item) => item.key), undefined);
    },
    [runBatchPass, setBatch],
  );

  const pickBatchAccount = useCallback(
    async (key: string, bankId: number) => {
      const item = batchRef.current?.find((entry) => entry.key === key);
      if (!item || !item.preview || item.status !== "ready") return;
      const rawId = item.preview.rawId;
      updateBatchItem(key, (entry) => ({ ...entry, status: "matching", bankId, error: undefined }));
      const matched = await matchStatementPreview(rawId, bankId);
      updateBatchItem(key, (entry) => {
        if (entry.preview?.rawId !== rawId) return entry;
        return matched.ok
          ? { ...entry, status: "ready", preview: matched.preview, bankId, error: undefined }
          : { ...entry, status: "problem", preview: null, bankId: null, error: matched.error };
      });
    },
    [updateBatchItem],
  );

  const removeBatchItem = useCallback(
    (key: string) => {
      const current = batchRef.current;
      if (!current) return;
      if (current.some((item) => item.status === "queued" || item.status === "reading" || item.status === "importing")) return;
      const next = current.filter((item) => item.key !== key);
      if (next.length === 0) {
        setBatch(null);
        setBatchPassword(null);
        return;
      }
      setBatch(next);
      if (!next.some((item) => item.status === "needsPassword" || item.status === "wrongPassword")) setBatchPassword(null);
    },
    [setBatch],
  );

  const retryBatchPassword = useCallback(() => {
    const current = batchRef.current;
    if (!current) return;
    const pending = current.filter((item) => item.status === "needsPassword" || item.status === "wrongPassword");
    if (pending.length === 0) return;
    setBatchPassword({ wrong: false, busy: false, fileName: pending[0].file.name });
  }, []);

  const submitBatchPassword = useCallback(
    async (password: string) => {
      if (batchPasswordBusy.current) return;
      const current = batchRef.current;
      if (!current) return;
      const keys = current
        .filter((item) => item.status === "needsPassword" || item.status === "wrongPassword")
        .map((item) => item.key);
      if (keys.length === 0) return;
      batchPasswordBusy.current = true;
      setBatchPassword((prompt) => (prompt ? { ...prompt, busy: true } : prompt));
      try {
        await runBatchPass(keys, password);
      } finally {
        batchPasswordBusy.current = false;
      }
    },
    [runBatchPass],
  );

  const cancelBatchPassword = useCallback(() => setBatchPassword(null), []);

  const confirmBatch = useCallback(async () => {
    const current = batchRef.current;
    if (!current) return;
    if (current.some((item) => item.status === "importing")) return;
    const entries = current
      .filter((item) => item.status === "ready" && item.preview != null && item.bankId != null)
      .map((item) => ({ key: item.key, preview: item.preview as StatementPreview, bankId: item.bankId as number }));
    if (entries.length === 0) return;
    const ordered = orderBatchPreviews(entries);
    const keys = new Set(ordered.map((entry) => entry.key));
    setBatch(
      current.map((item) =>
        keys.has(item.key) ? { ...item, status: "importing" as const, error: undefined, result: undefined } : item,
      ),
    );
    const statements = ordered.map((entry) => ({ rawId: entry.preview.rawId, bankId: entry.bankId }));
    type RawResult = { rawId?: unknown; ok?: unknown; error?: unknown; [key: string]: unknown };
    let results: RawResult[] = [];
    let wholeError: string | null = null;
    try {
      const res = await fetch("/api/import/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ statements }),
      });
      const data = (await res.json().catch(() => ({}))) as { results?: unknown; error?: unknown };
      if (!res.ok) wholeError = typeof data.error === "string" ? data.error : "generic";
      else if (Array.isArray(data.results)) results = data.results.filter((row): row is RawResult => row != null && typeof row === "object");
      else wholeError = "generic";
    } catch {
      wholeError = "generic";
    }
    const byRaw = new Map<string, RawResult>();
    for (const row of results) if (typeof row.rawId === "string") byRaw.set(row.rawId, row);
    const latest = batchRef.current;
    if (!latest) return;
    const next = latest.map((item) => {
      if (item.status !== "importing") return item;
      if (wholeError) return { ...item, status: "failed" as const, error: wholeError };
      const row = byRaw.get(item.preview?.rawId ?? "");
      if (!row) return { ...item, status: "failed" as const, error: "generic" };
      if (row.ok === true) {
        const { rawId: _rawId, ok: _ok, ...result } = row;
        return { ...item, status: "done" as const, result: result as unknown as ManualImportResult, error: undefined };
      }
      return { ...item, status: "failed" as const, error: typeof row.error === "string" ? row.error : "generic" };
    });
    setBatch(next);
    if (next.some((item) => item.status === "done")) void refreshLayoutAction();
  }, [setBatch]);

  const resetBatch = useCallback(() => {
    batchPasswordBusy.current = false;
    setBatch(null);
    setBatchPassword(null);
  }, [setBatch]);

  const batchFinished =
    batch != null &&
    batch.some((item) => item.status === "done" || item.status === "failed") &&
    batch.every((item) => item.status === "done" || item.status === "failed" || item.status === "problem");

  const step: ImportStep =
    batch != null
      ? batchFinished
        ? "done"
        : "check"
      : phase.step === "check" || phase.step === "checkStatement"
        ? "check"
        : phase.step === "done"
          ? "done"
          : "upload";

  return {
    phase,
    step,
    mapping,
    newAccounts,
    passwordPrompt,
    inputRef,
    check,
    confirm,
    matchStatement,
    confirmStatement,
    submitPassword,
    cancelPassword,
    choose,
    reset,
    finish,
    batch,
    batchPassword,
    checkMany,
    pickBatchAccount,
    removeBatchItem,
    retryBatchPassword,
    submitBatchPassword,
    cancelBatchPassword,
    confirmBatch,
    resetBatch,
    closeMapping: () => setMapping(null),
    clearNewAccounts: () => setNewAccounts([]),
  };
}

export type CsvImporter = ReturnType<typeof useCsvImport>;

/**
 * The drop zone and whatever the current step shows under it. `page` puts the steps on
 * white cards on the grey ground (the Import page); `panel` sits inside a card already.
 */
export function ImportFlow({ importer, variant = "page" }: { importer: CsvImporter; variant?: "page" | "panel" }) {
  const router = useRouter();
  const tPassword = useTranslations("pdfPassword");
  const { phase, inputRef } = importer;

  function onFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    // Copy first: `input.files` is a live list and resetting the value empties it.
    const files = Array.from(e.target.files ?? []);
    // Cleared so picking the same file again (after Cancel) still fires a change.
    e.target.value = "";
    if (files.length === 0) return;
    if (files.length === 1) void importer.check(files[0]);
    else void importer.checkMany(files);
  }

  return (
    <div className="flex flex-col gap-5">
      <input
        ref={inputRef}
        type="file"
        accept=".csv,.txt,.pdf,.xlsx,text/csv,application/pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        multiple
        className="hidden"
        onChange={onFileChange}
      />

      {importer.batch != null ? (
        <ImportStatementsCard
          items={importer.batch}
          password={importer.batchPassword}
          variant={variant}
          onRemove={importer.removeBatchItem}
          onPickAccount={(key, bankId) => void importer.pickBatchAccount(key, bankId)}
          onRetryPassword={importer.retryBatchPassword}
          onSubmitPassword={(password) => void importer.submitBatchPassword(password)}
          onCancelPassword={importer.cancelBatchPassword}
          onConfirm={() => void importer.confirmBatch()}
          onReset={importer.resetBatch}
        />
      ) : (
        <>
          <DropZone importer={importer} variant={variant} />

          {importer.passwordPrompt && (
            <PdfPasswordForm
              fileName={importer.passwordPrompt.fileName}
              wrong={importer.passwordPrompt.wrong}
              busy={importer.passwordPrompt.busy}
              className={variant === "page" ? "rounded-clear-card bg-clear-card p-5 lg:p-6" : undefined}
              labels={{
                title: tPassword("title"),
                body: tPassword("body"),
                label: tPassword("label"),
                show: tPassword("show"),
                hide: tPassword("hide"),
                submit: tPassword("submit"),
                submitting: tPassword("submitting"),
                cancel: tPassword("cancel"),
                wrong: tPassword("wrong"),
              }}
              onSubmit={importer.submitPassword}
              onCancel={importer.cancelPassword}
            />
          )}

          {phase.step === "check" && <CheckCard importer={importer} phase={phase} variant={variant} />}
          {phase.step === "checkStatement" && (
            <ImportStatementCard
              preview={phase.preview}
              fileName={phase.fileName}
              importing={phase.importing}
              matching={phase.matching}
              variant={variant}
              onPickAccount={(bankId) => void importer.matchStatement(phase.preview.rawId, bankId)}
              onCancel={importer.reset}
              onConfirm={(bankId, lastFourDigits) => void importer.confirmStatement(bankId, lastFourDigits)}
            />
          )}
          {phase.step === "done" && <DoneCard importer={importer} result={phase.result} variant={variant} />}
          {phase.step === "error" && <ErrorCard importer={importer} message={phase.message} variant={variant} />}
        </>
      )}

      <NewAccountsPrompt
        accounts={importer.newAccounts}
        onDone={() => { importer.clearNewAccounts(); router.refresh(); }}
      />

      <ImportColumnMapping
        data={importer.mapping}
        onCancel={importer.closeMapping}
        onImported={(data) => {
          importer.closeMapping();
          importer.finish(data);
        }}
      />
    </div>
  );
}

/** A section of the flow: a white card on the page, plain inside the settings panel. */
function FlowSection({ variant, className, ...props }: React.ComponentProps<"section"> & { variant: "page" | "panel" }) {
  return (
    <section
      className={cn("flex min-w-0 flex-col gap-5 font-clear text-clear-ink", variant === "page" && "rounded-clear-card bg-clear-card p-5 lg:p-6", className)}
      {...props}
    />
  );
}

function DropZone({ importer, variant }: { importer: CsvImporter; variant: "page" | "panel" }) {
  const t = useTranslations("importPage.drop");
  const [dragOver, setDragOver] = useState(false);
  const { phase } = importer;
  // Busy reading a file, or importing the checked one: a new file has to wait.
  const reading = phase.step === "reading";
  // Busy reading a file, asking for its password, or checking/importing/matching one: a new file has to wait.
  const busy =
    reading ||
    importer.passwordPrompt != null ||
    (phase.step === "check" && phase.importing) ||
    (phase.step === "checkStatement" && (phase.importing || phase.matching));
  // Big while it is the only thing to do; a slim row once a file is being checked.
  const compact = phase.step === "check" || phase.step === "checkStatement" || phase.step === "done";

  function onDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragOver(false);
    if (busy) return;
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length === 0) return;
    if (files.length === 1) void importer.check(files[0]);
    else void importer.checkMany(files);
  }

  return (
    <div
      onClick={() => !busy && importer.choose()}
      onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
      onDragLeave={() => setDragOver(false)}
      onDrop={onDrop}
      aria-busy={busy}
      className={cn(
        "flex cursor-pointer flex-wrap items-center gap-4 rounded-clear-card border-2 border-dashed font-clear text-clear-ink transition-colors",
        compact ? "px-5 py-[18px]" : "flex-col justify-center px-6 py-10 text-center lg:py-14",
        dragOver ? "border-clear-ink bg-clear-card" : "border-clear-line hover:border-clear-placeholder",
        busy && "cursor-progress",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "inline-flex shrink-0 items-center justify-center rounded-full",
          variant === "page" ? "bg-clear-card" : "bg-clear-tile",
          compact ? "size-12 [&_svg]:size-[22px]" : "size-14 [&_svg]:size-6",
        )}
      >
        {reading ? <IconLoader2 className="animate-spin" stroke={1.9} /> : <IconUpload stroke={1.9} />}
      </span>
      <span className={cn("flex min-w-0 flex-col gap-0.5", compact && "flex-[1_1_240px]")}>
        <span className="text-[15px] font-bold">
          {reading ? t("reading") : dragOver ? t("release") : compact ? t("titleAnother") : t("title")}
        </span>
        <span className="text-[13px] text-clear-muted">{t("hint")}</span>
      </span>
      <button
        type="button"
        disabled={busy}
        onClick={(e) => { e.stopPropagation(); importer.choose(); }}
        className={clearButtonVariants({ variant: variant === "page" ? "surface" : "secondary" })}
      >
        <IconFileUpload aria-hidden />
        {t("choose")}
      </button>
    </div>
  );
}

const STATUS_TONE: Record<PreviewRowStatus, ClearTone> = {
  new: "mint",
  duplicate: "butter",
  invalidDate: "rose",
};

const PREVIEW_COLUMNS = "grid grid-cols-[104px_minmax(200px,2fr)_96px_100px_minmax(150px,1fr)] items-center gap-3 px-3.5";

function CheckCard({
  importer,
  phase,
  variant,
}: {
  importer: CsvImporter;
  phase: Extract<Phase, { step: "check" }>;
  variant: "page" | "panel";
}) {
  const t = useTranslations("importPage.check");
  const locale = useLocale();
  const { preview, fileName, importing } = phase;
  const dateFmt = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" });
  const shortFmt = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" });
  const asDate = (iso: string) => new Date(`${iso}T12:00:00`);
  const formatDate = (iso: string) => {
    const d = asDate(iso);
    return Number.isNaN(d.getTime()) ? iso : dateFmt.format(d);
  };

  const meta = [
    t("previewMeta", { shown: preview.rows.length, total: preview.total }),
    preview.from && preview.to
      ? preview.from === preview.to
        ? formatDate(preview.from)
        : `${(preview.from.slice(0, 4) === preview.to.slice(0, 4) ? shortFmt : dateFmt).format(asDate(preview.from))} – ${formatDate(preview.to)}`
      : null,
    ...preview.accounts.slice(0, 2),
  ].filter(Boolean).join(" · ");

  return (
    <FlowSection variant={variant} aria-label={t("label")}>
      <div className="flex flex-wrap items-center gap-3.5 rounded-clear-tile bg-clear-tile px-4 py-3.5">
        <span aria-hidden className="inline-flex size-11 shrink-0 items-center justify-center rounded-clear-icon bg-clear-card [&_svg]:size-5">
          <IconFileText stroke={1.9} />
        </span>
        <span className="flex min-w-0 flex-[1_1_240px] flex-col gap-1">
          <span className="flex flex-wrap items-center gap-2.5">
            <span className="min-w-0 truncate text-[15px] font-bold">{fileName}</span>
            <ClearChip tone="mint" icon={<IconCheck stroke={3} aria-hidden />}>{t("recognised")}</ClearChip>
          </span>
          <span className="text-[13px] text-clear-ink-2">
            {preview.source.kind === "bank"
              ? t("bankSource", { rows: preview.total, bank: preview.source.label })
              : t("profileSource", { rows: preview.total, profile: preview.source.label })}
          </span>
        </span>
        <button type="button" onClick={() => importer.choose()} disabled={importing} className={clearButtonVariants({ variant: "surface", size: "sm" })}>
          {t("chooseAnother")}
        </button>
      </div>

      <div className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="m-0 text-lg font-bold">{t("preview")}</h2>
          <span className="text-[13px] text-clear-muted">{meta}</span>
        </div>
        <div className="-mx-1 overflow-x-auto px-1">
          <div role="table" aria-label={t("previewTable", { count: preview.rows.length })} className="flex min-w-[660px] flex-col">
            <div role="row" className={cn(PREVIEW_COLUMNS, "h-11 rounded-clear-row bg-clear-tile text-[13px] font-bold text-clear-ink-2")}>
              <span role="columnheader">{t("columns.date")}</span>
              <span role="columnheader">{t("columns.description")}</span>
              <span role="columnheader" className="text-right">{t("columns.amount")}</span>
              <span role="columnheader" className="text-right">{t("columns.balance")}</span>
              <span role="columnheader">{t("columns.result")}</span>
            </div>
            {preview.rows.map((row, i) => (
              <div key={i} role="row" className={cn(PREVIEW_COLUMNS, "min-h-[52px] border-b border-clear-line text-sm last:border-b-0")}>
                <span role="cell" className="whitespace-nowrap text-clear-ink-2 tabular-nums">{formatDate(row.date)}</span>
                <span role="cell" className="truncate font-bold" title={row.name}>{row.name}</span>
                <span role="cell" className="text-right">
                  <Amount value={row.amount} sign="always" splitCents={false} className={cn("text-sm", row.amount > 0 && "text-clear-positive")} />
                </span>
                <span role="cell" className="whitespace-nowrap text-right text-clear-ink-2 tabular-nums">
                  {row.balance != null ? <MoneyText>{formatEur(row.balance)}</MoneyText> : "–"}
                </span>
                <span role="cell">
                  <ClearChip tone={STATUS_TONE[row.status]} className="h-[26px] px-2.5 text-xs">{t(`status.${row.status}`)}</ClearChip>
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div data-tip-anchor="importCheck" className="grid gap-2.5 sm:grid-cols-[repeat(auto-fit,minmax(240px,1fr))]">
        <Notice
          tone="mint"
          icon={<IconCheck stroke={2.8} />}
          title={t("newTitle", { count: preview.newCount })}
          body={preview.newCount > 0 ? t("newBody") : t("newBodyNone")}
        />
        {preview.duplicateCount > 0 && (
          <Notice
            tone="butter"
            icon={<IconAlertTriangle stroke={2.2} />}
            title={t("duplicatesTitle", { count: preview.duplicateCount })}
            body={t("duplicatesBody")}
          />
        )}
        {preview.invalidDates > 0 && (
          <Notice
            tone="rose"
            icon={<IconX stroke={2.6} />}
            title={t("invalidTitle", { count: preview.invalidDates })}
            body={t("invalidBody")}
          />
        )}
      </div>
      <AnchoredTip id="importCheck" anchor="importCheck" />

      <div className="flex flex-wrap items-center justify-end gap-2.5 pt-1">
        <button type="button" onClick={importer.reset} disabled={importing} className={clearButtonVariants({ variant: "secondary" })}>
          {t("cancel")}
        </button>
        <button type="button" onClick={() => void importer.confirm()} disabled={importing} className={clearButtonVariants()}>
          {importing ? <IconLoader2 className="animate-spin" aria-hidden /> : <IconFileUpload aria-hidden />}
          {importing ? t("importing") : preview.newCount > 0 ? t("confirm", { count: preview.newCount }) : t("confirmNone")}
        </button>
      </div>
    </FlowSection>
  );
}

/** A pastel notice tile: round white icon, bold line, one line of detail. */
function Notice({ tone, icon, title, body }: { tone: ClearTone; icon: React.ReactNode; title: string; body: string }) {
  return (
    <div className={cn("flex items-start gap-3 rounded-clear-tile p-4", TONE_FILL[tone])}>
      <span aria-hidden className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-clear-card [&_svg]:size-4">
        {icon}
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-[15px] font-extrabold">{title}</span>
        <span className="text-[13px] opacity-80">{body}</span>
      </span>
    </div>
  );
}

function DoneCard({ importer, result, variant }: { importer: CsvImporter; result: ManualImportResult; variant: "page" | "panel" }) {
  const t = useTranslations("importPage.done");
  const tMapping = useTranslations("importMapping");
  const uncategorised = Math.max(0, result.imported - result.autoCategorised);
  const figure = (n: number) => <span className="clear-amount">{n}</span>;

  return (
    <FlowSection variant={variant} aria-label={t("title", { count: result.imported })}>
      <div className="flex items-center gap-3.5">
        <IconTile tone="mint" size="md"><IconCheck stroke={2.6} /></IconTile>
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 className="m-0 text-lg font-bold">{t("title", { count: result.imported })}</h2>
          <span className="text-sm text-clear-muted">{t("body", { total: result.total })}</span>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
        <StatTile label={t("imported")} value={figure(result.imported)} />
        <StatTile label={t("categorised")} value={figure(result.autoCategorised)} />
        <StatTile label={t("skipped")} value={figure(result.skipped)} className="col-span-2 sm:col-span-1" />
      </div>

      {result.locked > 0 && (
        <div className="flex items-start gap-3 rounded-clear-tile bg-clear-butter p-4 text-clear-butter-ink">
          <IconAlertTriangle className="mt-0.5 size-[18px] shrink-0" stroke={2.2} aria-hidden />
          <span className="text-sm font-semibold">{t("lockedBody", { count: result.locked })}</span>
        </div>
      )}

      {/* Only a built-in bank parser can get this far with an unreadable date; the
          mapping dialog rejects such files before anything is written. */}
      {result.invalidDates > 0 && (
        <div className="flex items-start gap-3 rounded-clear-tile bg-clear-rose p-4 text-clear-rose-ink">
          <IconAlertTriangle className="mt-0.5 size-[18px] shrink-0" stroke={2.2} aria-hidden />
          <span className="text-sm font-semibold">{tMapping("rowsSkippedBadDate", { count: result.invalidDates })}</span>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-end gap-2.5">
        <button type="button" onClick={() => importer.choose()} className={clearButtonVariants({ variant: "secondary" })}>
          {t("importAnother")}
        </button>
        {uncategorised > 0 ? (
          <Link href="/transactions/needs-review" className={clearButtonVariants()}>
            <IconListCheck aria-hidden />
            {t("review", { count: uncategorised })}
          </Link>
        ) : (
          <Link href="/transactions" className={clearButtonVariants()}>
            {t("openActivity")}
          </Link>
        )}
      </div>
    </FlowSection>
  );
}

function ErrorCard({ importer, message, variant }: { importer: CsvImporter; message: string; variant: "page" | "panel" }) {
  const t = useTranslations("importPage.errors");
  return (
    <FlowSection variant={variant} role="alert" className="gap-4">
      <div className="flex items-center gap-3.5">
        <IconTile tone="rose" size="md"><IconAlertTriangle stroke={2.2} /></IconTile>
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 className="m-0 text-lg font-bold">{t("title")}</h2>
          <span className="text-sm text-clear-ink-2">{message}</span>
        </div>
      </div>
      <button type="button" onClick={() => importer.choose()} className={cn(clearButtonVariants({ variant: "secondary" }), "self-end")}>
        {t("tryAgain")}
      </button>
    </FlowSection>
  );
}
