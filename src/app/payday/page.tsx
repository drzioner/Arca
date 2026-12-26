import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { IconArrowLeft, IconBuildingBank, IconCalendarRepeat } from "@tabler/icons-react";
import { getCurrentUser } from "@/lib/auth";
import { getDefaultCurrency, getFinancialMonthConfig } from "@/lib/app-settings";
import { setCurrentCurrency } from "@/lib/format";
import { loadPaydayAssistantData } from "@/lib/payday-plan";
import { ClearCard } from "@/components/clear/card";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { cn } from "@/lib/utils";
import { PaydayAssistant } from "./payday-assistant";

export const dynamic = "force-dynamic";

export default async function PaydayPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const [financialMonth, defaultCurrency] = await Promise.all([
    getFinancialMonthConfig(),
    getDefaultCurrency(),
  ]);
  setCurrentCurrency(defaultCurrency);

  const data = await loadPaydayAssistantData(financialMonth);

  if (!data.ready) {
    const t = await getTranslations("payday.setup");
    return (
      <div className="flex flex-col gap-5 px-4 pt-[calc(var(--sat)+16px)] pb-28 font-clear text-clear-ink lg:gap-7 lg:px-8 lg:pt-7 lg:pb-12">
        <div className="flex flex-col gap-1.5">
          <Link
            href="/"
            className="inline-flex w-fit items-center gap-1.5 text-sm font-bold text-clear-ink-2 no-underline hover:text-clear-ink"
          >
            <IconArrowLeft size={16} stroke={2.2} aria-hidden />
            {t("backHome")}
          </Link>
          <h1 className="m-0 text-[26px] font-extrabold tracking-[-0.03em] lg:text-[40px]">{t("title")}</h1>
          <p className="m-0 text-base text-clear-ink-2">{t("subtitle")}</p>
        </div>

        <ClearCard className="gap-5 p-6">
          <div className="flex flex-col gap-2">
            <h2 className="m-0 text-[18px] font-bold">
              {data.reason === "noStartingBalance" ? t("noBalanceTitle") : t("noSalaryTitle")}
            </h2>
            <p className="m-0 text-[15px] text-clear-ink-2">
              {data.reason === "noStartingBalance" ? t("noBalanceBody") : t("noSalaryBody")}
            </p>
          </div>

          <ol className="m-0 flex list-none flex-col gap-3 p-0">
            <li className="flex flex-wrap items-center justify-between gap-3 rounded-clear-tile bg-clear-tile p-4">
              <div className="flex min-w-0 items-start gap-3">
                <span aria-hidden className="inline-flex size-10 shrink-0 items-center justify-center rounded-clear-icon bg-clear-card text-clear-ink">
                  <IconBuildingBank size={20} stroke={2} />
                </span>
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-[15px] font-bold">{t("stepAccountsTitle")}</span>
                  <span className="text-sm text-clear-ink-2">{t("stepAccountsBody")}</span>
                </div>
              </div>
              <Link
                href="/settings?panel=accounts"
                className={cn(clearButtonVariants({ variant: data.hasStartingBalance ? "secondary" : "primary", size: "sm" }))}
              >
                {t("openAccounts")}
              </Link>
            </li>

            <li className="flex flex-wrap items-center justify-between gap-3 rounded-clear-tile bg-clear-tile p-4">
              <div className="flex min-w-0 items-start gap-3">
                <span aria-hidden className="inline-flex size-10 shrink-0 items-center justify-center rounded-clear-icon bg-clear-card text-clear-ink">
                  <IconCalendarRepeat size={20} stroke={2} />
                </span>
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-[15px] font-bold">{t("stepSalaryTitle")}</span>
                  <span className="text-sm text-clear-ink-2">{t("stepSalaryBody")}</span>
                </div>
              </div>
              <Link
                href="/settings?panel=recurring"
                className={cn(clearButtonVariants({ variant: data.hasStartingBalance ? "primary" : "secondary", size: "sm" }))}
              >
                {t("openRecurring")}
              </Link>
            </li>
          </ol>
        </ClearCard>
      </div>
    );
  }

  return <PaydayAssistant data={data} />;
}
