import type Database from "better-sqlite3";
import { JOINT_TYPE } from "@/lib/account-names";
import { OWN_MONEY_TRANSFER_TYPE, type Household, type OwnAccount, type OwnMoneyKind } from "@/lib/own-money";

/**
 * The household's accounts as own-money.ts reads them: the imported ones, the ones kept by
 * hand (not a joint account: money into that is spending) and the digits of its cards,
 * remembered from their statements. Synchronous, so the boot migrations can use it.
 */
export function loadHousehold(sqlite: Database.Database): Household {
  const banks = sqlite
    .prepare(`SELECT account_number AS accountNumber, display_name AS displayName, match_names AS matchNames, card_type AS cardType FROM banks`)
    .all() as OwnAccount[];
  const handKept = sqlite
    .prepare(`SELECT account_number AS accountNumber, NULL AS displayName, match_names AS matchNames, NULL AS cardType FROM vermogen_accounts WHERE active = 1 AND type <> ?`)
    .all(JOINT_TYPE) as OwnAccount[];
  const digits = sqlite.prepare(`SELECT substr(key, length('card_statement_account:') + 1) AS d FROM app_settings WHERE key LIKE 'card_statement_account:%'`).all() as { d: string }[];
  return { accounts: [...banks, ...handKept], cardDigits: digits.map((r) => r.d) };
}

/** What a row of own money stores: a transfer, with no category and no shop. */
export function ownMoneyPatch(kind: OwnMoneyKind) {
  return { isManualTransfer: true, transferType: OWN_MONEY_TRANSFER_TYPE[kind], categoryId: null, merchantId: null };
}
