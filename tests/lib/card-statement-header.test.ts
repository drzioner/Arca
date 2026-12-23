import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { isCardStatementText } from "@/lib/card-statement";

const fixture = fs.readFileSync("tests/fixtures/bancolombia-statement.txt", "utf8");

describe("a column header printed on two lines", () => {
  it("is still recognised as a card statement", () => {
    // What the bank's PDF gives: "Movimientos" and the interest columns on separate lines.
    const split = fixture.replace(/(Movimientos)(.*?)(%?\s*Inter[eé]s)/i, "$1$2\n$3");
    expect(split).not.toBe(fixture);
    expect(isCardStatementText(split)).toBe(true);
  });

  it("still refuses a text without the movement columns", () => {
    expect(isCardStatementText("Extracto de cuenta\nInterés pagado 1,00")).toBe(false);
  });
});
