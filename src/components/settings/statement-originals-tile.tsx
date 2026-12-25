"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { IconDownload, IconFileText, IconTrash } from "@tabler/icons-react";
import { useConfirm } from "@/components/clear/confirm-dialog";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { IconTile } from "@/components/clear/icon-tile";
import { cn } from "@/lib/utils";
import type { StatementFileView } from "@/lib/statement-files";

/**
 * Settings › Import: the originals of imported statements (CSV/TXT, savings or card
 * PDF/XLSX). Download is a plain link to the authenticated route; delete removes the
 * kept file only — the movements it added stay — and asks first.
 */
export function StatementOriginalsTile({ files }: { files: StatementFileView[] }) {
  const t = useTranslations("importPage.originals");
  const locale = useLocale();
  const router = useRouter();
  const confirm = useConfirm();
  const [busyId, setBusyId] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);

  const dateFmt = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" });
  const long = (iso: string) => {
    const d = new Date(`${iso}T12:00:00`);
    return Number.isNaN(d.getTime()) ? iso : dateFmt.format(d);
  };
  const uploaded = (at: string) => {
    const d = new Date(`${at.replace(" ", "T")}Z`);
    return Number.isNaN(d.getTime()) ? at : dateFmt.format(d);
  };
  const periodText = (file: StatementFileView) => {
    const from = file.periodFrom;
    const to = file.periodTo;
    if (!from && !to) return t("noPeriod");
    if (from && to) return from === to ? long(from) : `${long(from)} – ${long(to)}`;
    return long((to ?? from)!);
  };

  async function remove(file: StatementFileView) {
    const ok = await confirm({
      title: t("deleteTitle"),
      body: t("deleteBody", { name: file.originalName }),
      confirmLabel: t("deleteConfirm"),
      destructive: true,
    });
    if (!ok) return;
    setBusyId(file.id);
    setFailed(false);
    try {
      const res = await fetch(file.url, { method: "DELETE" });
      if (!res.ok) {
        setFailed(true);
        return;
      }
      router.refresh();
    } catch {
      setFailed(true);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section aria-labelledby="import-originals" className="flex flex-col gap-3 rounded-clear-tile bg-clear-tile p-4">
      <div className="flex flex-col gap-0.5">
        <h3 id="import-originals" className="m-0 text-[15px] font-bold">{t("title")}</h3>
        <p className="m-0 text-sm leading-normal text-clear-ink-2">{t("body")}</p>
      </div>
      {failed && (
        <p role="alert" className="m-0 rounded-clear-row bg-clear-rose p-3 text-[13px] font-semibold text-clear-rose-ink">
          {t("failed")}
        </p>
      )}
      {files.length === 0 ? (
        <p className="m-0 rounded-clear-row border-2 border-dashed border-clear-line p-3 text-[13px] text-clear-muted">{t("empty")}</p>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {files.map((file) => (
            <li key={file.id} className="flex flex-wrap items-center gap-3 border-b border-clear-line py-2 last:border-b-0">
              <IconTile tone="sky" size="sm"><IconFileText stroke={1.9} /></IconTile>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate text-sm font-bold">{file.originalName}</span>
                <span className="truncate text-xs text-clear-muted">
                  {file.account ?? t("unknownAccount")} · {periodText(file)} ·{" "}
                  {t("added", { count: file.addedCount })} · {t("uploaded", { date: uploaded(file.uploadedAt) })}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-1.5">
                <a
                  href={`${file.url}?download=1`}
                  download={file.originalName}
                  className={cn(clearButtonVariants({ variant: "surface", size: "sm" }), "gap-1.5")}
                >
                  <IconDownload size={15} stroke={2} aria-hidden />
                  {t("download")}
                </a>
                <button
                  type="button"
                  onClick={() => void remove(file)}
                  disabled={busyId === file.id}
                  aria-label={t("deleteAria", { name: file.originalName })}
                  className={cn(clearButtonVariants({ variant: "ghost", size: "sm" }), "px-2 text-clear-negative disabled:opacity-50")}
                >
                  <IconTrash size={16} stroke={2} aria-hidden />
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
