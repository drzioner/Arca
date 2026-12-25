import { describe, expect, it } from "vitest";
import { extractReceiptTotal, parseCopAmount } from "@/lib/receipt-total";

describe("extractReceiptTotal", () => {
  it("does not take a date on the line after a label as the amount", () => {
    expect(extractReceiptTotal("Valor\nMarzo 01 de 2024 - 01:00 p.m.")).toEqual({ ok: false, reason: "no-label-amount" });
  });

  it("does not take a phone number on the line after a label as the amount", () => {
    expect(extractReceiptTotal("Total\n300 123 4567")).toEqual({ ok: false, reason: "no-label-amount" });
  });

  it("reads the amount on the line after a bare Valor label", () => {
    expect(extractReceiptTotal("Valor\n$40.000")).toEqual({ ok: true, amount: 40000, source: "next-line" });
  });

  it("reads the amount on the line after ¿Cuánta Plata ?", () => {
    expect(extractReceiptTotal("¿Cuánta Plata ?\n$ 1.000")).toEqual({ ok: true, amount: 1000, source: "next-line" });
  });

  it("reads a single peso on the line after ¿Cuánta plata?", () => {
    expect(extractReceiptTotal("¿Cuánta plata?\n$ 1")).toEqual({ ok: true, amount: 1, source: "next-line" });
  });

  it("takes the first number on the TOTAL line", () => {
    expect(extractReceiptTotal("TOTAL $ 128,360\n116,471")).toEqual({ ok: true, amount: 128360, source: "same-line" });
  });

  it("ignores numbers that follow the total on the same line", () => {
    expect(extractReceiptTotal("TOTAL 128,360 116,471 11,889")).toEqual({ ok: true, amount: 128360, source: "same-line" });
  });

  it("parses Total transferido with dot thousands and a zero decimal", () => {
    expect(extractReceiptTotal("Total transferido: $2.052.887")).toEqual({ ok: true, amount: 2052887, source: "same-line" });
  });

  it("parses Total Pagado with comma thousands", () => {
    expect(extractReceiptTotal("Total Pagado: $45,989")).toEqual({ ok: true, amount: 45989, source: "same-line" });
  });

  it("parses ¿Cuánto? with comma thousands and decimals", () => {
    expect(extractReceiptTotal("¿Cuánto? $10,000.00")).toEqual({ ok: true, amount: 10000, source: "same-line" });
  });

  it("parses Valor enviado with dot thousands and comma decimals", () => {
    expect(extractReceiptTotal("Valor enviado\n$ 13.000.000,00")).toEqual({ ok: true, amount: 13000000, source: "next-line" });
  });

  it("parses Valor with dot thousands, cents and COP suffix", () => {
    expect(extractReceiptTotal("Valor $ 450.000,00 COP")).toEqual({ ok: true, amount: 450000, source: "same-line" });
  });

  it("does not treat Subtotal as a total label", () => {
    expect(extractReceiptTotal("Subtotal: 38,200\nTOTAL: 38,200")).toEqual({ ok: true, amount: 38200, source: "same-line" });
  });

  it("parses ¿Cuanto? with dot thousands and comma decimals on the next line", () => {
    expect(extractReceiptTotal("¿Cuanto?\n$ 165.000,00")).toEqual({ ok: true, amount: 165000, source: "next-line" });
  });

  it("reports an ambiguous amount on the next line", () => {
    expect(extractReceiptTotal("¿Cuánto?\n$70,000,00")).toEqual({
      ok: false,
      reason: "ambiguous-amount",
      candidate: "70,000,00",
    });
  });

  it("reports no label when the text has no amount or label", () => {
    expect(extractReceiptTotal("Pasaste plata a\nJuan Demo")).toEqual({ ok: false, reason: "no-label-amount" });
  });

  it("reports an ambiguous same-line amount", () => {
    expect(extractReceiptTotal("Total: 12.34")).toEqual({
      ok: false,
      reason: "ambiguous-amount",
      candidate: "12.34",
    });
  });

  it("ignores amounts without a total label", () => {
    expect(extractReceiptTotal("Tienda Demo\nLeche 1L $ 4.200")).toEqual({ ok: false, reason: "no-label-amount" });
  });

  it("reports no label for an empty string", () => {
    expect(extractReceiptTotal("")).toEqual({ ok: false, reason: "no-label-amount" });
  });
});

describe("parseCopAmount", () => {
  it("parses dot thousands with comma decimals", () => {
    expect(parseCopAmount("$ 3.450,50")).toEqual({ ok: true, amount: 3450.5 });
  });

  it("rejects an empty token", () => {
    const result = parseCopAmount("");
    expect(result.ok).toBe(false);
  });

  it("parses comma decimals", () => {
    expect(parseCopAmount("560,00")).toEqual({ ok: true, amount: 560 });
    expect(parseCopAmount("38,20")).toEqual({ ok: true, amount: 38.2 });
  });

  it("parses comma thousands", () => {
    expect(parseCopAmount("128,360")).toEqual({ ok: true, amount: 128360 });
  });

  it("parses dot thousands", () => {
    expect(parseCopAmount("13.000.000")).toEqual({ ok: true, amount: 13000000 });
  });

  it("rejects mixed separators whose last group has three digits", () => {
    expect(parseCopAmount("2,052.887").ok).toBe(false);
  });
});
