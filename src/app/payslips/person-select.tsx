"use client";

import { useId } from "react";
import { useTranslations } from "next-intl";
import type { PayslipPerson } from "@/lib/payslip-store";

export const HOUSEHOLD_KEY = "household";

/** Person selector of "Mi nómina": one member or the explicit household sum. */
export function PayslipPersonSelect({
  members,
  value,
  onChange,
}: {
  members: PayslipPerson[];
  value: string;
  onChange: (value: string) => void;
}) {
  const t = useTranslations("payroll.people");
  const id = useId();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label htmlFor={id} className="text-[13px] font-bold text-clear-ink-2">
        {t("label")}
      </label>
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-10 min-w-[170px] max-w-full rounded-full border border-transparent bg-clear-card px-4 font-clear text-sm font-bold text-clear-ink outline-none focus:border-clear-ink"
      >
        {members.map((member) => (
          <option key={member.id} value={String(member.id)}>
            {member.name}
          </option>
        ))}
        <option value={HOUSEHOLD_KEY}>{t("household")}</option>
      </select>
    </div>
  );
}
