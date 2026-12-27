import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
  isBancolombiaRecharge,
  isNequiHolderTransfer,
  isNequiStatementText,
  nequiRecipientName,
  parseNequiStatementPdf,
} from "@/lib/nequi-statement";
import { isWalletRechargeFromBank, namesAccount, ownMoneyKind } from "@/lib/own-money";
import { parseOccurredAtMinutes, transactionTime } from "@/lib/transaction-time";
import { findTransferPairs, type PairAccount, type PairRow } from "@/lib/transfer-pairs";

const sample = fs.readFileSync("tests/fixtures/nequi-statement.txt", "utf8");
const sampleDesc = fs.readFileSync("tests/fixtures/nequi-statement-desc.txt", "utf8");
const mismatch = fs.readFileSync("tests/fixtures/nequi-statement-mismatch.txt", "utf8");

describe("parseNequiStatementPdf", () => {
  it("recognises Nequi layout and rejects unrelated text", () => {
    expect(isNequiStatementText(sample)).toBe(true);
    expect(isNequiStatementText("ESTADO DE CUENTA\nDESDE: 2026/01/01 HASTA: 2026/01/31")).toBe(false);
    expect(parseNequiStatementPdf("random text without headers")).toBeNull();
  });

  it("parses header, summary, multi-page repeated headers, wrapped descriptions and reconciles", () => {
    const parsed = parseNequiStatementPdf(sample)!;
    expect(parsed).not.toBeNull();
    expect(parsed.statementType).toBe("savings");
    expect(parsed.statementFormat).toBe("nequi");
    expect(parsed.holderName).toBe("PERSONA INVENTADA UNO");
    expect(parsed.accountNumber).toBe("3000000000");
    expect(parsed.from).toBe("2026-11-01");
    expect(parsed.to).toBe("2026-11-30");
    expect(parsed.summary).toEqual({
      openingBalance: 10000,
      totalCredits: 95005,
      totalDebits: 89500,
      closingBalance: 15505,
    });
    expect(parsed.rows).toHaveLength(14);
    expect(parsed.warnings).toEqual([]);
    expect(parsed.reconciled).toBe(true);

    // Wrapped description on page 2 is joined cleanly.
    const breb = parsed.rows.find((row) => row.date === "2026-11-10")!;
    expect(breb.name).toBe("ENVIO CON BRE-B DESTINATARIO EJEMPLO");
    expect(breb.amount).toBe(-15000);
    expect(breb.merchantName).toBe("Destinatario Ejemplo");

    // Negative US format $-40,000.00 parsed as negative.
    expect(parsed.rows.find((row) => row.date === "2026-11-04")?.amount).toBe(-40000);
  });

  it("derives oldest-first order from running balances when the statement is newest-first", () => {
    const asc = parseNequiStatementPdf(sample)!;
    const desc = parseNequiStatementPdf(sampleDesc)!;
    expect(desc.reconciled).toBe(true);
    expect(desc.warnings).toEqual([]);
    expect(desc.rows.map((r) => [r.date, r.name, r.amount, r.balance])).toEqual(
      asc.rows.map((r) => [r.date, r.name, r.amount, r.balance]),
    );
  });

  it("maps description kinds carefully without assuming recharges or holder names are own money", () => {
    const parsed = parseNequiStatementPdf(sample)!;
    const byDate = (date: string) => parsed.rows.find((row) => row.date === date)!;

    // Recharges from Bancolombia and holder-named rows wait for a matching leg.
    expect(byDate("2026-11-03")).toMatchObject({ kind: "movement", merchantName: null, amount: 50000 });
    expect(byDate("2026-11-14")).toMatchObject({ kind: "movement", merchantName: null, amount: -500 });

    // Interest is income; ATM withdrawal stays an ordinary expense with no shop profile.
    expect(byDate("2026-11-11")).toMatchObject({ kind: "interest", merchantName: null, amount: 5 });
    expect(byDate("2026-11-09")).toMatchObject({ kind: "movement", merchantName: null, amount: -10000 });

    // Clean merchant/recipient extraction.
    expect(byDate("2026-11-04").merchantName).toBe("Persona Inventada Dos");
    expect(byDate("2026-11-05").merchantName).toBe("Tienda Ejemplo");
    expect(byDate("2026-11-06").merchantName).toBeNull(); // Empty QR payee.
    expect(byDate("2026-11-07").merchantName).toBe("Example Store");
    expect(byDate("2026-11-08").merchantName).toBe("Persona Inventada Tres");
    expect(byDate("2026-11-12").merchantName).toBe("Internet Ejemplo");
    expect(byDate("2026-11-13").merchantName).toBe("Example Payments");
  });

  it("reports reconciliation errors and unparseable rows instead of dropping them silently", () => {
    const parsed = parseNequiStatementPdf(mismatch)!;
    expect(parsed.reconciled).toBe(false);
    const codes = parsed.warnings.map((w) => w.code);
    expect(codes).toContain("unparsedRow");
    expect(codes).toContain("creditsMismatch");
    expect(codes).toContain("debitsMismatch");
    expect(codes).toContain("closingMismatch");
    expect(codes).toContain("runningBalanceMismatch");
  });

  it("keeps helper rules strict against false positives", () => {
    expect(isBancolombiaRecharge("Recarga desde Bancolombia", 50000)).toBe(true);
    expect(isBancolombiaRecharge("Recarga desde Bancolombia", -50000)).toBe(false);
    expect(isNequiHolderTransfer("Para PERSONA INVENTADA UNO", "PERSONA INVENTADA UNO")).toBe(true);
    expect(isNequiHolderTransfer("Para PERSONA", "PERSONA INVENTADA UNO")).toBe(false);
    expect(isNequiHolderTransfer("COMPRA PERSONA INVENTADA UNO", "PERSONA INVENTADA UNO")).toBe(false);
    expect(nequiRecipientName("PAGO EN QR BRE-B:")).toBeNull();
    expect(nequiRecipientName("RETIRO EN CAJERO CENTRO")).toBeNull();
    expect(nequiRecipientName("ENVIO CON BRE-B: ANA MARIA PEREZ GOMEZ")).toBe("Ana Maria Perez Gomez");
  });
});

