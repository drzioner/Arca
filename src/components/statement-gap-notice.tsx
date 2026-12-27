import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { getStatementGaps } from "@/lib/statement-gaps";

/** Says which accounts are missing whole months, and where to add them. */
export async function StatementGapNotice({ className = "" }: { className?: string }) {
  const gaps = await getStatementGaps();
  if (gaps.length === 0) return null;
  const t = await getTranslations("statementGaps");
  const locale = await getLocale();
  const month = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" });
  const list = new Intl.ListFormat(locale);
  return (
    <p role="status" className={`m-0 rounded-clear-tile bg-clear-butter px-3.5 py-3 text-sm leading-snug font-medium text-clear-butter-ink ${className}`}>
      {gaps.map((g) => t("missing", { account: g.account, months: list.format(g.months.map((m) => month.format(new Date(`${m}-15T12:00:00`)))) })).join(" ")}{" "}
      {t("effect")}{" "}
      <Link href="/settings?panel=import" className="font-bold underline">{t("import")}</Link>
    </p>
  );
}
