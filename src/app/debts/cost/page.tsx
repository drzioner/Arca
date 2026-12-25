import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { getDefaultCurrency } from "@/lib/app-settings";
import { toComparableLoan, type ComparableLoan } from "@/lib/bank-rates";
import { COST_KINDS } from "@/lib/card-cost";
import { loadCostCards } from "@/lib/card-costs-store";
import { bogotaToday, getBankRates, getRateReference } from "@/lib/rate-reference-store";
import { loadDebtsData } from "../load-debts";
import { CostView } from "./cost-view";

/** What an operation on a credit card costs, and how a loan's E.A. compares with observed
 *  bank rates. Colombian pesos only: the rates, fees, usury limit and bank averages are
 *  Colombia's. ?card=<id>&kind=…&debt=<id> preselect. */
export default async function CardCostPage({ searchParams }: { searchParams: Promise<{ card?: string; kind?: string; debt?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if ((await getDefaultCurrency()) !== "COP") redirect("/debts");

  const [cards, debtsData, reference, bankRates, sp] = await Promise.all([
    loadCostCards(),
    loadDebtsData(),
    getRateReference(),
    getBankRates(),
    searchParams,
  ]);
  const loans = debtsData.computed.map(toComparableLoan).filter((loan): loan is ComparableLoan => loan != null);

  return (
    <CostView
      cards={cards}
      loans={loans}
      reference={reference}
      bankRates={bankRates}
      today={bogotaToday()}
      initialCardId={cards.find((c) => String(c.id) === sp.card)?.id ?? cards[0]?.id ?? null}
      initialKind={COST_KINDS.find((k) => k === sp.kind) ?? "purchase"}
      initialLoanId={loans.find((l) => String(l.id) === sp.debt)?.id ?? loans[0]?.id ?? null}
    />
  );
}
