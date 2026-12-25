"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { IconDownload, IconFileText, IconEye, IconTrash, IconUpload } from "@tabler/icons-react";
import { useConfirm } from "@/components/clear/confirm-dialog";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { cn } from "@/lib/utils";

type DebtDocumentRow = {
  id: number;
  originalName: string;
  mimeType: string;
  size: number;
  createdAt: string;
  url: string;
};

/** Documents attached to a debt: upload, view, download and delete (contracts, policies, statements). */
export function DebtDocuments({ debtId }: { debtId: number }) {
  const t = useTranslations("plan.debts.sheet.documents");
  const locale = useLocale();
  const confirm = useConfirm();
  const inputRef = useRef<HTMLInputElement>(null);
  const [docs, setDocs] = useState<DebtDocumentRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    try {
      const res = await fetch(`/api/debts/${debtId}/documents`);
      if (!res.ok) throw new Error("load failed");
      const rows = await res.json();
      setDocs(Array.isArray(rows) ? rows : []);
      setError(null);
    } catch {
      setDocs([]);
      setError(t("loadError"));
    }
  }

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/debts/${debtId}/documents`)
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("load failed"))))
      .then((rows) => { if (!cancelled) setDocs(Array.isArray(rows) ? rows : []); })
      .catch(() => { if (!cancelled) { setDocs([]); setError(t("loadError")); } });
    return () => { cancelled = true; };
  }, [debtId, t]);

  async function upload(files: FileList | null) {
    if (!files || files.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      for (const file of Array.from(files)) {
        const form = new FormData();
        form.append("file", file);
        const res = await fetch(`/api/debts/${debtId}/documents`, { method: "POST", body: form });
        if (!res.ok) throw new Error("upload failed");
      }
      await load();
    } catch {
      setError(t("uploadError"));
      await load();
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  async function remove(doc: DebtDocumentRow) {
    const ok = await confirm({
      title: t("deleteConfirmTitle", { name: doc.originalName }),
      body: t("deleteConfirmBody"),
      confirmLabel: t("deleteConfirmLabel"),
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(doc.url, { method: "DELETE" });
      if (!res.ok) throw new Error("delete failed");
      await load();
    } catch {
      setError(t("deleteError"));
    } finally {
      setBusy(false);
    }
  }

  const sizeLabel = (bytes: number) => {
    if (bytes >= 1024 * 1024) return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(bytes / (1024 * 1024))} MB`;
    return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(Math.max(1, bytes / 1024))} KB`;
  };

  return (
    <section aria-labelledby={`debt-docs-${debtId}`} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={`debt-docs-${debtId}`} className="m-0 text-base font-bold">{t("title")}</h3>
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={busy}
          className={clearButtonVariants({ variant: "secondary", size: "sm" })}
        >
          <IconUpload aria-hidden />
          {busy ? t("uploading") : t("upload")}
        </button>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept=".pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={(e) => void upload(e.target.files)}
        />
      </div>
      <p className="m-0 rounded-clear-tile bg-clear-butter px-3.5 py-2.5 text-[13px] leading-[1.45] text-clear-ink-2">
        {t("privacy")}
      </p>
      {error && <p role="alert" className="m-0 text-[13px] font-semibold text-clear-negative">{error}</p>}
      {docs == null ? null : docs.length === 0 ? (
        <p className="m-0 rounded-clear-tile bg-clear-tile px-3.5 py-2.5 text-[13px] text-clear-muted">{t("empty")}</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {docs.map((doc) => (
            <li key={doc.id} className="flex items-center gap-2.5 rounded-clear-tile bg-clear-tile px-3 py-2.5">
              <IconFileText aria-hidden size={18} stroke={2} className="shrink-0 text-clear-ink-2" />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate text-sm font-bold">{doc.originalName}</span>
                <span className="text-xs text-clear-muted">{sizeLabel(doc.size)}</span>
              </span>
              <a
                href={doc.url}
                target="_blank"
                rel="noreferrer"
                aria-label={t("viewLabel", { name: doc.originalName })}
                title={t("view")}
                className={cn(clearButtonVariants({ variant: "ghost", size: "icon" }), "size-9 no-underline")}
              >
                <IconEye aria-hidden />
              </a>
              <a
                href={`${doc.url}?download=1`}
                aria-label={t("downloadLabel", { name: doc.originalName })}
                title={t("download")}
                className={cn(clearButtonVariants({ variant: "ghost", size: "icon" }), "size-9 no-underline")}
              >
                <IconDownload aria-hidden />
              </a>
              <button
                type="button"
                onClick={() => void remove(doc)}
                disabled={busy}
                aria-label={t("deleteLabel", { name: doc.originalName })}
                title={t("delete")}
                className={cn(clearButtonVariants({ variant: "ghost", size: "icon" }), "size-9 text-clear-negative")}
              >
                <IconTrash aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
