// The alert text parser (src/lib/alert-text.ts): the four known wordings, their exact
// amount formats, two-digit years, the generic fallback, and an OCR-noisy sample (line
// breaks, doubled spaces, an accent, a stray character) parsed the same as the clean one.

import { describe, expect, it } from "vitest";
import { normalizeAlertText, parseAlertAmount, parseAlertDate, parseAlertText } from "@/lib/alert-text";

describe("normalizeAlertText", () => {
  it("collapses line breaks, tabs and runs of spaces into one space", () => {
    expect(normalizeAlertText("Bancolombia:  Recibiste\nun pago\tde Nomina\r\n  de ACME")).toBe(
      "Bancolombia: Recibiste un pago de Nomina de ACME",
    );
  });
});

describe("parseAlertAmount", () => {
  it("reads US-style amounts exactly (commas thousands, dot decimals)", () => {
    expect(parseAlertAmount("10,453,000.00", "us")).toBe(10453000);
    expect(parseAlertAmount("230,000.00", "us")).toBe(230000);
    expect(parseAlertAmount("1,234.5", "us")).toBe(1234.5);
  });

  it("reads Colombian-style amounts exactly (dots thousands, comma decimals)", () => {
    expect(parseAlertAmount("13.000,00", "co")).toBe(13000);
    expect(parseAlertAmount("1.234.567,89", "co")).toBe(1234567.89);
  });

  it("decides a lone separator by whole groups of three", () => {
    expect(parseAlertAmount("13.000", "co")).toBe(13000);
    expect(parseAlertAmount("230,000", "us")).toBe(230000);
    // Not groups of three: the lone separator was a decimal.
    expect(parseAlertAmount("10,45", "us")).toBe(10.45);
    expect(parseAlertAmount("13.5", "co")).toBe(13.5);
  });

  it("refuses anything without digits", () => {
    expect(parseAlertAmount("", "us")).toBe(null);
    expect(parseAlertAmount("$", "us")).toBe(null);
  });
});

describe("parseAlertDate", () => {
  it("converts four-digit and two-digit years to ISO", () => {
    expect(parseAlertDate("23/12/2026")).toBe("2026-12-23");
    expect(parseAlertDate("05/12/26")).toBe("2026-12-05");
  });

  it("refuses impossible dates", () => {
    expect(parseAlertDate("32/13/2026")).toBe(null);
    expect(parseAlertDate("31/02/2026")).toBe(null);
    expect(parseAlertDate("23-12-2026")).toBe(null);
  });
});

describe("parseAlertText — payroll credit", () => {
  const text =
    "Bancolombia: Recibiste un pago de Nomina de ACME SAS por $10,453,000.00 en tu cuenta de Ahorros el 23/12/2026 a las 17:12.";

  it("parses the exact sample", () => {
    expect(parseAlertText(text)).toEqual({
      direction: "income",
      amount: 10453000,
      date: "2026-12-23",
      name: "ACME SAS",
      accountDigits: null,
      salary: true,
    });
  });

  it("parses the OCR-noisy variant the same", () => {
    // Line breaks everywhere, doubled spaces, the accent, a doubled "r".
    const noisy =
      "Bancolombia:\n  Recibiste un  pago de\r\nNómina  de  ACME SAS   por\n$10,453,000.00  en tu\ncuenta de Ahorros el\n23/12/2026 a las  17:12.";
    expect(parseAlertText(noisy)).toEqual(parseAlertText(text));
  });

  it("still matches when the second 'de' is lost and Nómina is accented", () => {
    expect(parseAlertText("Recibiste un pago de Nómina ACME SAS por $50,000.00 en tu cuenta de Ahorros el 01/11/26")).toMatchObject({
      direction: "income",
      amount: 50000,
      date: "2026-11-01",
      name: "ACME SAS",
      salary: true,
    });
  });
});

describe("parseAlertText — transfer in", () => {
  const text =
    "Bancolombia: Recibiste una transferencia por $230,000.00 de NAME en tu cuenta **1234, el 05/12/26 a las 10:15";

  it("parses the exact sample", () => {
    expect(parseAlertText(text)).toEqual({
      direction: "income",
      amount: 230000,
      date: "2026-12-05",
      name: "NAME",
      accountDigits: "1234",
      salary: false,
    });
  });

  it("keeps the digits through OCR noise", () => {
    const noisy = "Recibiste una transferencia\npor $230,000.00 de\nJOHANA GOMEZ en tu cuenta **1234,  el 05/12/26";
    expect(parseAlertText(noisy)).toMatchObject({
      direction: "income",
      amount: 230000,
      date: "2026-12-05",
      name: "JOHANA GOMEZ",
      accountDigits: "1234",
    });
  });
});

describe("parseAlertText — card purchase", () => {
  const text = "Bancolombia: Compraste COP13.000,00 en SHOP con tu T.Cred *1234, el 05/12/2026 a las 10:15";

  it("parses the exact sample", () => {
    expect(parseAlertText(text)).toEqual({
      direction: "expense",
      amount: 13000,
      date: "2026-12-05",
      name: "SHOP",
      accountDigits: "1234",
      salary: false,
    });
  });

  it("parses the debit-card wording", () => {
    expect(
      parseAlertText("Compraste COP45.500,00 en ÉXITO 123 con tu T.Deb *9876, el 06/12/2026 a las 21:03"),
    ).toEqual({
      direction: "expense",
      amount: 45500,
      date: "2026-12-06",
      name: "ÉXITO 123",
      accountDigits: "9876",
      salary: false,
    });
  });
});

describe("parseAlertText — fallback", () => {
  it("takes the largest labelled amount and leaves the direction open", () => {
    expect(parseAlertText("Movimiento por $5.000 y otro por $1.200.000,00 el 10/12/2026")).toEqual({
      direction: null,
      amount: 1200000,
      date: "2026-12-10",
      name: null,
      accountDigits: null,
      salary: false,
    });
  });

  it("drops the date when two different ones appear", () => {
    expect(parseAlertText("Cargo del 01/12/2026 por $9.900, procesado el 02/12/2026")).toMatchObject({
      direction: null,
      date: null,
    });
  });

  it("keeps working on text with no money at all", () => {
    expect(parseAlertText("Su extracto está disponible")).toEqual({
      direction: null,
      amount: null,
      date: null,
      name: null,
      accountDigits: null,
      salary: false,
    });
  });
});
