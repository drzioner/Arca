"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import {
  IconDownload,
  IconFileText,
  IconLoader2,
  IconPaperclip,
  IconTrash,
} from "@tabler/icons-react";
import { ClearChip } from "@/components/clear/chip";
import { ClearDialogFooter, ClearDialogHeader } from "@/components/clear/dialog-chrome";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { PdfPasswordForm } from "@/components/pdf-password-form";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import type { PayslipDocumentType, ParsedPayslip } from "@/lib/payslip-parser";
import type { PayslipFileView, PayslipRowView } from "@/lib/payslip-store";
import { findAttachablePayslip } from "@/lib/payslip-attach";

/** One attached file: its name, view and download links, and the owner's delete. */
export function FileChip({ file, onDelete }: { file: PayslipFileView; onDelete: (() => void) | null }) {
  const tFiles = useTranslations("payroll.files");
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-clear-card px-3 py-1.5 text-[13px] font-semibold text-clear-ink shadow-none ring-1 ring-clear-line">
      <IconFileText size={14} aria-hidden className="text-clear-ink-2" />
      <a href={file.url} target="_blank" rel="noreferrer" className="max-w-40 truncate underline-offset-2 hover:underline" title={tFiles("view")}>
        {file.originalName}
      </a>
      <a href={`${file.url}?download=1`} aria-label={tFiles("download")} title={tFiles("download")} className="text-clear-ink-2 hover:text-clear-ink">
        <IconDownload size={15} aria-hidden />
      </a>
      {onDelete && (
        <button type="button" onClick={onDelete} aria-label={tFiles("delete")} title={tFiles("delete")} className="text-clear-ink-2 hover:text-clear-ink">
          <IconTrash size={15} aria-hidden />
        </button>
      )}
    </span>
  );
}

// ─── Attach originals to saved payslips (match by period AND document type) ─

type AttachStatus = "reading" | "attached" | "noMatch" | "needsPassword" | "wrongPassword" | "notRecognised" | "tooLarge" | "notPdf" | "pdfUnreadable" | "error";

interface AttachItem {
  key: string;
  file: File;
  status: AttachStatus;
  matchId?: number;
}

/**
 * Attaches originals to the owner's saved payslips that have no file yet, matching by
 * printed period AND document type across all years (a salary PDF never attaches to the
 * prima of the same period).
 */
