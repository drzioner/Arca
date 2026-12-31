"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { IconCheck, IconCopy, IconExternalLink } from "@tabler/icons-react";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { cn } from "@/lib/utils";

/** A compact 1-tap chip that copies the issuer NIT of a DIAN invoice to the clipboard,
 *  shown next to the PDF wherever "Ver en la DIAN" appears. Clipboard failures (e.g. an
 *  insecure context) stay silent: the chip just returns to its idle state. */
export function NitCopyChip({ nit }: { nit: string }) {
  const t = useTranslations("activity.detail.receiptItems");
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timerRef.current != null) clearTimeout(timerRef.current);
  }, []);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(nit);
      setCopied(true);
      if (timerRef.current != null) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 2500);
    } catch {
      /* Clipboard unavailable: nothing to confirm. */
    }
  }

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      title={copied ? t("nitCopied") : t("nitLabel", { nit })}
      className={cn(
        "inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 text-[12px] font-semibold transition-colors outline-none focus-visible:ring-3 focus-visible:ring-clear-ember/50",
        copied ? "bg-clear-mint text-clear-mint-ink" : "bg-clear-tile text-clear-ink hover:bg-clear-line",
      )}
    >
      {copied ? <IconCheck className="size-3.5 shrink-0" aria-hidden /> : <IconCopy className="size-3.5 shrink-0" aria-hidden />}
      {copied ? t("nitCopied") : t("nitLabel", { nit })}
    </button>
  );
}

/**
 * Assisted manual DIAN verification: opens the official catalogue URL and offers a
 * separate one-tap chip to copy the issuer NIT for the verification form.
 */
export function DianLookupButton({
  dianUrl,
  issuerNit,
  size = "sm",
  variant = "secondary",
}: {
  dianUrl: string;
  issuerNit?: string | null;
  size?: "sm" | "md";
  variant?: "secondary" | "outline" | "ghost";
}) {
  const t = useTranslations("activity.detail.receiptItems");

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <a
        href={dianUrl}
        target="_blank"
        rel="noopener noreferrer"
        className={clearButtonVariants({ variant, size })}
      >
        <IconExternalLink aria-hidden />
        {t("dianLookup")}
      </a>
      {issuerNit && <NitCopyChip nit={issuerNit} />}
    </span>
  );
}
