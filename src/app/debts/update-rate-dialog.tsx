"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { ClearDialogFooter, ClearDialogHeader } from "@/components/clear/dialog-chrome";
import { clearButtonVariants } from "@/components/clear/button-variants";
import type { Debt } from "@/db/schema";
import { RateField } from "./rate-field";
import { updateDebtRateAction } from "./actions";

/**
 * The new rate of a debt whose rate moves, from this month on: one field, opened from the
 * debt's detail sheet. The months before keep the rate they had.
 */
export function UpdateRateDialog({ debt, open, onOpenChange }: { debt: Debt; open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useTranslations("debtForm.updateRate");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent hideHeaderRow title={t("title")} className="gap-5 pt-7 font-clear text-clear-ink" sheetClassName="lg:w-[520px]">
        <UpdateRateBody debt={debt} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function UpdateRateBody({ debt, onClose }: { debt: Debt; onClose: () => void }) {
  const t = useTranslations("debtForm.updateRate");
  const tForm = useTranslations("debtForm");
  const [rate, setRate] = useState(debt.interestRate);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function save() {
    setBusy(true);
    setFailed(false);
    const res = await updateDebtRateAction(debt.id, rate).catch(() => ({ error: "failed" }));
    setBusy(false);
    if (res.error) setFailed(true);
    else onClose();
  }

  return (
    <>
      <ClearDialogHeader title={t("title")} subtitle={debt.name} onClose={onClose} closeLabel={tForm("close")} />
      <RateField id="debt-new-rate" initial={debt.interestRate} value={rate} onChange={setRate} />
      <p className="m-0 text-[13px] leading-[1.45] text-clear-muted">{t("hint")}</p>
      {failed && (
        <span role="alert" className="text-[13px] font-semibold text-clear-negative">
          {t("error")}
        </span>
      )}
      <ClearDialogFooter>
        <button type="button" onClick={onClose} className={clearButtonVariants({ variant: "secondary" })}>
          {tForm("cancel")}
        </button>
        <button type="button" onClick={save} disabled={busy} className={clearButtonVariants()}>
          {busy ? tForm("saving") : t("save")}
        </button>
      </ClearDialogFooter>
    </>
  );
}
