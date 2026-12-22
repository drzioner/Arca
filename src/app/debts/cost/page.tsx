import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { getDefaultCurrency } from "@/lib/app-settings";
import { COST_KINDS } from "@/lib/card-cost";
import { loadCostCards } from "@/lib/card-costs-store";
import { bogotaToday, getRateReference } from "@/lib/rate-reference-store";
import { CostView } from "./cost-view";

/** What an operation on a credit card costs. Colombian pesos only: the rates, the fees and
 *  the usury rate it checks against are Colombia's. ?card=<id>&kind=… preselects. */
export default async function CardCostPage({ searchParams }: { searchParams: Promise<{ card?: string; kind?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if ((await getDefaultCurrency()) !== "COP") redirect("/debts");

  const [cards, reference, sp] = await Promise.all([loadCostCards(), getRateReference(), searchParams]);
  return (
    <CostView
      cards={cards}
      reference={reference}
      today={bogotaToday()}
      initialCardId={cards.find((c) => String(c.id) === sp.card)?.id ?? cards[0]?.id ?? null}
      initialKind={COST_KINDS.find((k) => k === sp.kind) ?? "purchase"}
    />
  );
}
