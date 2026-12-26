import type Database from "better-sqlite3";
import { OWN_MONEY_TRANSFER_TYPE, type Household, type OwnMoneyKind } from "@/lib/own-money";
import { HOUSEHOLD_JSON } from "@/lib/own-money-sql";

/** The household's accounts as own-money.ts reads them. Synchronous, so the boot migrations can use it. */
export function loadHousehold(sqlite: Database.Database): Household {
  const { json } = sqlite.prepare(`SELECT ${HOUSEHOLD_JSON} AS json`).get() as { json: string };
  return JSON.parse(json) as Household;
}

/** What a row of own money stores: a transfer, with no category, shop or spend tag. */
export function ownMoneyPatch(kind: OwnMoneyKind) {
  return { isManualTransfer: true, transferType: OWN_MONEY_TRANSFER_TYPE[kind], categoryId: null, merchantId: null, spendTagId: null };
}
