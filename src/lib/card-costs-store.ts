import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { banks, cardCosts } from "@/db/schema";
import { EMPTY_CARD_COSTS, type AdvanceFees, type CardCosts } from "@/lib/card-cost";

/** A credit card account with what it costs. */
export interface CostCard {
  id: number;
  name: string;
  statementDay: number | null;
  paymentDueDay: number | null;
  costs: CardCosts;
  /** YYYY-MM-DD its rates and fees were last saved; null when never. */
  updatedOn: string | null;
}

type Row = typeof cardCosts.$inferSelect;

function toCosts(row: Row): CardCosts {
  return {
    rates: { single: row.rateSingle, deferred: row.rateDeferred, advance: row.rateAdvance, transfer: row.rateTransfer, late: row.rateLate },
    advanceFees: row.advanceFees ? (JSON.parse(row.advanceFees) as AdvanceFees) : {},
    monthlyFee: row.monthlyFee,
    method: row.method,
  };
}

export async function loadCostCards(): Promise<CostCard[]> {
  const rows = await db
    .select({ bank: banks, costs: cardCosts })
    .from(banks)
    .leftJoin(cardCosts, eq(cardCosts.bankId, banks.id))
    .where(eq(banks.cardType, "creditcard"))
    .orderBy(asc(banks.displayName), asc(banks.id));
  return rows.map(({ bank, costs }) => ({
    id: bank.id,
    name: bank.displayName || bank.accountNumber || `#${bank.id}`,
    statementDay: bank.statementDay,
    paymentDueDay: bank.paymentDueDay,
    costs: costs ? toCosts(costs) : EMPTY_CARD_COSTS,
    updatedOn: costs?.updatedOn ?? null,
  }));
}

/** Saves a card's rates and fees; false when the account isn't a credit card. */
export async function saveCardCosts(bankId: number, costs: CardCosts, today: string): Promise<boolean> {
  const [bank] = await db.select({ cardType: banks.cardType }).from(banks).where(eq(banks.id, bankId)).limit(1);
  if (bank?.cardType !== "creditcard") return false;
  const values = {
    rateSingle: costs.rates.single,
    rateDeferred: costs.rates.deferred,
    rateAdvance: costs.rates.advance,
    rateTransfer: costs.rates.transfer,
    rateLate: costs.rates.late,
    advanceFees: JSON.stringify(costs.advanceFees),
    monthlyFee: costs.monthlyFee,
    method: costs.method,
    updatedOn: today,
  };
  await db.insert(cardCosts).values({ bankId, ...values }).onConflictDoUpdate({ target: cardCosts.bankId, set: values });
  return true;
}
