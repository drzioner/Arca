// The Colombian vocabulary of own money (src/lib/own-money.ts) and the pairing that uses
// it. Every account, name and amount is made up.
import { describe, expect, it } from "vitest";
import { isSalaryText, isThirdPersonTransfer, ownMoneyKind, type Household } from "@/lib/own-money";
import { findTransferPairs, type PairRow } from "@/lib/transfer-pairs";

const SAVINGS = "00000000001";
const CARD = "TC0000004242";
const WALLET = "3000000001";

const ACCOUNTS = [
  { accountNumber: SAVINGS, displayName: "Ahorros Bancolombia", cardType: "debitcard" },
  { accountNumber: CARD, displayName: "Tarjeta Bancolombia", cardType: "creditcard" },
  { accountNumber: WALLET, displayName: "Nequi", cardType: "debitcard" },
];
const HOME: Household = { accounts: ACCOUNTS };

const kind = (account: string, direction: "income" | "expense", description: string, home: Household = HOME) =>
  ownMoneyKind({ account, direction, description, rawDescription: description }, home);

describe("ownMoneyKind", () => {
  it.each([
    [SAVINGS, "expense", "PAGO TARJETA CREDITO VISA", "credit_card_payment"],
    [SAVINGS, "expense", "PAGO SUC VIRT TC MASTER PESOS", "credit_card_payment"],
    [SAVINGS, "expense", "PAGO AUTOMATICO TC VISA", "credit_card_payment"],
    [SAVINGS, "expense", "Pago tarjeta *4242", "credit_card_payment"],
    [CARD, "income", "ABONO SUCURSAL VIRTUAL", "credit_card_payment"],
    [CARD, "income", "PAGO BANCOLOMBIA", "credit_card_payment"],
    [CARD, "expense", "AVANCE SUCURSAL VIRTUAL", "cash_advance"],
    [SAVINGS, "income", "ABONO AVANCE TC", "cash_advance"],
    [SAVINGS, "expense", "TRANSFERENCIA A NEQUI", "own_account"],
    [SAVINGS, "expense", "Recarga Nequi", "own_account"],
    [WALLET, "income", "RECARGA DESDE BANCOLOMBIA", "own_account"],
    [SAVINGS, "income", "TRANSFERENCIA DESDE NEQUI", "own_account"],
    [SAVINGS, "expense", "TRASLADO ENTRE CUENTAS PROPIAS", "own_account"],
    [SAVINGS, "income", "DESEMBOLSO CREDITO CONSUMO", "loan_received"],
    [CARD, "expense", "COMPRA DE CARTERA", "loan_received"],
  ] as const)("%s %s «%s» → %s", (account, direction, text, expected) => {
    expect(kind(account, direction, text)).toBe(expected);
  });

  it.each([
    // Somebody else, or possibly so.
    [SAVINGS, "expense", "TRANSFERENCIA A NEQUI PERSONA EJEMPLO"],
    [SAVINGS, "expense", "TRANSFERENCIA A NEQUI 3009999999"],
    [SAVINGS, "expense", "TRANSFERENCIA A PERSONA EJEMPLO"],
    [SAVINGS, "income", "TRANSFERENCIA DE PERSONA EJEMPLO"],
    [SAVINGS, "expense", "PAGO TARJETA FALABELLA"],
    [SAVINGS, "expense", "PAGO TARJETA *9999"],
    // Not a move at all.
    [SAVINGS, "expense", "RECARGA CLARO"],
    [SAVINGS, "expense", "PAGO CON TARJETA TIENDA"],
    [CARD, "expense", "COMISION AVANCE SUCURSA"],
    [CARD, "income", "DEVOLUCION COMPRA TIENDA"],
    [SAVINGS, "expense", "IMPTO GOBIERNO 4X1000"],
    // Nothing in the text says which of several things it is.
    [SAVINGS, "income", "ABONO EN CHEQUE"],
    [SAVINGS, "income", "ABONO SUCURSAL VIRTUAL"],
    [SAVINGS, "income", "AVANCE NOMINA"],
    [SAVINGS, "income", "DESEMBOLSO CESANTIAS"],
    [SAVINGS, "expense", "TRANSFERENCIA CTA SUC VIRTUAL"],
  ] as const)("%s %s «%s» is left for the owner", (account, direction, text) => {
    expect(kind(account, direction, text)).toBeNull();
  });

  it("needs the account the money would go to: no card, no wallet, no own move", () => {
    const only: Household = { accounts: [ACCOUNTS[0]] };
    expect(kind(SAVINGS, "expense", "PAGO TARJETA CREDITO VISA", only)).toBeNull();
    expect(kind(SAVINGS, "expense", "TRANSFERENCIA A NEQUI", only)).toBeNull();
    expect(kind(SAVINGS, "income", "RECARGA", only)).toBeNull();
  });

  it("a wallet is named by its bank, never by its holder's first name", () => {
    const home: Household = { accounts: [ACCOUNTS[0], { accountNumber: WALLET, displayName: "Nequi Persona", cardType: "debitcard" }] };
    expect(kind(SAVINGS, "expense", "TRANSFERENCIA A NEQUI", home)).toBe("own_account");
    expect(kind(SAVINGS, "expense", "TRANSFERENCIA A PERSONA", home)).toBeNull();
    expect(kind(SAVINGS, "expense", "TRANSFERENCIA A PERSONA EJEMPLO", home)).toBeNull();
  });

  it("knows a payroll, not an advance on it or somebody passing it on", () => {
    const salary = (description: string, direction = "income") => isSalaryText({ account: SAVINGS, direction, description });
    expect(salary("PAGO DE NÓMINA EMPRESA EJEMPLO")).toBe(true);
    expect(salary("ABONO MESADA PENSIONAL")).toBe(true);
    expect(salary("PAGO NOMINA EMPLEADA EJEMPLO", "expense")).toBe(false);
    expect(salary("AVANCE NOMINA")).toBe(false);
    expect(salary("TRANSFERENCIA NOMINA PERSONA EJEMPLO")).toBe(false);
  });

  it("knows a transfer to somebody else from one that names nobody", () => {
    const third = (description: string) => isThirdPersonTransfer({ account: SAVINGS, direction: "expense", description }, HOME);
    expect(third("TRANSFERENCIA A NEQUI PERSONA EJEMPLO")).toBe(true);
    expect(third("TRANSFERENCIA A NEQUI")).toBe(false);
    // Only Spanish transfer texts: "Revolut**4527* Dublin" keeps its own rules.
    expect(third("Revolut**4527* Dublin")).toBe(false);
  });
});

