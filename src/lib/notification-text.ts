import { createTranslator } from "next-intl";
import en from "../../messages/en.json";
import nl from "../../messages/nl.json";
import es from "../../messages/es.json";
import { defaultLocale, intlLocale, locales, type Locale } from "@/i18n/config";
import { approx } from "@/lib/amount-mode";
import { formatSignedEur, getCurrentCurrency } from "@/lib/format";
import { scaledAmount } from "@/lib/money-scale";
import type { NoticeParams } from "@/lib/notification-rules";

// Renders a stored notice (translation keys + params) in one language: for the
// /notifications page in the reader's language, and for a push in the language of the
// device it goes to. `amount` and `threshold` render as money (the currency set for this
// process, see setCurrentCurrency), `date` as a short date; other params as they are.

const MESSAGES = { en, nl, es } as const;

export function parseParams(value: string | null | undefined): NoticeParams {
  if (!value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as NoticeParams) : {};
  } catch {
    return {};
  }
}

function formatParams(params: NoticeParams, locale: Locale): NoticeParams {
  const out: NoticeParams = { ...params };
  // Money params: the forecast's amount/threshold, budget figures, and anomaly reference amounts.
  for (const key of ["amount", "threshold", "limit", "spent", "left", "over", "referenceAmount"]) {
    if (typeof out[key] === "number") out[key] = formatSignedEur(out[key] as number);
  }
  for (const key of ["date", "previousDate"]) {
    if (typeof out[key] === "string" && /^\d{4}-\d{2}-\d{2}$/.test(out[key] as string)) {
      out[key] = new Intl.DateTimeFormat(intlLocale(locale), { day: "numeric", month: "short" }).format(new Date(`${out[key]}T12:00:00`));
    }
  }
  return out;
}

export function renderNotice(notice: { title: string; body: string; params: string | null }, localeIn: string): { title: string; body: string } {
  const locale = locales.includes(localeIn as Locale) ? (localeIn as Locale) : defaultLocale;
  const t = createTranslator({ locale, messages: MESSAGES[locale] as Record<string, unknown> });
  const stored = parseParams(notice.params);
  const params = formatParams(stored, locale);
  // Notices stored before the forecast threshold was scaled to the currency carry the
  // old €500 default; show today's scaled line for them too.
  if (stored.threshold === 500) {
    const scaled = scaledAmount(500, getCurrentCurrency());
    if (scaled !== 500) params.threshold = formatSignedEur(scaled);
  }
  if (stored.estimated) params.amount = t("notifications.estimated" as never, { amount: approx(String(params.amount), true) } as never);
  // Notices stored before the payday notice told "Libre" apart have no state.
  params.state ??= "budget";
  const say = (key: string) => {
    try {
      return (t as unknown as (key: string, values: NoticeParams) => string)(key, params);
    } catch {
      // A key removed in a later version: show nothing rather than break the page.
      return "";
    }
  };
  return { title: say(notice.title), body: say(notice.body) };
}
