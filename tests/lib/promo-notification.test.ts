import { describe, expect, it } from "vitest";
import { isPromotion } from "@/lib/promo-notification";

describe("isPromotion", () => {
  it.each([
    ["Eres PRO: hoy pagas 40% menos", "2 bebidas: antes $20,000, ahora $12,000. Sin costo de envío."],
    ["Vuelve a pedir", "Disfrútalos con 35% OFF. Pide un domicilio. Aplican T&C."],
    ["Cupón para ti", "Envío gratis solo por hoy"],
    ["Eres PRO: 28% menos en tu pedido", "Un antojo: antes $20,000, ahora $14,000. Sin costo de envío."],
    ["Tienda", "Recupérate de las fiestas. Pide en la tienda. *Aplican TyCs"],
  ])("hides advertising: %s", (title, body) => {
    expect(isPromotion(title, body)).toBe(true);
  });

  it.each([
    ["Compra aprobada", "Compraste $25.000 en Tienda"],
    ["Reembolso", "Te devolvimos $8.000 de tu viaje"],
    ["Pago exitoso", "Tu pago de $30.000 con 10% de descuento fue aprobado"],
    ["Tu pedido va en camino", "Llega gratis en 20 minutos"],
    ["Visa", "COP 12,000 with Visa"],
    ["Aviso", "Tienes un mensaje nuevo"],
    ["Tu pedido fue confirmado", "Usaste un cupón con 20% de descuento."],
    ["Viaje terminado", "Antes $15.000, ahora $11.000."],
    ["Envío", "Hiciste un envío de $50.000. Aplican TyCs"],
  ])("keeps what may matter: %s", (title, body) => {
    expect(isPromotion(title, body)).toBe(false);
  });
});
