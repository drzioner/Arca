import { describe, expect, it } from "vitest";
import { parseCardStatement } from "@/lib/card-statement";

// Bancolombia prints the country of a foreign purchase ("US", "PA"), not the currency.
const statement = (code: string) =>
  parseCardStatement(
    [
      "15 dic - 14 ene. 2027",
      "100001   20/12/2026   NUBE EJEMPLO INC   $ 82.000,00   1/36   $ 2.277,78   $ 79.722,22",
      `VR MONEDA ORIG 20.0 ${code}`,
    ].join("\n"),
  )?.rows[0];

describe("a foreign purchase's currency", () => {
  it.each(["US", "PA", "USD"])("reads %s as dollars", (code) => {
    expect(statement(code)).toMatchObject({ originalAmount: 20, originalCurrency: "USD" });
  });
});
