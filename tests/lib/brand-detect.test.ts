// The Colombian brand entries in src/lib/brand-map.ts: the package icons that exist,
// the local artwork sanitised from Wikimedia Commons (src/lib/brand-artwork/), and the
// lettered fallback (a first letter on a disc of the brand's own colour — never
// invented trademark artwork) for the three brands no genuine SVG exists for.
import { describe, expect, it } from "vitest";
import { BRAND_MAP, FALLBACK_BRANDS, brandEntrySvg } from "@/lib/brand-map";
import { brandColorForIconKey, detectBrandIcon } from "@/lib/brand-detect";

describe("the brand map", () => {
  it("keeps every package entry with artwork and a colour", () => {
    for (const [key, entry] of Object.entries(BRAND_MAP)) {
      if (key in FALLBACK_BRANDS) continue;
      expect(entry.svg, key).toContain("<svg");
      // The package's own metadata: most brands carry a 6-digit hex, a few a 3-digit one.
      expect(entry.hex, key).toMatch(/^[0-9a-f]{3,6}$/i);
      expect(entry.title, key).toBeTruthy();
    }
  });

  it("gives every fallback brand a colour, a title and exactly one letter", () => {
    for (const [key, entry] of Object.entries(FALLBACK_BRANDS)) {
      expect(entry.hex, key).toMatch(/^[0-9a-f]{6}$/i);
      expect(entry.title, key).toBeTruthy();
      expect(entry.svg, `${key} must not invent artwork`).toBeUndefined();
      expect(entry.letter, key).toMatch(/^[A-Z0-9]$/);
      expect(entry.slug, key).toBe(key);
    }
  });

  it("reaches the fallbacks through the same map the rest of the app reads", () => {
    for (const key of Object.keys(FALLBACK_BRANDS)) {
      expect(BRAND_MAP[key], key).toBeTruthy();
      expect(brandColorForIconKey(key), key).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  it("draws a lettered disc in the brand colour for a fallback, the artwork for the rest", () => {
    const disc = brandEntrySvg(BRAND_MAP.davivienda, 25);
    expect(disc).toContain(`<circle cx="12.5" cy="12.5" r="12.5" fill="#${BRAND_MAP.davivienda.hex}"/>`);
    expect(disc).toContain(">D</text>");
    expect(brandEntrySvg(BRAND_MAP.bbva, 25)).toMatch(/^<svg width="25" height="25" /);
    // Local artwork resizes exactly like the package artwork.
    expect(brandEntrySvg(BRAND_MAP.bancolombia, 25)).toMatch(/^<svg width="25" height="25" /);
  });
});

describe("detecting a brand", () => {
  it("finds the Colombian banks and wallets, accented names included", () => {
    expect(detectBrandIcon("Bancolombia")).toEqual({ iconKey: "bancolombia", color: "#FCD200" });
    expect(detectBrandIcon("Nequi")).toEqual({ iconKey: "nequi", color: "#8E24AA" });
    expect(detectBrandIcon("Davivienda")).toEqual({ iconKey: "davivienda", color: "#EC1C24" });
    expect(detectBrandIcon("Daviplata")).toEqual({ iconKey: "daviplata", color: "#E4002B" });
    // The accent folds: "Bogotá" matches the unaccented slug.
    expect(detectBrandIcon("Banco de Bogotá")).toEqual({ iconKey: "banco-de-bogota", color: "#004B8D" });
    expect(detectBrandIcon("BANCO DE OCCIDENTE")).toEqual({ iconKey: "banco-de-occidente", color: "#0095D8" });
    expect(detectBrandIcon("Banco Popular")).toEqual({ iconKey: "banco-popular", color: "#F26722" });
    expect(detectBrandIcon("AV Villas")).toEqual({ iconKey: "av-villas", color: "#005A9C" });
    expect(detectBrandIcon("Caja Social")).toEqual({ iconKey: "caja-social", color: "#00A19B" });
    expect(detectBrandIcon("Scotiabank Colpatria")).toEqual({ iconKey: "scotiabank", color: "#C8102E" });
    expect(detectBrandIcon("Falabella")).toEqual({ iconKey: "falabella", color: "#007A55" });
    expect(detectBrandIcon("Lulo")).toEqual({ iconKey: "lulo", color: "#00B86B" });
  });

  it("finds the Colombian services, and the package icons where they exist", () => {
    expect(detectBrandIcon("Claro")).toEqual({ iconKey: "claro", color: "#DA291C" });
    expect(detectBrandIcon("Tigo")).toEqual({ iconKey: "tigo", color: "#0072CE" });
    expect(detectBrandIcon("Movistar")).toEqual({ iconKey: "movistar", color: "#019DF4" });
    expect(detectBrandIcon("Rappi")).toEqual({ iconKey: "rappi", color: "#FF441F" });
    expect(detectBrandIcon("DiDi")).toEqual({ iconKey: "didi", color: "#FF8A00" });
    expect(detectBrandIcon("BBVA")).toEqual({ iconKey: "bbva", color: "#004481" });
    expect(detectBrandIcon("Itaú")).toEqual({ iconKey: "itau", color: "#EC7000" });
    expect(detectBrandIcon("Nubank")).toEqual({ iconKey: "nubank", color: "#820AD1" });
    expect(detectBrandIcon("Netflix")).toEqual({ iconKey: "netflix", color: "#E50914" });
    expect(detectBrandIcon("Spotify")).toEqual({ iconKey: "spotify", color: "#1ED760" });
    expect(detectBrandIcon("Uber")).toEqual({ iconKey: "uber", color: "#000000" });
  });

  it("still misses names that are no brand", () => {
    expect(detectBrandIcon("Panadería La Espiga")).toBeNull();
    expect(detectBrandIcon("Supermercado")).toBeNull();
    expect(detectBrandIcon(null)).toBeNull();
  });
});
