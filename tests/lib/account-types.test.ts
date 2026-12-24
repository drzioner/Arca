// The account types a Colombian household needs: the depósito de bajo monto (a wallet
// like Nequi or Daviplata) behaves like a debit account in every money computation, and
// an account without a type reads "Sin tipo" — never as a current account. Existing
// stored types keep meaning exactly what they meant. Every account, name and amount is
// made up.
import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const { BANK_CARD_TRANSFER_KIND, BANK_CARD_TYPES, bankGroupOf, isBankCardType, ledgerBalance } = await import("@/lib/account-names");

const message = (locale: string) => JSON.parse(fs.readFileSync(`messages/${locale}.json`, "utf8")) as Record<string, unknown>;

describe("the account types", () => {
  it("are labelled in every language, including the one without a type", () => {
    for (const locale of ["es", "en", "nl"]) {
      const t = message(locale);
      const types = (t.accountForms as { bankTypes: Record<string, string> }).bankTypes;
      expect(Object.keys(types).sort()).toEqual(["cash", "creditcard", "debitcard", "low_deposit", "savings", "untyped"].sort());
      // The wallet and the untyped one get their own words, never a current account's.
      expect(types.low_deposit).not.toBe(types.debitcard);
      expect(types.untyped).not.toBe(types.debitcard);
      const groups = (t.accountForms as { panel: { groups: Record<string, string> } }).panel.groups;
      expect(groups.low_deposit).toBeTruthy();
      expect(groups.untyped).toBeTruthy();
      const cardTypes = ((t.insights as { netWorthTab: { accounts: { cardTypes: Record<string, string> } } }).netWorthTab.accounts).cardTypes;
      // The same words everywhere an account type is shown.
      expect(cardTypes).toEqual(types);
    }
  });

  it("keep the old four meaning what they meant (existing data unchanged)", () => {
    const es = message("es");
    const types = (es.accountForms as { bankTypes: Record<string, string> }).bankTypes;
    expect(types).toMatchObject({ debitcard: "Cuenta corriente", savings: "Cuenta de ahorros", creditcard: "Tarjeta de crédito", cash: "Efectivo" });
    const groups = (es.accountForms as { panel: { groups: Record<string, string> } }).panel.groups;
    expect(groups).toMatchObject({ checking: "Corriente", savings: "Ahorros", creditcard: "Tarjetas de crédito", cash: "Efectivo" });
  });

  it("never send a wording that lumps the wallet in with the current accounts", () => {
    expect(JSON.stringify(message("es"))).not.toContain("cuentas corrientes");
    expect(JSON.stringify(message("en"))).not.toContain("current accounts");
    expect(JSON.stringify(message("nl"))).not.toContain("betaalrekeningen");
  });
});

describe("grouping by type", () => {
  it("puts every type in its own group and an untyped account in its own", () => {
    expect(bankGroupOf("debitcard", null)).toBe("checking");
    expect(bankGroupOf("savings", "savings")).toBe("savings");
    expect(bankGroupOf("savings", "investments")).toBe("investments");
    expect(bankGroupOf("low_deposit", null)).toBe("low_deposit");
    expect(bankGroupOf("creditcard", null)).toBe("creditcard");
    expect(bankGroupOf("cash", null)).toBe("cash");
    expect(bankGroupOf(null, null)).toBe("untyped");
    // An account without a type but marked joint keeps its group.
    expect(bankGroupOf(null, "shared_account")).toBe("joint");
    expect(BANK_CARD_TYPES).toContain("low_deposit");
  });
});

describe("a low-amount deposit behaves like a debit account", () => {
  it("stores and reads its balance like a debit account, not like a card", () => {
    expect(ledgerBalance(500, "low_deposit")).toBe(500);
    expect(ledgerBalance(-500, "low_deposit")).toBe(-500);
    expect(ledgerBalance(500, "creditcard")).toBe(-500);
    expect(isBankCardType("low_deposit")).toBe(true);
    expect(isBankCardType(null)).toBe(false);
  });

  it("gets no special transfer kind: its transfers are ordinary ones", () => {
    expect(BANK_CARD_TRANSFER_KIND.low_deposit).toBeUndefined();
    expect(BANK_CARD_TRANSFER_KIND.creditcard).toBe("credit_card_payment");
  });

  it("counts as an everyday account, as does one without a type", async () => {
    const { clearFixtures, migrateTestDb, removeTestDb } = await import("../helpers/test-db");
    migrateTestDb();
    try {
      const { db } = await import("@/db");
      const s = await import("@/db/schema");
      await db.insert(s.banks).values([
        { accountNumber: "00000000001", displayName: "Ahorros Bancolombia", cardType: "debitcard", startingBalance: 1000 },
        { accountNumber: "3000000001", displayName: "Nequi", cardType: "low_deposit", startingBalance: 200 },
        { accountNumber: "4000000001", displayName: "Daviplata", startingBalance: 100 },
        { accountNumber: "5000000001", displayName: "Tarjeta Visión", cardType: "creditcard", startingBalance: -50 },
      ]);
      const { getCheckingBalance } = await import("@/lib/account-balances");
      // The wallet and the untyped one pay day to day like the checking account; the card
      // is left out.
      expect(await getCheckingBalance("2026-06-01", "2026-06-30")).toMatchObject({ count: 3, balance: 1300 });
    } finally {
      await clearFixtures();
      removeTestDb();
    }
  });
});
