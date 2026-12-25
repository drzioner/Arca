"use client";

import { useState } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { IconAlertTriangle, IconArrowLeft, IconCreditCard, IconInfoCircle, IconPencil } from "@tabler/icons-react";
import { Amount } from "@/components/clear/amount";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { ClearCard, ClearCardHeader } from "@/components/clear/card";
import { ClearField, ClearInput } from "@/components/clear/field";
import { IconTile } from "@/components/clear/icon-tile";
import { MoneyText } from "@/components/clear/money";
import { MoneyInput } from "@/components/clear/money-input";
import { Segmented } from "@/components/clear/segmented";
import { DatePicker } from "@/components/date-picker";
import { PageTour } from "@/components/page-tour";
import { ConceptCard } from "@/components/concept-card";
import { buildEffectiveRateConcept, compactConcepts } from "@/lib/money-concepts";
import { formatConceptItem } from "@/lib/money-concepts-copy";
import { ClearSelect } from "@/components/settings/accounts/clear-select";
import { PlanSwitch } from "@/components/shell/plan-switch";
import {
  ADVANCE_CHANNELS,
  CARD_RATES,
  COST_KINDS,
  MAX_INSTALMENTS,
  cardCost,
  eaToMonthly,
  isValidCostInput,
  paymentDates,
  type AdvanceChannel,
  type CostKind,
  type CostResult,
} from "@/lib/card-cost";
import type { CostCard } from "@/lib/card-costs-store";
import { formatRate } from "@/lib/debt-rate";
import { formatEurWhole } from "@/lib/format";
import { parseMoneyInput } from "@/lib/money-input";
import { exceedsUsury, isReferenceStale, type RateReference } from "@/lib/rate-reference";
import type { BankRatesSnapshot, ComparableLoan } from "@/lib/bank-rates";
import { cn } from "@/lib/utils";
import { CardRatesDialog } from "./card-rates-dialog";
import { LoanRatesSection } from "./loan-rates-section";

const DATE_TRIGGER =
  "mt-0 mb-0 h-12 rounded-clear-row border-[1.5px] border-transparent bg-clear-tile px-4 font-clear text-[15px] font-bold text-clear-ink focus-visible:border-clear-ink focus-visible:ring-0";
const LABEL = "text-[13px] font-bold text-clear-ink-2";
const QUICK_INSTALMENTS = [1, 3, 6, 12, 24, 36];

/** "2026-12-01" → "1 dic 2026" in the reader's language. */
function useDayLabel() {
  const fmt = new Intl.DateTimeFormat(useLocale(), { day: "numeric", month: "short", year: "numeric" });
  return (day: string) => fmt.format(new Date(`${day}T12:00:00`));
}

/**
 * Plan › Debts › What will it cost me? The operation on the left, the answer in plain
 * words on the right, then what to know about the rates. Nothing here is saved but the
 * card's rates and fees, through their own dialog.
 */
