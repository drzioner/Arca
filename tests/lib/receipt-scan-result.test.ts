import { describe, expect, it } from "vitest";
import { fieldsFromTranscript, receiptScanStrategy } from "@/lib/receipt-scan-result";

describe("receiptScanStrategy", () => {
  it("uses transcription for glm-ocr models", () => {
    expect(receiptScanStrategy("glm-ocr:q8_0")).toBe("transcribe");
  });

  it("uses the JSON mode for other vision models", () => {
    expect(receiptScanStrategy("qwen3-vl:2b-instruct")).toBe("json");
  });

  it("matches the model name regardless of case", () => {
    expect(receiptScanStrategy("GLM-OCR")).toBe("transcribe");
  });
});

describe("fieldsFromTranscript", () => {
  it("reads the merchant, amount and date from a receipt transcript", () => {
    const text = [
      "Tienda Demo",
      "Fecha: 18/04/2026",
      "Leche Demo 1L $ 4.200",
      "TOTAL: 38,200",
      "Recibo No. REC-2000",
    ].join("\n");
    expect(fieldsFromTranscript(text)).toEqual({
      name: "Tienda Demo",
      amount: 38200,
      date: "2026-04-18",
      needsReview: false,
      reviewReason: null,
    });
  });

  it("skips lines with stop words when picking the merchant name", () => {
    const text = [
      "Billetera Demo",
      "Pago exitoso",
      "Valor",
      "$40.000",
      "Fecha y hora de la transacción",
      "Marzo 01 de 2024 - 01:00 p.m.",
    ].join("\n");
    expect(fieldsFromTranscript(text)).toEqual({
      name: "Billetera Demo",
      amount: 40000,
      date: "2024-03-01",
      needsReview: false,
      reviewReason: null,
    });
  });

  it("flags a transcript without a readable total for review", () => {
    const text = ["Comprobante", "Valor", "Marzo 01 de 2024"].join("\n");
    expect(fieldsFromTranscript(text)).toEqual({
      name: null,
      amount: null,
      date: "2024-03-01",
      needsReview: true,
      reviewReason: "no-label-amount",
    });
  });

  it("flags an ambiguous amount for review", () => {
    expect(fieldsFromTranscript("Total\nAmbiguo 70,000,00")).toEqual({
      name: null,
      amount: null,
      date: null,
      needsReview: true,
      reviewReason: "ambiguous-amount",
    });
  });

  it("rejects a date that does not exist", () => {
    expect(fieldsFromTranscript("31/02/2026").date).toBeNull();
  });

  it("returns empty fields for empty text", () => {
    expect(fieldsFromTranscript("")).toEqual({
      name: null,
      amount: null,
      date: null,
      needsReview: true,
      reviewReason: "no-label-amount",
    });
  });

  it("reads a Spanish month with an accent", () => {
    expect(fieldsFromTranscript("15 de septiembre de 2025").date).toBe("2025-09-15");
  });
});
