"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { MoneyText } from "@/components/clear/money";
import { formatEurWhole } from "@/lib/format";
import type { ProvisionalCharge } from "@/lib/provisional-charges";
import { cn } from "@/lib/utils";

/** Charges a bank alert marked as not final yet: the owner says whether each was charged. */
export function ProvisionalCard({ className }: { className?: string }) {
  const t = useTranslations("provisional");
  const format = useFormatter();
  const router = useRouter();
  const [charges, setCharges] = useState<ProvisionalCharge[]>([]);
  const [busy, setBusy] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    const response = await fetch("/api/provisional", { cache: "no-store" });
    if (!response.ok) throw new Error(`GET /api/provisional ${response.status}`);
    setCharges(await response.json());
  }, []);

  useEffect(() => {
    load().catch((error) => {
      console.error(error);
      setFailed(true);
    });
  }, [load]);

  async function answer(id: number, charged: boolean) {
    setBusy(id);
    setFailed(false);
    try {
      const response = await fetch("/api/provisional", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, charged }) });
      if (!response.ok) throw new Error(`POST /api/provisional ${response.status}`);
      await load();
      router.refresh();
    } catch (error) {
      console.error(error);
      setFailed(true);
    } finally {
      setBusy(null);
    }
  }

  if (charges.length === 0) return null;
  return (
    <section className={cn("space-y-3 rounded-clear-tile bg-clear-card p-5", className)}>
      <h2 className="m-0 text-[17px] font-bold text-clear-ink">{t("title", { count: charges.length })}</h2>
      <p className="m-0 text-sm text-clear-muted">{t("intro")}</p>
      {failed && <p role="alert" className="m-0 text-sm font-bold text-clear-ink">{t("error")}</p>}
      {charges.map((charge) => (
        <div key={charge.id} className="flex flex-wrap items-center justify-between gap-2 rounded-clear-tile bg-clear-tile p-4">
          <div className="min-w-0">
            <p className="m-0 text-sm font-bold break-words text-clear-ink">{charge.description}</p>
            <p className="m-0 text-xs text-clear-muted">
              {format.dateTime(new Date(`${charge.date}T12:00:00`), { dateStyle: "medium" })}
              {charge.account ? ` · ${charge.account}` : ""} · <MoneyText>{formatEurWhole(charge.amount)}</MoneyText>
            </p>
          </div>
          <div className="flex gap-2">
            <button type="button" disabled={busy != null} onClick={() => void answer(charge.id, true)} className={clearButtonVariants({ variant: "secondary" })}>
              {t("charged")}
            </button>
            <button type="button" disabled={busy != null} onClick={() => void answer(charge.id, false)} className={clearButtonVariants({ variant: "danger" })}>
              {t("notCharged")}
            </button>
          </div>
        </div>
      ))}
    </section>
  );
}
