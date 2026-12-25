// Tests for the Bancolombia card statement parser and the one-to-one matcher. The
// fixture is invented text in the statement's layout (never real data): page breaks
// with repeated headers, the two side-by-side summary blocks, movements with and
// without cuotas/rates, abonos and section markers in between.
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import {
  buildStatementParsedRows,
  isCardStatementText,
  matchStatementRows,
  parseCardStatement,
} from "@/lib/card-statement";

const fixture = fs.readFileSync("tests/fixtures/bancolombia-statement.txt", "utf8");

describe("isCardStatementText", () => {
  it("recognises the statement layout", () => {
    expect(isCardStatementText(fixture)).toBe(true);
  });

  it("rejects a CSV export and empty text", () => {
    expect(isCardStatementText('"Datum";"Bedrag"\n"02-03-2026";"12,00"\n"03-03-2026";"1,00"\n"04-03-2026";"2,00"')).toBe(false);
    expect(isCardStatementText("")).toBe(false);
  });
});

describe("parseCardStatement", () => {
  const statement = parseCardStatement(fixture)!;

  it("reads the card's last digits and the date range", () => {
    expect(statement.cardDigits).toBe("4321");
    expect(statement.from).toBe("2026-10-30");
    expect(statement.to).toBe("2026-12-15");
  });

  it("parses every movement across page breaks and both column blocks", () => {
    // 25 movements in the statement + 2 synthesised interest rows.
    expect(statement.rows).toHaveLength(27);
    // The movements' dates span the repeated page headers unharmed.
    expect(statement.rows.filter((r) => r.kind !== "interest").map((r) => r.date)).toEqual([
      "2026-12-15", "2026-12-15", "2026-12-15", "2026-12-15", "2026-12-14", "2026-12-14", "2026-12-14",
      "2026-12-12", "2026-12-10", "2026-12-10", "2026-12-09", "2026-12-09", "2026-12-08", "2026-12-08",
      "2026-12-07", "2026-12-07", "2026-12-07", "2026-12-06", "2026-12-05", "2026-12-05",
      "2026-12-04", "2026-12-03", "2026-11-03", "2026-11-01", "2026-10-30",
    ]);
  });

  it("reads amounts in Colombian format, flipped to the app's sign (cargo negative)", () => {
    const tienda = statement.rows.find((r) => r.name === "TIENDA ANDINA" && r.authNumber === null)!;
    expect(tienda.amount).toBe(-189000);
    const abono = statement.rows.find((r) => r.name === "ABONO SUCURSAL VIRTUAL" && r.amount === 2900000)!;
    expect(abono.kind).toBe("payment");
    // A negative movement on the statement is money in, so it lands positive; a
    // merchant refund is not the bank's payment, so it stays a normal movement.
    const refund = statement.rows.find((r) => r.name === "MERCADO LA QUINTA")!;
    expect(refund.amount).toBe(159900);
    expect(refund.kind).toBe("purchase");
  });

  it("keeps instalment number/total, the printed rates and the pending balance per row", () => {
    const advance = statement.rows.find((r) => r.authNumber === "492016")!;
    expect(advance.kind).toBe("advance");
    expect(advance.instalment).toEqual({ current: 1, total: 24 });
    expect(advance.monthlyRate).toBeCloseTo(2.1234, 4);
    expect(advance.annualRate).toBeCloseTo(30.4567, 4);
    expect(advance.pendingBalance).toBe(1400000);
    expect(advance.notes).toBe("Cuota 1/24 · Interés 2,1234 % mensual · 30,4567 % anual");

    const deferred = statement.rows.find((r) => r.authNumber === "492019")!;
    expect(deferred.instalment).toEqual({ current: 3, total: 12 });
    expect(deferred.monthlyRate).toBeNull();
    expect(deferred.pendingBalance).toBe(44900);
    expect(deferred.notes).toBe("Cuota 3/12");
  });

  it("classifies fees and advances, and treats the statement's interest as its own movements", () => {
    expect(statement.rows.find((r) => r.authNumber === "492015")!.kind).toBe("fee");
    expect(statement.rows.find((r) => r.authNumber === "492017")!.kind).toBe("fee");
    expect(statement.rows.find((r) => r.authNumber === "492030")!.kind).toBe("advance");

    const interest = statement.rows.filter((r) => r.kind === "interest");
    expect(interest).toHaveLength(2);
    expect(interest.map((r) => [r.name, r.amount, r.date])).toEqual([
      ["Intereses de mora", -9900, "2026-12-15"],
      ["Intereses corrientes", -210450, "2026-12-15"],
    ]);
  });

  it("ignores the header, footer and summary lines that no movement row can match", () => {
    expect(statement.rows.some((r) => r.name.includes("Saldo"))).toBe(false);
    expect(statement.rows.some((r) => r.name.includes("Movimientos"))).toBe(false);
  });

  it("does not add a summary interest charge the movements table already lists, nor a zero one", () => {
    const text = [
      "     Resumen de cargos y abonos",
      "                  + Intereses corrientes                  $          45.000,00",
      "                  + Intereses de mora                     $               0,00",
      " Número de        Fecha                 Movimientos                   Valor",
      " autorización                                                  movimiento",
      " 1001            04/12/2026     INTERESES CORRIENTES                                       $ 45.000,00",
      " 1002            03/12/2026     TIENDA EJEMPLO                                             $ 89.000,00",
      " 1003            02/12/2026     TIENDA EJEMPLO                                             $ 12.000,00",
    ].join("\n");
    const parsed = parseCardStatement(text)!;
    expect(parsed.rows.map((r) => [r.name, r.amount, r.kind])).toEqual([
      ["INTERESES CORRIENTES", -45000, "purchase"],
      ["TIENDA EJEMPLO", -89000, "purchase"],
      ["TIENDA EJEMPLO", -12000, "purchase"],
    ]);
    expect(parsed.rows.some((r) => r.kind === "interest")).toBe(false);
  });

  it("still synthesises a summary interest charge when the table has no line for it", () => {
    const text = [
      "     Resumen de cargos y abonos",
      "                  + Intereses corrientes                  $          45.000,00",
      "                  + Intereses de mora                     $               0,00",
      " Número de        Fecha                 Movimientos                   Valor",
      " autorización                                                  movimiento",
      " 1002            03/12/2026     TIENDA EJEMPLO                                             $ 89.000,00",
      " 1003            02/12/2026     TIENDA EJEMPLO                                             $ 12.000,00",
      " 1004            01/12/2026     TIENDA EJEMPLO                                             $ 15.000,00",
    ].join("\n");
    const parsed = parseCardStatement(text)!;
    expect(parsed.rows.filter((r) => r.kind === "interest")).toEqual([
      expect.objectContaining({ name: "Intereses corrientes", amount: -45000, date: "2026-12-03" }),
    ]);
  });
});