export function AttachFilesDialog({
  rows,
  onClose,
  onDone,
}: {
  rows: PayslipRowView[];
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useTranslations("payroll.attach");
  const tPassword = useTranslations("pdfPassword");
  const fileRef = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<AttachItem[] | null>(null);
  const [passwordPrompt, setPasswordPrompt] = useState<{ wrong: boolean; busy: boolean; fileName: string | null } | null>(null);
  const busy = useRef(false);

  async function previewAndAttach(item: AttachItem, password?: string): Promise<AttachItem> {
    const body = new FormData();
    body.append("file", item.file);
    if (password !== undefined) body.append("password", password);
    try {
      const res = await fetch("/api/payslips/preview", { method: "POST", body });
      const json = (await res.json().catch(() => ({}))) as { payslip?: ParsedPayslip; type?: PayslipDocumentType; error?: string };
      if (json.error === "pdfPassword") return { ...item, status: "needsPassword" };
      if (json.error === "pdfWrongPassword") return { ...item, status: "wrongPassword" };
      if (!json.payslip) {
        return { ...item, status: json.error === "tooLarge" ? "tooLarge" : json.error === "notPdf" ? "notPdf" : json.error === "pdfUnreadable" ? "pdfUnreadable" : "notRecognised" };
      }
      const match = findAttachablePayslip(
        rows,
        { periodFrom: json.payslip.periodFrom, periodTo: json.payslip.periodTo },
        json.type ?? "other",
      );
      if (!match) return { ...item, status: "noMatch" };
      const form = new FormData();
      form.append("payslipId", String(match.id));
      form.append("file", item.file);
      const attach = await fetch("/api/payslips/files", { method: "POST", body: form });
      return attach.ok ? { ...item, status: "attached", matchId: match.id } : { ...item, status: "error" };
    } catch {
      return { ...item, status: "error" };
    }
  }

  async function runQueue(queue: AttachItem[], password?: string) {
    const updated = [...queue];
    let needsPasswordFile: string | null = null;
    for (let i = 0; i < updated.length; i++) {
      const item = updated[i];
      if (!["reading", "needsPassword", "wrongPassword"].includes(item.status)) continue;
      updated[i] = await previewAndAttach(item, password);
      if (updated[i].status === "needsPassword" || updated[i].status === "wrongPassword") needsPasswordFile = item.file.name;
      setItems([...updated]);
    }
    if (needsPasswordFile != null) setPasswordPrompt({ wrong: password != null, busy: false, fileName: needsPasswordFile });
    else setPasswordPrompt(null);
  }

  function pick(files: File[]) {
    // Every picked file gets a row, an empty one too: nothing is dropped silently.
    const picked = files;
    const queue: AttachItem[] = picked.map((file, i) => ({ key: `${Date.now()}-${i}`, file, status: file.size > 0 ? "reading" : "pdfUnreadable" }));
    setItems(queue);
    void runQueue(queue);
  }

  async function submitPassword(password: string) {
    if (!items || busy.current) return;
    busy.current = true;
    setPasswordPrompt((p) => (p ? { ...p, busy: true } : p));
    try {
      await runQueue(items, password);
    } finally {
      busy.current = false;
    }
  }

  const allDone = items != null && items.every((item) => ["attached", "noMatch", "notRecognised", "tooLarge", "notPdf", "pdfUnreadable", "error"].includes(item.status));
  const attachedCount = items?.filter((item) => item.status === "attached").length ?? 0;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        hideHeaderRow
        title={t("title")}
        className="gap-5 pt-7"
        footer={
          <ClearDialogFooter>
            <button
              type="button"
              onClick={() => {
                if (attachedCount > 0) onDone();
                else onClose();
              }}
              className={clearButtonVariants()}
            >
              {allDone && attachedCount > 0 ? t("done") : t("close")}
            </button>
          </ClearDialogFooter>
        }
      >
        <ClearDialogHeader title={t("title")} subtitle={t("subtitle")} onClose={onClose} closeLabel={t("close")} />
        {passwordPrompt && (
          <PdfPasswordForm
            fileName={passwordPrompt.fileName ?? ""}
            wrong={passwordPrompt.wrong}
            busy={passwordPrompt.busy}
            className="rounded-clear-tile bg-clear-tile p-4"
            labels={{
              title: tPassword("bulkTitle"),
              body: tPassword("bulkBody"),
              label: tPassword("label"),
              show: tPassword("show"),
              hide: tPassword("hide"),
              submit: tPassword("submit"),
              submitting: tPassword("submitting"),
              cancel: tPassword("cancel"),
              wrong: tPassword("wrong"),
            }}
            onSubmit={submitPassword}
            onCancel={() => setPasswordPrompt(null)}
          />
        )}
        {items == null ? (
          <>
            <p className="m-0 text-sm text-clear-ink-2">{t("pickBody")}</p>
            <input
              ref={fileRef}
              type="file"
              accept="application/pdf,image/png,image/jpeg,image/webp,.pdf,.png,.jpg,.jpeg,.webp"
              multiple
              hidden
              onChange={(e) => {
                // Copy first: the FileList is live and clearing the input empties it.
                const files = Array.from(e.target.files ?? []);
                e.target.value = "";
                if (files.length > 0) pick(files);
              }}
            />
            <button type="button" onClick={() => fileRef.current?.click()} className={cn(clearButtonVariants(), "self-start")}>
              <IconPaperclip aria-hidden />
              {t("pick")}
            </button>
          </>
        ) : (
          <div className="flex flex-col gap-2">
            <p role="status" aria-live="polite" className="m-0 text-sm font-bold">
              {allDone ? t("summary", { attached: attachedCount, total: items.length }) : t("working", { total: items.length })}
            </p>
            {items.map((item) => (
              <div key={item.key} className="flex flex-wrap items-center justify-between gap-2 rounded-clear-tile bg-clear-tile px-3 py-2">
                <span className="flex min-w-0 items-center gap-2 text-sm font-semibold">
                  <IconFileText size={15} aria-hidden className="shrink-0 text-clear-ink-2" />
                  <span className="truncate">{item.file.name}</span>
                </span>
                {item.status === "reading" ? (
                  <IconLoader2 size={15} className="animate-spin text-clear-ink-2" aria-hidden />
                ) : (
                  <ClearChip tone={item.status === "attached" ? "mint" : item.status === "noMatch" ? "sky" : "rose"}>{t(`status.${item.status}`)}</ClearChip>
                )}
              </div>
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
