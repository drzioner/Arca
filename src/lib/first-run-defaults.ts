import type { Database } from "better-sqlite3";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { appSettings, banks } from "@/db/schema";
import { locales, type Locale } from "@/i18n/config";
import { getCategoryNamesLocale, localizeDefaultCategories } from "@/lib/config-sync";
import { applyExtraCategories } from "@/lib/extra-categories";
import { isSupportedCurrency } from "@/lib/format";

/**
 * Defaults an operator sets through the environment, so a new household does not have to:
 * ARCA_DEFAULT_LOCALE, ARCA_DEFAULT_CURRENCY and ARCA_SEED_ACCOUNTS (a JSON array of
 * {"name", "type"}). Each one only fills what is still empty, so nothing a person chose
 * or deleted comes back on the next start. ARCA_EXTRA_CATEGORIES (a JSON array of
 * {"name", "group", "budgetPart"}) also reaches a household that has data; it adds each
 * category once (see extra-categories.ts).
 */
export async function applyFirstRunDefaults(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const sqlite = (db as unknown as { $client: Database }).$client;
  const locale = env.ARCA_DEFAULT_LOCALE?.trim();
  if (locale) {
    if (!locales.includes(locale as Locale)) throw new Error(`ARCA_DEFAULT_LOCALE: unsupported locale "${locale}"`);
    if (getCategoryNamesLocale(sqlite) === null) localizeDefaultCategories(sqlite, locale as Locale);
  }

  const currency = env.ARCA_DEFAULT_CURRENCY?.trim();
  if (currency) {
    if (!isSupportedCurrency(currency)) throw new Error(`ARCA_DEFAULT_CURRENCY: unsupported currency "${currency}"`);
    const rows = await db.select().from(appSettings).where(eq(appSettings.key, "default_currency")).limit(1);
    if (rows.length === 0) await db.insert(appSettings).values({ key: "default_currency", value: currency });
  }

  applyExtraCategories(sqlite, env.ARCA_EXTRA_CATEGORIES);

  const accounts = env.ARCA_SEED_ACCOUNTS?.trim();
  if (accounts) await seedAccounts(parseAccounts(accounts));
}

interface SeedAccount {
  name: string;
  type: string | null;
}

function parseAccounts(value: string): SeedAccount[] {
  const parsed: unknown = JSON.parse(value);
  if (!Array.isArray(parsed)) throw new Error("ARCA_SEED_ACCOUNTS: expected a JSON array");
  return parsed.map((entry: { name?: unknown; type?: unknown }) => {
    if (typeof entry?.name !== "string" || !entry.name.trim()) throw new Error("ARCA_SEED_ACCOUNTS: every account needs a name");
    return { name: entry.name.trim(), type: typeof entry.type === "string" ? entry.type : null };
  });
}

/** Only into an empty household: once there is any account, the list is the user's. */
async function seedAccounts(accounts: SeedAccount[]): Promise<void> {
  if ((await db.select({ id: banks.id }).from(banks).limit(1)).length > 0) return;
  for (const account of accounts) {
    const [row] = await db.insert(banks).values({ displayName: account.name, cardType: account.type }).returning();
    // Transactions are filed by account number, so an account without one gets the same
    // placeholder a hand-added account gets (see POST /api/banks).
    await db.update(banks).set({ accountNumber: `CUSTOM-${row.id}` }).where(eq(banks.id, row.id));
  }
}