describe("buildStatementParsedRows", () => {
  it("gives two equal purchases different hashes (count-aware), stable across runs", () => {
    const statement = parseCardStatement(fixture)!;
    const first = buildStatementParsedRows(statement.rows, "CC-TEST-4321");
    const second = buildStatementParsedRows(statement.rows, "CC-TEST-4321");
    expect(first.map((r) => r.parsed.hash)).toEqual(second.map((r) => r.parsed.hash));

    const sinAutorizacion = statement.rows.filter((r) => r.name === "COMERCIO SIN AUTORIZACION");
    expect(sinAutorizacion).toHaveLength(2);
    const hashes = first.filter((r) => r.parsed.name === "COMERCIO SIN AUTORIZACION").map((r) => r.parsed.hash);
    expect(new Set(hashes).size).toBe(2);
  });

  it("files a purchase as expense and an abono as income, both positive", () => {
    const statement = parseCardStatement(fixture)!;
    const rows = buildStatementParsedRows(statement.rows, "CC-TEST-4321");
    const purchase = rows.find((r) => r.parsed.name === "TIENDA ANDINA")!;
    expect(purchase.parsed.direction).toBe("expense");
    expect(purchase.parsed.amount).toBe(189000);
    const payment = rows.find((r) => r.parsed.direction === "income")!;
    expect(payment.parsed.amount).toBeGreaterThan(0);
    expect(payment.kind).toBe("payment");
  });
});

