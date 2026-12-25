// Pure copy formatter for contextual money-concept explainers.
// Shared by Server Components (getTranslations("concepts")) and Client Components
// (useTranslations("concepts")) so every screen speaks with the same plain wording,
// currency formatting and links.

import { formatRate } from "@/lib/debt-rate";
import { formatEur, formatEurWhole } from "@/lib/format";
import type { ConceptId, MoneyConcept } from "@/lib/money-concepts";

export interface ConceptCardItem {
  id: ConceptId;
  title: string;
  body: string;
  detail?: string;
  href?: string;
  linkLabel?: string;
}

type Translate = (key: string, values?: Record<string, string | number>) => string;

function formatMonths(value: number, locale: string): string {
  const rounded = Math.round(value * 10) / 10;
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: rounded % 1 === 0 ? 0 : 1,
    maximumFractionDigits: 1,
  }).format(rounded);
}

function formatDay(date: string | null, locale: string): string {
  if (!date) return "";
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).format(
    new Date(`${date}T12:00:00`),
  );
}

export function formatConceptItem(
  concept: MoneyConcept,
  t: Translate,
  locale: string,
  options: { includeLink?: boolean; linkHref?: string } = {},
): ConceptCardItem {
  const includeLink = options.includeLink !== false;
  switch (concept.id) {
    case "learnEmergencyCushion": {
      const months = formatMonths(concept.monthsCovered, locale);
      const basisKey = concept.basis === "essential" ? "essential" : "all";
      const body = concept.gapAmount > 0
        ? t(`emergencyCushion.body.${basisKey}`, {
            savings: formatEurWhole(concept.liquidSavings),
            monthly: formatEurWhole(concept.monthlySpending),
            months,
            target: concept.targetMonths,
            gap: formatEurWhole(concept.gapAmount),
          })
        : t(`emergencyCushion.reached.${basisKey}`, {
            savings: formatEurWhole(concept.liquidSavings),
            monthly: formatEurWhole(concept.monthlySpending),
            months,
            target: concept.targetMonths,
          });
      return {
        id: concept.id,
        title: t("emergencyCushion.title"),
        body,
        detail: concept.basis === "essential"
          ? t("emergencyCushion.whyEssential")
          : t("emergencyCushion.whyAll"),
        href: includeLink ? (options.linkHref ?? "/goals") : undefined,
        linkLabel: includeLink ? t("emergencyCushion.link") : undefined,
      };
    }

    case "learnDebtCost": {
      const name = concept.debtName || t("debtCost.fallbackName");
      const body = concept.coversInterest
        ? t("debtCost.body", {
            name,
            payment: formatEur(concept.payment),
            interest: formatEur(concept.monthlyInterest),
            principal: formatEur(concept.principalPart),
            pct: concept.interestSharePct,
          })
        : t("debtCost.bodyShort", {
            name,
            payment: formatEur(concept.payment),
            interest: formatEur(concept.monthlyInterest),
          });
      const detail = concept.smallExtra != null && concept.interestSaved != null
        ? concept.monthsSaved != null && concept.monthsSaved > 0
          ? t("debtCost.extraWithMonths", {
              extra: formatEurWhole(concept.smallExtra),
              months: concept.monthsSaved,
              interest: formatEurWhole(concept.interestSaved),
            })
          : t("debtCost.extraInterestOnly", {
              extra: formatEurWhole(concept.smallExtra),
              interest: formatEurWhole(concept.interestSaved),
            })
        : t("debtCost.why");
      return {
        id: concept.id,
        title: t("debtCost.title"),
        body,
        detail,
        href: includeLink ? options.linkHref : undefined,
        linkLabel: includeLink && options.linkHref ? t("debtCost.link") : undefined,
      };
    }

    case "learnEffectiveRate": {
      const ea = formatRate(concept.effectiveAnnualPct, locale, 2);
      const monthly = formatRate(concept.monthlyPct, locale, 2);
      const simple = formatRate(concept.simpleAnnualPct, locale, 2);
      const diff = formatRate(concept.compoundingDiffPct, locale, 2);
      const body = concept.label
        ? t("effectiveRate.bodyLabeled", { label: concept.label, ea, monthly, simple, diff })
        : t("effectiveRate.body", { ea, monthly, simple, diff });
      return {
        id: concept.id,
        title: t("effectiveRate.title"),
        body,
        detail: t("effectiveRate.why"),
        href: includeLink ? options.linkHref : undefined,
        linkLabel: includeLink && options.linkHref ? t("effectiveRate.link") : undefined,
      };
    }

    case "learnFixedCommitments": {
      const body = concept.leftForVariable >= 0
        ? t("fixedCommitments.body", {
            fixed: formatEurWhole(concept.fixedMonthly),
            income: formatEurWhole(concept.income),
            pct: concept.sharePct,
            left: formatEurWhole(concept.leftForVariable),
          })
        : t("fixedCommitments.bodyOver", {
            fixed: formatEurWhole(concept.fixedMonthly),
            income: formatEurWhole(concept.income),
            pct: concept.sharePct,
          });
      return {
        id: concept.id,
        title: t("fixedCommitments.title"),
        body,
        detail: t(`fixedCommitments.status.${concept.status}`),
        href: includeLink ? (options.linkHref ?? "/settings?panel=recurring") : undefined,
        linkLabel: includeLink ? t("fixedCommitments.link") : undefined,
      };
    }

    case "learnBudgetPacing": {
      const body = concept.overCommitted
        ? t("budgetPacing.bodyCommittedOver", {
            committedPct: concept.committedPct,
            committed: formatEurWhole(concept.committedAmount),
            over: formatEurWhole(concept.overAmount),
          })
        : concept.isOver
          ? t("budgetPacing.bodyOver", {
              spentPct: concept.spentPct,
              elapsedPct: concept.elapsedPct,
              ahead: formatEurWhole(concept.aheadAmount),
            })
          : t("budgetPacing.bodyFast", {
              spentPct: concept.spentPct,
              elapsedPct: concept.elapsedPct,
              ahead: formatEurWhole(concept.aheadAmount),
              perDay: formatEurWhole(concept.perDay),
              days: concept.daysLeft,
            });
      return {
        id: concept.id,
        title: t("budgetPacing.title"),
        body,
        detail: t("budgetPacing.why"),
        href: includeLink ? options.linkHref : undefined,
        linkLabel: includeLink && options.linkHref ? t("budgetPacing.link") : undefined,
      };
    }

    case "learnCardFullVsMin": {
      const name = concept.cardName || t("cardFullVsMin.fallbackName");
      const due = concept.payByDate ? formatDay(concept.payByDate, locale) : "";
      const body = due
        ? t("cardFullVsMin.bodyWithDate", {
            name,
            total: formatEur(concept.totalPayment),
            minimum: formatEur(concept.minimumPayment),
            carried: formatEur(concept.carriedBalance),
            date: due,
          })
        : t("cardFullVsMin.body", {
            name,
            total: formatEur(concept.totalPayment),
            minimum: formatEur(concept.minimumPayment),
            carried: formatEur(concept.carriedBalance),
          });
      const detail = concept.monthlyInterestEstimate != null && concept.effectiveAnnualPct != null
        ? t("cardFullVsMin.interestWithRate", {
            interest: formatEur(concept.monthlyInterestEstimate),
            ea: formatRate(concept.effectiveAnnualPct, locale, 2),
          })
        : t("cardFullVsMin.interestGeneric");
      return {
        id: concept.id,
        title: t("cardFullVsMin.title"),
        body,
        detail,
        href: includeLink ? options.linkHref : undefined,
        linkLabel: includeLink && options.linkHref ? t("cardFullVsMin.link") : undefined,
      };
    }

    case "learnPayYourselfFirst": {
      const whenKey = concept.timing === "after"
        ? concept.days === 0 ? "today" : "after"
        : concept.days === 0 ? "today" : "before";
      const body = concept.plannedMonthlySaving != null
        ? t(`payYourselfFirst.bodyWithGoal.${whenKey}`, {
            days: concept.days,
            income: formatEurWhole(concept.income),
            goal: formatEurWhole(concept.plannedMonthlySaving),
          })
        : t(`payYourselfFirst.body.${whenKey}`, {
            days: concept.days,
            income: formatEurWhole(concept.income),
            tenPct: formatEurWhole(concept.suggestedTenPct),
          });
      return {
        id: concept.id,
        title: t("payYourselfFirst.title"),
        body,
        detail: concept.savedThisPeriod > 0
          ? t("payYourselfFirst.alreadySaved", { saved: formatEurWhole(concept.savedThisPeriod) })
          : t("payYourselfFirst.why"),
        href: includeLink ? (options.linkHref ?? "/goals") : undefined,
        linkLabel: includeLink ? t("payYourselfFirst.link") : undefined,
      };
    }
  }
}
