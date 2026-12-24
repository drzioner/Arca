// Pure matching of an uploaded original to the saved payslip it belongs to. Kept apart
// from payslip-store.ts so the client attachment dialog can use it without importing
// the database module.
import type { PayslipDocumentType } from "@/lib/payslip-parser";

export interface AttachablePayslip {
  id: number;
  mine: boolean;
  periodFrom: string | null;
  periodTo: string | null;
  documentType: PayslipDocumentType;
  files: readonly unknown[];
}

/**
 * The saved payslip a parsed upload attaches to: the owner's own payslip without a
 * file for the same printed period AND document type (a salary never attaches to the
 * prima of that period). Works on every year the caller loaded, not only the current
 * one. Only the owner may attach: another member's row is never matched, even though
 * the whole household sees it.
 */
export function findAttachablePayslip<T extends AttachablePayslip>(
  rows: readonly T[],
  period: { periodFrom: string | null; periodTo: string | null },
  documentType: PayslipDocumentType,
): T | null {
  return (
    rows.find(
      (row) =>
        row.mine &&
        row.files.length === 0 &&
        row.documentType === documentType &&
        (row.periodFrom ?? null) === (period.periodFrom ?? null) &&
        (row.periodTo ?? null) === (period.periodTo ?? null),
    ) ?? null
  );
}
