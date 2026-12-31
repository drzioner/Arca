"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { IconCheck, IconExternalLink } from "@tabler/icons-react";
import { clearButtonVariants } from "@/components/clear/button-variants";

/**
 * Assisted manual DIAN verification: opens the official catalogue URL and copies the
 * issuer NIT to the clipboard for the verification form.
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
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timerRef.current != null) clearTimeout(timerRef.current);
  }, []);

  async function handleClick() {
    if (!issuerNit) return;
    try {
      await navigator.clipboard.writeText(issuerNit);
      setCopied(true);
      if (timerRef.current != null) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 2500);
    } catch {
      /* Clipboard unavailable (e.g. insecure context): the DIAN link still opens. */
    }
  }

  return (
    <a
      href={dianUrl}
      target="_blank"
      rel="noopener noreferrer"
      onClick={() => void handleClick()}
      className={clearButtonVariants({ variant, size })}
    >
      {copied ? <IconCheck aria-hidden /> : <IconExternalLink aria-hidden />}
      {copied ? t("nitCopied") : t("dianLookup")}
    </a>
  );
}
