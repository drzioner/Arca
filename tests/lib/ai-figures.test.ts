import { describe, expect, it } from "vitest";
import { checkAnswerFigures, checkFigures, checkNoSaving, collectFigures, parseFigure } from "@/lib/ai-figures";

const figures = collectFigures({
  income: "$10.453.000",
  spending: "$4.695.240",
  missing: "$53.000",
  rate: "26,8 % efectivo anual",
  kept: "55 %",
  until: "15 de enero",
  covers: "2,3 meses",
  count: 2,
  debt: "Deuda 1 (préstamo)",
});

const fixed = (text: string) => {
  const checked = checkFigures(text, figures);
  return checked.ok ? checked.value : `REJECTED ${checked.problem}`;
};

describe("parseFigure", () => {
  it.each([
    ["10.453.000", 10453000],
    ["10 453 000", 10453000],
    ["10,453,000", 10453000],
    ["4 695 239,54", 4695239.54],
    ["4,695,239.54", 4695239.54],
    ["2,3", 2.3],
    ["53000", 53000],
  ])("reads %s", (token, value) => expect(parseFigure(token)).toBe(value));
});

describe("checkFigures", () => {
  it("writes every amount the app's way, however the model wrote it", () => {
    expect(fixed("Tu ingreso de 10 453 000 COP y gasto de 4 695 239,54 COP.")).toBe("Tu ingreso de $10.453.000 y gasto de $4.695.240.");
    expect(fixed("Faltan 53.000 pesos para el 15 de enero")).toBe("Faltan $53.000 para el 15 de enero");
    expect(fixed("Faltan 53000 y ganaron COP 10,453,000.")).toBe("Faltan $53.000 y ganaron $10.453.000.");
    expect(fixed("Faltan 53 mil.")).toBe("Faltan $53.000.");
    expect(fixed("Faltan $ 53.000,00")).toBe("Faltan $53.000");
    expect(fixed("Faltan 53\u202f000\u00a0COP")).toBe("Faltan $53.000");
  });

  it("keeps the input's own numbers and drops a stray currency sign or markdown", () => {
    expect(fixed("Cubre **2,3 meses**; la tasa es 26,8 % y Deuda 1 sigue.")).toBe("Cubre 2,3 meses; la tasa es 26,8 % y Deuda 1 sigue.");
    expect(fixed("Gastaste $55 % de lo que entró")).toBe("Gastaste 55 % de lo que entró");
    expect(fixed("Ganaron $10.453.000.")).toBe("Ganaron $10.453.000.");
  });

  it.each([
    "Ahorra $200.000 este mes",
    "Subió 6087 % frente al promedio",
    "Cerca de 10 millones",
    "Guarda el 20 % de tu sueldo",
    "En 3 meses lo logras",
    "De cada 100 pesos, gastaste la mitad",
  ])("rejects a number that is not in the input: %s", (text) => expect(checkFigures(text, figures).ok).toBe(false));

  it("checks every string of an answer and names the first stray figure", () => {
    const bad = checkAnswerFigures({ overview: "Faltan 53.000 COP", actions: ["Guarda $999.999"] }, figures);
    expect(bad).toMatchObject({ ok: false, problem: expect.stringContaining("$999.999") });
    expect(checkAnswerFigures({ overview: "Faltan 53.000 COP", actions: ["Paga a tiempo"] }, figures)).toEqual({
      ok: true,
      value: { overview: "Faltan $53.000", actions: ["Paga a tiempo"] },
    });
  });
});

describe("checkNoSaving", () => {
  it.each([
    ["es", "Ahorra lo que puedas"],
    ["es", "Haz un abono extra a la deuda"],
    ["en", "Set aside a little each week"],
    ["nl", "Spaar een beetje"],
  ])("refuses advice to save while short (%s)", (locale, text) => expect(checkNoSaving([text], locale)).not.toBeNull());

  it.each([
    ["es", "Paga a tiempo la cuota y por ahora no pagues nada de más"],
    ["es", "No ahorres por ahora"],
    ["es", "Tus ahorros cubren poco"],
    ["en", "Do not save for now"],
  ])("accepts text that does not ask to save (%s)", (locale, text) => expect(checkNoSaving([text], locale)).toBeNull());
});