describe("matchStatementRows", () => {
  it("matches two equal purchases one-to-one (count-aware)", () => {
    const rows = [
      { date: "2026-12-15", amount: -189000 },
      { date: "2026-12-15", amount: -189000 },
    ];
    const candidates = [
      { id: 1, date: "2026-12-15", direction: "expense" as const, amount: 189000 },
      { id: 2, date: "2026-12-15", direction: "expense" as const, amount: 189000 },
    ];
    const matches = matchStatementRows(rows, candidates);
    expect([...matches.values()]).toEqual([1, 2]);
  });

  it("tolerates a 2-day difference but not a 3-day one", () => {
    const rows = [{ date: "2026-12-15", amount: -189000 }];
    const near = [{ id: 7, date: "2026-12-17", direction: "expense" as const, amount: 189000 }];
    const far = [{ id: 7, date: "2026-12-18", direction: "expense" as const, amount: 189000 }];
    expect(matchStatementRows(rows, near).get(0)).toBe(7);
    expect(matchStatementRows(rows, far).size).toBe(0);
  });

  it("matches an abono only against recorded income, on the same signed amount", () => {
    const rows = [{ date: "2026-12-10", amount: 2900000 }];
    const income = [{ id: 3, date: "2026-12-10", direction: "income" as const, amount: 2900000 }];
    const expense = [{ id: 4, date: "2026-12-10", direction: "expense" as const, amount: 2900000 }];
    expect(matchStatementRows(rows, income).get(0)).toBe(3);
    expect(matchStatementRows(rows, expense).size).toBe(0);
  });

  it("prefers the closest date, then the lowest id", () => {
    const rows = [{ date: "2026-12-15", amount: -96500 }];
    const byDate = [
      { id: 1, date: "2026-12-14", direction: "expense" as const, amount: 96500 },
      { id: 2, date: "2026-12-15", direction: "expense" as const, amount: 96500 },
    ];
    expect(matchStatementRows(rows, byDate).get(0)).toBe(2);
    const byId = [
      { id: 9, date: "2026-12-15", direction: "expense" as const, amount: 96500 },
      { id: 5, date: "2026-12-15", direction: "expense" as const, amount: 96500 },
    ];
    expect(matchStatementRows(rows, byId).get(0)).toBe(5);
  });

  it("matches a foreign-currency alert row by name within 5 % (the bank's own rate differs)", () => {
    const rows = [{ date: "2026-12-20", amount: -172300, name: "AMAZON.COM" }];
    const candidates = [
      { id: 1, date: "2026-12-20", direction: "expense" as const, amount: 170000, name: "Amazon", originalCurrency: "USD" },
    ];
    expect(matchStatementRows(rows, candidates).get(0)).toBe(1);
  });

  it("never uses the FX tolerance for a row without an original currency, a different shop, or a far amount", () => {
    const rows = [{ date: "2026-12-20", amount: -172300, name: "AMAZON.COM" }];
    const noOriginal = [{ id: 1, date: "2026-12-20", direction: "expense" as const, amount: 170000, name: "Amazon" }];
    const otherShop = [{ id: 2, date: "2026-12-20", direction: "expense" as const, amount: 170000, name: "Éxito", originalCurrency: "USD" }];
    const farAmount = [{ id: 3, date: "2026-12-20", direction: "expense" as const, amount: 150000, name: "Amazon", originalCurrency: "USD" }];
    expect(matchStatementRows(rows, noOriginal).size).toBe(0);
    expect(matchStatementRows(rows, otherShop).size).toBe(0);
    expect(matchStatementRows(rows, farAmount).size).toBe(0);
  });

  it("keeps two same-shop FX purchases apart, one to one", () => {
    const rows = [
      { date: "2026-12-20", amount: -100000, name: "AMAZON" },
      { date: "2026-12-20", amount: -102000, name: "AMAZON" },
    ];
    const candidates = [
      { id: 1, date: "2026-12-20", direction: "expense" as const, amount: 99800, name: "Amazon", originalCurrency: "USD" },
      { id: 2, date: "2026-12-20", direction: "expense" as const, amount: 101500, name: "Amazon", originalCurrency: "USD" },
    ];
    const matches = matchStatementRows(rows, candidates);
    expect([...matches.values()].sort()).toEqual([1, 2]);
  });

  it("leaves a converted row to the FX pass: an unrelated purchase of the same amount and date does not take it", () => {
    const rows = [
      { date: "2026-12-20", amount: -170000, name: "DROGUERIA EJEMPLO" },
      { date: "2026-12-20", amount: -172300, name: "AMAZON.COM" },
    ];
    const candidates = [{ id: 1, date: "2026-12-20", direction: "expense" as const, amount: 170000, name: "Amazon", originalCurrency: "USD" }];
    expect([...matchStatementRows(rows, candidates)]).toEqual([[1, 1]]);
  });

  it("assigns FX pairs by closeness over the whole statement, not by row order", () => {
    const rows = [
      { date: "2026-12-20", amount: -103000, name: "AMAZON" },
      { date: "2026-12-20", amount: -100100, name: "AMAZON" },
    ];
    const candidates = [{ id: 1, date: "2026-12-20", direction: "expense" as const, amount: 100000, name: "Amazon", originalCurrency: "USD" }];
    expect([...matchStatementRows(rows, candidates)]).toEqual([[1, 1]]);
  });

  it.each([
    ["ARA", "PARAISO", 0],
    ["ARA", "ARABIA TOURS", 0],
    ["SPOTIF", "Spotify", 1],
    ["UBER *TRIP", "Uber", 1],
  ])("compares FX shop names by words: %s / %s", (statementName, alertName, matches) => {
    const rows = [{ date: "2026-12-20", amount: -101000, name: statementName }];
    const candidates = [{ id: 1, date: "2026-12-20", direction: "expense" as const, amount: 100000, name: alertName, originalCurrency: "USD" }];
    expect(matchStatementRows(rows, candidates).size).toBe(matches);
  });
});
