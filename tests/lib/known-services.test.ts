import { describe, expect, it } from "vitest";
import { knownServiceCategory } from "@/lib/known-services";

describe("knownServiceCategory", () => {
  it.each([
    ["KIRO* TEMP AUTH", "Apps & Software"],
    ["VERCEL", "Apps & Software"],
    ["UBER EATS", "Food Delivery"],
    ["PENDING.UBER.CO", "Taxi & ride apps"],
    ["DLO*DIDI", "Taxi & ride apps"],
    ["SMARTFIT CENTRO", "Sport"],
    ["NINTENDO CB123", "Gaming"],
  ])("knows %s", (text, key) => {
    expect(knownServiceCategory(text)).toBe(key);
  });

  it("says nothing about the rest", () => {
    expect(knownServiceCategory("TIENDA LA ESQUINA")).toBeNull();
    expect(knownServiceCategory("RAPPIPAY*RECARGA")).toBeNull();
    expect(knownServiceCategory("LAVANDERIA STEAM")).toBeNull();
    expect(knownServiceCategory("UBER *CASH")).toBeNull();
    expect(knownServiceCategory("Transferencia a cuenta *1234")).toBeNull();
  });
});