export function CostView({
  cards,
  loans,
  reference,
  bankRates,
  today,
  initialCardId,
  initialKind,
  initialLoanId,
}: {
  cards: CostCard[];
  loans: ComparableLoan[];
  reference: RateReference | null;
  bankRates: BankRatesSnapshot | null;
  /** Today in Colombia, YYYY-MM-DD. */
  today: string;
  initialCardId: number | null;
  initialKind: CostKind;
  initialLoanId: number | null;
}) {
  const t = useTranslations("cardCost");
  const tConcepts = useTranslations("concepts");
  const locale = useLocale();
  const [cardId, setCardId] = useState(initialCardId);
  const [kind, setKind] = useState<CostKind>(initialKind);
  const [amountText, setAmountText] = useState("");
  const [countText, setCountText] = useState("12");
  const [date, setDate] = useState(today);
  const [channel, setChannel] = useState<AdvanceChannel>("app");
  const [ratesOpen, setRatesOpen] = useState(false);

  const card = cards.find((c) => c.id === cardId) ?? null;
  const input = { kind, amount: Math.round(parseMoneyInput(amountText, { allowNegative: false }) ?? 0), instalments: Number(countText), channel };
  const valid = isValidCostInput(input);
  const outcome = card && valid ? cardCost(input, card.costs) : null;
  const result = outcome && !("missingRate" in outcome) ? outcome : null;
  const missingRate = outcome && "missingRate" in outcome ? outcome.missingRate : null;
  const rateCandidates: { rate: number | null | undefined; label: string | undefined }[] = [
    { rate: result?.rate, label: card?.name },
    { rate: card?.costs.rates.deferred, label: card?.name },
    { rate: card?.costs.rates.advance, label: card?.name },
    ...loans.map((loan) => ({ rate: loan.ea, label: loan.name })),
  ];
  const pickedRate = rateCandidates.find((entry) => typeof entry.rate === "number" && Number.isFinite(entry.rate) && entry.rate > 0);
  const activeRateEa = pickedRate?.rate ?? null;
  const rateLabel = pickedRate?.label ?? null;
  const conceptItems = compactConcepts([
    buildEffectiveRateConcept({
      effectiveAnnualPercent: activeRateEa,
      label: rateLabel,
    }),
  ]).map((c) => formatConceptItem(c, (key, values) => tConcepts(key, values), locale, { includeLink: false }));

  return (
    <div className="flex flex-col gap-5 px-4 pt-[calc(var(--sat)+16px)] font-clear text-clear-ink lg:gap-7 lg:px-8 lg:pt-7 lg:pb-12">
      <div className="flex flex-col gap-4 lg:gap-[18px]">
        <div className="flex flex-col gap-1.5">
          <h1 className="m-0 text-[26px] font-extrabold tracking-[-0.03em] lg:text-[40px]">{t("title")}</h1>
          <span className="text-[15px] font-medium text-clear-ink-2 lg:text-base">{t("subtitle")}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <PlanSwitch />
          <Link href="/debts" className={cn(clearButtonVariants({ variant: "ghost" }), "no-underline")}>
            <IconArrowLeft aria-hidden />
            {t("back")}
          </Link>
        </div>
      </div>

      {!card ? (
        loans.length > 0 ? (
          <>
            <LoanRatesSection loans={loans} bankRates={bankRates} today={today} initialLoanId={initialLoanId} />
            <EmptyCard />
          </>
        ) : (
          <div className="grid items-start gap-5 lg:grid-cols-2">
            <EmptyCard />
            <LoanRatesSection loans={loans} bankRates={bankRates} today={today} initialLoanId={initialLoanId} />
          </div>
        )
      ) : (
        <>
          <div className="grid items-start gap-5 lg:grid-cols-2">
            <ClearCard data-tip-anchor="costForm" aria-label={t("form.title")}>
              <Segmented
                label={t("form.kind")}
                surface="tile"
                value={kind}
                onChange={setKind}
                className="w-full max-sm:flex-col max-sm:rounded-clear-tile [&>button]:flex-1 [&>button]:px-2 max-sm:[&>button]:flex-none"
                items={COST_KINDS.map((k) => ({ value: k, label: t(`kinds.${k}`) }))}
              />

              <div data-tip-anchor="costCard" className="flex flex-col gap-1.5">
                <span id="cost-card" className={LABEL}>{t("form.card")}</span>
                <ClearSelect value={card.id} onChange={setCardId} ariaLabelledBy="cost-card" options={cards.map((c) => ({ value: c.id, label: c.name }))} />
                <button
                  type="button"
                  onClick={() => setRatesOpen(true)}
                  className="inline-flex min-h-8 cursor-pointer items-center gap-1.5 self-start text-sm font-bold text-clear-ember-text hover:underline"
                >
                  <IconPencil aria-hidden size={16} stroke={2} />
                  {t("form.editRates")}
                </button>
              </div>

              <ClearField label={t(`form.amount.${kind}`)} htmlFor="cost-amount">
                <MoneyInput id="cost-amount" value={amountText} onChange={setAmountText} allowNegative={false} placeholder="0" />
              </ClearField>

              <ClearField label={t("form.instalments")} htmlFor="cost-instalments" hint={t("form.instalmentsHint", { max: MAX_INSTALMENTS })}>
                <ClearInput
                  id="cost-instalments"
                  inputMode="numeric"
                  autoComplete="off"
                  value={countText}
                  onChange={(e) => {
                    const digits = e.target.value.replace(/\D/g, "").slice(0, 2);
                    setCountText(digits === "" ? "" : String(Math.min(MAX_INSTALMENTS, Math.max(1, Number(digits)))));
                  }}
                  className="font-extrabold tabular-nums"
                />
                <div className="flex flex-wrap gap-1.5">
                  {QUICK_INSTALMENTS.map((n) => (
                    <button
                      key={n}
                      type="button"
                      aria-label={t("form.instalmentsPick", { count: n })}
                      aria-pressed={countText === String(n)}
                      onClick={() => setCountText(String(n))}
                      className={cn(
                        "h-9 min-w-11 cursor-pointer rounded-full px-3 text-[13px] font-bold tabular-nums transition-colors outline-none focus-visible:ring-3 focus-visible:ring-clear-ember/50",
                        countText === String(n) ? "bg-clear-primary text-clear-primary-ink" : "bg-clear-tile text-clear-ink-2 hover:bg-clear-line",
                      )}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              </ClearField>

              {kind === "advance" && (
                <div className="flex flex-col gap-1.5">
                  <span id="cost-channel" className={LABEL}>{t("form.channel")}</span>
                  <ClearSelect value={channel} onChange={setChannel} ariaLabelledBy="cost-channel" options={ADVANCE_CHANNELS.map((c) => ({ value: c, label: t(`channels.${c}`) }))} />
                </div>
              )}

              <div role="group" aria-labelledby="cost-date" className="flex flex-col gap-1.5">
                <span id="cost-date" className={LABEL}>{t("form.date")}</span>
                <DatePicker value={date} onChange={setDate} triggerClassName={DATE_TRIGGER} />
              </div>
            </ClearCard>

            <div className="flex min-w-0 flex-col gap-5">
              <ClearCard hero data-tip-anchor="costResult" aria-live="polite" aria-label={t("result.label")}>
                {result ? (
                  <Answer result={result} card={card} kind={kind} amount={input.amount} instalments={input.instalments} date={date} />
                ) : missingRate ? (
                  <>
                    <p className="m-0 text-[17px] font-bold">{t(`result.missing.${missingRate}`)}</p>
                    <button type="button" onClick={() => setRatesOpen(true)} className={cn(clearButtonVariants({ variant: "ember" }), "self-start")}>
                      {t("result.addRates")}
                    </button>
                  </>
                ) : (
                  <p className="m-0 text-[17px] font-bold">{t("result.start")}</p>
                )}
              </ClearCard>
              <RatesCard card={card} reference={reference} today={today} />
            </div>
          </div>
          <LoanRatesSection loans={loans} bankRates={bankRates} today={today} initialLoanId={initialLoanId} />
        </>
      )}

      {card && <CardRatesDialog card={card} open={ratesOpen} onOpenChange={setRatesOpen} />}
      {conceptItems.length > 0 && <ConceptCard items={conceptItems} />}
      <PageTour id="cardCost" ready={card != null} />
    </div>
  );
}

function EmptyCard() {
  const t = useTranslations("cardCost.empty");
  return (
    <ClearCard className="items-start">
      <IconTile tone="peach"><IconCreditCard stroke={1.9} /></IconTile>
      <ClearCardHeader title={t("title")} subtitle={t("body")} />
      <Link href="/settings?panel=accounts" className={cn(clearButtonVariants(), "no-underline")}>{t("action")}</Link>
    </ClearCard>
  );
}

// ── The answer ────────────────────────────────────────────────────────────────

function Answer({
  result,
  card,
  kind,
  amount,
  instalments,
  date,
}: {
  result: CostResult;
  card: CostCard;
  kind: CostKind;
  amount: number;
  instalments: number;
  date: string;
}) {
  const t = useTranslations("cardCost.result");
  const locale = useLocale();
  const dayLabel = useDayLabel();
  const dates = paymentDates(date, instalments, card.statementDay, card.paymentDueDay);
  const falling = result.firstInstalment > result.lastInstalment && card.costs.method === "constant_capital";
  const more = result.total - result.single.total;
  const extra = result.interest + result.fee;

  const lines = [
    { key: "amount", value: amount },
    { key: "interest", value: result.interest },
    ...(kind === "advance" ? [{ key: "fee", value: result.fee }] : []),
  ] as const;

  return (
    <>
      <div className="flex flex-col gap-2">
        <span className="text-[17px] font-bold">{t(instalments === 1 ? "payOnce" : falling ? "firstInstalment" : "instalment")}</span>
        <Amount value={result.firstInstalment} whole estimated sign="none" splitCents={false} className="text-[40px] leading-none tracking-[-0.035em] lg:text-[48px]" />
        <span className="text-[15px] text-clear-hero-ink-2">
          <MoneyText>
            {instalments === 1
              ? t("onceLine")
              : falling
                ? t("fallingLine", { count: instalments, last: formatEurWhole(result.lastInstalment) })
                : t("fixedLine", { count: instalments })}
          </MoneyText>
        </span>
        <span className="text-[15px] text-clear-hero-ink-2">
          {!dates ? t("noDates") : instalments === 1 ? t("dateOnce", { date: dayLabel(dates.first) }) : t("dates", { first: dayLabel(dates.first), last: dayLabel(dates.last) })}
        </span>
      </div>

      <dl className="m-0 flex flex-col rounded-clear-tile bg-clear-hero-ink/8 px-4 py-1">
        {lines.map((line) => (
          <div key={line.key} className="flex min-h-11 items-center justify-between gap-3 border-b border-clear-hero-ink/12">
            <dt className="text-sm text-clear-hero-ink-2">{t(line.key)}</dt>
            <dd className="m-0">
              {line.key === "fee" && result.feeUnknown ? <span className="text-sm font-bold">{t("feeUnknown")}</span> : <Amount value={line.value} whole sign="none" splitCents={false} className="text-base" />}
            </dd>
          </div>
        ))}
        <div className="flex min-h-13 items-center justify-between gap-3">
          <dt className="text-[15px] font-bold">{t("total")}</dt>
          <dd className="m-0"><Amount value={result.total} whole sign="none" splitCents={false} className="text-xl" /></dd>
        </div>
      </dl>

      <div className="flex flex-col gap-2 text-[15px] leading-normal">
        <p className="m-0 font-bold">
          <MoneyText>{extra === 0 ? t("noExtra") : t("extra", { extra: formatEurWhole(extra), percent: formatRate(result.extraPercent, locale, 1) })}</MoneyText>
        </p>
        {instalments > 1 && (
          <p className="m-0 text-clear-hero-ink-2">
            <MoneyText>
              {more > 0 ? t("compare", { single: formatEurWhole(result.single.total), more: formatEurWhole(more) }) : t("compareSame", { single: formatEurWhole(result.single.total) })}
            </MoneyText>
          </p>
        )}
        {result.singleRateAssumed && <p className="m-0 text-clear-hero-ink-2">{t("singleAssumed")}</p>}
        {result.feeUnknown && <p className="m-0 text-clear-hero-ink-2">{t("feeUnknownNote")}</p>}
        {card.costs.monthlyFee != null && card.costs.monthlyFee > 0 && (
          <p className="m-0 text-clear-hero-ink-2">
            <MoneyText>{t("monthlyFee", { fee: formatEurWhole(card.costs.monthlyFee) })}</MoneyText>
          </p>
        )}
      </div>
    </>
  );
}

// ── Rates, warnings and method ────────────────────────────────────────────────

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <div role="note" className="flex items-start gap-3 rounded-clear-tile bg-clear-butter px-4 py-3.5 text-clear-butter-ink">
      <IconAlertTriangle aria-hidden size={18} stroke={2} className="mt-0.5 shrink-0" />
      <span className="text-[13px] leading-[1.5] font-semibold">{children}</span>
    </div>
  );
}

function RatesCard({ card, reference, today }: { card: CostCard; reference: RateReference | null; today: string }) {
  const t = useTranslations("cardCost.about");
  const tRates = useTranslations("cardCost.rates");
  const locale = useLocale();
  const dayLabel = useDayLabel();
  const { rates, method } = card.costs;
  const known = CARD_RATES.filter((key) => rates[key] != null);
  const above = known.filter((key) => exceedsUsury(rates[key], reference));
  const percent = (rate: number) => formatRate(rate, locale, 2);

  return (
    <ClearCard>
      <ClearCardHeader title={t("title")} subtitle={card.updatedOn ? t("savedOn", { date: dayLabel(card.updatedOn) }) : undefined} />

      {reference && above.length > 0 && (
        <Notice>
          {t("aboveUsury", {
            rates: new Intl.ListFormat(locale).format(above.map((key) => `${tRates(`fields.${key}`)} (${percent(rates[key]!)}%)`)),
            usury: percent(reference.usury),
          })}
        </Notice>
      )}
      {reference && isReferenceStale(reference, today) && <Notice>{t("stale", { date: dayLabel(reference.validFrom) })}</Notice>}

      {known.length > 0 && (
        <dl className="m-0 flex flex-col">
          {known.map((key) => (
            <div key={key} className="flex min-h-11 items-center justify-between gap-3 border-b border-clear-ground py-1.5 last:border-b-0">
              <dt className="text-sm text-clear-ink-2">{tRates(`fields.${key}`)}</dt>
              <dd className="m-0 text-right text-sm font-bold tabular-nums">{t("rateValue", { ea: percent(rates[key]!), monthly: percent(eaToMonthly(rates[key]!)) })}</dd>
            </div>
          ))}
        </dl>
      )}

      <p className="m-0 text-sm leading-normal text-clear-ink-2">
        {reference
          ? t("reference", { usury: percent(reference.usury), tibc: percent(reference.tibc), from: dayLabel(reference.validFrom), to: dayLabel(reference.validTo) })
          : t("noReference")}
      </p>

      <div className="flex items-start gap-3 rounded-clear-tile bg-clear-tile px-4 py-3.5">
        <IconInfoCircle aria-hidden size={18} stroke={2} className="mt-0.5 shrink-0 text-clear-muted" />
        <div className="flex flex-col gap-1.5 text-[13px] leading-[1.5] text-clear-ink-2">
          <span className="font-bold text-clear-ink">{t("estimateTitle")}</span>
          <span>{t(`method.${method}`)}</span>
          <span>{t("notIncluded")}</span>
        </div>
      </div>
    </ClearCard>
  );
}
