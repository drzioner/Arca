import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { IconCheck, IconChevronRight, IconClock, IconCoin } from "@tabler/icons-react";
import { ClearCard } from "@/components/clear/card";
import { ClearChip } from "@/components/clear/chip";
import { MoneyText } from "@/components/clear/money";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { formatEurWhole } from "@/lib/format";
import type { FreePlanState } from "@/lib/payday-plan-store";
import { classifyPlanProgress } from "@/lib/payday-plan-calc";
import { cn } from "@/lib/utils";

/**
 * Compact Home card for the Payday assistant:
 * - When a new cycle's salary has arrived and there is no confirmed plan yet, invites
 *   the couple to split the cycle in one screen (/payday).
 * - When a plan is confirmed for the current cycle, shows a compact progress summary
 *   (done / pending) with a link to view or edit it.
 */
export async function PaydayCard({
  until,
  salaryArrived,
  plan,
  className,
}: {
  until: string;
  salaryArrived: boolean;
  plan: FreePlanState | null;
  className?: string;
}) {
  const t = await getTranslations("home.payday");

  if (!plan) {
    if (!salaryArrived) return null;
    return (
      <ClearCard className={cn("flex-row flex-wrap items-center justify-between gap-4 bg-clear-mint/60", className)}>
        <div className="flex min-w-0 flex-[1_1_16rem] items-start gap-3">
          <span aria-hidden className="inline-flex size-11 shrink-0 items-center justify-center rounded-clear-icon bg-clear-mint text-clear-mint-ink">
            <IconCoin size={22} stroke={2} />
          </span>
          <div className="flex min-w-0 flex-col gap-0.5">
            <h2 className="m-0 text-[16px] font-bold text-clear-ink">{t("promptTitle")}</h2>
            <p className="m-0 text-sm text-clear-ink-2">{t("promptBody", { date: until })}</p>
          </div>
        </div>
        <Link href="/payday" className={cn(clearButtonVariants({ size: "md" }), "shrink-0")}>
          {t("promptAction")}
          <IconChevronRight size={16} stroke={2.4} aria-hidden />
        </Link>
      </ClearCard>
    );
  }

  const progress = classifyPlanProgress({
    cushionAmount: plan.cushionAmount,
    cushionStatus: plan.cushionStatus,
    extraDebtAmount: plan.extraDebtAmount,
    extraDebtStatus: plan.extraDebtStatus,
  });

  const rows: { key: string; label: string; amount: number; done: number; status: "none" | "pending" | "partial" | "done"; unrecorded?: boolean }[] = [];
  if (plan.cushionAmount > 0) {
    rows.push({
      key: "cushion",
      label: plan.cushionGoalName ? t("cushionNamed", { name: plan.cushionGoalName }) : t("cushion"),
      amount: plan.cushionAmount,
      done: plan.cushionDone,
      status: plan.cushionStatus,
    });
  }
  if (plan.extraDebtAmount > 0) {
    rows.push({
      key: "debt",
      label: plan.extraDebtName ? t("debtNamed", { name: plan.extraDebtName }) : t("debt"),
      amount: plan.extraDebtAmount,
      done: plan.extraDebtDone,
      status: plan.extraDebtStatus,
      unrecorded: plan.extraDebtUnrecorded,
    });
  }

  const allDone = progress.totalCount > 0 && progress.doneCount === progress.totalCount;

  return (
    <ClearCard className={cn("gap-3", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <h2 className="m-0 text-[16px] font-bold">{t("summaryTitle")}</h2>
          {progress.totalCount > 0 && (
            <ClearChip tone={allDone ? "mint" : "butter"}>
              {allDone
                ? t("allDone")
                : t("progress", { done: progress.doneCount, total: progress.totalCount })}
            </ClearChip>
          )}
        </div>
        <Link
          href="/payday"
          className="inline-flex items-center gap-1 rounded-full text-sm font-bold text-clear-ink-2 no-underline hover:text-clear-ink"
        >
          {t("viewPlan")}
          <IconChevronRight size={16} stroke={2.2} aria-hidden />
        </Link>
      </div>

      {rows.length > 0 ? (
        <div className="flex flex-wrap gap-2.5">
          {rows.map((r) => {
            const done = r.status === "done";
            return (
              <div
                key={r.key}
                className="flex min-w-[200px] flex-1 items-center justify-between gap-3 rounded-clear-tile bg-clear-tile px-3.5 py-2.5"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    aria-hidden
                    className={cn(
                      "inline-flex size-6 shrink-0 items-center justify-center rounded-full",
                      done ? "bg-clear-mint text-clear-mint-ink" : "bg-clear-card text-clear-ink-2",
                    )}
                  >
                    {done ? <IconCheck size={14} stroke={3} /> : <IconClock size={14} stroke={2.2} />}
                  </span>
                  <span className="truncate text-sm font-bold">{r.label}</span>
                </div>
                <div className="flex shrink-0 items-center gap-2 text-right">
                  <span className="text-sm font-extrabold tabular-nums">
                    <MoneyText>{formatEurWhole(r.amount)}</MoneyText>
                  </span>
                  <span className={cn("text-xs font-semibold", done ? "text-clear-positive" : "text-clear-ink-2")}>
                    {done
                      ? t("done")
                      : r.unrecorded
                        ? t("unrecorded")
                        : r.status === "partial"
                          ? t("partial")
                          : t("pending")}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="m-0 text-sm text-clear-ink-2">{t("noExtraAllocations", { date: until })}</p>
      )}
    </ClearCard>
  );
}
