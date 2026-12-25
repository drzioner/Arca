import type Database from "better-sqlite3";
import { JOINT_TYPE } from "@/lib/account-names";
import { deniesOwnMoney, namesAccount, type Household } from "@/lib/own-money";

// own-money.ts inside SQLite, so the expressions that say what a stored row is
// (internal-transfers.ts) and the import that stores it can't disagree.

/**
 * The household as own-money.ts reads it, as one JSON value: the imported accounts, the
 * ones kept by hand (not a joint account: money into that is spending) and the digits of
 * its cards, remembered from their statements.
 */
export const HOUSEHOLD_JSON = `(SELECT json_object(
  'accounts', json((SELECT json_group_array(json_object('accountNumber', n, 'displayName', d, 'matchNames', m, 'cardType', c)) FROM (
    SELECT account_number AS n, display_name AS d, match_names AS m, card_type AS c FROM banks
    UNION ALL
    SELECT account_number, NULL, match_names, NULL FROM vermogen_accounts WHERE active = 1 AND type <> '${JOINT_TYPE}'
  ))),
  'cardDigits', json((SELECT json_group_array(substr(key, length('card_statement_account:') + 1)) FROM app_settings WHERE key LIKE 'card_statement_account:%'))
))`;

/**
 * names_account(text, name), and
 * denies_own_money(household, account, counter_account, direction, description, raw_description)
 */
export function registerOwnMoneyFunctions(sqlite: Database.Database) {
  // The same household comes with every row of a query, and most texts repeat.
  let json = "";
  let household: Household = { accounts: [] };
  let known = new Map<string, number>();
  type Text = string | null;
  sqlite.function("names_account", { deterministic: true }, (text: Text, name: Text) => (namesAccount(text, name) ? 1 : 0));
  sqlite.function(
    "denies_own_money",
    { deterministic: true },
    (home: string, account: Text, counterAccount: Text, direction: string, description: Text, rawDescription: Text) => {
      if (home !== json) {
        household = JSON.parse(home) as Household;
        json = home;
        known = new Map();
      }
      const key = JSON.stringify([account, counterAccount, direction, description, rawDescription]);
      const seen = known.get(key);
      if (seen !== undefined) return seen;
      if (known.size >= 20_000) known.clear();
      const denies = deniesOwnMoney({ account, counterAccount, direction, description, rawDescription }, household) ? 1 : 0;
      known.set(key, denies);
      return denies;
    },
  );
}
