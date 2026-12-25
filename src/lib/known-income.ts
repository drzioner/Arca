// Money in the bank itself explains, and the category it goes to when no rule of the
// household says one: a payroll or a pension, and the interest a savings account earns.
// Shared by the alerts, the statements and the one-time reading of stored rows.

import { isSalaryText, isSavingsInterestText, type Household, type OwnMoneyLeg } from "@/lib/own-money";

export type IncomeCategory = { id: number; name: string; group: string; isGroup: boolean | number; configKey: string | null };

const fold = (value: string) => value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

/** The household's interest income category, else Other Income: it still is income. */
export function interestIncomeCategoryId(rows: IncomeCategory[]): number | null {
  const match =
    rows.find((row) => !row.isGroup && row.group === "income" && /interes|interest|rendimiento/.test(fold(row.name))) ??
    rows.find((row) => !row.isGroup && row.configKey === "Other Income");
  return match?.id ?? null;
}

/** Null when the text explains nothing, or the household has no category for it. */
export function knownIncomeCategoryId(leg: OwnMoneyLeg, household: Household, rows: IncomeCategory[]): number | null {
  // The Salary default, renamed or not.
  if (isSalaryText(leg)) return rows.find((c) => c.configKey === "Salary" && !c.isGroup)?.id ?? null;
  return isSavingsInterestText(leg, household) ? interestIncomeCategoryId(rows) : null;
}
