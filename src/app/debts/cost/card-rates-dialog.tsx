"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { IconCheck } from "@tabler/icons-react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { ClearDialogFooter, ClearDialogFooterDock, ClearDialogHeader } from "@/components/clear/dialog-chrome";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { ClearField, ClearInput } from "@/components/clear/field";
import { MoneyInput } from "@/components/clear/money-input";
import { Segmented } from "@/components/clear/segmented";
import {
  ADVANCE_CHANNELS,
  CARD_RATES,
  COST_METHODS,
  eaToMonthly,
  monthlyToEa,
  type AdvanceChannel,
  type AdvanceFees,
  type CardRate,
  type CostMethod,
} from "@/lib/card-cost";
import type { CostCard } from "@/lib/card-costs-store";
import { formatRate, type RateQuote } from "@/lib/debt-rate";
import { formatMoneyInput, parseMoneyInput } from "@/lib/money-input";
import { saveCardCostsAction } from "./actions";

/** A card's rates (E.A. or M.V.) and fees, as they are on its statement. */
export function CardRatesDialog({ card, open, onOpenChange }: { card: CostCard; open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useTranslations("cardCost.rates");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent hideHeaderRow title={t("title")} className="gap-5 pt-7 font-clear text-clear-ink" sheetClassName="lg:w-[640px]">
        {/* Mounted per opening, so it always starts from what is saved. */}
        <CardRatesBody card={card} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

const toQuote = (ea: number, quote: RateQuote) => (quote === "ea" ? ea : eaToMonthly(ea));
const fromQuote = (value: number, quote: RateQuote) => (quote === "ea" ? value : monthlyToEa(value));

/** Digits and one decimal separator, a comma or a point. */
function sanitizeRate(raw: string): string {
  const [whole, ...rest] = raw.replace(/[^0-9.,]/g, "").split(/[.,]/);
  return rest.length === 0 ? whole : `${whole},${rest.join("").slice(0, 6)}`;
}

function CardRatesBody({ card, onClose }: { card: CostCard; onClose: () => void }) {
  const t = useTranslations("cardCost.rates");
  const tCost = useTranslations("cardCost");
  const locale = useLocale();
  const { costs } = card;
  const [quote, setQuote] = useState<RateQuote>("ea");
  // The E.A. value is what is saved; the text is what was typed. Kept apart so that
  // opening the dialog or switching the quote never moves a stored rate.
  const [rates, setRates] = useState(costs.rates);
  const textsFor = (values: Record<CardRate, number | null>, as: RateQuote) =>
    Object.fromEntries(CARD_RATES.map((key) => [key, values[key] == null ? "" : formatRate(toQuote(values[key], as), locale, 4)])) as Record<CardRate, string>;
  const [texts, setTexts] = useState(() => textsFor(costs.rates, "ea"));
  const [fees, setFees] = useState<Record<AdvanceChannel, string>>(
    () => Object.fromEntries(ADVANCE_CHANNELS.map((c) => [c, costs.advanceFees[c] == null ? "" : formatMoneyInput(String(costs.advanceFees[c]))])) as Record<AdvanceChannel, string>,
  );
  const [monthlyFee, setMonthlyFee] = useState(costs.monthlyFee == null ? "" : formatMoneyInput(String(costs.monthlyFee)));
  const [method, setMethod] = useState<CostMethod>(costs.method);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  function typeRate(key: CardRate, raw: string) {
    const text = sanitizeRate(raw);
    const value = parseFloat(text.replace(",", "."));
    setTexts((prev) => ({ ...prev, [key]: text }));
    setRates((prev) => ({ ...prev, [key]: Number.isFinite(value) ? fromQuote(value, quote) : null }));
  }

  function changeQuote(next: RateQuote) {
    setQuote(next);
    setTexts(textsFor(rates, next));
  }

  async function save() {
    setBusy(true);
    setFailed(false);
    const advanceFees: AdvanceFees = {};
    for (const channel of ADVANCE_CHANNELS) {
      const fee = parseMoneyInput(fees[channel], { allowNegative: false });
      if (fee != null) advanceFees[channel] = fee;
    }
    const res = await saveCardCostsAction(card.id, { rates, advanceFees, monthlyFee: parseMoneyInput(monthlyFee, { allowNegative: false }), method }).catch(() => ({ error: "failed" }));
    setBusy(false);
    if (res.error) setFailed(true);
    else onClose();
  }

  const other: RateQuote = quote === "ea" ? "monthly" : "ea";
  const heading = "m-0 text-[15px] font-bold";

  return (
    <>
      <ClearDialogHeader title={t("title")} subtitle={card.name} onClose={onClose} closeLabel={t("close")} />
      <p className="m-0 text-sm text-clear-ink-2">{t("intro")}</p>

      <section className="flex flex-col gap-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className={heading}>{t("ratesTitle")}</h3>
          <Segmented
            label={t("quote")}
            size="sm"
            surface="tile"
            value={quote}
            onChange={changeQuote}
            items={[
              { value: "ea", label: t("ea") },
              { value: "monthly", label: t("monthly") },
            ]}
          />
        </div>
        <div className="grid gap-3.5 sm:grid-cols-2">
          {CARD_RATES.map((key) => {
            const value = rates[key];
            return (
              <ClearField
                key={key}
                label={t(`fields.${key}`)}
                htmlFor={`card-rate-${key}`}
                hint={value ? t(other === "ea" ? "equalsEa" : "equalsMonthly", { rate: formatRate(toQuote(value, other), locale, 4) }) : key === "single" ? t("singleHint") : undefined}
              >
                <div className="relative">
                  <ClearInput
                    id={`card-rate-${key}`}
                    inputMode="decimal"
                    autoComplete="off"
                    value={texts[key]}
                    onChange={(e) => typeRate(key, e.target.value)}
                    placeholder="—"
                    className="pr-10 font-extrabold tabular-nums"
                  />
                  <span aria-hidden className="absolute top-1/2 right-4 -translate-y-1/2 text-[15px] font-bold text-clear-muted">%</span>
                </div>
              </ClearField>
            );
          })}
        </div>
      </section>

      <section className="flex flex-col gap-3.5">
        <div className="flex flex-col gap-1">
          <h3 className={heading}>{t("feesTitle")}</h3>
          <span className="text-[13px] text-clear-muted">{t("feesHint")}</span>
        </div>
        <div className="grid gap-3.5 sm:grid-cols-2">
          {ADVANCE_CHANNELS.map((channel) => (
            <ClearField key={channel} label={tCost(`channels.${channel}`)} htmlFor={`card-fee-${channel}`}>
              <MoneyInput id={`card-fee-${channel}`} value={fees[channel]} onChange={(v) => setFees((prev) => ({ ...prev, [channel]: v }))} allowNegative={false} placeholder="—" />
            </ClearField>
          ))}
        </div>
      </section>

      <ClearField label={t("monthlyFee")} htmlFor="card-monthly-fee" hint={t("monthlyFeeHint")}>
        <MoneyInput id="card-monthly-fee" value={monthlyFee} onChange={setMonthlyFee} allowNegative={false} placeholder="—" />
      </ClearField>

      <section className="flex flex-col gap-2">
        <h3 className={heading}>{t("methodTitle")}</h3>
        <Segmented
          label={t("methodTitle")}
          surface="tile"
          size="sm"
          value={method}
          onChange={setMethod}
          className="w-full [&>button]:flex-1 [&>button]:px-2"
          items={COST_METHODS.map((m) => ({ value: m, label: t(`methods.${m}`) }))}
        />
        <span className="text-[13px] text-clear-muted">{t("methodHint")}</span>
      </section>

      <ClearDialogFooterDock>
        {failed && (
          <span role="alert" className="text-[13px] font-semibold text-clear-negative">
            {t("error")}
          </span>
        )}
        <ClearDialogFooter>
          <button type="button" onClick={onClose} className={clearButtonVariants({ variant: "secondary" })}>
            {t("cancel")}
          </button>
          <button type="button" onClick={save} disabled={busy} className={clearButtonVariants()}>
            <IconCheck aria-hidden />
            {t("save")}
          </button>
        </ClearDialogFooter>
      </ClearDialogFooterDock>
    </>
  );
}
