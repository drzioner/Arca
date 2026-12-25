// Settings › Accounts rows wrap their metadata instead of truncating it, so the
// account holder label stays readable at narrow desktop widths (~1100px).
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { BankBalance } from "@/lib/account-balances";

vi.mock("next/navigation", () => ({
  usePathname: () => "/settings",
  useRouter: () => ({ replace: () => {}, refresh: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("next-intl", () => ({
  useLocale: () => "es",
  useTranslations: (ns: string) => (key: string, values?: Record<string, unknown>) => {
    if (ns === "accountForms") {
      if (key === "panel.holderName") return `Titular: ${values?.name}`;
      if (key === "panel.joint") return "Conjunta";
      if (key === "bankTypes.savings") return "Cuenta de ahorros";
      if (key === "panel.imported") return "Importada";
    }
    return key;
  },
}));

vi.mock("@/components/anchored-tip", () => ({ AnchoredTip: () => null }));
vi.mock("@/components/settings/settings-panel-chrome", () => ({ PanelHeader: () => null }));
vi.mock("@/components/settings/accounts/set-balances-dialog", () => ({ SetBalancesDialog: () => null }));
vi.mock("@/components/settings/accounts/overdraft-mode-switch", () => ({ OverdraftModeSwitch: () => null }));
vi.mock("@/components/settings/accounts/account-suggestions", () => ({ AccountSuggestions: () => null }));
vi.mock("@/app/settings/account-edit-dialogs", () => ({
  AccountGlyph: () => null,
  AssetFormDialog: () => null,
  BankFormDialog: () => null,
  DEFAULT_ASSET_COLOR: "#000000",
  DEFAULT_BANK_COLOR: "#000000",
  assetGlyph: () => () => null,
  useAccountTypeLabels: () => ({
    bankType: (v: string | null | undefined) => (v === "savings" ? "Cuenta de ahorros" : "Sin tipo"),
    assetType: () => "",
  }),
}));

describe("Settings › Accounts holder label", () => {
  it("wraps the account metadata instead of truncating the holder label", async () => {
    const { AccountsOverviewClient } = await import("@/components/settings/accounts/accounts-overview-client");
    const bank: BankBalance = {
      id: 1,
      accountNumber: "DEMO0000001234",
      displayName: "Cuenta Nómina Ejemplo",
      icon: null,
      color: null,
      cardType: "savings",
      expirationDate: null,
      startingBalance: 12_500_000,
      startingDate: "2026-12-01",
      startingIncludesDay: true,
      startingAfterId: null,
      transferKind: null,
      matchNames: null,
      holderUserId: 7,
      includeInNetWorth: true,
      netWorthExcluded: false,
      overdraftLimit: null,
      creditLimit: null,
      statementDay: null,
      paymentDueDay: null,
      createdAt: "2026-12-01 00:00:00",
      balance: 12_500_000,
    };

    const html = renderToStaticMarkup(
      React.createElement(AccountsOverviewClient, {
        banks: [bank],
        assets: [],
        history: [],
        overdraftMode: "buffer",
        suggestions: [],
        compared: [],
        members: [{ id: 7, name: "Camila Ejemplo" }],
      }),
    );

    expect(html).toContain("Titular: Camila Ejemplo");
    const metaMatch = html.match(/<span class="([^"]*)">[^<]*Titular: Camila Ejemplo/);
    expect(metaMatch, "expected metadata span containing holder label").not.toBeNull();
    const classes = metaMatch![1].split(/\s+/);
    expect(classes).not.toContain("truncate");
    expect(classes).toContain("whitespace-normal");
  });
});
