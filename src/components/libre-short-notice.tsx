import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { MoneyText } from "@/components/clear/money";
import { todayStr } from "@/lib/date-range";
import { formatEur, shortDate } from "@/lib/format";
import { getFreeMoneyState } from "@/lib/free-money";
import { libreNow } from "@/lib/libre-now";

/** While Home's Libre is short, says so on a screen whose own figures look like spare
 *  money, so the two are never read as a contradiction. Nothing otherwise. */
export async function LibreShortNotice({ className = "" }: { className?: string }) {
  const libre = libreNow(await getFreeMoneyState(), todayStr());
  if (libre?.status !== "short") return null;
  const t = await getTranslations("libreNotice");
  return (
    <p role="status" className={`m-0 rounded-clear-tile bg-clear-butter px-3.5 py-3 text-sm leading-snug font-medium text-clear-butter-ink ${className}`}>
      <MoneyText>{t("short", { amount: formatEur(libre.amount), date: shortDate(libre.until, await getLocale()) })}</MoneyText>{" "}
      <Link href="/" className="font-bold underline">{t("home")}</Link>
    </p>
  );
}
