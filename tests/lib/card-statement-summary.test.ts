// The page-1 summary, the "VR MONEDA ORIG" lines and the original-amount match. Invented
// figures on the layout the app's PDF text extractor returns.
import { describe, expect, it } from "vitest";
import { matchStatementRows, parseCardStatement, type StatementMatchCandidate } from "@/lib/card-statement";
import { parseCardSummary } from "@/lib/card-statement-summary";

const summaryLines = [
  "Información de la Tarjeta *4321Información de la Tarjeta *4321",
  "x x la fecha de corte:   Periodo facturado   Pago Total:",
  "15 dic - 14 ene. 2027   $ 2.500.000,50$ 2.500.000,50$ 2.500.000,50",
  "$2.900.000,00$2.900.000,00$2.900.000,00",
  "Pagar antes de:   Pago mínimo:",
  "Cupo total:   $ 10.000.000,00",
  "ene. 30, 2027ene. 30, 2027ene. 30, 2027   $ 180.000,00$ 180.000,00$ 180.000,00",
  "Disponible:   $ 7.100.000,00",
];

const movements = [
  "100001   20/12/2026   NUBE EJEMPLO INC   $ 82.000,00   1/36   $ 2.277,78   $ 79.722,22",
  "Tarjeta: ************4321",
  "VR MONEDA ORIG 20.0 USD",
  "100002   21/12/2026   TIENDA ANDINA   $ 300.000,00   2/6   $ 50.000,00   2,0000 %   26,8242 %   $ 200.000,00",
];

describe("parseCardSummary", () => {
  it("reads the repeated figures and dates the period across a year", () => {
    expect(parseCardSummary(summaryLines)).toEqual({
      periodFrom: "2026-12-15",
      cutDate: "2027-01-14",
      payByDate: "2027-01-30",
      totalPayment: 2500000.5,
      minimumPayment: 180000,
      creditLimit: 10000000,
      available: 7100000,
    });
  });

  it("gives nothing without a period, and nothing for a dollar statement", () => {
    expect(parseCardSummary(summaryLines.filter((l) => !l.startsWith("15 dic")))).toBeNull();
    expect(parseCardSummary(["Moneda: x: DOLARES", ...summaryLines])).toBeNull();
  });
});

describe("statement rows", () => {
  const rows = parseCardStatement([...summaryLines, ...movements].join("\n"))!.rows;

  it("reads instalments, rates and the pending balance", () => {
    expect(rows[1]).toMatchObject({
      instalment: { current: 2, total: 6 },
      instalmentValue: 50000,
      monthlyRate: 2,
      annualRate: 26.8242,
      pendingBalance: 200000,
    });
    expect(rows[0]).toMatchObject({ instalmentValue: 2277.78, pendingBalance: 79722.22 });
  });

  it("gives the original currency to the row before it, across a page break", () => {
    expect(rows[0]).toMatchObject({ originalAmount: 20, originalCurrency: "USD" });
    expect(rows[1].originalAmount).toBeUndefined();
  });

  it("matches an alert by the original amount, whatever its name and peso estimate", () => {
    const alert = (id: number, originalAmount: number): StatementMatchCandidate => ({
      id, date: "2026-12-20", direction: "expense", amount: 70000, name: "OTRO NOMBRE", originalCurrency: "USD", originalAmount,
    });
    expect(matchStatementRows(rows, [alert(1, 21), alert(2, 20)])).toEqual(new Map([[0, 2]]));
    expect(matchStatementRows(rows, [alert(1, 21)]).size).toBe(0);
  });
});
