"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { getCurrentCurrency } from "@/lib/format";
import { formatRate, quoteToStoredNominal, storedNominalToQuote, type RateQuote } from "@/lib/debt-rate";
import { ClearField } from "@/components/clear/field";
import { Segmented } from "@/components/clear/segmented";

const FIELD_BOX =
  "flex h-12 items-center gap-1.5 rounded-clear-row border-[1.5px] border-transparent bg-clear-tile px-4 transition-colors focus-within:border-clear-ink";
const FIELD_INPUT =
  "min-w-0 w-full flex-1 border-none bg-transparent p-0 font-clear text-[15px] font-extrabold tabular-nums text-clear-ink outline-none placeholder:font-semibold placeholder:text-clear-placeholder";

/** A rate as typed, with a comma or a period; null for blank, zero or nonsense: no interest. */
function parseRate(raw: string): number | null {
  const value = parseFloat(raw.replace(",", "."));
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** Digits and a single decimal separator, as typed. */
function sanitizeRate(raw: string, maxDecimals: number): string {
  const cleaned = raw.replace(/[^0-9.,]/g, "").replace(",", ".");
  const dot = cleaned.indexOf(".");
  if (dot === -1) return cleaned;
  return cleaned.slice(0, dot + 1) + cleaned.slice(dot + 1).replace(/\./g, "").slice(0, maxDecimals);
}

/**
 * A debt's interest rate. The value is the stored annual nominal percentage; COP quotes it
 * as E.A. (effective annual, the default) or monthly, elsewhere it is typed as stored.
 * `onChange` only fires when the user types, so opening and saving can't drift the rate.
 */
export function RateField({
  id,
  initial,
  value,
  onChange,
  children,
}: {
  id: string;
  /** The stored rate the field opens with. */
  initial: number | null;
  /** The current annual nominal rate, for the equivalence shown under the field. */
  value: number | null;
  onChange: (annualNominal: number | null) => void;
  children?: React.ReactNode;
}) {
  const t = useTranslations("debtForm");
  const locale = useLocale();
  const isCop = getCurrentCurrency() === "COP";
  const [quote, setQuote] = useState<RateQuote>("ea");
  const [text, setText] = useState(() => {
    if (initial == null || initial <= 0) return "";
    return isCop ? formatRate(storedNominalToQuote(initial, "ea"), locale, 4) : String(initial);
  });

  function type(raw: string) {
    const next = sanitizeRate(raw, isCop ? 6 : 3);
    setText(next);
    const typed = parseRate(next);
    onChange(typed == null ? null : isCop ? quoteToStoredNominal(typed, quote) : Math.round(typed * 1000) / 1000);
  }

  function changeQuote(next: RateQuote) {
    if (next === quote) return;
    const current = parseRate(text);
    if (current != null) setText(formatRate(storedNominalToQuote(quoteToStoredNominal(current, quote), next), locale, 8));
    setQuote(next);
  }

  const hint =
    isCop && value != null && value > 0
      ? quote === "ea"
        ? t("equivalentMonthly", { rate: formatRate(storedNominalToQuote(value, "monthly"), locale, 4) })
        : t("equivalentEa", { rate: formatRate(storedNominalToQuote(value, "ea"), locale, 2) })
      : undefined;

  return (
    <ClearField label={t("interestRate")} htmlFor={id} hint={hint}>
      <div className={FIELD_BOX}>
        <input
          id={id}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={text}
          onChange={(e) => type(e.target.value)}
          placeholder="0"
          className={FIELD_INPUT}
        />
        <span aria-hidden className="text-[15px] font-bold text-clear-muted">%</span>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {isCop && (
          <Segmented
            label={t("rateQuote")}
            size="sm"
            surface="tile"
            value={quote}
            onChange={changeQuote}
            items={[
              { value: "ea", label: t("rateEa") },
              { value: "monthly", label: t("rateMonthly") },
            ]}
          />
        )}
        {children}
      </div>
    </ClearField>
  );
}