describe("reusable time-aware transfer matching", () => {
  const BANCOLOMBIA = "10000000001";
  const NEQUI_A = "3000000001";
  const NEQUI_B = "3000000002";
  const accounts: PairAccount[] = [
    { accountNumber: BANCOLOMBIA, displayName: "Ahorros Bancolombia", cardType: "savings" },
    { accountNumber: NEQUI_A, displayName: "Nequi Uno", cardType: "low_deposit", matchNames: JSON.stringify(["*0001"]) },
    { accountNumber: NEQUI_B, displayName: "Nequi Dos", cardType: "low_deposit", matchNames: JSON.stringify(["*0002"]) },
  ];
  const household = { accounts };
  const row = (id: number, account: string, direction: "income" | "expense", date: string, amount: number, description: string, occurredAt?: string): PairRow => ({
    id, date, occurredAt: occurredAt ?? null, direction, amount, account, counterAccount: null, description, rawDescription: description,
  });

  it("never assumes a lone Bancolombia recharge is own money", () => {
    expect(isWalletRechargeFromBank({ direction: "income", account: NEQUI_A, description: "Recarga desde Bancolombia" })).toBe(true);
    expect(ownMoneyKind({ direction: "income", account: NEQUI_A, description: "Recarga desde Bancolombia" }, household)).toBeNull();
  });

  it("parses timestamps from explicit fields and Colombian/Dutch alert texts", () => {
    expect(transactionTime("Compraste COP13.000,00 el 05/12/2026 a las 10:15")).toBe("10:15");
    expect(parseOccurredAtMinutes("2026-11-03T14:30", "2026-11-03")).toBe(parseOccurredAtMinutes(null, null, "Pago el 03/11/2026 a las 14:30"));
    expect(parseOccurredAtMinutes(null, "2026-11-03", "Recarga desde Bancolombia")).toBeNull();
  });

  it("matches time-bearing alerts within 10 minutes and rejects alerts outside the window", () => {
    const out = row(1, BANCOLOMBIA, "expense", "2026-11-03", 50000, "Transferencia a Nequi", "2026-11-03T14:30");
    const close = row(2, NEQUI_A, "income", "2026-11-03", 50000, "Recarga desde Bancolombia", "2026-11-03T14:38");
    const far = row(3, NEQUI_A, "income", "2026-11-03", 50000, "Recarga desde Bancolombia", "2026-11-03T14:45");
    expect(findTransferPairs([out, close], accounts, household)).toEqual([[1, 2]]);
    expect(findTransferPairs([out, far], accounts, household)).toEqual([]);
  });

  it("prefers a time-bearing match over a date-only match", () => {
    const out = row(1, BANCOLOMBIA, "expense", "2026-11-03", 50000, "Transferencia a Nequi", "2026-11-03T14:30");
    const dateOnly = row(2, NEQUI_A, "income", "2026-11-03", 50000, "Recarga desde Bancolombia");
    const timed = row(3, NEQUI_A, "income", "2026-11-03", 50000, "Recarga desde Bancolombia", "2026-11-03T14:33");
    expect(findTransferPairs([out, dateOnly, timed], accounts, household)).toEqual([[1, 3]]);
  });

  it("uses ±1 day for date-only recharges and rejects 2 days apart", () => {
    const out = row(1, BANCOLOMBIA, "expense", "2026-11-03", 50000, "Transferencia a Nequi");
    const nextDay = row(2, NEQUI_A, "income", "2026-11-04", 50000, "Recarga desde Bancolombia");
    const twoDays = row(3, NEQUI_A, "income", "2026-11-05", 50000, "Recarga desde Bancolombia");
    expect(findTransferPairs([out, nextDay], accounts, household)).toEqual([[1, 2]]);
    expect(findTransferPairs([out, twoDays], accounts, household)).toEqual([]);
  });

  it("prioritises destination account/last-4 match and never pairs another person's Nequi", () => {
    const toA = row(1, BANCOLOMBIA, "expense", "2026-11-03", 50000, "Transferencia a cuenta *0001");
    const generic = row(2, BANCOLOMBIA, "expense", "2026-11-03", 50000, "Transferencia a Nequi");
    const recA = row(3, NEQUI_A, "income", "2026-11-03", 50000, "Recarga desde Bancolombia");
    expect(findTransferPairs([toA, generic, recA], accounts, household)).toEqual([[1, 3]]);

    // Naming the other person's Nequi (*0002) must NEVER pair with Nequi A's recharge.
    const toB = row(4, BANCOLOMBIA, "expense", "2026-11-03", 50000, "Transferencia a cuenta *0002");
    expect(findTransferPairs([toB, recA], accounts, household)).toEqual([]);
  });

  it("leaves tied candidates unpaired for the user to decide", () => {
    const out = row(1, BANCOLOMBIA, "expense", "2026-11-03", 50000, "Transferencia a Nequi");
    const rec1 = row(2, NEQUI_A, "income", "2026-11-03", 50000, "Recarga desde Bancolombia");
    const rec2 = row(3, NEQUI_A, "income", "2026-11-03", 50000, "Recarga desde Bancolombia");
    expect(findTransferPairs([out, rec1, rec2], accounts, household)).toEqual([]);
  });

  it("matches masked *NNNN aliases only when the digits appear masked in the text", () => {
    expect(namesAccount("Transferencia a cuenta *1234", "*1234")).toBe(true);
    expect(namesAccount("Transferencia a cuenta **1234", "*1234")).toBe(true);
    expect(namesAccount("Transferencia a cuenta ****1234", "*1234")).toBe(true);
    expect(namesAccount("Transferencia a cuenta ••1234", "*1234")).toBe(true);
    expect(namesAccount("Transferencia a cuenta * 1234", "*1234")).toBe(true);
    expect(namesAccount("TIENDA 1234", "*1234")).toBe(false);
    expect(namesAccount("FACTURA 2026", "*2026")).toBe(false);
    expect(namesAccount("Transferencia a cuenta 1234", "*1234")).toBe(false);
    expect(namesAccount("Transferencia a cuenta *12345", "*1234")).toBe(false);
  });

  it("applies the 10-minute cutoff only to wallet recharges and holder rows, using time only to break ties on ordinary transfers", () => {
    const RABO = "NL00RABO0000000001";
    const REV = "LT00REVO0000000002";
    const euAccounts: PairAccount[] = [
      { accountNumber: RABO, displayName: "Rabobank", cardType: "debitcard" },
      { accountNumber: REV, displayName: "Revolut", cardType: "debitcard" },
    ];
    const euHome = { accounts: euAccounts };
    const out = row(1, RABO, "expense", "2026-11-03", 100, "To Revolut", "2026-11-03T10:00");
    const later = row(2, REV, "income", "2026-11-03", 100, "From Rabobank", "2026-11-03T12:30");
    // 150 minutes apart still pairs on ordinary non-card transfers.
    expect(findTransferPairs([out, later], euAccounts, euHome)).toEqual([[1, 2]]);

    // When two candidates exist on the same day, closer minute delta breaks the tie.
    const closer = row(3, REV, "income", "2026-11-03", 100, "From Rabobank", "2026-11-03T10:40");
    expect(findTransferPairs([out, later, closer], euAccounts, euHome)).toEqual([[1, 3]]);

    // Holder-named row still enforces the 10-minute cutoff.
    const holderNames = new Map([[NEQUI_A, "PERSONA INVENTADA UNO"]]);
    const hOut = row(10, NEQUI_A, "expense", "2026-11-03", 50000, "Para PERSONA INVENTADA UNO", "2026-11-03T14:00");
    const hFar = row(11, BANCOLOMBIA, "income", "2026-11-03", 50000, "Transferencia desde Nequi", "2026-11-03T14:30");
    const hClose = row(12, BANCOLOMBIA, "income", "2026-11-03", 50000, "Transferencia desde Nequi", "2026-11-03T14:05");
    expect(findTransferPairs([hOut, hFar], accounts, household, holderNames)).toEqual([]);
    expect(findTransferPairs([hOut, hClose], accounts, household, holderNames)).toEqual([[10, 12]]);
  });

  it("pairs Bancolombia recharges with renamed savings/checking accounts listed in bancolombiaAccounts", () => {
    const RENAMED_BANCO = "10000000099";
    const renamedAccounts: PairAccount[] = [
      { accountNumber: RENAMED_BANCO, displayName: "Cuenta principal", cardType: "savings" },
      { accountNumber: NEQUI_A, displayName: "Nequi Uno", cardType: "low_deposit", matchNames: JSON.stringify(["*0001"]) },
    ];
    const renamedHome = { accounts: renamedAccounts };
    const out = row(1, RENAMED_BANCO, "expense", "2026-11-03", 50000, "Transferencia a Nequi");
    const rec = row(2, NEQUI_A, "income", "2026-11-03", 50000, "Recarga desde Bancolombia");
    const recThird = row(3, NEQUI_A, "income", "2026-11-03", 50000, "Recarga desde Bancolombia JUAN");

    expect(findTransferPairs([out, rec], renamedAccounts, renamedHome)).toEqual([]);
    expect(
      findTransferPairs([out, rec], renamedAccounts, renamedHome, new Map(), {
        bancolombiaAccounts: new Set([RENAMED_BANCO]),
      }),
    ).toEqual([[1, 2]]);
    // Still rejects third-person recharge even with bancolombiaAccounts set.
    expect(
      findTransferPairs([out, recThird], renamedAccounts, renamedHome, new Map(), {
        bancolombiaAccounts: new Set([RENAMED_BANCO]),
      }),
    ).toEqual([]);
  });
});