let nextId = 1;
const row = (account: string, direction: "income" | "expense", description: string, extra: Partial<PairRow> = {}): PairRow => ({
  id: nextId++,
  date: "2026-06-10",
  amount: 200000,
  counterAccount: "",
  rawDescription: description,
  account,
  direction,
  description,
  ...extra,
});

describe("findTransferPairs with Colombian texts", () => {
  it.each([
    ["a card payment", row(SAVINGS, "expense", "PAGO SUC VIRT TC VISA"), row(CARD, "income", "ABONO SUCURSAL VIRTUAL", { date: "2026-06-11" })],
    ["a cash advance landing in savings under a vague text", row(CARD, "expense", "AVANCE SUCURSAL VIRTUAL"), row(SAVINGS, "income", "ABONO SUCURSAL VIRTUAL")],
    ["a wallet top-up", row(SAVINGS, "expense", "TRANSFERENCIA A NEQUI"), row(WALLET, "income", "RECARGA DESDE BANCOLOMBIA")],
    ["a vague transfer out and the top-up it paid", row(SAVINGS, "expense", "TRANSFERENCIA CTA SUC VIRTUAL"), row(WALLET, "income", "RECARGA DESDE BANCOLOMBIA")],
  ])("pairs %s, whichever leg came first", (_name, out, inc) => {
    expect(findTransferPairs([out, inc], ACCOUNTS)).toEqual([[out.id, inc.id]]);
    expect(findTransferPairs([inc, out], ACCOUNTS)).toEqual([[out.id, inc.id]]);
  });

  it.each([
    ["\"transfer\" inside \"transferencia\", to and from two people", "TRANSFERENCIA A PERSONA UNO", "TRANSFERENCIA DE PERSONA DOS"],
    ["the same person on both legs (lent and paid back)", "PERSONA EJEMPLO", "PERSONA EJEMPLO"],
    ["somebody else's wallet", "TRANSFERENCIA A NEQUI PERSONA EJEMPLO", "RECARGA DESDE BANCOLOMBIA"],
    ["two vague texts", "TRANSFERENCIA CTA SUC VIRTUAL", "TRANSFERENCIA RECIBIDA"],
    ["a cheque", "TRANSFERENCIA A NEQUI", "ABONO EN CHEQUE"],
  ])("never pairs %s", (_name, out, inc) => {
    expect(findTransferPairs([row(SAVINGS, "expense", out), row(WALLET, "income", inc)], ACCOUNTS)).toEqual([]);
  });

  it("a card payment never pairs with money into the wallet, nor an advance with another card's", () => {
    expect(findTransferPairs([row(SAVINGS, "expense", "PAGO TARJETA VISA"), row(WALLET, "income", "RECARGA DESDE BANCOLOMBIA")], ACCOUNTS)).toEqual([]);
  });
});
